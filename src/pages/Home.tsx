import { useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { HBars, LineChart } from '../components/charts'
import { CardDetail } from '../components/CardDetail'
import { CardImage, Icon } from '../components/ui'
import { eur, langFlag } from '../lib/constants'
import type { Card } from '../lib/types'
import { useCatalog, useStore } from '../store'

export default function Home() {
  const cat = useCatalog()
  const { items, value, snapshots, priceOf, decks, user, owned, settings, langStatus } = useStore()
  const [open, setOpen] = useState<Card | null>(null)

  const stats = useMemo(() => {
    let copies = 0
    let foils = 0
    let invested = 0
    let investedValue = 0
    const bySet = new Map<string, number>()
    const rows: { card: Card; unit: number; total: number; qty: number; lang: string; foil: boolean }[] = []
    for (const i of items) {
      const c = cat.byId.get(i.card_id)
      if (!c) continue
      const p = priceOf(i).price ?? 0
      copies += i.qty
      if (i.foil) foils += i.qty
      if (i.purchase_price !== null) {
        invested += i.purchase_price * i.qty
        investedValue += p * i.qty
      }
      bySet.set(c.set, (bySet.get(c.set) ?? 0) + p * i.qty)
      rows.push({ card: c, unit: p, total: p * i.qty, qty: i.qty, lang: i.lang, foil: i.foil })
    }
    rows.sort((a, b) => b.unit - a.unit)
    return {
      copies,
      foils,
      unique: owned.size,
      invested,
      investedValue,
      top: rows.slice(0, 8),
      bySet: [...bySet.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8),
    }
  }, [items, cat, priceOf, owned])

  const completion = useMemo(
    () =>
      cat.sets
        .filter((s) => s.kind === 'main')
        .map((s) => {
          const cards = cat.cards.filter((c) => c.set === s.code && !c.variant && c.supertype !== 'Token')
          const have = cards.filter((c) => owned.get(c.id)).length
          return { s, have, total: cards.length }
        }),
    [cat, owned],
  )

  const first = snapshots[0]
  const change = first && snapshots.length > 1 ? value - first.value : null
  const hour = new Date().getHours()
  const hello = hour < 6 ? 'Buenas noches' : hour < 14 ? 'Buenos días' : hour < 21 ? 'Buenas tardes' : 'Buenas noches'

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1 className="page-title">{hello}, {user?.name}</h1>
          <div className="page-sub">Precios de Cardmarket del {new Date(cat.pricesUpdatedAt).toLocaleDateString('es-ES', { day: 'numeric', month: 'long' })}</div>
        </div>
        <Link className="btn primary home-actions" to="/coleccion?tab=rapida"><Icon name="bolt" size={16} /> Entrada rápida</Link>
      </div>

      <div className="hero">
        <div className="hero-kicker">Riftbound · {new Date().getFullYear()} Vault</div>
        <div className="stat-label">Valor de tu colección</div>
        <div className="stat-value">{eur(value)}</div>
        <div className="stat-foot">
          {change !== null && (
            <span className={change >= 0 ? 'pos' : 'neg'} style={{ fontWeight: 600 }}>
              {change >= 0 ? '+' : ''}
              {eur(change)} desde {new Date(first.day).toLocaleDateString('es-ES', { day: 'numeric', month: 'short' })} ·{' '}
            </span>
          )}
          {settings.priceMode === 'langMin'
            ? langStatus.configured
              ? 'Mínimo de Cardmarket en el idioma de cada copia'
              : 'Mínimo de Cardmarket (el mínimo por idioma se activa al conectar la API de Cardmarket)'
            : settings.priceMode === 'trend'
              ? 'Precio de tendencia de Cardmarket'
              : settings.priceMode === 'avg30'
                ? 'Media de 30 días de Cardmarket'
                : 'Mínimo de Cardmarket'}
        </div>
      </div>

      <div className="grid-4 section stats-row hscroll-sm" style={{ marginTop: 16 }}>
        <div className="card"><div className="stat-label">Copias</div><div className="stat-value">{stats.copies.toLocaleString('es-ES')}</div><div className="stat-foot">{stats.foils} foil</div></div>
        <div className="card"><div className="stat-label">Cartas distintas</div><div className="stat-value">{stats.unique.toLocaleString('es-ES')}</div><div className="stat-foot">de {cat.cards.length.toLocaleString('es-ES')} existentes</div></div>
        <div className="card"><div className="stat-label">Mazos</div><div className="stat-value">{decks.length}</div><div className="stat-foot"><Link to="/mazos">Ver mazos</Link></div></div>
        <div className="card">
          <div className="stat-label">Rentabilidad</div>
          <div className={`stat-value ${stats.investedValue - stats.invested >= 0 ? 'pos' : 'neg'}`}>
            {stats.invested ? `${stats.investedValue - stats.invested >= 0 ? '+' : ''}${eur(stats.investedValue - stats.invested)}` : '—'}
          </div>
          <div className="stat-foot">{stats.invested ? `invertido ${eur(stats.invested)}` : 'añade precio de compra'}</div>
        </div>
      </div>

      {items.length === 0 ? (
        <div className="card section" style={{ textAlign: 'center', padding: 40 }}>
          <h3 style={{ fontSize: 22 }}>Empieza tu colección</h3>
          <p className="muted">Busca cartas en el catálogo o usa la entrada rápida para meter tu bulk a toda velocidad.</p>
          <div className="row" style={{ justifyContent: 'center' }}>
            <Link className="btn primary" to="/coleccion?tab=rapida">Entrada rápida</Link>
            <Link className="btn" to="/cartas">Ver catálogo</Link>
          </div>
        </div>
      ) : (
        <>
          <div className="grid-2 section">
            <div className="card">
              <div className="section-title" style={{ fontSize: 17 }}>Evolución del valor</div>
              <LineChart points={snapshots.map((s) => ({ x: s.day, y: s.value }))} />
            </div>
            <div className="card">
              <div className="section-title" style={{ fontSize: 17 }}>Valor por colección</div>
              <HBars rows={stats.bySet.map(([code, v]) => ({ label: cat.setByCode.get(code)?.name ?? code, value: v }))} format={(n) => eur(n)} />
            </div>
          </div>

          <div className="section">
            <div className="section-title">
              Tus cartas más valiosas
              <Link className="small" to="/coleccion?sort=priceDesc">Ver todas</Link>
            </div>
            <div className="cgrid ranked hscroll-sm">
              {stats.top.map((r, i) => (
                <button className="ctile" key={i} onClick={() => setOpen(r.card)}>
                  <CardImage card={r.card}>
                    <span className={`badge-own ${r.foil ? 'foil' : ''}`}>×{r.qty}</span>
                  </CardImage>
                  <div>
                    <div className="ctile-name">{r.card.name}</div>
                    <div className="ctile-meta">
                      <span>{langFlag(r.lang)}{r.foil ? ' · foil' : ''}</span>
                      <span className="num">{eur(r.unit)}</span>
                    </div>
                  </div>
                </button>
              ))}
            </div>
          </div>
        </>
      )}

      <div className="section">
        <div className="section-title">Progreso por expansión <span className="small muted">cartas base, sin variantes</span></div>
        <div className="grid-3 progress-row hscroll-sm">
          {completion.map(({ s, have, total }) => (
            <Link key={s.code} className="card" to={`/cartas?set=${s.code}`} style={{ color: 'inherit', textDecoration: 'none' }}>
              <div className="row">
                <strong>{s.name}</strong>
                <span className="spacer" />
                <span className="small muted num">{have}/{total}</span>
              </div>
              <div className="bar" style={{ marginTop: 10 }}><div style={{ width: `${total ? (have / total) * 100 : 0}%` }} /></div>
              <div className="small muted" style={{ marginTop: 6 }}>{total ? Math.round((have / total) * 100) : 0}% completado</div>
            </Link>
          ))}
        </div>
      </div>

      {open && <CardDetail key={open.id} card={open} onClose={() => setOpen(null)} />}
    </div>
  )
}
