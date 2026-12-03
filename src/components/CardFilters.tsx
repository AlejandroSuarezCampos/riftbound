import { useMemo } from 'react'
import { normalize, sortByNumber, type Catalog } from '../lib/catalog'
import { DOMAINS, DOMAIN_COLOR, DOMAIN_ES, RARITIES, RARITY_ES, SET_KIND_ES, TYPES, TYPE_ES } from '../lib/constants'
import { marketPrice } from '../lib/pricing'
import type { Card } from '../lib/types'
import { useCatalog } from '../store'
import { FilterSheet, SearchInput } from './ui'
import { useIsMobile } from '../lib/hooks'

export interface FilterState {
  q: string
  set: string
  domain: string
  type: string
  rarity: string
  own: 'all' | 'owned' | 'missing'
  sort: 'num' | 'name' | 'priceDesc' | 'priceAsc' | 'energy'
}

export const EMPTY_FILTER: FilterState = { q: '', set: '', domain: '', type: '', rarity: '', own: 'all', sort: 'num' }

export function matches(cat: Catalog, c: Card, f: FilterState, owned?: Map<string, number>) {
  if (f.set) {
    if (f.set.startsWith('kind:')) {
      if (cat.setByCode.get(c.set)?.kind !== f.set.slice(5)) return false
    } else if (c.set !== f.set) return false
  }
  if (f.domain) {
    if (f.domain === 'none' ? c.domains?.length : !c.domains?.includes(f.domain)) return false
  }
  if (f.type) {
    if (f.type === 'Champion' ? c.supertype !== 'Champion' : f.type === 'Signature' ? c.supertype !== 'Signature' : c.type !== f.type) return false
  }
  if (f.rarity && c.rarity !== f.rarity) return false
  if (owned && f.own !== 'all') {
    const has = (owned.get(c.id) ?? 0) > 0
    if (f.own === 'owned' ? !has : has) return false
  }
  if (f.q) {
    const q = normalize(f.q)
    const hay = normalize(`${c.name} ${c.variant ?? ''} ${c.num ?? ''} ${c.tags?.join(' ') ?? ''} ${c.set}`)
    if (!q.split(' ').every((w) => hay.includes(w))) {
      if (!normalize(c.text ?? '').includes(q)) return false
    }
  }
  return true
}

export function useFiltered(cards: Card[], f: FilterState, owned?: Map<string, number>) {
  const cat = useCatalog()
  return useMemo(() => {
    const setIdx = new Map(cat.sets.map((s, i) => [s.code, i]))
    const out = cards.filter((c) => matches(cat, c, f, owned))
    const price = (c: Card) => marketPrice(cat, c, false) ?? -1
    switch (f.sort) {
      case 'name':
        out.sort((a, b) => a.name.localeCompare(b.name))
        break
      case 'priceDesc':
        out.sort((a, b) => price(b) - price(a))
        break
      case 'priceAsc':
        out.sort((a, b) => (price(a) < 0 ? 1e9 : price(a)) - (price(b) < 0 ? 1e9 : price(b)))
        break
      case 'energy':
        out.sort((a, b) => (a.energy ?? 99) - (b.energy ?? 99) || a.name.localeCompare(b.name))
        break
      default:
        out.sort((a, b) => (setIdx.get(a.set) ?? 0) - (setIdx.get(b.set) ?? 0) || sortByNumber(a, b))
    }
    return out
  }, [cat, cards, f, owned])
}

export function CardFilters({ value, onChange, showOwned = true, compact }: { value: FilterState; onChange: (f: FilterState) => void; showOwned?: boolean; compact?: boolean }) {
  const cat = useCatalog()
  const mobile = useIsMobile()
  const set = (patch: Partial<FilterState>) => onChange({ ...value, ...patch })
  const groups = (['main', 'special', 'promo'] as const).map((k) => ({ kind: k, sets: cat.sets.filter((s) => s.kind === k) }))

  const setSelect = (
    <select className="select" style={mobile ? undefined : { width: 'auto', maxWidth: 240 }} value={value.set} onChange={(e) => set({ set: e.target.value })} aria-label="Colección">
      <option value="">Todas las colecciones</option>
      {groups.map((g) => (
        <optgroup key={g.kind} label={SET_KIND_ES[g.kind]}>
          <option value={`kind:${g.kind}`}>Todas · {SET_KIND_ES[g.kind]}</option>
          {g.sets.map((s) => (
            <option key={s.code} value={s.code}>{s.name}</option>
          ))}
        </optgroup>
      ))}
    </select>
  )
  const raritySelect = (
    <select className="select" style={mobile ? undefined : { width: 'auto' }} value={value.rarity} onChange={(e) => set({ rarity: e.target.value })} aria-label="Rareza">
      <option value="">Cualquier rareza</option>
      {RARITIES.map((r) => <option key={r} value={r}>{RARITY_ES[r]}</option>)}
    </select>
  )
  const sortSelect = (
    <select className="select" style={mobile ? undefined : { width: 'auto' }} value={value.sort} onChange={(e) => set({ sort: e.target.value as FilterState['sort'] })} aria-label="Ordenar">
      <option value="num">Nº de colección</option>
      <option value="name">Nombre</option>
      <option value="priceDesc">Precio ↓</option>
      <option value="priceAsc">Precio ↑</option>
      <option value="energy">Coste</option>
    </select>
  )
  const chips = (
    <div className="filter-row">
      {showOwned &&
        (['owned', 'missing'] as const).map((o) => (
          <button key={o} className={`chip chip-btn ${value.own === o ? 'on' : ''}`} onClick={() => set({ own: value.own === o ? 'all' : o })}>
            {o === 'owned' ? 'Las tengo' : 'Me faltan'}
          </button>
        ))}
      {showOwned && <span style={{ width: 8, flex: 'none' }} />}
      {DOMAINS.map((d) => (
        <button key={d} className={`chip chip-btn ${value.domain === d ? 'on' : ''}`} onClick={() => set({ domain: value.domain === d ? '' : d })}>
          <span className="dot" style={{ background: DOMAIN_COLOR[d] }} /> {DOMAIN_ES[d]}
        </button>
      ))}
      <span style={{ width: 8, flex: 'none' }} />
      {[...TYPES, 'Champion', 'Signature'].map((t) => (
        <button key={t} className={`chip chip-btn ${value.type === t ? 'on' : ''}`} onClick={() => set({ type: value.type === t ? '' : t })}>
          {t === 'Champion' ? 'Campeón' : t === 'Signature' ? 'Signature' : TYPE_ES[t]}
        </button>
      ))}
    </div>
  )

  if (mobile) {
    const active = (value.set ? 1 : 0) + (value.rarity ? 1 : 0) + (value.sort !== 'num' ? 1 : 0)
    return (
      <>
        <div className="sticky-bar">
          <SearchInput value={value.q} onChange={(q) => set({ q })} placeholder="Buscar cartas" />
          <FilterSheet count={active} onReset={() => set({ set: '', rarity: '', sort: 'num' })}>
            <label className="field"><span>Colección</span>{setSelect}</label>
            {!compact && <label className="field"><span>Rareza</span>{raritySelect}</label>}
            <label className="field"><span>Ordenar por</span>{sortSelect}</label>
          </FilterSheet>
        </div>
        {chips}
      </>
    )
  }

  return (
    <>
      <div className="toolbar">
        <SearchInput value={value.q} onChange={(q) => set({ q })} placeholder="Buscar por nombre, número, campeón o texto" />
        {setSelect}
        {!compact && raritySelect}
        {sortSelect}
      </div>
      {chips}
    </>
  )
}
