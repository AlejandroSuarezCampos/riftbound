import { describe, expect, it } from 'vitest'
import { act, enabled, startedRoom, view, zone, type TestUser } from './helpers'

/**
 * C1 (auditoría): un identificador que un rival ha visto asociado a una carta concreta no puede
 * volver a aparecer en una carta que ese rival no tiene derecho a conocer (boca abajo, en la mano…).
 * Si reapareciera, el rival sabría qué carta es. Estas pruebas reproducen los escenarios de la
 * auditoría (sobre todo con Deshacer) y comprueban esa regla en todo lo que recibe el rival.
 */
const d = enabled ? describe : describe.skip

/** Observador: registra cada id que ve asociado a una carta y detecta si reaparece oculto. */
function observer(me: TestUser) {
  const known = new Map<string, string>()
  const leaks: string[] = []
  const scan = (zones: any[]) => {
    for (const z of zones ?? [])
      for (const c of z.cards ?? []) {
        if (c.c) {
          if (known.has(c.id) && known.get(c.id) !== c.c) leaks.push(`id ${c.id} reutilizado para otra carta`)
          known.set(c.id, c.c)
        } else if (known.has(c.id)) {
          leaks.push(`${z.z}: carta oculta con un id ya visto (${known.get(c.id)})`)
        }
      }
  }
  return {
    known,
    leaks,
    async look(room: string) {
      scan((await view(me, room)).zones)
    },
    scan,
  }
}

const strict = async (u: TestUser, room: string, type: string, payload: Record<string, unknown> = {}) =>
  act(u, room, type, payload, (await view(u, room)).v)

d('C1: los ids no permiten rastrear cartas ocultas', () => {
  it('escenario de la auditoría: jugar boca arriba, deshacer y volver a jugarla boca abajo', async () => {
    const { room, users } = await startedRoom('1v1', 2)
    const [a, b] = users
    const ob = observer(b)
    const hand = (await act(a, room, 'draw', { count: 3 })).zones.find((z: any) => z.z === 'hand').cards
    const target = hand[0]
    await act(a, room, 'move', { cards: [target.id], zone: 'base', face: 'up' })
    await ob.look(room)
    expect([...ob.known.values()]).toContain(target.c) // B ha visto la carta y su id
    await strict(a, room, 'undo')
    await ob.look(room)
    const back = zone(await view(a, room), a.id, 'hand').cards.find((c: any) => c.c === target.c)
    // La carta vuelve a la mano con un id que B no ha visto nunca.
    expect(ob.known.has(back.id)).toBe(false)
    await act(a, room, 'move', { cards: [back.id], zone: 'base', face: 'down' })
    await ob.look(room)
    const facedown = zone(await view(b, room), a.id, 'base').cards.filter((c: any) => !c.c)
    expect(facedown).toHaveLength(1)
    expect(ob.leaks).toEqual([])
  })

  it('sacar una carta boca arriba del mazo al descarte y deshacer', async () => {
    const { room, users } = await startedRoom('1v1', 2)
    const [a, b] = users
    const ob = observer(b)
    await act(a, room, 'draw', { to: 'trash', count: 1, face: 'up' })
    await ob.look(room)
    expect(zone(await view(b, room), a.id, 'trash').cards).toHaveLength(1)
    await strict(a, room, 'undo')
    await ob.look(room)
    expect(zone(await view(b, room), a.id, 'trash').n).toBe(0)
    // La misma carta (ahora arriba del mazo) se roba y se juega boca abajo.
    const h = (await act(a, room, 'draw', { count: 1 })).zones.find((z: any) => z.z === 'hand').cards[0]
    expect(ob.known.has(h.id)).toBe(false)
    await act(a, room, 'move', { cards: [h.id], zone: 'base', face: 'down' })
    await ob.look(room)
    expect(ob.leaks).toEqual([])
  })

  it('coger una carta boca arriba del descarte, deshacer y jugarla luego boca abajo', async () => {
    const { room, users } = await startedRoom('1v1', 2)
    const [a, b] = users
    const ob = observer(b)
    await act(a, room, 'draw', { to: 'trash', count: 1, face: 'up' })
    const inTrash = zone(await view(a, room), a.id, 'trash').cards[0]
    await ob.look(room)
    await act(a, room, 'move', { cards: [inTrash.id], zone: 'hand' })
    await ob.look(room)
    await strict(a, room, 'undo')
    await ob.look(room)
    // Vuelve al descarte boca arriba: es información pública y puede conservar su id.
    expect(zone(await view(b, room), a.id, 'trash').cards[0].c).toBe(inTrash.c)
    const again = await act(a, room, 'move', { cards: [zone(await view(a, room), a.id, 'trash').cards[0].id], zone: 'hand' })
    const h = again.zones.find((z: any) => z.z === 'hand').cards[0]
    await act(a, room, 'move', { cards: [h.id], zone: 'base', face: 'down' })
    await ob.look(room)
    expect(ob.leaks).toEqual([])
  })

  it('poner boca arriba y deshacer: la carta vuelve boca abajo con id nuevo', async () => {
    const { room, users } = await startedRoom('1v1', 2)
    const [a, b] = users
    const ob = observer(b)
    const h = (await act(a, room, 'draw', { count: 1 })).zones.find((z: any) => z.z === 'hand').cards[0]
    const down = await act(a, room, 'move', { cards: [h.id], zone: 'base', face: 'down' })
    const fid = down.zones.find((z: any) => z.z === 'base').cards[0].id
    expect(fid).not.toBe(h.id) // de la mano a boca abajo en zona pública: id nuevo
    await ob.look(room)
    await act(a, room, 'flip', { cards: [fid], face_up: true })
    await ob.look(room)
    await strict(a, room, 'undo')
    await ob.look(room)
    const after = zone(await view(b, room), a.id, 'base').cards
    expect(after).toHaveLength(1)
    expect(after[0].c).toBeUndefined()
    expect(ob.leaks).toEqual([])
  })

  it('robar y deshacer no reutiliza ids, y Deshacer sigue restaurando el estado exacto', async () => {
    const { room, users } = await startedRoom('1v1', 2)
    const [a, b] = users
    const ob = observer(b)
    await act(a, room, 'draw', { count: 2, to: 'base', face: 'up' })
    const base = zone(await view(a, room), a.id, 'base').cards
    await ob.look(room)
    await act(a, room, 'move', { cards: [base[0].id], zone: 'hand' })
    await act(a, room, 'move', { cards: [base[1].id], zone: 'deck', index: 0 })
    await strict(a, room, 'undo')
    await strict(a, room, 'undo')
    const restored = zone(await view(a, room), a.id, 'base').cards
    expect(restored.map((c: any) => [c.c, c.p, c.f])).toEqual(base.map((c: any) => [c.c, c.p, c.f]))
    await ob.look(room)
    // Las dos vuelven a la mano y se juegan boca abajo: B no debe reconocerlas.
    await act(a, room, 'move', { cards: restored.map((c: any) => c.id), zone: 'hand' })
    const hand = zone(await view(a, room), a.id, 'hand').cards
    await act(a, room, 'move', { cards: hand.map((c: any) => c.id), zone: 'base', face: 'down' })
    await ob.look(room)
    expect(zone(await view(b, room), a.id, 'base').cards.filter((c: any) => !c.c)).toHaveLength(2)
    expect(ob.leaks).toEqual([])
  })
})
