import { describe, expect, it } from 'vitest'
import { runAction } from '../../src/game/core/actFlow'
import { GameApi } from '../../src/game/core/api'
import { toGameError } from '../../src/game/core/errors'
import { applyDelta, applySync, fromView, missing, undoable, zoneOf, type TableState } from '../../src/game/core/tableState'
import type { ActionType } from '../../src/game/core/types'
import { enabled, makeDeck, newUser, rpc, sleep, type TestUser } from '../play/helpers'

/**
 * M5: prueba de carga local. 2 partidas × 4 jugadores = 8 clientes simulados, cada uno con su
 * propia sesión, su canal Realtime privado y el MISMO código de sincronización que el navegador
 * (applySync / runAction). Mide latencias reales y comprueba que al final todos coinciden con el
 * servidor. Solo con LOAD_TEST=1 (no forma parte de `npm run test:play`):
 *
 *   LOAD_TEST=1 LOAD_SECONDS=60 LOAD_INTERVAL_MS=600 npx vitest run tests/load
 */
const ON = enabled && process.env.LOAD_TEST === '1'
const SECONDS = Number(process.env.LOAD_SECONDS ?? 60)
const INTERVAL = Number(process.env.LOAD_INTERVAL_MS ?? 600) // pausa media entre acciones de un jugador
const d = ON ? describe : describe.skip

const committedAt = new Map<string, number>() // `${room}:${v}` → momento en que el actor recibió la confirmación
const actorOf = new Map<string, string>() // `${room}:${v}` → quién hizo la acción
const stats = {
  act: [] as number[],
  sync: [] as number[],
  propagation: [] as number[],
  hintDelay: [] as number[],
  hints: 0,
  syncs: 0,
  ok: 0,
  errors: new Map<string, number>(),
  conflictsRecovered: 0,
}

class SimPlayer {
  api: GameApi
  state: TableState | null = null
  private syncing: Promise<void> | null = null
  private again = false
  private reached = 0
  constructor(public u: TestUser, public room: string) {
    this.api = new GameApi(u.sb)
  }

  private commit(next: TableState | null) {
    this.state = next
    // Propagación: momento en que este jugador tiene confirmadas las versiones de los demás.
    if (next) {
      for (let v = this.reached + 1; v <= next.base; v++) {
        const t = committedAt.get(`${this.room}:${v}`)
        // Solo acciones de OTROS jugadores (las propias se ven al instante con la respuesta).
        if (t !== undefined && actorOf.get(`${this.room}:${v}`) !== this.u.id) stats.propagation.push(Date.now() - t)
      }
      this.reached = Math.max(this.reached, next.base)
    }
  }

  async load() {
    const [view, log] = await Promise.all([this.api.getView(this.room), this.api.history(this.room)])
    this.reached = view.v
    this.commit(fromView(view, log))
  }

  sync(): Promise<void> {
    if (this.syncing) {
      this.again = true
      return this.syncing
    }
    this.syncing = (async () => {
      try {
        do {
          this.again = false
          const t0 = performance.now()
          stats.syncs++
          const res = await this.api.sync(this.room, this.state!.base)
          stats.sync.push(performance.now() - t0)
          this.commit(applySync(this.state!, res))
        } while (this.again)
      } finally {
        this.syncing = null
      }
    })()
    return this.syncing
  }

  async subscribe() {
    await this.u.sb.realtime.setAuth()
    const ch = this.u.sb.channel(`game:${this.room}`, { config: { private: true } })
    ch.on('broadcast', { event: 'delta' }, (m) => {
      stats.hints++
      const v = Number(m.payload?.v)
      const t = committedAt.get(`${this.room}:${v}`)
      if (t !== undefined) stats.hintDelay.push(Date.now() - t)
      if (this.state && (v > this.state.v || missing(this.state).length)) this.sync()
    })
    await new Promise<void>((res, rej) => ch.subscribe((s) => (s === 'SUBSCRIBED' ? res() : s === 'CHANNEL_ERROR' ? rej(new Error(s)) : undefined)))
    return ch
  }

  /** Elige una acción plausible con lo que este jugador ve. */
  pick(): [ActionType, Record<string, unknown>] | null {
    const s = this.state!
    const me = this.u.id
    const hand = zoneOf(s, me, 'hand')?.cards ?? []
    const base = zoneOf(s, me, 'base')?.cards ?? []
    const deck = zoneOf(s, me, 'deck')?.n ?? 0
    const r = Math.random()
    if (r < 0.25 && deck > 0) return ['draw', { count: 1 }]
    if (r < 0.45 && hand.length) return ['move', { cards: [hand[0].id], zone: Math.random() < 0.5 ? 'base' : 'field', slot: 1 + Math.floor(Math.random() * 2), face: Math.random() < 0.8 ? 'up' : 'down' }]
    if (r < 0.6 && base.length) return ['tap', { cards: [base[Math.floor(Math.random() * base.length)].id] }]
    if (r < 0.7 && base.length) return ['counter', { card: base[0].id, delta: 1 }]
    if (r < 0.78 && base.length > 3) return ['move', { cards: [base[0].id], zone: 'trash' }]
    if (r < 0.85) return ['shuffle', { zone: 'deck' }] // estricta: compite con los demás por la versión
    if (r < 0.92) {
      const target = undoable(s.log, me)
      if (target) return ['undo', { of: target.v }] // estricta
    }
    if (r < 0.96) return ['player_counter', { key: 'score', delta: 1 }]
    return ['roll', { sides: 6 }]
  }

  async play(until: number) {
    // Igual que el navegador: si falta una versión durante 1 s, se sincroniza.
    let last = ''
    const gapTimer = setInterval(() => {
      const gap = this.state ? missing(this.state).join(',') : ''
      if (gap && gap === last) this.sync()
      last = gap
    }, 1000)
    try {
      await this.loop(until)
    } finally {
      clearInterval(gapTimer)
    }
  }

  async loop(until: number) {
    while (Date.now() < until) {
      await sleep(INTERVAL * (0.5 + Math.random()))
      const choice = this.pick()
      if (!choice) continue
      const [type, payload] = choice
      const id = crypto.randomUUID()
      const t0 = performance.now()
      const sent: (number | null)[] = []
      try {
        const res = await runAction(type, payload, {
          send: (expected) => {
            sent.push(expected)
            return this.api.act(this.room, id, expected, type, payload)
          },
          sync: () => this.sync(),
          state: () => this.state,
          me: this.u.id,
        })
        stats.act.push(performance.now() - t0)
        committedAt.set(`${this.room}:${res.v}`, Date.now())
        actorOf.set(`${this.room}:${res.v}`, this.u.id)
        stats.ok++
        if (new Set(sent).size > 1) stats.conflictsRecovered++ // se repitió con otra versión tras un conflicto
        this.commit(applyDelta(this.state!, { v: res.v, zones: res.zones, players: res.players ?? undefined, log: res.log }))
      } catch (e) {
        const code = toGameError(e).code
        stats.errors.set(`${type}:${code}`, (stats.errors.get(`${type}:${code}`) ?? 0) + 1)
      }
    }
  }
}

const pct = (xs: number[], p: number) => {
  if (!xs.length) return NaN
  const s = [...xs].sort((a, b) => a - b)
  return s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))]
}
const fmt = (xs: number[]) => `n=${xs.length} p50=${pct(xs, 50).toFixed(0)}ms p95=${pct(xs, 95).toFixed(0)}ms p99=${pct(xs, 99).toFixed(0)}ms max=${Math.max(...xs).toFixed(0)}ms`

async function room4() {
  const users: TestUser[] = []
  for (let i = 0; i < 4; i++) users.push(await newUser(`L${i}`))
  const r = await rpc(users[0], 'game_create_room', { p_mode: 'ffa', p_max_players: 4 })
  for (const u of users.slice(1)) await rpc(u, 'game_join_room', { p_code: r.code })
  for (const [i, u] of users.entries()) {
    const deck = await makeDeck(u, `L${i}`, 40)
    await rpc(u, 'game_select_deck', { p_room: r.id, p_deck: deck.id })
    if (i) await rpc(u, 'game_set_ready', { p_room: r.id, p_ready: true })
  }
  await rpc(users[0], 'game_start', { p_room: r.id })
  return users.map((u) => new SimPlayer(u, r.id))
}

d('M5: carga local (2 partidas, 8 jugadores)', () => {
  it(
    'aguanta la carga y todos los clientes acaban con el estado del servidor',
    async () => {
      const players = [...(await room4()), ...(await room4())]
      const channels = []
      for (const p of players) {
        await p.load()
        channels.push(await p.subscribe())
      }
      const t0 = Date.now()
      await Promise.all(players.map((p) => p.play(t0 + SECONDS * 1000)))
      const elapsed = (Date.now() - t0) / 1000
      // Fin de la carga: se da un margen para que lleguen los últimos avisos y se comprueba la convergencia.
      await sleep(3000)
      await Promise.all(players.map((p) => p.sync()))
      let divergent = 0
      for (const p of players) {
        const server = await p.api.getView(p.room)
        if (p.state!.v !== server.v) divergent++
        for (const z of server.zones) {
          const mine = zoneOf(p.state!, z.o, z.z)
          const strip = (cards: any[]) => cards.map((c) => JSON.stringify(c)).sort()
          if (!mine || mine.n !== z.n || JSON.stringify(strip(mine.cards)) !== JSON.stringify(strip(z.cards))) divergent++
        }
      }
      for (const [i, ch] of channels.entries()) await players[i].u.sb.removeChannel(ch)

      const versions = await Promise.all([players[0], players[4]].map((p) => p.api.getView(p.room).then((v) => v.v)))
      const errors = Object.fromEntries(stats.errors)
      const report = [
        `Duración: ${elapsed.toFixed(1)} s · pausa media por jugador: ${INTERVAL} ms`,
        `Acciones confirmadas: ${stats.ok} (${(stats.ok / elapsed).toFixed(1)}/s en total) · versiones finales: ${versions.join(', ')}`,
        `Latencia de acción (RPC game_act, incluidos reintentos): ${fmt(stats.act)}`,
        `Latencia de game_sync: ${fmt(stats.sync)}`,
        `Propagación a los demás (confirmación del actor → estado confirmado en otro cliente): ${fmt(stats.propagation)}`,
        `Entrega del aviso Realtime (confirmación del actor → aviso recibido; solo avisos posteriores a la confirmación): ${fmt(stats.hintDelay)}`,
        `Avisos Realtime recibidos: ${stats.hints} · sincronizaciones: ${stats.syncs}`,
        `Conflictos de versión recuperados automáticamente: ${stats.conflictsRecovered}`,
        `Errores (acción:código): ${JSON.stringify(errors)}`,
        `Zonas o versiones divergentes al final: ${divergent}`,
      ].join('\n')
      console.log(`\n=== Prueba de carga ===\n${report}\n`)
      expect(divergent).toBe(0)
      // Ningún error inesperado: solo los de estado que el propio flujo contempla.
      const unexpected = Object.keys(errors).filter((k) => !/(version_conflict|undo_state_changed|undo_not_yours|not_reversible|nothing_to_undo|card_not_found|zone_empty)$/.test(k))
      expect(unexpected).toEqual([])
    },
    (SECONDS + 120) * 1000,
  )
})
