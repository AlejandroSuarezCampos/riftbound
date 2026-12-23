import { describe, expect, it } from 'vitest'
import { keepChannel } from '../../src/game/core/keepChannel'
import { enabled, newUser, rpc, sleep, waitFor } from './helpers'

/**
 * Reconexión con el Realtime real: el primer intento falla (aún no es miembro de la sala) y, cuando
 * ya puede entrar, el canal conecta y se queda estable, sin abrirse y cerrarse cada pocos segundos.
 */
const d = enabled ? describe : describe.skip

d('reconexión del canal de la sala', () => {
  it('tras un fallo inicial conecta y se queda conectado', async () => {
    const [host, guest] = [await newUser('Host'), await newUser('Invitado')]
    const room = await rpc(host, 'game_create_room', { p_mode: '1v1' })
    const seen: string[] = []
    let opened = 0
    const close = keepChannel({
      open: async (report) => {
        opened++
        await guest.sb.realtime.setAuth()
        const ch = guest.sb.channel(`game:${room.id}`, { config: { private: true } })
        ch.subscribe((s) => report(s, ch))
        return ch
      },
      remove: (ch) => guest.sb.removeChannel(ch),
      onStatus: (s) => seen.push(s),
      retryMs: 1000,
    })
    try {
      expect(await waitFor(() => seen.includes('CHANNEL_ERROR'), 10000)).toBe(true)
      expect(seen).not.toContain('SUBSCRIBED')
      await rpc(guest, 'game_join_room', { p_code: room.code })
      expect(await waitFor(() => seen.at(-1) === 'SUBSCRIBED', 12000)).toBe(true)
      const [n, events] = [opened, seen.length]
      await sleep(4000) // con el fallo anterior se habría reabierto unas 4 veces
      expect(opened).toBe(n)
      expect(seen.length).toBe(events)
    } finally {
      close()
    }
  })
})
