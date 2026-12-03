import { useMemo } from 'react'
import { Route, Routes } from 'react-router-dom'
import { Empty } from '../components/ui'
import { supabaseClient } from '../lib/backend'
import { PLAY_ENABLED } from './config'
import { GameApi } from './core/api'
import PlayHome from './pages/PlayHome'
import RoomPage from './pages/RoomPage'
import './game.css'

/**
 * Punto de entrada de Riftvault Play (se carga bajo demanda desde App.tsx).
 * Rutas: /jugar (crear o unirse) y /jugar/:id (lobby y mesa).
 */
export default function Play() {
  const api = useMemo(() => (supabaseClient ? new GameApi(supabaseClient) : null), [])
  if (!PLAY_ENABLED) return <Empty title="Las mesas no están activadas" />
  if (!api || !supabaseClient)
    return (
      <div className="page">
        <Empty title="Las mesas necesitan Supabase">
          En modo local no hay servidor que reparta las cartas ni sincronice a los jugadores. Configura Supabase (ver README) para jugar.
        </Empty>
      </div>
    )
  return (
    <Routes>
      <Route index element={<PlayHome api={api} />} />
      <Route path=":id" element={<RoomPage api={api} sb={supabaseClient} />} />
    </Routes>
  )
}
