import { useMemo, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { CardDetail } from '../components/CardDetail'
import { CardFilters, EMPTY_FILTER, useFiltered, type FilterState } from '../components/CardFilters'
import { CardGrid } from '../components/CardGrid'
import { Empty, Segmented } from '../components/ui'
import { eur } from '../lib/constants'
import { foilOnly, marketPrice } from '../lib/pricing'
import type { Card } from '../lib/types'
import { useCatalog, useStore } from '../store'

export default function Catalog() {
  const cat = useCatalog()
  const { owned } = useStore()
  const [params, setParams] = useSearchParams()
  const [f, setF] = useState<FilterState>(() => ({ ...EMPTY_FILTER, set: params.get('set') ?? '', q: params.get('q') ?? '' }))
  const [open, setOpen] = useState<Card | null>(null)
  const [view, setView] = useState<'grid' | 'compact'>('grid')
  const cards = useFiltered(cat.cards, f, owned)

  const update = (nf: FilterState) => {
    setF(nf)
    const p = new URLSearchParams()
    if (nf.set) p.set('set', nf.set)
    if (nf.q) p.set('q', nf.q)
    setParams(p, { replace: true })
  }

  const totals = useMemo(() => {
    let all = 0
    let missing = 0
    let missingN = 0
    let ownedN = 0
    for (const c of cards) {
      const p = marketPrice(cat, c, foilOnly(cat, c)) ?? 0
      all += p
      if (owned.get(c.id)) ownedN++
      else {
        missing += p
        missingN++
      }
    }
    return { all, missing, missingN, ownedN }
  }, [cards, cat, owned])

  const setInfo = f.set && !f.set.startsWith('kind:') ? cat.setByCode.get(f.set) : undefined

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1 className="page-title">{setInfo?.name ?? 'Cartas'}</h1>
          <div className="page-sub">
            {setInfo?.note ? `${setInfo.note} · ` : ''}
            {cards.length.toLocaleString('es-ES')} cartas · tienes {totals.ownedN.toLocaleString('es-ES')}
          </div>
        </div>
        <Segmented<'grid' | 'compact'> value={view} onChange={setView} options={[{ value: 'grid', label: 'Grande' }, { value: 'compact', label: 'Compacta' }]} />
      </div>

      <div className="grid-3 stats-compact" style={{ marginBottom: 22 }}>
        <div className="card">
          <div className="stat-label">Precio de todas estas cartas</div>
          <div className="stat-value" style={{ fontSize: 26 }}>{eur(totals.all)}</div>
          <div className="stat-foot">1 copia de cada · mínimo Cardmarket</div>
        </div>
        <div className="card">
          <div className="stat-label">Te faltan</div>
          <div className="stat-value" style={{ fontSize: 26 }}>{totals.missingN.toLocaleString('es-ES')}</div>
          <div className="stat-foot">cartas de esta selección</div>
        </div>
        <div className="card">
          <div className="stat-label">Completarla te costaría</div>
          <div className="stat-value" style={{ fontSize: 26 }}>{eur(totals.missing)}</div>
          <div className="stat-foot">al precio mínimo actual</div>
        </div>
      </div>

      <CardFilters value={f} onChange={update} />
      {cards.length ? (
        <CardGrid cards={cards} onOpen={setOpen} compact={view === 'compact'} dimMissing={f.own === 'all' && !!f.set} />
      ) : (
        <Empty title="Sin resultados">Prueba con otros filtros.</Empty>
      )}
      {open && <CardDetail key={open.id} card={open} onClose={() => setOpen(null)} />}
    </div>
  )
}
