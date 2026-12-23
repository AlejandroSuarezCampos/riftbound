/* eslint-disable */
/**
 * Prueba de extremo a extremo de Riftvault Play en navegadores reales (Playwright) contra una
 * instancia local de Supabase. Un jugador usa escritorio (ratón y arrastrar) y otro un móvil
 * emulado (toques: seleccionar y tocar la zona de destino). Después, cuatro jugadores prueban 2 contra 2
 * y todos contra todos: expulsar, mulligan y finalizar. Crea 6 usuarios.
 *
 * Uso (ver docs/riftvault-play.md):
 *   E2E_APP_URL=http://127.0.0.1:4173/ SUPABASE_TEST_URL=... SUPABASE_TEST_ANON_KEY=... node tests/e2e/play.e2e.cjs
 */
const { chromium, devices } = require('playwright')
const { createClient } = require('@supabase/supabase-js')
const fs = require('fs')
const path = require('path')

const APP = process.env.E2E_APP_URL
const URL = process.env.SUPABASE_TEST_URL
const ANON = process.env.SUPABASE_TEST_ANON_KEY
const SHOTS = process.env.E2E_SHOTS || path.join(__dirname, '..', '..', 'test-results', 'play')
if (!APP || !URL || !ANON) {
  console.log('Faltan E2E_APP_URL / SUPABASE_TEST_URL / SUPABASE_TEST_ANON_KEY: se omite la prueba')
  process.exit(0)
}
let EMAIL_DOMAIN = 'e2e.local'
fs.mkdirSync(SHOTS, { recursive: true })

const cards = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'public', 'data', 'cards.json'), 'utf8')).cards
const results = []
function check(name, ok, extra = '') {
  results.push({ name, ok })
  console.log(`${ok ? '✓' : '✗'} ${name}${extra ? ` (${extra})` : ''}`)
  if (!ok) process.exitCode = 1
}

/**
 * Mazo con cartas reales del catálogo para una leyenda (sin validar reglas). Sin copias repetidas y
 * sin cartas de `exclude`: así, si el nombre de una carta oculta aparece en la pantalla del rival, es
 * una fuga de verdad y no otra copia que ya era pública.
 */
function deckFor(legendName, exclude = new Set()) {
  const legend = cards.find((c) => c.type === 'Legend' && c.name.startsWith(legendName))
  const tags = new Set(legend.tags)
  const champion = cards.find((c) => c.type === 'Unit' && c.supertype === 'Champion' && (c.tags || []).some((t) => tags.has(t)))
  const dom = new Set(legend.domains)
  const names = new Set()
  const main = []
  for (const c of cards) {
    if ((c.type === 'Unit' || c.type === 'Spell' || c.type === 'Gear') && !c.supertype && (c.domains || []).every((d) => dom.has(d)) && !names.has(c.name) && !exclude.has(c.name) && !c.variant) {
      names.add(c.name)
      main.push({ card_id: c.id, qty: 1, zone: 'main' })
      if (main.length === 39) break
    }
  }
  if (main.length !== 39) throw new Error(`mazo de prueba incompleto para ${legendName}: ${main.length} cartas`)
  const runes = cards.filter((c) => c.type === 'Rune' && (c.domains || []).some((d) => dom.has(d)) && !c.variant).slice(0, 2)
  const bfs = cards.filter((c) => c.type === 'Battlefield' && !c.variant).slice(0, 3)
  return {
    name: `E2E ${legendName}`,
    legend: legend.id,
    champion: champion ? champion.id : null,
    cards: [...main, ...runes.map((r) => ({ card_id: r.id, qty: 6, zone: 'rune' })), ...bfs.map((b) => ({ card_id: b.id, qty: 1, zone: 'battlefield' }))],
  }
}

async function makeUser(name, legend, exclude) {
  const sb = createClient(URL, ANON, { auth: { persistSession: false } })
  const email = `${name.toLowerCase()}-${Date.now()}@${EMAIL_DOMAIN}`
  const password = 'e2e-password-123'
  const { error } = await sb.auth.signUp({ email, password, options: { data: { full_name: name } } })
  if (error) throw error
  const { error: e2 } = await sb.from('decks').insert(deckFor(legend, exclude))
  if (e2) throw e2
  return { email, password, name }
}

/**
 * Lo que se sale de la pantalla por la derecha (Playwright pulsa botones aunque no se vean, así que hay
 * que medirlo). El adorno animado del fondo se lleva a su tamaño máximo para que el resultado sea estable.
 */
function outOfView(page, buttons) {
  const width = page.viewportSize().width
  return page.evaluate(async ([W, names]) => {
    for (const a of document.getAnimations()) {
      if (a.animationName !== 'trail-drift') continue
      a.pause()
      a.currentTime = 18000
    }
    await new Promise((ok) => requestAnimationFrame(() => requestAnimationFrame(ok)))
    const out = []
    const page = document.documentElement.scrollWidth
    if (page > W) out.push(`página de ${page} px en ${W}`)
    for (const n of names) {
      const b = [...document.querySelectorAll('.gt-top button')].find((x) => (x.getAttribute('aria-label') ?? x.textContent) === n)
      const box = b?.getBoundingClientRect()
      const row = b?.closest('.gt-actions')?.getBoundingClientRect()
      if (!box || box.left < (row?.left ?? 0) - 1 || box.right > Math.min(W, row?.right ?? W) + 1) out.push(n)
    }
    return out
  }, [width, buttons])
}

async function login(page, u) {
  await page.goto(APP)
  await page.getByPlaceholder('Email').fill(u.email)
  await page.getByPlaceholder('Contraseña').fill(u.password)
  await page.locator('form button.primary').click()
  await page.waitForSelector('.nav', { timeout: 15000 })
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

;(async () => {
  // Protección: aborta ANTES de crear usuarios si el destino o la build no son seguros.
  const g = await import('../../scripts/staging/target-guard.mjs')
  try {
    EMAIL_DOMAIN = g.assertTestTarget({ url: URL, anonKey: ANON, emailDomain: process.env.SUPABASE_TEST_EMAIL_DOMAIN ?? 'e2e.local' }).emailDomain
    await g.assertAppTarget(APP, URL)
  } catch (e) {
    console.error(e.message)
    process.exit(2)
  }
  const browser = await chromium.launch()
  const a = await makeUser('Ana', "Kai'Sa")
  const namesOfA = new Set(deckFor("Kai'Sa").cards.map((x) => cards.find((c) => c.id === x.card_id).name))
  const b = await makeUser('Beto', 'Volibear', namesOfA)

  const ctxA = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 })
  const ctxB = await browser.newContext({ ...devices['iPhone 13'] })
  const pa = await ctxA.newPage()
  const pb = await ctxB.newPage()
  const errors = []
  for (const [p, who] of [[pa, 'A'], [pb, 'B']]) p.on('pageerror', (e) => errors.push(`${who}: ${e.message}`))

  await login(pa, a)
  await login(pb, b)

  // ---- crear sala y unirse por código
  await pa.goto(`${APP}#/jugar`)
  await pa.getByRole('button', { name: 'Crear sala' }).click()
  await pa.waitForSelector('.gp-code-big')
  const code = (await pa.textContent('.gp-code-big')).replace(/\s/g, '')
  check('se crea la sala con código', /^[A-HJ-NP-Z2-9]{8}$/.test(code), code)

  await pb.goto(`${APP}#/jugar?codigo=${code}`)
  await pb.getByRole('button', { name: 'Entrar' }).click()
  await pb.waitForSelector('.gp-code-big')
  await pa.waitForFunction(() => document.querySelectorAll('.gp-seat:not(.empty)').length === 2, null, { timeout: 8000 })
  check('el anfitrión ve llegar al segundo jugador sin recargar', true)
  await pa.waitForFunction(() => document.querySelectorAll('.gp-seat .gt-dot.on').length === 2, null, { timeout: 8000 }).then(
    () => check('presencia: los dos aparecen conectados', true),
    () => check('presencia: los dos aparecen conectados', false),
  )

  // ---- mazos y listo
  for (const p of [pa, pb]) {
    await p.selectOption('select[aria-label="Elegir mazo"]', { index: 1 })
    await p.getByRole('button', { name: 'Usar' }).click()
    await p.waitForSelector('text=Elegido:')
  }
  await pb.getByRole('button', { name: 'Estoy listo' }).click()
  await pa.waitForFunction(() => {
    const b = [...document.querySelectorAll('button')].find((x) => x.textContent.includes('Empezar partida'))
    return b && !b.disabled
  }, null, { timeout: 8000 })
  await pa.screenshot({ path: `${SHOTS}/1-lobby-escritorio.png` })
  await pb.screenshot({ path: `${SHOTS}/1-lobby-movil.png`, fullPage: true })
  await pa.getByRole('button', { name: 'Empezar partida' }).click()

  // ---- la mesa aparece para los dos
  await pa.waitForSelector('.gt-overlay .gt-hand')
  await pb.waitForSelector('.gt-overlay .gt-hand', { timeout: 10000 })
  check('la partida empieza para ambos jugadores', true)

  // ---- A roba 4 desde el menú del mazo
  await pa.locator('.gt-area.me .gt-zone.k-pile', { hasText: 'Mazo' }).first().locator('.gt-pile').click()
  await pa.getByRole('button', { name: 'Robar 1' }).waitFor()
  for (let i = 0; i < 3; i++) await pa.getByRole('button', { name: 'Más', exact: true }).click()
  await pa.getByRole('button', { name: 'Robar 4' }).click()
  await pa.waitForFunction(() => document.querySelectorAll('.gt-hand [data-card]').length === 4)
  const handNames = await pa.$$eval('.gt-hand [data-card]', (els) => els.map((e) => e.getAttribute('aria-label')))
  check('A ve sus 4 cartas en la mano', handNames.length === 4 && handNames.every((n) => n && n !== 'Carta'), handNames.join(' | '))
  await pb.waitForFunction(() => [...document.querySelectorAll('.gt-hand-count')].some((e) => e.textContent.trim() === '4'), null, { timeout: 8000 })
  check('B ve que A tiene 4 cartas en la mano', true)
  // B9: el lector de pantalla de B anuncia lo que ha hecho A (sin nombres de cartas ocultas).
  const live = await pb.waitForFunction(() => document.querySelector('[aria-live="polite"]')?.textContent ?? '', null, { timeout: 8000 }).then((h) => h.jsonValue())
  check('accesibilidad: B recibe el anuncio de la acción de A', /roba 4 cartas/.test(live), live)
  const bHtml = await pb.content()
  const leaked = handNames.filter((n) => bHtml.includes(n))
  // La leyenda y el campeón de A son públicos; una carta de la mano solo "fuga" si su nombre aparece en el DOM de B.
  check('el DOM de B no contiene las cartas de la mano de A', leaked.length === 0, leaked.join(', '))

  // ---- A arrastra una carta de la mano a la base (ratón)
  const card = pa.locator('.gt-hand [data-card]').first()
  const playedName = await card.getAttribute('aria-label')
  const from = await card.boundingBox()
  const base = await pa.locator('.gt-area.me .gt-zone', { hasText: 'Base' }).first().boundingBox()
  await pa.mouse.move(from.x + from.width / 2, from.y + from.height / 2)
  await pa.mouse.down()
  await pa.mouse.move(from.x + 20, from.y - 40, { steps: 5 })
  await pa.mouse.move(base.x + base.width / 2, base.y + base.height / 2, { steps: 10 })
  await pa.mouse.up()
  await pa.waitForFunction(() => document.querySelectorAll('.gt-hand [data-card]').length === 3)
  await pb.waitForFunction((n) => [...document.querySelectorAll('.gt-area.flip [data-card]')].some((e) => e.getAttribute('aria-label') === n), playedName, { timeout: 8000 })
  check('arrastrar a la base: B ve la carta jugada por A', true, playedName)

  // ---- A gira la carta con doble clic; B lo ve
  await pa.locator('.gt-area.me .gt-zone', { hasText: 'Base' }).first().locator('[data-card]').first().dblclick()
  await pb.waitForSelector('.gt-area.flip .gt-card.tapped', { timeout: 8000 })
  check('girar: B ve la carta girada', true)

  // ---- deshacer (A) → B la ve enderezada
  await pa.getByRole('button', { name: 'Deshacer' }).click()
  await pb.waitForFunction(() => !document.querySelector('.gt-area.flip .gt-card.tapped'), null, { timeout: 8000 })
  check('deshacer: el giro se revierte para todos', true)

  // ---- B (móvil): robar desde el botón, tocar carta y tocar zona de destino (tocar para mover)
  await pb.getByRole('button', { name: 'Robar', exact: true }).tap()
  await pb.waitForFunction(() => document.querySelectorAll('.gt-hand [data-card]').length === 1)
  await pb.locator('.gt-hand [data-card]').first().tap()
  await pb.waitForSelector('.gt-card.sel')
  await pb.locator('.gt-slot').first().tap({ position: { x: 20, y: 12 } })
  await pb.waitForFunction(() => document.querySelectorAll('.gt-slot [data-card]').length === 1, null, { timeout: 8000 })
  await pa.waitForFunction(() => document.querySelectorAll('.gt-slot [data-card]').length === 1, null, { timeout: 8000 })
  check('móvil: tocar carta + tocar campo de batalla la mueve y A lo ve', true)

  // ---- B pone una carta boca abajo: A ve el dorso, no la identidad
  await pb.getByRole('button', { name: 'Robar', exact: true }).tap()
  await pb.waitForFunction(() => document.querySelectorAll('.gt-hand [data-card]').length === 1)
  const secret = await pb.locator('.gt-hand [data-card]').first().getAttribute('aria-label')
  // pulsación larga = menú de carta
  const hb = await pb.locator('.gt-hand [data-card]').first().boundingBox()
  await pb.touchscreen.tap(hb.x + 5, hb.y + 5) // selecciona
  await pb.locator('.gt-hand [data-card]').first().dispatchEvent('contextmenu')
  await pb.getByRole('button', { name: 'Base boca abajo' }).tap()
  await pa.waitForFunction(() => [...document.querySelectorAll('.gt-area.flip [data-card]')].some((e) => e.getAttribute('aria-label') === 'Carta boca abajo'), null, { timeout: 8000 })
  const aHtml = await pa.content()
  check('boca abajo: A ve un dorso y su DOM no contiene la carta de B', !aHtml.includes(secret), secret)

  // ---- reconexión: B se queda sin red, A juega, B vuelve y se sincroniza
  await ctxB.setOffline(true)
  await sleep(500)
  await pa.getByRole('button', { name: 'Robar', exact: true }).click()
  await pa.getByRole('button', { name: 'Robar', exact: true }).click()
  await sleep(800)
  await ctxB.setOffline(false)
  await pb.evaluate(() => window.dispatchEvent(new Event('online')))
  await pb.waitForFunction(() => [...document.querySelectorAll('.gt-hand-count')].some((e) => e.textContent.trim() === '5'), null, { timeout: 15000 }).then(
    () => check('reconexión: B recupera lo que pasó mientras estaba desconectado', true),
    () => check('reconexión: B recupera lo que pasó mientras estaba desconectado', false),
  )

  // ---- historial
  await pa.getByRole('button', { name: 'Historial' }).click()
  await pa.waitForSelector('.gt-log li')
  const logText = await pa.textContent('.gt-log')
  check('historial con acciones y sin cartas ocultas de B', logText.includes('roba') && !logText.includes(secret))
  await pa.screenshot({ path: `${SHOTS}/3-historial.png` })
  await pa.keyboard.press('Escape')

  await pa.locator('.gt-overlay .gt-board').click({ position: { x: 4, y: 4 } })
  await pa.screenshot({ path: `${SHOTS}/2-mesa-escritorio.png` })
  await pb.screenshot({ path: `${SHOTS}/2-mesa-movil.png` })

  // ---- recarga completa: el estado persiste
  await pb.reload()
  await pb.waitForSelector('.gt-overlay .gt-hand', { timeout: 15000 })
  await pb.waitForFunction(() => document.querySelectorAll('.gt-slot [data-card]').length === 1, null, { timeout: 8000 }).then(
    () => check('persistencia: tras recargar, la mesa sigue igual', true),
    () => check('persistencia: tras recargar, la mesa sigue igual', false),
  )

  // ---- 2 contra 2 con cuatro navegadores (la preparación se hace por API para ir rápido)
  const four = []
  for (const [n, l] of [['Ceci', "Kai'Sa"], ['Dani', 'Volibear'], ['Eva', "Kai'Sa"], ['Fede', 'Volibear']]) four.push(await makeUser(n, l))
  const clients = []
  for (const u of four) {
    const sb = createClient(URL, ANON, { auth: { persistSession: false } })
    await sb.auth.signInWithPassword({ email: u.email, password: u.password })
    clients.push(sb)
  }
  const { data: r2 } = await clients[0].rpc('game_create_room', { p_mode: '2v2' })
  for (const sb of clients.slice(1)) await sb.rpc('game_join_room', { p_code: r2.code })
  for (const [i, sb] of clients.entries()) {
    const { data: decks } = await sb.from('decks').select('id')
    await sb.rpc('game_select_deck', { p_room: r2.id, p_deck: decks[0].id })
    if (i) await sb.rpc('game_set_ready', { p_room: r2.id, p_ready: true })
  }
  const pages4 = []
  for (const [i, u] of four.entries()) {
    const ctx = await browser.newContext(i === 3 ? { ...devices['Pixel 7'] } : { viewport: { width: 1366, height: 820 }, deviceScaleFactor: 1 })
    const p = await ctx.newPage()
    p.on('pageerror', (e) => errors.push(`${u.name}: ${e.message}`))
    await login(p, u)
    await p.goto(`${APP}#/jugar/${r2.id}`)
    await p.waitForSelector('.gp-code-big')
    pages4.push(p)
  }
  const { error: startErr } = await clients[0].rpc('game_start', { p_room: r2.id })
  check('2v2: el anfitrión empieza la partida', !startErr, startErr && startErr.message)
  let allIn = true
  for (const p of pages4) {
    await p.waitForSelector('.gt-overlay .gt-hand', { timeout: 15000 }).catch(() => (allIn = false))
  }
  check('2v2: los cuatro pasan del lobby a la mesa automáticamente', allIn)
  const othersCount = await pages4[0].$$eval('.gt-area.flip', (els) => els.length)
  const teams = await pages4[0].$$eval('.gt-area .chip', (els) => els.map((e) => e.textContent).filter((t) => t.startsWith('Equipo')))
  check('2v2: cada jugador ve a los otros tres con su equipo', othersCount === 3 && teams.length === 4, `${othersCount} rivales, ${teams.join(', ')}`)
  await pages4[2].getByRole('button', { name: 'Robar', exact: true }).click()
  await pages4[2].waitForFunction(() => document.querySelectorAll('.gt-hand [data-card]').length === 1)
  await pages4[2].locator('.gt-hand [data-card]').first().click()
  await pages4[2].locator('.gt-slot').nth(1).click({ position: { x: 30, y: 10 } })
  let synced = true
  for (const p of pages4) {
    await p.waitForFunction(() => document.querySelectorAll('.gt-slot [data-card]').length === 1, null, { timeout: 10000 }).catch(() => (synced = false))
  }
  check('2v2: una carta jugada por un jugador aparece en las cuatro mesas', synced)
  await pages4[0].screenshot({ path: `${SHOTS}/4-mesa-2v2-escritorio.png` })
  await pages4[3].screenshot({ path: `${SHOTS}/4-mesa-2v2-movil.png` })

  // ---- todos contra todos, todo desde la pantalla, con los mismos cuatro jugadores
  const [ceci, dani, eva, fede] = pages4 // fede: móvil
  for (const p of pages4) p.on('dialog', (dlg) => dlg.accept())
  const within = (promise) => promise.then(() => true, () => false)
  const handIds = (p) => p.$$eval('.gt-hand [data-card]', (els) => els.map((e) => e.getAttribute('data-card')))
  const handLabels = (p) => p.$$eval('.gt-hand [data-card]', (els) => els.map((e) => e.getAttribute('aria-label')))

  await ceci.goto(`${APP}#/jugar`)
  await ceci.locator('.gp-home').getByText('Todos contra todos', { exact: true }).click()
  await ceci.getByRole('button', { name: 'Crear sala' }).click()
  await ceci.waitForSelector('.gp-code-big')
  const ffaCode = (await ceci.textContent('.gp-code-big')).replace(/\s/g, '')
  const ffaId = ceci.url().split('/').pop()
  for (const [i, p] of [dani, eva, fede].entries()) {
    await p.goto(`${APP}#/jugar?codigo=${ffaCode}`)
    await p.getByRole('button', { name: 'Entrar' }).click()
    await p.waitForSelector('.gp-code-big')
    await ceci.waitForFunction((n) => document.querySelectorAll('.gp-seat:not(.empty)').length === n, i + 2, { timeout: 10000 })
  }
  check('todos contra todos: cuatro jugadores en el lobby', true)

  // ---- expulsar a Eva
  await ceci.locator('.gp-seat', { hasText: 'Eva' }).getByRole('button', { name: 'Expulsar' }).click()
  check('expulsar: el anfitrión ve que el asiento queda libre', await within(ceci.waitForFunction(() => document.querySelectorAll('.gp-seat:not(.empty)').length === 3, null, { timeout: 10000 })))
  check('expulsar: la expulsada pierde la sala en su pantalla sin recargar', await within(eva.waitForFunction(() => !document.querySelector('.gp-code-big') && !document.querySelector('.gp-seat'), null, { timeout: 10000 })))
  await eva.goto(`${APP}#/jugar?codigo=${ffaCode}`)
  await eva.getByRole('button', { name: 'Entrar' }).click()
  await sleep(2000)
  const { error: evaErr } = await clients[2].rpc('game_get_room', { p_room: ffaId })
  check('expulsar: no puede volver a entrar con el código ni leer la sala', !(await eva.$('.gp-code-big')) && !!evaErr, evaErr ? evaErr.message : 'sin error')

  // ---- la partida exige todos los asientos ocupados: Fede pasa al asiento libre y la sala baja a 3
  await fede.getByRole('button', { name: 'Sentarme aquí' }).click()
  await ceci.waitForFunction(() => document.querySelectorAll('.gp-seat')[3]?.classList.contains('empty'), null, { timeout: 10000 })
  await ceci.locator('.row', { hasText: 'Jugadores' }).getByText('3', { exact: true }).first().click()
  check('todos contra todos: la sala se ajusta a tres jugadores', await within(fede.waitForFunction(() => document.querySelectorAll('.gp-seat').length === 3 && !document.querySelector('.gp-seat.empty'), null, { timeout: 10000 })))

  // ---- mazos, listos y empezar
  const three = [ceci, dani, fede]
  for (const p of three) {
    await p.selectOption('select[aria-label="Elegir mazo"]', { index: 1 })
    await p.getByRole('button', { name: 'Usar' }).click()
    await p.waitForSelector('text=Elegido:')
  }
  for (const p of [dani, fede]) await p.getByRole('button', { name: 'Estoy listo' }).click()
  await ceci.waitForFunction(() => {
    const b = [...document.querySelectorAll('button')].find((x) => x.textContent.includes('Empezar partida'))
    return b && !b.disabled
  }, null, { timeout: 10000 })
  const lobbyOut = await outOfView(fede, [])
  check('móvil: el lobby cabe a lo ancho de la pantalla', lobbyOut.length === 0, lobbyOut.join(', '))
  await ceci.getByRole('button', { name: 'Empezar partida' }).click()
  let ffaIn = true
  for (const p of three) ffaIn = (await within(p.waitForSelector('.gt-overlay .gt-hand', { timeout: 15000 }))) && ffaIn
  const rivals = await Promise.all(three.map((p) => p.$$eval('.gt-area.flip', (els) => els.length)))
  const ffaTeams = await ceci.$$eval('.gt-area .chip', (els) => els.filter((e) => e.textContent.startsWith('Equipo')).length)
  check('todos contra todos: los tres entran en la mesa y ven a sus dos rivales, sin equipos', ffaIn && rivals.every((n) => n === 2) && ffaTeams === 0, `${rivals.join('/')} rivales`)

  // ---- mulligan manual de Dani
  for (let i = 1; i <= 3; i++) {
    await dani.getByRole('button', { name: 'Robar', exact: true }).click()
    await dani.waitForFunction((n) => document.querySelectorAll('.gt-hand [data-card]').length === n, i, { timeout: 8000 })
  }
  const before = await handIds(dani)
  await dani.locator('.gt-hand [data-card]').first().dispatchEvent('contextmenu')
  await dani.getByRole('button', { name: 'Devolver al fondo y robar 1' }).click()
  const swapped = await within(dani.waitForFunction((id) => {
    const ids = [...document.querySelectorAll('.gt-hand [data-card]')].map((e) => e.getAttribute('data-card'))
    return ids.length === 3 && !ids.includes(id)
  }, before[0], { timeout: 8000 }))
  const after = await handIds(dani)
  check('mulligan: cambia una carta y conserva las otras dos', swapped && before.slice(1).every((id) => after.includes(id)))
  await ceci.getByRole('button', { name: 'Historial' }).click()
  const mullLog = await within(ceci.waitForFunction(() => /Dani devuelve 1 carta al fondo/.test(document.querySelector('.gt-log')?.textContent ?? ''), null, { timeout: 8000 }))
  const daniHand = await handLabels(dani)
  const ceciHtml = await ceci.content()
  const seen = daniHand.filter((n) => ceciHtml.includes(n))
  check('mulligan: los rivales ven la acción, pero no las cartas', mullLog && daniHand.length === 3 && seen.length === 0, seen.join(', '))
  await ceci.keyboard.press('Escape')

  // ---- Fede (móvil) juega una carta y los tres la ven
  await fede.getByRole('button', { name: 'Robar', exact: true }).tap()
  await fede.waitForFunction(() => document.querySelectorAll('.gt-hand [data-card]').length === 1)
  await fede.locator('.gt-hand [data-card]').first().tap()
  await fede.waitForSelector('.gt-card.sel')
  const selOut = await outOfView(fede, ['Más opciones'])
  check('móvil: con una carta seleccionada, «Más opciones» sigue a la vista', selOut.length === 0, selOut.join(', '))
  await fede.locator('.gt-slot').first().tap({ position: { x: 20, y: 12 } })
  let ffaSynced = true
  for (const p of three) ffaSynced = (await within(p.waitForFunction(() => document.querySelectorAll('.gt-slot [data-card]').length === 1, null, { timeout: 10000 }))) && ffaSynced
  check('todos contra todos: una carta jugada en el móvil aparece en las tres mesas', ffaSynced)
  const header = ['Volver a mis salas', 'Robar', 'Deshacer', 'Historial', 'Más opciones']
  const size = fede.viewportSize()
  const tableOut = []
  for (const w of [size.width, 390, 360, 320]) {
    await fede.setViewportSize({ width: w, height: size.height })
    const out = await outOfView(fede, header)
    if (out.length) tableOut.push(`${w} px: ${out.join(', ')}`)
  }
  await fede.setViewportSize(size)
  check('móvil: la mesa y todos los botones de la cabecera caben, también en pantallas pequeñas', tableOut.length === 0, tableOut.join(' · '))
  await ceci.screenshot({ path: `${SHOTS}/5-mesa-ffa-escritorio.png` })
  await fede.screenshot({ path: `${SHOTS}/5-mesa-ffa-movil.png` })

  // ---- finalizar la partida
  check('finalizar: solo el anfitrión tiene el botón', await (async () => {
    await dani.getByRole('button', { name: 'Más opciones' }).click()
    const n = await dani.getByRole('button', { name: 'Terminar partida' }).count()
    await dani.getByRole('button', { name: 'Más opciones' }).click()
    return n === 0
  })())
  await ceci.getByRole('button', { name: 'Más opciones' }).click()
  await ceci.getByRole('button', { name: 'Terminar partida' }).click()
  let ended = true
  for (const p of three) {
    ended = (await within(p.waitForSelector('text=La partida ha terminado', { timeout: 10000 }))) && ended
    ended = (await p.getByRole('button', { name: 'Robar', exact: true }).count()) === 0 && ended
  }
  check('finalizar: los tres quedan en solo lectura', ended)
  const { error: lateErr } = await clients[1].rpc('game_act', { p_room: ffaId, p_client_action_id: crypto.randomUUID(), p_expected_version: null, p_type: 'draw', p_payload: { count: 1 } })
  check('finalizar: el servidor rechaza acciones posteriores', !!lateErr && !/could not find|schema cache/i.test(lateErr.message), lateErr ? lateErr.message : 'sin error')
  await dani.getByRole('button', { name: 'Historial' }).click()
  check('finalizar: el historial se puede seguir consultando', await within(dani.waitForFunction(() => document.querySelectorAll('.gt-log li').length >= 5, null, { timeout: 8000 })))
  await dani.screenshot({ path: `${SHOTS}/6-partida-terminada.png` })

  check('sin errores de JavaScript en las páginas', errors.length === 0, errors.join(' / '))
  await browser.close()
  const failed = results.filter((r) => !r.ok).length
  console.log(`\n${results.length - failed}/${results.length} comprobaciones superadas`)
})().catch((e) => {
  console.error(e)
  process.exit(1)
})
