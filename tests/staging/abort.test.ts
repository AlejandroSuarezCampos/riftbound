import { spawnSync } from 'node:child_process'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * Las suites REALES abortan ante un destino no autorizado. Se lanzan como procesos aparte con
 * destinos ficticios (refs inventados que no existen): aunque la protección fallara, no hay
 * ningún proyecto real al otro lado.
 */
const ROOT = join(__dirname, '..', '..')
const FAKE_STG = 'aaaaaaaaaaaaaaaaaaaa'
const FAKE_PROD = 'bbbbbbbbbbbbbbbbbbbb'
const anon = (ref?: string) => `eyJhbGciOiJIUzI1NiJ9.${Buffer.from(JSON.stringify({ role: 'anon', ...(ref ? { ref } : {}) })).toString('base64url')}.x`

/** Entorno limpio: solo lo imprescindible más lo que define cada caso. */
const cleanEnv = (extra: Record<string, string>) => {
  const e: Record<string, string> = {}
  for (const k of ['PATH', 'HOME', 'NODE_PATH', 'HTTPS_PROXY', 'https_proxy', 'NO_PROXY', 'NODE_EXTRA_CA_CERTS', 'SSL_CERT_FILE']) if (process.env[k]) e[k] = process.env[k]!
  return { ...e, ...extra }
}
const vitest = (extra: Record<string, string>) =>
  spawnSync(process.execPath, [join(ROOT, 'node_modules', 'vitest', 'vitest.mjs'), 'run', 'tests/play/server.test.ts', '--reporter=dot'], {
    cwd: ROOT,
    env: cleanEnv(extra),
    encoding: 'utf8',
    timeout: 60_000,
  })
const e2e = (script: string, extra: Record<string, string>) =>
  spawnSync(process.execPath, [join(ROOT, 'tests', 'e2e', script)], { cwd: ROOT, env: cleanEnv(extra), encoding: 'utf8', timeout: 60_000 })

const remoteCases: [string, Record<string, string>, RegExp][] = [
  ['producción', { SUPABASE_TEST_URL: `https://${FAKE_PROD}.supabase.co`, SUPABASE_TEST_ANON_KEY: anon(FAKE_PROD), STAGING_PROJECT_REF: FAKE_STG, PROD_PROJECT_REFS: FAKE_PROD }, /PRODUCCIÓN/],
  ['remoto sin STAGING_PROJECT_REF', { SUPABASE_TEST_URL: `https://${FAKE_STG}.supabase.co`, SUPABASE_TEST_ANON_KEY: anon(FAKE_STG), PROD_PROJECT_REFS: FAKE_PROD }, /STAGING_PROJECT_REF/],
  ['remoto sin PROD_PROJECT_REFS', { SUPABASE_TEST_URL: `https://${FAKE_STG}.supabase.co`, SUPABASE_TEST_ANON_KEY: anon(FAKE_STG), STAGING_PROJECT_REF: FAKE_STG }, /PROD_PROJECT_REFS/],
  ['clave de otro proyecto', { SUPABASE_TEST_URL: `https://${FAKE_STG}.supabase.co`, SUPABASE_TEST_ANON_KEY: anon(FAKE_PROD), STAGING_PROJECT_REF: FAKE_STG, PROD_PROJECT_REFS: FAKE_PROD }, /otro proyecto/],
  ['dominio de correo real', { SUPABASE_TEST_URL: 'http://127.0.0.1:54321', SUPABASE_TEST_ANON_KEY: anon(), SUPABASE_TEST_EMAIL_DOMAIN: 'gmail.com' }, /no permitido/],
  ['base de datos remota para las pruebas que escriben en ella', { SUPABASE_TEST_URL: 'http://127.0.0.1:54321', SUPABASE_TEST_ANON_KEY: anon(), SUPABASE_TEST_DB_URL: `postgresql://postgres:x@db.${FAKE_STG}.supabase.co:5432/postgres` }, /base de datos local/],
]

describe('la suite de vitest aborta (no se omite) ante un destino no autorizado', () => {
  for (const [name, extra, re] of remoteCases) {
    it(name, () => {
      const r = vitest(extra)
      const out = `${r.stdout}\n${r.stderr}`
      expect(r.status, out.slice(-500)).not.toBe(0)
      expect(out).toMatch(/destino no autorizado/)
      expect(out).toMatch(re)
      expect(out).not.toMatch(/\d+ passed/)
    }, 90_000)
  }
})

describe('los scripts E2E abortan antes de crear usuarios', () => {
  for (const script of ['play.e2e.cjs', 'regression.e2e.cjs']) {
    for (const [name, extra, re] of remoteCases.filter(([, e]) => !e.SUPABASE_TEST_DB_URL)) {
      it(`${script}: ${name}`, () => {
        const r = e2e(script, { E2E_APP_URL: 'http://127.0.0.1:1/', ...extra })
        expect(r.status, r.stderr).toBe(2)
        expect(r.stderr).toMatch(re)
      }, 60_000)
    }
    it(`${script}: build servida fuera de local`, () => {
      const r = e2e(script, { E2E_APP_URL: 'https://riftvault.example.com/', SUPABASE_TEST_URL: 'http://127.0.0.1:54321', SUPABASE_TEST_ANON_KEY: anon() })
      expect(r.status, r.stderr).toBe(2)
      expect(r.stderr).toMatch(/servida en local/)
    }, 60_000)
  }
})
