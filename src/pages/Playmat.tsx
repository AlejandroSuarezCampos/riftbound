import { useMemo, useState, type ReactNode } from 'react'
import { Link, useParams } from 'react-router-dom'
import { CardImage, Empty, Icon } from '../components/ui'
import { haptic } from '../lib/hooks'
import { count, mainCount } from '../lib/deck'
import type { Card, Deck } from '../lib/types'
import { useCatalog, useStore } from '../store'

/**
 * Tapete de referencia: muestra las zonas de una partida 1 contra 1 y coloca en
 * ellas las cartas de un mazo. Incluye un simulador de manos iniciales para
 * probar el mazo (robo de 4 y mulligan de hasta 2). No es una partida.
 */

const HAND = 4
const MAX_MULLIGAN = 2

function shuffle<T>(a: T[]) {
  const r = [...a]
  for (let i = r.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1))
    ;[r[i], r[j]] = [r[j], r[i]]
  }
  return r
}

interface Sim {
  library: string[]
  hand: string[]
  selected: number[]
  mulliganed: boolean
}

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

function Half({ deck, rival, sim, onToggle }: { deck?: Deck; rival?: boolean; sim?: Sim | null; onToggle?: (i: number) => void }) {
  const cat = useCatalog()
  const legend = deck?.legend ? cat.byId.get(deck.legend) : undefined
  const champion = deck?.champion ? cat.byId.get(deck.champion) : undefined
  const main = sim ? sim.library.length : deck ? Math.max(0, mainCount(deck) - (deck.champion ? 1 : 0)) : 0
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
      <div className={`pm-hand ${sim?.hand.length ? 'has-cards' : ''}`}>
        <span className="pm-label">Mano{sim?.hand.length ? ` · ${sim.hand.length}` : ''}</span>
        {sim && sim.hand.length > 0 && (
          <div className="pm-hand-cards">
            {sim.hand.map((cid, i) => {
              const c = cat.byId.get(cid)
              const on = sim.selected.includes(i)
              return c ? (
                <button
                  key={`${cid}-${i}`}
                  className={`pm-hand-card ${on ? 'on' : ''}`}
                  onClick={() => onToggle?.(i)}
                  disabled={sim.mulliganed || i >= HAND}
                  title={c.name}
                  aria-pressed={on}
                >
                  <CardImage card={c} />
                  {on && <span className="pm-tag">Al fondo</span>}
                </button>
              ) : null
            })}
          </div>
        )}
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
  const [sim, setSim] = useState<Sim | null>(null)

  const library = useMemo(
    () => (deck?.cards ?? []).filter((c) => c.zone === 'main').flatMap((c) => Array<string>(c.qty).fill(c.card_id)),
    [deck],
  )

  const deal = () => {
    const lib = shuffle(library)
    setSim({ hand: lib.slice(0, HAND), library: lib.slice(HAND), selected: [], mulliganed: false })
    haptic(12)
  }
  const toggle = (i: number) =>
    setSim((s) => {
      if (!s || s.mulliganed) return s
      const on = s.selected.includes(i)
      if (!on && s.selected.length >= MAX_MULLIGAN) return s
      haptic(6)
      return { ...s, selected: on ? s.selected.filter((x) => x !== i) : [...s.selected, i] }
    })
  const mulligan = () =>
    setSim((s) => {
      if (!s) return s
      const away = s.selected.map((i) => s.hand[i])
      const kept = s.hand.filter((_, i) => !s.selected.includes(i))
      const drawn = s.library.slice(0, away.length)
      haptic(12)
      return { hand: [...kept, ...drawn], library: [...s.library.slice(away.length), ...away], selected: [], mulliganed: true }
    })
  const draw = () =>
    setSim((s) => {
      if (!s || !s.library.length) return s
      haptic(8)
      return { ...s, hand: [...s.hand, s.library[0]], library: s.library.slice(1), selected: [], mulliganed: true }
    })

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

      <div className="pm-sim card">
        <div className="pm-sim-actions">
          <button className="btn primary" onClick={deal} disabled={!library.length}>
            <Icon name="refresh" size={15} /> {sim ? 'Nueva mano' : 'Robar mano'}
          </button>
          {sim && !sim.mulliganed && (
            <button className="btn" onClick={mulligan}>
              {sim.selected.length ? `Mulligan (${sim.selected.length})` : 'Quedármela'}
            </button>
          )}
          {sim && (
            <button className="btn" onClick={draw} disabled={!sim.library.length}>
              <Icon name="plus" size={15} /> Robar carta
            </button>
          )}
        </div>
        <p className="small muted" style={{ margin: 0 }}>
          {!library.length
            ? 'Añade cartas al mazo principal para probar manos.'
            : !sim
              ? `Robas ${HAND} cartas al azar de las ${library.length} del mazo principal (el campeón empieza fuera).`
              : !sim.mulliganed
                ? `Toca hasta ${MAX_MULLIGAN} cartas para mandarlas al fondo y robar otras tantas.`
                : 'Mano decidida. Puedes seguir robando para ver los siguientes robos.'}
        </p>
      </div>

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
          <Half deck={deck} sim={sim} onToggle={toggle} />
        </div>
      </div>
      <p className="small muted" style={{ marginTop: 14 }}>
        Vista de referencia y simulador de manos para probar el mazo. No es una partida.
      </p>
    </div>
  )
}
