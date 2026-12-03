import { useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import { CardDetail } from '../components/CardDetail'
import { CardFilters, EMPTY_FILTER, useFiltered, type FilterState } from '../components/CardFilters'
import { CardGrid } from '../components/CardGrid'
import { Columns, HBars } from '../components/charts'
import { CardImage, Domains, Empty, Icon, Modal, Segmented, Switch } from '../components/ui'
import { haptic, useIsMobile } from '../lib/hooks'
import type { Catalog } from '../lib/catalog'
import { DOMAINS, DOMAIN_COLOR, DOMAIN_ES, TYPE_ES, eur } from '../lib/constants'
import { download } from '../lib/csv'
import { count, exportText, importText, LIMITS, mainCount, validate, ZONE_ES, zoneFor } from '../lib/deck'
import { foilOnly, marketPrice } from '../lib/pricing'
import type { Card, Deck, DeckCard, DeckZone } from '../lib/types'
import { useCatalog, useStore } from '../store'

/** Precio más barato entre todas las impresiones de cada nombre */
function cheapestByName(cat: Catalog) {
  const m = new Map<string, number>()
  for (const c of cat.cards) {
    const p = marketPrice(cat, c, foilOnly(cat, c))
    if (p === null) continue
    const cur = m.get(c.name)
    if (cur === undefined || p < cur) m.set(c.name, p)
  }
  return m
}
let cheapCache: { cat: Catalog; m: Map<string, number> } | null = null
const cheapest = (cat: Catalog) => {
  if (cheapCache?.cat !== cat) cheapCache = { cat, m: cheapestByName(cat) }
  return cheapCache.m
}

export function allLines(deck: Pick<Deck, 'cards' | 'legend' | 'champion'>): DeckCard[] {
  const extra: DeckCard[] = []
  if (deck.legend) extra.push({ card_id: deck.legend, qty: 1, zone: 'main' })
  if (deck.champion) extra.push({ card_id: deck.champion, qty: 1, zone: 'main' })
  return [...extra, ...deck.cards]
}

export function useDeckEconomy(deck: Pick<Deck, 'cards' | 'legend' | 'champion'>) {
  const cat = useCatalog()
  const { ownedByName } = useStore()
  return useMemo(() => {
    const cheap = cheapest(cat)
    const need = new Map<string, number>()
    for (const l of allLines(deck)) {
      const c = cat.byId.get(l.card_id)
      if (c) need.set(c.name, (need.get(c.name) ?? 0) + l.qty)
    }
    let total = 0
    let missingQty = 0
    let missingCost = 0
    const missing: { name: string; qty: number; price: number | null }[] = []
    for (const [name, q] of need) {
      const p = cheap.get(name) ?? null
      total += (p ?? 0) * q
      const miss = Math.max(0, q - (ownedByName.get(name) ?? 0))
      if (miss) {
        missingQty += miss
        missingCost += (p ?? 0) * miss
        missing.push({ name, qty: miss, price: p })
      }
    }
    missing.sort((a, b) => (b.price ?? 0) * b.qty - (a.price ?? 0) * a.qty)
    return { total, missingQty, missingCost, missing }
  }, [cat, deck, ownedByName])
}

export default function DeckEditor() {
  const { id } = useParams()
  const { decks, loading } = useStore()
  const deck = decks.find((d) => d.id === id)
  if (!deck) return <div className="page">{loading ? null : <Empty title="Mazo no encontrado" />}</div>
  return <Editor key={deck.id} initial={deck} />
}

function Editor({ initial }: { initial: Deck }) {
  const cat = useCatalog()
  const { saveDeck, deleteDeck, ownedByName, toast } = useStore()
  const nav = useNavigate()
  const [deck, setDeck] = useState(initial)
  const [saved, setSaved] = useState(true)
  const [f, setF] = useState<FilterState>({ ...EMPTY_FILTER })
  const [identityOnly, setIdentityOnly] = useState(true)
  const [uniqueOnly, setUniqueOnly] = useState(true)
  const [open, setOpen] = useState<Card | null>(null)
  const [showText, setShowText] = useState<'export' | 'import' | null>(null)
  const [text, setText] = useState('')
  const mobile = useIsMobile()
  const [mtab, setMtab] = useState<'deck' | 'add' | 'stats'>('deck')
  const show = (t: 'deck' | 'add' | 'stats') => (mobile && mtab !== t ? { display: 'none' } : undefined)
  const first = useRef(true)

  // autoguardado
  useEffect(() => {
    if (first.current) {
      first.current = false
      return
    }
    setSaved(false)
    const t = setTimeout(async () => {
      await saveDeck({ id: deck.id, name: deck.name, description: deck.description, legend: deck.legend, champion: deck.champion, cards: deck.cards })
      setSaved(true)
    }, 800)
    return () => clearTimeout(t)
  }, [deck, saveDeck])

  const legend = deck.legend ? cat.byId.get(deck.legend) : undefined
  const champion = deck.champion ? cat.byId.get(deck.champion) : undefined
  const identity = useMemo(() => new Set(legend?.domains ?? []), [legend])
  const issues = useMemo(() => validate(cat, deck), [cat, deck])
  const eco = useDeckEconomy(deck)

  // catálogo de la izquierda
  const pool = useMemo(() => {
    let cs = cat.cards.filter((c) => c.supertype !== 'Token')
    if (identityOnly && legend) cs = cs.filter((c) => c.type === 'Legend' || (c.domains ?? []).every((d) => identity.has(d)))
    if (uniqueOnly) {
      const seen = new Set<string>()
      const kindRank = (c: Card) => ({ main: 0, special: 1, promo: 2 })[cat.setByCode.get(c.set)?.kind ?? 'promo']
      cs = [...cs].sort((a, b) => kindRank(a) - kindRank(b) || (a.variant ? 1 : 0) - (b.variant ? 1 : 0) || (a.approx ? 1 : 0) - (b.approx ? 1 : 0))
      cs = cs.filter((c) => (seen.has(c.name) ? false : (seen.add(c.name), true)))
    }
    return cs
  }, [cat, identityOnly, uniqueOnly, legend, identity])
  const cards = useFiltered(pool, f)

  const inDeck = useMemo(() => {
    const m = new Map<string, number>()
    for (const l of allLines(deck)) {
      const c = cat.byId.get(l.card_id)
      if (c) m.set(c.name, (m.get(c.name) ?? 0) + l.qty)
    }
    return m
  }, [cat, deck])

  const update = (patch: Partial<Deck>) => setDeck((d) => ({ ...d, ...patch }))

  const addCard = (c: Card, zone?: DeckZone) => {
    if (c.type === 'Legend') {
      update({ legend: c.id })
      return
    }
    if (!zone && c.supertype === 'Champion' && !deck.champion && legend && (c.tags ?? []).some((t) => legend.tags?.includes(t))) {
      update({ champion: c.id })
      toast(`${c.name} es tu campeón elegido`)
      return
    }
    const z = zone ?? zoneFor(c)
    setDeck((d) => {
      const ex = d.cards.find((x) => x.card_id === c.id && x.zone === z)
      const cards = ex ? d.cards.map((x) => (x === ex ? { ...x, qty: x.qty + 1 } : x)) : [...d.cards, { card_id: c.id, qty: 1, zone: z }]
      return { ...d, cards }
    })
  }

  const changeQty = (line: DeckCard, delta: number) =>
    setDeck((d) => ({
      ...d,
      cards: d.cards
        .map((x) => (x.card_id === line.card_id && x.zone === line.zone ? { ...x, qty: x.qty + delta } : x))
        .filter((x) => x.qty > 0),
    }))

  const moveLine = (line: DeckCard, zone: DeckZone) =>
    setDeck((d) => {
      const rest = d.cards.filter((x) => !(x.card_id === line.card_id && x.zone === line.zone))
      const ex = rest.find((x) => x.card_id === line.card_id && x.zone === zone)
      return { ...d, cards: ex ? rest.map((x) => (x === ex ? { ...x, qty: x.qty + line.qty } : x)) : [...rest, { ...line, zone }] }
    })

  const makeChampion = (line: DeckCard) => {
    setDeck((d) => {
      let cards = d.cards
        .map((x) => (x.card_id === line.card_id && x.zone === line.zone ? { ...x, qty: x.qty - 1 } : x))
        .filter((x) => x.qty > 0)
      if (d.champion) {
        const ex = cards.find((x) => x.card_id === d.champion && x.zone === 'main')
        cards = ex ? cards.map((x) => (x === ex ? { ...x, qty: x.qty + 1 } : x)) : [...cards, { card_id: d.champion, qty: 1, zone: 'main' as DeckZone }]
      }
      return { ...d, champion: line.card_id, cards }
    })
  }

  // estadísticas
  const stats = useMemo(() => {
    const curve = Array.from({ length: 8 }, () => 0)
    const domains = new Map<string, number>()
    const types = new Map<string, number>()
    for (const l of [...deck.cards.filter((x) => x.zone === 'main'), ...(deck.champion ? [{ card_id: deck.champion, qty: 1, zone: 'main' as DeckZone }] : [])]) {
      const c = cat.byId.get(l.card_id)
      if (!c) continue
      curve[Math.min(7, c.energy ?? 0)] += l.qty
      for (const d of c.domains?.length ? c.domains : ['Incoloro']) domains.set(d, (domains.get(d) ?? 0) + l.qty)
      const t = c.supertype === 'Champion' ? 'Campeón' : (TYPE_ES[c.type ?? ''] ?? c.type ?? 'Otro')
      types.set(t, (types.get(t) ?? 0) + l.qty)
    }
    const runes = new Map<string, number>()
    for (const l of deck.cards.filter((x) => x.zone === 'rune')) {
      const c = cat.byId.get(l.card_id)
      for (const d of c?.domains ?? []) runes.set(d, (runes.get(d) ?? 0) + l.qty)
    }
    return { curve, domains, types, runes }
  }, [cat, deck])

  const autoRunes = () => {
    const doms = legend?.domains ?? []
    if (!doms.length) return toast('Elige primero una leyenda')
    const runeFor = (d: string) =>
      cat.cards.find((c) => c.type === 'Rune' && c.domains?.[0] === d && cat.setByCode.get(c.set)?.kind === 'main' && !c.variant && !c.approx)
    const counts = doms.length === 2 ? [6, 6] : [12]
    const cards = deck.cards.filter((x) => x.zone !== 'rune')
    doms.forEach((d, i) => {
      const r = runeFor(d)
      if (r) cards.push({ card_id: r.id, qty: counts[i], zone: 'rune' })
    })
    update({ cards })
  }

  const zones: DeckZone[] = ['main', 'battlefield', 'rune', 'side']
  const errors = issues.filter((i) => i.level === 'error')

  return (
    <div className="page">
      <div className="page-head">
        <div style={{ flex: 1, minWidth: 260 }}>
          <input
            className="page-title"
            value={deck.name}
            onChange={(e) => update({ name: e.target.value })}
            style={{ border: 'none', background: 'transparent', outline: 'none', width: '100%', padding: 0 }}
            aria-label="Nombre del mazo"
          />
          <input
            className="page-sub"
            value={deck.description}
            placeholder="Añade una descripción…"
            onChange={(e) => update({ description: e.target.value })}
            style={{ border: 'none', background: 'transparent', outline: 'none', width: '100%', padding: 0 }}
            aria-label="Descripción"
          />
        </div>
        <div className="row wrap deck-actions">
          <span className="small muted">{saved ? 'Guardado' : 'Guardando…'}</span>
          <button className="btn" onClick={() => nav(`/mazos/${deck.id}/tapete`)} aria-label="Ver en el tapete"><Icon name="mat" size={15} /> Tapete</button>
          <button className="btn" onClick={() => { setText(exportText(cat, deck)); setShowText('export') }}><Icon name="copy" size={15} /> Exportar</button>
          <button className="btn" onClick={() => { setText(''); setShowText('import') }}><Icon name="upload" size={15} /> Importar</button>
          <button
            className="btn danger"
            onClick={async () => {
              if (!confirm(`¿Borrar el mazo "${deck.name}"?`)) return
              await deleteDeck(deck.id)
              nav('/mazos')
            }}
          >
            <Icon name="trash" size={15} />
          </button>
        </div>
      </div>

      {mobile && (
        <div className="deck-tabs">
          <Segmented<'deck' | 'add' | 'stats'>
            value={mtab}
            onChange={(t) => {
              setMtab(t)
              window.scrollTo({ top: 0 })
            }}
            options={[
              { value: 'deck', label: `Mazo · ${mainCount(deck)}` },
              { value: 'add', label: 'Añadir' },
              { value: 'stats', label: 'Stats' },
            ]}
          />
        </div>
      )}
      {mobile && mtab === 'add' && (
        <button className="deck-status chip-btn" onClick={() => setMtab('deck')} style={{ border: '1px solid var(--sep)', cursor: 'pointer' }}>
          <span className={`chip ${mainCount(deck) >= LIMITS.main ? 'ok' : ''}`}>{mainCount(deck)}/{LIMITS.main}</span>
          <span className={`chip ${count(deck, 'rune') === LIMITS.rune ? 'ok' : ''}`}>Runas {count(deck, 'rune')}/{LIMITS.rune}</span>
          <span className={`chip ${count(deck, 'battlefield') === LIMITS.battlefield ? 'ok' : ''}`}>Campos {count(deck, 'battlefield')}/{LIMITS.battlefield}</span>
        </button>
      )}

      <div className="deck-layout">
        <div style={show('add')}>
          <CardFilters value={f} onChange={setF} showOwned={false} compact />
          <div className="row wrap" style={{ marginBottom: 16, gap: 18 }}>
            <label className="row small"><Switch on={uniqueOnly} onChange={setUniqueOnly} /> Una impresión por carta</label>
            {legend && <label className="row small"><Switch on={identityOnly} onChange={setIdentityOnly} /> Solo mi identidad ({legend.domains?.map((d) => DOMAIN_ES[d]).join(' + ')})</label>}
            <span className="small muted">{mobile ? 'Toca para añadir · ⓘ para ver la carta' : 'Clic para añadir · leyendas se fijan como leyenda'}</span>
          </div>
          <CardGrid
            cards={cards}
            onOpen={(c) => {
              haptic()
              addCard(c)
            }}
            compact
            badge={(c) => {
              const n = inDeck.get(c.name)
              return (
                <>
                  {n ? <span className="add-badge">{n}</span> : null}
                  <button
                    className="btn icon sm"
                    style={{ position: 'absolute', top: 4, left: 4, width: 28, height: 28, minHeight: 0, background: 'rgba(0,0,0,.6)', color: 'white', border: 'none' }}
                    onClick={(e) => {
                      e.stopPropagation()
                      setOpen(c)
                    }}
                    aria-label="Ver carta"
                  >
                    i
                  </button>
                </>
              )
            }}
          />
        </div>

        <aside className="deck-side" style={mobile && mtab === 'add' ? { display: 'none' } : undefined}>
          <div className="card flush" style={show('deck')}>
            <Slot title="Leyenda" card={legend} onClear={() => update({ legend: null })} onOpen={setOpen} hint="Haz clic en una leyenda del catálogo" />
            <div style={{ height: 1, background: 'var(--sep)' }} />
            <Slot title="Campeón elegido" card={champion} onClear={() => update({ champion: null })} onOpen={setOpen} hint="Añade una unidad campeona de tu leyenda" />
          </div>

          <div className="card" style={{ padding: 16, ...show('deck') }}>
            {errors.length === 0 ? (
              <div className="row"><span className="chip ok"><Icon name="check" size={13} /> Mazo legal</span><span className="small muted">Cumple las reglas de construcción</span></div>
            ) : (
              <div className="stack" style={{ gap: 6 }}>
                {issues.map((i, k) => (
                  <div key={k} className="small row" style={{ alignItems: 'flex-start', gap: 8 }}>
                    <span className="dot" style={{ background: i.level === 'error' ? 'var(--red)' : 'var(--orange)', marginTop: 6 }} />
                    {i.text}
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="card flush" style={show('deck')}>
            {zones.map((z) => {
              const lines = deck.cards
                .filter((x) => x.zone === z)
                .map((l) => ({ l, c: cat.byId.get(l.card_id)! }))
                .filter((x) => x.c)
                .sort((a, b) => (a.c.energy ?? 0) - (b.c.energy ?? 0) || a.c.name.localeCompare(b.c.name))
              const n = z === 'main' ? mainCount(deck) : count(deck, z)
              const lim = LIMITS[z]
              if (z === 'side' && !lines.length) return null
              return (
                <div key={z} style={{ paddingBottom: 8 }}>
                  <div className="zone-head">
                    <span>{ZONE_ES[z]}</span>
                    <span className="row" style={{ gap: 6 }}>
                      {z === 'rune' && <button className="btn ghost sm" onClick={autoRunes}>Auto</button>}
                      <span className={n === lim || (z === 'main' && n >= lim) ? 'pos' : ''}>{n}/{lim}</span>
                    </span>
                  </div>
                  {!lines.length && <div className="small faint" style={{ padding: '2px 16px 8px' }}>Vacío</div>}
                  {lines.map(({ l, c }) => {
                    const have = ownedByName.get(c.name) ?? 0
                    const needed = inDeck.get(c.name) ?? 0
                    return (
                      <div className="deck-line" key={`${l.zone}-${l.card_id}`}>
                        <span className="n">{l.qty}</span>
                        {z !== 'rune' && z !== 'battlefield' && <span className="cost">{c.energy ?? '–'}</span>}
                        <Domains domains={c.domains} />
                        <span className="nm" onClick={() => setOpen(c)} title={c.variant ? `${c.name} (${c.variant})` : c.name}>{c.name}</span>
                        {have >= needed ? (
                          <span className="pos" title={`Tienes ${have}`}><Icon name="check" size={14} /></span>
                        ) : (
                          <span className="tiny neg" title={`Tienes ${have} de ${needed}`}>{have}/{needed}</span>
                        )}
                        <LineMenu
                          line={l}
                          canChampion={c.supertype === 'Champion' && l.zone === 'main'}
                          onMove={(zz) => moveLine(l, zz)}
                          onChampion={() => makeChampion(l)}
                        />
                        <button className="btn icon sm" style={{ width: 24, height: 24 }} onClick={() => changeQty(l, -1)} aria-label="Quitar"><Icon name="minus" size={12} /></button>
                        <button className="btn icon sm" style={{ width: 24, height: 24 }} onClick={() => changeQty(l, 1)} aria-label="Añadir"><Icon name="plus" size={12} /></button>
                      </div>
                    )
                  })}
                </div>
              )
            })}
          </div>

          <div className="card" style={show('deck')}>
            <div className="grid-2" style={{ gap: 12 }}>
              <div><div className="stat-label">Precio del mazo</div><div className="stat-value" style={{ fontSize: 22 }}>{eur(eco.total)}</div></div>
              <div><div className="stat-label">Te falta</div><div className={`stat-value ${eco.missingQty ? 'neg' : 'pos'}`} style={{ fontSize: 22 }}>{eco.missingQty ? eur(eco.missingCost) : 'Nada'}</div></div>
            </div>
            <div className="tiny muted" style={{ marginTop: 6 }}>Impresión más barata de cada carta · mínimo Cardmarket</div>
            {eco.missing.length > 0 && (
              <>
                <div style={{ marginTop: 12 }}>
                  {eco.missing.slice(0, 40).map((m) => (
                    <div className="row small" key={m.name} style={{ padding: '3px 0' }}>
                      <span className="num neg" style={{ width: 22 }}>{m.qty}×</span>
                      <span className="list-title" style={{ flex: 1 }}>{m.name}</span>
                      <span className="num muted">{eur(m.price === null ? null : m.price * m.qty)}</span>
                    </div>
                  ))}
                </div>
                <button
                  className="btn sm"
                  style={{ marginTop: 10 }}
                  onClick={() => {
                    const t = eco.missing.map((m) => `${m.qty} ${m.name}`).join('\n')
                    navigator.clipboard?.writeText(t)
                    toast('Lista de faltantes copiada (formato Cardmarket Wants)')
                  }}
                >
                  <Icon name="copy" size={14} /> Copiar lista de faltantes
                </button>
              </>
            )}
          </div>

          <div className="card" style={show('stats')}>
            <div className="stat-label" style={{ marginBottom: 6 }}>Curva de energía</div>
            <Columns data={stats.curve.map((v, i) => ({ label: i === 7 ? '7+' : String(i), value: v }))} />
            <div className="stat-label" style={{ margin: '14px 0 6px' }}>Dominios</div>
            <HBars rows={[...stats.domains.entries()].sort((a, b) => b[1] - a[1]).map(([d, v]) => ({ label: DOMAIN_ES[d] ?? d, value: v, color: DOMAIN_COLOR[d] ?? 'var(--text-3)' }))} />
            <div className="stat-label" style={{ margin: '14px 0 6px' }}>Tipos</div>
            <HBars rows={[...stats.types.entries()].sort((a, b) => b[1] - a[1]).map(([t, v]) => ({ label: t, value: v }))} />
            {stats.runes.size > 0 && (
              <>
                <div className="stat-label" style={{ margin: '14px 0 6px' }}>Runas</div>
                <HBars rows={DOMAINS.filter((d) => stats.runes.get(d)).map((d) => ({ label: DOMAIN_ES[d], value: stats.runes.get(d)!, color: DOMAIN_COLOR[d] }))} />
              </>
            )}
          </div>
        </aside>
      </div>

      {open && <CardDetail key={open.id} card={open} onClose={() => setOpen(null)} />}

      {showText && (
        <Modal narrow onClose={() => setShowText(null)}>
          <div className="modal-body stack" style={{ paddingTop: 22 }}>
            <h2 style={{ fontSize: 22 }}>{showText === 'export' ? 'Exportar lista' : 'Importar lista'}</h2>
            {showText === 'import' && <p className="small muted" style={{ margin: 0 }}>Reemplazará el contenido actual del mazo.</p>}
            <textarea className="textarea" style={{ minHeight: 320 }} value={text} onChange={(e) => setText(e.target.value)} readOnly={showText === 'export'} />
            <div className="row" style={{ justifyContent: 'flex-end' }}>
              {showText === 'export' ? (
                <>
                  <button className="btn" onClick={() => download(`${deck.name}.txt`, text, 'text/plain;charset=utf-8')}><Icon name="download" size={15} /> Descargar</button>
                  <button className="btn primary" onClick={() => { navigator.clipboard?.writeText(text); toast('Lista copiada') }}><Icon name="copy" size={15} /> Copiar</button>
                </>
              ) : (
                <button
                  className="btn primary"
                  disabled={!text.trim()}
                  onClick={() => {
                    const r = importText(cat, text)
                    update({ legend: r.legend, champion: r.champion, cards: r.cards })
                    if (r.unknown.length) toast(`No reconocidas: ${r.unknown.slice(0, 3).join(', ')}`)
                    setShowText(null)
                  }}
                >
                  Importar
                </button>
              )}
            </div>
          </div>
        </Modal>
      )}
    </div>
  )
}

function Slot({ title, card, onClear, onOpen, hint }: { title: string; card?: Card; onClear: () => void; onOpen: (c: Card) => void; hint: string }) {
  return (
    <div className="slot">
      <div className="thumb" onClick={() => card && onOpen(card)} style={{ cursor: card ? 'pointer' : 'default' }}>
        {card && <CardImage card={card} />}
      </div>
      <div className="list-main">
        <div className="tiny muted" style={{ fontWeight: 600, textTransform: 'uppercase', letterSpacing: '.04em' }}>{title}</div>
        <div className="list-title">{card?.name ?? <span className="faint small">{hint}</span>}</div>
        {card && <Domains domains={card.domains} />}
      </div>
      {card && <button className="btn icon sm" onClick={onClear} aria-label="Quitar"><Icon name="close" size={13} /></button>}
    </div>
  )
}

function LineMenu({ line, canChampion, onMove, onChampion }: { line: DeckCard; canChampion: boolean; onMove: (z: DeckZone) => void; onChampion: () => void }) {
  return (
    <select
      className="line-menu"
      value=""
      onChange={(e) => {
        const v = e.target.value
        if (v === 'champ') onChampion()
        else if (v) onMove(v as DeckZone)
      }}
      aria-label="Mover"
      title="Mover"
    >
      <option value="">⋯</option>
      {canChampion && <option value="champ">Hacer campeón elegido</option>}
      {(['main', 'side', 'battlefield', 'rune'] as DeckZone[]).filter((z) => z !== line.zone).map((z) => (
        <option key={z} value={z}>Mover a {ZONE_ES[z]}</option>
      ))}
    </select>
  )
}
