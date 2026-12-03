import { useMemo, useState } from 'react'
import { cardLabel, cardmarketUrl, tcgplayerUrl } from '../lib/catalog'
import { CONDITIONS, DOMAIN_ES, LANGUAGES, RARITY_ES, TYPE_ES, eur, langFlag } from '../lib/constants'
import { foilOnly, langKey, SOURCE_LABEL } from '../lib/pricing'
import type { Card, Condition } from '../lib/types'
import { useCatalog, useStore } from '../store'
import { CardImage, Domains, Icon, Modal, Switch } from './ui'

export function CardDetail({ card, onClose }: { card: Card; onClose: () => void }) {
  const cat = useCatalog()
  const { items, addCopies, updateItem, removeItems, settings, priceOf, langPrices } = useStore()
  const set = cat.setByCode.get(card.set)
  const p = card.cm ? cat.prices.get(card.cm) : undefined
  const mine = items.filter((i) => i.card_id === card.id)
  const isFoilOnly = foilOnly(cat, card)
  const printings = useMemo(() => cat.cards.filter((c) => c.name === card.name && c.id !== card.id), [cat, card])

  const [qty, setQty] = useState(1)
  const [foil, setFoil] = useState(isFoilOnly)
  const [lang, setLang] = useState(settings.defaultLang)
  const [condition, setCondition] = useState<Condition>(settings.defaultCondition)
  const [location, setLocation] = useState('')
  const [purchase, setPurchase] = useState('')
  const [override, setOverride] = useState('')
  const [notes, setNotes] = useState('')
  const [more, setMore] = useState(false)
  const [editing, setEditing] = useState<string | null>(null)

  const preview = priceOf({ card_id: card.id, foil, lang, price_override: override ? Number(override) : null })
  const locations = useMemo(() => [...new Set(items.map((i) => i.location).filter(Boolean))].sort(), [items])

  const add = async () => {
    await addCopies([
      {
        card_id: card.id,
        qty,
        foil,
        lang,
        condition,
        location: location.trim(),
        notes: notes.trim(),
        purchase_price: purchase ? Number(purchase.replace(',', '.')) : null,
        price_override: override ? Number(override.replace(',', '.')) : null,
      },
    ])
    setQty(1)
  }

  return (
    <Modal onClose={onClose}>
      <div className="detail">
        <div className="stack">
          <CardImage card={card} large />
          <div className="row wrap" style={{ justifyContent: 'center' }}>
            {card.cm && (
              <a className="btn sm" href={cardmarketUrl(card)} target="_blank" rel="noreferrer">
                Cardmarket <Icon name="external" size={13} />
              </a>
            )}
            {tcgplayerUrl(card) && (
              <a className="btn sm" href={tcgplayerUrl(card)} target="_blank" rel="noreferrer">
                TCGplayer <Icon name="external" size={13} />
              </a>
            )}
          </div>
        </div>

        <div className="stack" style={{ gap: 18, minWidth: 0 }}>
          <div className="detail-head">
            <div className="row wrap" style={{ gap: 6, marginBottom: 8 }}>
              <span className="chip accent">{set?.name ?? card.set}</span>
              {card.num && <span className="chip">#{card.num}</span>}
              {card.rarity && <span className="chip">{RARITY_ES[card.rarity] ?? card.rarity}</span>}
              {card.variant && <span className="chip foil">{card.variant}</span>}
            </div>
            <h2>{card.name}</h2>
            <div className="muted row wrap" style={{ marginTop: 6, gap: 8 }}>
              <span>
                {card.supertype ? `${card.supertype} ` : ''}
                {TYPE_ES[card.type ?? ''] ?? card.type ?? 'Carta'}
              </span>
              <Domains domains={card.domains} />
              <span>{card.domains?.map((d) => DOMAIN_ES[d] ?? d).join(' · ')}</span>
            </div>
            {card.approx && (
              <div className="notice warn small" style={{ marginTop: 10 }}>
                Versión listada solo en Cardmarket: la imagen y los datos son de otra impresión de esta carta.
              </div>
            )}
          </div>

          {(card.energy !== undefined || card.might !== undefined || card.text) && (
            <div className="stack" style={{ gap: 10 }}>
              <dl className="kv">
                {card.energy !== undefined && card.type !== 'Legend' && card.type !== 'Battlefield' && card.type !== 'Rune' && (
                  <>
                    <dt>Coste</dt>
                    <dd>
                      {card.energy} energía{card.power ? ` + ${card.power} poder` : ''}
                    </dd>
                  </>
                )}
                {card.might !== undefined && card.type === 'Unit' && (
                  <>
                    <dt>Poder</dt>
                    <dd>{card.might}</dd>
                  </>
                )}
                {card.tags?.length ? (
                  <>
                    <dt>Etiquetas</dt>
                    <dd>{card.tags.join(', ')}</dd>
                  </>
                ) : null}
              </dl>
              {card.text && <div className="rules">{card.text}</div>}
              {card.flavor && <div className="small faint" style={{ fontStyle: 'italic' }}>{card.flavor}</div>}
            </div>
          )}

          <div>
            <div className="section-title" style={{ fontSize: 17, marginBottom: 10 }}>
              Precio Cardmarket
              <span className="small faint">{new Date(cat.pricesUpdatedAt).toLocaleDateString('es-ES')}</span>
            </div>
            {p ? (
              <div className="price-grid">
                {!isFoilOnly && (
                  <>
                    <div className="price-cell"><div className="l">Mínimo</div><div className="v">{eur(p.low)}</div></div>
                    <div className="price-cell"><div className="l">Tendencia</div><div className="v">{eur(p.trend)}</div></div>
                    <div className="price-cell"><div className="l">Media 7 d</div><div className="v">{eur(p.avg7)}</div></div>
                    <div className="price-cell"><div className="l">Media 30 d</div><div className="v">{eur(p.avg30)}</div></div>
                  </>
                )}
                <div className="price-cell"><div className="l">Mínimo foil</div><div className="v">{eur(p.lowFoil)}</div></div>
                <div className="price-cell"><div className="l">Tendencia foil</div><div className="v">{eur(p.trendFoil)}</div></div>
                <div className="price-cell"><div className="l">Media foil</div><div className="v">{eur(p.avgFoil)}</div></div>
                {LANGUAGES.filter((l) => card.cm && langPrices[langKey(card.cm, l.code, foil)]?.price != null).map((l) => (
                  <div className="price-cell" key={l.code}>
                    <div className="l">Mín. {l.flag}{foil ? ' foil' : ''}</div>
                    <div className="v">{eur(langPrices[langKey(card.cm!, l.code, foil)].price)}</div>
                  </div>
                ))}
              </div>
            ) : (
              <div className="muted small">Esta carta no tiene precio en Cardmarket{card.cm ? ' todavía' : ' (no está listada)'}. Puedes poner un precio manual al añadirla.</div>
            )}
          </div>

          <div className="card add-card" style={{ background: 'var(--bg-sunken)', boxShadow: 'none' }}>
            <div className="row" style={{ marginBottom: 12 }}>
              <strong>Añadir a mi colección</strong>
              <span className="spacer" />
              <span className="small muted" title={SOURCE_LABEL[preview.source]}>
                {eur(preview.price)} / ud
              </span>
            </div>
            <div className="grid-2" style={{ gap: 10 }}>
              <label className="field">
                <span>Idioma</span>
                <select className="select" value={lang} onChange={(e) => setLang(e.target.value)}>
                  {LANGUAGES.map((l) => <option key={l.code} value={l.code}>{l.name}</option>)}
                </select>
              </label>
              <label className="field">
                <span>Estado</span>
                <select className="select" value={condition} onChange={(e) => setCondition(e.target.value as Condition)}>
                  {CONDITIONS.map((c) => <option key={c.code} value={c.code}>{c.code} · {c.name}</option>)}
                </select>
              </label>
            </div>
            <div className="row wrap" style={{ marginTop: 12, gap: 16 }}>
              <div className="qty">
                <button onClick={() => setQty((q) => Math.max(1, q - 1))} aria-label="Menos"><Icon name="minus" size={14} /></button>
                <span>{qty}</span>
                <button onClick={() => setQty((q) => q + 1)} aria-label="Más"><Icon name="plus" size={14} /></button>
              </div>
              <label className="row small" style={{ gap: 8 }}>
                <Switch on={foil} onChange={setFoil} label="Foil" /> Foil
              </label>
              <span className="spacer" />
              <button className="btn ghost sm" onClick={() => setMore((m) => !m)}>{more ? 'Menos opciones' : 'Más opciones'}</button>
            </div>
            {more && (
              <div className="grid-2" style={{ gap: 10, marginTop: 12 }}>
                <label className="field">
                  <span>Ubicación (caja, carpeta…)</span>
                  <input className="input" list="locations" value={location} onChange={(e) => setLocation(e.target.value)} placeholder="Caja bulk 1" />
                  <datalist id="locations">{locations.map((l) => <option key={l} value={l} />)}</datalist>
                </label>
                <label className="field">
                  <span>Precio de compra (€/ud)</span>
                  <input className="input" inputMode="decimal" value={purchase} onChange={(e) => setPurchase(e.target.value)} placeholder="0,00" />
                </label>
                <label className="field">
                  <span>Precio manual (€/ud)</span>
                  <input className="input" inputMode="decimal" value={override} onChange={(e) => setOverride(e.target.value)} placeholder="Automático" />
                </label>
                <label className="field">
                  <span>Notas</span>
                  <input className="input" value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Firmada, alterada…" />
                </label>
              </div>
            )}
            <button className="btn primary block" style={{ marginTop: 14 }} onClick={add}>
              <Icon name="plus" size={16} /> Añadir {qty} {qty === 1 ? 'copia' : 'copias'}
            </button>
          </div>

          {mine.length > 0 && (
            <div>
              <div className="section-title" style={{ fontSize: 17, marginBottom: 10 }}>
                En tu colección
                <span className="small muted">{mine.reduce((s, i) => s + i.qty, 0)} copias</span>
              </div>
              <div className="list" style={{ boxShadow: 'none', border: '1px solid var(--sep)' }}>
                {mine.map((i) => {
                  const pr = priceOf(i)
                  return (
                    <div key={i.id}>
                      <div className="list-row">
                        <div className="list-main">
                          <div className="list-sub" style={{ marginTop: 0 }}>
                            <span className="chip">{langFlag(i.lang)}</span>
                            <span className="chip">{i.condition}</span>
                            {i.foil && <span className="chip foil">Foil</span>}
                            {i.location && <span className="chip">{i.location}</span>}
                            {i.notes && <span className="faint">{i.notes}</span>}
                          </div>
                          <div className="small muted" style={{ marginTop: 4 }} title={SOURCE_LABEL[pr.source]}>
                            {eur(pr.price)} / ud · {SOURCE_LABEL[pr.source]}
                          </div>
                        </div>
                        <div className="qty">
                          <button onClick={() => updateItem(i.id, { qty: i.qty - 1 })} aria-label="Menos"><Icon name="minus" size={14} /></button>
                          <span>{i.qty}</span>
                          <button onClick={() => updateItem(i.id, { qty: i.qty + 1 })} aria-label="Más"><Icon name="plus" size={14} /></button>
                        </div>
                        <button className="btn icon" onClick={() => setEditing(editing === i.id ? null : i.id)} aria-label="Editar"><Icon name="edit" size={15} /></button>
                        <button className="btn icon danger" onClick={() => removeItems([i.id])} aria-label="Eliminar"><Icon name="trash" size={15} /></button>
                      </div>
                      {editing === i.id && <ItemEditor id={i.id} onDone={() => setEditing(null)} />}
                    </div>
                  )
                })}
              </div>
            </div>
          )}

          {printings.length > 0 && (
            <div>
              <div className="section-title" style={{ fontSize: 17, marginBottom: 10 }}>Otras impresiones</div>
              <div className="row wrap" style={{ gap: 6 }}>
                {printings.slice(0, 24).map((c) => (
                  <PrintingChip key={c.id} card={c} />
                ))}
              </div>
            </div>
          )}
        </div>
      </div>
    </Modal>
  )
}

function PrintingChip({ card }: { card: Card }) {
  const cat = useCatalog()
  const { owned } = useStore()
  const set = cat.setByCode.get(card.set)
  const n = owned.get(card.id) ?? 0
  return (
    <span className="chip" title={cardLabel(card)}>
      {set?.code} {card.num ?? ''} {card.variant ? `· ${card.variant}` : ''} {n ? `· tienes ${n}` : ''}
    </span>
  )
}

export function ItemEditor({ id, onDone }: { id: string; onDone: () => void }) {
  const { items, updateItem } = useStore()
  const item = items.find((i) => i.id === id)!
  const [f, setF] = useState({
    lang: item.lang,
    condition: item.condition,
    foil: item.foil,
    location: item.location,
    notes: item.notes,
    purchase: item.purchase_price?.toString() ?? '',
    override: item.price_override?.toString() ?? '',
  })
  const save = async () => {
    await updateItem(id, {
      lang: f.lang,
      condition: f.condition,
      foil: f.foil,
      location: f.location.trim(),
      notes: f.notes.trim(),
      purchase_price: f.purchase ? Number(f.purchase.replace(',', '.')) : null,
      price_override: f.override ? Number(f.override.replace(',', '.')) : null,
    })
    onDone()
  }
  return (
    <div style={{ padding: '4px 16px 16px', borderBottom: '1px solid var(--sep)' }}>
      <div className="grid-3" style={{ gap: 10 }}>
        <label className="field">
          <span>Idioma</span>
          <select className="select sm" value={f.lang} onChange={(e) => setF({ ...f, lang: e.target.value })}>
            {LANGUAGES.map((l) => <option key={l.code} value={l.code}>{l.name}</option>)}
          </select>
        </label>
        <label className="field">
          <span>Estado</span>
          <select className="select sm" value={f.condition} onChange={(e) => setF({ ...f, condition: e.target.value as Condition })}>
            {CONDITIONS.map((c) => <option key={c.code} value={c.code}>{c.code}</option>)}
          </select>
        </label>
        <label className="field">
          <span>Foil</span>
          <Switch on={f.foil} onChange={(v) => setF({ ...f, foil: v })} />
        </label>
        <label className="field">
          <span>Ubicación</span>
          <input className="input sm" value={f.location} onChange={(e) => setF({ ...f, location: e.target.value })} />
        </label>
        <label className="field">
          <span>Compra €/ud</span>
          <input className="input sm" inputMode="decimal" value={f.purchase} onChange={(e) => setF({ ...f, purchase: e.target.value })} />
        </label>
        <label className="field">
          <span>Precio manual €/ud</span>
          <input className="input sm" inputMode="decimal" value={f.override} onChange={(e) => setF({ ...f, override: e.target.value })} placeholder="Auto" />
        </label>
      </div>
      <label className="field" style={{ marginTop: 10 }}>
        <span>Notas</span>
        <input className="input sm" value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} />
      </label>
      <div className="row" style={{ marginTop: 12, justifyContent: 'flex-end' }}>
        <button className="btn sm" onClick={onDone}>Cancelar</button>
        <button className="btn sm primary" onClick={save}>Guardar</button>
      </div>
    </div>
  )
}
