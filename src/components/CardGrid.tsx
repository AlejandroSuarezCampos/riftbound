import type { ReactNode } from 'react'
import { eur } from '../lib/constants'
import { marketPrice } from '../lib/pricing'
import type { Card } from '../lib/types'
import { useCatalog, useStore } from '../store'
import { CardImage, useIncremental } from './ui'

export function CardGrid({ cards, onOpen, badge, compact, dimMissing }: {
  cards: Card[]
  onOpen: (c: Card) => void
  badge?: (c: Card) => ReactNode
  compact?: boolean
  dimMissing?: boolean
}) {
  const cat = useCatalog()
  const { owned } = useStore()
  const { visible, sentinel } = useIncremental(cards)
  return (
    <>
      <div className={`cgrid ${compact ? 'compact' : ''}`}>
        {visible.map((c) => {
          const n = owned.get(c.id) ?? 0
          const price = marketPrice(cat, c, false)
          return (
            <button className="ctile" key={c.id} onClick={() => onOpen(c)}>
              <CardImage card={c} missing={dimMissing && !n}>
                {badge ? badge(c) : n > 0 && <span className="badge-own">×{n}</span>}
              </CardImage>
              {!compact && (
                <div>
                  <div className="ctile-name">{c.name}</div>
                  <div className="ctile-meta">
                    <span className="nowrap" style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>
                      {c.set} {c.num ? c.num.split('/')[0] : ''} {c.variant ? `· ${c.variant}` : ''}
                    </span>
                    <span className="num nowrap">{eur(price)}</span>
                  </div>
                </div>
              )}
            </button>
          )
        })}
      </div>
      {sentinel}
    </>
  )
}
