import { execFileSync } from 'node:child_process'
import { describe, expect, it } from 'vitest'
import { act, enabled, newUser, rpc, rpcError, startedRoom } from './helpers'

/**
 * Caducidad de salas abandonadas. Necesita acceso directo a la base de datos local para simular
 * el paso del tiempo (SUPABASE_TEST_DB_URL, solo en local; nunca contra producción).
 */
const DB = process.env.SUPABASE_TEST_DB_URL ?? ''
const d = enabled && DB ? describe : describe.skip
const sql = (q: string) => execFileSync('psql', [DB, '-Atc', q], { encoding: 'utf8' }).trim()

d('salas abandonadas', () => {
  it('se cierran solas (lobby 24 h) sin borrar datos, y su código deja de valer', async () => {
    const [a, b] = [await newUser('A'), await newUser('B')]
    const r = await rpc(a, 'game_create_room', { p_mode: '1v1' })
    sql(`update public.game_rooms set last_activity_at = now() - interval '25 hours' where id = '${r.id}'`)
    expect((await rpc(b, 'game_join_room', { p_code: r.code })).error).toBe('room_not_found')
    expect(sql(`select status from public.game_rooms where id = '${r.id}'`)).toBe('closed')
    expect(sql(`select count(*) from public.game_players where room_id = '${r.id}'`)).toBe('1')
    expect(await rpc(a, 'game_my_rooms')).toEqual([])
  })

  it('game_maintenance (M4): respeta los plazos, nunca toca partidas activas y limpia lo que sobra', async () => {
    const age = (room: string, set: string) => sql(`update public.game_rooms set ${set} where id = '${room}'`)
    const count = (table: string, room: string, extra = '') => Number(sql(`select count(*) from public.${table} where room_id = '${room}' ${extra}`))

    const active = await startedRoom('1v1', 2) // en partida y reciente
    await act(active.users[0], active.room, 'draw', { count: 2 })
    const lobby = await rpc(await newUser('L'), 'game_create_room', { p_mode: '1v1' }) // lobby reciente
    const stale = await startedRoom('1v1', 2) // en partida pero abandonada 15 días
    await act(stale.users[0], stale.room, 'draw', { count: 1 })
    const recentClosed = await startedRoom('1v1', 2)
    const oldClosed = await startedRoom('1v1', 2)
    // Se envejecen después de crearlas todas (crear salas ya cierra de paso las abandonadas).
    age(stale.room, `last_activity_at = now() - interval '15 days'`)
    age(recentClosed.room, `status = 'closed', ended_at = now() - interval '10 days'`)
    age(oldClosed.room, `status = 'closed', ended_at = now() - interval '31 days'`)

    // No es ejecutable desde la API.
    expect(await rpcError(active.users[0], 'game_maintenance')).toMatch(/permission denied|Could not find/)
    const res = JSON.parse(sql('select public.game_maintenance()'))
    expect(res.closed).toBeGreaterThanOrEqual(1)
    expect(res.rooms_purged).toBeGreaterThanOrEqual(1)

    // Activas: intactas (incluido lo necesario para deshacer y la copia de los mazos).
    expect(sql(`select status from public.game_rooms where id = '${active.room}'`)).toBe('playing')
    expect(count('game_actions', active.room, 'and inverse is not null')).toBe(1)
    expect(count('game_decks', active.room)).toBe(2)
    expect(sql(`select status from public.game_rooms where id = '${lobby.id}'`)).toBe('lobby')
    await act(active.users[0], active.room, 'draw', { count: 1 }) // la partida sigue funcionando
    // Abandonada: cerrada, sin datos privados de deshacer ni copia de mazos, pero con historial y cartas.
    expect(sql(`select status from public.game_rooms where id = '${stale.room}'`)).toBe('closed')
    expect(count('game_actions', stale.room, 'and inverse is not null')).toBe(0)
    expect(count('game_actions', stale.room)).toBe(2)
    expect(count('game_decks', stale.room)).toBe(0)
    expect(count('game_cards', stale.room)).toBeGreaterThan(0)
    // Cerrada hace 10 días: se conserva. Hace 31: borrada del todo.
    expect(count('game_cards', recentClosed.room)).toBeGreaterThan(0)
    expect(sql(`select count(*) from public.game_rooms where id = '${oldClosed.room}'`)).toBe('0')
    expect(count('game_cards', oldClosed.room) + count('game_actions', oldClosed.room) + count('game_players', oldClosed.room)).toBe(0)
    expect(Number(sql('select count(*) from public.game_snapshots'))).toBe(0)
  })

  it('game_maintenance se puede programar con pg_cron (si la extensión está disponible)', async () => {
    if (sql(`select count(*) from pg_available_extensions where name = 'pg_cron'`) !== '1') return
    const had = sql(`select count(*) from pg_extension where extname = 'pg_cron'`) === '1'
    if (!had) sql('create extension pg_cron')
    try {
      sql(`select cron.schedule('riftvault-play-maintenance-test', '17 * * * *', 'select public.game_maintenance()')`)
      expect(sql(`select command from cron.job where jobname = 'riftvault-play-maintenance-test'`)).toBe('select public.game_maintenance()')
    } finally {
      sql(`select cron.unschedule('riftvault-play-maintenance-test')`)
      if (!had) sql('drop extension pg_cron')
    }
  })
})

