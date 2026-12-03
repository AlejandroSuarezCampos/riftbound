import { useState, type ReactNode } from 'react'
import { Link, useParams } from 'react-router-dom'
import { CardImage, Empty, Icon } from '../components/ui'
import { count, mainCount } from '../lib/deck'
import type { Card, Deck } from '../lib/types'
import { useCatalog, useStore } from '../store'

/**
 * Tapete de referencia: muestra las zonas de una partida 1 contra 1 y coloca en
 * ellas las cartas de un mazo. Es solo una vista estática, no se puede jugar.
 */

function Zone({ label, className = '', children, note }: { label: string; className?: string; children?: ReactNode; note?: string }) {
  return (
    <div className={`pm-zone ${className}`}>
      <span className="pm-label">{label}</span>
      {children}
      {note && <span className="pm-note">{note}</span>}
    </div>
  )
}

function Slot({ card, landscape }: { card?: Card; landscape?: boolean }) {
  if (!card) return <div className={`pm-empty ${landscape ? 'landscape' : ''}`} />
  return (
    <div className={`pm-card ${landscape ? 'landscape' : ''}`} title={card.name}>
      <CardImage card={card} />
    </div>
  )
}

function Pile({ n, rune }: { n: number; rune?: boolean }) {
  return (
    <div className={`pm-pile ${rune ? 'rune' : ''}`}>
      <span className="pm-pile-n">{n}</span>
    </div>
  )
}

function Half({ deck, rival }: { deck?: Deck; rival?: boolean }) {
  const cat = useCatalog()
  const legend = deck?.legend ? cat.byId.get(deck.legend) : undefined
  const champion = deck?.champion ? cat.byId.get(deck.champion) : undefined
  const main = deck ? Math.max(0, mainCount(deck) - (deck.champion ? 1 : 0)) : 0
  const runes = deck ? count(deck, 'rune') : 0
  return (
    <div className={`pm-half ${rival ? 'rival' : ''}`}>
      <div className="pm-row pm-top">
        <Zone label="Leyenda" className="pm-legend">
          <Slot card={legend} />
        </Zone>
        <Zone label="Campeón" className="pm-champ">
          <Slot card={champion} />
        </Zone>
        <Zone label="Base" className="pm-base" note="Unidades y equipo en juego" />
        <Zone label="Mazo principal" className="pm-deck">
          {deck ? <Pile n={main} /> : <div className="pm-empty" />}
        </Zone>
        <Zone label="Descarte" className="pm-trash">
          <div className="pm-empty" />
        </Zone>
      </div>
      <div className="pm-row pm-bottom">
        <Zone label="Mazo de runas" className="pm-runedeck">
          {deck ? <Pile n={runes} rune /> : <div className="pm-empty" />}
        </Zone>
        <Zone label="Runas canalizadas" className="pm-runes">
          <div className="pm-rune-slots">
            {Array.from({ length: 12 }, (_, i) => (
              <span key={i} />
            ))}
          </div>
        </Zone>
      </div>
      <div className="pm-hand">
        <span className="pm-label">Mano</span>
      </div>
      <span className="pm-owner">{rival ? 'Rival' : deck?.name}</span>
    </div>
  )
}

export default function Playmat() {
  const { id } = useParams()
  const cat = useCatalog()
  const { decks } = useStore()
  const deck = decks.find((d) => d.id === id)
  const fields = (deck?.cards ?? []).filter((c) => c.zone === 'battlefield').map((c) => cat.byId.get(c.card_id)).filter(Boolean) as Card[]
  const [fi, setFi] = useState(0)

  if (!deck) return <Empty title="Mazo no encontrado"><Link to="/mazos">Volver a mis mazos</Link></Empty>
  const field = fields[fi % Math.max(1, fields.length)]

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1 className="page-title">Tapete</h1>
          <div className="page-sub">{deck.name} · zonas de una partida 1 contra 1</div>
        </div>
        <Link className="btn" to={`/mazos/${deck.id}`}><Icon name="back" size={15} /> Volver al mazo</Link>
      </div>

      {fields.length > 1 && (
        <div className="filter-row" style={{ marginBottom: 14 }}>
          <span className="small muted" style={{ flex: 'none' }}>Tu campo de batalla:</span>
          {fields.map((f, i) => (
            <button key={f.id} className={`chip chip-btn ${i === fi ? 'on' : ''}`} onClick={() => setFi(i)}>{f.name}</button>
          ))}
        </div>
      )}

      <div className="pm-scroll">
        <div className="playmat">
          <Half rival />
          <div className="pm-fields">
            <Zone label="Campo de batalla del rival" className="pm-field">
              <Slot landscape />
            </Zone>
            <Zone label="Tu campo de batalla" className="pm-field">
              <Slot card={field} landscape />
            </Zone>
          </div>
          <Half deck={deck} />
        </div>
      </div>
      <p className="small muted" style={{ marginTop: 14 }}>
        Vista de referencia para colocar las cartas en la mesa. No es jugable.
      </p>
    </div>
  )
}
