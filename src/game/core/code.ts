/** Alfabeto de los códigos de sala (sin 0/O ni 1/I): igual que en el servidor. */
export const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'

/** Normaliza lo que escribe el usuario: mayúsculas, sin espacios ni guiones, máximo 8. */
export function normalizeCode(s: string) {
  return s.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8)
}

/** Formato legible: ABCD 2345 */
export function formatCode(c: string) {
  return c.length === 8 ? `${c.slice(0, 4)} ${c.slice(4)}` : c
}

export function inviteLink(code: string) {
  return `${window.location.origin}${window.location.pathname}#/jugar?codigo=${code}`
}
