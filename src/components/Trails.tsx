import { memo, useId } from 'react'

/**
 * Estelas líquidas: cintas paralelas (linearGradient repetido) que se ondulan
 * con un ruido suave, como seda en movimiento, con un filo de luz en un borde.
 * Cada sección tiene su paleta.
 */

export type Section = 'home' | 'cards' | 'collection' | 'decks' | 'settings' | 'login'

interface Palette {
  bands: [string, string, string, string]
  seedTop: number
  seedBottom: number
  /** centro de los anillos de la estela superior (0-1) */
  cx: number
}

export const PALETTES: Record<Section, Palette> = {
  home: { bands: ['#ff6b5b', '#ffe1d8', '#9b8cff', '#2fd3c0'], seedTop: 7, seedBottom: 21, cx: 0.15 },
  cards: { bands: ['#cdf564', '#f4ffd6', '#33b86a', '#ff6b5b'], seedTop: 3, seedBottom: 14, cx: 0.85 },
  collection: { bands: ['#9b8cff', '#ebe6ff', '#4f62ff', '#7ef0e6'], seedTop: 11, seedBottom: 5, cx: 0.4 },
  decks: { bands: ['#7ef0e6', '#e3fffb', '#2e9e6a', '#9b8cff'], seedTop: 17, seedBottom: 9, cx: 0.7 },
  settings: { bands: ['#ff6b5b', '#cdf564', '#9b8cff', '#7ef0e6'], seedTop: 23, seedBottom: 2, cx: 0.5 },
  login: { bands: ['#ff6b5b', '#ffe1d8', '#9b8cff', '#cdf564'], seedTop: 29, seedBottom: 31, cx: 0.3 },
}

function Swirl({ palette, seed, cx, angle, period, scale, w, h }: {
  palette: Palette
  seed: number
  cx: number
  /** inclinación de las cintas en radianes */
  angle: number
  period: number
  scale: number
  w: number
  h: number
}) {
  const id = useId().replace(/:/g, '')
  const [a, b, c] = palette.bands
  const ink = '#0a0a0c'
  const x1 = cx * w
  const x2 = x1 + Math.sin(angle) * period
  const y2 = Math.cos(angle) * period
  return (
    <svg viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="xMidYMid slice" width="100%" height="100%" aria-hidden>
      <defs>
        <linearGradient id={`g${id}`} gradientUnits="userSpaceOnUse" x1={x1} y1={0} x2={x2} y2={y2} spreadMethod="repeat">
          <stop offset="0" stopColor={ink} />
          <stop offset="0.48" stopColor={ink} />
          <stop offset="0.56" stopColor={c} />
          <stop offset="0.68" stopColor={a} />
          <stop offset="0.76" stopColor={b} />
          <stop offset="0.78" stopColor="#fff" />
          <stop offset="0.8" stopColor={b} />
          <stop offset="0.9" stopColor={ink} />
          <stop offset="1" stopColor={ink} />
        </linearGradient>
        <filter id={`f${id}`} x="-20%" y="-20%" width="140%" height="140%" colorInterpolationFilters="sRGB">
          <feTurbulence type="fractalNoise" baseFrequency="0.003 0.005" numOctaves="1" seed={seed} result="noise" />
          <feDisplacementMap in="SourceGraphic" in2="noise" scale={scale} xChannelSelector="R" yChannelSelector="G" result="warp" />
          <feGaussianBlur in="warp" stdDeviation="1.4" />
        </filter>
      </defs>
      <rect x={-w * 0.2} y={-h * 0.2} width={w * 1.4} height={h * 1.4} fill={`url(#g${id})`} filter={`url(#f${id})`} />
    </svg>
  )
}

export const Trails = memo(function Trails({ section }: { section: Section }) {
  const p = PALETTES[section]
  return (
    <div className="trails" data-section={section} aria-hidden>
      <div className="trail-top">
        <Swirl palette={p} seed={p.seedTop} cx={p.cx} angle={0.35} period={190} scale={170} w={900} h={360} />
      </div>
      <div className="trail-corner">
        <Swirl palette={p} seed={p.seedBottom} cx={0.6} angle={-0.95} period={150} scale={110} w={420} h={300} />
      </div>
    </div>
  )
})
