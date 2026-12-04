/** Errores del servidor de mesas ("game:<código>") traducidos para el usuario. */
const MESSAGES: Record<string, string> = {
  not_authenticated: 'Tienes que iniciar sesión',
  room_not_found: 'No hay ninguna sala abierta con ese código',
  not_member: 'No formas parte de esta sala',
  room_full: 'La sala está completa',
  kicked: 'El anfitrión te ha expulsado de esta sala',
  too_many_attempts: 'Demasiados códigos incorrectos. Espera unos minutos y vuelve a intentarlo',
  game_in_progress: 'La partida ya ha empezado',
  not_host: 'Solo el anfitrión puede hacerlo',
  invalid_mode: 'Modalidad no válida',
  invalid_players: 'Número de jugadores no válido',
  invalid_slots: 'Número de campos de batalla no válido',
  too_many_rooms: 'Ya tienes 3 salas abiertas. Cierra alguna antes de crear otra',
  too_many_players: 'Hay más jugadores que plazas para esa modalidad',
  seat_out_of_range: 'Algún jugador ocupa un asiento que no existe en esa modalidad',
  seat_taken: 'Ese asiento está ocupado',
  invalid_seat: 'Asiento no válido',
  invalid_team: 'Equipo no válido',
  teams_not_enabled: 'Los equipos solo existen en 2 contra 2',
  deck_not_found: 'No se ha encontrado el mazo',
  deck_empty: 'El mazo está vacío',
  deck_too_large: 'El mazo tiene demasiadas cartas',
  deck_required: 'Falta que algún jugador elija mazo',
  seat_required: 'Falta que algún jugador elija asiento',
  not_ready: 'Falta que algún jugador marque «Listo»',
  players_missing: 'Faltan jugadores para completar la mesa',
  teams_unbalanced: 'Los equipos tienen que ser de 2 contra 2',
  not_in_lobby: 'La partida ya ha empezado',
  not_playing: 'La partida no está en curso',
  already_ended: 'La partida ya ha terminado',
  cannot_kick_self: 'No puedes expulsarte a ti mismo',
  player_not_found: 'Ese jugador ya no está en la sala',
  rate_limited: 'Demasiadas acciones seguidas. Espera un momento',
  version_conflict: 'La mesa ha cambiado mientras tanto. Vuelve a intentarlo',
  card_not_found: 'Esa carta ya no está ahí',
  not_your_card: 'Solo puedes mover tus propias cartas',
  not_your_zone: 'Solo puedes dejar cartas en tus zonas o en los campos de batalla',
  invalid_zone: 'Zona no válida',
  invalid_slot: 'Campo de batalla no válido',
  zone_empty: 'No quedan cartas',
  zone_not_public: 'Eso solo se puede hacer con cartas sobre la mesa',
  card_face_up: 'La carta está boca arriba',
  invalid_attach: 'No se puede apilar ahí',
  card_not_in_hand: 'Esa carta no está en tu mano',
  nothing_to_undo: 'No hay nada que deshacer',
  undo_not_yours: 'Solo puedes deshacer tu última acción si nadie ha jugado después',
  undo_blocked: 'Alguien ha jugado después: ya no se puede deshacer',
  not_reversible: 'Esa acción no se puede deshacer',
  undo_state_changed: 'La mesa ha cambiado: ya no se puede deshacer',
  unknown_action: 'Acción desconocida',
  invalid_payload: 'Datos no válidos',
  invalid_count: 'Cantidad no válida',
  too_many_cards: 'Demasiadas cartas a la vez',
  code_generation_failed: 'No se pudo generar el código. Inténtalo de nuevo',
  version_required: 'Falta la versión de la mesa. Recarga e inténtalo de nuevo',
  conflict: 'La mesa ha cambiado mientras tanto. Vuelve a intentarlo',
  invalid_deck: 'El mazo tiene cartas o datos no válidos',
}

export class GameError extends Error {
  code: string
  /** true si el error es de red/transitorio y la acción se puede reintentar con el mismo id */
  retryable: boolean
  constructor(code: string, message: string, retryable = false) {
    super(message)
    this.code = code
    this.retryable = retryable
  }
}

export function gameErrorCode(raw: string | undefined | null): string | null {
  const m = /game:([a-z_]+)/.exec(raw ?? '')
  return m ? m[1] : null
}

export function errorText(code: string) {
  return MESSAGES[code] ?? 'Algo ha fallado. Inténtalo de nuevo'
}

/** Convierte un error de supabase-js / red en GameError. */
export function toGameError(e: unknown): GameError {
  if (e instanceof GameError) return e
  const msg = e instanceof Error ? e.message : typeof e === 'object' && e && 'message' in e ? String((e as { message: unknown }).message) : String(e)
  const code = gameErrorCode(msg)
  if (code) return new GameError(code, errorText(code))
  const network = /fetch|network|timeout|Failed to|Load failed|ECONN|abort/i.test(msg)
  return new GameError(network ? 'network' : 'unknown', network ? 'Sin conexión con el servidor' : 'Algo ha fallado. Inténtalo de nuevo', network)
}
