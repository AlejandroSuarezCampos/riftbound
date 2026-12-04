import type { CardView, Delta, LogEntry, PlayerInfo, SyncResult, TableView, ZoneView } from './types'

/**
 * Estado de la mesa en el cliente: solo representa lo que el servidor ha confirmado.
 *
 * Cada zona guarda la versión con la que llegó. Los cambios llegan por dos caminos (la respuesta
 * a tu propia acción y el canal Realtime) y en cualquier orden: una zona solo se sustituye por
 * una versión más nueva, así que repetir o desordenar mensajes no corrompe el estado.
 * Si falta alguna versión (mensaje perdido), `missing()` lo detecta y se pide la vista completa.
 */

export interface ZoneState extends ZoneView {
  v: number
}

export interface TableState {
  /** versión de la última vista completa */
  base: number
  /** mayor versión aplicada */
  v: number
  status: TableView['status']
  zones: Record<string, ZoneState>
  players: PlayerInfo[]
  playersV: number
  /** versiones recibidas por encima de `base` */
  seen: number[]
  log: LogEntry[]
}

export const zoneKey = (owner: string | null | undefined, zone: string) => `${owner ?? ''}|${zone}`

export function emptyTable(): TableState {
  return { base: 0, v: 0, status: 'playing', zones: {}, players: [], playersV: 0, seen: [], log: [] }
}

export function fromView(view: TableView, log: LogEntry[] = []): TableState {
  const zones: Record<string, ZoneState> = {}
  for (const z of view.zones) zones[zoneKey(z.o, z.z)] = { ...z, v: view.v }
  return { base: view.v, v: view.v, status: view.status, zones, players: view.players, playersV: view.v, seen: [], log: mergeLog([], log) }
}

/** Una vista completa reciente sustituye el estado, salvo zonas que ya tengamos más nuevas. */
export function applyView(s: TableState, view: TableView, log?: LogEntry[]): TableState {
  const next = fromView(view, log ?? s.log)
  for (const [k, z] of Object.entries(s.zones)) if (z.v > view.v) next.zones[k] = z
  if (s.playersV > view.v) {
    next.players = s.players
    next.playersV = s.playersV
  }
  next.v = Math.max(view.v, s.v)
  next.seen = s.seen.filter((x) => x > view.v)
  if (log === undefined) next.log = s.log
  return next
}

export function applyDelta(s: TableState, d: Delta): TableState {
  if (d.v <= s.base) return s
  const zones = { ...s.zones }
  for (const z of d.zones ?? []) {
    const k = zoneKey(z.o, z.z)
    if (!zones[k] || zones[k].v < d.v) zones[k] = { ...z, v: d.v }
  }
  const newer = d.players && d.v > s.playersV
  return {
    ...s,
    v: Math.max(s.v, d.v),
    zones,
    players: newer ? d.players! : s.players,
    playersV: newer ? d.v : s.playersV,
    seen: s.seen.includes(d.v) ? s.seen : [...s.seen, d.v],
    log: d.log ? mergeLog(s.log, [d.log]) : s.log,
  }
}

/**
 * Respuesta de game_sync: el servidor ha devuelto todo lo que cambió hasta `res.v`, así que a partir
 * de ahí no falta ninguna versión anterior (la base avanza). Las zonas que ya tengamos más nuevas
 * (por la respuesta a una acción propia que llegó antes) se conservan.
 */
export function applySync(s: TableState, res: SyncResult): TableState {
  if (res.full) return applyView(s, res, mergeLog(s.log, res.log))
  if (res.v < s.base) return s
  const next = applyDelta({ ...s, base: Math.min(s.base, res.v - 1) }, { v: res.v, zones: res.zones, players: res.players })
  const base = Math.max(s.base, res.v)
  return { ...next, base, status: res.status, seen: next.seen.filter((x) => x > base), log: mergeLog(next.log, res.log) }
}

/** Versiones que deberían haber llegado y no lo han hecho. */
export function missing(s: TableState): number[] {
  const out: number[] = []
  const seen = new Set(s.seen)
  for (let v = s.base + 1; v < s.v; v++) if (!seen.has(v)) out.push(v)
  return out
}

/** Une entradas del historial sin duplicados y marca las deshechas. */
export function mergeLog(a: LogEntry[], b: LogEntry[]): LogEntry[] {
  const byV = new Map<number, LogEntry>()
  for (const e of [...a, ...b]) byV.set(e.v, { ...byV.get(e.v), ...e })
  const all = [...byV.values()].sort((x, y) => x.v - y.v)
  const undone = new Set(all.filter((e) => e.type === 'undo' && e.undo_of).map((e) => e.undo_of!))
  return all.map((e) => (undone.has(e.v) && !e.undone ? { ...e, undone: true } : e))
}

export function zoneOf(s: TableState, owner: string | null, zone: string): ZoneState | undefined {
  return s.zones[zoneKey(owner, zone)]
}

/** Cartas de una zona ordenadas, con las apiladas justo debajo de su carta base. */
export function orderedCards(z: ZoneView | undefined, slot?: number): CardView[] {
  if (!z) return []
  const cards = z.cards.filter((c) => slot === undefined || c.s === slot).sort((a, b) => a.p - b.p)
  const ids = new Set(cards.map((c) => c.id))
  const roots = cards.filter((c) => !c.a || !ids.has(c.a))
  const out: CardView[] = []
  for (const r of roots) {
    out.push(r)
    for (const ch of cards) if (ch.a === r.id) out.push(ch)
  }
  return out
}

/** ¿Puedo deshacer? Solo si la última acción no deshecha es mía y reversible. */
export function undoable(log: LogEntry[], me: string): LogEntry | null {
  for (let i = log.length - 1; i >= 0; i--) {
    const e = log[i]
    if (e.type === 'undo' || e.undone) continue
    if (e.type === 'start') return null
    return e.actor === me && e.reversible ? e : null
  }
  return null
}

/** Busca una carta por id en todas las zonas. */
export function findCard(s: TableState, id: string): { card: CardView; zone: ZoneState } | null {
  for (const z of Object.values(s.zones)) {
    const card = z.cards.find((c) => c.id === id)
    if (card) return { card, zone: z }
  }
  return null
}
