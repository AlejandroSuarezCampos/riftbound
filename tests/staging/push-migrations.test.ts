import { execFileSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  assertMarker,
  assertPristine,
  cleanTestUsersSql,
  listLocalMigrations,
  main,
  parseState,
  planPush,
  runCliPush,
  runPsql,
  STATE_SQL,
} from '../../scripts/staging/push-migrations.mjs'

/**
 * Pruebas del script de migraciones de staging. Las de la primera parte no tocan ninguna base de
 * datos (psql y la CLI se sustituyen). Las de la segunda usan psql y la CLI oficial REALES contra
 * bases de datos de usar y tirar en el Supabase LOCAL (SUPABASE_TEST_DB_URL), nunca remotas.
 */
const STG = 'aaaaaaaaaaaaaaaaaaaa'
const PROD = 'bbbbbbbbbbbbbbbbbbbb'
const STG_URL = `postgresql://postgres.${STG}:pw@aws-0-eu-west-1.pooler.supabase.com:5432/postgres`
const env = { STAGING_DB_URL: STG_URL, STAGING_PROJECT_REF: STG, PROD_PROJECT_REFS: PROD }
const sha = (c: string) => c.repeat(64)

const stateText = (over: Record<string, string> = {}) =>
  Object.entries({
    read_only: 'on',
    server_version: '170006',
    history_table: 'true',
    history: '20260101000000',
    marker_table: 'true',
    marker: `staging:${STG}`,
    applied_table: 'true',
    applied: `20260101000000:${sha('a')}`,
    auth_users: '3',
    public_tables: '5',
    ...over,
  })
    .map(([k, v]) => `${k}=${v}`)
    .join('\n')

const local2 = [
  { version: '20260101000000', file: '20260101000000_a.sql', sha256: sha('a') },
  { version: '20260102000000', file: '20260102000000_b.sql', sha256: sha('b') },
]

describe('lectura estricta del estado remoto', () => {
  it('acepta una respuesta completa y bien formada', () => {
    const s = parseState(stateText())
    expect(s.history).toEqual(['20260101000000'])
    expect(s.marker).toEqual([{ env: 'staging', ref: STG }])
    expect(s.applied.get('20260101000000')).toBe(sha('a'))
  })

  it('una lectura vacía o inesperada nunca equivale a «no hay migraciones»', () => {
    expect(() => parseState('')).toThrow(/vacía/)
    expect(() => parseState('   \n')).toThrow(/vacía/)
    expect(() => parseState('[]')).toThrow(/inesperada/)
    expect(() => parseState(stateText().replace(/^history=.*$/m, ''))).toThrow(/inesperada|falta history/)
    expect(() => parseState(stateText().split('\n').filter((l) => !l.startsWith('history=')).join('\n'))).toThrow(/falta history/)
    expect(() => parseState(`${stateText()}\nhistory=20260101000000`)).toThrow(/repetida/)
    expect(() => parseState(`${stateText()}\nextra=1`)).toThrow(/inesperada/)
    expect(() => parseState(stateText({ read_only: 'off' }))).toThrow(/solo lectura/)
    expect(() => parseState(stateText({ history_table: 'maybe' }))).toThrow(/valor inesperado/)
    expect(() => parseState(stateText({ history: '2026-01-01' }))).toThrow(/versión no válida/)
    expect(() => parseState(stateText({ marker: 'production:' + STG }))).toThrow(/marca de staging no válida/)
    expect(() => parseState(stateText({ applied: '20260101000000:abc' }))).toThrow(/hashes no válido/)
    expect(() => parseState(stateText({ auth_users: '-1' }))).toThrow(/usuarios no válido/)
    expect(() => parseState(stateText({ history_table: 'false' }))).toThrow(/incoherente/)
  })
})

describe('reglas de migración', () => {
  it('plan normal: el remoto es un prefijo exacto del local', () => {
    const p = planPush(local2, parseState(stateText()))
    expect(p.pending.map((m: any) => m.version)).toEqual(['20260102000000'])
  })

  it('detecta migraciones divergentes, fuera de orden y modificadas', () => {
    expect(() => planPush(local2, parseState(stateText({ history: '20260101000000,20260105000000', applied: `20260101000000:${sha('a')},20260105000000:${sha('c')}` })))).toThrow(/DIVERGENTES/)
    expect(() => planPush(local2, parseState(stateText({ history: '20260102000000', applied: `20260102000000:${sha('b')}` })))).toThrow(/FUERA DE ORDEN/)
    expect(() => planPush(local2, parseState(stateText({ applied: `20260101000000:${sha('f')}` })))).toThrow(/ha cambiado/)
    expect(() => planPush(local2, parseState(stateText({ applied: '' })))).toThrow(/sin hash|no tiene hash/)
    expect(() => planPush(local2, parseState(stateText({ applied: `20260101000000:${sha('a')},20260102000000:${sha('b')}` })))).toThrow(/no figura en el historial/)
    expect(() => planPush(local2, parseState(stateText({ history: '20260102000000,20260101000000' })))).toThrow(/desordenado/)
  })

  it('init-marker solo en un proyecto vacío; push solo con la marca correcta', () => {
    expect(() => assertPristine(parseState(stateText()))).toThrow(/usuario/)
    expect(() => assertPristine(parseState(stateText({ auth_users: '0' })))).toThrow(/tabla/)
    expect(() => assertPristine(parseState(stateText({ auth_users: 'missing', public_tables: '0' })))).toThrow(/no parece un proyecto/)
    const empty = { auth_users: '0', public_tables: '0', history: '', history_table: 'false', marker: '', marker_table: 'false', applied: '', applied_table: 'false' }
    expect(() => assertPristine(parseState(stateText(empty)))).not.toThrow()
    expect(() => assertMarker(parseState(stateText({ marker: `staging:${PROD}` })), STG)).toThrow(/otro proyecto/)
    expect(() => assertMarker(parseState(stateText({ marker: '', marker_table: 'false' })), STG)).toThrow(/init-marker/)
  })

  it('carpeta de migraciones: rechaza nombres raros', () => {
    const dir = mkdtempSync(join(tmpdir(), 'mig-'))
    writeFileSync(join(dir, '20260101000000_ok.sql'), 'select 1;')
    writeFileSync(join(dir, 'notas.sql'), '')
    expect(() => listLocalMigrations(dir)).toThrow(/no admitido/)
    rmSync(dir, { recursive: true })
    const real = listLocalMigrations()
    expect(real.map((m: any) => m.version)).toEqual(['20261202000000', '20261203000000', '20261204000000'])
  })
})

describe('main(): destino no autorizado → aborta antes de conectar', () => {
  const spy = () => {
    const calls: string[] = []
    return {
      calls,
      deps: {
        runSql: (sql: string) => {
          calls.push(sql)
          return stateText()
        },
        cliPush: () => {
          calls.push('cli')
          return ''
        },
      },
    }
  }
  const cases: [string, string[], Record<string, string | undefined>, RegExp][] = [
    ['producción', ['status'], { ...env, STAGING_DB_URL: STG_URL.replaceAll(STG, PROD) }, /PRODUCCIÓN/],
    ['staging declarado = producción', ['status'], { ...env, STAGING_PROJECT_REF: PROD, STAGING_DB_URL: STG_URL.replaceAll(STG, PROD) }, /PROD_PROJECT_REFS/],
    ['sin lista de producción', ['status'], { ...env, PROD_PROJECT_REFS: undefined }, /PROD_PROJECT_REFS/],
    ['ref distinto', ['status'], { ...env, STAGING_PROJECT_REF: 'cccccccccccccccccccc' }, /no coincide/],
    ['base de datos local (puerto de supabase start)', ['status'], { ...env, STAGING_DB_URL: 'postgresql://postgres:postgres@127.0.0.1:54322/postgres' }, /destino no autorizado/],
    ['base de datos local (puerto 5432)', ['status'], { ...env, STAGING_DB_URL: 'postgresql://postgres:postgres@127.0.0.1:5432/postgres' }, /host no reconocido/],
    ['sin cadena de conexión', ['status'], { ...env, STAGING_DB_URL: undefined }, /STAGING_DB_URL/],
    ['push sin confirmación', ['push'], env, /confirm-ref/],
    ['push con confirmación de otro ref', ['push', `--confirm-ref=${PROD}`], env, /confirm-ref/],
    ['opción desconocida', ['push', `--confirm-ref=${STG}`, '--include-all=1'], env, /no admitida/],
    ['opción sin valor', ['push', '--force'], env, /no admitido/],
    ['orden desconocida', ['reset'], env, /uso:/],
    ['limpieza sin confirmación', ['clean-test-users'], env, /confirm-ref/],
    ['--confirm-count en otra orden', ['push', `--confirm-ref=${STG}`, '--confirm-count=3'], env, /no admitida/],
  ]
  for (const [name, argv, e, re] of cases) {
    it(name, async () => {
      const s = spy()
      await expect(main(argv, e, s.deps)).rejects.toThrow(re)
      expect(s.calls).toEqual([]) // ni una sola consulta ni llamada a la CLI
    })
  }
})

describe('main(): lecturas fallidas o inesperadas → no se aplica nada', () => {
  const run = (out: () => string) => {
    let cli = 0
    return { deps: { runSql: out, cliPush: () => (cli++, '') }, cli: () => cli }
  }
  it('error de lectura', async () => {
    const r = run(() => {
      throw new Error('psql falló (lectura): connection refused')
    })
    await expect(main(['push', `--confirm-ref=${STG}`], env, r.deps)).rejects.toThrow(/connection refused/)
    expect(r.cli()).toBe(0)
  })
  it('respuesta vacía', async () => {
    const r = run(() => '')
    await expect(main(['push', `--confirm-ref=${STG}`], env, r.deps)).rejects.toThrow(/vacía/)
    expect(r.cli()).toBe(0)
  })
  it('respuesta inesperada', async () => {
    const r = run(() => 'ERROR: algo raro')
    await expect(main(['push', `--confirm-ref=${STG}`], env, r.deps)).rejects.toThrow(/inesperada/)
    expect(r.cli()).toBe(0)
  })
  it('historial divergente', async () => {
    const r = run(() => stateText({ history: '20261202000000,20261299000000', applied: '' }))
    await expect(main(['push', `--confirm-ref=${STG}`], env, r.deps)).rejects.toThrow(/DIVERGENTES/)
    expect(r.cli()).toBe(0)
  })
  it('sin marca de staging', async () => {
    const r = run(() => stateText({ marker: '', marker_table: 'false' }))
    await expect(main(['push', `--confirm-ref=${STG}`], env, r.deps)).rejects.toThrow(/init-marker/)
    expect(r.cli()).toBe(0)
  })
  it('limpieza: exige el recuento exacto y la marca de staging', async () => {
    let writes = 0
    const mk = (marker: Record<string, string> = {}) => ({
      runSql: (sql: string, o: any) => (o.readOnly ? (sql.includes('auth.users') && sql.includes('test=') ? 'test=3,other=1' : stateText(marker)) : (writes++, '3')),
      cliPush: () => '',
    })
    await expect(main(['clean-test-users', `--confirm-ref=${STG}`], env, mk())).rejects.toThrow(/confirm-count/)
    await expect(main(['clean-test-users', `--confirm-ref=${STG}`, '--confirm-count=2'], env, mk())).rejects.toThrow(/no coincide/)
    await expect(main(['clean-test-users', `--confirm-ref=${STG}`, '--confirm-count=3'], env, mk({ marker: '', marker_table: 'false' }))).rejects.toThrow(/init-marker/)
    expect(writes).toBe(0)
    expect(() => cleanTestUsersSql(0)).toThrow(/no válido/)
  })

  it('init-marker sobre un proyecto con datos', async () => {
    let writes = 0
    const deps = { runSql: (_: string, o: any) => (o.readOnly ? stateText({ marker: '', marker_table: 'false', applied: '', applied_table: 'false' }) : (writes++, '')), cliPush: () => '' }
    await expect(main(['init-marker', `--confirm-ref=${STG}`], env, deps)).rejects.toThrow(/usuario/)
    expect(writes).toBe(0)
  })
})

// ------------------------------------------------------------------ integración (local)

const LOCAL = process.env.SUPABASE_TEST_DB_URL ?? ''
const CLI = process.env.SUPABASE_CLI ?? ''
const hasPsql = (() => {
  try {
    execFileSync('psql', ['--version'], { stdio: 'ignore' })
    return true
  } catch {
    return false
  }
})()
const li = LOCAL && /@(127\.0\.0\.1|localhost):/.test(LOCAL) && CLI && hasPsql ? describe : describe.skip

li('integración con psql y la CLI reales (bases de datos locales de usar y tirar)', () => {
  const admin = (sql: string) => execFileSync('psql', [LOCAL, '-X', '-q', '-At', '-v', 'ON_ERROR_STOP=1', '-c', sql], { encoding: 'utf8' }).trim()
  const DB = 'guard_probe'
  const base = new URL(LOCAL)
  const probeUrl = Object.assign(new URL(LOCAL), { pathname: `/${DB}` }).toString()
  const conn = { host: base.hostname, port: Number(base.port), user: decodeURIComponent(base.username), password: decodeURIComponent(base.password), database: DB }
  const run = (sql: string, o: { readOnly: boolean }) => runPsql(conn, sql, o)
  const probe = (sql: string) => execFileSync('psql', [probeUrl, '-X', '-q', '-At', '-v', 'ON_ERROR_STOP=1', '-c', sql], { encoding: 'utf8' }).trim()
  let work = ''
  let migDir = ''
  const deps = () => ({
    runSql: run,
    cliPush: (o: { dryRun: boolean }) => runCliPush(probeUrl, { ...o, cli: CLI, workdir: work }),
    migrationsDir: migDir,
    runVerify: () => [{ severity: 'ok', check: 'verify.sql se prueba aparte', detail: '' }],
  })
  const write = (name: string, sql: string) => writeFileSync(join(migDir, name), sql)

  beforeAll(() => {
    admin(`drop database if exists ${DB}`)
    admin(`create database ${DB}`)
    probe('create schema auth; create table auth.users (id uuid primary key default gen_random_uuid(), email text)') // como un proyecto nuevo: auth.users vacío
    work = mkdtempSync(join(tmpdir(), 'guard-'))
    migDir = join(work, 'supabase', 'migrations')
    mkdirSync(migDir, { recursive: true })
    write('20990101000000_a.sql', 'create table public.t_a (x int);')
    write('20990102000000_b.sql', 'create table public.t_b (x int);')
  })
  afterAll(() => {
    admin(`drop database if exists ${DB}`)
    if (work) rmSync(work, { recursive: true, force: true })
  })

  it('STATE_SQL funciona en PostgreSQL real y la lectura es de solo lectura', () => {
    const s = parseState(run(STATE_SQL, { readOnly: true }))
    expect(s).toMatchObject({ historyTable: false, history: [], markerTable: false, authUsers: 0, publicTables: 0 })
    expect(() => run('create table public.no_debe_existir (x int)', { readOnly: true })).toThrow(/read-only transaction/)
    expect(probe("select to_regclass('public.no_debe_existir') is null")).toBe('t')
  })

  it('push sin marca: rechazado; init-marker en proyecto vacío: crea la marca', async () => {
    await expect(main(['push', `--confirm-ref=${STG}`], env, deps())).rejects.toThrow(/init-marker/)
    await main(['init-marker', `--confirm-ref=${STG}`], env, deps())
    expect(probe('select env || \':\' || ref from riftvault_env.marker')).toBe(`staging:${STG}`)
    // Una segunda marca no es posible: el proyecto ya no está vacío.
    await expect(main(['init-marker', `--confirm-ref=${STG}`], env, deps())).rejects.toThrow(/tablas de control|migraciones/)
  })

  it('push aplica con la CLI, registra los hashes y deja el historial completo', async () => {
    await main(['push', `--confirm-ref=${STG}`], env, deps())
    expect(probe("select string_agg(version, ',' order by version) from supabase_migrations.schema_migrations")).toBe('20990101000000,20990102000000')
    expect(probe('select count(*) from riftvault_env.applied')).toBe('2')
    expect(probe("select to_regclass('public.t_b') is not null")).toBe('t')
  })

  it('una migración que falla no deja rastro (atomicidad de la CLI) y el script aborta', async () => {
    write('20990103000000_c_falla.sql', 'create table public.t_c (x int);\ninsert into public.t_c values (1);\nselect 1/0;')
    await expect(main(['push', `--confirm-ref=${STG}`], env, deps())).rejects.toThrow(/division by zero/)
    expect(probe("select to_regclass('public.t_c') is null")).toBe('t')
    expect(probe("select string_agg(version, ',' order by version) from supabase_migrations.schema_migrations")).toBe('20990101000000,20990102000000')
    expect(probe('select count(*) from riftvault_env.applied')).toBe('2')
    rmSync(join(migDir, '20990103000000_c_falla.sql'))
  })

  it('aplicar dos y fallar en la tercera: las dos quedan registradas con hash y se aborta', async () => {
    write('20990104000000_d.sql', 'create table public.t_d (x int);')
    write('20990105000000_e_falla.sql', 'select 1/0;')
    await expect(main(['push', `--confirm-ref=${STG}`], env, deps())).rejects.toThrow(/Aplicadas antes del fallo: 20990104000000_d.sql/)
    expect(probe("select string_agg(version, ',' order by version) from riftvault_env.applied")).toBe('20990101000000,20990102000000,20990104000000')
    rmSync(join(migDir, '20990105000000_e_falla.sql'))
  })

  it('migración ya aplicada y modificada: abortado antes de llamar a la CLI', async () => {
    write('20990101000000_a.sql', 'create table public.t_a (x int, y int);')
    await expect(main(['push', `--confirm-ref=${STG}`], env, deps())).rejects.toThrow(/ha cambiado/)
    write('20990101000000_a.sql', 'create table public.t_a (x int);')
  })

  it('migración divergente en el remoto: abortado', async () => {
    probe("insert into supabase_migrations.schema_migrations (version, name, statements) values ('20990106000000', 'fantasma', '{}')")
    await expect(main(['push', `--confirm-ref=${STG}`], env, deps())).rejects.toThrow(/DIVERGENTES/)
    probe("delete from supabase_migrations.schema_migrations where version = '20990106000000'")
  })

  it('migración local fuera de orden: abortado', async () => {
    write('20980101000000_vieja.sql', 'create table public.t_vieja (x int);')
    await expect(main(['push', `--confirm-ref=${STG}`], env, deps())).rejects.toThrow(/FUERA DE ORDEN/)
    expect(probe("select to_regclass('public.t_vieja') is null")).toBe('t')
    rmSync(join(migDir, '20980101000000_vieja.sql'))
  })

  it('migración aplicada fuera del script (sin hash): abortado para revisión manual', async () => {
    probe("delete from riftvault_env.applied where version = '20990104000000'")
    await expect(main(['push', `--confirm-ref=${STG}`], env, deps())).rejects.toThrow(/no tiene hash/)
  })

  it('limpieza de usuarios de prueba: solo dominios reservados, con recuento exacto', async () => {
    probe("insert into auth.users (email) values ('a@test.local'), ('B@E2E.LOCAL'), ('c@example.com'), ('persona@gmail.com'), ('d@example.com.evil.com'), (null)")
    const counts = (await main(['test-users'], env, deps())).counts
    expect(counts).toEqual({ test: 3, other: 3 })
    await expect(main(['clean-test-users', `--confirm-ref=${STG}`, '--confirm-count=2'], env, deps())).rejects.toThrow(/no coincide/)
    expect(probe('select count(*) from auth.users')).toBe('6')
    // Si el número borrado no fuese el esperado (p. ej. otro proceso creó usuarios), se revierte todo.
    expect(() => run(cleanTestUsersSql(2), { readOnly: false })).toThrow(/division by zero/)
    expect(probe('select count(*) from auth.users')).toBe('6')
    await main(['clean-test-users', `--confirm-ref=${STG}`, '--confirm-count=3'], env, deps())
    expect(probe("select string_agg(coalesce(email, '(null)'), ',' order by email) from auth.users")).toBe('d@example.com.evil.com,persona@gmail.com,(null)')
  })

  it('lectura fallida contra una base de datos inexistente: abortado', async () => {
    const bad = { ...deps(), runSql: (sql: string, o: { readOnly: boolean }) => runPsql({ ...conn, database: 'no_existe_db' }, sql, o) }
    await expect(main(['push', `--confirm-ref=${STG}`], env, bad)).rejects.toThrow(/psql falló \(lectura\)/)
  })

  it('init-marker contra la base de datos local principal (con usuarios y tablas): rechazado', async () => {
    const main_ = { ...conn, database: decodeURIComponent(base.pathname.slice(1)) }
    await expect(main(['init-marker', `--confirm-ref=${STG}`], env, { ...deps(), runSql: (s: string, o: any) => runPsql(main_, s, o) })).rejects.toThrow(/usuario|tabla/)
    expect(readdirSync(migDir).length).toBeGreaterThan(0)
  })
})
