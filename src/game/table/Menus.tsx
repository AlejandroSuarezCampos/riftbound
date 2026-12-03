import { useState, type ReactNode } from 'react'
import { CardImage, Modal } from '../../components/ui'
import { orderedCards, zoneOf, type ZoneState } from '../core/tableState'
import type { ActionType, CardView, LogEntry } from '../core/types'
import { useTableCtx } from './context'
import { describe } from './describe'
import type { MoveTarget } from './layout'

type Run = (type: ActionType, payload: Record<string, unknown>, ok?: string) => void

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="gt-msec">
      <div className="gt-mtitle">{title}</div>
      <div className="gt-mbtns">{children}</div>
    </div>
  )
}

/** Destinos a los que se puede mover una carta propia. */
function MoveButtons({ ids, from, run, onDone }: { ids: string[]; from?: ZoneState; run: Run; onDone: () => void }) {
  const t = useTableCtx()
  const go = (m: MoveTarget | { zone: string; slot: number; label: string }) => {
    const p: Record<string, unknown> = { cards: ids, zone: m.zone }
    if ('slot' in m) p.slot = m.slot
    if ('position' in m && m.position) p.index = m.position === 'top' ? 0 : null
    if ('face' in m && m.face) p.face = m.face
    run('move', p)
    onDone()
  }
  return (
    <Section title="Mover a">
      {Array.from({ length: t.fieldSlots }, (_, i) => (
        <button key={`f${i}`} className="btn sm" onClick={() => go({ zone: t.layout.shared.zone, slot: i + 1, label: '' })}>
          {t.layout.shared.label} {i + 1}
        </button>
      ))}
      {t.layout.moveTargets
        .filter((m) => !(from && from.z === m.zone && !m.position && !m.face))
        .map((m) => (
          <button key={m.label} className="btn sm" onClick={() => go(m)}>
            {m.label}
          </button>
        ))}
    </Section>
  )
}

/** Menú de una carta (pulsación larga, clic derecho o clic en carta ajena). */
export function CardMenu({ card, onClose, run }: { card: CardView; onClose: () => void; run: Run }) {
  const t = useTableCtx()
  const where = Object.values(t.state.zones).find((z) => z.cards.some((c) => c.id === card.id))
  const info = card.c ? t.cat.byId.get(card.c) : undefined
  const mine = card.own === t.me && !t.readOnly
  const lay = where ? t.layout.zones[where.z] : undefined
  const isPublic = !!where && !lay?.private && !lay?.ordered
  const ids = t.selected.has(card.id) && t.selected.size > 1 ? [...t.selected] : [card.id]
  const many = ids.length > 1
  const others = t.players.filter((p) => p.user_id !== t.me && p.status !== 'kicked')
  const done = (fn: () => void) => () => {
    fn()
    onClose()
  }
  const count = card.n?.n ?? 0

  return (
    <Modal narrow onClose={onClose}>
      <div className="modal-body gt-menu">
        <div className="gt-mhead">
          <div className="gt-mimg">{info ? <CardImage card={info} large /> : <div className="gt-back" />}</div>
          <div>
            <div className="sheet-title" style={{ marginBottom: 4 }}>{info?.name ?? (card.c ? card.c : 'Carta boca abajo')}</div>
            <div className="small muted">
              {where ? (where.o ? `${lay?.label ?? where.z}${where.o !== t.me ? ` de ${t.players.find((p) => p.user_id === where.o)?.name ?? '?'}` : ''}` : `${t.layout.shared.label} ${card.s}`) : ''}
              {many && ` · ${ids.length} cartas seleccionadas`}
            </div>
            {info?.text && <p className="small gt-mtext">{info.text}</p>}
          </div>
        </div>
        {mine && (
          <>
            {isPublic && (
              <Section title="Carta">
                <button className="btn sm" onClick={done(() => run('tap', { cards: ids, value: !card.t }))}>{card.t ? 'Enderezar' : 'Girar'}</button>
                <button className="btn sm" onClick={done(() => run('flip', { cards: ids, face_up: !card.f }))}>{card.f ? 'Boca abajo' : 'Boca arriba'}</button>
                {!many && (
                  <>
                    <button className="btn sm" onClick={done(() => run('counter', { card: card.id, key: 'n', delta: -1 }))}>Contador −</button>
                    <button className="btn sm" onClick={done(() => run('counter', { card: card.id, key: 'n', delta: 1 }))}>Contador +{count ? ` (${count})` : ''}</button>
                    {count !== 0 && <button className="btn sm" onClick={done(() => run('counter', { card: card.id, key: 'n', value: 0 }))}>Quitar contador</button>}
                    {card.a ? (
                      <button className="btn sm" onClick={done(() => run('attach', { card: card.id, to: null }))}>Separar</button>
                    ) : (
                      <button className="btn sm" onClick={done(() => t.startAttach(card.id))}>Apilar sobre…</button>
                    )}
                  </>
                )}
              </Section>
            )}
            {(!isPublic || !card.f) && (
              <Section title="Información">
                <button className="btn sm" onClick={done(() => run('reveal', { cards: ids, to: 'all' }, 'Carta revelada a todos'))}>Revelar a todos</button>
                {others.map((p) => (
                  <button key={p.user_id} className="btn sm" onClick={done(() => run('reveal', { cards: ids, to: [p.user_id] }, `Enseñada a ${p.name}`))}>
                    Enseñar a {p.name}
                  </button>
                ))}
                <button className="btn sm" onClick={done(() => run('hide', { cards: ids }, 'Carta oculta de nuevo'))}>Volver a ocultar</button>
              </Section>
            )}
            {where?.z === t.layout.hand && (
              <Section title="Mulligan manual">
                <button className="btn sm" onClick={done(() => run('mulligan', { cards: ids }))}>
                  {many ? `Devolver ${ids.length} al fondo y robar ${ids.length}` : 'Devolver al fondo y robar 1'}
                </button>
              </Section>
            )}
            <MoveButtons ids={ids} from={where} run={run} onDone={onClose} />
          </>
        )}
      </div>
    </Modal>
  )
}

/** Menú de una zona (pulsar un mazo, el descarte…) con visor de sus cartas. */
export function ZoneMenu({ owner, zone, onClose, run }: { owner: string | null; zone: string; onClose: () => void; run: Run }) {
  const t = useTableCtx()
  const z = zoneOf(t.state, owner, zone)
  const lay = t.layout.zones[zone]
  const mine = owner === t.me && !t.readOnly
  const [n, setN] = useState(1)
  const cards = orderedCards(z)
  const [sel, setSel] = useState<string[]>([])
  const ownerName = owner && owner !== t.me ? ` de ${t.players.find((p) => p.user_id === owner)?.name ?? '?'}` : ''
  const total = z?.n ?? 0
  const isRunes = zone === 'rune_deck'

  return (
    <Modal onClose={onClose}>
      <div className="modal-body gt-menu">
        <div className="sheet-title">{lay?.label ?? zone}{ownerName} · {total}</div>
        {mine && lay?.ordered && (
          <>
            <Section title="Acciones">
              <span className="gt-num">
                <button className="gt-mini" onClick={() => setN((x) => Math.max(1, x - 1))} aria-label="Menos">−</button>
                <b>{n}</b>
                <button className="gt-mini" onClick={() => setN((x) => Math.min(total || 1, x + 1))} aria-label="Más">+</button>
              </span>
              {isRunes ? (
                <button className="btn sm primary" disabled={!total} onClick={() => { run('draw', { from: zone, to: 'runes', count: n, face: 'up' }); onClose() }}>Sacar {n} a Runas</button>
              ) : (
                <button className="btn sm primary" disabled={!total} onClick={() => { run('draw', { from: zone, to: t.layout.hand, count: n }); onClose() }}>Robar {n}</button>
              )}
              <button className="btn sm" disabled={!total} onClick={() => run('look', { zone, count: n }, `Miras ${n} carta(s)`)}>Mirar {n} de arriba</button>
              <button className="btn sm" disabled={!total} onClick={() => run('look', { zone }, 'Buscas en el mazo')}>Buscar (ver todas)</button>
              <button className="btn sm" disabled={!total} onClick={() => { run('shuffle', { zone }, 'Barajado'); onClose() }}>Barajar</button>
            </Section>
            <Section title="Sacar de arriba boca arriba">
              {['base', 'trash', 'banish', 'runes', 'aux'].filter((x) => x !== zone && t.layout.zones[x]).map((x) => (
                <button key={x} className="btn sm" disabled={!total} onClick={() => { run('draw', { from: zone, to: x, count: n, face: 'up' }); onClose() }}>
                  {n} a {t.layout.zones[x].label}
                </button>
              ))}
            </Section>
          </>
        )}
        {cards.length > 0 ? (
          <>
            <div className="small muted" style={{ margin: '10px 0 6px' }}>
              {lay?.ordered ? 'Cartas que conoces (de arriba abajo)' : 'Cartas'}
              {mine && ' · toca para seleccionar'}
            </div>
            <div className="gt-viewer">
              {cards.map((c) => (
                <div
                  key={c.id}
                  className={`gt-vcard ${sel.includes(c.id) ? 'sel' : ''}`}
                  onClick={() => (mine ? setSel((s) => (s.includes(c.id) ? s.filter((x) => x !== c.id) : [...s, c.id])) : t.openCard(c))}
                >
                  <ViewerCard card={c} />
                </div>
              ))}
            </div>
            {mine && sel.length > 0 && <MoveButtons ids={sel} from={z} run={run} onDone={onClose} />}
          </>
        ) : (
          <p className="small muted">{lay?.private && !mine ? 'Zona privada: solo ves cuántas cartas hay.' : lay?.ordered ? 'No conoces ninguna carta de esta pila.' : 'Vacía.'}</p>
        )}
      </div>
    </Modal>
  )
}

function ViewerCard({ card }: { card: CardView }) {
  const t = useTableCtx()
  const info = card.c ? t.cat.byId.get(card.c) : undefined
  return info ? <CardImage card={info} /> : <div className="gt-back" />
}

/** Vista grande de una carta (cartas de otros jugadores). */
export function CardPreview({ card, onClose }: { card: CardView; onClose: () => void }) {
  const t = useTableCtx()
  const info = card.c ? t.cat.byId.get(card.c) : undefined
  return (
    <Modal narrow onClose={onClose}>
      <div className="modal-body gt-menu">
        <div className="gt-mhead">
          <div className="gt-mimg">{info ? <CardImage card={info} large /> : <div className="gt-back" />}</div>
          <div>
            <div className="sheet-title">{info?.name ?? 'Carta boca abajo'}</div>
            {info?.text && <p className="small gt-mtext">{info.text}</p>}
          </div>
        </div>
      </div>
    </Modal>
  )
}

export function HistoryPanel({ log, onClose, onUndo, canUndo }: { log: LogEntry[]; onClose: () => void; onUndo: () => void; canUndo: boolean }) {
  const t = useTableCtx()
  const name = (id: string) => t.cat.byId.get(id)?.name ?? id
  return (
    <Modal onClose={onClose}>
      <div className="modal-body">
        <div className="row" style={{ justifyContent: 'space-between', marginBottom: 12 }}>
          <div className="sheet-title" style={{ margin: 0 }}>Historial</div>
          <button className="btn sm" disabled={!canUndo} onClick={onUndo}>Deshacer mi última acción</button>
        </div>
        <ol className="gt-log">
          {[...log].reverse().map((e) => (
            <li key={e.v} className={e.undone ? 'undone' : ''}>
              <span className="gt-logv">#{e.v}</span>
              <span>{describe(e, t.layout, t.players, name, t.me)}</span>
              <time>{new Date(e.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</time>
            </li>
          ))}
        </ol>
        <p className="small muted">El historial es público y nunca muestra cartas ocultas. Deshacer solo funciona con tu última acción si nadie ha jugado después, y deja constancia en el historial.</p>
      </div>
    </Modal>
  )
}

