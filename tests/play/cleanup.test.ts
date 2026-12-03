import { execFileSync } from 'node:child_process'
import { describe, expect, it } from 'vitest'
import { enabled, newUser, rpc } from './helpers'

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
})
