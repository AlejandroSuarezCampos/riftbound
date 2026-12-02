import type { Condition } from './types'

export const LANGUAGES: { code: string; name: string; flag: string }[] = [
  { code: 'en', name: 'Inglés', flag: 'EN' },
  { code: 'es', name: 'Español', flag: 'ES' },
  { code: 'fr', name: 'Francés', flag: 'FR' },
  { code: 'de', name: 'Alemán', flag: 'DE' },
  { code: 'it', name: 'Italiano', flag: 'IT' },
  { code: 'pt', name: 'Portugués', flag: 'PT' },
  { code: 'zh', name: 'Chino simplificado', flag: 'ZH' },
  { code: 'zh-tw', name: 'Chino tradicional', flag: 'TW' },
  { code: 'ja', name: 'Japonés', flag: 'JA' },
  { code: 'ko', name: 'Coreano', flag: 'KO' },
]
export const langName = (c: string) => LANGUAGES.find((l) => l.code === c)?.name ?? c
export const langFlag = (c: string) => LANGUAGES.find((l) => l.code === c)?.flag ?? c.toUpperCase()

export const CONDITIONS: { code: Condition; name: string }[] = [
  { code: 'MT', name: 'Mint' },
  { code: 'NM', name: 'Near Mint' },
  { code: 'EX', name: 'Excellent' },
  { code: 'GD', name: 'Good' },
  { code: 'LP', name: 'Light Played' },
  { code: 'PL', name: 'Played' },
  { code: 'PO', name: 'Poor' },
]

export const DOMAINS = ['Fury', 'Calm', 'Mind', 'Body', 'Chaos', 'Order'] as const
export const DOMAIN_ES: Record<string, string> = {
  Fury: 'Furia',
  Calm: 'Calma',
  Mind: 'Mente',
  Body: 'Cuerpo',
  Chaos: 'Caos',
  Order: 'Orden',
}
export const DOMAIN_COLOR: Record<string, string> = {
  Fury: '#e5484d',
  Calm: '#30a46c',
  Mind: '#3e63dd',
  Body: '#f76b15',
  Chaos: '#8e4ec6',
  Order: '#d6a40b',
}

export const TYPES = ['Legend', 'Unit', 'Spell', 'Gear', 'Battlefield', 'Rune'] as const
export const TYPE_ES: Record<string, string> = {
  Legend: 'Leyenda',
  Unit: 'Unidad',
  Spell: 'Hechizo',
  Gear: 'Equipo',
  Battlefield: 'Campo de batalla',
  Rune: 'Runa',
}
export const RARITIES = ['Common', 'Uncommon', 'Rare', 'Epic', 'Showcase', 'Promo'] as const
export const RARITY_ES: Record<string, string> = {
  Common: 'Común',
  Uncommon: 'Infrecuente',
  Rare: 'Rara',
  Epic: 'Épica',
  Showcase: 'Showcase',
  Promo: 'Promo',
}
export const SET_KIND_ES = { main: 'Expansiones', special: 'Productos especiales', promo: 'Promos y eventos' }

export const eur = (n: number | null | undefined) =>
  n === null || n === undefined
    ? '—'
    : n.toLocaleString('es-ES', { style: 'currency', currency: 'EUR', minimumFractionDigits: 2 })
