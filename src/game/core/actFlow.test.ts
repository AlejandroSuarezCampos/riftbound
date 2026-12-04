import { describe, expect, it, vi } from 'vitest'
import { runAction } from './actFlow'
import { GameError } from './errors'
import { fromView, type TableState } from './tableState'
import type { ActResult, LogEntry } from './types'

const ok = (v: number): ActResult => ({ v, zones: [] })
const log = (v: number, actor: string, extra: Partial<LogEntry> = {}): LogEntry => ({ v, actor, type: 'move', summary: {}, reversible: true, at: '', ...extra })
const table = (v: number, entries: LogEntry[] = []): TableState => fromView({ v, status: 'playing', players: [], zones: [] }, entries)
const conflict = () => new GameError('version_conflict', 'x')

describe('runAction (M2: reintentos seguros)', () => {
  it('conflicto al barajar: sincroniza y repite con la versión nueva', async () => {
    let s = table(5)
    const send = vi.fn().mockRejectedValueOnce(conflict()).mockResolvedValueOnce(ok(8))
    const sync = vi.fn(async () => { s = table(7) })
    const res = await runAction('shuffle', { zone: 'deck' }, { send, sync, state: () => s, me: 'a', wait: async () => {} })
    expect(res.v).toBe(8)
    expect(sync).toHaveBeenCalledTimes(1)
    expect(send.mock.calls.map((c) => c[0])).toEqual([5, 7]) // la segunda vez, con la versión autoritativa
  })

  it('deshacer: si tras sincronizar la acción a deshacer ya no es la misma, no reintenta', async () => {
    let s = table(5, [log(5, 'a')])
    const send = vi.fn().mockRejectedValue(conflict())
    // Mientras tanto, otra acción propia más nueva (p. ej. un doble clic) pasa a ser la última.
    const sync = vi.fn(async () => { s = table(6, [log(5, 'a'), log(6, 'a')]) })
    await expect(runAction('undo', { of: 5 }, { send, sync, state: () => s, me: 'a', wait: async () => {} })).rejects.toMatchObject({ code: 'undo_state_changed' })
    expect(send).toHaveBeenCalledTimes(1)
  })

  it('deshacer: si sigue siendo la misma acción, reintenta', async () => {
    let s = table(5, [log(5, 'a')])
    const send = vi.fn().mockRejectedValueOnce(conflict()).mockResolvedValueOnce(ok(7))
    const sync = vi.fn(async () => { s = table(6, [log(5, 'a'), log(6, 'b', { type: 'roll', reversible: false, undone: true })]) })
    // (la v6 es de otro jugador pero está deshecha: la última acción viva sigue siendo la v5)
    await expect(runAction('undo', { of: 5 }, { send, sync, state: () => s, me: 'a', wait: async () => {} })).resolves.toMatchObject({ v: 7 })
    expect(send.mock.calls.map((c) => c[0])).toEqual([5, 6])
  })

  it('no reintenta conflictos indefinidamente', async () => {
    const s = table(5)
    const send = vi.fn().mockRejectedValue(conflict())
    const sync = vi.fn(async () => {})
    await expect(runAction('mulligan', { cards: ['x'] }, { send, sync, state: () => s, me: 'a', wait: async () => {} })).rejects.toMatchObject({ code: 'version_conflict' })
    expect(send).toHaveBeenCalledTimes(4)
  })

  it('errores de red: repite (el envío usa siempre el mismo id) y no sincroniza', async () => {
    const send = vi.fn().mockRejectedValueOnce(new TypeError('Failed to fetch')).mockResolvedValueOnce(ok(3))
    const sync = vi.fn(async () => {})
    await expect(runAction('move', { cards: ['x'], zone: 'base' }, { send, sync, state: () => table(2), me: 'a', wait: async () => {} })).resolves.toMatchObject({ v: 3 })
    expect(send.mock.calls.map((c) => c[0])).toEqual([null, null]) // acción no estricta: sin versión
    expect(sync).not.toHaveBeenCalled()
  })

  it('otros errores no se reintentan; los de estado piden sincronizar', async () => {
    const send = vi.fn().mockRejectedValue(new GameError('card_not_found', 'x'))
    const sync = vi.fn(async () => {})
    await expect(runAction('tap', { cards: ['x'] }, { send, sync, state: () => table(2), me: 'a', wait: async () => {} })).rejects.toMatchObject({ code: 'card_not_found' })
    expect(send).toHaveBeenCalledTimes(1)
    expect(sync).toHaveBeenCalledTimes(1)
  })
})
