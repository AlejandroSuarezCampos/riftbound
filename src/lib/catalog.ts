import type { Card, CardSet, PriceRow } from './types'

export interface Catalog {
  sets: CardSet[]
  cards: Card[]
  byId: Map<string, Card>
  setByCode: Map<string, CardSet>
  prices: Map<number, PriceRow>
  pricesUpdatedAt: string
  generatedAt: string
}

const base = import.meta.env.BASE_URL

export async function loadCatalog(): Promise<Catalog> {
  const [c, p] = await Promise.all([
    fetch(`${base}data/cards.json`).then((r) => r.json()),
    fetch(`${base}data/prices.json`).then((r) => r.json()),
  ])
  const prices = new Map<number, PriceRow>()
  const fields: (keyof PriceRow)[] = p.fields
  for (const [id, arr] of Object.entries(p.p as Record<string, (number | null)[]>)) {
    const row = {} as PriceRow
    fields.forEach((f, i) => (row[f] = arr[i] ?? null))
    prices.set(Number(id), row)
  }
  const cards: Card[] = c.cards
  return {
    sets: c.sets,
    cards,
    byId: new Map(cards.map((x) => [x.id, x])),
    setByCode: new Map((c.sets as CardSet[]).map((s) => [s.code, s])),
    prices,
    pricesUpdatedAt: p.updatedAt,
    generatedAt: c.generatedAt,
  }
}

export const normalize = (s: string) =>
  s
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()

export function cardLabel(c: Card) {
  return c.variant ? `${c.name} (${c.variant})` : c.name
}

/** Imagen pequeña para rejillas */
export function thumb(c: Card) {
  if (!c.img) return undefined
  if (c.img.includes('tcgplayer-cdn')) return c.img.replace('_in_1000x1000', '_400w')
  if (c.img.includes('cmsassets.rgpub.io')) return c.img + (c.img.includes('?') ? '&' : '?') + 'w=360&auto=format'
  return c.img
}

export function cardmarketUrl(c: Card) {
  return `https://www.cardmarket.com/es/Riftbound/Products/Search?searchString=${encodeURIComponent(c.name)}`
}

export function tcgplayerUrl(c: Card) {
  return c.tcg ? `https://www.tcgplayer.com/product/${c.tcg}` : undefined
}

export function sortByNumber(a: Card, b: Card) {
  return (a.num ?? 'zzz').localeCompare(b.num ?? 'zzz', undefined, { numeric: true }) || a.name.localeCompare(b.name)
}
