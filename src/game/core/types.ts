/**
 * Tipos del núcleo de mesas: genéricos, sin nada específico de Riftbound.
 * Reflejan exactamente lo que devuelven las funciones RPC (supabase/migrations/*_play.sql).
 */

export type GameMode = '1v1' | 'ffa' | '2v2'
export type RoomStatus = 'lobby' | 'playing' | 'finished' | 'closed'
export type PlayerStatus = 'active' | 'left' | 'kicked'

export interface PlayerInfo {
  user_id: string
  name: string
  seat: number | null
  team: number | null
  status: PlayerStatus
  ready: boolean
  has_deck: boolean
  counters: Record<string, number>
  is_host: boolean
}

export interface RoomInfo {
  id: string
  code: string
  host_id: string
  game_kind: string
  mode: GameMode
  max_players: number
  field_slots: number
  status: RoomStatus
  version: number
  lobby_version: number
  created_at: string
  started_at: string | null
  players: PlayerInfo[]
  my_deck: string | null
  start_problem: string | null
}

export interface MyRoom {
  id: string
  code: string
  mode: GameMode
  status: RoomStatus
  max_players: number
  is_host: boolean
  players: number
  last_activity_at: string
}

/**
 * Carta tal como la ve este jugador. `c` (la carta del catálogo) solo existe si el jugador tiene
 * derecho a conocerla. Las cartas ocultas de zonas privadas ni siquiera llegan.
 */
export interface CardView {
  id: string
  c?: string
  own: string
  p: number
  s: number
  f: boolean
  /** la conoces aunque esté boca abajo (p. ej. tu carta boca abajo o una revelada a ti) */
  k?: boolean
  t?: boolean
  a?: string
  n?: Record<string, number>
}

export interface ZoneView {
  /** dueño de la zona; null en zonas compartidas */
  o: string | null
  z: string
  /** total de cartas, incluidas las que no puedes ver */
  n: number
  cards: CardView[]
}

export interface LogEntry {
  v: number
  actor: string
  type: string
  summary: Record<string, any>
  reversible: boolean
  undone?: boolean
  undo_of?: number | null
  at: string
}

export interface TableView {
  v: number
  status: RoomStatus
  players: PlayerInfo[]
  zones: ZoneView[]
}

export interface Delta {
  v: number
  zones?: ZoneView[]
  players?: PlayerInfo[]
  log?: LogEntry
}

export interface ActResult {
  v: number
  duplicate?: boolean
  result?: Record<string, any>
  zones: ZoneView[]
  players?: PlayerInfo[]
}

export type ActionType =
  | 'move'
  | 'draw'
  | 'shuffle'
  | 'tap'
  | 'flip'
  | 'reveal'
  | 'hide'
  | 'look'
  | 'counter'
  | 'attach'
  | 'mulligan'
  | 'player_counter'
  | 'roll'
  | 'undo'

/** Acciones que el servidor solo acepta si la mesa no ha cambiado desde que el jugador la vio. */
export const STRICT_ACTIONS: ReadonlySet<ActionType> = new Set(['shuffle', 'undo', 'mulligan'])
