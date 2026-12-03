import { memo, useId } from 'react'

/**
 * "Grietas": haces de líneas de energía que se estrechan en un punto y se abren
 * en otro, como una fisura del Rift. Cada sección usa los colores de dos dominios.
 */

export type Section = 'home' | 'cards' | 'collection' | 'decks' | 'settings' | 'login'

interface Rift {
  /** colores de dominio (versión luminosa para fondo oscuro) */
  from: string
  to: string
  /** posición del estrechamiento (0-1) */
  pinch: number
  /** fase de la ondulación */
  phase: number
}

const FURY = '#ff6a5c'
const CALM = '#4fd18b'
const MIND = '#6f8dff'
const BODY = '#ff8a3d'
const CHAOS = '#b07cff'
const ORDER = '#f2c94c'

export const RIFTS: Record<Section, Rift> = {
  home: { from: FURY, to: ORDER, pinch: 0.62, phase: 0.4 },
  cards: { from: CALM, to: ORDER, pinch: 0.3, phase: 2.1 },
  collection: { from: MIND, to: CHAOS, pinch: 0.7, phase: 1.2 },
  decks: { from: CHAOS, to: FURY, pinch: 0.42, phase: 3.0 },
  settings: { from: BODY, to: ORDER, pinch: 0.55, phase: 4.2 },
  login: { from: MIND, to: CALM, pinch: 0.5, phase: 5.1 },
}

/** Genera N curvas que convergen en `pinch` */
function bundle(w: number, h: number, n: number, rift: Rift, tilt: number) {
  const paths: string[] = []
  const steps = 48
  for (let i = 0; i < n; i++) {
    const k = i / (n - 1) - 0.5 // -0.5 … 0.5
    let d = ''
    for (let s = 0; s <= steps; s++) {
      const t = s / steps
      const x = t * w
      const dist = Math.abs(t - rift.pinch)
      const spread = 0.04 + Math.pow(dist, 1.25) * 1.3 // estrecho en el pinch
      const wave = Math.sin(t * 5.2 + rift.phase) * 0.12 + Math.sin(t * 11 + rift.phase * 2 + k * 3) * 0.02
      const y = h * (0.5 + tilt * (t - 0.5) + wave + k * spread)
      d += `${s ? 'L' : 'M'}${x.toFixed(1)} ${y.toFixed(1)}`
    }
    paths.push(d)
  }
  return paths
}

function RiftSvg({ rift, w, h, n, tilt }: { rift: Rift; w: number; h: number; n: number; tilt: number }) {
  const id = useId().replace(/:/g, '')
  const lines = bundle(w, h, n, rift, tilt)
  const px = rift.pinch * w
  return (
    <svg viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="xMidYMid slice" width="100%" height="100%" aria-hidden>
      <defs>
        <linearGradient id={`c${id}`} gradientUnits="userSpaceOnUse" x1="0" y1="0" x2={w} y2="0">
          <stop offset="0" stopColor={rift.from} stopOpacity="0" />
          <stop offset={Math.max(0.05, rift.pinch - 0.35)} stopColor={rift.from} />
          <stop offset={rift.pinch} stopColor="#fff" />
          <stop offset={Math.min(0.95, rift.pinch + 0.35)} stopColor={rift.to} />
          <stop offset="1" stopColor={rift.to} stopOpacity="0" />
        </linearGradient>
        <radialGradient id={`p${id}`} cx={px} cy={h / 2} r={h * 0.55} gradientUnits="userSpaceOnUse">
          <stop offset="0" stopColor="#fff" stopOpacity="0.55" />
          <stop offset="0.25" stopColor={rift.from} stopOpacity="0.25" />
          <stop offset="1" stopColor={rift.to} stopOpacity="0" />
        </radialGradient>
        <filter id={`b${id}`} x="-10%" y="-50%" width="120%" height="200%">
          <feGaussianBlur stdDeviation="6" />
        </filter>
      </defs>
      <g fill="none" stroke={`url(#c${id})`} strokeLinecap="round">
        <g filter={`url(#b${id})`} opacity="0.7">
          {lines.map((d, i) => (
            <path key={i} d={d} strokeWidth={3} />
          ))}
        </g>
        {lines.map((d, i) => (
          <path key={i} d={d} strokeWidth={i % 3 === 0 ? 1.6 : 0.8} opacity={i % 3 === 0 ? 1 : 0.6} />
        ))}
      </g>
      <ellipse cx={px} cy={h / 2} rx={h * 0.55} ry={h * 0.3} fill={`url(#p${id})`} />
    </svg>
  )
}

export const Trails = memo(function Trails({ section }: { section: Section }) {
  const r = RIFTS[section]
  return (
    <div className="trails" data-section={section} aria-hidden>
      <div className="trail-top">
        <RiftSvg rift={r} w={1000} h={300} n={11} tilt={-0.25} />
      </div>
      <div className="trail-corner">
        <RiftSvg rift={{ ...r, from: r.to, to: r.from, pinch: 0.6, phase: r.phase + 1.5 }} w={500} h={300} n={7} tilt={-0.7} />
      </div>
    </div>
  )
})
