import { describe, expect, it } from 'vitest'
import { act, enabled, listen, makeDeck, newUser, rpc, rpcError, sleep, startedRoom, view, waitFor, zone } from './helpers'

/**
 * Pruebas de integración del servidor de Riftvault Play contra Supabase real (local).
 * Se ejecutan con `npm run test:play` (ver docs/riftvault-play.md); sin las variables
 * SUPABASE_TEST_* se omiten.
 */
const d = enabled ? describe : describe.skip

d('salas y lobby', () => {
  it('crea una sala con un código de 8 caracteres sin ambiguos', async () => {
    const a = await newUser('Ana')
    const r = await rpc(a, 'game_create_room', { p_mode: '1v1' })
    expect(r.code).toMatch(/^[A-HJ-NP-Z2-9]{8}$/)
    const room = await rpc(a, 'game_get_room', { p_room: r.id })
    expect(room.host_id).toBe(a.id)
    expect(room.players).toHaveLength(1)
    expect(room.players[0]).toMatchObject({ seat: 1, is_host: true, name: 'Ana' })
  })

  it('entra por código (sin importar mayúsculas ni guiones), controla plazas y no duplica', async () => {
    const [a, b, c] = [await newUser('A'), await newUser('B'), await newUser('C')]
    const r = await rpc(a, 'game_create_room', { p_mode: '1v1' })
    const fancy = `${r.code.slice(0, 4).toLowerCase()}-${r.code.slice(4)}`
    expect((await rpc(b, 'game_join_room', { p_code: fancy })).id).toBe(r.id)
    expect((await rpc(b, 'game_join_room', { p_code: r.code })).id).toBe(r.id) // repetir no duplica
    const room = await rpc(a, 'game_get_room', { p_room: r.id })
    expect(room.players.map((p: any) => p.seat)).toEqual([1, 2])
    expect(await rpcError(c, 'game_join_room', { p_code: r.code })).toContain('room_full')
  })

  it('limita los intentos con códigos incorrectos', async () => {
    const a = await newUser('Bruto')
    for (let i = 0; i < 8; i++) expect((await rpc(a, 'game_join_room', { p_code: 'ZZZZZZZZ' })).error).toBe('room_not_found')
    expect(await rpcError(a, 'game_join_room', { p_code: 'ZZZZZZZZ' })).toContain('too_many_attempts')
  })

  it('un no miembro no puede ver la sala ni leer tablas directamente', async () => {
    const [a, x] = [await newUser('A'), await newUser('X')]
    const r = await rpc(a, 'game_create_room', { p_mode: '1v1' })
    expect(await rpcError(x, 'game_get_room', { p_room: r.id })).toContain('not_member')
    expect(await rpcError(x, 'game_get_view', { p_room: r.id })).toContain('not_member')
    for (const t of ['game_rooms', 'game_players', 'game_cards', 'game_decks', 'game_actions', 'game_snapshots']) {
      const { data, error } = await a.sb.from(t).select('*')
      expect(error?.message ?? `filas: ${data?.length}`).toMatch(/permission denied/)
    }
    // Las funciones internas no son ejecutables desde la API.
    expect(await rpcError(a, '_game_cleanup')).toMatch(/permission denied|Could not find/)
  })

  it('solo el anfitrión expulsa; el expulsado no puede volver; el anfitrión se transfiere al salir', async () => {
    const [a, b, c] = [await newUser('A'), await newUser('B'), await newUser('C')]
    const r = await rpc(a, 'game_create_room', { p_mode: 'ffa', p_max_players: 3 })
    await rpc(b, 'game_join_room', { p_code: r.code })
    await rpc(c, 'game_join_room', { p_code: r.code })
    expect(await rpcError(b, 'game_kick', { p_room: r.id, p_user: c.id })).toContain('not_host')
    await rpc(a, 'game_kick', { p_room: r.id, p_user: c.id })
    expect(await rpcError(c, 'game_join_room', { p_code: r.code })).toContain('kicked')
    expect(await rpcError(c, 'game_get_room', { p_room: r.id })).toContain('not_member')
    await rpc(a, 'game_leave_room', { p_room: r.id })
    const room = await rpc(b, 'game_get_room', { p_room: r.id })
    expect(room.host_id).toBe(b.id)
  })

  it('asientos, equipos y validación antes de empezar', async () => {
    const us = [await newUser('A'), await newUser('B'), await newUser('C'), await newUser('D')]
    const r = await rpc(us[0], 'game_create_room', { p_mode: '2v2' })
    for (const u of us.slice(1)) await rpc(u, 'game_join_room', { p_code: r.code })
    expect(await rpcError(us[1], 'game_set_seat', { p_room: r.id, p_seat: 1 })).toContain('seat_taken')
    expect(await rpcError(us[1], 'game_set_seat', { p_room: r.id, p_seat: 3, p_user: us[2].id })).toContain('not_host')
    let room = await rpc(us[0], 'game_get_room', { p_room: r.id })
    expect(room.players.map((p: any) => p.team)).toEqual([1, 2, 1, 2])
    expect(room.start_problem).toBe('deck_required')
    for (const [i, u] of us.entries()) {
      const deck = await makeDeck(u, `T${i}`)
      await rpc(u, 'game_select_deck', { p_room: r.id, p_deck: deck.id })
    }
    expect(await rpcError(us[0], 'game_start', { p_room: r.id })).toContain('not_ready')
    for (const u of us.slice(1)) await rpc(u, 'game_set_ready', { p_room: r.id, p_ready: true })
    await rpc(us[1], 'game_set_team', { p_room: r.id, p_team: 1 }) // 3 contra 1
    for (const u of us.slice(1)) await rpc(u, 'game_set_ready', { p_room: r.id, p_ready: true })
    expect(await rpcError(us[0], 'game_start', { p_room: r.id })).toContain('teams_unbalanced')
    await rpc(us[0], 'game_set_team', { p_room: r.id, p_team: 2, p_user: us[2].id })
    for (const u of us.slice(1)) await rpc(u, 'game_set_ready', { p_room: r.id, p_ready: true })
    room = await rpc(us[0], 'game_get_room', { p_room: r.id })
    expect(room.start_problem).toBeNull()
    expect(await rpcError(us[1], 'game_start', { p_room: r.id })).toContain('not_host')
    await rpc(us[0], 'game_start', { p_room: r.id })
    room = await rpc(us[3], 'game_get_room', { p_room: r.id })
    expect(room.status).toBe('playing')
  })

  it('solo se puede elegir un mazo propio y la partida usa una copia', async () => {
    const [a, b] = [await newUser('A'), await newUser('B')]
    const r = await rpc(a, 'game_create_room', { p_mode: '1v1' })
    await rpc(b, 'game_join_room', { p_code: r.code })
    const deckA = await makeDeck(a, 'A')
    expect(await rpcError(b, 'game_select_deck', { p_room: r.id, p_deck: deckA.id })).toContain('deck_not_found')
    const deckB = await makeDeck(b, 'B')
    await rpc(a, 'game_select_deck', { p_room: r.id, p_deck: deckA.id })
    await rpc(b, 'game_select_deck', { p_room: r.id, p_deck: deckB.id })
    await rpc(b, 'game_set_ready', { p_room: r.id, p_ready: true })
    await rpc(a, 'game_start', { p_room: r.id })
    // Cambiar el mazo después no afecta a la partida.
    await a.sb.from('decks').update({ legend: 'OTRA', cards: [] }).eq('id', deckA.id)
    const v = await view(a, r.id)
    expect(zone(v, a.id, 'legend').cards[0].c).toBe('A-LEG')
    expect(zone(v, a.id, 'deck').n).toBe(20)
    expect(zone(v, a.id, 'rune_deck').n).toBe(12)
  })
})

d('privacidad', () => {
  it('nadie recibe cartas ocultas ajenas: vistas, respuestas, historial y Realtime', async () => {
    const { room, users } = await startedRoom('1v1', 2)
    const [a, b] = users
    // Los avisos de la mesa viajan por el canal de la sala (privado, solo miembros).
    const lb = await listen(b, `game:${room}`)
    expect(lb.status).toBe('SUBSCRIBED')
    const la = await listen(a, `game:${room}`)

    const drawn = await act(a, room, 'draw', { count: 4 })
    const hand = drawn.zones.find((z: any) => z.z === 'hand')
    expect(hand.n).toBe(4)
    expect(hand.cards.every((c: any) => c.c?.startsWith('U0-M'))).toBe(true) // A ve su mano

    await act(a, room, 'look', { zone: 'deck', count: 2 })
    await act(a, room, 'move', { cards: [hand.cards[0].id], zone: 'base', face: 'down' })
    await act(a, room, 'move', { cards: [hand.cards[1].id], zone: 'base' }) // boca arriba: pública
    await act(a, room, 'reveal', { cards: [hand.cards[2].id], to: [a.id] })
    await act(a, room, 'shuffle', { zone: 'deck' })
    await waitFor(() => lb.got.length >= 6)

    const vb = await view(b, room)
    const hb = zone(vb, a.id, 'hand')
    expect(hb.n).toBe(2)
    expect(hb.cards).toEqual([]) // ni ids ni posiciones
    expect(zone(vb, a.id, 'deck').cards).toEqual([])
    const baseB = zone(vb, a.id, 'base').cards
    expect(baseB).toHaveLength(2)
    expect(baseB.filter((c: any) => c.c)).toHaveLength(1) // la boca abajo no lleva identidad

    const history = await rpc(b, 'game_history', { p_room: room })
    const everything = JSON.stringify([vb, history, lb.got])
    const publicIds = new Set(['U0-LEG', 'U0-CH', hand.cards[1].c])
    const leaked = [...everything.matchAll(/U0-[A-Z]+\d*/g)].map((m) => m[0]).filter((x) => !publicIds.has(x))
    expect(leaked).toEqual([])
    // Ningún mensaje privado de A le llega a B y viceversa.
    expect(lb.got.every((m) => !JSON.stringify(m).includes('U0-M') || JSON.stringify(m).includes(hand.cards[1].c))).toBe(true)
    expect(la.got.length).toBeGreaterThan(0)
    await la.close()
    await lb.close()
  })

  it('no se puede escuchar el canal privado de otro jugador ni una sala ajena', async () => {
    const { room, users } = await startedRoom('1v1', 2)
    const [a, b] = users
    const x = await newUser('Intruso')
    const spy = await listen(b, `game:${room}:${a.id}`)
    const outsider = await listen(x, `game:${room}`)
    await act(a, room, 'draw', { count: 2 })
    await sleep(1500)
    expect(spy.got).toEqual([])
    expect(outsider.got).toEqual([])
    expect(spy.status).not.toBe('SUBSCRIBED')
    expect(outsider.status).not.toBe('SUBSCRIBED')
    // Los clientes no pueden emitir broadcasts falsos a la sala.
    const legit = await listen(b, `game:${room}`)
    const forged = await listen(a, `game:${room}`)
    await forged.ch.send({ type: 'broadcast', event: 'delta', payload: { fake: true } })
    await sleep(1000)
    expect(legit.got.filter((m) => m.payload?.fake)).toEqual([])
    for (const l of [spy, outsider, legit, forged]) await l.close()
  })

  it('las cartas reciben id nuevo al ocultarse o barajarse (no rastreables)', async () => {
    const { room, users } = await startedRoom('1v1', 2)
    const [a, b] = users
    const h = (await act(a, room, 'draw', { count: 1 })).zones.find((z: any) => z.z === 'hand').cards[0]
    const up = await act(a, room, 'move', { cards: [h.id], zone: 'base' })
    const pubId = up.zones.find((z: any) => z.z === 'base').cards[0].id
    expect(zone(await view(b, room), a.id, 'base').cards[0].id).toBe(pubId)
    const down = await act(a, room, 'flip', { cards: [pubId], face_up: false })
    const downId = down.zones.find((z: any) => z.z === 'base').cards[0].id
    expect(downId).not.toBe(pubId)
    const back = await act(a, room, 'move', { cards: [downId], zone: 'hand' })
    const handId = back.zones.find((z: any) => z.z === 'hand').cards[0].id
    expect(handId).not.toBe(downId)
    await act(a, room, 'look', { zone: 'deck', count: 3 })
    const seen = zone(await view(a, room), a.id, 'deck').cards.map((c: any) => c.id)
    expect(seen).toHaveLength(3)
    await act(a, room, 'shuffle', { zone: 'deck' })
    const after = zone(await view(a, room), a.id, 'deck')
    expect(after.cards).toEqual([]) // tras barajar ya no conoce ninguna
    expect(after.n).toBe(19)
  })
})

d('permisos de las acciones', () => {
  it('no se pueden tocar cartas ajenas ni dejar cartas en zonas ajenas', async () => {
    const { room, users } = await startedRoom('1v1', 2)
    const [a, b] = users
    const legendA = zone(await view(b, room), a.id, 'legend').cards[0].id
    expect(await rpcError(b, 'game_act', { p_room: room, p_client_action_id: crypto.randomUUID(), p_expected_version: null, p_type: 'tap', p_payload: { cards: [legendA] } })).toContain('not_your_card')
    const legendB = zone(await view(b, room), b.id, 'legend').cards[0].id
    expect(await rpcError(b, 'game_act', { p_room: room, p_client_action_id: crypto.randomUUID(), p_expected_version: null, p_type: 'move', p_payload: { cards: [legendB], zone: 'base', owner: a.id } })).toContain('not_your_zone')
    expect(await rpcError(b, 'game_act', { p_room: room, p_client_action_id: crypto.randomUUID(), p_expected_version: null, p_type: 'move', p_payload: { cards: [legendB], zone: 'nope' } })).toContain('invalid_zone')
    expect(await rpcError(b, 'game_act', { p_room: room, p_client_action_id: crypto.randomUUID(), p_expected_version: null, p_type: 'move', p_payload: { cards: [legendB], zone: 'field', slot: 9 } })).toContain('invalid_slot')
    expect(await rpcError(b, 'game_act', { p_room: room, p_client_action_id: crypto.randomUUID(), p_expected_version: null, p_type: 'explode', p_payload: {} })).toContain('unknown_action')
  })

  it('campos de batalla compartidos: cada uno mueve solo sus cartas', async () => {
    const { room, users } = await startedRoom('1v1', 2)
    const [a, b] = users
    const bfA = zone(await view(a, room), a.id, 'battlefields').cards[0].id
    const r = await act(a, room, 'move', { cards: [bfA], zone: 'field', slot: 1 })
    const f = r.zones.find((z: any) => z.z === 'field')
    expect(f.o).toBeNull()
    expect(f.cards[0]).toMatchObject({ c: 'U0-B0', s: 1, own: a.id, f: true })
    expect(await rpcError(b, 'game_act', { p_room: room, p_client_action_id: crypto.randomUUID(), p_expected_version: null, p_type: 'move', p_payload: { cards: [f.cards[0].id], zone: 'trash' } })).toContain('not_your_card')
  })
})

d('concurrencia, idempotencia y deshacer', () => {
  it('reintentar con el mismo id de acción no la repite', async () => {
    const { room, users } = await startedRoom('1v1', 2)
    const [a] = users
    const id = crypto.randomUUID()
    const first = await act(a, room, 'draw', { count: 1 }, null, id)
    const again = await act(a, room, 'draw', { count: 1 }, null, id)
    expect(again.duplicate).toBe(true)
    expect(again.v).toBe(first.v)
    expect(zone(await view(a, room), a.id, 'hand').n).toBe(1)
  })

  it('acciones simultáneas de dos jugadores: sin pérdidas ni versiones repetidas', async () => {
    const { room, users } = await startedRoom('1v1', 2)
    const [a, b] = users
    const jobs = []
    for (let i = 0; i < 15; i++) {
      jobs.push(act(a, room, 'draw', { count: 1 }))
      jobs.push(act(b, room, 'draw', { count: 1 }))
    }
    const res = await Promise.all(jobs)
    const versions = res.map((r) => r.v).sort((x, y) => x - y)
    expect(new Set(versions).size).toBe(30)
    expect(versions[0]).toBe(2)
    expect(versions[29]).toBe(31)
    const v = await view(a, room)
    expect(v.v).toBe(31)
    expect(zone(v, a.id, 'hand').n).toBe(15)
    expect(zone(v, b.id, 'hand').n).toBe(15)
    expect(zone(v, a.id, 'deck').n + zone(v, a.id, 'hand').n).toBe(20)
    const hist = await rpc(a, 'game_history', { p_room: room })
    expect(hist.map((h: any) => h.v)).toEqual(Array.from({ length: 31 }, (_, i) => i + 1))
  })

  it('barajar exige la versión actual', async () => {
    const { room, users } = await startedRoom('1v1', 2)
    const [a, b] = users
    await act(b, room, 'draw', { count: 1 })
    expect(await rpcError(a, 'game_act', { p_room: room, p_client_action_id: crypto.randomUUID(), p_expected_version: 1, p_type: 'shuffle', p_payload: { zone: 'deck' } })).toContain('version_conflict')
    await act(a, room, 'shuffle', { zone: 'deck' }, 2)
  })

  it('deshacer: solo la última acción propia, restaura el orden exacto y conserva el historial', async () => {
    const { room, users } = await startedRoom('1v1', 2)
    const [a, b] = users
    await act(a, room, 'draw', { count: 5 })
    const before = await view(a, room)
    const hand = zone(before, a.id, 'hand').cards
    await act(a, room, 'move', { cards: [hand[3].id, hand[1].id], zone: 'deck', index: 0 })
    await act(b, room, 'draw', { count: 1 })
    expect(await rpcError(a, 'game_act', { p_room: room, p_client_action_id: crypto.randomUUID(), p_expected_version: (await view(a, room)).v, p_type: 'undo', p_payload: {} })).toMatch(/undo_not_yours|undo_blocked/)
    // B deshace su robo y luego A puede deshacer su movimiento.
    await act(b, room, 'undo')
    await act(a, room, 'undo')
    const after = await view(a, room)
    expect(zone(after, a.id, 'hand').cards.map((c: any) => [c.c, c.p])).toEqual(hand.map((c: any) => [c.c, c.p]))
    expect(zone(after, a.id, 'deck').n).toBe(zone(before, a.id, 'deck').n)
    expect(zone(after, b.id, 'hand').n).toBe(0)
    const hist = await rpc(a, 'game_history', { p_room: room })
    expect(hist.map((h: any) => [h.type, h.undone])).toEqual([
      ['start', false], ['draw', false], ['move', true], ['draw', true], ['undo', false], ['undo', false],
    ])
    // No se puede deshacer el inicio, ni algo irreversible como barajar.
    await act(a, room, 'shuffle', { zone: 'deck' })
    expect(await rpcError(a, 'game_act', { p_room: room, p_client_action_id: crypto.randomUUID(), p_expected_version: (await view(a, room)).v, p_type: 'undo', p_payload: {} })).toContain('not_reversible')
  })

  it('contadores, girar, apilar y marcador manual se deshacen', async () => {
    const { room, users } = await startedRoom('1v1', 2)
    const [a] = users
    const ids = (await act(a, room, 'draw', { count: 2, to: 'base' })).zones.find((z: any) => z.z === 'base').cards.map((c: any) => c.id)
    await act(a, room, 'tap', { cards: [ids[0]] })
    await act(a, room, 'counter', { card: ids[0], key: 'n', delta: 3 })
    await act(a, room, 'attach', { card: ids[1], to: ids[0] })
    await act(a, room, 'player_counter', { key: 'score', delta: 2 })
    let v = await view(a, room)
    let base = zone(v, a.id, 'base').cards
    expect(base.find((c: any) => c.id === ids[0])).toMatchObject({ t: true, n: { n: 3 } })
    expect(base.find((c: any) => c.id === ids[1]).a).toBe(ids[0])
    expect(v.players.find((p: any) => p.user_id === a.id).counters).toEqual({ score: 2 })
    for (let i = 0; i < 4; i++) await act(a, room, 'undo')
    v = await view(a, room)
    base = zone(v, a.id, 'base').cards
    expect(base.every((c: any) => !c.t && !c.n && !c.a)).toBe(true)
    expect(v.players.find((p: any) => p.user_id === a.id).counters).toEqual({})
  })

  it('mulligan manual: devuelve las elegidas al fondo y roba las mismas', async () => {
    const { room, users } = await startedRoom('1v1', 2)
    const [a] = users
    const hand = (await act(a, room, 'draw', { count: 4 })).zones.find((z: any) => z.z === 'hand').cards
    const r = await act(a, room, 'mulligan', { cards: [hand[0].id, hand[2].id] }, 2)
    expect(r.zones.find((z: any) => z.z === 'hand').n).toBe(4)
    expect(r.zones.find((z: any) => z.z === 'deck').n).toBe(16)
  })
})

d('modalidades y reconexión', () => {
  it('free for all de 3 y 2 contra 2 con vistas independientes', async () => {
    const ffa = await startedRoom('ffa', 3, 3)
    const v = await view(ffa.users[2], ffa.room)
    expect(v.players.map((p: any) => p.seat)).toEqual([1, 2, 3])
    for (const u of ffa.users) expect(zone(v, u.id, 'deck').n).toBe(20)
    const tt = await startedRoom('2v2', 4)
    const v2 = await view(tt.users[1], tt.room)
    expect(v2.players.map((p: any) => p.team)).toEqual([1, 2, 1, 2])
  })

  it('un jugador que sale de la partida puede volver con el código y recupera su estado', async () => {
    const { room, code, users } = await startedRoom('1v1', 2)
    const [a, b] = users
    await act(a, room, 'draw', { count: 3 })
    const mine = zone(await view(a, room), a.id, 'hand').cards.map((c: any) => c.c)
    await rpc(a, 'game_leave_room', { p_room: room })
    expect(await rpcError(a, 'game_get_view', { p_room: room })).toContain('not_member')
    const host = await rpc(b, 'game_get_room', { p_room: room })
    expect(host.host_id).toBe(b.id)
    await rpc(a, 'game_join_room', { p_code: code })
    expect(zone(await view(a, room), a.id, 'hand').cards.map((c: any) => c.c)).toEqual(mine)
    // Un extraño no puede entrar en una partida empezada.
    const x = await newUser('X')
    expect(await rpcError(x, 'game_join_room', { p_code: code })).toContain('game_in_progress')
  })

  it('los eventos solo avisan de la versión y game_sync basta para reconstruir el estado', async () => {
    const { room, users } = await startedRoom('1v1', 2)
    const [a, b] = users
    const lb = await listen(b, `game:${room}`)
    const start = (await view(b, room)).v
    await act(a, room, 'draw', { count: 2, to: 'base' })
    await act(a, room, 'tap', { cards: [] }).catch(() => {}) // inválida: no genera evento
    await act(b, room, 'draw', { count: 1 })
    await waitFor(() => lb.got.filter((m) => m.event === 'delta').length >= 2)
    lb.got = lb.got.filter((m) => m.event === 'delta') // (el canal de la sala también lleva avisos del lobby)
    // A1: el evento no lleva datos de la mesa, solo la versión.
    // (Realtime añade su propio `id` de mensaje; aparte de eso solo viaja `v`.)
    expect(lb.got.map((m) => m.payload.v)).toEqual([2, 3])
    expect(lb.got.every((m) => Object.keys(m.payload).every((k) => k === 'v' || k === 'id'))).toBe(true)
    const s = await rpc(b, 'game_sync', { p_room: room, p_after: start })
    expect(s).toMatchObject({ v: 3, full: false })
    const full = await view(b, room)
    for (const z of s.zones) expect(z).toEqual(zone(full, z.o, z.z))
    expect(s.zones.map((z: any) => `${z.o ?? ''}|${z.z}`).sort()).toEqual([`${a.id}|base`, `${a.id}|deck`, `${b.id}|deck`, `${b.id}|hand`].sort())
    expect(s.log.map((e: any) => [e.v, e.actor, e.type])).toEqual([[2, a.id, 'draw'], [3, b.id, 'draw']])
    // Sin cambios nuevos: respuesta vacía. Muy atrasado o versión inventada: vista completa.
    expect((await rpc(b, 'game_sync', { p_room: room, p_after: 3 })).zones).toEqual([])
    expect((await rpc(b, 'game_sync', { p_room: room, p_after: 999 })).full).toBe(true)
    expect((await rpc(b, 'game_sync', { p_room: room, p_after: 0 })).full).toBe(true)
    await lb.close()
  })
})

d('casos límite de seguridad', () => {
  it('enseñar una carta a un jugador concreto: solo él la ve', async () => {
    const { room, users } = await startedRoom('ffa', 3, 3)
    const [a, b, c] = users
    const h = (await act(a, room, 'draw', { count: 1 })).zones.find((z: any) => z.z === 'hand').cards[0]
    await act(a, room, 'reveal', { cards: [h.id], to: [b.id] })
    expect(zone(await view(b, room), a.id, 'hand').cards.map((x: any) => x.c)).toEqual([h.c])
    expect(zone(await view(c, room), a.id, 'hand').cards).toEqual([])
    const hist = JSON.stringify(await rpc(c, 'game_history', { p_room: room }))
    expect(hist).not.toContain(h.c)
    // Volver a ocultar: B deja de verla y el id cambia.
    await act(a, room, 'hide', { cards: [h.id] })
    expect(zone(await view(b, room), a.id, 'hand').cards).toEqual([])
    expect(zone(await view(a, room), a.id, 'hand').cards[0].id).not.toBe(h.id)
  })

  it('datos mal formados devuelven un error controlado', async () => {
    const { room, users } = await startedRoom('1v1', 2)
    const [a] = users
    const call = (type: string, payload: any) =>
      rpcError(a, 'game_act', { p_room: room, p_client_action_id: crypto.randomUUID(), p_expected_version: null, p_type: type, p_payload: payload })
    expect(await call('counter', { card: 'no-es-un-uuid' })).toContain('invalid_payload')
    expect(await call('move', { cards: ['x'], zone: 'base' })).toContain('invalid_payload')
    expect(await call('draw', { count: 'muchas' })).toContain('invalid_payload')
    expect(await call('move', { cards: 'x', zone: 'base' })).toContain('invalid_payload')
    expect(await call('draw', { count: 500 })).toContain('invalid_count')
  })

  it('quien sale o es expulsado durante la partida no puede actuar ni recibir datos', async () => {
    const { room, users } = await startedRoom('ffa', 3, 3)
    const [a, b, c] = users
    await rpc(a, 'game_kick', { p_room: room, p_user: c.id })
    expect(await rpcError(c, 'game_act', { p_room: room, p_client_action_id: crypto.randomUUID(), p_expected_version: null, p_type: 'draw', p_payload: {} })).toContain('not_member')
    expect(await rpcError(c, 'game_get_view', { p_room: room })).toContain('not_member')
    await rpc(b, 'game_leave_room', { p_room: room })
    expect(await rpcError(b, 'game_history', { p_room: room })).toContain('not_member')
    for (const topic of [`game:${room}`, `game:${room}:${b.id}`]) {
      const l = await listen(b, topic)
      expect(l.status).not.toBe('SUBSCRIBED')
      await l.close()
    }
  })

  it('al terminar la partida la mesa queda en solo lectura', async () => {
    const { room, users } = await startedRoom('1v1', 2)
    const [a, b] = users
    expect(await rpcError(b, 'game_end', { p_room: room })).toContain('not_host')
    await rpc(a, 'game_end', { p_room: room })
    expect(await rpcError(b, 'game_act', { p_room: room, p_client_action_id: crypto.randomUUID(), p_expected_version: null, p_type: 'draw', p_payload: {} })).toContain('not_playing')
    expect((await view(b, room)).status).toBe('finished')
  })

  it('limita las ráfagas de acciones por jugador', async () => {
    const { room, users } = await startedRoom('1v1', 2)
    const [a] = users
    // 60 acciones en 10 s (la de empezar la partida también cuenta).
    let ok = 0
    let err = ''
    for (let i = 0; i < 70 && !err; i++) {
      try {
        await act(a, room, 'roll', { sides: 6 })
        ok++
      } catch (e) {
        err = (e as Error).message
      }
    }
    expect(err).toContain('rate_limited')
    expect(ok).toBe(59)
  })

  it('las tiradas de dado salen del servidor y quedan en el historial', async () => {
    const { room, users } = await startedRoom('1v1', 2)
    const [a, b] = users
    const r = await act(a, room, 'roll', { sides: 20 })
    expect(r.result.value).toBeGreaterThanOrEqual(1)
    expect(r.result.value).toBeLessThanOrEqual(20)
    const hist = await rpc(b, 'game_history', { p_room: room })
    expect(hist.at(-1).summary).toEqual({ sides: 20, value: r.result.value })
  })

  it('un anfitrión no puede acumular más de 3 salas abiertas', async () => {
    const a = await newUser('Acaparador')
    for (let i = 0; i < 3; i++) await rpc(a, 'game_create_room', { p_mode: '1v1' })
    expect(await rpcError(a, 'game_create_room', { p_mode: '1v1' })).toContain('too_many_rooms')
  })
})
