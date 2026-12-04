import { describe, expect, it } from 'vitest'
import { act, enabled, rpc, rpcError, startedRoom, view, zone } from './helpers'

/** Regresiones de las correcciones de la auditoría (M1, M2 y B*). */
const d = enabled ? describe : describe.skip

const fieldCards = (v: any) => v.zones.filter((z: any) => z.o === null && z.z === 'field').flatMap((z: any) => z.cards)

d('M1: expulsar en plena partida', () => {
  it('las cartas del expulsado salen del campo compartido y la partida sigue', async () => {
    const { room, users } = await startedRoom('ffa', 3, 3)
    const [a, b, c] = users
    const hand = (await act(c, room, 'draw', { count: 2 })).zones.find((z: any) => z.z === 'hand').cards
    await act(c, room, 'move', { cards: [hand[0].id], zone: 'field', slot: 1, face: 'up' })
    await act(c, room, 'move', { cards: [hand[1].id], zone: 'field', slot: 2, face: 'down' })
    await act(b, room, 'draw', { count: 1, to: 'base' })
    const bHand = (await act(b, room, 'draw', { count: 1 })).zones.find((z: any) => z.z === 'hand').cards[0]
    await act(b, room, 'move', { cards: [bHand.id], zone: 'field', slot: 1 })
    const seenByB = fieldCards(await view(b, room)).filter((x: any) => x.own === c.id)
    expect(seenByB).toHaveLength(2)
    const vBefore = (await view(a, room)).v

    await rpc(a, 'game_kick', { p_room: room, p_user: c.id })

    for (const u of [a, b]) {
      const v = await view(u, room)
      const field = fieldCards(v)
      expect(field.some((x: any) => x.own === c.id)).toBe(false) // nada del expulsado bloqueado en el campo
      expect(field.filter((x: any) => x.own === b.id)).toHaveLength(1) // lo de los demás sigue igual
      expect(v.zones.some((z: any) => z.o === c.id)).toBe(false) // su zona ya no se muestra
      expect(v.v).toBe(vBefore + 1)
    }
    const hist = await rpc(a, 'game_history', { p_room: room })
    expect(hist.at(-1)).toMatchObject({ type: 'kick', actor: a.id, reversible: false, summary: { user: c.id, n: 2 } })
    // La sincronización incremental informa del cambio del campo.
    const s = await rpc(b, 'game_sync', { p_room: room, p_after: vBefore })
    expect(s.zones.map((z: any) => z.z)).toContain('field')
    // El expulsado no puede actuar ni ver la mesa; los demás siguen jugando.
    expect(await rpcError(c, 'game_get_view', { p_room: room })).toContain('not_member')
    await act(b, room, 'draw', { count: 1 })
    expect(await rpcError(a, 'game_act', { p_room: room, p_client_action_id: crypto.randomUUID(), p_expected_version: (await view(a, room)).v, p_type: 'undo', p_payload: {} })).toMatch(/undo_not_yours|not_reversible/)
  })
})

d('M2: deshacer con reintentos seguros', () => {
  it('deshacer indica qué acción deshace: si ya no es la última, no deshace otra', async () => {
    const { room, users } = await startedRoom('1v1', 2)
    const [a] = users
    await act(a, room, 'draw', { count: 1 }) // v2
    await act(a, room, 'draw', { count: 1 }) // v3
    let v = (await view(a, room)).v
    // Un reintento que llegara tarde para deshacer la v2 no deshace la v3.
    expect(await rpcError(a, 'game_act', { p_room: room, p_client_action_id: crypto.randomUUID(), p_expected_version: v, p_type: 'undo', p_payload: { of: 2 } })).toContain('undo_state_changed')
    await act(a, room, 'undo', { of: 3 }, v)
    v = (await view(a, room)).v
    await act(a, room, 'undo', { of: 2 }, v)
    expect(zone(await view(a, room), a.id, 'hand').n).toBe(0)
  })
})
