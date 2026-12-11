import { useState } from 'react'
import { api } from '../api'
import { useApp } from '../App'
import { errText } from '../format'

const roleLabel = { owner: 'Owner', manager: 'Manager', counter: 'Counter staff' }

export default function Account() {
  const { me } = useApp()
  const [pin, setPin] = useState('')
  const [pin2, setPin2] = useState('')
  const [pw, setPw] = useState('')
  const [msg, setMsg] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  async function run(fn: () => Promise<unknown>, done: string) {
    setMsg(null); setError(null)
    try { await fn(); setMsg(done) } catch (e) { setError(errText(e)) }
  }
  const pinOk = /^[0-9]{4,6}$/.test(pin) && pin === pin2
  return (
    <div className="stack" style={{ maxWidth: 560 }}>
      <h1>My account</h1>
      <div className="card stack" style={{ gap: 4 }}>
        <b style={{ fontSize: 18 }}>{me.full_name}</b>
        <span className="muted">{roleLabel[me.role]}{me.branch_name ? ` · ${me.branch_name}` : ''}</span>
      </div>
      {msg && <div className="notice ok" role="status">{msg}</div>}
      {error && <div className="notice err">{error}</div>}
      {me.role !== 'counter' && (
        <div className="card stack">
          <h2>Approval PIN</h2>
          <p className="small muted" style={{ margin: 0 }}>Used to approve discounts on the counter screen. 4 to 6 digits. Don't share it with counter staff.</p>
          <div className="row" style={{ alignItems: 'flex-end' }}>
            <div style={{ flex: '1 1 140px' }}><label htmlFor="pin1">New PIN</label><input id="pin1" type="password" inputMode="numeric" autoComplete="new-password" value={pin} onChange={(e) => setPin(e.target.value.replace(/\D/g, '').slice(0, 6))} /></div>
            <div style={{ flex: '1 1 140px' }}><label htmlFor="pin2">Type it again</label><input id="pin2" type="password" inputMode="numeric" autoComplete="new-password" value={pin2} onChange={(e) => setPin2(e.target.value.replace(/\D/g, '').slice(0, 6))} /></div>
            <button className="btn primary" disabled={!pinOk} onClick={() => run(async () => { await api.setMyPin(pin); setPin(''); setPin2('') }, 'PIN saved.')}>Save PIN</button>
          </div>
          {pin2.length >= 4 && pin !== pin2 && <span className="small" style={{ color: 'var(--danger, #b42318)' }}>The two PINs don't match.</span>}
        </div>
      )}
      {api.setPassword && (
        <div className="card stack">
          <h2>Password</h2>
          <div className="row" style={{ alignItems: 'flex-end' }}>
            <div style={{ flex: '1 1 220px' }}><label htmlFor="npw">New password (at least 8 characters)</label><input id="npw" type="password" autoComplete="new-password" value={pw} onChange={(e) => setPw(e.target.value)} /></div>
            <button className="btn" disabled={pw.length < 8} onClick={() => run(async () => { await api.setPassword!(pw); setPw('') }, 'Password changed.')}>Change password</button>
          </div>
        </div>
      )}
      {api.mode === 'demo' && <p className="small muted">Demo: passwords and sign-in work in the live system. Here you switch users with the menu at the top.</p>}
    </div>
  )
}
