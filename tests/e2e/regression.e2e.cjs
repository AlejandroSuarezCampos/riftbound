/* eslint-disable */
/**
 * Regresión de Riftvault con la mesa DESACTIVADA (configuración por defecto): las pantallas
 * existentes cargan sin errores y no hay ningún rastro de Riftvault Play.
 *   E2E_APP_URL=... SUPABASE_TEST_URL=... SUPABASE_TEST_ANON_KEY=... node tests/e2e/regression.e2e.cjs
 */
const { chromium } = require('playwright')
const { createClient } = require('@supabase/supabase-js')

const APP = process.env.E2E_APP_URL
const URL = process.env.SUPABASE_TEST_URL
const ANON = process.env.SUPABASE_TEST_ANON_KEY
if (!APP || !URL || !ANON) {
  console.log('Faltan variables: se omite')
  process.exit(0)
}
let fails = 0
const check = (n, ok, extra = '') => {
  console.log(`${ok ? '✓' : '✗'} ${n}${extra ? ` (${extra})` : ''}`)
  if (!ok) fails++
}

;(async () => {
  // Protección: aborta ANTES de crear usuarios si el destino o la build no son seguros.
  const g = await import('../../scripts/staging/target-guard.mjs')
  let domain
  try {
    domain = g.assertTestTarget({ url: URL, anonKey: ANON, emailDomain: process.env.SUPABASE_TEST_EMAIL_DOMAIN ?? 'e2e.local' }).emailDomain
    await g.assertAppTarget(APP, URL)
  } catch (e) {
    console.error(e.message)
    process.exit(2)
  }
  const sb = createClient(URL, ANON, { auth: { persistSession: false } })
  const email = `reg-${Date.now()}@${domain}`
  await sb.auth.signUp({ email, password: 'e2e-password-123', options: { data: { full_name: 'Reg' } } })
  const { data: deck } = await sb.from('decks').insert({ name: 'Regresión', legend: null, champion: null, cards: [] }).select().single()
  await sb.from('collection_items').insert({ card_id: 'cm847440', qty: 2 })

  const browser = await chromium.launch()
  const page = await browser.newPage({ viewport: { width: 1280, height: 860 } })
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page.goto(APP)
  await page.getByPlaceholder('Email').fill(email)
  await page.getByPlaceholder('Contraseña').fill('e2e-password-123')
  await page.locator('form button.primary').click()
  await page.waitForSelector('.nav')

  const routes = [
    ['/', 'Inicio'],
    ['/cartas', 'Cartas'],
    ['/coleccion', 'Colección'],
    ['/mazos', 'Mazos'],
    [`/mazos/${deck.id}`, 'Editor de mazo'],
    [`/mazos/${deck.id}/tapete`, 'Tapete'],
    ['/ajustes', 'Ajustes'],
  ]
  for (const [r, name] of routes) {
    await page.goto(`${APP}#${r}`)
    await page.waitForSelector('.page, .center', { timeout: 10000 })
    await page.waitForTimeout(400)
    check(`${name} carga`, (await page.locator('.page').count()) > 0)
  }
  check('la colección muestra la copia guardada', await page.goto(`${APP}#/coleccion`).then(() => page.waitForSelector('text=Kai', { timeout: 8000 }).then(() => true, () => false)))
  check('no hay enlace "Jugar" en la navegación', (await page.locator('.nav a', { hasText: 'Jugar' }).count()) === 0)
  await page.goto(`${APP}#/jugar`)
  await page.waitForTimeout(500)
  check('la ruta /jugar no existe (redirige al inicio)', !page.url().includes('/jugar'), page.url())
  const scripts = await page.evaluate(() => performance.getEntriesByType('resource').map((r) => r.name).filter((n) => /\/assets\/game-/.test(n)))
  check('no se descarga ningún código de la mesa', scripts.length === 0, scripts.join(', '))
  check('sin errores de JavaScript', errors.length === 0, errors.join(' / '))
  await browser.close()
  console.log(fails ? `\n${fails} fallos` : '\nTodo correcto')
  process.exit(fails ? 1 : 0)
})().catch((e) => {
  console.error(e)
  process.exit(1)
})
