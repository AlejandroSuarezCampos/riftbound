import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { backend, type User } from './lib/backend'
import { loadCatalog, type Catalog } from './lib/catalog'
import { langKey, unitPrice } from './lib/pricing'
import type { CollectionItem, Deck, LangPrice, NewCollectionItem, UserSettings, ValueSnapshot } from './lib/types'

export const DEFAULT_SETTINGS: UserSettings = { priceMode: 'langMin', defaultLang: 'en', defaultCondition: 'NM', theme: 'system', style: 'wrapped' }

interface Toast {
  id: number
  text: string
  action?: { label: string; run: () => void }
}

interface Store {
  catalog: Catalog | null
  user: User | null
  authReady: boolean
  items: CollectionItem[]
  decks: Deck[]
  snapshots: ValueSnapshot[]
  settings: UserSettings
  langPrices: Record<string, LangPrice>
  langStatus: { configured: boolean | null; loading: boolean; pending: number }
  loading: boolean
  /** copias por card_id */
  owned: Map<string, number>
  /** copias por nombre de carta (todas las ediciones) */
  ownedByName: Map<string, number>
  value: number
  priceOf: (i: Pick<CollectionItem, 'card_id' | 'foil' | 'lang' | 'price_override'>) => ReturnType<typeof unitPrice>
  addCopies: (items: NewCollectionItem[], opts?: { silent?: boolean }) => Promise<CollectionItem[]>
  updateItem: (id: string, patch: Partial<NewCollectionItem>) => Promise<void>
  removeItems: (ids: string[]) => Promise<void>
  saveDeck: (d: Omit<Deck, 'id' | 'created_at' | 'updated_at'> & { id?: string }) => Promise<Deck>
  deleteDeck: (id: string) => Promise<void>
  setSettings: (s: Partial<UserSettings>) => void
  refreshLangPrices: (force?: boolean) => Promise<void>
  toast: (text: string, action?: Toast['action']) => void
  toasts: Toast[]
}

const Ctx = createContext<Store | null>(null)
export const useStore = () => {
  const s = useContext(Ctx)
  if (!s) throw new Error('Store fuera de contexto')
  return s
}
export const useCatalog = () => useStore().catalog!

const THEME_KEY = 'riftvault:theme'
const STYLE_KEY = 'riftvault:style'

export function applyTheme(t: UserSettings['theme'], style: UserSettings['style']) {
  const root = document.documentElement
  if (t === 'system') root.removeAttribute('data-theme')
  else root.setAttribute('data-theme', t)
  root.setAttribute('data-style', style)
  const dark = style === 'wrapped' || t === 'dark' || (t === 'system' && window.matchMedia('(prefers-color-scheme: dark)').matches)
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', style === 'wrapped' ? '#0a0a0c' : dark ? '#000000' : '#f5f5f7')
  try {
    localStorage.setItem(THEME_KEY, t)
    localStorage.setItem(STYLE_KEY, style)
  } catch {
    /* ignore */
  }
}

/** Fusiona copias idénticas (misma carta, idioma, foil, estado, ubicación y precios) */
export function sameCopy(a: NewCollectionItem, b: NewCollectionItem) {
  return (
    a.card_id === b.card_id &&
    a.foil === b.foil &&
    a.lang === b.lang &&
    a.condition === b.condition &&
    a.location === b.location &&
    a.notes === b.notes &&
    a.price_override === b.price_override &&
    a.purchase_price === b.purchase_price
  )
}

export function StoreProvider({ children }: { children: ReactNode }) {
  const [catalog, setCatalog] = useState<Catalog | null>(null)
  const [user, setUser] = useState<User | null>(null)
  const [authReady, setAuthReady] = useState(false)
  const [items, setItems] = useState<CollectionItem[]>([])
  const [decks, setDecks] = useState<Deck[]>([])
  const [snapshots, setSnapshots] = useState<ValueSnapshot[]>([])
  const [settings, setSettingsState] = useState<UserSettings>(() => {
    let theme: UserSettings['theme'] = 'system'
    let style: UserSettings['style'] = DEFAULT_SETTINGS.style
    try {
      theme = (localStorage.getItem(THEME_KEY) as UserSettings['theme']) || 'system'
      style = (localStorage.getItem(STYLE_KEY) as UserSettings['style']) || style
    } catch {
      /* ignore */
    }
    return { ...DEFAULT_SETTINGS, theme, style }
  })
  const [langPrices, setLangPrices] = useState<Record<string, LangPrice>>({})
  const [langStatus, setLangStatus] = useState<Store['langStatus']>({ configured: null, loading: false, pending: 0 })
  const [loading, setLoading] = useState(false)
  const [toasts, setToasts] = useState<Toast[]>([])
  const toastId = useRef(0)

  const toast = useCallback((text: string, action?: Toast['action']) => {
    const id = ++toastId.current
    setToasts((t) => [...t.slice(-2), { id, text, action }])
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), action ? 6000 : 3000)
  }, [])

  useEffect(() => {
    applyTheme(settings.theme, settings.style)
  }, [settings.theme, settings.style])

  useEffect(() => {
    loadCatalog().then(setCatalog)
    backend.getUser().then((u) => {
      setUser(u)
      setAuthReady(true)
    })
    return backend.onAuthChange((u) => {
      setUser((prev) => (prev?.id === u?.id ? prev : u))
      setAuthReady(true)
    })
  }, [])

  useEffect(() => {
    if (!user) {
      setItems([])
      setDecks([])
      setSnapshots([])
      return
    }
    setLoading(true)
    Promise.all([backend.listItems(), backend.listDecks(), backend.listSnapshots(), backend.getSettings()])
      .then(([i, d, s, st]) => {
        setItems(i)
        setDecks(d)
        setSnapshots(s)
        setSettingsState((cur) => ({ ...cur, ...st, theme: st.theme ?? cur.theme, style: st.style ?? cur.style }))
      })
      .catch((e) => toast(`Error cargando datos: ${e.message ?? e}`))
      .finally(() => setLoading(false))
  }, [user, toast])

  const priceOf = useCallback(
    (i: Pick<CollectionItem, 'card_id' | 'foil' | 'lang' | 'price_override'>) =>
      catalog ? unitPrice(catalog, i, settings.priceMode, langPrices) : { price: null, source: 'none' as const },
    [catalog, settings.priceMode, langPrices],
  )

  const { owned, ownedByName, value } = useMemo(() => {
    const owned = new Map<string, number>()
    const ownedByName = new Map<string, number>()
    let value = 0
    for (const i of items) {
      owned.set(i.card_id, (owned.get(i.card_id) ?? 0) + i.qty)
      const c = catalog?.byId.get(i.card_id)
      if (c) ownedByName.set(c.name, (ownedByName.get(c.name) ?? 0) + i.qty)
      value += (priceOf(i).price ?? 0) * i.qty
    }
    return { owned, ownedByName, value: Math.round(value * 100) / 100 }
  }, [items, catalog, priceOf])

  // Precio mínimo por idioma (edge function de Supabase)
  const refreshLangPrices = useCallback(
    async (force = false) => {
      if (!catalog || backend.mode !== 'supabase' || !user) {
        setLangStatus({ configured: false, loading: false, pending: 0 })
        return
      }
      const req = new Map<string, { cm: number; lang: string; foil: boolean }>()
      for (const i of items) {
        const c = catalog.byId.get(i.card_id)
        if (c?.cm) req.set(langKey(c.cm, i.lang, i.foil), { cm: c.cm, lang: i.lang, foil: i.foil })
      }
      if (!req.size) return
      setLangStatus((s) => ({ ...s, loading: true }))
      try {
        const all = [...req.values()]
        let pending = 0
        let configured = false
        for (let i = 0; i < all.length; i += 300) {
          const r = await backend.langPrices(all.slice(i, i + 300), force)
          setLangPrices((p) => ({ ...p, ...r.prices }))
          configured = r.configured
          pending += r.pending
          if (!r.configured) break
        }
        setLangStatus({ configured, loading: false, pending })
      } catch {
        setLangStatus({ configured: false, loading: false, pending: 0 })
      }
    },
    [catalog, items, user],
  )

  const itemsKey = useMemo(() => [...new Set(items.map((i) => `${i.card_id}|${i.lang}|${i.foil}`))].sort().join(','), [items])
  useEffect(() => {
    if (settings.priceMode !== 'langMin') return
    const t = setTimeout(() => refreshLangPrices(false), 600)
    return () => clearTimeout(t)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [itemsKey, settings.priceMode, catalog])

  // Guarda una foto diaria del valor de la colección
  useEffect(() => {
    if (!user || loading || !catalog || !items.length) return
    const day = new Date().toISOString().slice(0, 10)
    const cards = items.reduce((s, i) => s + i.qty, 0)
    const t = setTimeout(() => {
      const snap = { day, value, cards }
      backend.saveSnapshot(snap).catch(() => {})
      setSnapshots((s) => [...s.filter((x) => x.day !== day), snap].sort((a, b) => a.day.localeCompare(b.day)))
    }, 2500)
    return () => clearTimeout(t)
  }, [user, loading, catalog, items, value])

  const addCopies = useCallback(
    async (news: NewCollectionItem[], opts?: { silent?: boolean }) => {
      // fusiona con filas idénticas existentes
      const toInsert: NewCollectionItem[] = []
      const updates = new Map<string, number>()
      for (const n of news) {
        const ex = items.find((i) => sameCopy(i, n))
        if (ex) updates.set(ex.id, (updates.get(ex.id) ?? ex.qty) + n.qty)
        else {
          const pend = toInsert.find((p) => sameCopy(p, n))
          if (pend) pend.qty += n.qty
          else toInsert.push({ ...n })
        }
      }
      const updated: CollectionItem[] = []
      for (const [id, qty] of updates) updated.push(await backend.updateItem(id, { qty }))
      const inserted = toInsert.length ? await backend.addItems(toInsert) : []
      setItems((cur) => [...cur.map((i) => updated.find((u) => u.id === i.id) ?? i), ...inserted])
      if (!opts?.silent) {
        const n = news.reduce((s, x) => s + x.qty, 0)
        toast(`${n} ${n === 1 ? 'copia añadida' : 'copias añadidas'}`)
      }
      return [...updated, ...inserted]
    },
    [items, toast],
  )

  const updateItem = useCallback(async (id: string, patch: Partial<NewCollectionItem>) => {
    if (patch.qty === 0) {
      await backend.deleteItems([id])
      setItems((cur) => cur.filter((i) => i.id !== id))
      return
    }
    setItems((cur) => cur.map((i) => (i.id === id ? { ...i, ...patch } : i)))
    const saved = await backend.updateItem(id, patch)
    setItems((cur) => cur.map((i) => (i.id === id ? saved : i)))
  }, [])

  const removeItems = useCallback(
    async (ids: string[]) => {
      const removed = items.filter((i) => ids.includes(i.id))
      await backend.deleteItems(ids)
      setItems((cur) => cur.filter((i) => !ids.includes(i.id)))
      toast(`${removed.length === 1 ? 'Entrada eliminada' : `${removed.length} entradas eliminadas`}`, {
        label: 'Deshacer',
        run: async () => {
          const back = await backend.addItems(removed.map(({ id: _id, created_at: _c, updated_at: _u, ...rest }) => rest))
          setItems((cur) => [...cur, ...back])
        },
      })
    },
    [items, toast],
  )

  const saveDeck = useCallback(async (d: Omit<Deck, 'id' | 'created_at' | 'updated_at'> & { id?: string }) => {
    const saved = await backend.saveDeck(d)
    setDecks((cur) => [saved, ...cur.filter((x) => x.id !== saved.id)])
    return saved
  }, [])

  const deleteDeck = useCallback(async (id: string) => {
    await backend.deleteDeck(id)
    setDecks((cur) => cur.filter((d) => d.id !== id))
  }, [])

  const setSettings = useCallback(
    (s: Partial<UserSettings>) => {
      setSettingsState((cur) => {
        const next = { ...cur, ...s }
        if (user) backend.saveSettings(next).catch(() => {})
        return next
      })
    },
    [user],
  )

  const value_: Store = {
    catalog,
    user,
    authReady,
    items,
    decks,
    snapshots,
    settings,
    langPrices,
    langStatus,
    loading,
    owned,
    ownedByName,
    value,
    priceOf,
    addCopies,
    updateItem,
    removeItems,
    saveDeck,
    deleteDeck,
    setSettings,
    refreshLangPrices,
    toast,
    toasts,
  }
  return <Ctx.Provider value={value_}>{children}</Ctx.Provider>
}
