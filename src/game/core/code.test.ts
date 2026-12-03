import { describe, expect, it } from 'vitest'
import { CODE_ALPHABET, formatCode, normalizeCode } from './code'
import { errorText, gameErrorCode, toGameError } from './errors'

describe('códigos de sala', () => {
  it('normaliza la entrada del usuario', () => {
    expect(normalizeCode(' abcd-2345 ')).toBe('ABCD2345')
    expect(normalizeCode('abcd 2345 6789')).toBe('ABCD2345')
    expect(formatCode('ABCD2345')).toBe('ABCD 2345')
  })
  it('el alfabeto tiene 32 símbolos sin ambiguos (40 bits con 8 caracteres)', () => {
    expect(new Set(CODE_ALPHABET).size).toBe(32)
    expect(CODE_ALPHABET).not.toMatch(/[01IO]/)
  })
})

describe('errores', () => {
  it('traduce los errores del servidor', () => {
    expect(gameErrorCode('game:room_full')).toBe('room_full')
    expect(toGameError({ message: 'game:not_your_card' }).message).toBe(errorText('not_your_card'))
    expect(toGameError(new Error('Failed to fetch')).retryable).toBe(true)
    expect(toGameError(new Error('otra cosa')).retryable).toBe(false)
  })
})
