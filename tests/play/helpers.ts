import { createClient, type SupabaseClient } from '@supabase/supabase-js'

import { assertTestTarget } from '../../scripts/staging/target-guard.mjs'

/**
 * Utilidades para las pruebas de integración contra una instancia de Supabase (local con
 * `supabase start`, o un proyecto de STAGING verificado). Solo usan la clave pública: cada jugador
 * es un usuario real que se registra y actúa con su propia sesión, igual que en el navegador.
 *
 * Protección: si hay destino configurado, se valida ANTES de cualquier petición. Un destino remoto
 * exige STAGING_PROJECT_REF y PROD_PROJECT_REFS (ver docs/staging-play.md); cualquier problema
 * lanza un error al importar este módulo y aborta la suite. Sin destino, las pruebas se omiten.
 */
export const URL = process.env.SUPABASE_TEST_URL ?? ''
export const ANON = process.env.SUPABASE_TEST_ANON_KEY ?? ''
export const enabled = Boolean(URL && ANON)
if (!enabled && (URL || ANON)) throw new Error('[destino no autorizado] SUPABASE_TEST_URL y SUPABASE_TEST_ANON_KEY van juntas.')
/** Destino verificado; el dominio de los correos ficticios solo puede ser uno reservado. */
export const TARGET = enabled
  ? assertTestTarget({ url: URL, anonKey: ANON, emailDomain: process.env.SUPABASE_TEST_EMAIL_DOMAIN ?? 'test.local', dbUrl: process.env.SUPABASE_TEST_DB_URL })
  : null
const EMAIL_DOMAIN = TARGET?.emailDomain ?? 'test.local'

export interface TestUser {
  sb: SupabaseClient
  id: string
  name: string
}

let n = 0
export async function newUser(name: string): Promise<TestUser> {
  const sb = createClient(URL, ANON, { auth: { persistSession: false, autoRefreshToken: false } })
  const email = `${name.toLowerCase()}-${Date.now()}-${n++}-${Math.random().toString(36).slice(2, 7)}@${EMAIL_DOMAIN}`
  const { data, error } = await sb.auth.signUp({ email, password: 'secret-pass-123', options: { data: { full_name: name } } })
  if (error || !data.user) throw new Error(`signUp: ${error?.message}`)
  return { sb, id: data.user.id, name }
}

export async function rpc<T = any>(u: TestUser, fn: string, args: Record<string, unknown> = {}): Promise<T> {
  const { data, error } = await u.sb.rpc(fn, args)
  if (error) throw new Error(error.message)
  return data as T
}

export async function rpcError(u: TestUser, fn: string, args: Record<string, unknown> = {}): Promise<string> {
  const { error } = await u.sb.rpc(fn, args)
  if (!error) throw new Error(`${fn} debía fallar`)
  return error.message
}

/** Mazo de prueba con identificadores únicos por jugador (prefijo) para detectar fugas. */
export async function makeDeck(u: TestUser, prefix: string, main = 20) {
  const cards = [
    ...Array.from({ length: main / 2 }, (_, i) => ({ card_id: `${prefix}-M${i}`, qty: 2, zone: 'main' })),
    { card_id: `${prefix}-R0`, qty: 6, zone: 'rune' },
    { card_id: `${prefix}-R1`, qty: 6, zone: 'rune' },
    { card_id: `${prefix}-B0`, qty: 1, zone: 'battlefield' },
    { card_id: `${prefix}-B1`, qty: 1, zone: 'battlefield' },
    { card_id: `${prefix}-S0`, qty: 2, zone: 'side' },
  ]
  const { data, error } = await u.sb
    .from('decks')
    .insert({ name: `Mazo ${prefix}`, legend: `${prefix}-LEG`, champion: `${prefix}-CH`, cards })
    .select()
    .single()
  if (error) throw new Error(error.message)
  return data as { id: string }
}

const STRICT = new Set(['shuffle', 'undo', 'mulligan'])

/** Ejecuta una acción. Como el cliente real, las acciones estrictas llevan la versión actual si no se indica. */
export const act = async (u: TestUser, room: string, type: string, payload: Record<string, unknown> = {}, expected: number | null = null, id?: string) => {
  if (expected === null && STRICT.has(type)) expected = (await rpc(u, 'game_get_view', { p_room: room })).v
  return rpc(u, 'game_act', { p_room: room, p_client_action_id: id ?? crypto.randomUUID(), p_expected_version: expected, p_type: type, p_payload: payload })
}

export const view = (u: TestUser, room: string) => rpc(u, 'game_get_view', { p_room: room })

export function zone(v: any, owner: string | null, z: string) {
  return v.zones.find((x: any) => (x.o ?? null) === owner && x.z === z)
}

/** Crea una sala con N jugadores, mazos elegidos y la partida empezada. */
export async function startedRoom(mode: '1v1' | 'ffa' | '2v2', players: number, max?: number) {
  const users: TestUser[] = []
  for (let i = 0; i < players; i++) users.push(await newUser(`P${i}`))
  const created = await rpc(users[0], 'game_create_room', { p_mode: mode, p_max_players: max ?? null })
  for (const u of users.slice(1)) await rpc(u, 'game_join_room', { p_code: created.code })
  for (const [i, u] of users.entries()) {
    const d = await makeDeck(u, `U${i}`)
    await rpc(u, 'game_select_deck', { p_room: created.id, p_deck: d.id })
    if (i > 0) await rpc(u, 'game_set_ready', { p_room: created.id, p_ready: true })
  }
  await rpc(users[0], 'game_start', { p_room: created.id })
  return { room: created.id as string, code: created.code as string, users }
}

/** Suscribe a un canal privado y acumula los mensajes recibidos. */
export async function listen(u: TestUser, topic: string) {
  await u.sb.realtime.setAuth()
  const got: { event: string; payload: any }[] = []
  const ch = u.sb.channel(topic, { config: { private: true } })
  ch.on('broadcast', { event: '*' }, (m) => got.push({ event: m.event, payload: m.payload }))
  const status = await new Promise<string>((resolve) => {
    const t = setTimeout(() => resolve('TIMEOUT'), 8000)
    ch.subscribe((s) => {
      if (s === 'SUBSCRIBED' || s === 'CHANNEL_ERROR' || s === 'TIMED_OUT') {
        clearTimeout(t)
        resolve(s)
      }
    })
  })
  return { ch, got, status, close: () => u.sb.removeChannel(ch) }
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

export async function waitFor(cond: () => boolean, ms = 5000) {
  const end = Date.now() + ms
  while (Date.now() < end) {
    if (cond()) return true
    await sleep(50)
  }
  return cond()
}
