import { useState, type CSSProperties } from 'react'
import { useNavigate } from 'react-router-dom'
import { Icon, Segmented, Spinner } from '../../components/ui'
import { mainCount } from '../../lib/deck'
import { useStore } from '../../store'
import type { GameApi } from '../core/api'
import { formatCode, inviteLink } from '../core/code'
import { errorText, toGameError } from '../core/errors'
import type { ConnState } from '../core/hooks'
import type { GameMode, PlayerInfo, RoomInfo } from '../core/types'
import { ComplianceNote } from './ComplianceNote'

const MODES: { value: GameMode; label: string }[] = [
  { value: '1v1', label: '1 contra 1' },
  { value: 'ffa', label: 'Todos contra todos' },
  { value: '2v2', label: '2 contra 2' },
]

export default function Lobby({ api, room, online, conn, refresh }: { api: GameApi; room: RoomInfo; online: Set<string>; conn: ConnState; refresh: () => void }) {
  const { user, decks, toast } = useStore()
  const nav = useNavigate()
  const me = user!.id
  const isHost = room.host_id === me
  const meP = room.players.find((p) => p.user_id === me)
  const [busy, setBusy] = useState(false)
  const [deckId, setDeckId] = useState('')

  const call = async (fn: () => Promise<unknown>, ok?: string) => {
    setBusy(true)
    try {
      await fn()
      if (ok) toast(ok)
      refresh()
    } catch (e) {
      toast(toGameError(e).message)
    } finally {
      setBusy(false)
    }
  }

  const share = async () => {
    const link = inviteLink(room.code)
    try {
      if (navigator.share) await navigator.share({ title: 'Riftvault · mesa', text: `Únete a mi mesa con el código ${formatCode(room.code)}`, url: link })
      else {
        await navigator.clipboard.writeText(link)
        toast('Enlace de invitación copiado')
      }
    } catch {
      /* compartir cancelado */
    }
  }

  const seats = Array.from({ length: room.max_players }, (_, i) => i + 1)
  const bySeat = new Map(room.players.filter((p) => p.seat !== null && p.status === 'active').map((p) => [p.seat!, p]))
  const waiting = room.players.filter((p) => p.status === 'active' && (p.seat === null || p.seat > room.max_players))

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1 className="page-title">Sala</h1>
          <div className="page-sub">
            {MODES.find((m) => m.value === room.mode)?.label} · {room.players.filter((p) => p.status === 'active').length}/{room.max_players} jugadores
            {conn === 'offline' && ' · reconectando…'}
          </div>
        </div>
        <div className="row">
          <button
            className="btn"
            onClick={() => {
              if (confirm('¿Salir de la sala?')) call(() => api.leaveRoom(room.id).then(() => nav('/jugar')))
            }}
          >
            Salir
          </button>
        </div>
      </div>

      <div className="card gp-code">
        <div>
          <div className="small muted">Código de invitación</div>
          <div className="gp-code-big" aria-label={`Código ${room.code.split('').join(' ')}`}>{formatCode(room.code)}</div>
        </div>
        <div className="row wrap">
          <button
            className="btn"
            onClick={() => navigator.clipboard.writeText(room.code).then(() => toast('Código copiado'), () => toast(room.code))}
          >
            <Icon name="copy" size={15} /> Copiar código
          </button>
          <button className="btn primary" onClick={share}><Icon name="external" size={15} /> Invitar</button>
        </div>
      </div>

      <div className="section">
        <h2 className="section-title">Asientos</h2>
        <div className={`gp-seats n${room.max_players}`}>
          {seats.map((s) => {
            const p = bySeat.get(s)
            return p ? (
              <SeatCard key={s} seat={s} p={p} room={room} me={me} online={online.has(p.user_id)} busy={busy} call={call} api={api} />
            ) : (
              <div key={s} className="card gp-seat empty" style={{ '--pc': `var(--seat-${s})` } as CSSProperties}>
                <div className="gp-seat-n">Asiento {s}</div>
                <div className="muted">Libre</div>
                {meP && (
                  <button className="btn sm" disabled={busy} onClick={() => call(() => api.setSeat(room.id, s))}>Sentarme aquí</button>
                )}
              </div>
            )
          })}
        </div>
        {waiting.length > 0 && <p className="small muted">Sin asiento: {waiting.map((p) => p.name).join(', ')}</p>}
      </div>

      {meP && (
        <div className="grid-2 section">
          <div className="card stack">
            <h3 style={{ margin: 0 }}>Tu mazo</h3>
            {room.my_deck ? <div>Elegido: <b>{room.my_deck}</b></div> : <div className="muted">Aún no has elegido mazo</div>}
            {decks.length ? (
              <div className="row">
                <select className="select" value={deckId} onChange={(e) => setDeckId(e.target.value)} aria-label="Elegir mazo">
                  <option value="">Elige un mazo…</option>
                  {decks.map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.name} ({mainCount(d)} cartas)
                    </option>
                  ))}
                </select>
                <button className="btn" disabled={!deckId || busy} onClick={() => call(() => api.selectDeck(room.id, deckId), 'Mazo elegido')}>
                  Usar
                </button>
              </div>
            ) : (
              <p className="small muted">No tienes mazos guardados. Crea uno en Mazos.</p>
            )}
            <p className="small muted" style={{ margin: 0 }}>
              La partida usa una copia del mazo en este momento: si luego lo editas, la partida no cambia. Riftvault no comprueba si el mazo es legal.
            </p>
            {!isHost && (
              <button
                className={`btn ${meP.ready ? '' : 'primary'}`}
                disabled={busy || !meP.has_deck}
                onClick={() => call(() => api.setReady(room.id, !meP.ready))}
              >
                {meP.ready ? 'Ya no estoy listo' : 'Estoy listo'}
              </button>
            )}
          </div>

          <div className="card stack">
            <h3 style={{ margin: 0 }}>Partida</h3>
            {isHost ? (
              <HostSettings room={room} busy={busy} call={call} api={api} />
            ) : (
              <div className="small muted">
                Modalidad: {MODES.find((m) => m.value === room.mode)?.label} · {room.field_slots} campos de batalla en el centro. La configura el anfitrión.
              </div>
            )}
            {isHost ? (
              <>
                <button className="btn primary lg" disabled={busy || !!room.start_problem} onClick={() => call(() => api.start(room.id))}>
                  {busy ? <Spinner /> : 'Empezar partida'}
                </button>
                {room.start_problem && <div className="small muted">{errorText(room.start_problem)}</div>}
              </>
            ) : (
              <div className="small muted">{room.start_problem ? errorText(room.start_problem) : 'Esperando a que el anfitrión empiece…'}</div>
            )}
          </div>
        </div>
      )}
      <ComplianceNote />
    </div>
  )
}

function HostSettings({ room, busy, call, api }: { room: RoomInfo; busy: boolean; call: (fn: () => Promise<unknown>) => void; api: GameApi }) {
  const update = (mode: GameMode, max: number | null, slots: number | null) => call(() => api.updateRoom(room.id, mode, max, slots))
  return (
    <div className="stack gp-host">
      <Segmented value={room.mode} options={MODES} onChange={(m) => !busy && update(m, m === 'ffa' ? 4 : null, null)} />
      {room.mode === 'ffa' && (
        <div className="row">
          <span className="small muted">Jugadores</span>
          <Segmented
            value={String(room.max_players) as '3' | '4'}
            options={[{ value: '3', label: '3' }, { value: '4', label: '4' }]}
            onChange={(v) => !busy && update('ffa', Number(v), null)}
          />
        </div>
      )}
      <div className="row">
        <span className="small muted">Campos de batalla en el centro</span>
        <Segmented
          value={String(room.field_slots) as '1'}
          options={['1', '2', '3', '4', '5', '6'].map((v) => ({ value: v as '1', label: v }))}
          onChange={(v) => !busy && update(room.mode, room.mode === 'ffa' ? room.max_players : null, Number(v))}
        />
      </div>
    </div>
  )
}

function SeatCard({ seat, p, room, me, online, busy, call, api }: {
  seat: number
  p: PlayerInfo
  room: RoomInfo
  me: string
  online: boolean
  busy: boolean
  call: (fn: () => Promise<unknown>, ok?: string) => void
  api: GameApi
}) {
  const isHost = room.host_id === me
  const self = p.user_id === me
  return (
    <div className="card gp-seat" style={{ '--pc': `var(--seat-${seat})` } as CSSProperties}>
      <div className="gp-seat-n">Asiento {seat}</div>
      <div className="row" style={{ gap: 8 }}>
        <span className={`gt-dot ${online ? 'on' : ''}`} title={online ? 'Conectado' : 'Desconectado'} />
        <b>{self ? `${p.name} (tú)` : p.name}</b>
      </div>
      <div className="row wrap" style={{ gap: 6 }}>
        {p.is_host && <span className="chip accent">Anfitrión</span>}
        {room.mode === '2v2' && <span className="chip">Equipo {p.team ?? '–'}</span>}
        <span className={`chip ${p.has_deck ? 'ok' : ''}`}>{p.has_deck ? 'Mazo elegido' : 'Sin mazo'}</span>
        {!p.is_host && <span className={`chip ${p.ready ? 'ok' : ''}`}>{p.ready ? 'Listo' : 'No listo'}</span>}
      </div>
      <div className="row wrap" style={{ gap: 6 }}>
        {room.mode === '2v2' && (self || isHost) && (
          <button className="btn sm" disabled={busy} onClick={() => call(() => api.setTeam(room.id, p.team === 1 ? 2 : 1, self ? undefined : p.user_id))}>
            Cambiar de equipo
          </button>
        )}
        {isHost && !self && (
          <>
            <button className="btn sm" disabled={busy} onClick={() => confirm(`¿Hacer anfitrión a ${p.name}?`) && call(() => api.transferHost(room.id, p.user_id), 'Anfitrión cambiado')}>
              Hacer anfitrión
            </button>
            <button className="btn sm danger" disabled={busy} onClick={() => confirm(`¿Expulsar a ${p.name}? No podrá volver a esta sala.`) && call(() => api.kick(room.id, p.user_id), 'Jugador expulsado')}>
              Expulsar
            </button>
          </>
        )}
      </div>
    </div>
  )
}
