/**
 * Mantiene abierto UN canal Realtime y lo sustituye por otro si falla (p. ej. al volver a entrar en
 * la sala, si caducó el token o si el servidor aún estaba arrancando).
 *
 *  - Los avisos de un canal ya sustituido se ignoran: cerrarlo también emite CLOSED, y tratarlo como
 *    un fallo nuevo provocaba una reconexión cada pocos segundos, sin fin.
 *  - Si el canal se recupera por su cuenta (la librería reintenta), se cancela el reintento pendiente.
 *  - El canal anterior se cierra antes de abrir el nuevo: la librería reutiliza el que tenga el mismo tema.
 */
export interface ChannelDriver<C> {
  /** Crea y suscribe el canal; llama a `report` con cada cambio de estado. */
  open: (report: (status: string, ch: C) => void) => Promise<C>
  remove: (ch: C) => unknown
  onStatus: (status: string, ch: C) => void
  retryMs?: number
}

const FAILED = new Set(['CHANNEL_ERROR', 'TIMED_OUT', 'CLOSED'])

/** Abre el canal y devuelve la función para cerrarlo definitivamente. */
export function keepChannel<C>({ open, remove, onStatus, retryMs = 4000 }: ChannelDriver<C>): () => void {
  let closed = false
  let turn = 0 // solo cuenta el último intento
  let current: C | null = null
  let retry: ReturnType<typeof setTimeout> | undefined

  const later = () => {
    clearTimeout(retry)
    retry = setTimeout(connect, retryMs)
  }
  const drop = async (ch: C) => {
    try {
      await remove(ch)
    } catch {
      // Ya estaba cerrado: no hay nada más que hacer.
    }
  }

  async function connect() {
    const mine = ++turn
    const active = () => !closed && mine === turn
    const old = current
    current = null
    if (old) await drop(old)
    if (!active()) return
    try {
      const ch = await open((status, c) => {
        if (!active()) return
        if (status === 'SUBSCRIBED') clearTimeout(retry)
        else if (FAILED.has(status)) later()
        onStatus(status, c)
      })
      if (active()) current = ch
      else await drop(ch)
    } catch {
      if (active()) later()
    }
  }

  connect()
  return () => {
    closed = true
    clearTimeout(retry)
    if (current) drop(current)
    current = null
  }
}
