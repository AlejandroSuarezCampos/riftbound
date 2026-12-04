import { GameError, errorText, toGameError } from './errors'
import { undoable, type TableState } from './tableState'
import { STRICT_ACTIONS, type ActResult, type ActionType } from './types'

export interface ActDeps {
  /** Envía la acción (siempre con el mismo id de acción) con la versión esperada indicada. */
  send: (expected: number | null) => Promise<ActResult>
  /** Recupera el estado autoritativo del servidor. */
  sync: () => Promise<void>
  state: () => TableState | null
  me: string
  wait?: (ms: number) => Promise<void>
}

/** Errores tras los que conviene volver a pedir el estado al servidor. */
export const RESYNC_ERRORS = new Set(['card_not_found', 'undo_state_changed', 'not_your_card', 'card_not_in_hand'])

/**
 * Envía una acción con reintentos seguros:
 *  - Error de red: se repite con el MISMO id de acción; si el servidor ya la aplicó, devuelve el
 *    resultado guardado en lugar de repetirla (idempotencia).
 *  - Conflicto de versión (barajar, deshacer y mulligan exigen la versión actual): el servidor no ha
 *    aplicado nada. Se recupera el estado autoritativo y se repite con la nueva versión, solo si la
 *    acción sigue teniendo sentido (deshacer: la acción a deshacer sigue siendo la misma).
 */
export async function runAction(type: ActionType, payload: Record<string, unknown>, deps: ActDeps): Promise<ActResult> {
  const wait = deps.wait ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)))
  let expected = STRICT_ACTIONS.has(type) ? (deps.state()?.v ?? null) : null
  let network = 0
  let conflicts = 0
  for (;;) {
    try {
      return await deps.send(expected)
    } catch (e) {
      const ge = toGameError(e)
      if (ge.retryable && network < 3) {
        network++
        await wait(500 * network)
        continue
      }
      if (ge.code === 'version_conflict' && conflicts < 3) {
        conflicts++
        await deps.sync()
        const s = deps.state()
        if (type === 'undo') {
          const target = s ? undoable(s.log, deps.me) : null
          if (!target || target.v !== payload.of) throw new GameError('undo_state_changed', errorText('undo_state_changed'))
        }
        expected = s?.v ?? null
        continue
      }
      if (RESYNC_ERRORS.has(ge.code)) void deps.sync()
      throw ge
    }
  }
}
