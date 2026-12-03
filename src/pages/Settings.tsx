import { backend } from '../lib/backend'
import { CONDITIONS, LANGUAGES } from '../lib/constants'
import type { Condition, PriceMode, UserSettings } from '../lib/types'
import { Icon, Segmented } from '../components/ui'
import { useCatalog, useStore } from '../store'

export default function Settings() {
  const cat = useCatalog()
  const { settings, setSettings, user, langStatus, refreshLangPrices, items } = useStore()
  const priceModes: { value: PriceMode; label: string; desc: string }[] = [
    { value: 'langMin', label: 'Mínimo en el idioma de cada copia', desc: 'La oferta más barata en Cardmarket del idioma (y foil) que registraste. Si no está disponible, usa el mínimo general.' },
    { value: 'low', label: 'Mínimo general', desc: 'El "Desde" de Cardmarket, sin distinguir idioma.' },
    { value: 'trend', label: 'Tendencia', desc: 'Precio de tendencia de Cardmarket.' },
    { value: 'avg30', label: 'Media 30 días', desc: 'Precio medio de venta de los últimos 30 días.' },
  ]
  return (
    <div className="page" style={{ maxWidth: 760 }}>
      <div className="page-head">
        <div>
          <h1 className="page-title">Ajustes</h1>
          <div className="page-sub">{user?.email}</div>
        </div>
        <button className="btn" onClick={() => backend.signOut().then(() => (window.location.hash = '#/'))}><Icon name="logout" size={16} /> Cerrar sesión</button>
      </div>

      <div className="section-title">Apariencia</div>
      <div className="card row settings-row" style={{ marginBottom: 12 }}>
        <span style={{ flex: 1 }}>Estilo</span>
        <Segmented<UserSettings['style']>
          value={settings.style}
          onChange={(style) => setSettings({ style })}
          options={[
            { value: 'wrapped', label: 'Wrapped' },
            { value: 'minimal', label: 'Minimal' },
          ]}
        />
      </div>
      <div className="card row settings-row" style={settings.style === 'wrapped' ? { opacity: 0.5, pointerEvents: 'none' } : undefined}>
        <span style={{ flex: 1 }}>
          Tema
          {settings.style === 'wrapped' && <span className="small muted" style={{ display: 'block' }}>El estilo Wrapped siempre es oscuro</span>}
        </span>
        <Segmented<UserSettings['theme']>
          value={settings.theme}
          onChange={(theme) => setSettings({ theme })}
          options={[
            { value: 'system', label: 'Sistema' },
            { value: 'light', label: 'Claro' },
            { value: 'dark', label: 'Oscuro' },
          ]}
        />
      </div>

      <div className="section-title section">Precios</div>
      <div className="list">
        {priceModes.map((m) => (
          <label key={m.value} className="list-row clickable" style={{ alignItems: 'flex-start' }}>
            <input type="radio" name="pm" checked={settings.priceMode === m.value} onChange={() => setSettings({ priceMode: m.value })} style={{ marginTop: 4 }} />
            <div className="list-main">
              <div style={{ fontWeight: 500 }}>{m.label}</div>
              <div className="small muted">{m.desc}</div>
            </div>
          </label>
        ))}
      </div>
      <div className={`notice ${langStatus.configured ? '' : 'warn'}`} style={{ marginTop: 12 }}>
        {backend.mode === 'local' ? (
          <>El mínimo por idioma necesita Supabase y la API de Cardmarket. Mientras tanto se usa el mínimo general.</>
        ) : langStatus.configured ? (
          <div className="row wrap">
            <span style={{ flex: 1 }}>API de Cardmarket conectada: precios por idioma activos (se refrescan cada 24 h).</span>
            <button className="btn sm" onClick={() => refreshLangPrices(true)} disabled={langStatus.loading || !items.length}>
              {langStatus.loading ? 'Actualizando…' : 'Forzar actualización'}
            </button>
          </div>
        ) : (
          <>La API de Cardmarket aún no está conectada, así que se usa el mínimo general. Mira el README para añadir tus claves de Cardmarket a Supabase.</>
        )}
      </div>

      <div className="section-title section">Valores por defecto al añadir cartas</div>
      <div className="card grid-2">
        <label className="field">
          <span>Idioma</span>
          <select className="select" value={settings.defaultLang} onChange={(e) => setSettings({ defaultLang: e.target.value })}>
            {LANGUAGES.map((l) => <option key={l.code} value={l.code}>{l.name}</option>)}
          </select>
        </label>
        <label className="field">
          <span>Estado</span>
          <select className="select" value={settings.defaultCondition} onChange={(e) => setSettings({ defaultCondition: e.target.value as Condition })}>
            {CONDITIONS.map((c) => <option key={c.code} value={c.code}>{c.code} · {c.name}</option>)}
          </select>
        </label>
      </div>

      <div className="section-title section">Datos</div>
      <div className="card small muted stack" style={{ gap: 6 }}>
        <div>Catálogo: <b style={{ color: 'var(--text)' }}>{cat.cards.length.toLocaleString('es-ES')}</b> cartas en <b style={{ color: 'var(--text)' }}>{cat.sets.length}</b> colecciones (incluye promos de Nexus Night, bundles, Prize Wall, eventos y productos especiales). Actualizado el {new Date(cat.generatedAt).toLocaleDateString('es-ES')}.</div>
        <div>Precios: guía de precios de Cardmarket del {new Date(cat.pricesUpdatedAt).toLocaleString('es-ES')}. Se actualiza automáticamente cada día.</div>
        <div>Almacenamiento: {backend.mode === 'supabase' ? 'Supabase (sincronizado entre dispositivos)' : 'este navegador (modo local)'}.</div>
        <div>Datos de cartas: Cardmarket, TCGplayer y Riftcodex. Riftbound es una marca de Riot Games; esta web no está afiliada.</div>
      </div>
    </div>
  )
}
