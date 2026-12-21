#!/usr/bin/env node
/**
 * Migraciones de STAGING con la CLI oficial de Supabase (`supabase db push`), rodeada de
 * comprobaciones que FALLAN EN CERRADO. Este script no ejecuta SQL de migraciones por su cuenta:
 * la CLI aplica cada archivo en una transacción junto con su registro en el historial
 * (comprobado en local con la CLI 2.122.1: una migración que falla no deja ni objetos ni registro).
 *
 * Órdenes:
 *   status                         LECTURA. Identifica el destino, lee el estado y muestra el plan.
 *   verify                         LECTURA. Ejecuta scripts/staging/verify.sql; falla si hay errores.
 *   init-marker --confirm-ref=REF  ESCRITURA (una vez). Marca un proyecto VACÍO como staging.
 *   push --confirm-ref=REF         ESCRITURA. Aplica las migraciones pendientes y verifica el resultado.
 *   test-users                     LECTURA. Cuenta los usuarios de prueba (dominios reservados) y los demás.
 *   clean-test-users --confirm-ref=REF --confirm-count=N
 *                                  ESCRITURA. Borra SOLO los usuarios de prueba (y en cascada sus
 *                                  datos), si N coincide exactamente con el recuento actual.
 *
 * Variables (en un archivo aparte, nunca en el repositorio; ver docs/staging-play.md):
 *   STAGING_DB_URL       cadena de conexión de Postgres del proyecto de staging (puerto 5432)
 *   STAGING_PROJECT_REF  ref del proyecto de staging
 *   PROD_PROJECT_REFS    refs de producción separados por comas (OBLIGATORIO)
 *   SUPABASE_CLI         opcional: ruta del binario de la CLI (por defecto, `supabase` del PATH)
 *
 * Protecciones (todas obligatorias, sin opciones para saltárselas):
 *   1. El ref se deduce del host Y del usuario de la cadena de conexión; deben coincidir entre sí,
 *      con STAGING_PROJECT_REF y con --confirm-ref, y no estar en PROD_PROJECT_REFS.
 *   2. init-marker solo funciona en una base de datos sin usuarios, sin tablas en public y sin
 *      historial: un proyecto con datos (como producción) nunca puede marcarse como staging.
 *   3. push exige la marca de staging con el mismo ref.
 *   4. El historial remoto debe ser un prefijo exacto del local (sin divergencias, huecos ni
 *      migraciones fuera de orden) y el contenido de cada migración ya aplicada debe coincidir
 *      (SHA-256 registrado al aplicarla).
 *   5. Toda lectura se hace en una transacción de solo lectura y su resultado se valida
 *      estrictamente: un error, una salida vacía o inesperada aborta. Nunca se interpreta un
 *      fallo de lectura como «no hay migraciones».
 *   6. Después de aplicar: el historial debe coincidir exactamente con las migraciones locales y
 *      verify.sql no debe dar errores.
 *   7. No se imprimen contraseñas: las credenciales viajan a psql por variables de entorno.
 */
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFileSync, readdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { assertStagingRef, identifyDbTarget, isLocalHost, maskDbUrl, REF_RE } from './target-guard.mjs'

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
export const MIGRATIONS_DIR = join(ROOT, 'supabase', 'migrations')
const VERSION_RE = /^\d{14}$/
const FILE_RE = /^(\d{14})_([a-z0-9_]+)\.sql$/
const SHA_RE = /^[0-9a-f]{64}$/

export class GuardError extends Error {
  constructor(message) {
    super(message)
    this.name = 'GuardError'
  }
}
const fail = (msg) => {
  throw new GuardError(msg)
}

// ------------------------------------------------------------------ migraciones locales

/** Lista estricta de migraciones locales. Cualquier archivo raro en la carpeta aborta. */
export function listLocalMigrations(dir = MIGRATIONS_DIR) {
  const out = []
  for (const f of readdirSync(dir).sort()) {
    if (f.startsWith('.')) continue
    const m = FILE_RE.exec(f)
    if (!m) fail(`archivo no admitido en ${dir}: "${f}" (se espera AAAAMMDDHHMMSS_nombre.sql).`)
    const sql = readFileSync(join(dir, f))
    out.push({ version: m[1], file: f, sha256: createHash('sha256').update(sql).digest('hex') })
  }
  if (!out.length) fail('no hay migraciones locales.')
  for (let i = 1; i < out.length; i++) if (out[i].version <= out[i - 1].version) fail(`versiones locales duplicadas o desordenadas: ${out[i].file}.`)
  return out
}

// ------------------------------------------------------------------ estado remoto

const xmlScalar = (query) =>
  `coalesce((xpath('/row/v/text()', query_to_xml('${query.replace(/'/g, "''")}', false, true, '')))[1]::text, '')`

/** Una sola SELECT; se ejecuta siempre en una transacción de solo lectura. */
export const STATE_SQL = `
select 'read_only=' || current_setting('transaction_read_only')
union all select 'server_version=' || current_setting('server_version_num')
union all select 'history_table=' || (to_regclass('supabase_migrations.schema_migrations') is not null)
union all select 'history=' || case when to_regclass('supabase_migrations.schema_migrations') is null then '' else ${xmlScalar(
  "select string_agg(version, ',' order by version) as v from supabase_migrations.schema_migrations",
)} end
union all select 'marker_table=' || (to_regclass('riftvault_env.marker') is not null)
union all select 'marker=' || case when to_regclass('riftvault_env.marker') is null then '' else ${xmlScalar(
  "select string_agg(env || ':' || ref, ',') as v from riftvault_env.marker",
)} end
union all select 'applied_table=' || (to_regclass('riftvault_env.applied') is not null)
union all select 'applied=' || case when to_regclass('riftvault_env.applied') is null then '' else ${xmlScalar(
  "select string_agg(version || ':' || sha256, ',' order by version) as v from riftvault_env.applied",
)} end
union all select 'auth_users=' || case when to_regclass('auth.users') is null then 'missing' else ${xmlScalar('select count(*) as v from auth.users')} end
union all select 'public_tables=' || (select count(*) from pg_tables where schemaname = 'public')
`

const STATE_KEYS = ['read_only', 'server_version', 'history_table', 'history', 'marker_table', 'marker', 'applied_table', 'applied', 'auth_users', 'public_tables']
const bool = (k, v) => (v === 'true' ? true : v === 'false' ? false : fail(`estado remoto: valor inesperado en ${k}: "${v}".`))
const csv = (v) => (v === '' ? [] : v.split(','))

/** Valida y convierte la salida de STATE_SQL. Cualquier cosa inesperada aborta. */
export function parseState(output) {
  if (typeof output !== 'string' || !output.trim()) fail('estado remoto: respuesta vacía.')
  const map = new Map()
  for (const line of output.trim().split('\n')) {
    const i = line.indexOf('=')
    const k = i > 0 ? line.slice(0, i) : ''
    if (!STATE_KEYS.includes(k)) fail(`estado remoto: línea inesperada: "${line.slice(0, 80)}".`)
    if (map.has(k)) fail(`estado remoto: clave repetida: ${k}.`)
    map.set(k, line.slice(i + 1))
  }
  for (const k of STATE_KEYS) if (!map.has(k)) fail(`estado remoto: falta ${k}.`)
  if (map.get('read_only') !== 'on') fail('la lectura no se ha hecho en una transacción de solo lectura.')
  const sv = map.get('server_version')
  if (!/^\d{5,6}$/.test(sv)) fail(`estado remoto: versión de servidor inesperada: "${sv}".`)
  const state = {
    serverVersion: Number(sv),
    historyTable: bool('history_table', map.get('history_table')),
    history: csv(map.get('history')),
    markerTable: bool('marker_table', map.get('marker_table')),
    marker: csv(map.get('marker')).map((m) => {
      const [env, ref, ...rest] = m.split(':')
      if (rest.length || env !== 'staging' || !REF_RE.test(ref ?? '')) fail(`marca de staging no válida: "${m}".`)
      return { env, ref }
    }),
    appliedTable: bool('applied_table', map.get('applied_table')),
    applied: new Map(
      csv(map.get('applied')).map((a) => {
        const [v, sha, ...rest] = a.split(':')
        if (rest.length || !VERSION_RE.test(v ?? '') || !SHA_RE.test(sha ?? '')) fail(`registro de hashes no válido: "${a}".`)
        return [v, sha]
      }),
    ),
    authUsers: map.get('auth_users') === 'missing' ? null : Number(map.get('auth_users')),
    publicTables: Number(map.get('public_tables')),
  }
  if (state.authUsers !== null && !/^\d+$/.test(map.get('auth_users'))) fail('estado remoto: recuento de usuarios no válido.')
  if (!/^\d+$/.test(map.get('public_tables'))) fail('estado remoto: recuento de tablas no válido.')
  for (const v of state.history) if (!VERSION_RE.test(v)) fail(`historial remoto con una versión no válida: "${v}".`)
  if (!state.historyTable && state.history.length) fail('estado remoto incoherente: historial sin tabla.')
  if (!state.markerTable && state.marker.length) fail('estado remoto incoherente: marca sin tabla.')
  return state
}

// ------------------------------------------------------------------ reglas

/** El destino solo puede marcarse si está completamente vacío. */
export function assertPristine(state) {
  if (state.authUsers === null) fail('la base de datos no tiene auth.users: no parece un proyecto de Supabase.')
  if (state.authUsers !== 0) fail(`el proyecto tiene ${state.authUsers} usuario(s): no es un proyecto nuevo de staging.`)
  if (state.publicTables !== 0) fail(`el esquema public tiene ${state.publicTables} tabla(s): no es un proyecto nuevo.`)
  if (state.historyTable && state.history.length) fail('el proyecto ya tiene migraciones aplicadas.')
  if (state.markerTable || state.appliedTable) fail('el proyecto ya tiene tablas de control de staging.')
}

/** push exige una única marca de staging con el ref esperado. */
export function assertMarker(state, ref) {
  if (!state.markerTable) fail('el proyecto no tiene la marca de staging: ejecuta primero init-marker.')
  if (state.marker.length !== 1) fail(`se esperaba exactamente una marca de staging y hay ${state.marker.length}.`)
  if (state.marker[0].ref !== ref) fail(`la marca de staging es de otro proyecto (${state.marker[0].ref}).`)
  if (!state.appliedTable) fail('falta la tabla de hashes de staging (riftvault_env.applied).')
}

/**
 * El historial remoto debe ser un prefijo exacto de las migraciones locales, y cada migración ya
 * aplicada debe tener registrado el mismo SHA-256 que el archivo local.
 */
export function planPush(local, state) {
  const remote = state.history
  for (let i = 1; i < remote.length; i++) if (remote[i] <= remote[i - 1]) fail('historial remoto desordenado o con duplicados.')
  const localSet = new Set(local.map((m) => m.version))
  const unknown = remote.filter((v) => !localSet.has(v))
  if (unknown.length) fail(`migraciones DIVERGENTES: el remoto tiene versiones que no existen en local: ${unknown.join(', ')}.`)
  for (let i = 0; i < remote.length; i++) {
    if (local[i].version !== remote[i]) fail(`historial FUERA DE ORDEN: falta aplicar ${local[i].file}, anterior a ${remote[remote.length - 1]}.`)
  }
  for (const m of local.slice(0, remote.length)) {
    const sha = state.applied.get(m.version)
    if (!sha) fail(`la migración ${m.file} está aplicada pero no tiene hash registrado (¿aplicada fuera de este script?). Revisión manual.`)
    if (sha !== m.sha256) fail(`la migración ${m.file} ha cambiado desde que se aplicó (hash distinto).`)
  }
  for (const v of state.applied.keys()) if (!remote.includes(v)) fail(`hay un hash registrado para ${v}, que no figura en el historial.`)
  return { applied: local.slice(0, remote.length), pending: local.slice(remote.length) }
}

/** Después de push: el historial debe ser EXACTAMENTE el de las migraciones locales. */
export function assertHistoryComplete(local, state) {
  const want = local.map((m) => m.version).join(',')
  const got = state.history.join(',')
  if (got !== want) fail(`el historial tras aplicar no coincide.\n  esperado: ${want}\n  remoto:   ${got || '(vacío)'}`)
}

export const markerSql = (ref) => {
  if (!REF_RE.test(ref)) fail('ref no válido para la marca.')
  // Varias sentencias en UN mensaje y sin BEGIN/COMMIT: PostgreSQL las ejecuta en una única
  // transacción implícita (todo o nada) y no deja ninguna transacción abierta si algo falla.
  return `create schema riftvault_env;
revoke all on schema riftvault_env from public, anon, authenticated;
create table riftvault_env.marker (singleton boolean primary key default true check (singleton), env text not null check (env = 'staging'), ref text not null, created_at timestamptz not null default now());
create table riftvault_env.applied (version text primary key, sha256 text not null, applied_at timestamptz not null default now());
revoke all on all tables in schema riftvault_env from public, anon, authenticated;
insert into riftvault_env.marker (env, ref) values ('staging', '${ref}');`
}

export const recordHashesSql = (migrations) => {
  for (const m of migrations) if (!VERSION_RE.test(m.version) || !SHA_RE.test(m.sha256)) fail('hash no válido.')
  return `insert into riftvault_env.applied (version, sha256) values ${migrations.map((m) => `('${m.version}', '${m.sha256}')`).join(', ')};`
}

// ------------------------------------------------------------------ usuarios de prueba

/** Solo dominios reservados (RFC 2606/6761), igual que target-guard.mjs. */
export const TEST_EMAIL_RE = String.raw`@(example\.(com|net|org)|([a-z0-9-]+\.)*(test|example|invalid|localhost|local))$`

export function readTestUsers(run) {
  const out = run(
    `select 'test=' || count(*) filter (where lower(email) ~ '${TEST_EMAIL_RE}') || ',other=' || count(*) filter (where email is null or lower(email) !~ '${TEST_EMAIL_RE}') from auth.users`,
    { readOnly: true },
  ).trim()
  const m = /^test=(\d+),other=(\d+)$/.exec(out)
  if (!m) fail(`recuento de usuarios: respuesta inesperada: "${out.slice(0, 80)}".`)
  return { test: Number(m[1]), other: Number(m[2]) }
}

/**
 * Borra solo usuarios de prueba y aborta (revirtiendo) si el número borrado no es exactamente
 * el esperado. Es una única sentencia: o se borran los N, o no se borra ninguno.
 */
export const cleanTestUsersSql = (expected) => {
  if (!Number.isInteger(expected) || expected < 1) fail('número de usuarios no válido.')
  return `with del as (delete from auth.users where lower(email) ~ '${TEST_EMAIL_RE}' returning 1),
n as (select count(*) as c from del)
select case when c = ${expected} then c::text else (c / 0)::text end from n`
}

// ------------------------------------------------------------------ ejecución

/**
 * Ejecuta SQL con psql en UN solo mensaje. Las credenciales van en variables de entorno (no en
 * los argumentos ni en la salida). Con readOnly, la transacción es de solo lectura por dos vías.
 */
export function runPsql(conn, sql, { readOnly }) {
  const body = readOnly ? `set transaction read only;\n${sql}` : sql
  const env = {
    ...process.env,
    PGHOST: conn.host,
    PGPORT: String(conn.port),
    PGUSER: conn.user,
    PGPASSWORD: conn.password,
    PGDATABASE: conn.database,
    PGCONNECT_TIMEOUT: '15',
    PGSSLMODE: isLocalHost(conn.host) ? 'disable' : 'require',
    PGOPTIONS: readOnly ? '-c default_transaction_read_only=on' : '',
    PGAPPNAME: 'riftvault-staging-guard',
  }
  for (const k of ['DATABASE_URL', 'PGSERVICE', 'PGSERVICEFILE', 'PGPASSFILE']) delete env[k]
  try {
    return execFileSync('psql', ['-X', '-q', '-A', '-t', '-v', 'ON_ERROR_STOP=1', '-c', body], { env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
  } catch (e) {
    const detail = String(e.stderr || e.message).replace(conn.password, '***').trim().slice(0, 600)
    fail(`psql falló (${readOnly ? 'lectura' : 'escritura'}): ${detail}`)
  }
}

export const readState = (run) => parseState(run(STATE_SQL, { readOnly: true }))

/** Ejecuta verify.sql (solo lectura) y devuelve las filas validadas. */
export function runVerify(run, file = join(ROOT, 'scripts', 'staging', 'verify.sql')) {
  const sql = readFileSync(file, 'utf8')
  const out = run(sql.replace(/;\s*$/, ''), { readOnly: true }).trim()
  if (!out) fail('verify.sql: respuesta vacía.')
  const rows = out.split('\n').map((l) => {
    const [severity, check, ...rest] = l.split('|')
    if (!['ok', 'aviso', 'error'].includes(severity) || !check) fail(`verify.sql: fila inesperada: "${l.slice(0, 80)}".`)
    return { severity, check, detail: rest.join('|') }
  })
  if (rows.length < 20) fail(`verify.sql: se esperaban al menos 20 comprobaciones y hay ${rows.length}.`)
  return rows
}

/** CLI oficial: `supabase db push` sin --include-all, --include-seed ni --include-roles. */
export function runCliPush(dbUrl, { cli = process.env.SUPABASE_CLI || 'supabase', dryRun, workdir = ROOT }) {
  let version
  try {
    version = execFileSync(cli, ['--version'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
  } catch {
    fail(`no se encuentra la CLI de Supabase ("${cli}"). Instálala: https://supabase.com/docs/guides/local-development/cli/getting-started`)
  }
  const major = Number(/^(\d+)\./.exec(version)?.[1])
  if (!(major >= 2)) fail(`versión de la CLI no admitida: "${version}" (se necesita 2.x o superior).`)
  const args = ['db', 'push', '--db-url', dbUrl, '--workdir', workdir, ...(dryRun ? ['--dry-run'] : ['--yes'])]
  try {
    return execFileSync(cli, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, DO_NOT_TRACK: '1' } })
  } catch (e) {
    // La CLI escribe el progreso en una salida y el error en otra: se juntan y se muestra el final.
    const out = [e.stdout, e.stderr].filter(Boolean).join('\n') || e.message
    fail(`supabase db push falló: ${String(out).replaceAll(dbUrl, maskDbUrl(dbUrl)).trim().slice(-1200)}`)
  }
}

// ------------------------------------------------------------------ órdenes

const log = (...a) => console.log(...a)

/**
 * Punto de entrada. `deps` permite a las pruebas sustituir psql y la CLI; la identificación del
 * destino se hace SIEMPRE aquí, antes de tocar nada.
 */
export async function main(argv, env = process.env, deps = {}) {
  const [cmd, ...rest] = argv
  const args = Object.fromEntries(
    rest.map((a) => {
      const m = /^--([a-z-]+)=(.+)$/.exec(a)
      if (!m) fail(`argumento no admitido: "${a}".`)
      return [m[1], m[2]]
    }),
  )
  for (const k of Object.keys(args)) if (k !== 'confirm-ref' && !(k === 'confirm-count' && cmd === 'clean-test-users')) fail(`opción no admitida: --${k}.`)
  if (!['status', 'verify', 'init-marker', 'push', 'test-users', 'clean-test-users'].includes(cmd)) {
    fail('uso: push-migrations.mjs status | verify | test-users | init-marker --confirm-ref=REF | push --confirm-ref=REF | clean-test-users --confirm-ref=REF --confirm-count=N')
  }

  // 1. Identidad del destino (antes de cualquier conexión).
  if (!env.STAGING_DB_URL) fail('falta STAGING_DB_URL.')
  const target = identifyDbTarget(env.STAGING_DB_URL)
  const ref = assertStagingRef(target.ref, env)
  const writes = cmd === 'init-marker' || cmd === 'push' || cmd === 'clean-test-users'
  if (writes && args['confirm-ref'] !== ref) fail(`${cmd} escribe en el proyecto: confirma con --confirm-ref=${ref}.`)

  const run = deps.runSql ?? ((sql, o) => runPsql(target, sql, o))
  const cliPush = deps.cliPush ?? ((o) => runCliPush(env.STAGING_DB_URL, o))
  const local = listLocalMigrations(deps.migrationsDir)
  log(`Destino: proyecto ${ref} (${maskDbUrl(env.STAGING_DB_URL)})`)

  // 2. Estado remoto (lectura estricta).
  const state = readState(run)
  if (state.serverVersion < 150000) fail(`PostgreSQL ${state.serverVersion} no admitido (se necesita 15+).`)

  if (cmd === 'status') {
    log(`Marca de staging: ${state.marker.map((m) => m.ref).join(', ') || 'ninguna'} · usuarios: ${state.authUsers ?? 'n/d'} · tablas en public: ${state.publicTables}`)
    if (state.markerTable) {
      assertMarker(state, ref)
      const plan = planPush(local, state)
      log(`Aplicadas: ${plan.applied.map((m) => m.file).join(', ') || 'ninguna'}`)
      log(`Pendientes: ${plan.pending.map((m) => m.file).join(', ') || 'ninguna'}`)
    } else {
      assertPristine(state)
      log('Proyecto vacío sin marca: siguiente paso, init-marker.')
    }
    return { state }
  }

  if (cmd === 'verify') {
    const rows = runVerify(run)
    for (const r of rows) log(`${r.severity.padEnd(5)} | ${r.check}${r.detail ? ` | ${r.detail}` : ''}`)
    const errors = rows.filter((r) => r.severity === 'error')
    if (errors.length) fail(`verify.sql: ${errors.length} comprobación(es) con error.`)
    return { rows }
  }

  if (cmd === 'test-users' || cmd === 'clean-test-users') {
    assertMarker(state, ref) // solo en un proyecto marcado como staging
    const counts = readTestUsers(run)
    log(`Usuarios de prueba (dominios reservados): ${counts.test} · otros usuarios: ${counts.other}`)
    if (cmd === 'test-users') return { counts }
    if (!/^\d+$/.test(args['confirm-count'] ?? '')) fail('clean-test-users exige --confirm-count=N con el número exacto mostrado por test-users.')
    if (Number(args['confirm-count']) !== counts.test) fail(`--confirm-count=${args['confirm-count']} no coincide con el recuento actual (${counts.test}). Nada borrado.`)
    if (counts.test === 0) {
      log('No hay usuarios de prueba que borrar.')
      return { counts }
    }
    // Una sola sentencia: se comprueba dentro de la misma transacción que borra exactamente N.
    const out = run(cleanTestUsersSql(counts.test), { readOnly: false }).trim()
    if (out !== String(counts.test)) fail(`resultado inesperado del borrado: "${out.slice(0, 80)}".`)
    const after = readTestUsers(run)
    if (after.test !== 0 || after.other !== counts.other) fail(`estado inesperado tras el borrado: ${JSON.stringify(after)}.`)
    log(`Borrados ${counts.test} usuarios de prueba. Otros usuarios intactos: ${after.other}.`)
    return { counts: after }
  }

  if (cmd === 'init-marker') {
    assertPristine(state)
    run(markerSql(ref), { readOnly: false })
    const after = readState(run)
    assertMarker(after, ref)
    log(`Marca de staging creada para ${ref}.`)
    return { state: after }
  }

  // push
  assertMarker(state, ref)
  const plan = planPush(local, state)
  if (!plan.pending.length) {
    log('No hay migraciones pendientes.')
    return { state, plan }
  }
  log(`Pendientes: ${plan.pending.map((m) => m.file).join(', ')}`)
  log(String(cliPush({ dryRun: true })).replaceAll(env.STAGING_DB_URL, maskDbUrl(env.STAGING_DB_URL)))
  const again = readState(run) // el dry-run no debe haber cambiado nada
  if (again.history.join(',') !== state.history.join(',')) fail('el historial cambió durante la simulación: otro proceso está escribiendo. Abortado.')
  let pushError = null
  try {
    log(String(cliPush({ dryRun: false })).replaceAll(env.STAGING_DB_URL, maskDbUrl(env.STAGING_DB_URL)))
  } catch (e) {
    pushError = e // la CLI puede haber aplicado algunas antes de fallar: se registran y luego se aborta
  }
  const after = readState(run)
  // Solo se registran los hashes de lo que se ha aplicado de verdad, y solo si el historial sigue
  // siendo un prefijo exacto de las migraciones locales.
  const prefixOk = after.history.every((v, i) => local[i]?.version === v) && after.history.length >= state.history.length
  if (!prefixOk) fail(`el historial remoto quedó en un estado inesperado tras aplicar: ${after.history.join(',')}. Revisión manual.`)
  const newly = plan.pending.filter((m) => after.history.includes(m.version))
  if (newly.length) run(recordHashesSql(newly), { readOnly: false })
  if (pushError) fail(`${pushError.message}\nAplicadas antes del fallo: ${newly.map((m) => m.file).join(', ') || 'ninguna'} (hashes registrados).`)
  assertHistoryComplete(local, after)
  const final = readState(run)
  planPush(local, final) // historial y hashes coherentes
  const rows = (deps.runVerify ?? runVerify)(run)
  const errors = rows.filter((r) => r.severity === 'error')
  if (errors.length) fail(`migraciones aplicadas, pero verify.sql da ${errors.length} error(es): ${errors.map((r) => r.check).join('; ')}`)
  log(`Aplicadas y verificadas: ${newly.map((m) => m.file).join(', ')}`)
  return { state: final, plan, rows }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).catch((e) => {
    console.error(`✗ ${e.message}`)
    process.exit(1)
  })
}
