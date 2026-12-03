import type { TableLayout, ZoneLayout } from '../table/layout'

/**
 * Disposición de la mesa para Riftbound. Solo coloca zonas: no aplica ninguna regla del juego
 * (tamaño de mano, mulligan, costes, combate, puntuación o turnos los gestionan los jugadores).
 * Debe coincidir con las zonas de game_zone_defs ('riftbound') en la migración.
 */
const Z = (zone: string, label: string, kind: ZoneLayout['kind'], extra: Partial<ZoneLayout> = {}): ZoneLayout => ({ zone, label, kind, ...extra })

const rows: ZoneLayout[][] = [
  [
    Z('legend', 'Leyenda', 'single'),
    Z('champion', 'Campeón', 'single'),
    Z('base', 'Base', 'row', { grow: true }),
    Z('deck', 'Mazo', 'pile', { ordered: true }),
    Z('trash', 'Descarte', 'pile'),
  ],
  [
    Z('rune_deck', 'Mazo de runas', 'pile', { ordered: true }),
    Z('runes', 'Runas', 'row', { grow: true }),
    Z('aux', 'Auxiliar', 'row'),
    Z('banish', 'Exilio', 'pile'),
    Z('battlefields', 'Reserva', 'pile', { private: true }),
    Z('side', 'Banquillo', 'pile', { private: true }),
  ],
]

const all = [...rows.flat(), Z('hand', 'Mano', 'row', { private: true }), Z('field', 'Campo de batalla', 'row')]

export const RIFTBOUND_LAYOUT: TableLayout = {
  rows,
  hand: 'hand',
  shared: { zone: 'field', label: 'Campo de batalla' },
  drawPile: 'deck',
  zones: Object.fromEntries(all.map((z) => [z.zone, z])),
  moveTargets: [
    { zone: 'hand', label: 'Mano' },
    { zone: 'base', label: 'Base' },
    { zone: 'base', label: 'Base boca abajo', face: 'down' },
    { zone: 'runes', label: 'Runas' },
    { zone: 'trash', label: 'Descarte' },
    { zone: 'banish', label: 'Exilio' },
    { zone: 'aux', label: 'Zona auxiliar' },
    { zone: 'deck', label: 'Arriba del mazo', position: 'top' },
    { zone: 'deck', label: 'Fondo del mazo', position: 'bottom' },
    { zone: 'rune_deck', label: 'Fondo del mazo de runas', position: 'bottom' },
    { zone: 'legend', label: 'Leyenda' },
    { zone: 'champion', label: 'Campeón' },
    { zone: 'battlefields', label: 'Reserva de campos' },
    { zone: 'side', label: 'Banquillo' },
  ],
}

export const LAYOUTS: Record<string, TableLayout> = { riftbound: RIFTBOUND_LAYOUT }
