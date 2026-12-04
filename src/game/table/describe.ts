import type { LogEntry, PlayerInfo } from '../core/types'
import type { TableLayout } from './layout'

/** Texto legible de una entrada del historial. Solo usa datos públicos del resumen. */
export function describe(e: LogEntry, layout: TableLayout, players: PlayerInfo[], cardName: (id: string) => string, me: string): string {
  const who = e.actor === me ? 'Tú' : (players.find((p) => p.user_id === e.actor)?.name ?? 'Alguien')
  const s = e.summary ?? {}
  const zl = (z?: string) => (z ? (layout.zones[z]?.label ?? z) : '?')
  const owner = (o?: string | null) => (!o ? '' : o === e.actor ? '' : ` de ${o === me ? 'ti' : (players.find((p) => p.user_id === o)?.name ?? '?')}`)
  const names = (ids?: string[]) => (ids && ids.length ? ids.map(cardName).join(', ') : '')
  const n = (k: number, one: string, many: string) => `${k} ${k === 1 ? one : many}`
  switch (e.type) {
    case 'start':
      return 'Empieza la partida'
    case 'move': {
      const from = [...new Set((s.from ?? []).map((f: { z: string }) => zl(f.z)))].join(', ')
      const to = s.to?.z === layout.shared.zone ? `${layout.shared.label} ${s.to.s}` : zl(s.to?.z) + owner(s.to?.o)
      const visible = names(s.cards)
      const hidden = s.hidden ? n(s.hidden, 'carta oculta', 'cartas ocultas') : ''
      return `${who}: ${[visible, hidden].filter(Boolean).join(' y ')} · ${from} → ${to}`
    }
    case 'draw': {
      const from = zl(s.from?.[0]?.z)
      const to = zl(s.to?.z)
      return s.cards?.length ? `${who}: ${names(s.cards)} · ${from} → ${to}` : `${who} roba ${n(s.n, 'carta', 'cartas')} (${from} → ${to})`
    }
    case 'shuffle':
      return `${who} baraja ${zl(s.z).toLowerCase()} (${s.n})`
    case 'tap':
      return `${who} ${s.value === false ? 'endereza' : 'gira'} ${names(s.cards) || n(s.n, 'carta', 'cartas')}`
    case 'flip':
      return `${who} pone ${s.face_up ? 'boca arriba' : 'boca abajo'} ${names(s.cards) || n(s.n, 'carta', 'cartas')}`
    case 'reveal':
      return s.to === 'all' ? `${who} revela ${names(s.cards)}` : `${who} enseña ${n(s.n, 'carta', 'cartas')} a ${(s.to as string[]).map((u) => (u === me ? 'ti' : (players.find((p) => p.user_id === u)?.name ?? '?'))).join(', ')}`
    case 'hide':
      return `${who} vuelve a ocultar ${n(s.n, 'carta', 'cartas')}`
    case 'look':
      return s.all ? `${who} busca en ${zl(s.z).toLowerCase()}` : `${who} mira ${n(s.n, 'carta', 'cartas')} de ${zl(s.z).toLowerCase()}`
    case 'counter':
      return `${who}: contador ${s.card ? `de ${cardName(s.card)} ` : ''}a ${s.value}`
    case 'attach':
      return s.attach ? `${who} apila una carta` : `${who} separa una carta`
    case 'mulligan':
      return `${who} devuelve ${n(s.n, 'carta', 'cartas')} al fondo del mazo y roba otras tantas`
    case 'player_counter':
      return `${who}: marcador a ${s.value}`
    case 'roll':
      return s.sides === 2 ? `${who} lanza una moneda: ${s.value === 1 ? 'cara' : 'cruz'}` : `${who} tira un dado de ${s.sides}: ${s.value}`
    case 'kick': {
      const name = players.find((p) => p.user_id === s.user)?.name ?? 'un jugador'
      return `${who} expulsa a ${name}${s.n ? `: ${n(s.n, 'carta suya sale', 'cartas suyas salen')} del campo a su descarte` : ''}`
    }
    case 'undo':
      return `${who} deshace su acción #${s.of}`
    default:
      return `${who}: ${e.type}`
  }
}
