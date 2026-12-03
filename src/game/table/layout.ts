/**
 * Descripción genérica de la disposición de una mesa. Cada juego (src/game/<juego>) aporta la suya;
 * los componentes de src/game/table solo saben pintar zonas de estos tipos.
 *
 * Importante: la visibilidad real de cada zona la decide el servidor (game_zone_defs). Aquí solo
 * hay etiquetas y colocación en pantalla.
 */
export type ZoneKind = 'pile' | 'row' | 'single'

export interface ZoneLayout {
  zone: string
  label: string
  kind: ZoneKind
  /** ocupa el espacio sobrante de la fila */
  grow?: boolean
  /** pila ordenada y oculta (mazo): permite robar, barajar, mirar */
  ordered?: boolean
  /** zona privada del dueño (mano, banquillo…): los demás solo ven el número */
  private?: boolean
}

export interface MoveTarget {
  zone: string
  label: string
  position?: 'top' | 'bottom'
  face?: 'up' | 'down'
}

export interface TableLayout {
  /** filas de cada jugador, de la más cercana al centro a la más lejana */
  rows: ZoneLayout[][]
  hand: string
  /** zona compartida del centro (con huecos numerados) */
  shared: { zone: string; label: string }
  /** pila de la que se roba por defecto */
  drawPile: string
  zones: Record<string, ZoneLayout>
  moveTargets: MoveTarget[]
}
