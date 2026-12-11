import { useState } from 'react'
import { api } from '../api'
import { errText } from '../format'

export default function SignIn({ onSignedIn }: { onSignedIn: () => void }) {
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [mode, setMode] = useState<'signin' | 'forgot'>('signin')
  const [msg, setMsg] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  async function submit(e: React.FormEvent) {
    e.preventDefault(); setError(null); setMsg(null)
    try {
      if (mode === 'forgot') { await api.requestPasswordReset!(email.trim()); setMsg('If that email belongs to a staff account, a reset link is on its way.'); return }
      await api.signIn!(email.trim(), password); onSignedIn()
    } catch (err) { setError(errText(err)) }
  }
  return (
    <div className="center">
      <form className="card stack" style={{ width: 380, maxWidth: '92vw' }} onSubmit={submit}>
        <h1>Marvel Autocare</h1>
        <p className="muted" style={{ margin: 0 }}>{mode === 'signin' ? 'Staff sign in' : 'Reset your password'}</p>
        <div><label htmlFor="em">Email</label><input id="em" type="email" autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} /></div>
        {mode === 'signin' && <div><label htmlFor="pw">Password</label><input id="pw" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} /></div>}
        {msg && <div className="notice ok" role="status">{msg}</div>}
        {error && <div className="notice err">{error}</div>}
        <button className="btn primary big" type="submit">{mode === 'signin' ? 'Sign in' : 'Send reset link'}</button>
        {api.requestPasswordReset && <button type="button" className="btn ghost sm" onClick={() => { setMode(mode === 'signin' ? 'forgot' : 'signin'); setMsg(null); setError(null) }}>{mode === 'signin' ? 'Forgot password?' : 'Back to sign in'}</button>}
      </form>
    </div>
  )
}

// Shown after opening an invite or password-reset link from email.
export function SetPassword({ onDone }: { onDone: () => void }) {
  const [pw, setPw] = useState('')
  const [pw2, setPw2] = useState('')
  const [error, setError] = useState<string | null>(null)
  async function submit(e: React.FormEvent) {
    e.preventDefault(); setError(null)
    try { await api.setPassword!(pw); onDone() } catch (err) { setError(errText(err)) }
  }
  return (
    <div className="center">
      <form className="card stack" style={{ width: 380, maxWidth: '92vw' }} onSubmit={submit}>
        <h1>Set your password</h1>
        <p className="muted" style={{ margin: 0 }}>Choose a password for your Marvel Autocare staff account.</p>
        <div><label htmlFor="sp1">New password (at least 8 characters)</label><input id="sp1" type="password" autoComplete="new-password" value={pw} onChange={(e) => setPw(e.target.value)} /></div>
        <div><label htmlFor="sp2">Type it again</label><input id="sp2" type="password" autoComplete="new-password" value={pw2} onChange={(e) => setPw2(e.target.value)} /></div>
        {error && <div className="notice err">{error}</div>}
        <button className="btn primary big" type="submit" disabled={pw.length < 8 || pw !== pw2}>Save password</button>
      </form>
    </div>
  )
}
