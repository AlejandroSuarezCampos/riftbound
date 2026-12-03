import { lazy, Suspense, useEffect } from 'react'
import { HashRouter, NavLink, Navigate, Route, Routes, useLocation, useNavigate } from 'react-router-dom'
import { Icon, Logo, Spinner, Toasts } from './components/ui'
import { Trails, type Section } from './components/Trails'
import { backend } from './lib/backend'
import { haptic, useScrollFlag } from './lib/hooks'
import Login from './pages/Login'
import { PLAY_ENABLED } from './game/config'
import { StoreProvider, useStore } from './store'

const Home = lazy(() => import('./pages/Home'))
const Catalog = lazy(() => import('./pages/Catalog'))
const Collection = lazy(() => import('./pages/Collection'))
const Decks = lazy(() => import('./pages/Decks'))
const DeckEditor = lazy(() => import('./pages/DeckEditor'))
const Playmat = lazy(() => import('./pages/Playmat'))
const Settings = lazy(() => import('./pages/Settings'))
// Riftvault Play: módulo aislado, solo se descarga si VITE_ENABLE_TABLE=true
const Play = PLAY_ENABLED ? lazy(() => import('./game')) : () => null

/** Fondo líquido iridiscente del estilo Wrapped (oculto en el estilo minimal) */
function Aurora() {
  return (
    <div className="aurora" aria-hidden>
      <span className="b1" />
      <span className="b2" />
      <span className="b3" />
      <span className="b4" />
    </div>
  )
}

const LINKS = [
  { to: '/', label: 'Inicio', icon: 'home' as const, end: true },
  { to: '/cartas', label: 'Cartas', icon: 'cards' as const },
  { to: '/coleccion', label: 'Colección', icon: 'box' as const },
  { to: '/mazos', label: 'Mazos', icon: 'deck' as const },
]
const NAV_LINKS = PLAY_ENABLED ? [...LINKS, { to: '/jugar', label: 'Jugar', icon: 'mat' as const, end: false }] : LINKS

const SECTIONS: [RegExp, Section][] = [
  [/^\/cartas/, 'cards'],
  [/^\/coleccion/, 'collection'],
  [/^\/mazos/, 'decks'],
  [/^\/ajustes/, 'settings'],
]

const TITLES: [RegExp, string][] = [
  [/^\/$/, 'Inicio'],
  [/^\/cartas/, 'Cartas'],
  [/^\/coleccion/, 'Colección'],
  [/^\/mazos\/.+\/tapete/, 'Tapete'],
  [/^\/mazos\/.+/, 'Mazo'],
  [/^\/mazos/, 'Mazos'],
  [/^\/ajustes/, 'Ajustes'],
  [/^\/jugar/, 'Jugar'],
]

function Shell() {
  const { user, authReady, catalog, loading } = useStore()
  const nav = useNavigate()
  const loc = useLocation()
  useScrollFlag()
  // como en una app: cada pantalla empieza arriba
  useEffect(() => {
    window.scrollTo({ top: 0 })
  }, [loc.pathname])
  const title = TITLES.find(([r]) => r.test(loc.pathname))?.[1] ?? ''
  const section: Section = !user ? 'login' : (SECTIONS.find(([r]) => r.test(loc.pathname))?.[1] ?? 'home')
  useEffect(() => {
    document.documentElement.setAttribute('data-section', section)
  }, [section])
  const quick = loc.pathname === '/coleccion' && loc.search.includes('tab=rapida')
  if (!authReady || (user && !catalog)) {
    return (
      <div className="center" style={{ minHeight: '100vh' }}>
        <Spinner />
      </div>
    )
  }
  if (!user)
    return (
      <>
        <Aurora />
        <Trails section="login" />
        <Login />
      </>
    )
  return (
    <>
      <Aurora />
      <Trails key={section} section={section} />
      <header className="nav">
        <div className="nav-inner">
          <NavLink to="/" className="brand">
            <Logo /> <span className="brand-name">Riftvault</span>
          </NavLink>
          <div className="nav-title" aria-hidden>{title}</div>
          <nav className="nav-links">
            {NAV_LINKS.map((l) => (
              <NavLink key={l.to} to={l.to} end={l.end} className={({ isActive }) => `nav-link ${isActive ? 'active' : ''}`}>
                {l.label}
              </NavLink>
            ))}
          </nav>
          <div className="nav-right">
            {backend.mode === 'local' && <span className="chip warn hide-sm">Modo local</span>}
            {PLAY_ENABLED && (
              <NavLink to="/jugar" className="btn icon show-sm" aria-label="Jugar" title="Jugar">
                <Icon name="mat" size={18} />
              </NavLink>
            )}
            <button className="avatar" onClick={() => nav('/ajustes')} title="Ajustes" aria-label="Ajustes">
              {(user.name || user.email)[0]?.toUpperCase()}
            </button>
          </div>
        </div>
      </header>
      <main key={loc.pathname} className="screen">
        {loading ? (
          <div className="center"><Spinner /></div>
        ) : (
          <Suspense fallback={<div className="center"><Spinner /></div>}>
            <Routes>
              <Route path="/" element={<Home />} />
              <Route path="/cartas" element={<Catalog />} />
              <Route path="/coleccion" element={<Collection />} />
              <Route path="/mazos" element={<Decks />} />
              <Route path="/mazos/:id" element={<DeckEditor />} />
              <Route path="/mazos/:id/tapete" element={<Playmat />} />
              <Route path="/ajustes" element={<Settings />} />
              {PLAY_ENABLED && <Route path="/jugar/*" element={<Play />} />}
              <Route path="*" element={<Navigate to="/" replace />} />
            </Routes>
          </Suspense>
        )}
      </main>
      <nav className="tabbar" aria-label="Navegación">
        {LINKS.slice(0, 2).map((l) => (
          <NavLink key={l.to} to={l.to} end={l.end} onClick={() => haptic()} className={({ isActive }) => (isActive ? 'active' : '')}>
            <Icon name={l.icon} size={22} />
            <span>{l.label}</span>
          </NavLink>
        ))}
        <button
          className={`tab-fab ${quick ? 'on' : ''}`}
          onClick={() => {
            haptic(12)
            nav('/coleccion?tab=rapida')
          }}
          aria-label="Entrada rápida"
        >
          <Icon name="plus" size={26} />
        </button>
        {LINKS.slice(2).map((l) => (
          <NavLink
            key={l.to}
            to={l.to}
            end={l.end}
            onClick={() => haptic()}
            className={({ isActive }) => (isActive && !(l.to === '/coleccion' && quick) ? 'active' : '')}
          >
            <Icon name={l.icon} size={22} />
            <span>{l.label}</span>
          </NavLink>
        ))}
      </nav>
    </>
  )
}

export default function App() {
  return (
    <StoreProvider>
      <HashRouter>
        <Shell />
      </HashRouter>
      <Toasts />
    </StoreProvider>
  )
}
