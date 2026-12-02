import type { Catalog } from './catalog'
import type { Card, CollectionItem, LangPrice, PriceMode } from './types'

export const langKey = (cm: number, lang: string, foil: boolean) => `${cm}|${lang}|${foil ? 1 : 0}`

export type PriceSource = 'override' | 'lang' | 'low' | 'trend' | 'avg30' | 'none'

export const SOURCE_LABEL: Record<PriceSource, string> = {
  override: 'Precio manual',
  lang: 'Mínimo Cardmarket en tu idioma',
  low: 'Mínimo Cardmarket (todos los idiomas)',
  trend: 'Tendencia Cardmarket',
  avg30: 'Media 30 días Cardmarket',
  none: 'Sin precio',
}

/** ¿La carta solo se vende en foil? (Cardmarket solo tiene precio foil) */
export function foilOnly(cat: Catalog, c: Card) {
  const p = c.cm ? cat.prices.get(c.cm) : undefined
  return !!p && p.low === null && p.trend === null && (p.lowFoil !== null || p.trendFoil !== null)
}

export function marketPrice(cat: Catalog, c: Card, foil: boolean, mode: Exclude<PriceMode, 'langMin'> = 'low'): number | null {
  if (!c.cm) return null
  const p = cat.prices.get(c.cm)
  if (!p) return null
  const pick = (a: number | null, b: number | null) => (a !== null && a > 0 ? a : b !== null && b > 0 ? b : null)
  switch (mode) {
    case 'trend':
      return foil ? pick(p.trendFoil, p.trend) : pick(p.trend, p.trendFoil)
    case 'avg30':
      return foil ? pick(p.avgFoil, p.avg30) : pick(p.avg30, p.avgFoil)
    default:
      return foil ? pick(p.lowFoil, p.low) : pick(p.low, p.lowFoil)
  }
}

export function unitPrice(
  cat: Catalog,
  item: Pick<CollectionItem, 'card_id' | 'foil' | 'lang' | 'price_override'>,
  mode: PriceMode,
  lang: Record<string, LangPrice>,
): { price: number | null; source: PriceSource } {
  if (item.price_override !== null && item.price_override !== undefined) return { price: item.price_override, source: 'override' }
  const c = cat.byId.get(item.card_id)
  if (!c) return { price: null, source: 'none' }
  if (mode === 'langMin' && c.cm) {
    const lp = lang[langKey(c.cm, item.lang, item.foil)]
    if (lp && lp.price !== null) return { price: lp.price, source: 'lang' }
  }
  const m = mode === 'langMin' ? 'low' : mode
  const p = marketPrice(cat, c, item.foil, m)
  return { price: p, source: p === null ? 'none' : m }
}
