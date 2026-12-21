import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

/**
 * verify.sql: (1) es de solo lectura; (2) en el esquema correcto no da errores; (3) detecta
 * cada configuración insegura. Las configuraciones inseguras se crean DENTRO de una transacción
 * que siempre se revierte (ROLLBACK): la base de datos local queda igual. Solo en local.
 */
const FILE = join(__dirname, '..', '..', 'scripts', 'staging', 'verify.sql')
const SQL = readFileSync(FILE, 'utf8')
const LOCAL = process.env.SUPABASE_TEST_DB_URL ?? ''
const d = LOCAL && /@(127\.0\.0\.1|localhost):/.test(LOCAL) ? describe : describe.skip

/** Quita comentarios y literales de texto para analizar solo el código SQL. */
const code = SQL.replace(/--[^\n]*/g, '').replace(/'(?:[^']|'')*'/g, "''")

describe('verify.sql es de solo lectura (análisis del texto)', () => {
  it('es una única sentencia SELECT', () => {
    expect(code.includes(';')).toBe(false)
    expect(code.trim().toLowerCase().startsWith('with')).toBe(true)
  })
  it('no contiene órdenes que escriban o cambien permisos', () => {
    expect(code).not.toMatch(/\b(insert|update|delete|merge|create|alter|drop|grant|revoke|truncate|copy|call|do|set|reset|lock|vacuum|refresh|comment|security\s+label|nextval|setval|pg_terminate_backend|pg_cancel_backend|dblink|lo_import|lo_export)\b\s*[\s(]/i)
  })
})

d('verify.sql contra la base de datos local', () => {
  const psql = (url: string, sql: string, readOnly = false) =>
    execFileSync('psql', [url, '-X', '-q', '-At', '-F', '|', '-v', 'ON_ERROR_STOP=1', '-f', '-'], {
      input: sql,
      encoding: 'utf8',
      env: { ...process.env, PGOPTIONS: readOnly ? '-c default_transaction_read_only=on' : '' },
    }).trim()
  const rows = (out: string) =>
    new Map(
      out.split('\n').map((l) => {
        const [sev, check, ...detail] = l.split('|')
        return [check, { sev, detail: detail.join('|') }] as const
      }),
    )
  /** Ejecuta verify.sql tras unos cambios, y siempre revierte. */
  const withChanges = (changes: string) => rows(psql(LOCAL, `begin;\n${changes}\n${SQL};\nrollback;`))

  it('en el esquema actual: sin errores, ejecutado en una transacción de solo lectura', () => {
    const r = rows(psql(LOCAL, SQL, true))
    expect(r.size).toBeGreaterThanOrEqual(25)
    const errors = [...r].filter(([, v]) => v.sev === 'error')
    expect(errors).toEqual([])
  })

  it('detecta cada configuración insegura', () => {
    const r = withChanges(`
      alter table public.game_cards disable row level security;
      create policy "abierta" on public.game_rooms for select to anon using (true);
      grant select on public.game_players to anon;
      grant insert on public.game_actions to authenticated;
      grant execute on function public._game_fail(text) to authenticated;
      grant execute on function public.game_act(uuid, uuid, bigint, text, jsonb) to anon;
      create function public.malvada() returns int language sql security definer as 'select 1';
      create view public.v_salas as select * from public.game_rooms;
      create policy "extra" on realtime.messages for select to authenticated using (true);
      drop policy "game: recibir" on realtime.messages;
      create function public.game_get_view(p_room uuid, p_extra int) returns jsonb language sql security definer as 'select null::jsonb';
    `)
    const err = (check: string) => expect(r.get(check)?.sev, check).toBe('error')
    err('RLS activado en todas las tablas de public')
    err('Sin políticas adicionales en public ni en realtime.messages')
    err('Políticas sin condición (true) solo en lecturas permitidas')
    err('Políticas esperadas presentes (nombre, operación y roles exactos)')
    err('Políticas Realtime de la mesa limitadas por game_topic_allowed')
    err('Tablas de juego: ningún permiso para anon ni PUBLIC')
    err('Tablas de juego: authenticated solo puede leer game_zone_defs')
    err('Funciones internas y game_maintenance no ejecutables por anon ni authenticated')
    err('RPC de Play: SECURITY DEFINER, search_path vacío, authenticated sí, anon no')
    err('Sin funciones SECURITY DEFINER no esperadas en public')
    err('Ninguna SECURITY DEFINER invocable por anon (salvo triggers)')
    err('Sin tablas, vistas ni tablas externas no esperadas en public')
    err('Funciones esperadas presentes y sin sobrecargas')
    expect(r.get('Tablas de juego: ningún permiso para anon ni PUBLIC')?.detail).toContain('game_players')
    // La reversión deja la base de datos como estaba.
    const after = rows(psql(LOCAL, SQL, true))
    expect([...after].filter(([, v]) => v.sev === 'error')).toEqual([])
  })

  it('detecta tablas ausentes, permisos perdidos y un historial distinto', () => {
    const r = withChanges(`
      drop table public.game_snapshots;
      revoke execute on function public.game_sync(uuid, bigint) from authenticated;
      revoke select on public.game_zone_defs from authenticated;
      insert into supabase_migrations.schema_migrations (version, name, statements) values ('20991231000000', 'fantasma', '{}');
      alter function public._game_uid() set search_path = public;
    `)
    for (const check of [
      'Tablas esperadas presentes',
      'RPC de Play: SECURITY DEFINER, search_path vacío, authenticated sí, anon no',
      'Permisos esperados de authenticated presentes',
      'Historial de migraciones',
      'Funciones de Play con search_path vacío',
    ]) {
      expect(r.get(check)?.sev, check).toBe('error')
    }
  })

  describe('en una base de datos vacía (sin historial de migraciones)', () => {
    const DB = 'verify_probe'
    const probeUrl = Object.assign(new URL(LOCAL), { pathname: `/${DB}` }).toString()
    beforeAll(() => {
      psql(LOCAL, `drop database if exists ${DB};`)
      psql(LOCAL, `create database ${DB};`)
    })
    afterAll(() => psql(LOCAL, `drop database if exists ${DB};`))
    it('no falla: informa de que no hay historial y marca lo que falta', () => {
      const r = rows(psql(probeUrl, SQL, true))
      expect(r.get('Historial de migraciones')).toEqual({ sev: 'aviso', detail: 'la tabla de historial no existe todavía' })
      expect(r.get('Tablas esperadas presentes')?.sev).toBe('error')
    })
  })
})
