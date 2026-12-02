import { useState } from 'react'
import { eur } from '../lib/constants'

/** Línea de valor en el tiempo */
export function LineChart({ points, height = 180 }: { points: { x: string; y: number }[]; height?: number }) {
  const [hover, setHover] = useState<number | null>(null)
  const W = 640
  const H = height
  const pad = { l: 8, r: 8, t: 16, b: 22 }
  if (points.length < 2) {
    return <div className="muted small" style={{ padding: '28px 0', textAlign: 'center' }}>El histórico aparecerá a medida que uses la app en días distintos.</div>
  }
  const ys = points.map((p) => p.y)
  const min = Math.min(...ys) * 0.96
  const max = Math.max(...ys) * 1.04 || 1
  const x = (i: number) => pad.l + (i / (points.length - 1)) * (W - pad.l - pad.r)
  const y = (v: number) => pad.t + (1 - (v - min) / (max - min || 1)) * (H - pad.t - pad.b)
  const d = points.map((p, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(p.y).toFixed(1)}`).join(' ')
  const area = `${d} L${x(points.length - 1)},${H - pad.b} L${x(0)},${H - pad.b} Z`
  const h = hover ?? points.length - 1
  return (
    <svg
      className="chart"
      viewBox={`0 0 ${W} ${H}`}
      onMouseLeave={() => setHover(null)}
      onMouseMove={(e) => {
        const r = (e.currentTarget as SVGSVGElement).getBoundingClientRect()
        const rel = ((e.clientX - r.left) / r.width) * W
        setHover(Math.max(0, Math.min(points.length - 1, Math.round(((rel - pad.l) / (W - pad.l - pad.r)) * (points.length - 1)))))
      }}
    >
      <defs>
        <linearGradient id="lcg" x1="0" x2="0" y1="0" y2="1">
          <stop offset="0" stopColor="var(--accent)" stopOpacity="0.28" />
          <stop offset="1" stopColor="var(--accent)" stopOpacity="0" />
        </linearGradient>
      </defs>
      <path d={area} fill="url(#lcg)" />
      <path d={d} fill="none" stroke="var(--accent)" strokeWidth="2.2" strokeLinejoin="round" strokeLinecap="round" />
      <line x1={x(h)} x2={x(h)} y1={pad.t} y2={H - pad.b} stroke="var(--sep)" />
      <circle cx={x(h)} cy={y(points[h].y)} r="4.5" fill="var(--accent)" stroke="var(--bg-elev)" strokeWidth="2" />
      <text x={Math.min(Math.max(x(h), 60), W - 60)} y={11} textAnchor="middle" style={{ fontWeight: 600, fill: 'var(--text)' }}>
        {eur(points[h].y)} · {new Date(points[h].x).toLocaleDateString('es-ES', { day: 'numeric', month: 'short' })}
      </text>
      <text x={pad.l} y={H - 4}>{new Date(points[0].x).toLocaleDateString('es-ES', { day: 'numeric', month: 'short' })}</text>
      <text x={W - pad.r} y={H - 4} textAnchor="end">{new Date(points[points.length - 1].x).toLocaleDateString('es-ES', { day: 'numeric', month: 'short' })}</text>
    </svg>
  )
}

/** Columnas verticales (curva de maná) */
export function Columns({ data, height = 120 }: { data: { label: string; value: number; color?: string }[]; height?: number }) {
  const max = Math.max(1, ...data.map((d) => d.value))
  const W = 320
  const bw = W / data.length
  return (
    <svg className="chart" viewBox={`0 0 ${W} ${height + 34}`}>
      {data.map((d, i) => {
        const h = (d.value / max) * height
        return (
          <g key={d.label}>
            <rect x={i * bw + bw * 0.18} y={height - h + 14} width={bw * 0.64} height={Math.max(h, 1)} rx={5} fill={d.color ?? 'var(--accent)'} opacity={d.value ? 1 : 0.25} />
            {d.value > 0 && <text x={i * bw + bw / 2} y={height - h + 9} textAnchor="middle" style={{ fill: 'var(--text)', fontWeight: 600 }}>{d.value}</text>}
            <text x={i * bw + bw / 2} y={height + 30} textAnchor="middle">{d.label}</text>
          </g>
        )
      })}
    </svg>
  )
}

/** Barras horizontales con etiqueta y valor */
export function HBars({ rows, format = (n: number) => String(n) }: { rows: { label: string; value: number; color?: string; sub?: string }[]; format?: (n: number) => string }) {
  const max = Math.max(1e-9, ...rows.map((r) => r.value))
  return (
    <div>
      {rows.map((r) => (
        <div className="hbar-row" key={r.label}>
          <span className="nowrap" style={{ overflow: 'hidden', textOverflow: 'ellipsis' }} title={r.label}>{r.label}</span>
          <div className="bar"><div style={{ width: `${(r.value / max) * 100}%`, background: r.color }} /></div>
          <span className="num" style={{ textAlign: 'right' }}>{format(r.value)}</span>
        </div>
      ))}
    </div>
  )
}
