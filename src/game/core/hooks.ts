import type { RealtimeChannel, SupabaseClient } from '@supabase/supabase-js'
import { useCallback, useEffect, useRef, useState } from 'react'
import type { GameApi } from './api'
import { GameError, errorText, toGameError } from './errors'
import { applyDelta, applySync, applyView, fromView, missing, undoable, type TableState } from './tableState'
import { STRICT_ACTIONS, type ActResult, type ActionType, type Hint, type RoomInfo } from './types'

export type ConnState = 'connecting' | 'online' | 'offline'

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

/** Suscribe un canal privado; devuelve la función para cerrarlo. */
async function openChannel(sb: SupabaseClient, topic: string, setup: (ch: RealtimeChannel) => void, onStatus: (s: string) => void, presenceKey?: string) {
  await sb.realtime.setAuth()
  const ch = sb.channel(topic, { config: { private: true, ...(presenceKey ? { presence: { key: presenceKey } } : {}) } })
  setup(ch)
  ch.subscribe((status) => onStatus(status))
  return ch
}

/** Vuelve a cargar cuando la pestaña vuelve a estar visible o recupera la conexión. */
function useResync(cb: () => void) {
  const ref = useRef(cb)
  ref.current = cb
  useEffect(() => {
    const on = () => document.visibilityState === 'visible' && ref.current()
    window.addEventListener('online', on)
    document.addEventListener('visibilitychange', on)
    return () => {
      window.removeEventListener('online', on)
      document.removeEventListener('visibilitychange', on)
    }
  }, [])
}

/**
 * Sala: datos del lobby, presencia (quién está conectado) y avisos de cambios.
 * El canal de la sala solo transporta avisos sin datos y la presencia; los datos se piden por RPC.
 */
export function useRoom(api: GameApi, sb: SupabaseClient, roomId: string, me: string) {
  const [room, setRoom] = useState<RoomInfo | null>(null)
  const [error, setError] = useState<GameError | null>(null)
  const [online, setOnline] = useState<Set<string>>(new Set())
  const [conn, setConn] = useState<ConnState>('connecting')
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)

  const refresh = useCallback(async () => {
    try {
      const r = await api.getRoom(roomId)
      setRoom((cur) => (cur && cur.lobby_version > r.lobby_version ? cur : r))
      setError(null)
    } catch (e) {
      const ge = toGameError(e)
      if (!ge.retryable) setError(ge)
    }
  }, [api, roomId])

  const soon = useCallback(() => {
    clearTimeout(timer.current)
    timer.current = setTimeout(refresh, 120)
  }, [refresh])

  useEffect(() => {
    refresh()
  }, [refresh])
  useResync(refresh)

  const member = room !== null
  useEffect(() => {
    if (!member) return
    let ch: RealtimeChannel | null = null
    let closed = false
    let retry: ReturnType<typeof setTimeout> | undefined
    const connect = async () => {
      ch = await openChannel(
        sb,
        `game:${roomId}`,
        (c) => {
          c.on('presence', { event: 'sync' }, () => setOnline(new Set(Object.keys(c.presenceState()))))
          c.on('broadcast', { event: 'lobby' }, soon)
        },
        (status) => {
          if (closed) return
          if (status === 'SUBSCRIBED') {
            setConn('online')
            ch?.track({ at: Date.now() })
            refresh()
          } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') {
            setConn('offline')
            // Reintenta con un canal nuevo (p. ej. tras volver a entrar o si caducó el token).
            clearTimeout(retry)
            retry = setTimeout(() => {
              if (closed) return
              if (ch) sb.removeChannel(ch)
              connect()
            }, 4000)
          }
        },
        me,
      )
      if (closed && ch) sb.removeChannel(ch)
    }
    connect()
    // Respaldo por si se pierde algún aviso: refresco suave cada 30 s.
    const poll = setInterval(refresh, 30000)
    return () => {
      closed = true
      clearTimeout(retry)
      clearInterval(poll)
      if (ch) sb.removeChannel(ch)
    }
  }, [member, sb, roomId, me, refresh, soon])

  return { room, error, online, conn, refresh }
}

/**
 * Mesa: estado confirmado por el servidor + envío de acciones.
 * La interfaz nunca modifica el estado por su cuenta: envía la acción y pinta lo que devuelve el
 * servidor. Realtime solo avisa ("la mesa va por la versión v"); los cambios se piden siempre con
 * game_sync, que devuelve únicamente lo que este jugador puede ver.
 */
export function useTable(api: GameApi, sb: SupabaseClient, roomId: string, me: string, enabled: boolean) {
  const [state, setState] = useState<TableState | null>(null)
  const [conn, setConn] = useState<ConnState>('connecting')
  const [pending, setPending] = useState(0)
  const [error, setError] = useState<GameError | null>(null)
  // Fuente de verdad síncrona: así un reintento lee el estado recién sincronizado sin esperar a React.
  const stateRef = useRef<TableState | null>(null)
  const commit = useCallback((fn: (s: TableState | null) => TableState | null) => {
    const next = fn(stateRef.current)
    stateRef.current = next
    setState(next)
  }, [])
  const loading = useRef<Promise<void> | null>(null)
  const syncing = useRef<Promise<void> | null>(null)
  const again = useRef(false)

  const fail = useCallback((e: unknown) => {
    const ge = toGameError(e)
    if (!ge.retryable) setError(ge)
  }, [])

  /** Vista completa (al entrar o con el botón Recargar). */
  const load = useCallback(() => {
    if (loading.current) return loading.current
    loading.current = (async () => {
      try {
        const [view, log] = await Promise.all([api.getView(roomId), api.history(roomId)])
        commit((s) => (s ? applyView(s, view, log) : fromView(view, log)))
        setError(null)
      } catch (e) {
        fail(e)
      } finally {
        loading.current = null
      }
    })()
    return loading.current
  }, [api, roomId, commit, fail])

  /** Cambios desde la última versión completa conocida. Varias peticiones seguidas se agrupan. */
  const sync = useCallback((): Promise<void> => {
    if (syncing.current) {
      again.current = true
      return syncing.current
    }
    syncing.current = (async () => {
      try {
        do {
          again.current = false
          const s = stateRef.current
          if (!s) {
            await load()
            continue
          }
          const res = await api.sync(roomId, s.base)
          commit((cur) => (cur ? applySync(cur, res) : cur))
          setError(null)
        } while (again.current)
      } catch (e) {
        fail(e)
      } finally {
        syncing.current = null
      }
    })()
    return syncing.current
  }, [api, roomId, commit, fail, load])

  useEffect(() => {
    if (enabled) load()
  }, [enabled, load])
  useResync(() => enabled && sync())

  useEffect(() => {
    if (!enabled) return
    let ch: RealtimeChannel | null = null
    let closed = false
    let retry: ReturnType<typeof setTimeout> | undefined
    const onHint = (payload: unknown) => {
      // El aviso no se aplica: como mucho provoca una sincronización (un aviso falso no cambia nada).
      const v = Number((payload as Hint | null)?.v)
      const s = stateRef.current
      if (!Number.isSafeInteger(v) || v < 1) return
      if (!s || v > s.v || missing(s).length) sync()
    }
    const connect = async () => {
      ch = await openChannel(
        sb,
        `game:${roomId}:${me}`,
        (c) => c.on('broadcast', { event: 'delta' }, (m) => onHint(m.payload)),
        (status) => {
          if (closed) return
          if (status === 'SUBSCRIBED') {
            setConn('online')
            sync() // al (re)conectar, recupera lo que se haya perdido
          } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') {
            setConn('offline')
            clearTimeout(retry)
            retry = setTimeout(() => {
              if (closed) return
              if (ch) sb.removeChannel(ch)
              connect()
            }, 4000)
          }
        },
      )
      if (closed && ch) sb.removeChannel(ch)
    }
    connect()
    return () => {
      closed = true
      clearTimeout(retry)
      if (ch) sb.removeChannel(ch)
    }
  }, [enabled, sb, roomId, me, sync])

  // Si falta alguna versión durante más de 2 s, se sincroniza; y cada 15 s por si se perdió un aviso.
  useEffect(() => {
    if (!enabled) return
    let last = ''
    let ticks = 0
    const t = setInterval(() => {
      const s = stateRef.current
      const gap = s ? missing(s).join(',') : ''
      if ((gap && gap === last) || ++ticks % 8 === 0) sync()
      last = gap
    }, 2000)
    return () => clearInterval(t)
  }, [enabled, sync])

  const act = useCallback(
    async (type: ActionType, payload: Record<string, unknown> = {}): Promise<ActResult> => {
      // El mismo id en todos los reintentos: si el servidor ya aplicó la acción, no la repite.
      const id = crypto.randomUUID()
      let expected = STRICT_ACTIONS.has(type) ? (stateRef.current?.v ?? null) : null
      let conflicts = 0
      setPending((n) => n + 1)
      try {
        for (let attempt = 0; ; attempt++) {
          try {
            const res = await api.act(roomId, id, expected, type, payload)
            commit((s) => (s ? applyDelta(s, { v: res.v, zones: res.zones, players: res.players ?? undefined, log: res.log }) : s))
            return res
          } catch (e) {
            const ge = toGameError(e)
            if (ge.retryable && attempt < 3) {
              await sleep(500 * (attempt + 1))
              continue
            }
            // Conflicto de versión (otro jugador actuó a la vez): el servidor no ha aplicado nada.
            // Se recupera el estado autoritativo y se repite, solo si la acción sigue teniendo sentido.
            if (ge.code === 'version_conflict' && conflicts < 3) {
              conflicts++
              await sync()
              const s = stateRef.current
              if (type === 'undo') {
                const target = s ? undoable(s.log, me) : null
                if (!target || target.v !== payload.of) throw new GameError('undo_state_changed', errorText('undo_state_changed'))
              }
              expected = s?.v ?? null
              continue
            }
            if (['card_not_found', 'undo_state_changed', 'not_your_card', 'card_not_in_hand'].includes(ge.code)) sync()
            throw ge
          }
        }
      } finally {
        setPending((n) => n - 1)
      }
    },
    [api, roomId, me, commit, sync],
  )

  return { state, conn, pending, error, act, sync, reload: load }
}
