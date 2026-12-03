import { createContext, useContext } from 'react'
import type { Catalog } from '../../lib/catalog'
import type { TableState } from '../core/tableState'
import type { CardView, PlayerInfo } from '../core/types'
import type { TableLayout } from './layout'

export interface DropTarget {
  zone: string
  slot?: number
  index?: number | null
  position?: 'top' | 'bottom'
  face?: 'up' | 'down'
}

/** Todo lo que necesitan los componentes de la mesa, sin depender del juego concreto. */
export interface TableCtx {
  me: string
  layout: TableLayout
  state: TableState
  cat: Catalog
  players: PlayerInfo[]
  online: Set<string>
  readOnly: boolean
  fieldSlots: number
  selected: Set<string>
  attachFrom: string | null
  select: (id: string, mode: 'toggle' | 'only') => void
  clearSelection: () => void
  openCard: (card: CardView) => void
  openZone: (owner: string | null, zone: string) => void
  beginDrag: (e: PointerEvent | React.PointerEvent, card: CardView) => void
  dropOn: (target: DropTarget) => void
  /** empieza a apilar: la siguiente carta propia que se toque será la base */
  startAttach: (id: string) => void
  attachTo: (target: CardView) => void
  /** suma o resta al marcador manual propio */
  score: (delta: number) => void
  tap: (card: CardView) => void
  preview: (card: CardView | null) => void
  seatOf: (userId: string) => number
}

export const Ctx = createContext<TableCtx | null>(null)

export function useTableCtx() {
  const c = useContext(Ctx)
  if (!c) throw new Error('Mesa fuera de contexto')
  return c
}
