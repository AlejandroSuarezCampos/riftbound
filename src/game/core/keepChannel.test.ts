import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { keepChannel } from './keepChannel'

/** Canal simulado que, como el real, emite CLOSED cuando se cierra. */
interface Fake { id: number; emit: (s: string) => void }

function setup(first: string[] = ['SUBSCRIBED']) {
  const opened: Fake[] = []
  const removed: number[] = []
  const seen: string[] = []
  const close = keepChannel<Fake>({
    open: async (report) => {
      const ch: Fake = { id: opened.length + 1, emit: (s) => report(s, ch) }
      opened.push(ch)
      const status = first[opened.length - 1] ?? 'SUBSCRIBED'
      if (status === 'THROW') throw new Error('sin red')
      setTimeout(() => ch.emit(status), 10)
      return ch
    },
    remove: async (ch) => {
      removed.push(ch.id)
      ch.emit('CLOSED')
    },
    onStatus: (s, ch) => seen.push(`${ch.id}:${s}`),
    retryMs: 4000,
  })
  return { opened, removed, seen, close }
}

describe('keepChannel (reconexión del canal de la sala)', () => {
  beforeEach(() => void vi.useFakeTimers())
  afterEach(() => void vi.useRealTimers())

  it('tras un fallo reconecta UNA vez y se queda conectado (sin bucle)', async () => {
    const t = setup(['CHANNEL_ERROR'])
    await vi.advanceTimersByTimeAsync(60_000)
    expect(t.opened).toHaveLength(2)
    expect(t.removed).toEqual([1])
    expect(t.seen).toEqual(['1:CHANNEL_ERROR', '2:SUBSCRIBED']) // el CLOSED del canal 1 se ignora
  })

  it('si el canal se recupera solo antes del reintento, no abre otro', async () => {
    const t = setup(['CHANNEL_ERROR'])
    await vi.advanceTimersByTimeAsync(1000)
    t.opened[0].emit('SUBSCRIBED')
    await vi.advanceTimersByTimeAsync(60_000)
    expect(t.opened).toHaveLength(1)
    expect(t.removed).toEqual([])
  })

  it('sigue reintentando mientras falle y también si abrir el canal lanza un error', async () => {
    const t = setup(['CHANNEL_ERROR', 'THROW', 'TIMED_OUT'])
    await vi.advanceTimersByTimeAsync(60_000)
    expect(t.opened).toHaveLength(4)
    expect(t.seen.at(-1)).toBe('4:SUBSCRIBED')
  })

  it('un cierre posterior del canal activo vuelve a conectar', async () => {
    const t = setup()
    await vi.advanceTimersByTimeAsync(20_000)
    t.opened[0].emit('CLOSED')
    await vi.advanceTimersByTimeAsync(60_000)
    expect(t.opened).toHaveLength(2)
    expect(t.seen).toEqual(['1:SUBSCRIBED', '1:CLOSED', '2:SUBSCRIBED'])
  })

  it('al cerrar definitivamente no reconecta ni avisa, aunque hubiera un reintento pendiente', async () => {
    const t = setup(['CHANNEL_ERROR'])
    await vi.advanceTimersByTimeAsync(1000)
    t.close()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(t.opened).toHaveLength(1)
    expect(t.removed).toEqual([1])
    expect(t.seen).toEqual(['1:CHANNEL_ERROR'])
  })

  it('cerrar mientras se está abriendo cierra ese canal y no deja ninguno abierto', async () => {
    const t = setup()
    t.close()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(t.removed).toEqual([1])
    expect(t.seen).toEqual([])
  })
})
