import { describe, expect, it } from 'vitest'
import {
  assertEmailDomain,
  assertStagingRef,
  assertTestTarget,
  identifyDbTarget,
  isReservedEmailDomain,
  maskDbUrl,
  parseProdRefs,
} from '../../scripts/staging/target-guard.mjs'

/** Refs FICTICIOS: estas pruebas no hacen ninguna petición de red. */
const STG = 'aaaaaaaaaaaaaaaaaaaa'
const PROD = 'bbbbbbbbbbbbbbbbbbbb'
const OTHER = 'cccccccccccccccccccc'
const env = { STAGING_PROJECT_REF: STG, PROD_PROJECT_REFS: `${PROD},dddddddddddddddddddd` }
const jwt = (claims: Record<string, unknown>) =>
  `eyJhbGciOiJIUzI1NiJ9.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.firma`
const anonFor = (ref?: string) => jwt({ role: 'anon', ...(ref ? { ref } : {}) })
const remote = (ref: string) => `https://${ref}.supabase.co`
const target = (over: Record<string, unknown> = {}, e: Record<string, string | undefined> = env) =>
  assertTestTarget({ url: remote(STG), anonKey: anonFor(STG), emailDomain: 'test.local', ...over } as any, e)

describe('destino de las pruebas', () => {
  it('local: se mantiene el comportamiento actual, sin variables de staging', () => {
    for (const url of ['http://127.0.0.1:54321', 'http://localhost:54321', 'http://[::1]:54321']) {
      expect(assertTestTarget({ url, anonKey: anonFor(), emailDomain: 'test.local' }, {})).toEqual({ mode: 'local', ref: null, emailDomain: 'test.local' })
    }
  })

  it('staging: solo con el ref declarado, fuera de producción y con su clave pública', () => {
    expect(target()).toEqual({ mode: 'staging', ref: STG, emailDomain: 'test.local' })
    expect(target({ anonKey: 'sb_publishable_xxxxxxxx' }).mode).toBe('staging')
  })

  it('rechaza producción aunque se declare como staging', () => {
    expect(() => target({ url: remote(PROD), anonKey: anonFor(PROD) })).toThrow(/PRODUCCIÓN|no coincide/)
    expect(() => target({ url: remote(PROD), anonKey: anonFor(PROD) }, { ...env, STAGING_PROJECT_REF: PROD })).toThrow(/PROD_PROJECT_REFS|PRODUCCIÓN/)
  })

  it('exige STAGING_PROJECT_REF y PROD_PROJECT_REFS para cualquier destino remoto', () => {
    expect(() => target({}, { PROD_PROJECT_REFS: PROD })).toThrow(/STAGING_PROJECT_REF/)
    expect(() => target({}, { STAGING_PROJECT_REF: STG })).toThrow(/PROD_PROJECT_REFS/)
    expect(() => target({}, { STAGING_PROJECT_REF: STG, PROD_PROJECT_REFS: '' })).toThrow(/PROD_PROJECT_REFS/)
    expect(() => target({}, { STAGING_PROJECT_REF: STG, PROD_PROJECT_REFS: 'prod' })).toThrow(/no válido/)
    expect(() => target({ url: remote(OTHER), anonKey: anonFor(OTHER) })).toThrow(/no coincide/)
  })

  it('rechaza hosts, protocolos y rutas que no sean exactamente https://<ref>.supabase.co', () => {
    for (const url of [
      `http://${STG}.supabase.co`,
      `https://${STG}.supabase.co.evil.com`,
      `https://${STG}.supabase.in`,
      'https://api.example.com',
      `https://${STG}.supabase.co/rest/v1`,
      `https://${STG}.supabase.co:8443`,
      `https://user@${STG}.supabase.co`,
      'no-es-una-url',
    ]) {
      expect(() => target({ url }), url).toThrow(/destino no autorizado/)
    }
  })

  it('rechaza claves secretas, de servicio o de otro proyecto', () => {
    expect(() => target({ anonKey: 'sb_secret_abcdef' })).toThrow(/SECRETA/)
    expect(() => target({ anonKey: jwt({ role: 'service_role', ref: STG }) })).toThrow(/service_role/)
    expect(() => target({ anonKey: anonFor(PROD) })).toThrow(/otro proyecto/)
    expect(() => target({ anonKey: 'clave-cualquiera' })).toThrow(/formato de clave/)
    expect(() => target({ anonKey: '' })).toThrow(/clave pública/)
  })

  it('las pruebas que escriben directamente en la base de datos solo se admiten en local', () => {
    expect(() => target({ dbUrl: 'postgresql://postgres:x@db.aaaaaaaaaaaaaaaaaaaa.supabase.co:5432/postgres' })).toThrow(/solo puede apuntar a una base de datos local/)
    expect(assertTestTarget({ url: 'http://127.0.0.1:54321', anonKey: anonFor(), emailDomain: 'test.local', dbUrl: 'postgresql://postgres:postgres@127.0.0.1:54322/postgres' }, {}).mode).toBe('local')
  })
})

describe('correos de prueba', () => {
  it('solo dominios reservados', () => {
    for (const d of ['test.local', 'e2e.local', 'example.com', 'example.org', 'example.net', 'qa.test', 'x.invalid', 'foo.example', 'LOCALHOST']) {
      expect(isReservedEmailDomain(d), d).toBe(true)
    }
    for (const d of ['gmail.com', 'outlook.es', 'example.com.evil.com', 'test.local.gmail.com', 'mytest', 'local.com', '', '.local', 'a..local', 'test local', undefined]) {
      expect(isReservedEmailDomain(d as any), String(d)).toBe(false)
    }
    expect(() => assertEmailDomain('gmail.com')).toThrow(/no permitido/)
    expect(() => target({ emailDomain: 'gmail.com' })).toThrow(/no permitido/)
  })
})

describe('identificación de la base de datos de staging', () => {
  it('conexión directa y pooler en modo sesión', () => {
    expect(identifyDbTarget(`postgresql://postgres:p%40ss@db.${STG}.supabase.co:5432/postgres`)).toMatchObject({ ref: STG, user: 'postgres', password: 'p@ss' })
    expect(identifyDbTarget(`postgresql://postgres.${STG}:pw@aws-0-eu-west-1.pooler.supabase.com:5432/postgres`)).toMatchObject({ ref: STG, user: `postgres.${STG}` })
    expect(identifyDbTarget(`postgres://postgres.${STG}:pw@aws-1-us-east-2.pooler.supabase.com:5432/postgres`).ref).toBe(STG)
  })

  it('rechaza todo lo demás', () => {
    for (const url of [
      `postgresql://postgres.${STG}:pw@aws-0-eu-west-1.pooler.supabase.com:6543/postgres`, // pooler de transacciones
      `postgresql://postgres:pw@db.${STG}.supabase.co:5432/otra`,
      `postgresql://postgres:pw@db.${STG}.supabase.co/postgres`,
      `postgresql://postgres@db.${STG}.supabase.co:5432/postgres`, // sin contraseña
      `postgresql://admin:pw@db.${STG}.supabase.co:5432/postgres`,
      `postgresql://postgres:pw@aws-0-eu-west-1.pooler.supabase.com:5432/postgres`, // pooler sin ref
      `postgresql://postgres.${STG}:pw@pooler.evil.com:5432/postgres`,
      'postgresql://postgres:postgres@127.0.0.1:5432/postgres',
      `mysql://postgres:pw@db.${STG}.supabase.co:5432/postgres`,
      'basura',
    ]) {
      expect(() => identifyDbTarget(url), url).toThrow(/destino no autorizado/)
    }
  })

  it('el ref del host y el del usuario no pueden diferir', () => {
    expect(() => identifyDbTarget(`postgresql://postgres.${STG}:pw@db.${PROD}.supabase.co:5432/postgres`)).toThrow(/usuario inesperado/)
  })

  it('assertStagingRef y parseProdRefs fallan en cerrado', () => {
    expect(assertStagingRef(STG, env)).toBe(STG)
    expect(() => assertStagingRef(PROD, env)).toThrow(/PRODUCCIÓN/)
    expect(() => assertStagingRef('corto', env)).toThrow(/no válido/)
    expect(() => parseProdRefs(undefined)).toThrow(/obligatorio/)
    expect(() => parseProdRefs(` ${PROD} , `)).toThrow(/no válido/)
  })

  it('maskDbUrl nunca muestra la contraseña', () => {
    const masked = maskDbUrl(`postgresql://postgres:s3cr3t@db.${STG}.supabase.co:5432/postgres`)
    expect(masked).not.toContain('s3cr3t')
    expect(masked).toContain('***')
  })
})
