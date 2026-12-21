/**
 * Protección de destino compartida por las pruebas (vitest y E2E) y por el script de migraciones.
 *
 * Principio: FALLAR EN CERRADO. Cualquier valor ausente, con formato inesperado o que no se pueda
 * identificar inequívocamente lanza un error; no hay opciones para saltarse las comprobaciones.
 *
 *  - Destino local (127.0.0.1 / localhost / ::1): se permite sin más, como hasta ahora.
 *  - Destino remoto: solo https://<ref>.supabase.co, con STAGING_PROJECT_REF === <ref>,
 *    PROD_PROJECT_REFS obligatorio y sin <ref>, y una clave pública que no sea de otro proyecto
 *    ni de servicio.
 *  - Correos de prueba: solo dominios reservados que no pueden recibir correo (RFC 2606/6761).
 */

export const REF_RE = /^[a-z0-9]{20}$/
const LOCAL_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]', '::1'])

export class TargetError extends Error {
  constructor(message) {
    super(`[destino no autorizado] ${message}`)
    this.name = 'TargetError'
  }
}
const fail = (msg) => {
  throw new TargetError(msg)
}

/** Lista de proyectos de producción: obligatoria, no vacía y con formato válido. */
export function parseProdRefs(raw) {
  if (typeof raw !== 'string' || !raw.trim()) fail('PROD_PROJECT_REFS es obligatorio (refs de producción separados por comas).')
  const refs = raw.split(',').map((s) => s.trim())
  for (const r of refs) if (!REF_RE.test(r)) fail(`PROD_PROJECT_REFS contiene un valor no válido: "${r}".`)
  return new Set(refs)
}

/** Comprueba que <ref> es el proyecto de staging declarado y no es producción. */
export function assertStagingRef(ref, env) {
  if (!REF_RE.test(ref ?? '')) fail(`identificador de proyecto no válido: "${ref}".`)
  const staging = env.STAGING_PROJECT_REF
  if (!REF_RE.test(staging ?? '')) fail('STAGING_PROJECT_REF es obligatorio para un destino remoto (20 caracteres a-z0-9).')
  const prod = parseProdRefs(env.PROD_PROJECT_REFS)
  if (prod.has(staging)) fail('STAGING_PROJECT_REF figura en PROD_PROJECT_REFS.')
  if (prod.has(ref)) fail(`el proyecto ${ref} es de PRODUCCIÓN.`)
  if (ref !== staging) fail(`el destino (${ref}) no coincide con STAGING_PROJECT_REF (${staging}).`)
  return ref
}

export const isLocalHost = (hostname) => LOCAL_HOSTS.has(hostname)

/** Dominios reservados que nunca entregan correo a personas reales. */
export function isReservedEmailDomain(domain) {
  if (typeof domain !== 'string') return false
  const d = domain.trim().toLowerCase()
  if (!/^[a-z0-9.-]+$/.test(d) || d.startsWith('.') || d.endsWith('.') || d.includes('..')) return false
  if (['example.com', 'example.net', 'example.org'].includes(d)) return true
  return ['test', 'example', 'invalid', 'localhost', 'local'].some((tld) => d === tld || d.endsWith(`.${tld}`))
}

export function assertEmailDomain(domain) {
  if (!isReservedEmailDomain(domain)) fail(`dominio de correo no permitido para pruebas: "${domain}". Usa uno reservado (test.local, e2e.local, example.com…).`)
  return domain.trim().toLowerCase()
}

/** Lee (sin verificar la firma) las claims de una clave JWT. Devuelve null si no es un JWT. */
export function jwtClaims(key) {
  const parts = String(key).split('.')
  if (parts.length !== 3 || !parts[0].startsWith('eyJ')) return null
  try {
    return JSON.parse(Buffer.from(parts[1].replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8'))
  } catch {
    fail('la clave tiene forma de JWT pero no se puede leer.')
  }
}

/** La clave de las pruebas debe ser pública (anon/publishable) y, si lo indica, del mismo proyecto. */
export function assertPublicKey(key, ref) {
  if (typeof key !== 'string' || !key) fail('falta la clave pública (SUPABASE_TEST_ANON_KEY).')
  if (key.startsWith('sb_secret_')) fail('se ha pasado una clave SECRETA: las pruebas solo usan la clave pública.')
  const claims = jwtClaims(key)
  if (claims) {
    if (claims.role !== 'anon') fail(`la clave JWT tiene el rol "${claims.role}": solo se admite "anon".`)
    if (ref && claims.ref !== undefined && claims.ref !== ref) fail(`la clave pertenece a otro proyecto (${claims.ref}).`)
  } else if (!key.startsWith('sb_publishable_')) {
    fail('formato de clave desconocido: se espera un JWT anon o una clave sb_publishable_.')
  }
}

/**
 * Valida el destino de las pruebas. Lanza si algo no es seguro.
 * @returns {{ mode: 'local' | 'staging', ref: string | null, emailDomain: string }}
 */
export function assertTestTarget({ url, anonKey, emailDomain, dbUrl }, env = process.env) {
  let u
  try {
    u = new URL(url)
  } catch {
    fail(`SUPABASE_TEST_URL no es una URL válida: "${url}".`)
  }
  const domain = assertEmailDomain(emailDomain)
  if (dbUrl) {
    // Las pruebas que escriben directamente en la base de datos solo se admiten en local.
    let d
    try {
      d = new URL(dbUrl)
    } catch {
      fail('SUPABASE_TEST_DB_URL no es una URL válida.')
    }
    if (!isLocalHost(d.hostname)) fail('SUPABASE_TEST_DB_URL solo puede apuntar a una base de datos local.')
  }
  if (isLocalHost(u.hostname)) {
    if (!['http:', 'https:'].includes(u.protocol)) fail(`protocolo no admitido: ${u.protocol}`)
    assertPublicKey(anonKey, null)
    return { mode: 'local', ref: null, emailDomain: domain }
  }
  const m = /^([a-z0-9]{20})\.supabase\.co$/.exec(u.hostname)
  if (u.protocol !== 'https:' || !m || u.port || (u.pathname !== '/' && u.pathname !== '') || u.search || u.username) {
    fail(`solo se admite https://<ref>.supabase.co como destino remoto (recibido "${u.origin}${u.pathname}").`)
  }
  const ref = assertStagingRef(m[1], env)
  assertPublicKey(anonKey, ref)
  return { mode: 'staging', ref, emailDomain: domain }
}

/**
 * Identifica el proyecto de una cadena de conexión de Postgres de Supabase alojado.
 * Formatos admitidos (los dos con el puerto 5432 y la base de datos "postgres"):
 *   postgresql://postgres:<pass>@db.<ref>.supabase.co:5432/postgres                (conexión directa)
 *   postgresql://postgres.<ref>:<pass>@aws-N-<región>.pooler.supabase.com:5432/postgres (pooler, modo sesión)
 * El host y el usuario deben indicar el MISMO ref. Cualquier otra forma se rechaza.
 */
export function identifyDbTarget(dbUrl) {
  let u
  try {
    u = new URL(dbUrl)
  } catch {
    fail('la cadena de conexión no es una URL válida.')
  }
  if (!['postgresql:', 'postgres:'].includes(u.protocol)) fail(`protocolo no admitido: ${u.protocol}`)
  if (u.port !== '5432') fail(`puerto ${u.port || '(ninguno)'} no admitido: usa 5432 (conexión directa o pooler en modo sesión).`)
  if (u.pathname !== '/postgres') fail('la base de datos debe ser "postgres".')
  if (!u.password) fail('la cadena de conexión no incluye contraseña.')
  const user = decodeURIComponent(u.username)
  let ref
  let m
  if ((m = /^db\.([a-z0-9]{20})\.supabase\.co$/.exec(u.hostname))) {
    if (user !== 'postgres') fail(`usuario inesperado para la conexión directa: "${user}".`)
    ref = m[1]
  } else if (/^aws-\d+-[a-z0-9-]+\.pooler\.supabase\.com$/.test(u.hostname)) {
    const um = /^postgres\.([a-z0-9]{20})$/.exec(user)
    if (!um) fail(`usuario del pooler inesperado: "${user}" (se espera postgres.<ref>).`)
    ref = um[1]
  } else {
    fail(`host no reconocido como Supabase alojado: ${u.hostname}`)
  }
  return {
    ref,
    host: u.hostname,
    port: 5432,
    user,
    password: decodeURIComponent(u.password),
    database: 'postgres',
  }
}

/** Para mensajes: la cadena de conexión sin contraseña. */
export function maskDbUrl(dbUrl) {
  try {
    const u = new URL(dbUrl)
    if (u.password) u.password = '***'
    return u.toString()
  } catch {
    return '(cadena de conexión no válida)'
  }
}

/**
 * E2E: la app debe servirse en local y su bundle debe apuntar EXACTAMENTE al Supabase de la prueba.
 * Evita probar sin querer una build configurada contra producción.
 */
export async function assertAppTarget(appUrl, supabaseUrl) {
  let app
  try {
    app = new URL(appUrl)
  } catch {
    fail(`E2E_APP_URL no es una URL válida: "${appUrl}".`)
  }
  if (!isLocalHost(app.hostname)) fail('E2E_APP_URL debe ser una build servida en local (vite preview).')
  const get = async (u) => {
    let res
    try {
      res = await fetch(u)
    } catch (e) {
      fail(`no se pudo leer ${u} (${e.cause?.code ?? e.message}). ¿Está arrancado vite preview?`)
    }
    if (!res.ok) fail(`${u} respondió ${res.status}.`)
    return res.text()
  }
  const html = await get(app)
  const scripts = [...html.matchAll(/<script[^>]+src="([^"]+)"/g)].map((m) => new URL(m[1], app).toString())
  if (!scripts.length) fail('no se encontró el bundle de la app en E2E_APP_URL.')
  const found = new Set()
  for (const src of scripts) {
    const js = await get(src)
    for (const m of js.matchAll(/https?:\/\/(?:[a-z0-9]{20}\.supabase\.co|127\.0\.0\.1:\d+|localhost:\d+)/g)) found.add(m[0])
  }
  const want = new URL(supabaseUrl).origin
  if (!found.has(want)) fail(`la build no apunta al Supabase de la prueba (${want}).`)
  const other = [...found].filter((f) => f !== want && f.endsWith('.supabase.co'))
  if (other.length) fail(`la build contiene otros proyectos de Supabase: ${other.join(', ')}.`)
}
