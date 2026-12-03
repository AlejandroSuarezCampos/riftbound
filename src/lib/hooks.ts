import { useEffect, useState } from 'react'

const MOBILE_QUERY = '(max-width: 720px)'

/** true en pantallas de móvil (mismo corte que el CSS) */
export function useIsMobile() {
  const [m, setM] = useState(() => typeof window !== 'undefined' && window.matchMedia(MOBILE_QUERY).matches)
  useEffect(() => {
    const mq = window.matchMedia(MOBILE_QUERY)
    const on = () => setM(mq.matches)
    mq.addEventListener('change', on)
    return () => mq.removeEventListener('change', on)
  }, [])
  return m
}

/** Marca <html data-scrolled> cuando se ha bajado lo suficiente para colapsar el título grande */
export function useScrollFlag(threshold = 56) {
  useEffect(() => {
    let raf = 0
    const on = () => {
      cancelAnimationFrame(raf)
      raf = requestAnimationFrame(() => {
        const s = window.scrollY > threshold
        const root = document.documentElement
        if (s !== root.hasAttribute('data-scrolled')) root.toggleAttribute('data-scrolled', s)
      })
    }
    on()
    window.addEventListener('scroll', on, { passive: true })
    return () => {
      window.removeEventListener('scroll', on)
      cancelAnimationFrame(raf)
    }
  }, [threshold])
}

/** Pequeña vibración háptica en móviles que la soportan */
export function haptic(ms = 8) {
  try {
    navigator.vibrate?.(ms)
  } catch {
    /* sin soporte */
  }
}
