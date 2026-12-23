import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { createPortal } from 'react-dom'
import { useNavigate } from 'react-router-dom'
import { CardImage, Icon, Spinner } from '../../components/ui'
import { haptic } from '../../lib/hooks'
import { useCatalog, useStore } from '../../store'
import type { GameApi } from '../core/api'
import { toGameError } from '../core/errors'
import { useTable, type ConnState, type HintBus } from '../core/hooks'
import { findCard, undoable } from '../core/tableState'
import type { ActionType, CardView, RoomInfo } from '../core/types'
import { LAYOUTS } from '../riftbound/layout'
import { describe as describeEntry } from '../table/describe'
import { Field, Hand, PlayerArea } from '../table/Board'
import { Ctx, type DropTarget, type TableCtx } from '../table/context'
import { CardMenu, CardPreview, HistoryPanel, ZoneMenu } from '../table/Menus'

interface Drag {
  ids: string[]
  card: CardView
  x: number
  y: number
  over: string | null
}

const MODE_LABEL = { '1v1': '1 contra 1', ffa: 'Todos contra todos', '2v2': '2 contra 2' } as const

/** Índice de inserción según la posición horizontal del puntero entre las cartas de una fila. */
function indexAt(zoneEl: Element, x: number, skip: Set<string>) {
  const cards = [...zoneEl.querySelectorAll<HTMLElement>('[data-card]')].filter((el) => !skip.has(el.dataset.card!) && !el.classList.contains('attached'))
  let i = 0
  for (const el of cards) {
    const r = el.getBoundingClientRect()
    if (x > r.left + r.width / 2) i++
  }
  return i
}

export default function TablePage({ api, bus, room, online, roomConn }: { api: GameApi; bus: HintBus; room: RoomInfo; online: Set<string>; roomConn: ConnState }) {
  const { user, toast } = useStore()
  const cat = useCatalog()
  const nav = useNavigate()
  const me = user!.id
  const layout = LAYOUTS[room.game_kind] ?? LAYOUTS.riftbound
  const { state, pending, error, act, sync, reload } = useTable(api, bus, room.id, me, true)
  const conn = roomConn
  // Cambios fuera de las acciones (alguien sale, vuelve o es expulsado): se sincroniza la mesa.
  useEffect(() => {
    sync()
  }, [room.lobby_version, sync])
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [menuCard, setMenuCard] = useState<CardView | null>(null)
  const [zoneMenu, setZoneMenu] = useState<{ owner: string | null; zone: string } | null>(null)
  const [hover, setHover] = useState<CardView | null>(null)
  const [attachFrom, setAttachFrom] = useState<string | null>(null)
  const [showLog, setShowLog] = useState(false)
  const [more, setMore] = useState(false)
  const [drag, setDrag] = useState<Drag | null>(null)
  const dragRef = useRef<Drag | null>(null)
  dragRef.current = drag

  const readOnly = room.status !== 'playing'
  const players = state?.players.length ? state.players : room.players

  // Las cartas seleccionadas que ya no existen (otro id tras moverse) salen de la selección.
  useEffect(() => {
    if (!state) return
    setSelected((cur) => {
      const keep = [...cur].filter((id) => findCard(state, id))
      return keep.length === cur.size ? cur : new Set(keep)
    })
  }, [state])

  const run = useCallback(
    (type: ActionType, payload: Record<string, unknown> = {}, ok?: string) => {
      haptic(6)
      // Tras mover cartas, la selección ya no tiene sentido.
      if (type === 'move' || type === 'mulligan') setSelected(new Set())
      act(type, payload)
        .then((r) => {
          if (type === 'roll') toast(r.result?.value !== undefined ? (payload.sides === 2 ? (r.result.value === 1 ? 'Cara' : 'Cruz') : `Resultado: ${r.result.value}`) : 'Tirada hecha')
          else if (ok) toast(ok)
        })
        .catch((e) => toast(toGameError(e).message))
    },
    [act, toast],
  )

  const dropOn = useCallback(
    (target: DropTarget) => {
      const ids = [...selected]
      if (!ids.length) return
      const p: Record<string, unknown> = { cards: ids, zone: target.zone }
      if (target.slot) p.slot = target.slot
      if (target.position === 'top') p.index = 0
      else if (target.index !== undefined && target.index !== null) p.index = target.index
      if (target.face) p.face = target.face
      run('move', p)
      setSelected(new Set())
    },
    [selected, run],
  )

  const seatOf = useCallback((uid: string) => players.find((p) => p.user_id === uid)?.seat ?? 0, [players])

  // Arrastrar: el "fantasma" sigue al puntero y al soltar se calcula la zona y la posición.
  const beginDrag = useCallback(
    (_e: PointerEvent | React.PointerEvent, card: CardView) => {
      const ids = selected.has(card.id) ? [...selected] : [card.id]
      setHover(null)
      const d: Drag = { ids, card, x: _e.clientX, y: _e.clientY, over: null }
      setDrag(d)
      haptic(8)
      const skip = new Set(ids)
      const target = (x: number, y: number) => document.elementFromPoint(x, y)?.closest<HTMLElement>('[data-drop]') ?? null
      const move = (ev: PointerEvent) => {
        ev.preventDefault()
        const el = target(ev.clientX, ev.clientY)
        setDrag((cur) => (cur ? { ...cur, x: ev.clientX, y: ev.clientY, over: el?.dataset.drop ?? null } : cur))
      }
      const end = (ev: PointerEvent) => {
        window.removeEventListener('pointermove', move)
        window.removeEventListener('pointerup', end)
        window.removeEventListener('pointercancel', cancel)
        setDrag(null)
        const el = target(ev.clientX, ev.clientY)
        if (!el) return
        const [zone, slot] = el.dataset.drop!.split('|')
        const lay = layout.zones[zone]
        const p: Record<string, unknown> = { cards: ids, zone }
        if (slot) p.slot = Number(slot)
        if (lay?.ordered) p.index = 0 // a una pila: arriba
        else if (lay?.kind !== 'pile') p.index = indexAt(el, ev.clientX, skip)
        run('move', p)
        setSelected(new Set())
      }
      const cancel = () => {
        window.removeEventListener('pointermove', move)
        window.removeEventListener('pointerup', end)
        window.removeEventListener('pointercancel', cancel)
        setDrag(null)
      }
      window.addEventListener('pointermove', move, { passive: false })
      window.addEventListener('pointerup', end)
      window.addEventListener('pointercancel', cancel)
    },
    [selected, layout, run],
  )

  // Atajos de teclado (escritorio): Esc deselecciona, G gira, Ctrl+Z deshace.
  const undoEntry = state ? undoable(state.log, me) : null
  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      // Con un menú abierto, el teclado es suyo (Escape lo cierra).
      if ((e.target as HTMLElement).closest('input, textarea, select') || document.querySelector('[role=dialog]')) return
      if (e.key === 'Escape') {
        setSelected((cur) => (cur.size ? new Set() : cur))
        setAttachFrom(null)
      } else if ((e.key === 'g' || e.key === 'G') && selected.size) run('tap', { cards: [...selected] })
      else if (e.key === 'z' && (e.ctrlKey || e.metaKey) && undoEntry) run('undo', { of: undoEntry?.v }, 'Acción deshecha')
    }
    window.addEventListener('keydown', on)
    return () => window.removeEventListener('keydown', on)
  }, [selected, run, undoEntry])

  const ctx: TableCtx | null = useMemo(
    () =>
      state
        ? {
            me,
            layout,
            state,
            cat,
            players,
            online,
            readOnly,
            fieldSlots: room.field_slots,
            selected,
            attachFrom,
            select: (id, mode) =>
              setSelected((cur) => {
                if (mode === 'only') return cur.size === 1 && cur.has(id) ? new Set() : new Set([id])
                const n = new Set(cur)
                if (n.has(id)) n.delete(id)
                else n.add(id)
                return n
              }),
            clearSelection: () => setSelected(new Set()),
            openCard: (c) => setMenuCard(c),
            openZone: (owner, zone) => setZoneMenu({ owner, zone }),
            beginDrag,
            dropOn,
            startAttach: (id) => {
              setAttachFrom(id)
              toast('Toca la carta sobre la que quieres apilarla')
            },
            attachTo: (target) => {
              if (attachFrom && attachFrom !== target.id) run('attach', { card: attachFrom, to: target.id })
              setAttachFrom(null)
            },
            score: (delta) => run('player_counter', { key: 'score', delta }),
            tap: (c) => run('tap', { cards: [c.id], value: !c.t }),
            preview: setHover,
            seatOf,
          }
        : null,
    [state, me, layout, cat, players, online, readOnly, room.field_slots, selected, attachFrom, beginDrag, dropOn, run, seatOf, toast],
  )

  if (error && !state) {
    return (
      <div className="gt-overlay center">
        <div className="stack" style={{ alignItems: 'center' }}>
          <p>{error.message}</p>
          <button className="btn" onClick={() => nav('/jugar')}>Volver</button>
        </div>
      </div>
    )
  }
  if (!state || !ctx) {
    return (
      <div className="gt-overlay center">
        <Spinner />
      </div>
    )
  }

  const meP = players.find((p) => p.user_id === me)
  const seated = players.filter((p) => p.seat !== null && p.status !== 'kicked').sort((a, b) => a.seat! - b.seat!)
  const mySeat = meP?.seat ?? 1
  // Los demás jugadores, empezando por el siguiente asiento.
  const others = seated.filter((p) => p.user_id !== me).sort((a, b) => ((a.seat! - mySeat + 8) % 8) - ((b.seat! - mySeat + 8) % 8))
  const isPlayer = !!meP && meP.seat !== null
  const offline = conn === 'offline'
  const hoverInfo = hover?.c ? cat.byId.get(hover.c) : undefined

  // B9: lo que hacen los demás se anuncia a los lectores de pantalla (solo datos públicos del historial).
  const lastOther = state ? [...state.log].reverse().find((e) => e.actor !== me) : undefined
  const announce = lastOther ? describeEntry(lastOther, layout, players, (id) => cat.byId.get(id)?.name ?? 'una carta', me) : ''

  return (
    <Ctx.Provider value={ctx}>
      <div className="sr-only" aria-live="polite" aria-atomic="true">{announce}</div>
      <div className={`gt-overlay ${drag ? 'dragging' : ''} ${attachFrom ? 'attaching' : ''}`} data-players={seated.length}>
        <header className="gt-top">
          <button className="btn icon" onClick={() => nav('/jugar')} aria-label="Volver a mis salas" title="Volver a mis salas"><Icon name="back" size={16} /></button>
          <div className="gt-title">
            <b>{MODE_LABEL[room.mode]}</b>
            <span className="small muted">Sala {room.code} · v{state.v}</span>
          </div>
          <span className={`gt-conn ${offline ? 'off' : conn === 'online' ? 'on' : ''}`} title={offline ? 'Sin conexión: reconectando…' : 'Conectado'}>
            {offline ? 'Reconectando…' : pending > 0 ? <Spinner /> : null}
          </span>
          <div className="gt-actions">
            {selected.size > 0 && (
              <>
                <span className="chip accent">{selected.size} sel.</span>
                <button className="btn sm" onClick={() => run('tap', { cards: [...selected] })} title="Girar (G)">Girar</button>
                <button className="btn sm" onClick={() => setSelected(new Set())}>Quitar</button>
              </>
            )}
            {!readOnly && isPlayer && (
              <>
                <button className="btn sm" onClick={() => run('draw', { count: 1 })} title="Robar 1">Robar</button>
                <button className="btn sm" disabled={!undoEntry} onClick={() => run('undo', { of: undoEntry?.v }, 'Acción deshecha')} title="Deshacer (Ctrl+Z)">Deshacer</button>
              </>
            )}
            <button className="btn sm" onClick={() => setShowLog(true)}>Historial</button>
          </div>
          {/* Fuera de la fila deslizable: siempre a la vista, aunque no quepan las demás acciones. */}
          <button className="btn icon" onClick={() => setMore((m) => !m)} aria-label="Más opciones" aria-expanded={more}>
            <Icon name="sliders" size={16} />
          </button>
          {more && (
            <div className="gt-more-menu" onClick={() => setMore(false)}>
              {!readOnly && isPlayer && (
                <>
                  <button className="btn sm" onClick={() => run('roll', { sides: 6 })}>Tirar dado (6)</button>
                  <button className="btn sm" onClick={() => run('roll', { sides: 20 })}>Tirar dado (20)</button>
                  <button className="btn sm" onClick={() => run('roll', { sides: 2 })}>Lanzar moneda</button>
                </>
              )}
              <button className="btn sm" onClick={() => reload()}>Recargar mesa</button>
              {meP?.is_host && room.status === 'playing' && (
                <button
                  className="btn sm danger"
                  onClick={() => {
                    if (confirm('¿Terminar la partida para todos? La mesa quedará en solo lectura.')) api.end(room.id).catch((e) => toast(toGameError(e).message))
                  }}
                >
                  Terminar partida
                </button>
              )}
              <button
                className="btn sm danger"
                onClick={() => {
                  if (confirm('¿Salir de la mesa? Podrás volver con el código mientras siga abierta.'))
                    api.leaveRoom(room.id).then(() => nav('/jugar')).catch((e) => toast(toGameError(e).message))
                }}
              >
                Salir de la mesa
              </button>
            </div>
          )}
        </header>

        {readOnly && <div className="gt-banner">La partida ha terminado. La mesa queda en solo lectura.</div>}
        {attachFrom && (
          <div className="gt-banner">
            Toca la carta base para apilar · <button className="btn sm" onClick={() => setAttachFrom(null)}>Cancelar</button>
          </div>
        )}

        <div className="gt-board" onClick={(e) => e.target === e.currentTarget && setSelected(new Set())}>
          <div className={`gt-others n${others.length}`}>
            {others.map((p) => (
              <PlayerArea key={p.user_id} player={p} compact={others.length > 1} flip />
            ))}
          </div>
          <Field />
          {meP && isPlayer && <PlayerArea player={meP} />}
        </div>
        {isPlayer && <Hand />}

        {hoverInfo && !drag && (
          <div className="gt-hover" aria-hidden>
            <CardImage card={hoverInfo} large />
          </div>
        )}
        {drag &&
          createPortal(
            <div className="gt-ghost" style={{ left: drag.x, top: drag.y } as CSSProperties}>
              {drag.card.c && cat.byId.get(drag.card.c) ? <CardImage card={cat.byId.get(drag.card.c)!} /> : <div className="gt-back" />}
              {drag.ids.length > 1 && <span className="gt-ghost-n">{drag.ids.length}</span>}
            </div>,
            document.body,
          )}
      </div>

      {menuCard &&
        (menuCard.own === me && !readOnly ? (
          <CardMenu card={menuCard} onClose={() => setMenuCard(null)} run={run} />
        ) : (
          <CardPreview card={menuCard} onClose={() => setMenuCard(null)} />
        ))}
      {zoneMenu && <ZoneMenu owner={zoneMenu.owner} zone={zoneMenu.zone} onClose={() => setZoneMenu(null)} run={run} />}
      {showLog && <HistoryPanel log={state.log} onClose={() => setShowLog(false)} canUndo={!!undoEntry && !readOnly} onUndo={() => run('undo', { of: undoEntry?.v }, 'Acción deshecha')} />}
    </Ctx.Provider>
  )
}
