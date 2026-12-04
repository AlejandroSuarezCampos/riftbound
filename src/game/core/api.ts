import type { SupabaseClient } from '@supabase/supabase-js'
import { GameError, errorText, toGameError } from './errors'
import type { ActResult, ActionType, GameMode, LogEntry, MyRoom, RoomInfo, SyncResult, TableView } from './types'

/**
 * Acceso a las funciones RPC de mesas. Ninguna escribe directamente en tablas: todas las
 * comprobaciones (identidad, pertenencia, permisos, privacidad) se hacen en el servidor.
 */
export class GameApi {
  private sb: SupabaseClient
  constructor(sb: SupabaseClient) {
    this.sb = sb
  }

  private async call<T>(fn: string, args: Record<string, unknown> = {}): Promise<T> {
    let res
    try {
      res = await this.sb.rpc(fn, args)
    } catch (e) {
      throw toGameError(e)
    }
    if (res.error) throw toGameError(res.error)
    return res.data as T
  }

  createRoom(mode: GameMode, maxPlayers?: number, fieldSlots?: number) {
    return this.call<{ id: string; code: string }>('game_create_room', { p_mode: mode, p_max_players: maxPlayers ?? null, p_field_slots: fieldSlots ?? null })
  }
  async joinRoom(code: string) {
    const r = await this.call<{ id: string; code: string; error?: string }>('game_join_room', { p_code: code })
    if (r.error) throw new GameError(r.error, errorText(r.error))
    return r
  }
  leaveRoom(room: string) {
    return this.call<void>('game_leave_room', { p_room: room })
  }
  kick(room: string, user: string) {
    return this.call<void>('game_kick', { p_room: room, p_user: user })
  }
  transferHost(room: string, user: string) {
    return this.call<void>('game_transfer_host', { p_room: room, p_user: user })
  }
  updateRoom(room: string, mode: GameMode, maxPlayers: number | null, fieldSlots: number | null) {
    return this.call<void>('game_update_room', { p_room: room, p_mode: mode, p_max_players: maxPlayers, p_field_slots: fieldSlots })
  }
  setSeat(room: string, seat: number, user?: string) {
    return this.call<void>('game_set_seat', { p_room: room, p_seat: seat, p_user: user ?? null })
  }
  setTeam(room: string, team: number, user?: string) {
    return this.call<void>('game_set_team', { p_room: room, p_team: team, p_user: user ?? null })
  }
  selectDeck(room: string, deck: string) {
    return this.call<void>('game_select_deck', { p_room: room, p_deck: deck })
  }
  setReady(room: string, ready: boolean) {
    return this.call<void>('game_set_ready', { p_room: room, p_ready: ready })
  }
  start(room: string) {
    return this.call<{ version: number }>('game_start', { p_room: room })
  }
  end(room: string) {
    return this.call<void>('game_end', { p_room: room })
  }
  getRoom(room: string) {
    return this.call<RoomInfo>('game_get_room', { p_room: room })
  }
  myRooms() {
    return this.call<MyRoom[]>('game_my_rooms')
  }
  getView(room: string) {
    return this.call<TableView>('game_get_view', { p_room: room })
  }
  /** Cambios desde la versión `after` (o la vista completa si hace falta), filtrados para este jugador. */
  sync(room: string, after: number) {
    return this.call<SyncResult>('game_sync', { p_room: room, p_after: after })
  }
  history(room: string, after = 0) {
    return this.call<LogEntry[]>('game_history', { p_room: room, p_after: after, p_limit: 500 })
  }
  act(room: string, clientActionId: string, expectedVersion: number | null, type: ActionType, payload: Record<string, unknown>) {
    return this.call<ActResult>('game_act', {
      p_room: room,
      p_client_action_id: clientActionId,
      p_expected_version: expectedVersion,
      p_type: type,
      p_payload: payload,
    })
  }
}
