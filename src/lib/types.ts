export type SetKind = 'main' | 'special' | 'promo'

export interface CardSet {
  code: string
  name: string
  kind: SetKind
  release: string
  note: string
}

export interface Card {
  id: string
  cm?: number
  tcg?: number
  name: string
  variant?: string
  set: string
  num?: string
  rarity?: string
  type?: string
  supertype?: string
  domains?: string[]
  energy?: number
  power?: number
  might?: number
  tags?: string[]
  text?: string
  flavor?: string
  img?: string
  approx?: boolean
  meta?: number
}

export interface PriceRow {
  low: number | null
  trend: number | null
  avg: number | null
  avg7: number | null
  avg30: number | null
  lowFoil: number | null
  trendFoil: number | null
  avgFoil: number | null
}

export type Condition = 'MT' | 'NM' | 'EX' | 'GD' | 'LP' | 'PL' | 'PO'

export interface CollectionItem {
  id: string
  card_id: string
  qty: number
  foil: boolean
  lang: string
  condition: Condition
  location: string
  notes: string
  purchase_price: number | null
  price_override: number | null
  created_at: string
  updated_at: string
}

export type NewCollectionItem = Omit<CollectionItem, 'id' | 'created_at' | 'updated_at'>

export type DeckZone = 'main' | 'rune' | 'battlefield' | 'side'

export interface DeckCard {
  card_id: string
  qty: number
  zone: DeckZone
}

export interface Deck {
  id: string
  name: string
  description: string
  legend: string | null
  champion: string | null
  cards: DeckCard[]
  created_at: string
  updated_at: string
}

export interface ValueSnapshot {
  day: string
  value: number
  cards: number
}

export type PriceMode = 'langMin' | 'low' | 'trend' | 'avg30'

export interface UserSettings {
  priceMode: PriceMode
  defaultLang: string
  defaultCondition: Condition
  theme: 'system' | 'light' | 'dark'
  style: 'wrapped' | 'minimal'
}

export interface LangPrice {
  price: number | null
  offers: number
  fetched_at: string
}
