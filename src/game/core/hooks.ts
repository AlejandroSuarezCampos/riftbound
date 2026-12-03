import type { RealtimeChannel, SupabaseClient } from '@supabase/supabase-js'
import { useCallback, useEffect, useRef, useState } from 'react'
import type { GameApi } from './api'
import { GameError, toGameError } from './errors'
import { applyDelta, applyView, fromView, missing, type TableState } from './tableState'
import { STRICT_ACTIONS, type ActResult, type ActionType, type Delta, type RoomInfo } from './types'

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
 * servidor (respuesta directa o evento Realtime, lo que llegue antes).
 */
export function useTable(api: GameApi, sb: SupabaseClient, roomId: string, me: string, enabled: boolean) {
  const [state, setState] = useState<TableState | null>(null)
  const [conn, setConn] = useState<ConnState>('connecting')
  const [pending, setPending] = useState(0)
  const [error, setError] = useState<GameError | null>(null)
  const stateRef = useRef<TableState | null>(null)
  stateRef.current = state
  const loading = useRef(false)

  const load = useCallback(async () => {
    if (loading.current) return
    loading.current = true
    try {
      const [view, log] = await Promise.all([api.getView(roomId), api.history(roomId)])
      setState((s) => (s ? applyView(s, view, log) : fromView(view, log)))
      setError(null)
    } catch (e) {
      const ge = toGameError(e)
      if (!ge.retryable) setError(ge)
    } finally {
      loading.current = false
    }
  }, [api, roomId])

  useEffect(() => {
    if (enabled) load()
  }, [enabled, load])
  useResync(() => enabled && load())

  useEffect(() => {
    if (!enabled) return
    let ch: RealtimeChannel | null = null
    let closed = false
    let retry: ReturnType<typeof setTimeout> | undefined
    const connect = async () => {
      ch = await openChannel(
        sb,
        `game:${roomId}:${me}`,
        (c) => c.on('broadcast', { event: 'delta' }, (m) => setState((s) => (s ? applyDelta(s, m.payload as Delta) : s))),
        (status) => {
          if (closed) return
          if (status === 'SUBSCRIBED') {
            setConn('online')
            load() // al (re)conectar, recupera lo que se haya perdido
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
  }, [enabled, sb, roomId, me, load])

  // Si falta alguna versión durante más de 2 s, se pide la vista completa.
  useEffect(() => {
    if (!enabled) return
    let last = ''
    const t = setInterval(() => {
      const s = stateRef.current
      const gap = s ? missing(s).join(',') : ''
      if (gap && gap === last) load()
      last = gap
    }, 2000)
    return () => clearInterval(t)
  }, [enabled, load])

  const act = useCallback(
    async (type: ActionType, payload: Record<string, unknown> = {}): Promise<ActResult> => {
      // El mismo id en todos los reintentos: el servidor no repite la acción.
      const id = crypto.randomUUID()
      const expected = STRICT_ACTIONS.has(type) ? (stateRef.current?.v ?? null) : null
      setPending((n) => n + 1)
      try {
        for (let attempt = 0; ; attempt++) {
          try {
            const res = await api.act(roomId, id, expected, type, payload)
            setState((s) => (s ? applyDelta(s, { v: res.v, zones: res.zones, players: res.players ?? undefined }) : s))
            return res
          } catch (e) {
            const ge = toGameError(e)
            if (ge.retryable && attempt < 3) {
              await sleep(500 * (attempt + 1))
              continue
            }
            if (['card_not_found', 'version_conflict', 'undo_state_changed', 'not_your_card'].includes(ge.code)) load()
            throw ge
          }
        }
      } finally {
        setPending((n) => n - 1)
      }
    },
    [api, roomId, load],
  )

  return { state, conn, pending, error, act, reload: load }
}
