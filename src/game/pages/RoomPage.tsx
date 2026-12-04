import type { SupabaseClient } from '@supabase/supabase-js'
import { useMemo } from 'react'
import { Link, useParams } from 'react-router-dom'
import { Empty, Spinner } from '../../components/ui'
import { useStore } from '../../store'
import type { GameApi } from '../core/api'
import { useRoom } from '../core/hooks'
import Lobby from './Lobby'
import TablePage from './TablePage'

/** Sala: muestra el lobby mientras se prepara y la mesa cuando empieza (cambia sola para todos). */
export default function RoomPage({ api, sb }: { api: GameApi; sb: SupabaseClient }) {
  const { id = '' } = useParams()
  const { user } = useStore()
  const bus = useMemo(() => new EventTarget(), [id])
  const { room, error, online, conn, refresh } = useRoom(api, sb, id, user!.id, bus)

  if (error && (!room || error.code === 'not_member'))
    return (
      <div className="page">
        <Empty title={error.message}>
          <Link to="/jugar">Volver a Jugar</Link>
        </Empty>
      </div>
    )
  if (!room) return <div className="center"><Spinner /></div>
  if (room.status === 'closed')
    return (
      <div className="page">
        <Empty title="Esta sala está cerrada">
          <Link to="/jugar">Volver a Jugar</Link>
        </Empty>
      </div>
    )
  if (room.status === 'lobby') return <Lobby api={api} room={room} online={online} conn={conn} refresh={refresh} />
  return <TablePage api={api} bus={bus} room={room} online={online} roomConn={conn} />
}
