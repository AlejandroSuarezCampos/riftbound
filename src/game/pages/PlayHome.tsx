import { useEffect, useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { Empty, Segmented, Spinner } from '../../components/ui'
import { useStore } from '../../store'
import type { GameApi } from '../core/api'
import { normalizeCode } from '../core/code'
import { toGameError } from '../core/errors'
import type { GameMode, MyRoom } from '../core/types'
import { ComplianceNote } from './ComplianceNote'

const MODES: { value: GameMode; label: string }[] = [
  { value: '1v1', label: '1 contra 1' },
  { value: 'ffa', label: 'Todos contra todos' },
  { value: '2v2', label: '2 contra 2' },
]

export default function PlayHome({ api }: { api: GameApi }) {
  const { toast, decks } = useStore()
  const nav = useNavigate()
  const [params] = useSearchParams()
  const [mode, setMode] = useState<GameMode>('1v1')
  const [ffaPlayers, setFfaPlayers] = useState<'3' | '4'>('4')
  const [code, setCode] = useState(() => normalizeCode(params.get('codigo') ?? ''))
  const [busy, setBusy] = useState<'create' | 'join' | null>(null)
  const [rooms, setRooms] = useState<MyRoom[] | null>(null)

  useEffect(() => {
    api.myRooms().then(setRooms).catch(() => setRooms([]))
  }, [api])

  const create = async () => {
    setBusy('create')
    try {
      const r = await api.createRoom(mode, mode === 'ffa' ? Number(ffaPlayers) : undefined)
      nav(`/jugar/${r.id}`)
    } catch (e) {
      toast(toGameError(e).message)
    } finally {
      setBusy(null)
    }
  }
  const join = async () => {
    setBusy('join')
    try {
      const r = await api.joinRoom(code)
      nav(`/jugar/${r.id}`)
    } catch (e) {
      toast(toGameError(e).message)
    } finally {
      setBusy(null)
    }
  }

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1 className="page-title">Jugar</h1>
          <div className="page-sub">Mesas privadas para jugar a mano con tus mazos</div>
        </div>
      </div>

      <div className="grid-2 gp-home">
        <div className="card stack">
          <h3 style={{ margin: 0 }}>Crear sala</h3>
          <Segmented value={mode} options={MODES} onChange={setMode} />
          {mode === 'ffa' && (
            <div className="row">
              <span className="small muted">Jugadores</span>
              <Segmented value={ffaPlayers} options={[{ value: '3', label: '3' }, { value: '4', label: '4' }]} onChange={setFfaPlayers} />
            </div>
          )}
          <p className="small muted" style={{ margin: 0 }}>
            Recibirás un código para invitar a los demás. {decks.length === 0 && 'Necesitarás un mazo guardado en Mazos.'}
          </p>
          <button className="btn primary" onClick={create} disabled={busy !== null}>
            {busy === 'create' ? <Spinner /> : 'Crear sala'}
          </button>
        </div>

        <form
          className="card stack"
          onSubmit={(e) => {
            e.preventDefault()
            if (code.length === 8) join()
          }}
        >
          <h3 style={{ margin: 0 }}>Unirse con código</h3>
          <input
            className="input gp-code-input"
            value={code}
            onChange={(e) => setCode(normalizeCode(e.target.value))}
            placeholder="ABCD 2345"
            inputMode="text"
            autoCapitalize="characters"
            autoComplete="off"
            aria-label="Código de la sala"
            maxLength={10}
          />
          <button className="btn primary" disabled={code.length !== 8 || busy !== null}>
            {busy === 'join' ? <Spinner /> : 'Entrar'}
          </button>
        </form>
      </div>

      <div className="section">
        <h2 className="section-title">Tus salas abiertas</h2>
        {rooms === null ? (
          <Spinner />
        ) : rooms.length === 0 ? (
          <Empty title="No tienes salas abiertas">Crea una o entra con el código que te pasen.</Empty>
        ) : (
          <div className="list">
            {rooms.map((r) => (
              <Link key={r.id} to={`/jugar/${r.id}`} className="list-row clickable">
                <div style={{ flex: 1 }}>
                  <div className="list-title">{MODES.find((m) => m.value === r.mode)?.label} · {r.code}</div>
                  <div className="small muted">
                    {r.status === 'lobby' ? 'En el lobby' : 'En partida'} · {r.players}/{r.max_players} jugadores {r.is_host && '· eres anfitrión'}
                  </div>
                </div>
                <span className="chip">{r.status === 'lobby' ? 'Lobby' : 'Jugando'}</span>
              </Link>
            ))}
          </div>
        )}
      </div>
      <ComplianceNote />
    </div>
  )
}
