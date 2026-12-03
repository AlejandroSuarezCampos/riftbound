import { useMemo, useRef, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { CardDetail, ItemEditor } from '../components/CardDetail'
import { CardImage, Empty, FilterSheet, Icon, SearchInput, Segmented, Switch, useIncremental } from '../components/ui'
import { haptic, useIsMobile } from '../lib/hooks'
import { cardLabel, normalize, sortByNumber, thumb } from '../lib/catalog'
import { CONDITIONS, LANGUAGES, SET_KIND_ES, eur, langFlag } from '../lib/constants'
import { download, parseCsv, toCsv } from '../lib/csv'
import { basePrinting } from '../lib/deck'
import { foilOnly, SOURCE_LABEL } from '../lib/pricing'
import type { Card, CollectionItem, Condition, NewCollectionItem } from '../lib/types'
import { useCatalog, useStore } from '../store'

type Tab = 'lista' | 'rapida' | 'importar'

export default function Collection() {
  const [params, setParams] = useSearchParams()
  const tab = (params.get('tab') as Tab) || 'lista'
  const setTab = (t: Tab) => setParams(t === 'lista' ? {} : { tab: t }, { replace: true })
  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1 className="page-title">Colección</h1>
          <div className="page-sub">Todo tu bulk, ordenado y valorado</div>
        </div>
        <Segmented<Tab>
          value={tab}
          onChange={setTab}
          options={[
            { value: 'lista', label: 'Mis cartas' },
            { value: 'rapida', label: 'Entrada rápida' },
            { value: 'importar', label: 'Importar / Exportar' },
          ]}
        />
      </div>
      {tab === 'lista' && <ItemList initialSort={(params.get('sort') as SortKey) ?? 'priceDesc'} />}
      {tab === 'rapida' && <QuickAdd />}
      {tab === 'importar' && <ImportExport />}
    </div>
  )
}

// ------------------------------------------------------------------ lista

type SortKey = 'priceDesc' | 'totalDesc' | 'name' | 'set' | 'recent'

function ItemList({ initialSort }: { initialSort: SortKey }) {
  const cat = useCatalog()
  const { items, priceOf, updateItem, removeItems, langStatus, refreshLangPrices, settings } = useStore()
  const [q, setQ] = useState('')
  const [set, setSet] = useState('')
  const [lang, setLang] = useState('')
  const [loc, setLoc] = useState('')
  const [foil, setFoil] = useState<'' | 'foil' | 'normal'>('')
  const [sort, setSort] = useState<SortKey>(initialSort)
  const [group, setGroup] = useState<'none' | 'set' | 'location'>('none')
  const [open, setOpen] = useState<Card | null>(null)
  const [editing, setEditing] = useState<string | null>(null)
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [moveTo, setMoveTo] = useState('')
  const [selecting, setSelecting] = useState(false)
  const mobile = useIsMobile()

  const locations = useMemo(() => [...new Set(items.map((i) => i.location).filter(Boolean))].sort(), [items])
  const setsInUse = useMemo(() => cat.sets.filter((s) => items.some((i) => cat.byId.get(i.card_id)?.set === s.code)), [cat, items])

  const rows = useMemo(() => {
    const nq = normalize(q)
    const setIdx = new Map(cat.sets.map((s, i) => [s.code, i]))
    const out = items
      .map((i) => ({ i, c: cat.byId.get(i.card_id), p: priceOf(i) }))
      .filter((r): r is { i: CollectionItem; c: Card; p: ReturnType<typeof priceOf> } => !!r.c)
      .filter(({ i, c }) => {
        if (set && c.set !== set) return false
        if (lang && i.lang !== lang) return false
        if (loc && i.location !== loc) return false
        if (foil && (foil === 'foil') !== i.foil) return false
        if (nq && !normalize(`${c.name} ${c.variant ?? ''} ${c.num ?? ''} ${i.notes} ${i.location}`).includes(nq)) return false
        return true
      })
    out.sort((a, b) => {
      switch (sort) {
        case 'priceDesc':
          return (b.p.price ?? -1) - (a.p.price ?? -1)
        case 'totalDesc':
          return (b.p.price ?? 0) * b.i.qty - (a.p.price ?? 0) * a.i.qty
        case 'name':
          return a.c.name.localeCompare(b.c.name)
        case 'recent':
          return b.i.created_at.localeCompare(a.i.created_at)
        default:
          return (setIdx.get(a.c.set) ?? 0) - (setIdx.get(b.c.set) ?? 0) || sortByNumber(a.c, b.c)
      }
    })
    return out
  }, [items, cat, priceOf, q, set, lang, loc, foil, sort])

  const totals = useMemo(() => rows.reduce((t, r) => ({ qty: t.qty + r.i.qty, value: t.value + (r.p.price ?? 0) * r.i.qty }), { qty: 0, value: 0 }), [rows])

  const grouped = useMemo(() => {
    if (group === 'none') return [{ key: '', label: '', rows }]
    const m = new Map<string, typeof rows>()
    for (const r of rows) {
      const k = group === 'set' ? r.c.set : r.i.location || 'Sin ubicación'
      if (!m.has(k)) m.set(k, [])
      m.get(k)!.push(r)
    }
    return [...m.entries()].map(([key, rs]) => ({ key, label: group === 'set' ? (cat.setByCode.get(key)?.name ?? key) : key, rows: rs }))
  }, [rows, group, cat])

  const { visible, sentinel } = useIncremental(group === 'none' ? rows : [], 150)

  if (!items.length) {
    return (
      <Empty title="Tu colección está vacía">
        Ve al catálogo o usa la <b>Entrada rápida</b> para empezar a meter cartas.
      </Empty>
    )
  }

  const toggle = (id: string) => setSelected((s) => {
    const n = new Set(s)
    if (n.has(id)) n.delete(id)
    else n.add(id)
    return n
  })

  const renderRow = ({ i, c, p }: (typeof rows)[number]) => (
    <div key={i.id}>
      <div className="list-row">
        {(!mobile || selecting) && <input type="checkbox" className="check" checked={selected.has(i.id)} onChange={() => toggle(i.id)} aria-label="Seleccionar" />}
        <div className="thumb clickable" onClick={() => setOpen(c)} style={{ cursor: 'pointer' }}>
          {thumb(c) && <img src={thumb(c)} alt="" loading="lazy" referrerPolicy="no-referrer" />}
        </div>
        <div className="list-main" onClick={() => setOpen(c)} style={{ cursor: 'pointer' }}>
          <div className="list-title">{cardLabel(c)}</div>
          <div className="list-sub">
            <span>{c.set} {c.num ?? ''}</span>
            <span className="chip">{langFlag(i.lang)}</span>
            <span className="chip">{i.condition}</span>
            {i.foil && <span className="chip foil">Foil</span>}
            {i.location && <span className="chip hide-sm">{i.location}</span>}
            {i.notes && <span className="faint hide-sm">{i.notes}</span>}
          </div>
        </div>
        <div style={{ textAlign: 'right' }} className="num">
          <div style={{ fontWeight: 600 }}>{eur(p.price === null ? null : p.price * i.qty)}</div>
          <div className="tiny muted" title={SOURCE_LABEL[p.source]}>
            {eur(p.price)} {p.source === 'lang' ? '· idioma' : p.source === 'override' ? '· manual' : ''}
          </div>
        </div>
        <div className="qty">
          <button onClick={() => updateItem(i.id, { qty: i.qty - 1 })} aria-label="Menos"><Icon name="minus" size={14} /></button>
          <span>{i.qty}</span>
          <button onClick={() => updateItem(i.id, { qty: i.qty + 1 })} aria-label="Más"><Icon name="plus" size={14} /></button>
        </div>
        <button className="btn icon hide-sm" onClick={() => setEditing(editing === i.id ? null : i.id)} aria-label="Editar"><Icon name="edit" size={15} /></button>
      </div>
      {editing === i.id && <ItemEditor id={i.id} onDone={() => setEditing(null)} />}
    </div>
  )

  const full = mobile ? undefined : { width: 'auto' as const }
  const setSel = (
    <select className="select" style={full} value={set} onChange={(e) => setSet(e.target.value)} aria-label="Colección">
      <option value="">Todas las colecciones</option>
      {setsInUse.map((s) => <option key={s.code} value={s.code}>{s.name}</option>)}
    </select>
  )
  const langSel = (
    <select className="select" style={full} value={lang} onChange={(e) => setLang(e.target.value)} aria-label="Idioma">
      <option value="">Todos los idiomas</option>
      {LANGUAGES.map((l) => <option key={l.code} value={l.code}>{l.name}</option>)}
    </select>
  )
  const locSel = locations.length > 0 && (
    <select className="select" style={full} value={loc} onChange={(e) => setLoc(e.target.value)} aria-label="Ubicación">
      <option value="">Todas las ubicaciones</option>
      {locations.map((l) => <option key={l} value={l}>{l}</option>)}
    </select>
  )
  const foilSel = (
    <select className="select" style={full} value={foil} onChange={(e) => setFoil(e.target.value as typeof foil)} aria-label="Acabado">
      <option value="">Foil y normal</option>
      <option value="foil">Solo foil</option>
      <option value="normal">Solo normal</option>
    </select>
  )
  const groupSel = (
    <select className={`select ${mobile ? '' : 'sm'}`} style={full} value={group} onChange={(e) => setGroup(e.target.value as typeof group)} aria-label="Agrupar">
      <option value="none">Sin agrupar</option>
      <option value="set">Agrupar por colección</option>
      <option value="location">Agrupar por ubicación</option>
    </select>
  )
  const sortSel = (
    <select className={`select ${mobile ? '' : 'sm'}`} style={full} value={sort} onChange={(e) => setSort(e.target.value as SortKey)} aria-label="Ordenar">
      <option value="priceDesc">Precio unitario ↓</option>
      <option value="totalDesc">Valor total ↓</option>
      <option value="set">Colección y número</option>
      <option value="name">Nombre</option>
      <option value="recent">Añadidas recientemente</option>
    </select>
  )
  const activeFilters = [set, lang, loc, foil].filter(Boolean).length + (group !== 'none' ? 1 : 0)

  return (
    <>
      {mobile ? (
        <div className="sticky-bar">
          <SearchInput value={q} onChange={setQ} placeholder="Buscar en tu colección" />
          <FilterSheet
            count={activeFilters}
            onReset={() => {
              setSet('')
              setLang('')
              setLoc('')
              setFoil('')
              setGroup('none')
            }}
          >
            <label className="field"><span>Colección</span>{setSel}</label>
            <div className="grid-2" style={{ gridTemplateColumns: '1fr 1fr', gap: 10 }}>
              <label className="field"><span>Idioma</span>{langSel}</label>
              <label className="field"><span>Acabado</span>{foilSel}</label>
            </div>
            {locSel && <label className="field"><span>Ubicación</span>{locSel}</label>}
            <label className="field"><span>Agrupar</span>{groupSel}</label>
            <label className="field"><span>Ordenar por</span>{sortSel}</label>
          </FilterSheet>
        </div>
      ) : (
        <div className="toolbar">
          <SearchInput value={q} onChange={setQ} placeholder="Buscar en tu colección" />
          {setSel}
          {langSel}
          {locSel}
          {foilSel}
        </div>
      )}
      <div className="row wrap" style={{ marginBottom: 14 }}>
        <span className="muted small">
          <b className="num" style={{ color: 'var(--text)' }}>{totals.qty.toLocaleString('es-ES')}</b> copias ·{' '}
          <b className="num" style={{ color: 'var(--text)' }}>{eur(totals.value)}</b>
        </span>
        {settings.priceMode === 'langMin' && langStatus.configured && (
          <button className="btn ghost sm" onClick={() => refreshLangPrices(true)} disabled={langStatus.loading}>
            <Icon name="refresh" size={14} /> {langStatus.loading ? 'Actualizando…' : mobile ? 'Precios' : 'Actualizar precios por idioma'}
          </button>
        )}
        {langStatus.pending > 0 && <span className="small muted">{langStatus.pending} precios pendientes</span>}
        <span className="spacer" />
        {mobile ? (
          <button
            className="btn ghost sm"
            onClick={() => {
              setSelecting((v) => !v)
              setSelected(new Set())
            }}
          >
            {selecting ? 'Listo' : 'Seleccionar'}
          </button>
        ) : (
          <>
            {groupSel}
            {sortSel}
          </>
        )}
      </div>

      {selected.size > 0 && (
        <div className="card row wrap selection-bar" style={{ marginBottom: 14, padding: '12px 16px' }}>
          <strong>{selected.size} seleccionadas</strong>
          <span className="spacer" />
          <input className="input sm" style={{ width: 180 }} list="locs" placeholder="Mover a ubicación…" value={moveTo} onChange={(e) => setMoveTo(e.target.value)} />
          <datalist id="locs">{locations.map((l) => <option key={l} value={l} />)}</datalist>
          <button
            className="btn sm"
            onClick={async () => {
              for (const id of selected) await updateItem(id, { location: moveTo.trim() })
              setSelected(new Set())
              setMoveTo('')
            }}
          >
            Mover
          </button>
          <button className="btn sm danger" onClick={() => { removeItems([...selected]); setSelected(new Set()) }}>
            <Icon name="trash" size={14} /> Eliminar
          </button>
          <button className="btn sm" onClick={() => { setSelected(new Set()); setSelecting(false) }}>Cancelar</button>
        </div>
      )}

      {group === 'none' ? (
        <div className="list">
          {visible.map(renderRow)}
          {sentinel}
        </div>
      ) : (
        grouped.map((g) => (
          <div key={g.key} style={{ marginBottom: 24 }}>
            <div className="section-title" style={{ fontSize: 17 }}>
              {g.label}
              <span className="small muted">
                {g.rows.reduce((s, r) => s + r.i.qty, 0)} copias · {eur(g.rows.reduce((s, r) => s + (r.p.price ?? 0) * r.i.qty, 0))}
              </span>
            </div>
            <div className="list">{g.rows.map(renderRow)}</div>
          </div>
        ))
      )}
      {open && <CardDetail key={open.id} card={open} onClose={() => setOpen(null)} />}
    </>
  )
}

// ------------------------------------------------------------------ entrada rápida

function QuickAdd() {
  const cat = useCatalog()
  const { addCopies, updateItem, items, settings, owned, priceOf } = useStore()
  const [q, setQ] = useState('')
  const [sel, setSel] = useState(0)
  const [set, setSet] = useState('')
  const [lang, setLang] = useState(settings.defaultLang)
  const [condition, setCondition] = useState<Condition>(settings.defaultCondition)
  const [foil, setFoil] = useState(false)
  const [showConfig, setShowConfig] = useState(false)
  const mobile = useIsMobile()
  const [location, setLocation] = useState('')
  const [log, setLog] = useState<{ id: string; card: Card; qty: number; foil: boolean; lang: string }[]>([])
  const input = useRef<HTMLInputElement>(null)
  const locations = useMemo(() => [...new Set(items.map((i) => i.location).filter(Boolean))].sort(), [items])

  const parsed = useMemo(() => {
    const m = q.trim().match(/^(\d+)\s*[x×]\s*(.*)$/i) || q.trim().match(/^(\d{1,2})\s+(.+)$/)
    return m ? { qty: Math.max(1, Number(m[1])), text: m[2] } : { qty: 1, text: q.trim() }
  }, [q])

  const results = useMemo(() => {
    const t = parsed.text
    if (!t) return []
    let pool = set ? cat.cards.filter((c) => c.set === set) : cat.cards
    if (/^\d+[a-z*]?$/i.test(t)) {
      const n = t.padStart(3, '0').toLowerCase()
      const byNum = pool.filter((c) => (c.num ?? '').toLowerCase().startsWith(n))
      if (byNum.length) return byNum.slice(0, 30)
    }
    const nq = normalize(t)
    const words = nq.split(' ')
    pool = pool.filter((c) => {
      const h = normalize(`${c.name} ${c.variant ?? ''} ${c.set} ${c.num ?? ''}`)
      return words.every((w) => h.includes(w))
    })
    const setIdx = new Map(cat.sets.map((s, i) => [s.code, i]))
    pool.sort((a, b) => {
      const sa = normalize(a.name).startsWith(nq) ? 0 : 1
      const sb = normalize(b.name).startsWith(nq) ? 0 : 1
      return sa - sb || (setIdx.get(a.set) ?? 0) - (setIdx.get(b.set) ?? 0) || (a.variant ? 1 : 0) - (b.variant ? 1 : 0) || sortByNumber(a, b)
    })
    return pool.slice(0, 30)
  }, [parsed.text, set, cat])

  const add = async (card: Card, forceFoil?: boolean) => {
    const f = forceFoil ?? (foil || foilOnly(cat, card))
    const item: NewCollectionItem = {
      card_id: card.id,
      qty: parsed.qty,
      foil: f,
      lang,
      condition,
      location: location.trim(),
      notes: '',
      purchase_price: null,
      price_override: null,
    }
    haptic(10)
    const saved = await addCopies([item], { silent: true })
    setLog((l) => [{ id: saved[0].id, card, qty: parsed.qty, foil: f, lang }, ...l].slice(0, 50))
    setQ('')
    setSel(0)
    input.current?.focus()
  }

  const undo = async (entry: (typeof log)[number], idx: number) => {
    const it = items.find((i) => i.id === entry.id)
    if (it) await updateItem(it.id, { qty: Math.max(0, it.qty - entry.qty) })
    setLog((l) => l.filter((_, i) => i !== idx))
  }

  const onKey = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      setSel((s) => Math.min(s + 1, results.length - 1))
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      setSel((s) => Math.max(s - 1, 0))
    } else if (e.key === 'Enter' && results[sel]) {
      e.preventDefault()
      add(results[sel], e.shiftKey ? true : undefined)
    } else if (e.key === 'Escape') setQ('')
  }

  const sessionCount = log.reduce((s, l) => s + l.qty, 0)
  const sessionValue = log.reduce((s, l) => s + (priceOf({ card_id: l.card.id, foil: l.foil, lang: l.lang, price_override: null }).price ?? 0) * l.qty, 0)

  return (
    <div className="grid-2 quick-layout" style={{ gridTemplateColumns: 'minmax(0, 1.5fr) minmax(0, 1fr)', alignItems: 'start' }}>
      <div className="stack">
        <div className="card" style={mobile ? { padding: 14 } : undefined}>
          {mobile && (
            <button className="quick-config-summary" onClick={() => setShowConfig((v) => !v)} aria-expanded={showConfig}>
              <span className="chip accent">{set ? cat.setByCode.get(set)?.name : 'Todas'}</span>
              <span className="chip">{langFlag(lang)}</span>
              <span className="chip">{condition}</span>
              <span className={`chip ${foil ? 'foil' : ''}`}>{foil ? 'Foil' : 'Normal'}</span>
              {location && <span className="chip">{location}</span>}
              <span className="spacer" />
              <span className="small" style={{ color: 'var(--accent-text)', fontWeight: 600 }}>{showConfig ? 'Listo' : 'Cambiar'}</span>
            </button>
          )}
          {(!mobile || showConfig) && (
          <>
          <div className="grid-4" style={{ gap: 10, marginTop: mobile ? 14 : 0 }}>
            <label className="field">
              <span>Colección</span>
              <select className="select sm" value={set} onChange={(e) => setSet(e.target.value)}>
                <option value="">Todas</option>
                {(['main', 'special', 'promo'] as const).map((k) => (
                  <optgroup key={k} label={SET_KIND_ES[k]}>
                    {cat.sets.filter((s) => s.kind === k).map((s) => <option key={s.code} value={s.code}>{s.name}</option>)}
                  </optgroup>
                ))}
              </select>
            </label>
            <label className="field">
              <span>Idioma</span>
              <select className="select sm" value={lang} onChange={(e) => setLang(e.target.value)}>
                {LANGUAGES.map((l) => <option key={l.code} value={l.code}>{l.name}</option>)}
              </select>
            </label>
            <label className="field">
              <span>Estado</span>
              <select className="select sm" value={condition} onChange={(e) => setCondition(e.target.value as Condition)}>
                {CONDITIONS.map((c) => <option key={c.code} value={c.code}>{c.code} · {c.name}</option>)}
              </select>
            </label>
            <label className="field">
              <span>Ubicación</span>
              <input className="input sm" list="qlocs" value={location} onChange={(e) => setLocation(e.target.value)} placeholder="Opcional" />
              <datalist id="qlocs">{locations.map((l) => <option key={l} value={l} />)}</datalist>
            </label>
          </div>
          <div className="row" style={{ marginTop: 12 }}>
            <Switch on={foil} onChange={setFoil} label="Foil" /> <span className="small">Foil</span>
            <span className="spacer" />
            <span className="small muted hide-sm">
              <span className="kbd">↑↓</span> elegir · <span className="kbd">Enter</span> añadir · <span className="kbd">⇧ Enter</span> foil · <span className="kbd">3 jinx</span> cantidad
            </span>
          </div>
          </>
          )}
        </div>

        <div className={mobile ? 'sticky-bar' : undefined} style={mobile ? { marginBottom: 0 } : undefined}>
        <SearchInput
          inputRef={input}
          value={q}
          onChange={(v) => {
            setQ(v)
            setSel(0)
          }}
          onKeyDown={onKey}
          autoFocus
          placeholder={set ? (mobile ? 'Nombre o nº (p. ej. 45)' : 'Nombre o número de colección (p. ej. 45)') : mobile ? 'Nombre de la carta · "3 jinx"' : 'Escribe el nombre de la carta'}
        />
        </div>

        {results.length > 0 && (
          <div className="list quick-results">
            {results.map((c, idx) => (
              <div key={c.id} className={`list-row clickable quick-row ${idx === sel ? 'sel' : ''}`} onMouseMove={() => sel !== idx && setSel(idx)} onClick={() => add(c)}>
                <div className="thumb">{thumb(c) && <img src={thumb(c)} alt="" loading="lazy" referrerPolicy="no-referrer" />}</div>
                <div className="list-main">
                  <div className="list-title">{cardLabel(c)}</div>
                  <div className="list-sub">
                    <span>{cat.setByCode.get(c.set)?.name} · {c.num ?? 's/n'}</span>
                    {c.rarity && <span className="chip">{c.rarity}</span>}
                    {(owned.get(c.id) ?? 0) > 0 && <span className="chip ok">tienes {owned.get(c.id)}</span>}
                  </div>
                </div>
                <span className="small num muted">{eur(priceOf({ card_id: c.id, foil: foil || foilOnly(cat, c), lang, price_override: null }).price)}</span>
                <span className="btn sm primary">+{parsed.qty}</span>
              </div>
            ))}
          </div>
        )}
        {q && !results.length && <div className="muted small" style={{ padding: 12 }}>No hay cartas que coincidan.</div>}
      </div>

      <div className="card session-card" style={{ position: 'sticky', top: 72 }}>
        <div className="row">
          <strong>Esta sesión</strong>
          <span className="spacer" />
          <span className="small muted num">{sessionCount} copias · {eur(sessionValue)}</span>
        </div>
        {log.length === 0 ? (
          <div className="muted small" style={{ marginTop: 12 }}>Las cartas que añadas aparecerán aquí, con opción de deshacer.</div>
        ) : (
          <div style={{ marginTop: 10, maxHeight: 520, overflow: 'auto' }}>
            {log.map((l, idx) => (
              <div className="row" key={idx} style={{ padding: '6px 0', borderBottom: '1px solid var(--sep)' }}>
                <div style={{ width: 28, flex: 'none' }}><CardImage card={l.card} /></div>
                <div className="list-main">
                  <div className="small list-title">{l.qty}× {cardLabel(l.card)}</div>
                  <div className="tiny muted">{l.card.set} {l.card.num ?? ''} · {langFlag(l.lang)}{l.foil ? ' · foil' : ''}</div>
                </div>
                <button className="btn sm ghost" onClick={() => undo(l, idx)}>Deshacer</button>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}

// ------------------------------------------------------------------ importar / exportar

function ImportExport() {
  const cat = useCatalog()
  const { items, priceOf, addCopies, settings } = useStore()
  const [text, setText] = useState('')
  const [preview, setPreview] = useState<{ ok: NewCollectionItem[]; bad: string[] } | null>(null)
  const [busy, setBusy] = useState(false)

  const exportCsv = () => {
    const rows: (string | number | boolean | null)[][] = [
      ['card_id', 'set', 'number', 'name', 'variant', 'qty', 'foil', 'lang', 'condition', 'location', 'notes', 'purchase_price', 'price_override', 'unit_price_eur', 'total_eur'],
    ]
    for (const i of items) {
      const c = cat.byId.get(i.card_id)
      const p = priceOf(i).price
      rows.push([i.card_id, c?.set ?? '', c?.num ?? '', c?.name ?? '', c?.variant ?? '', i.qty, i.foil, i.lang, i.condition, i.location, i.notes, i.purchase_price, i.price_override, p, p === null ? null : Math.round(p * i.qty * 100) / 100])
    }
    download(`riftvault-coleccion-${new Date().toISOString().slice(0, 10)}.csv`, toCsv(rows))
  }

  const exportMissing = () => {
    const rows: (string | number | null)[][] = [['set', 'number', 'name', 'variant', 'price_eur']]
    for (const c of cat.cards) {
      if (items.some((i) => i.card_id === c.id)) continue
      const p = c.cm ? cat.prices.get(c.cm) : undefined
      rows.push([c.set, c.num ?? '', c.name, c.variant ?? '', p?.low ?? p?.lowFoil ?? null])
    }
    download(`riftvault-me-faltan-${new Date().toISOString().slice(0, 10)}.csv`, toCsv(rows))
  }

  const analyse = (raw: string) => {
    const ok: NewCollectionItem[] = []
    const bad: string[] = []
    const base = (): NewCollectionItem => ({ card_id: '', qty: 1, foil: false, lang: settings.defaultLang, condition: settings.defaultCondition, location: '', notes: '', purchase_price: null, price_override: null })
    const rows = parseCsv(raw)
    const header = rows[0]?.map((h) => normalize(h).replace(/ /g, '_')) ?? []
    const isCsv = header.includes('card_id') || (header.includes('name') && rows.length > 1) || header.includes('nombre')
    if (isCsv) {
      const col = (...names: string[]) => header.findIndex((h) => names.includes(h))
      const ci = {
        id: col('card_id', 'id'), name: col('name', 'nombre', 'card', 'carta'), set: col('set', 'expansion', 'coleccion'), num: col('number', 'numero', 'num', 'collector_number'),
        qty: col('qty', 'quantity', 'cantidad', 'count', 'copias'), foil: col('foil'), lang: col('lang', 'language', 'idioma'), cond: col('condition', 'estado'),
        loc: col('location', 'ubicacion'), notes: col('notes', 'notas'), pp: col('purchase_price', 'precio_compra'), po: col('price_override', 'precio_manual'),
      }
      for (const r of rows.slice(1)) {
        const g = (i: number) => (i >= 0 ? (r[i] ?? '').trim() : '')
        let card = ci.id >= 0 ? cat.byId.get(g(ci.id)) : undefined
        if (!card && ci.name >= 0) {
          const nm = normalize(g(ci.name))
          const set = g(ci.set).toUpperCase()
          const num = g(ci.num)
          card =
            cat.cards.find((c) => normalize(c.name) === nm && (!set || c.set === set) && (!num || (c.num ?? '').startsWith(num.padStart(3, '0')))) ??
            basePrinting(cat, g(ci.name))
        }
        if (!card) {
          bad.push(r.join(', '))
          continue
        }
        const langRaw = g(ci.lang).toLowerCase()
        const lang = LANGUAGES.find((l) => l.code === langRaw || normalize(l.name) === normalize(langRaw) || l.flag.toLowerCase() === langRaw)?.code
        const cond = CONDITIONS.find((c) => c.code === g(ci.cond).toUpperCase())?.code
        const num = (s: string) => (s ? Number(s.replace(',', '.')) : null)
        ok.push({
          ...base(),
          card_id: card.id,
          qty: Math.max(1, Number(g(ci.qty)) || 1),
          foil: /^(1|true|si|sí|yes|foil|y)$/i.test(g(ci.foil)),
          lang: lang ?? settings.defaultLang,
          condition: cond ?? settings.defaultCondition,
          location: g(ci.loc),
          notes: g(ci.notes),
          purchase_price: num(g(ci.pp)),
          price_override: num(g(ci.po)),
        })
      }
    } else {
      for (const line of raw.split(/\r?\n/)) {
        const l = line.trim()
        if (!l) continue
        const m = l.match(/^(\d+)\s*x?\s+(.+)$/i)
        const qty = m ? Number(m[1]) : 1
        let name = (m ? m[2] : l).trim()
        const foil = /\bfoil\b/i.test(name)
        name = name.replace(/\bfoil\b/i, '').trim()
        const card = basePrinting(cat, name.replace(/\s+-\s+/, ', '))
        if (!card) bad.push(l)
        else ok.push({ ...base(), card_id: card.id, qty, foil: foil || foilOnly(cat, card) })
      }
    }
    setPreview({ ok, bad })
  }

  const onFile = async (f: File | undefined) => {
    if (!f) return
    const t = await f.text()
    setText(t)
    analyse(t)
  }

  return (
    <div className="grid-2" style={{ alignItems: 'start' }}>
      <div className="card stack">
        <strong style={{ fontSize: 17 }}>Exportar</strong>
        <p className="muted small" style={{ margin: 0 }}>Descarga tu colección completa en CSV (compatible con Excel y Numbers), con precio actual por carta.</p>
        <div className="row wrap">
          <button className="btn primary" onClick={exportCsv} disabled={!items.length}><Icon name="download" size={16} /> Colección (CSV)</button>
          <button className="btn" onClick={exportMissing}><Icon name="download" size={16} /> Cartas que me faltan</button>
        </div>
      </div>
      <div className="card stack">
        <strong style={{ fontSize: 17 }}>Importar</strong>
        <p className="muted small" style={{ margin: 0 }}>
          Sube un CSV (exportado de aquí o con columnas <span className="kbd">name</span>, <span className="kbd">set</span>, <span className="kbd">number</span>, <span className="kbd">qty</span>, <span className="kbd">foil</span>, <span className="kbd">lang</span>, <span className="kbd">condition</span>…) o pega una lista tipo <span className="kbd">3 Jinx, Loose Cannon</span>.
        </p>
        <input type="file" accept=".csv,.txt,text/csv,text/plain" onChange={(e) => onFile(e.target.files?.[0])} />
        <textarea className="textarea" value={text} onChange={(e) => setText(e.target.value)} placeholder={'4 Blazing Scorcher\n2 Jinx, Loose Cannon foil\n1 Ahri, Nine-Tailed Fox'} />
        <div className="row">
          <button className="btn" onClick={() => analyse(text)} disabled={!text.trim()}>Revisar</button>
          {preview && (
            <button
              className="btn primary"
              disabled={!preview.ok.length || busy}
              onClick={async () => {
                setBusy(true)
                await addCopies(preview.ok)
                setBusy(false)
                setPreview(null)
                setText('')
              }}
            >
              <Icon name="upload" size={16} /> Importar {preview.ok.reduce((s, i) => s + i.qty, 0)} copias
            </button>
          )}
        </div>
        {preview && (
          <div className="small">
            <div className="pos">{preview.ok.length} líneas reconocidas</div>
            {preview.bad.length > 0 && (
              <div className="neg" style={{ marginTop: 6 }}>
                {preview.bad.length} sin reconocer:
                <ul style={{ margin: '4px 0 0', paddingLeft: 18 }}>
                  {preview.bad.slice(0, 12).map((b, i) => <li key={i}>{b}</li>)}
                </ul>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  )
}
