import { lazy, Suspense } from 'react'
import { HashRouter, NavLink, Navigate, Route, Routes, useNavigate } from 'react-router-dom'
import { Icon, Logo, Spinner, Toasts } from './components/ui'
import { backend } from './lib/backend'
import Login from './pages/Login'
import { StoreProvider, useStore } from './store'

const Home = lazy(() => import('./pages/Home'))
const Catalog = lazy(() => import('./pages/Catalog'))
const Collection = lazy(() => import('./pages/Collection'))
const Decks = lazy(() => import('./pages/Decks'))
const DeckEditor = lazy(() => import('./pages/DeckEditor'))
const Settings = lazy(() => import('./pages/Settings'))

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

function Shell() {
  const { user, authReady, catalog, loading } = useStore()
  const nav = useNavigate()
  if (!authReady || (user && !catalog)) {
    return (
      <div className="center" style={{ minHeight: '100vh' }}>
        <Spinner />
      </div>
    )
  }
  if (!user) return <><Aurora /><Login /></>
  return (
    <>
      <Aurora />
      <header className="nav">
        <div className="nav-inner">
          <NavLink to="/" className="brand">
            <Logo /> Riftvault
          </NavLink>
          <nav className="nav-links">
            {LINKS.map((l) => (
              <NavLink key={l.to} to={l.to} end={l.end} className={({ isActive }) => `nav-link ${isActive ? 'active' : ''}`}>
                {l.label}
              </NavLink>
            ))}
          </nav>
          <div className="nav-right">
            {backend.mode === 'local' && <span className="chip warn hide-sm">Modo local</span>}
            <button className="avatar" onClick={() => nav('/ajustes')} title="Ajustes" aria-label="Ajustes">
              {(user.name || user.email)[0]?.toUpperCase()}
            </button>
          </div>
        </div>
      </header>
      <main>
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
              <Route path="/ajustes" element={<Settings />} />
              <Route path="*" element={<Navigate to="/" replace />} />
            </Routes>
          </Suspense>
        )}
      </main>
      <nav className="tabbar">
        {[...LINKS, { to: '/ajustes', label: 'Ajustes', icon: 'gear' as const, end: false }].map((l) => (
          <NavLink key={l.to} to={l.to} end={l.end} className={({ isActive }) => (isActive ? 'active' : '')}>
            <Icon name={l.icon} size={22} />
            {l.label}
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
