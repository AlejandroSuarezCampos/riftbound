import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import type { CollectionItem, Deck, LangPrice, NewCollectionItem, UserSettings, ValueSnapshot } from './types'

export interface User {
  id: string
  email: string
  name: string
}

export interface LangPriceResult {
  configured: boolean
  prices: Record<string, LangPrice>
  pending: number
}

/** Todo el acceso a datos pasa por aquí: Supabase en producción o localStorage en modo local. */
export interface Backend {
  mode: 'supabase' | 'local'
  getUser(): Promise<User | null>
  onAuthChange(cb: (u: User | null) => void): () => void
  signIn(email: string, password: string): Promise<void>
  signUp(email: string, password: string, name: string): Promise<{ needsConfirmation: boolean }>
  signInWithGoogle(): Promise<void>
  resetPassword(email: string): Promise<void>
  signOut(): Promise<void>

  listItems(): Promise<CollectionItem[]>
  addItems(items: NewCollectionItem[]): Promise<CollectionItem[]>
  updateItem(id: string, patch: Partial<NewCollectionItem>): Promise<CollectionItem>
  deleteItems(ids: string[]): Promise<void>

  listDecks(): Promise<Deck[]>
  saveDeck(deck: Omit<Deck, 'id' | 'created_at' | 'updated_at'> & { id?: string }): Promise<Deck>
  deleteDeck(id: string): Promise<void>

  listSnapshots(): Promise<ValueSnapshot[]>
  saveSnapshot(s: ValueSnapshot): Promise<void>

  getSettings(): Promise<Partial<UserSettings>>
  saveSettings(s: UserSettings): Promise<void>

  langPrices(items: { cm: number; lang: string; foil: boolean }[], force?: boolean): Promise<LangPriceResult>
}

const url = import.meta.env.VITE_SUPABASE_URL as string | undefined
const key = (import.meta.env.VITE_SUPABASE_ANON_KEY ?? import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY) as string | undefined

// ---------------------------------------------------------------- Supabase

class SupabaseBackend implements Backend {
  mode = 'supabase' as const
  sb: SupabaseClient
  constructor(url: string, key: string) {
    this.sb = createClient(url, key, { auth: { flowType: 'pkce', persistSession: true, detectSessionInUrl: true } })
  }
  private toUser(u: { id: string; email?: string; user_metadata?: Record<string, string> } | null | undefined): User | null {
    if (!u) return null
    return { id: u.id, email: u.email ?? '', name: u.user_metadata?.full_name || u.user_metadata?.name || (u.email ?? '').split('@')[0] }
  }
  async getUser() {
    const { data } = await this.sb.auth.getSession()
    return this.toUser(data.session?.user)
  }
  onAuthChange(cb: (u: User | null) => void) {
    const { data } = this.sb.auth.onAuthStateChange((_e, s) => cb(this.toUser(s?.user)))
    return () => data.subscription.unsubscribe()
  }
  async signIn(email: string, password: string) {
    const { error } = await this.sb.auth.signInWithPassword({ email, password })
    if (error) throw new Error(translateAuthError(error.message))
  }
  async signUp(email: string, password: string, name: string) {
    const { data, error } = await this.sb.auth.signUp({
      email,
      password,
      options: { data: { full_name: name }, emailRedirectTo: redirectUrl() },
    })
    if (error) throw new Error(translateAuthError(error.message))
    return { needsConfirmation: !data.session }
  }
  async signInWithGoogle() {
    const { error } = await this.sb.auth.signInWithOAuth({ provider: 'google', options: { redirectTo: redirectUrl() } })
    if (error) throw new Error(error.message)
  }
  async resetPassword(email: string) {
    const { error } = await this.sb.auth.resetPasswordForEmail(email, { redirectTo: redirectUrl() })
    if (error) throw new Error(error.message)
  }
  async signOut() {
    await this.sb.auth.signOut()
  }
  async listItems() {
    const out: CollectionItem[] = []
    for (let from = 0; ; from += 1000) {
      const { data, error } = await this.sb.from('collection_items').select('*').order('created_at').range(from, from + 999)
      if (error) throw error
      out.push(...(data as CollectionItem[]).map(fixNumbers))
      if (!data || data.length < 1000) break
    }
    return out
  }
  async addItems(items: NewCollectionItem[]) {
    const out: CollectionItem[] = []
    for (let i = 0; i < items.length; i += 500) {
      const { data, error } = await this.sb.from('collection_items').insert(items.slice(i, i + 500)).select()
      if (error) throw error
      out.push(...(data as CollectionItem[]).map(fixNumbers))
    }
    return out
  }
  async updateItem(id: string, patch: Partial<NewCollectionItem>) {
    const { data, error } = await this.sb.from('collection_items').update(patch).eq('id', id).select().single()
    if (error) throw error
    return fixNumbers(data as CollectionItem)
  }
  async deleteItems(ids: string[]) {
    for (let i = 0; i < ids.length; i += 200) {
      const { error } = await this.sb.from('collection_items').delete().in('id', ids.slice(i, i + 200))
      if (error) throw error
    }
  }
  async listDecks() {
    const { data, error } = await this.sb.from('decks').select('*').order('updated_at', { ascending: false })
    if (error) throw error
    return data as Deck[]
  }
  async saveDeck(deck: Omit<Deck, 'id' | 'created_at' | 'updated_at'> & { id?: string }) {
    const row = { name: deck.name, description: deck.description, legend: deck.legend, champion: deck.champion, cards: deck.cards }
    const q = deck.id ? this.sb.from('decks').update(row).eq('id', deck.id) : this.sb.from('decks').insert(row)
    const { data, error } = await q.select().single()
    if (error) throw error
    return data as Deck
  }
  async deleteDeck(id: string) {
    const { error } = await this.sb.from('decks').delete().eq('id', id)
    if (error) throw error
  }
  async listSnapshots() {
    const { data, error } = await this.sb.from('value_snapshots').select('day,value,cards').order('day')
    if (error) throw error
    return (data ?? []).map((d) => ({ day: d.day, value: Number(d.value), cards: d.cards }))
  }
  async saveSnapshot(s: ValueSnapshot) {
    const user = await this.getUser()
    if (!user) return
    await this.sb.from('value_snapshots').upsert({ user_id: user.id, ...s })
  }
  async getSettings() {
    const user = await this.getUser()
    if (!user) return {}
    const { data } = await this.sb.from('profiles').select('settings').eq('id', user.id).maybeSingle()
    return (data?.settings ?? {}) as Partial<UserSettings>
  }
  async saveSettings(s: UserSettings) {
    const user = await this.getUser()
    if (!user) return
    await this.sb.from('profiles').upsert({ id: user.id, settings: s })
  }
  async langPrices(items: { cm: number; lang: string; foil: boolean }[], force = false) {
    if (!items.length) return { configured: true, prices: {}, pending: 0 }
    const { data, error } = await this.sb.functions.invoke('cardmarket-prices', { body: { items, force } })
    if (error) return { configured: false, prices: {}, pending: 0 }
    return data as LangPriceResult
  }
}

function fixNumbers(i: CollectionItem): CollectionItem {
  return {
    ...i,
    purchase_price: i.purchase_price === null ? null : Number(i.purchase_price),
    price_override: i.price_override === null ? null : Number(i.price_override),
  }
}

function redirectUrl() {
  return window.location.origin + window.location.pathname
}

function translateAuthError(m: string) {
  if (/invalid login/i.test(m)) return 'Email o contraseña incorrectos'
  if (/already registered/i.test(m)) return 'Ya existe una cuenta con ese email'
  if (/email not confirmed/i.test(m)) return 'Confirma tu email antes de entrar (revisa tu bandeja)'
  if (/at least 6/i.test(m)) return 'La contraseña debe tener al menos 6 caracteres'
  return m
}

// ---------------------------------------------------------------- Local (sin servidor)

const LS = 'riftvault:'
const read = <T,>(k: string, d: T): T => {
  try {
    const v = localStorage.getItem(LS + k)
    return v ? (JSON.parse(v) as T) : d
  } catch {
    return d
  }
}
const write = (k: string, v: unknown) => {
  try {
    localStorage.setItem(LS + k, JSON.stringify(v))
  } catch {
    /* sin almacenamiento */
  }
}
const uid = () => (crypto.randomUUID ? crypto.randomUUID() : Math.random().toString(36).slice(2) + Date.now().toString(36))

async function sha(s: string) {
  const b = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s))
  return [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, '0')).join('')
}

interface LocalAccount {
  id: string
  email: string
  name: string
  hash: string
}

class LocalBackend implements Backend {
  mode = 'local' as const
  private listeners = new Set<(u: User | null) => void>()
  private current(): User | null {
    const id = read<string | null>('session', null)
    const acc = read<LocalAccount[]>('accounts', []).find((a) => a.id === id)
    return acc ? { id: acc.id, email: acc.email, name: acc.name } : null
  }
  private k(name: string) {
    const u = this.current()
    if (!u) throw new Error('No hay sesión')
    return `${u.id}:${name}`
  }
  private emit() {
    const u = this.current()
    this.listeners.forEach((l) => l(u))
  }
  async getUser() {
    return this.current()
  }
  onAuthChange(cb: (u: User | null) => void) {
    this.listeners.add(cb)
    return () => void this.listeners.delete(cb)
  }
  async signIn(email: string, password: string) {
    const acc = read<LocalAccount[]>('accounts', []).find((a) => a.email.toLowerCase() === email.toLowerCase())
    if (!acc || acc.hash !== (await sha(email.toLowerCase() + ':' + password))) throw new Error('Email o contraseña incorrectos')
    write('session', acc.id)
    this.emit()
  }
  async signUp(email: string, password: string, name: string) {
    if (password.length < 6) throw new Error('La contraseña debe tener al menos 6 caracteres')
    const accounts = read<LocalAccount[]>('accounts', [])
    if (accounts.some((a) => a.email.toLowerCase() === email.toLowerCase())) throw new Error('Ya existe una cuenta con ese email')
    const acc = { id: uid(), email, name: name || email.split('@')[0], hash: await sha(email.toLowerCase() + ':' + password) }
    write('accounts', [...accounts, acc])
    write('session', acc.id)
    this.emit()
    return { needsConfirmation: false }
  }
  async signInWithGoogle() {
    throw new Error('Google requiere conectar Supabase (ver README)')
  }
  async resetPassword() {
    throw new Error('En modo local no se pueden recuperar contraseñas')
  }
  async signOut() {
    write('session', null)
    this.emit()
  }
  async listItems() {
    return read<CollectionItem[]>(this.k('items'), [])
  }
  async addItems(items: NewCollectionItem[]) {
    const now = new Date().toISOString()
    const created = items.map((i) => ({ ...i, id: uid(), created_at: now, updated_at: now }))
    write(this.k('items'), [...(await this.listItems()), ...created])
    return created
  }
  async updateItem(id: string, patch: Partial<NewCollectionItem>) {
    const all = await this.listItems()
    const idx = all.findIndex((i) => i.id === id)
    if (idx < 0) throw new Error('No encontrado')
    all[idx] = { ...all[idx], ...patch, updated_at: new Date().toISOString() }
    write(this.k('items'), all)
    return all[idx]
  }
  async deleteItems(ids: string[]) {
    const s = new Set(ids)
    write(this.k('items'), (await this.listItems()).filter((i) => !s.has(i.id)))
  }
  async listDecks() {
    return read<Deck[]>(this.k('decks'), []).sort((a, b) => b.updated_at.localeCompare(a.updated_at))
  }
  async saveDeck(deck: Omit<Deck, 'id' | 'created_at' | 'updated_at'> & { id?: string }) {
    const all = await this.listDecks()
    const now = new Date().toISOString()
    const existing = deck.id ? all.find((d) => d.id === deck.id) : undefined
    const saved: Deck = { ...deck, id: deck.id ?? uid(), created_at: existing?.created_at ?? now, updated_at: now } as Deck
    write(this.k('decks'), [saved, ...all.filter((d) => d.id !== saved.id)])
    return saved
  }
  async deleteDeck(id: string) {
    write(this.k('decks'), (await this.listDecks()).filter((d) => d.id !== id))
  }
  async listSnapshots() {
    return read<ValueSnapshot[]>(this.k('snapshots'), [])
  }
  async saveSnapshot(s: ValueSnapshot) {
    const all = (await this.listSnapshots()).filter((x) => x.day !== s.day)
    write(this.k('snapshots'), [...all, s].sort((a, b) => a.day.localeCompare(b.day)))
  }
  async getSettings() {
    return read<Partial<UserSettings>>(this.k('settings'), {})
  }
  async saveSettings(s: UserSettings) {
    write(this.k('settings'), s)
  }
  async langPrices() {
    return { configured: false, prices: {}, pending: 0 }
  }
}

export const backend: Backend = url && key ? new SupabaseBackend(url, key) : new LocalBackend()

/**
 * Cliente de Supabase compartido (null en modo local). Lo usa el módulo de mesas (src/game) para
 * sus RPC y canales Realtime, sin ampliar la interfaz Backend de la colección.
 */
export const supabaseClient: SupabaseClient | null = url && key ? (backend as SupabaseBackend).sb : null
