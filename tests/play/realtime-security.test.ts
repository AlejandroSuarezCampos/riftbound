import { describe, expect, it } from 'vitest'
import { ANON, TARGET, URL, act, enabled, newUser, sleep, startedRoom, type TestUser } from './helpers'

/**
 * A1 (auditoría): comportamiento real de Realtime con canales públicos y privados.
 * Los mensajes de la mesa se emiten con realtime.send(..., private => true). Se comprueba que:
 *  - un canal PÚBLICO con el mismo nombre no recibe nada (ni de un intruso ni de otro jugador), y en
 *    Supabase alojado el servidor lo rechaza;
 *  - quien no es el destinatario no puede suscribirse al canal privado;
 *  - ningún cliente (miembro o no, por WebSocket o por la API HTTP) puede hacer llegar un mensaje
 *    falso a los canales privados de la mesa.
 * Además, desde A1 el evento solo contiene la versión, y el cliente lo trata como un aviso.
 */
const d = enabled ? describe : describe.skip

async function sub(u: TestUser, topic: string, priv: boolean) {
  if (priv) await u.sb.realtime.setAuth()
  const got: any[] = []
  const ch = u.sb.channel(topic, { config: { private: priv } })
  ch.on('broadcast', { event: '*' }, (m: any) => got.push(m.payload))
  const status = await new Promise<string>((res) => {
    const t = setTimeout(() => res('TIMEOUT'), 6000)
    ch.subscribe((s: string) => {
      if (s === 'SUBSCRIBED' || s === 'CHANNEL_ERROR' || s === 'TIMED_OUT') {
        clearTimeout(t)
        res(s)
      }
    })
  })
  return { ch, got, status, close: () => u.sb.removeChannel(ch) }
}

async function httpBroadcast(u: TestUser, messages: unknown[]) {
  const token = (await u.sb.auth.getSession()).data.session!.access_token
  const res = await fetch(`${URL}/realtime/v1/api/broadcast`, {
    method: 'POST',
    headers: { apikey: ANON, Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ messages }),
  })
  return res.status
}

d('A1: seguridad de Realtime', () => {
  it('un canal público con el mismo nombre no recibe los mensajes privados', async () => {
    const { room, users } = await startedRoom('1v1', 2)
    const [a, b] = users
    const intruder = await newUser('Intruso')
    const own = await sub(b, `game:${room}`, true)
    const listeners = [
      await sub(intruder, `game:${room}`, false),
      await sub(a, `game:${room}`, false),
      await sub(intruder, `game:${room}:${b.id}`, false),
      await sub(a, `game:${room}:${b.id}`, false),
    ]
    expect(own.status).toBe('SUBSCRIBED')
    // Alojado (staging): «Allow public access» está desactivado y el servidor DEBE rechazar los
    // canales públicos. En local esa opción no existe: se abren, pero no pueden recibir nada.
    const publicStatus = TARGET?.mode === 'local' ? 'SUBSCRIBED' : 'CHANNEL_ERROR'
    expect(listeners.map((x) => x.status)).toEqual(Array(4).fill(publicStatus))
    await act(a, room, 'draw', { count: 1 })
    await act(b, room, 'draw', { count: 1 })
    await sleep(1500)
    expect(own.got.filter((p) => 'v' in p).length).toBe(2)
    for (const l of listeners) expect(l.got).toEqual([])
    for (const x of [own, ...listeners]) await x.close()
  })

  it('nadie más puede suscribirse al canal privado de un jugador ni al de una sala ajena', async () => {
    const { room, users } = await startedRoom('1v1', 2)
    const [a, b] = users
    const intruder = await newUser('Intruso')
    const rivalOnB = await sub(a, `game:${room}:${b.id}`, true)
    const intruderOnRoom = await sub(intruder, `game:${room}`, true)
    expect(rivalOnB.status).not.toBe('SUBSCRIBED')
    expect(intruderOnRoom.status).not.toBe('SUBSCRIBED')
    await rivalOnB.close()
    await intruderOnRoom.close()
  })

  it('ningún cliente puede hacer llegar mensajes falsos a los canales privados', async () => {
    const { room, users } = await startedRoom('1v1', 2)
    const [a, b] = users
    const intruder = await newUser('Intruso')
    const bPriv = await sub(b, `game:${room}:${b.id}`, true)
    const bRoom = await sub(b, `game:${room}`, true)
    const pubRoomI = await sub(intruder, `game:${room}`, false)
    await pubRoomI.ch.send({ type: 'broadcast', event: 'delta', payload: { v: 900 } })
    // 1) Broadcast por un canal público con el mismo nombre (intruso y rival).
    const pubI = await sub(intruder, `game:${room}:${b.id}`, false)
    const pubA = await sub(a, `game:${room}:${b.id}`, false)
    await pubI.ch.send({ type: 'broadcast', event: 'delta', payload: { v: 901 } })
    await pubA.ch.send({ type: 'broadcast', event: 'delta', payload: { v: 902 } })
    // 2) Un miembro emite en el canal privado de la sala (solo puede publicar presencia).
    const aRoom = await sub(a, `game:${room}`, true)
    expect(aRoom.status).toBe('SUBSCRIBED')
    await aRoom.ch.send({ type: 'broadcast', event: 'lobby', payload: { lv: 903 } })
    await aRoom.ch.send({ type: 'broadcast', event: 'delta', payload: { v: 904 } })
    // 3) API HTTP de broadcast, privada y pública, desde un intruso y desde un miembro.
    for (const [u, v] of [[intruder, 905], [a, 906]] as const) {
      await httpBroadcast(u, [
        { topic: `game:${room}:${b.id}`, event: 'delta', payload: { v }, private: true },
        { topic: `game:${room}:${b.id}`, event: 'delta', payload: { v: v + 100 }, private: false },
        { topic: `game:${room}`, event: 'lobby', payload: { lv: v }, private: true },
      ])
    }
    await sleep(2000)
    expect(bPriv.got).toEqual([])
    expect(bRoom.got).toEqual([]) // ningún aviso falso (ni 'delta' ni 'lobby') llega a los miembros
    for (const x of [bPriv, bRoom, pubI, pubA, aRoom, pubRoomI]) await x.close()
  })
})
