import { describe, expect, it } from 'vitest'
import { applyDelta, applySync, applyView, fromView, mergeLog, missing, orderedCards, undoable, zoneOf } from './tableState'
import type { LogEntry, TableView } from './types'

const view = (v: number, n = 1): TableView => ({
  v,
  status: 'playing',
  players: [],
  zones: [
    { o: 'a', z: 'hand', n, cards: [{ id: 'x', c: 'C1', own: 'a', p: 0, s: 0, f: false, k: true }] },
    { o: 'b', z: 'hand', n: 3, cards: [] },
  ],
})
const log = (v: number, actor = 'a', type = 'move', extra: Partial<LogEntry> = {}): LogEntry => ({ v, actor, type, summary: {}, reversible: true, at: '', ...extra })

describe('tableState', () => {
  it('aplica deltas solo si son más nuevos que la zona', () => {
    let s = fromView(view(5))
    s = applyDelta(s, { v: 7, zones: [{ o: 'a', z: 'hand', n: 0, cards: [] }] })
    s = applyDelta(s, { v: 6, zones: [{ o: 'a', z: 'hand', n: 9, cards: [] }] }) // llega tarde: se ignora
    expect(zoneOf(s, 'a', 'hand')!.n).toBe(0)
    s = applyDelta(s, { v: 7, zones: [{ o: 'a', z: 'hand', n: 4, cards: [] }] }) // duplicado
    expect(zoneOf(s, 'a', 'hand')!.n).toBe(0)
    expect(s.v).toBe(7)
  })

  it('detecta versiones perdidas y una vista completa las resuelve', () => {
    let s = fromView(view(5))
    s = applyDelta(s, { v: 6 })
    s = applyDelta(s, { v: 9 })
    expect(missing(s)).toEqual([7, 8])
    s = applyView(s, view(8, 2))
    expect(missing(s)).toEqual([])
    expect(s.v).toBe(9)
  })

  it('una vista antigua no pisa zonas más nuevas', () => {
    let s = fromView(view(5))
    s = applyDelta(s, { v: 8, zones: [{ o: 'b', z: 'hand', n: 1, cards: [] }] })
    s = applyView(s, view(6))
    expect(zoneOf(s, 'b', 'hand')!.n).toBe(1)
    expect(zoneOf(s, 'a', 'hand')!.cards[0].c).toBe('C1')
  })

  it('historial sin duplicados y con deshechas marcadas', () => {
    const l = mergeLog([log(2), log(3)], [log(3), log(4, 'a', 'undo', { undo_of: 3, reversible: false })])
    expect(l.map((e) => e.v)).toEqual([2, 3, 4])
    expect(l.find((e) => e.v === 3)!.undone).toBe(true)
  })

  it('solo se puede deshacer la última acción propia y reversible', () => {
    expect(undoable([log(1, 'a', 'start'), log(2, 'a')], 'a')?.v).toBe(2)
    expect(undoable([log(1, 'a', 'start'), log(2, 'a'), log(3, 'b')], 'a')).toBeNull()
    expect(undoable([log(2, 'a'), log(3, 'b', 'move', { undone: true }), log(4, 'b', 'undo', { undo_of: 3 })], 'a')?.v).toBe(2)
    expect(undoable([log(2, 'a', 'shuffle', { reversible: false })], 'a')).toBeNull()
    expect(undoable([log(1, 'a', 'start')], 'a')).toBeNull()
  })

  it('ordena las cartas apiladas debajo de su base', () => {
    const cards = [
      { id: 'u', own: 'a', p: 0, s: 0, f: true },
      { id: 'w', own: 'a', p: 1, s: 0, f: true },
      { id: 'e', own: 'a', p: 2, s: 0, f: true, a: 'u' },
    ]
    expect(orderedCards({ o: 'a', z: 'base', n: 3, cards }).map((c) => c.id)).toEqual(['u', 'e', 'w'])
  })

  it('game_sync incremental avanza la base, rellena huecos y conserva zonas más nuevas', () => {
    let s = fromView(view(5))
    s = applyDelta(s, { v: 9, zones: [{ o: 'a', z: 'hand', n: 7, cards: [] }] }) // respuesta propia, versión 9
    expect(missing(s)).toEqual([6, 7, 8])
    s = applySync(s, {
      v: 8, status: 'playing', full: false, players: [],
      zones: [{ o: 'a', z: 'hand', n: 2, cards: [] }, { o: 'b', z: 'hand', n: 5, cards: [] }],
      log: [log(6, 'b'), log(7, 'b'), log(8, 'b')],
    })
    expect(missing(s)).toEqual([]) // la sincronización cubre hasta la 8 y la 9 ya estaba
    expect(zoneOf(s, 'a', 'hand')!.n).toBe(7) // la zona de la versión 9 no se pisa con la 8
    expect(zoneOf(s, 'b', 'hand')!.n).toBe(5)
    expect(s.log.map((e) => e.v)).toEqual([6, 7, 8])
    expect(s.base).toBe(8)
    expect(s.v).toBe(9)
  })

  it('una respuesta de game_sync antigua no retrocede la mesa; la completa la sustituye', () => {
    let s = fromView(view(10))
    const before = s
    s = applySync(s, { v: 4, status: 'playing', full: false, players: [], zones: [{ o: 'a', z: 'hand', n: 99, cards: [] }], log: [] })
    expect(s).toBe(before)
    s = applySync(s, { ...view(12, 3), full: true, log: [log(11), log(12)] })
    expect(zoneOf(s, 'a', 'hand')!.n).toBe(3)
    expect(s.base).toBe(12)
    expect(s.log.map((e) => e.v)).toEqual([11, 12])
  })
})

