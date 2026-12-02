import type { Catalog } from './catalog'
import { normalize } from './catalog'
import type { Card, Deck, DeckCard, DeckZone } from './types'

export const ZONE_ES: Record<DeckZone, string> = {
  main: 'Mazo principal',
  rune: 'Runas',
  battlefield: 'Campos de batalla',
  side: 'Banquillo',
}

export const LIMITS = { main: 40, rune: 12, battlefield: 3, side: 8, copies: 3, signature: 3 }

export interface Issue {
  level: 'error' | 'warn'
  text: string
}

export function zoneFor(c: Card): DeckZone {
  if (c.type === 'Rune') return 'rune'
  if (c.type === 'Battlefield') return 'battlefield'
  return 'main'
}

export function count(deck: Pick<Deck, 'cards'>, zone: DeckZone) {
  return deck.cards.filter((c) => c.zone === zone).reduce((s, c) => s + c.qty, 0)
}

/** Nº de cartas del mazo principal, incluyendo al campeón elegido */
export function mainCount(deck: Pick<Deck, 'cards' | 'champion'>) {
  return count(deck, 'main') + (deck.champion ? 1 : 0)
}

export function validate(cat: Catalog, deck: Pick<Deck, 'cards' | 'legend' | 'champion'>): Issue[] {
  const issues: Issue[] = []
  const legend = deck.legend ? cat.byId.get(deck.legend) : undefined
  const champion = deck.champion ? cat.byId.get(deck.champion) : undefined
  if (!legend) issues.push({ level: 'error', text: 'Elige una leyenda' })
  if (!champion) issues.push({ level: 'error', text: 'Elige un campeón (unidad campeona de tu leyenda)' })

  const legendTags = new Set(legend?.tags ?? [])
  const identity = new Set(legend?.domains ?? [])
  if (legend && champion) {
    if (champion.supertype !== 'Champion') issues.push({ level: 'error', text: `${champion.name} no es una unidad campeona` })
    else if (!(champion.tags ?? []).some((t) => legendTags.has(t)))
      issues.push({ level: 'error', text: `${champion.name} no comparte campeón con la leyenda ${legend.name}` })
  }

  const main = mainCount(deck)
  if (main < LIMITS.main) issues.push({ level: 'error', text: `El mazo principal tiene ${main}/${LIMITS.main} cartas (incluido el campeón)` })
  const runes = count(deck, 'rune')
  if (runes !== LIMITS.rune) issues.push({ level: 'error', text: `Necesitas exactamente ${LIMITS.rune} runas (tienes ${runes})` })
  const bfs = deck.cards.filter((c) => c.zone === 'battlefield')
  const bfCount = bfs.reduce((s, c) => s + c.qty, 0)
  if (bfCount !== LIMITS.battlefield) issues.push({ level: 'error', text: `Necesitas ${LIMITS.battlefield} campos de batalla (tienes ${bfCount})` })
  const side = count(deck, 'side')
  if (side > LIMITS.side) issues.push({ level: 'warn', text: `El banquillo tiene ${side} cartas (máximo ${LIMITS.side})` })

  // copias por nombre (todas las ediciones cuentan juntas)
  const byName = new Map<string, number>()
  const bfNames = new Map<string, number>()
  let signatures = 0
  const add = (dc: DeckCard | { card_id: string; qty: number; zone: DeckZone }) => {
    const c = cat.byId.get(dc.card_id)
    if (!c) return
    if (dc.zone === 'battlefield') bfNames.set(c.name, (bfNames.get(c.name) ?? 0) + dc.qty)
    else if (dc.zone !== 'rune') byName.set(c.name, (byName.get(c.name) ?? 0) + dc.qty)
    if (c.supertype === 'Signature' && dc.zone !== 'side') signatures += dc.qty
    if (legend && dc.zone !== 'side') {
      const off = (c.domains ?? []).filter((d) => !identity.has(d))
      if (off.length) issues.push({ level: 'error', text: `${c.name} es de ${off.join('/')}, fuera de la identidad de tu leyenda` })
      if (c.supertype === 'Signature' && !(c.tags ?? []).some((t) => legendTags.has(t)))
        issues.push({ level: 'error', text: `${c.name} es una carta Signature de otro campeón` })
    }
    if (c.type === 'Legend') issues.push({ level: 'error', text: `${c.name} es una leyenda: ponla como leyenda del mazo` })
    if (c.supertype === 'Token') issues.push({ level: 'error', text: `${c.name} es un token y no puede ir en el mazo` })
  }
  deck.cards.forEach(add)
  if (champion) add({ card_id: champion.id, qty: 1, zone: 'main' })
  for (const [name, n] of byName) if (n > LIMITS.copies) issues.push({ level: 'error', text: `${n} copias de ${name} (máximo ${LIMITS.copies})` })
  for (const [name, n] of bfNames) if (n > 1) issues.push({ level: 'error', text: `Campo de batalla repetido: ${name}` })
  if (signatures > LIMITS.signature) issues.push({ level: 'error', text: `${signatures} cartas Signature (máximo ${LIMITS.signature})` })
  return dedupe(issues)
}

function dedupe(issues: Issue[]) {
  const seen = new Set<string>()
  return issues.filter((i) => (seen.has(i.text) ? false : (seen.add(i.text), true)))
}

// ------------------------------------------------------------ texto

export function exportText(cat: Catalog, deck: Deck) {
  const name = (id: string) => cat.byId.get(id)?.name ?? id
  const lines: string[] = []
  if (deck.legend) lines.push('Legend:', `1 ${name(deck.legend)}`, '')
  if (deck.champion) lines.push('Champion:', `1 ${name(deck.champion)}`, '')
  const section = (zone: DeckZone, title: string) => {
    const cs = mergeByName(cat, deck.cards.filter((c) => c.zone === zone))
    if (!cs.length) return
    lines.push(`${title}:`, ...cs.map(([n, q]) => `${q} ${n}`), '')
  }
  section('main', 'MainDeck')
  section('battlefield', 'Battlefields')
  section('rune', 'Runes')
  section('side', 'Sideboard')
  return lines.join('\n').trim()
}

function mergeByName(cat: Catalog, cards: DeckCard[]): [string, number][] {
  const m = new Map<string, number>()
  for (const c of cards) {
    const n = cat.byId.get(c.card_id)?.name ?? c.card_id
    m.set(n, (m.get(n) ?? 0) + c.qty)
  }
  return [...m.entries()]
}

/** Elige la impresión "base" de una carta por nombre (la de expansión, sin variante). */
export function basePrinting(cat: Catalog, name: string): Card | undefined {
  const k = normalize(name)
  const all = cat.cards.filter((c) => normalize(c.name) === k)
  if (!all.length) return undefined
  const kindRank = (c: Card) => ({ main: 0, special: 1, promo: 2 })[cat.setByCode.get(c.set)?.kind ?? 'promo']
  return all.sort((a, b) => kindRank(a) - kindRank(b) || (a.variant ? 1 : 0) - (b.variant ? 1 : 0) || (a.approx ? 1 : 0) - (b.approx ? 1 : 0))[0]
}

export interface ImportResult {
  legend: string | null
  champion: string | null
  cards: DeckCard[]
  unknown: string[]
}

export function importText(cat: Catalog, text: string): ImportResult {
  const res: ImportResult = { legend: null, champion: null, cards: [], unknown: [] }
  let section: 'legend' | 'champion' | DeckZone | null = null
  const headers: Record<string, 'legend' | 'champion' | DeckZone> = {
    legend: 'legend', leyenda: 'legend',
    champion: 'champion', campeon: 'champion', 'chosen champion': 'champion',
    maindeck: 'main', main: 'main', 'main deck': 'main', mazo: 'main', deck: 'main',
    battlefields: 'battlefield', battlefield: 'battlefield', 'campos de batalla': 'battlefield',
    runes: 'rune', rune: 'rune', runas: 'rune', 'rune deck': 'rune',
    sideboard: 'side', side: 'side', banquillo: 'side',
  }
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim()
    if (!line || line.startsWith('//') || line.startsWith('#')) continue
    const h = normalize(line.replace(/:$/, '').replace(/\(\d+\)$/, ''))
    if (line.endsWith(':') || headers[h]) {
      if (headers[h]) {
        section = headers[h]
        continue
      }
    }
    const m = line.match(/^(\d+)\s*x?\s+(.+)$/i)
    const qty = m ? Number(m[1]) : 1
    const nm = (m ? m[2] : line).replace(/\s*\([A-Z0-9]+\)\s*\d*$/i, '').replace(/\s+-\s+/, ', ').trim()
    const card = basePrinting(cat, nm)
    if (!card) {
      res.unknown.push(nm)
      continue
    }
    const zone: 'legend' | 'champion' | DeckZone =
      card.type === 'Legend' ? 'legend' : section === 'champion' ? 'champion' : section && section !== 'legend' ? section : zoneFor(card)
    if (zone === 'legend') res.legend = card.id
    else if (zone === 'champion') res.champion = card.id
    else {
      const ex = res.cards.find((c) => c.card_id === card.id && c.zone === zone)
      if (ex) ex.qty += qty
      else res.cards.push({ card_id: card.id, qty, zone })
    }
  }
  // si no venía campeón explícito, toma una copia de la unidad campeona de la leyenda
  if (res.legend && !res.champion) {
    const tags = new Set(cat.byId.get(res.legend)?.tags ?? [])
    const ch = res.cards.find((dc) => {
      const c = cat.byId.get(dc.card_id)
      return dc.zone === 'main' && c?.supertype === 'Champion' && (c.tags ?? []).some((t) => tags.has(t))
    })
    if (ch) {
      res.champion = ch.card_id
      ch.qty -= 1
      if (!ch.qty) res.cards = res.cards.filter((c) => c !== ch)
    }
  }
  return res
}
