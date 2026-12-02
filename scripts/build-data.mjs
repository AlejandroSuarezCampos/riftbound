#!/usr/bin/env node
// Builds public/data/cards.json and public/data/prices.json.
//
// Sources:
//  - Cardmarket public product catalog + price guide (game 22 = Riftbound).
//    Cardmarket is the source of truth for "every card that exists", promos included
//    (Nexus Night, bundles, Prize Wall, Project K, events...), and for prices in EUR.
//  - TCGplayer catalog via tcgcsv.com: card number, rarity, type, domain, costs, text, image.
//  - Riftcodex: high resolution official images when available.
//
// Usage: node scripts/build-data.mjs            (download everything)
//        node scripts/build-data.mjs --prices   (only refresh prices.json)

import { mkdir, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import path from 'node:path'

const OUT = path.resolve(import.meta.dirname, '..', 'public', 'data')
const CM = 'https://downloads.s3.cardmarket.com/productCatalog'
const TCG = 'https://tcgcsv.com/tcgplayer/89'
const RC = 'https://api.riftcodex.com'
const onlyPrices = process.argv.includes('--prices')

async function getJson(url, tries = 4) {
  for (let i = 0; i < tries; i++) {
    try {
      const r = await fetch(url, { headers: { 'user-agent': 'riftbound-vault-data/1.0' } })
      if (!r.ok) throw new Error(`${r.status} ${url}`)
      return await r.json()
    } catch (e) {
      if (i === tries - 1) throw e
      await new Promise((res) => setTimeout(res, 1500 * (i + 1)))
    }
  }
}

// ---------- Sets ----------
// Cardmarket expansions → our set definitions. `tcg` = TCGplayer groups used to enrich,
// `den` = preferred collector-number denominator (which main set the promo reprints).
const SETS = {
  6286: { code: 'OGN', name: 'Origins', kind: 'main', release: '2025-10-31', tcg: [24344], den: '298' },
  6289: { code: 'OGS', name: 'Origins: Proving Grounds', kind: 'special', release: '2025-10-31', tcg: [24439], den: '024' },
  6322: { code: 'OGNP', name: 'Origins Promos', kind: 'promo', release: '2025-10-31', note: 'Nexus Night, Arcane Box Set, Worlds Bundle 2025, jueces', tcg: [24528, 24343, 24502, 24552], den: '298' },
  6399: { code: 'SFD', name: 'Spiritforged', kind: 'main', release: '2026-02-13', tcg: [24519], den: '221' },
  6480: { code: 'PJK', name: 'Project K Promos', kind: 'promo', release: '2026-02-01', note: 'Promos Project K', tcg: [24528, 24343], den: '298' },
  6483: { code: 'SFDP', name: 'Spiritforged Promos', kind: 'promo', release: '2026-02-13', note: 'Nexus Night, Lunar Revel Bundle, Prize Wall', tcg: [24528, 24343, 24552], den: '221' },
  6491: { code: 'UNL', name: 'Unleashed', kind: 'main', release: '2026-05-08', tcg: [24560], den: '219' },
  6567: { code: 'UNLP', name: 'Unleashed Promos', kind: 'promo', release: '2026-05-08', note: 'Nexus Night, Prize Wall Rune Bundle', tcg: [24528, 24343, 24552], den: '219' },
  6587: { code: 'VEN', name: 'Vendetta', kind: 'main', release: '2026-07-31', tcg: [24698], den: '166' },
  6588: { code: 'VENP', name: 'Vendetta Promos', kind: 'promo', release: '2026-07-31', note: 'Nexus Night, Gift of the Rift Bundle', tcg: [24528, 24343, 24901], den: '166' },
  6659: { code: 'RAD', name: 'Radiance', kind: 'main', release: '2026-10-23', tcg: [24819], den: '167' },
  6681: { code: 'SGN', name: 'Secret Garden', kind: 'special', release: '2025-07-30', note: 'Secret Garden Box Set', tcg: [24797] },
  6705: { code: 'T1', name: 'T1 Worlds 2025 Champion', kind: 'special', release: '2026-08-01', note: 'Signature Edition y Player Bundle', tcg: [24861] },
  6921: { code: 'RADP', name: 'Radiance Promos', kind: 'promo', release: '2026-10-23', note: 'Nexus Night', tcg: [24528, 24343], den: '167' },
  6938: { code: 'KDA', name: 'K/DA Couture Collection', kind: 'special', release: '2026-11-11', tcg: [24943] },
  6947: { code: 'LGC', name: 'Legacy', kind: 'main', release: '2027-01-29', tcg: [24832] },
  6959: { code: 'W26', name: 'Worlds Bundle 2026', kind: 'special', release: '2026-11-01', tcg: [] },
  6995: { code: 'TOK', name: 'Tokens', kind: 'special', release: '2026-11-15', tcg: [] },
}
// TCGplayer groups whose leftovers (not on Cardmarket) become their own sets
const TCG_ONLY_SETS = {
  24343: { code: 'PR', name: 'Promotional Cards (TCGplayer)', kind: 'promo' },
  24528: { code: 'OPP', name: 'Organized Play Promos (TCGplayer)', kind: 'promo' },
  24552: { code: 'JDG', name: 'Judge Promos', kind: 'promo' },
  24502: { code: 'RWB', name: 'Worlds Bundle 2025', kind: 'special' },
  24901: { code: 'GRFT', name: 'Gift of the Rift Bundle', kind: 'special' },
}

const PROMO_GROUPS = new Set([24528, 24343, 24552])

const norm = (s) =>
  s
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/\([^)]*\)/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()

function stripHtml(s) {
  return (s || '')
    .replace(/\r/g, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/\n{2,}/g, '\n')
    .trim()
}

const VARIANT_RANK = (v) => {
  if (!v) return 0
  if (/alternate art/i.test(v)) return 1
  if (/overnumbered/i.test(v)) return 2
  if (/signature/i.test(v)) return 3
  if (/metal/i.test(v)) return 4
  return 5
}

function parseTcg(p) {
  const e = Object.fromEntries(p.extendedData.map((x) => [x.name, x.value]))
  if (!e.Number) return null
  const suffixes = [...p.name.matchAll(/\(([^)]*)\)/g)].map((m) => m[1])
  const typeParts = (e['Card Type'] || '').split(';').filter(Boolean)
  let type = typeParts.find((t) => t !== 'Token') || typeParts[0] || ''
  let supertype = ''
  if (/^Signature /.test(type)) {
    supertype = 'Signature'
    type = type.replace('Signature ', '')
  }
  if (/^Champion /.test(type)) {
    supertype = 'Champion'
    type = type.replace('Champion ', '')
  }
  if (typeParts.includes('Token')) supertype = 'Token'
  const num = (x) => (x === undefined || x === '' ? null : Number(x))
  const domains = (e.Domain || '').split(';').filter((d) => d && d !== 'None')
  return {
    tcg: p.productId,
    group: p.groupId,
    baseName: p.name.replace(/\s*\([^)]*\)/g, '').trim(),
    key: norm(p.name),
    variant: suffixes.join(' · '),
    num: e.Number,
    den: (e.Number.split('/')[1] || '').trim(),
    rarity: e.Rarity && e.Rarity !== 'None' ? e.Rarity : '',
    type,
    supertype,
    domains,
    energy: num(e['Energy Cost']),
    power: num(e['Power Cost']),
    might: num(e.Might),
    tags: (e.Tag || '').split(';').filter(Boolean),
    text: stripHtml(e.Description),
    flavor: stripHtml(e['Flavor Text']),
  }
}

async function buildPrices() {
  const pg = await getJson(`${CM}/priceGuide/price_guide_22.json`)
  const p = {}
  const r2 = (x) => (x === null || x === undefined ? null : Math.round(x * 100) / 100)
  for (const g of pg.priceGuides) {
    p[g.idProduct] = [
      r2(g.low),
      r2(g.trend),
      r2(g.avg),
      r2(g.avg7),
      r2(g.avg30),
      r2(g['low-foil']),
      r2(g['trend-foil']),
      r2(g['avg-foil']),
    ]
  }
  const out = { updatedAt: pg.createdAt, fields: ['low', 'trend', 'avg', 'avg7', 'avg30', 'lowFoil', 'trendFoil', 'avgFoil'], p }
  await writeFile(path.join(OUT, 'prices.json'), JSON.stringify(out))
  console.log(`prices.json: ${Object.keys(p).length} productos (${pg.createdAt})`)
}

async function buildCards() {
  const [singles, nonSingles, groupsRes] = await Promise.all([
    getJson(`${CM}/productList/products_singles_22.json`),
    getJson(`${CM}/productList/products_nonsingles_22.json`),
    getJson(`${TCG}/groups`),
  ])

  // TCGplayer products
  const tcgCards = []
  for (const g of groupsRes.results) {
    const res = await getJson(`${TCG}/${g.groupId}/products`)
    for (const p of res.results) {
      const c = parseTcg(p)
      if (c) tcgCards.push(c)
    }
  }
  console.log(`TCGplayer: ${tcgCards.length} cartas en ${groupsRes.results.length} grupos`)

  // Riftcodex images by tcgplayer id (best effort)
  const rcImg = {}
  const rcByKey = {}
  try {
    let page = 1
    let pages = 1
    do {
      const d = await getJson(`${RC}/cards?size=100&page=${page}`)
      pages = d.pages
      for (const c of d.items) {
        if (c.tcgplayer_id && c.media?.image_url) rcImg[c.tcgplayer_id] = c.media.image_url
        const k = norm(c.name.replace(' - ', ', '))
        if (!rcByKey[k]) rcByKey[k] = c
      }
      page++
    } while (page <= pages)
    console.log(`Riftcodex: ${Object.keys(rcImg).length} imágenes`)
  } catch (e) {
    console.warn('Riftcodex no disponible, se usan imágenes de TCGplayer', e.message)
  }

  const tcgByKey = {}
  for (const c of tcgCards) (tcgByKey[c.key] ||= []).push(c)
  const used = new Set()

  // Unknown future expansions get a generic set from the non-singles names
  const nsByExp = {}
  for (const n of nonSingles.products) (nsByExp[n.idExpansion] ||= []).push(n.name)
  const setDefs = { ...SETS }
  for (const s of singles.products) {
    if (!setDefs[s.idExpansion]) {
      const guess = (nsByExp[s.idExpansion] || [])[0] || `Expansión ${s.idExpansion}`
      setDefs[s.idExpansion] = {
        code: `X${s.idExpansion}`,
        name: guess.replace(/ (Booster Box|Booster|Bundle|Box Set|Display)$/i, ''),
        kind: 'special',
        release: s.dateAdded.slice(0, 10),
        tcg: [],
      }
    }
  }

  // Group Cardmarket products per expansion + name
  const groups = {}
  for (const s of singles.products) {
    const k = `${s.idExpansion}|${norm(s.name)}`
    ;(groups[k] ||= []).push(s)
  }

  const cards = []
  for (const [k, prods] of Object.entries(groups)) {
    const [expStr, key] = k.split('|')
    const exp = Number(expStr)
    const set = setDefs[exp]
    prods.sort((a, b) => a.idProduct - b.idProduct)
    const tcgSet = new Set(set.tcg)
    const all = tcgByKey[key] || []
    let cands = all.filter((c) => tcgSet.has(c.group) && !used.has(c.tcg))
    if (set.kind !== 'promo' && cands.length < prods.length && set.den) {
      // Cardmarket lists some event promos (Metal, Prize Wall, Best Of...) inside the main set
      const extra = all
        .filter((c) => PROMO_GROUPS.has(c.group) && c.den === set.den && !used.has(c.tcg))
        .sort((a, b) => VARIANT_RANK(a.variant) - VARIANT_RANK(b.variant) || a.tcg - b.tcg)
      cands.sort((a, b) => VARIANT_RANK(a.variant) - VARIANT_RANK(b.variant) || a.num.localeCompare(b.num) || a.tcg - b.tcg)
      cands = [...cands, ...extra]
    } else if (set.kind === 'promo') {
      cands.sort((a, b) => (a.den === set.den ? 0 : 1) - (b.den === set.den ? 0 : 1) || a.tcg - b.tcg)
    } else {
      cands.sort((a, b) => VARIANT_RANK(a.variant) - VARIANT_RANK(b.variant) || a.num.localeCompare(b.num) || a.tcg - b.tcg)
    }
    prods.forEach((p, i) => {
      let m = cands[i]
      let exact = !!m
      if (m) used.add(m.tcg)
      if (!m) {
        // details from any printing of the same card
        m = all.slice().sort((a, b) => VARIANT_RANK(a.variant) - VARIANT_RANK(b.variant))[0]
        exact = false
      }
      const rc = rcByKey[key]
      const variant = exact ? m.variant : prods.length > 1 ? `Versión ${i + 1}` : ''
      cards.push(makeCard({ id: `cm${p.idProduct}`, cm: p.idProduct, name: p.name, set, m, exact, variant, rc, metacard: p.idMetacard, rcImg }))
    })
  }

  // TCGplayer cards that Cardmarket does not list → still part of the catalogue
  const tcgGroupSet = {}
  for (const [, s] of Object.entries(setDefs)) for (const g of s.tcg) if (!tcgGroupSet[g] && s.kind !== 'promo') tcgGroupSet[g] = s
  let extra = 0
  for (const c of tcgCards) {
    if (used.has(c.tcg)) continue
    const set = tcgGroupSet[c.group] || TCG_ONLY_SETS[c.group]
    if (!set) continue
    extra++
    cards.push(makeCard({ id: `tcg${c.tcg}`, cm: null, name: c.baseName, set, m: c, exact: true, variant: c.variant, rc: rcByKey[c.key], metacard: null, rcImg }))
  }
  console.log(`Cartas solo en TCGplayer añadidas: ${extra}`)

  const allSets = [...Object.values(setDefs), ...Object.values(TCG_ONLY_SETS)]
  const setsOut = []
  const seen = new Set()
  for (const s of allSets) {
    if (seen.has(s.code)) continue
    if (!cards.some((c) => c.set === s.code)) continue
    seen.add(s.code)
    setsOut.push({ code: s.code, name: s.name, kind: s.kind, release: s.release || '', note: s.note || '' })
  }
  const kindOrder = { main: 0, special: 1, promo: 2 }
  setsOut.sort((a, b) => kindOrder[a.kind] - kindOrder[b.kind] || a.release.localeCompare(b.release))
  const setIdx = Object.fromEntries(setsOut.map((s, i) => [s.code, i]))
  cards.sort((a, b) => setIdx[a.set] - setIdx[b.set] || (a.num || 'zzz').localeCompare(b.num || 'zzz') || a.name.localeCompare(b.name) || a.id.localeCompare(b.id))

  const out = { version: 1, generatedAt: new Date().toISOString(), sets: setsOut, cards }
  await writeFile(path.join(OUT, 'cards.json'), JSON.stringify(out))
  console.log(`cards.json: ${cards.length} cartas, ${setsOut.length} colecciones`)
}

function makeCard({ id, cm, name, set, m, exact, variant, rc, metacard, rcImg }) {
  const c = {
    id,
    cm,
    tcg: exact && m ? m.tcg : null,
    name,
    variant,
    set: set.code,
    num: exact && m ? m.num : '',
    rarity: (exact && m?.rarity) || (set.kind === 'promo' ? 'Promo' : ''),
    type: m?.type || rc?.classification?.type || '',
    supertype: m?.supertype || '',
    domains: m?.domains || rc?.classification?.domain || [],
    energy: m?.energy ?? null,
    power: m?.power ?? null,
    might: m?.might ?? null,
    tags: m?.tags || rc?.tags || [],
    text: m?.text || rc?.text?.plain || '',
    flavor: m?.flavor || '',
    meta: metacard,
  }
  // image: riftcodex hi-res (by tcg id) > tcgplayer > riftcodex by name
  if (m && rcImg[String(m.tcg)]) c.img = rcImg[String(m.tcg)]
  else if (m) c.img = `https://tcgplayer-cdn.tcgplayer.com/product/${m.tcg}_in_1000x1000.jpg`
  else if (rc?.media?.image_url) c.img = rc.media.image_url
  if (m && !exact) c.approx = true
  for (const k of Object.keys(c)) if (c[k] === '' || c[k] === null || (Array.isArray(c[k]) && !c[k].length)) delete c[k]
  return c
}

await mkdir(OUT, { recursive: true })
await buildPrices()
if (!onlyPrices || !existsSync(path.join(OUT, 'cards.json'))) await buildCards()
