import { useRef, type CSSProperties } from 'react'
import { CardImage, Icon } from '../../components/ui'
import { orderedCards, zoneOf } from '../core/tableState'
import type { CardView, PlayerInfo } from '../core/types'
import { useTableCtx } from './context'
import type { ZoneLayout } from './layout'

/** Carta sobre la mesa. Gestos: toque/clic = seleccionar, doble clic = girar, pulsación larga o
 *  clic derecho = menú, arrastrar = mover (ratón: en cualquier dirección; táctil: hacia arriba o abajo,
 *  para no interferir con el desplazamiento horizontal de las filas). */
export function TableCard({ card, scrollX = false, big = false }: { card: CardView; scrollX?: boolean; big?: boolean }) {
  const t = useTableCtx()
  const info = card.c ? t.cat.byId.get(card.c) : undefined
  const mine = card.own === t.me && !t.readOnly
  const g = useRef<{ x: number; y: number; type: string; moved: boolean; fired: boolean; timer?: ReturnType<typeof setTimeout> } | null>(null)
  const selected = t.selected.has(card.id)
  const landscape = info?.type === 'Battlefield'
  const seat = t.seatOf(card.own)

  const onPointerDown = (e: React.PointerEvent) => {
    if (e.button !== 0) return
    const st = { x: e.clientX, y: e.clientY, type: e.pointerType, moved: false, fired: false } as NonNullable<typeof g.current>
    st.timer = setTimeout(() => {
      if (!st.moved) {
        st.fired = true
        t.openCard(card)
      }
    }, 480)
    g.current = st
  }
  const onPointerMove = (e: React.PointerEvent) => {
    const st = g.current
    if (!st || st.fired) return
    const dx = e.clientX - st.x
    const dy = e.clientY - st.y
    const dist = Math.hypot(dx, dy)
    if (dist < (st.type === 'mouse' ? 5 : 10)) return
    st.moved = true
    clearTimeout(st.timer)
    if (mine && (st.type === 'mouse' || !scrollX || Math.abs(dy) > Math.abs(dx))) {
      g.current = null
      t.beginDrag(e, card)
    }
  }
  const onPointerUp = (e: React.PointerEvent) => {
    const st = g.current
    g.current = null
    if (!st) return
    clearTimeout(st.timer)
    if (st.moved || st.fired) return
    if (t.attachFrom && mine) return t.attachTo(card)
    if (!mine) return t.openCard(card)
    t.select(card.id, st.type === 'mouse' && !(e.shiftKey || e.metaKey || e.ctrlKey) ? 'only' : 'toggle')
  }
  const cancel = () => {
    if (g.current) clearTimeout(g.current.timer)
    g.current = null
  }

  const counters = Object.entries(card.n ?? {})
  return (
    <div
      className={`gt-card ${big ? 'big' : ''} ${card.t ? 'tapped' : ''} ${selected ? 'sel' : ''} ${landscape ? 'land' : ''} ${card.a ? 'attached' : ''} ${mine ? 'mine' : ''}`}
      style={{ '--pc': `var(--seat-${seat})`, touchAction: scrollX ? 'pan-x' : 'none' } as CSSProperties}
      data-card={card.id}
      role="button"
      tabIndex={0}
      aria-label={info ? info.name : card.f ? 'Carta' : 'Carta boca abajo'}
      aria-pressed={selected}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={cancel}
      onPointerLeave={(e) => {
        if (e.pointerType === 'mouse') t.preview(null)
      }}
      onPointerEnter={(e) => {
        if (e.pointerType === 'mouse' && info) t.preview(card)
      }}
      onDoubleClick={() => mine && t.tap(card)}
      onContextMenu={(e) => {
        e.preventDefault()
        cancel()
        t.openCard(card)
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter') t.openCard(card)
        else if (e.key === ' ' && mine) {
          e.preventDefault()
          t.select(card.id, 'toggle')
        }
      }}
    >
      {info ? (
        <CardImage card={info} />
      ) : card.c ? (
        <div className="gt-ph">{card.c}</div>
      ) : (
        <div className="gt-back" />
      )}
      {!card.f && card.c && <span className="gt-hidden-mark" title="Boca abajo: solo la ves tú"><Icon name="search" size={11} /></span>}
      {counters.length > 0 && (
        <span className="gt-counters">
          {counters.map(([k, v]) => (
            <b key={k}>{k === 'n' ? v : `${k} ${v}`}</b>
          ))}
        </span>
      )}
    </div>
  )
}

/** Pila (mazo, descarte…): muestra la carta de arriba si se conoce y el número de cartas. */
function Pile({ owner, z }: { owner: string; z: ZoneLayout }) {
  const t = useTableCtx()
  const zone = zoneOf(t.state, owner, z.zone)
  const n = zone?.n ?? 0
  const top = orderedCards(zone)
  const shown = z.ordered ? top.find((c) => c.p === 0) : top[top.length - 1]
  const mine = owner === t.me && !t.readOnly
  return (
    <button
      type="button"
      className={`gt-pile ${n ? '' : 'empty'}`}
      onClick={() => {
        if (t.selected.size && mine) t.dropOn({ zone: z.zone, position: z.ordered ? 'top' : undefined })
        else t.openZone(owner, z.zone)
      }}
      aria-label={`${z.label}: ${n} cartas`}
    >
      {n > 0 && (shown?.c ? <CardImageSafe id={shown.c} /> : <div className="gt-back" />)}
      <span className="gt-pile-n">{n}</span>
    </button>
  )
}

function CardImageSafe({ id }: { id: string }) {
  const t = useTableCtx()
  const info = t.cat.byId.get(id)
  return info ? <CardImage card={info} /> : <div className="gt-ph">{id}</div>
}

/** Fila de cartas (base, runas…): admite soltar cartas en una posición concreta. */
function Row({ owner, z, slot }: { owner: string | null; z: { zone: string; label: string }; slot?: number }) {
  const t = useTableCtx()
  const zone = zoneOf(t.state, owner, z.zone)
  const cards = orderedCards(zone, slot)
  const hidden = (zone?.n ?? 0) - (zone?.cards.length ?? 0)
  return (
    <div className="gt-row" data-scroll-x>
      {cards.map((c) => (
        <TableCard key={c.id} card={c} scrollX />
      ))}
      {hidden > 0 && <span className="gt-more">+{hidden}</span>}
    </div>
  )
}

function ZoneBox({ owner, z }: { owner: string; z: ZoneLayout }) {
  const t = useTableCtx()
  const mine = owner === t.me && !t.readOnly
  const droppable = mine
  const armed = droppable && t.selected.size > 0
  return (
    <div
      className={`gt-zone k-${z.kind} ${z.grow ? 'grow' : ''} ${armed ? 'armed' : ''}`}
      data-drop={droppable ? z.zone : undefined}
      onClick={(e) => {
        if (armed && (e.target as HTMLElement).closest('[data-card]') === null && z.kind !== 'pile') t.dropOn({ zone: z.zone })
      }}
    >
      <span className="gt-zlabel">{z.label}</span>
      {z.kind === 'pile' ? <Pile owner={owner} z={z} /> : <Row owner={owner} z={z} />}
    </div>
  )
}

export function PlayerArea({ player, compact = false, flip = false }: { player: PlayerInfo; compact?: boolean; flip?: boolean }) {
  const t = useTableCtx()
  const isMe = player.user_id === t.me
  const hand = zoneOf(t.state, player.user_id, t.layout.hand)
  const seat = player.seat ?? 0
  return (
    <section className={`gt-area ${compact ? 'compact' : ''} ${flip ? 'flip' : ''} ${isMe ? 'me' : ''}`} style={{ '--pc': `var(--seat-${seat})` } as CSSProperties}>
      <PlayerHeader player={player} handCount={isMe ? undefined : (hand?.n ?? 0)} />
      <div className="gt-rows">
        {t.layout.rows.map((row, i) => (
          <div className="gt-zrow" key={i}>
            {row.map((z) => (
              <ZoneBox key={z.zone} owner={player.user_id} z={z} />
            ))}
          </div>
        ))}
      </div>
    </section>
  )
}

export function PlayerHeader({ player, handCount }: { player: PlayerInfo; handCount?: number }) {
  const t = useTableCtx()
  const on = t.online.has(player.user_id)
  return (
    <div className="gt-phead">
      <span className={`gt-dot ${on ? 'on' : ''}`} title={on ? 'Conectado' : 'Desconectado'} />
      <span className="gt-pname">{player.user_id === t.me ? 'Tú' : player.name}</span>
      {player.team && <span className="chip">Equipo {player.team}</span>}
      {player.is_host && <span className="chip">Anfitrión</span>}
      {player.status === 'left' && <span className="chip warn">Ha salido</span>}
      {handCount !== undefined && (
        <span className="gt-hand-count" title="Cartas en la mano">
          <span className="gt-mini-back" /> {handCount}
        </span>
      )}
      <ScoreCounter player={player} />
    </div>
  )
}

function ScoreCounter({ player }: { player: PlayerInfo }) {
  const t = useTableCtx()
  const v = player.counters?.score ?? 0
  const mine = player.user_id === t.me && !t.readOnly
  return (
    <span className="gt-score" title="Marcador manual">
      {mine && (
        <button className="gt-mini" onClick={() => t.score(-1)} aria-label="Restar 1 al marcador">−</button>
      )}
      <b>{v}</b>
      {mine && (
        <button className="gt-mini" onClick={() => t.score(1)} aria-label="Sumar 1 al marcador">+</button>
      )}
    </span>
  )
}

/** Centro de la mesa: campos de batalla compartidos. */
export function Field() {
  const t = useTableCtx()
  const z = t.layout.shared
  return (
    <div className="gt-field">
      {Array.from({ length: t.fieldSlots }, (_, i) => i + 1).map((slot) => {
        const armed = !t.readOnly && t.selected.size > 0
        return (
          <div
            key={slot}
            className={`gt-zone gt-slot ${armed ? 'armed' : ''}`}
            data-drop={t.readOnly ? undefined : `${z.zone}|${slot}`}
            onClick={(e) => {
              if (armed && (e.target as HTMLElement).closest('[data-card]') === null) t.dropOn({ zone: z.zone, slot })
            }}
          >
            <span className="gt-zlabel">{z.label} {slot}</span>
            <Row owner={null} z={z} slot={slot} />
          </div>
        )
      })}
    </div>
  )
}

/** Tu mano: solo tú ves sus cartas. */
export function Hand() {
  const t = useTableCtx()
  const zone = zoneOf(t.state, t.me, t.layout.hand)
  const cards = orderedCards(zone)
  const armed = !t.readOnly && t.selected.size > 0
  return (
    <div
      className={`gt-hand ${armed ? 'armed' : ''} ${cards.length ? '' : 'empty'}`}
      data-drop={t.readOnly ? undefined : t.layout.hand}
      onClick={(e) => {
        if (armed && (e.target as HTMLElement).closest('[data-card]') === null) t.dropOn({ zone: t.layout.hand })
      }}
    >
      <span className="gt-zlabel">Mano · {zone?.n ?? 0}</span>
      <div className="gt-row" data-scroll-x>
        {cards.map((c) => (
          <TableCard key={c.id} card={c} scrollX big />
        ))}
        {!cards.length && <span className="small muted">Vacía</span>}
      </div>
    </div>
  )
}
