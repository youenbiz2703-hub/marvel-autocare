import { createContext, useCallback, useContext, useEffect, useState } from 'react'
import { api, type Me } from './api'
import { errText } from './format'
import Counter from './screens/Counter'
import Register from './screens/Register'
import Sell from './screens/Sell'
import Approvals from './screens/Approvals'
import Reports from './screens/Reports'
import Settings from './screens/Settings'
import CustomerPage, { PublicCustomerPage } from './screens/CustomerPage'
import Import from './screens/Import'
import SignIn, { SetPassword } from './screens/SignIn'
import Account from './screens/Account'
import Queue from './screens/Queue'
import Inbox from './screens/Inbox'
import Marketing from './screens/Marketing'
import Cameras from './screens/Cameras'

export type View = 'counter' | 'queue' | 'register' | 'sell' | 'approvals' | 'inbox' | 'reports' | 'marketing' | 'cameras' | 'settings' | 'import' | 'account' | 'customer-page'
interface Ctx {
  me: Me
  go: (v: View) => void
  customerId: string | null
  setCustomerId: (id: string | null) => void
  sellFor: { customerId: string | null; vehicleId: string | null }
  setSellFor: (s: { customerId: string | null; vehicleId: string | null }) => void
  pageToken: string | null
  setPageToken: (t: string | null) => void
  bump: () => void
  tick: number
}
const AppCtx = createContext<Ctx | null>(null)
export const useApp = () => useContext(AppCtx)!

const NAV: { v: View; label: string; roles: Me['role'][] }[] = [
  { v: 'counter', label: 'Customers', roles: ['counter', 'manager', 'owner'] },
  { v: 'queue', label: 'Wash queue', roles: ['owner', 'manager', 'counter'] },
  { v: 'register', label: 'Register', roles: ['counter', 'manager', 'owner'] },
  { v: 'sell', label: 'Sell', roles: ['counter', 'manager', 'owner'] },
  { v: 'approvals', label: 'Approvals', roles: ['counter', 'manager', 'owner'] },
  { v: 'inbox', label: 'Messages', roles: ['counter', 'manager', 'owner'] },
  { v: 'reports', label: 'Reports', roles: ['manager', 'owner'] },
  { v: 'marketing', label: 'Marketing', roles: ['manager', 'owner'] },
  { v: 'cameras', label: 'Cameras', roles: ['manager', 'owner'] },
  { v: 'settings', label: 'Packages and staff', roles: ['owner'] },
  { v: 'import', label: 'Import old data', roles: ['owner'] },
  { v: 'account', label: 'My account', roles: ['owner', 'manager', 'counter'] },
]
const isView = (h: string): h is View => NAV.some((n) => n.v === h)

// Customers open /c/<personal code> from their link or QR code: no staff login.
const publicToken = location.pathname.match(/\/c\/([a-f0-9]{64})\/?$/)?.[1] ?? null
// HitPay sends the payer back to /paid. Customers who paid from their own page go
// straight back to it (remembered in this browser only, never sent to HitPay).
const paidReturn = /\/paid\/?$/.test(location.pathname)

function PaidPage() {
  const params = new URLSearchParams(location.search)
  const status = (params.get('status') ?? '').toLowerCase()
  const failed = status !== '' && status !== 'completed' && status !== 'succeeded'
  let back: string | null = null
  try { back = sessionStorage.getItem('marvel:return') } catch { /* private mode */ }
  const ok = back && /^\/c\/[a-f0-9]{64}\/?$/.test(back)
  useEffect(() => { if (ok && !failed) location.replace(back!) }, [])
  return (
    <div className="center"><div className="card stack" style={{ maxWidth: 420, textAlign: 'center' }}>
      <h2>{failed ? 'Payment not completed' : 'Thank you'}</h2>
      <p className="muted" style={{ margin: 0 }}>{failed
        ? 'Nothing was charged. You can try again, or pay at the counter.'
        : ok ? 'Payment received. Taking you back to your page…' : 'Payment received. It is being confirmed with the shop now. You can close this page.'}</p>
      {ok && <div><a className="btn" href={back!}>Back to my page</a></div>}
    </div></div>
  )
}

export default function App() {
  const [ready, setReady] = useState(false)
  const [fatal, setFatal] = useState<string | null>(null)
  const [me, setMe] = useState<Me | null>(null)
  const [view, setView] = useState<View>(() => {
    const h = location.hash.replace('#', '')
    return isView(h) ? h : 'counter'
  })
  const [customerId, setCustomerId] = useState<string | null>(null)
  const [sellFor, setSellFor] = useState<{ customerId: string | null; vehicleId: string | null }>({ customerId: null, vehicleId: null })
  const [pageToken, setPageToken] = useState<string | null>(null)
  const [tick, setTick] = useState(0)
  const [pending, setPending] = useState(0)
  const [unread, setUnread] = useState(0)
  const [demoUser, setDemoUser] = useState(api.demoUsers?.[0].id ?? '')
  const [needPassword, setNeedPassword] = useState(!!api.passwordSetupNeeded)

  const bump = useCallback(() => setTick((t) => t + 1), [])
  const go = useCallback((v: View) => { setView(v); try { history.replaceState(null, '', '#' + v) } catch { /* sandboxed */ } window.scrollTo(0, 0) }, [])

  useEffect(() => {
    const onHash = () => { const h = location.hash.replace('#', ''); if (isView(h)) setView(h) }
    window.addEventListener('hashchange', onHash)
    return () => window.removeEventListener('hashchange', onHash)
  }, [])

  useEffect(() => {
    const slow = setTimeout(() => setFatal('Timed out after 60 seconds while loading the database files.'), 60000)
    api.ready().then(() => (publicToken ? null : api.me())).then((m) => { clearTimeout(slow); setFatal(null); setMe(m); setReady(true) }).catch((e) => { clearTimeout(slow); setFatal(errText(e)) })
  }, [])

  useEffect(() => {
    if (!me || publicToken) return
    api.approvals(true).then((a) => setPending(a.length)).catch(() => setPending(0))
    api.chatThreads().then((t) => setUnread(t.reduce((n, x) => n + x.unread, 0))).catch(() => setUnread(0))
  }, [me, tick])
  // new customer messages show up without anyone pressing anything
  useEffect(() => {
    if (!me) return
    const t = setInterval(() => api.chatThreads().then((x) => setUnread(x.reduce((n, y) => n + y.unread, 0))).catch(() => {}), 30000)
    return () => clearInterval(t)
  }, [me])

  async function switchDemo(id: string) {
    setDemoUser(id)
    await api.switchUser?.(id)
    const m = await api.me()
    setMe(m)
    if (m && !NAV.find((n) => n.v === view)?.roles.includes(m.role)) go('counter')
    bump()
  }

  if (fatal) return (
    <div className="center"><div className="card stack" style={{ maxWidth: 520 }}>
      <h2>The demo database could not start here</h2>
      <p className="muted" style={{ margin: 0 }}>This demo runs a small Postgres database inside the browser. Some viewers block that. Try opening the page in Chrome or Edge on a computer, or run the app from its source folder with <code>npm install</code> then <code>npm run dev</code>.</p>
      <p className="small muted" style={{ margin: 0 }}>Detail: {fatal}</p>
    </div></div>
  )
  if (paidReturn) return <PaidPage />
  if (ready && publicToken) return <PublicCustomerPage token={publicToken} />
  if (!ready) return <div className="center"><div className="stack" style={{ alignItems: 'center' }}><div className="spinner" /><span className="muted">Starting the database…</span></div></div>
  if (me && needPassword) return <SetPassword onDone={() => setNeedPassword(false)} />
  if (!me) return <SignIn onSignedIn={async () => setMe(await api.me())} />

  const ctx: Ctx = { me, go, customerId, setCustomerId, sellFor, setSellFor, pageToken, setPageToken, bump, tick }
  const allowed = NAV.filter((n) => n.roles.includes(me.role))
  const roleName = { owner: 'Owner', manager: 'Manager', counter: 'Counter staff' }[me.role]

  return (
    <AppCtx.Provider value={ctx}>
      {api.mode === 'demo' && (
        <div className="demo">
          <b>Demo with sample data.</b>
          <span>It runs the real Phase 1 and Phase 2 rules in your browser. Nothing is saved; reload to start again.</span>
          <span className="row" style={{ marginLeft: 'auto' }}>
            <label htmlFor="who" style={{ margin: 0, color: 'inherit' }}>Signed in as</label>
            <select id="who" value={demoUser} onChange={(e) => switchDemo(e.target.value)} style={{ height: 34, width: 'auto' }}>
              {api.demoUsers!.map((u) => <option key={u.id} value={u.id}>{u.label}</option>)}
            </select>
          </span>
        </div>
      )}
      <header className="topbar">
        <span className="brand">Marvel Autocare</span>
        <span className="pill">{roleName} · {me.branch_name}</span>
        <nav className="nav" aria-label="Main">
          {allowed.map((n) => (
            <a key={n.v} href={'#' + n.v} className={view === n.v ? 'on' : ''} onClick={(e) => { e.preventDefault(); go(n.v) }}>
              {n.label}{n.v === 'approvals' && pending > 0 && me.role !== 'counter' && <span className="badge">{pending}</span>}{n.v === 'inbox' && unread > 0 && <span className="badge">{unread}</span>}
            </a>
          ))}
        </nav>
        {api.mode === 'live' && <button className="btn sm" onClick={async () => { await api.signOut?.(); setMe(null) }}>Sign out</button>}
      </header>
      <main className="page">
        {view === 'counter' && <Counter />}
        {view === 'queue' && <Queue />}
        {view === 'register' && <Register />}
        {view === 'sell' && <Sell />}
        {view === 'approvals' && <Approvals />}
        {view === 'inbox' && <Inbox />}
        {view === 'reports' && (me.role !== 'counter' ? <Reports /> : <Counter />)}
        {view === 'marketing' && (me.role !== 'counter' ? <Marketing /> : <Counter />)}
        {view === 'cameras' && (me.role !== 'counter' ? <Cameras /> : <Counter />)}
        {view === 'settings' && (me.role === 'owner' ? <Settings /> : <Counter />)}
        {view === 'import' && (me.role === 'owner' ? <Import /> : <Counter />)}
        {view === 'account' && <Account />}
        {view === 'customer-page' && <CustomerPage />}
      </main>
    </AppCtx.Provider>
  )
}
