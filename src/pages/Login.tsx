import { useState, type FormEvent } from 'react'
import { backend } from '../lib/backend'
import { Logo } from '../components/ui'

export default function Login() {
  const [mode, setMode] = useState<'in' | 'up' | 'reset'>('in')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [info, setInfo] = useState('')

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    setBusy(true)
    setError('')
    setInfo('')
    try {
      if (mode === 'in') await backend.signIn(email.trim(), password)
      else if (mode === 'up') {
        const r = await backend.signUp(email.trim(), password, name.trim())
        if (r.needsConfirmation) setInfo('Te hemos enviado un email para confirmar la cuenta. Ábrelo y vuelve aquí.')
      } else {
        await backend.resetPassword(email.trim())
        setInfo('Si existe una cuenta con ese email, recibirás un enlace para cambiar la contraseña.')
      }
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="auth-wrap">
      <div className="auth">
        <div style={{ display: 'grid', placeItems: 'center' }}>
          <Logo size={64} />
        </div>
        <h1>Riftvault</h1>
        <p className="muted" style={{ fontSize: 17, margin: 0 }}>Tu colección de Riftbound, sus precios y tus mazos. Todo en un sitio.</p>

        <form onSubmit={submit}>
          {backend.mode === 'local' && (
            <div className="notice warn">
              <strong>Modo local.</strong> Supabase aún no está configurado: la cuenta y los datos se guardan solo en este navegador.
            </div>
          )}
          {mode === 'up' && <input className="input" placeholder="Nombre" value={name} onChange={(e) => setName(e.target.value)} autoComplete="name" />}
          <input className="input" type="email" placeholder="Email" required value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="email" />
          {mode !== 'reset' && (
            <input
              className="input"
              type="password"
              placeholder="Contraseña"
              required
              minLength={6}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              autoComplete={mode === 'up' ? 'new-password' : 'current-password'}
            />
          )}
          {error && <div className="notice err">{error}</div>}
          {info && <div className="notice">{info}</div>}
          <button className="btn primary lg block" disabled={busy}>
            {busy ? 'Un momento…' : mode === 'in' ? 'Iniciar sesión' : mode === 'up' ? 'Crear cuenta' : 'Enviar enlace'}
          </button>
          {backend.mode === 'supabase' && mode !== 'reset' && (
            <>
              <div className="divider">o</div>
              <button type="button" className="btn lg block" onClick={() => backend.signInWithGoogle().catch((e) => setError(e.message))}>
                <svg width="18" height="18" viewBox="0 0 48 48" aria-hidden>
                  <path fill="#FFC107" d="M43.6 20.5H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3 0 5.8 1.1 7.9 3l5.7-5.7C34 6.1 29.3 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.3-.1-2.4-.4-3.5z" />
                  <path fill="#FF3D00" d="m6.3 14.7 6.6 4.8C14.7 15.1 19 12 24 12c3 0 5.8 1.1 7.9 3l5.7-5.7C34 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z" />
                  <path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-8l-6.5 5C9.5 39.6 16.2 44 24 44z" />
                  <path fill="#1976D2" d="M43.6 20.5H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C37 39.2 44 34 44 24c0-1.3-.1-2.4-.4-3.5z" />
                </svg>
                Continuar con Google
              </button>
            </>
          )}
        </form>
        <div className="small muted" style={{ marginTop: 22, display: 'flex', flexDirection: 'column', gap: 6 }}>
          {mode === 'in' ? (
            <>
              <span>¿No tienes cuenta? <a href="#" onClick={(e) => (e.preventDefault(), setMode('up'))}>Crear una</a></span>
              {backend.mode === 'supabase' && <a href="#" onClick={(e) => (e.preventDefault(), setMode('reset'))}>He olvidado mi contraseña</a>}
            </>
          ) : (
            <span>¿Ya tienes cuenta? <a href="#" onClick={(e) => (e.preventDefault(), setMode('in'))}>Inicia sesión</a></span>
          )}
        </div>
      </div>
    </div>
  )
}
