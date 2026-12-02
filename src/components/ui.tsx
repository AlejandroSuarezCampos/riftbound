import { useEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { thumb } from '../lib/catalog'
import type { Card } from '../lib/types'
import { DOMAIN_COLOR, DOMAIN_ES } from '../lib/constants'
import { useStore } from '../store'

type IconName =
  | 'search' | 'plus' | 'minus' | 'close' | 'home' | 'cards' | 'box' | 'deck' | 'gear' | 'trash' | 'edit'
  | 'download' | 'upload' | 'external' | 'check' | 'bolt' | 'refresh' | 'copy' | 'sparkle' | 'chevron' | 'logout'

const PATHS: Record<IconName, ReactNode> = {
  search: <><circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" /></>,
  plus: <path d="M12 5v14M5 12h14" />,
  minus: <path d="M5 12h14" />,
  close: <path d="M6 6l12 12M18 6 6 18" />,
  home: <><path d="M3 11.5 12 4l9 7.5" /><path d="M5.5 10v9.5h13V10" /></>,
  cards: <><rect x="3" y="5" width="11" height="15" rx="2" /><path d="M17 6.5 20.5 8 17 19" /></>,
  box: <><path d="M3 7.5 12 3l9 4.5v9L12 21l-9-4.5z" /><path d="M3 7.5 12 12l9-4.5M12 12v9" /></>,
  deck: <><rect x="5" y="3" width="14" height="18" rx="2" /><path d="M9 8h6M9 12h6M9 16h3" /></>,
  gear: <><circle cx="12" cy="12" r="3" /><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z" /></>,
  trash: <><path d="M4 7h16M10 11v6M14 11v6" /><path d="M6 7l1 13h10l1-13M9 7V4h6v3" /></>,
  edit: <><path d="M4 20h4L19 9l-4-4L4 16z" /><path d="m14 6 4 4" /></>,
  download: <><path d="M12 4v11m0 0-4-4m4 4 4-4" /><path d="M5 20h14" /></>,
  upload: <><path d="M12 16V5m0 0L8 9m4-4 4 4" /><path d="M5 20h14" /></>,
  external: <><path d="M14 4h6v6M20 4l-9 9" /><path d="M18 14v6H4V6h6" /></>,
  check: <path d="m5 12.5 4.5 4.5L19 7" />,
  bolt: <path d="M13 3 5 13.5h6L10 21l8-10.5h-6z" />,
  refresh: <><path d="M20 11a8 8 0 1 0-2.3 5.7" /><path d="M20 4v7h-7" /></>,
  copy: <><rect x="8" y="8" width="12" height="12" rx="2" /><path d="M16 8V5a1 1 0 0 0-1-1H5a1 1 0 0 0-1 1v10a1 1 0 0 0 1 1h3" /></>,
  sparkle: <path d="M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z" />,
  chevron: <path d="m9 6 6 6-6 6" />,
  logout: <><path d="M15 4h4v16h-4" /><path d="M10 8l-4 4 4 4M6 12h10" /></>,
}

export function Icon({ name, size = 18 }: { name: IconName; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      {PATHS[name]}
    </svg>
  )
}

export function Logo({ size = 24 }: { size?: number }) {
  return (
    <svg className="brand-mark" width={size} height={size} viewBox="0 0 32 32" aria-hidden>
      <defs>
        <linearGradient id="rvg" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#5e5ce6" />
          <stop offset="1" stopColor="#0a84ff" />
        </linearGradient>
      </defs>
      <rect width="32" height="32" rx="8" fill="url(#rvg)" />
      <path d="M16 6l7 10-7 10-7-10z" fill="none" stroke="white" strokeWidth="2.2" strokeLinejoin="round" />
      <path d="M16 11.5l3.2 4.5L16 20.5 12.8 16z" fill="white" />
    </svg>
  )
}

export function CardImage({ card, large, missing, children }: { card: Card; large?: boolean; missing?: boolean; children?: ReactNode }) {
  const [failed, setFailed] = useState(false)
  const src = large ? card.img : thumb(card)
  const landscape = card.type === 'Battlefield'
  return (
    <div className={`cimg ${missing ? 'missing' : ''} ${landscape && !failed ? 'landscape' : ''}`}>
      {src && !failed ? (
        <img src={src} alt={card.name} loading="lazy" decoding="async" referrerPolicy="no-referrer" onError={() => setFailed(true)} />
      ) : (
        <div className="ph">{card.name}</div>
      )}
      {children}
    </div>
  )
}

export function Modal({ onClose, children, narrow }: { onClose: () => void; children: ReactNode; narrow?: boolean }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    window.addEventListener('keydown', onKey)
    const prev = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => {
      window.removeEventListener('keydown', onKey)
      document.body.style.overflow = prev
    }
  }, [onClose])
  return createPortal(
    <div className="backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className={`modal ${narrow ? 'narrow' : ''}`} role="dialog" aria-modal>
        <button className="btn icon modal-close" onClick={onClose} aria-label="Cerrar">
          <Icon name="close" size={16} />
        </button>
        {children}
      </div>
    </div>,
    document.body,
  )
}

export function Segmented<T extends string>({ value, options, onChange }: { value: T; options: { value: T; label: string }[]; onChange: (v: T) => void }) {
  return (
    <div className="segmented" role="tablist">
      {options.map((o) => (
        <button key={o.value} className={o.value === value ? 'on' : ''} onClick={() => onChange(o.value)} role="tab" aria-selected={o.value === value}>
          {o.label}
        </button>
      ))}
    </div>
  )
}

export function Switch({ on, onChange, label }: { on: boolean; onChange: (v: boolean) => void; label?: string }) {
  return <button type="button" className={`switch ${on ? 'on' : ''}`} onClick={() => onChange(!on)} aria-pressed={on} aria-label={label} />
}

export function SearchInput({ value, onChange, placeholder, autoFocus, inputRef, onKeyDown }: {
  value: string
  onChange: (v: string) => void
  placeholder?: string
  autoFocus?: boolean
  inputRef?: React.Ref<HTMLInputElement>
  onKeyDown?: (e: React.KeyboardEvent<HTMLInputElement>) => void
}) {
  return (
    <div className="search">
      <Icon name="search" size={16} />
      <input ref={inputRef} className="input" type="search" value={value} placeholder={placeholder ?? 'Buscar'} autoFocus={autoFocus} onChange={(e) => onChange(e.target.value)} onKeyDown={onKeyDown} />
    </div>
  )
}

export function Domains({ domains }: { domains?: string[] }) {
  if (!domains?.length) return null
  return (
    <span className="row" style={{ gap: 4 }}>
      {domains.map((d) => (
        <span key={d} className="dot" style={{ background: DOMAIN_COLOR[d] }} title={DOMAIN_ES[d] ?? d} />
      ))}
    </span>
  )
}

export function Toasts() {
  const { toasts } = useStore()
  return createPortal(
    <div className="toasts">
      {toasts.map((t) => (
        <div className="toast" key={t.id}>
          {t.text}
          {t.action && <button onClick={t.action.run}>{t.action.label}</button>}
        </div>
      ))}
    </div>,
    document.body,
  )
}

/** Renderiza listas largas por bloques según se hace scroll */
export function useIncremental<T>(list: T[], step = 120) {
  const [n, setN] = useState(step)
  const ref = useRef<HTMLDivElement | null>(null)
  useEffect(() => setN(step), [list, step])
  useEffect(() => {
    const el = ref.current
    if (!el) return
    const io = new IntersectionObserver((e) => e[0].isIntersecting && setN((x) => Math.min(x + step, list.length)), { rootMargin: '800px' })
    io.observe(el)
    return () => io.disconnect()
  }, [list.length, step, n])
  return { visible: list.slice(0, n), sentinel: n < list.length ? <div ref={ref} style={{ height: 1 }} /> : null }
}

export function Spinner() {
  return <div className="spinner" />
}

export function Empty({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="empty">
      <h3>{title}</h3>
      {children}
    </div>
  )
}
