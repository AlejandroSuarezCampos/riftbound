import { supabaseClient } from '../lib/backend'

/**
 * Riftvault Play está DESACTIVADO por defecto. Solo se activa compilando con VITE_ENABLE_TABLE=true.
 * No debe activarse en producción hasta verificar el cumplimiento de las políticas de Riot Games
 * y contar con la autorización correspondiente (ver docs/riftvault-play.md).
 */
export const PLAY_ENABLED = import.meta.env.VITE_ENABLE_TABLE === 'true'

/** Las mesas necesitan Supabase (Auth + PostgreSQL + Realtime); en modo local no están disponibles. */
export const PLAY_AVAILABLE = PLAY_ENABLED && supabaseClient !== null
