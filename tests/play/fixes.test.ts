import { execFileSync } from 'node:child_process'
import { describe, expect, it } from 'vitest'
import { act, enabled, newUser, rpc, rpcError, startedRoom, view, zone } from './helpers'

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

const DB = process.env.SUPABASE_TEST_DB_URL ?? ''
const sql = (q: string) => execFileSync('psql', [DB, '-Atc', q], { encoding: 'utf8' }).trim()

d('B*: validaciones y errores controlados', () => {
  it('B1: barajar, deshacer y mulligan exigen la versión', async () => {
    const { room, users } = await startedRoom('1v1', 2)
    const [a] = users
    for (const [type, payload] of [['shuffle', { zone: 'deck' }], ['undo', {}], ['mulligan', { cards: [] }]] as const) {
      expect(await rpcError(a, 'game_act', { p_room: room, p_client_action_id: crypto.randomUUID(), p_expected_version: null, p_type: type, p_payload: payload })).toContain('version_required')
    }
  })

  it('B3: configuraciones fuera de rango o nulas dan errores controlados, nunca el error crudo', async () => {
    const a = await newUser('A')
    expect(await rpcError(a, 'game_create_room', { p_mode: '1v1', p_field_slots: 99 })).toBe('game:invalid_slots')
    expect(await rpcError(a, 'game_create_room', { p_mode: null })).toBe('game:invalid_mode')
    const r = await rpc(a, 'game_create_room', { p_mode: '2v2' })
    expect(await rpcError(a, 'game_update_room', { p_room: r.id, p_mode: null })).toBe('game:invalid_mode')
    expect(await rpcError(a, 'game_update_room', { p_room: r.id, p_mode: '2v2', p_field_slots: 0 })).toBe('game:invalid_slots')
    expect(await rpcError(a, 'game_set_seat', { p_room: r.id, p_seat: null })).toBe('game:invalid_seat')
    expect(await rpcError(a, 'game_set_team', { p_room: r.id, p_team: null })).toBe('game:invalid_team')
    expect(await rpcError(a, 'game_set_ready', { p_room: r.id, p_ready: null })).toBe('game:invalid_payload')
    const room = await rpc(a, 'game_get_room', { p_room: r.id })
    expect(room.players[0]).toMatchObject({ seat: 1, team: 1, ready: false }) // nada quedó a null
  })

  it('B4: el mazo solo admite identificadores de carta válidos y limpia el nombre', async () => {
    const a = await newUser('A')
    const r = await rpc(a, 'game_create_room', { p_mode: '1v1' })
    const bad = async (row: Record<string, unknown>) => {
      const { data, error } = await a.sb.from('decks').insert({ name: 'x', cards: [], ...row }).select().single()
      if (error) throw new Error(error.message)
      return rpcError(a, 'game_select_deck', { p_room: r.id, p_deck: data.id })
    }
    expect(await bad({ legend: 'x'.repeat(5000) })).toBe('game:invalid_deck')
    expect(await bad({ champion: '<img src=x onerror=alert(1)>' })).toBe('game:invalid_deck')
    expect(await bad({ cards: [{ card_id: 'ok-1', qty: 1, zone: 'main' }, { card_id: 'mal id\n', qty: 1, zone: 'main' }] })).toBe('game:invalid_deck')
    const { data } = await a.sb.from('decks').insert({ name: '  Mi\u0007 mazo\n'.padEnd(200, '!'), legend: 'cm845712', cards: [{ card_id: 'cm845880', qty: 3, zone: 'main' }] }).select().single()
    await rpc(a, 'game_select_deck', { p_room: r.id, p_deck: data!.id })
    const mine = (await rpc(a, 'game_get_room', { p_room: r.id })).my_deck as string
    expect(mine.startsWith('Mi mazo')).toBe(true)
    expect(mine.length).toBeLessThanOrEqual(80)
    expect([...mine].every((ch) => ch.charCodeAt(0) >= 32)).toBe(true) // sin caracteres de control
  })

  it('B6: mulligan con el mazo casi vacío no vuelve a robar las cartas devueltas', async () => {
    const { room, users } = await startedRoom('1v1', 2)
    const [a] = users
    await act(a, room, 'draw', { count: 19 }) // el mazo de prueba tiene 20: queda 1
    await act(a, room, 'look', { zone: 'deck', count: 1 })
    const top = zone(await view(a, room), a.id, 'deck').cards[0]
    const hand = zone(await view(a, room), a.id, 'hand').cards
    const back = [hand[0], hand[1]]
    const r = await act(a, room, 'mulligan', { cards: back.map((c: any) => c.id) })
    const after = await view(a, room)
    const newHand = zone(after, a.id, 'hand')
    expect(newHand.n).toBe(18) // 19 − 2 devueltas + 1 robada (no había más)
    expect(newHand.cards.filter((c: any) => c.c === top.c).length).toBeGreaterThanOrEqual(1) // robó la de arriba
    expect(zone(after, a.id, 'deck').n).toBe(2) // las dos devueltas, al fondo
    expect(r.zones).toBeDefined()
    const log = (await rpc(a, 'game_history', { p_room: room })).at(-1)
    expect(log.summary).toMatchObject({ n: 2, drawn: 1 })
  })

  it('B8: una sala inexistente y una ajena dan el mismo error', async () => {
    const { room } = await startedRoom('1v1', 2)
    const x = await newUser('X')
    const ghost = crypto.randomUUID()
    for (const [fn, extra] of [['game_get_room', {}], ['game_get_view', {}], ['game_history', {}], ['game_sync', { p_after: 1 }], ['game_leave_room', {}], ['game_end', {}]] as const) {
      const a = await rpcError(x, fn, { p_room: room, ...extra })
      const b = await rpcError(x, fn, { p_room: ghost, ...extra })
      expect([fn, a]).toEqual([fn, 'game:not_member'])
      expect([fn, b]).toEqual([fn, 'game:not_member'])
    }
    const actOn = (id: string) => rpcError(x, 'game_act', { p_room: id, p_client_action_id: crypto.randomUUID(), p_expected_version: null, p_type: 'draw', p_payload: {} })
    expect(await actOn(room)).toBe(await actOn(ghost))
  })

  it('B2: ya no se guardan snapshots', async () => {
    if (!DB) return
    const { room, users } = await startedRoom('1v1', 2)
    for (let i = 0; i < 26; i++) await act(users[0], room, 'roll', { sides: 6 })
    expect(sql(`select count(*) from public.game_snapshots where room_id = '${room}'`)).toBe('0')
  })
})
