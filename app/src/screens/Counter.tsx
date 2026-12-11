import { useEffect, useState } from 'react'
import { api, type BodyType, type CustomerDetail, type CustomerHit } from '../api'
import { useApp } from '../App'
import CustomerLink from './CustomerLink'
import { bodyLabel, dateOnly, errText, when } from '../format'

export default function Counter() {
  const { customerId, setCustomerId, go, tick } = useApp()
  const [term, setTerm] = useState('')
  const [hits, setHits] = useState<CustomerHit[]>([])
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    const t = setTimeout(() => {
      if (term.trim().length < 2) { setHits([]); return }
      api.searchCustomers(term).then(setHits).catch((e) => setError(errText(e)))
    }, 200)
    return () => clearTimeout(t)
  }, [term, tick])

  return (
    <div className="split">
      <section className="side" aria-label="Find customer">
        <div>
          <label htmlFor="search">Find customer</label>
          <input id="search" className="search" value={term} onChange={(e) => setTerm(e.target.value)} placeholder="Car plate, phone or name" autoFocus />
          <p className="small muted" style={{ margin: '6px 0 0' }}>Try "ABC", "012" or "Lim"</p>
        </div>
        {error && <div className="notice err">{error}</div>}
        {hits.map((h) => (
          <button key={h.customer_id} className={'hit' + (h.customer_id === customerId ? ' on' : '')} onClick={() => setCustomerId(h.customer_id)}>
            <span className="row between"><b style={{ fontSize: 16 }}>{h.full_name}</b>{h.active_packages > 0 && <span className="tag">{h.active_packages} package{h.active_packages > 1 ? 's' : ''}</span>}</span>
            <span className="small muted">{h.plates.join(', ')} · {h.phone}</span>
          </button>
        ))}
        {term.trim().length >= 2 && hits.length === 0 && <p className="muted small">No customer found.</p>}
        <button className="btn ghost big" onClick={() => go('register')}>+ Register new customer</button>
      </section>
      <section className="main">
        {customerId ? <Profile id={customerId} /> : (
          <div className="card muted">Search for a customer to see their packages and history.</div>
        )}
      </section>
    </div>
  )
}

function Profile({ id }: { id: string }) {
  const { go, setSellFor, bump, tick, me } = useApp()
  const [c, setC] = useState<CustomerDetail | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [msg, setMsg] = useState<string | null>(null)
  const [carFor, setCarFor] = useState<Record<string, string>>({})
  const [busy, setBusy] = useState(false)
  const [addCar, setAddCar] = useState(false)
  const [moveFor, setMoveFor] = useState<string | null>(null)
  const [showLink, setShowLink] = useState(false)

  const load = () => api.customer(id).then((d) => { setC(d); setError(null) }).catch((e) => setError(errText(e)))
  useEffect(() => { setMsg(null) }, [id])
  useEffect(() => { load() }, [id, tick])

  if (error) return <div className="notice err">{error}</div>
  if (!c) return <div className="card"><div className="spinner" /></div>

  const activeCars = c.vehicles.filter((v) => v.active)
  const plateOf = (vid: string | null) => c.vehicles.find((v) => v.id === vid)?.plate ?? ''

  async function use(pkgId: string, defaultCar: string) {
    const vehicleId = carFor[pkgId] ?? defaultCar
    setBusy(true); setError(null); setMsg(null)
    try {
      const left = await api.usePackage(pkgId, vehicleId)
      setMsg(`Done. ${left} left on this package (${plateOf(vehicleId)}).`)
      await load(); bump()
    } catch (e) { setError(errText(e)) } finally { setBusy(false) }
  }

  return (
    <>
      <div className="card stack">
        <div className="row between" style={{ alignItems: 'flex-start' }}>
          <div className="stack" style={{ gap: 4 }}>
            <h1>{c.full_name}</h1>
            <span className="muted">{c.phone} · Customer since {dateOnly(c.created_at)}</span>
          </div>
          <div className="row">
            <button className="btn" onClick={() => { setSellFor({ customerId: c.id, vehicleId: activeCars[0]?.id ?? null }); go('sell') }}>Sell to this customer</button>
            <button className="btn" onClick={() => setShowLink((x) => !x)}>{showLink ? 'Hide QR code' : 'Customer page & QR'}</button>
          </div>
        </div>
        <div className="row">
          {c.vehicles.map((v, i) => (
            <span key={v.id} className={'chip' + (i === 0 ? ' dark' : '')} title={v.active ? '' : 'Waiting for manager approval'}>
              {v.plate} · {v.brand_model ?? 'Car'} · {bodyLabel[v.body_type]}{!v.active && ' · waiting for approval'}
            </span>
          ))}
          <button className="btn sm ghost" onClick={() => setAddCar((x) => !x)}>+ Add car</button>
        </div>
        {addCar && <AddCar customerId={c.id} role={me.role} onDone={(m) => { setAddCar(false); setMsg(m); load(); bump() }} />}
        {c.consent_source === 'legacy_import' && (
          <div className="notice warn row between">
            <span>Brought over from the old system. Please explain the privacy notice to the customer, then press Customer agreed.</span>
            <button className="btn sm warn" onClick={async () => { try { await api.confirmConsent(c.id); setMsg('Privacy notice confirmed.'); load() } catch (e) { setError(errText(e)) } }}>Customer agreed</button>
          </div>
        )}
        <label className="row small" style={{ flexWrap: 'nowrap', gap: 8, cursor: 'pointer' }}>
          <input type="checkbox" checked={!!c.marketing_opt_in} style={{ width: 18, height: 18 }}
            onChange={async (e) => { try { await api.setCustomerMarketing(c.id, e.target.checked); setMsg(e.target.checked ? 'Customer will get offers on WhatsApp.' : 'Customer will not get offers.'); load() } catch (err) { setError(errText(err)) } }} />
          Customer agreed to get offers on WhatsApp
        </label>
        {msg && <div className="notice ok" role="status">{msg}</div>}
      </div>
      {showLink && <CustomerLink c={c} onChanged={() => { load(); bump() }} />}

      <div className="grid2">
        {c.packages.length === 0 && <div className="card muted">No packages yet.</div>}
        {c.packages.map((p) => {
          const expired = !!p.expires_at && new Date(p.expires_at) <= new Date()
          const live = p.uses_remaining > 0 && !expired
          const cars = p.car_rule === 'one_named_car' ? activeCars.filter((v) => v.id === p.vehicle_id) : activeCars
          const chosen = carFor[p.id] ?? cars[0]?.id ?? ''
          return (
            <div key={p.id} className={'pkg' + (live ? ' live' : ' done')}>
              <div className="row between"><b>{p.name}</b><span className="small muted">{p.car_rule === 'one_named_car' ? `${plateOf(p.vehicle_id)} only` : 'Any registered car'}</span></div>
              <div className="row" style={{ alignItems: 'baseline', gap: 8 }}><span className="big-num">{p.uses_remaining}</span><span className="muted">of {p.uses_total} left</span></div>
              <div className="bar"><div style={{ width: `${(p.uses_remaining / p.uses_total) * 100}%` }} /></div>
              <span className="small muted">{expired ? 'Expired ' : 'Valid until '}{p.expires_at ? dateOnly(p.expires_at) : 'no expiry'}</span>
              {live && cars.length > 1 && (
                <div><label htmlFor={'car-' + p.id}>Car</label>
                  <select id={'car-' + p.id} value={chosen} onChange={(e) => setCarFor({ ...carFor, [p.id]: e.target.value })}>
                    {cars.map((v) => <option key={v.id} value={v.id}>{v.plate}</option>)}
                  </select></div>
              )}
              {live && <button className="btn primary big" disabled={busy || !chosen} onClick={() => use(p.id, chosen)}>Use 1 on {plateOf(chosen) || 'car'}</button>}
              {live && p.car_rule === 'one_named_car' && activeCars.length > 1 && (
                moveFor === p.id
                  ? <MoveCar pkgId={p.id} cars={activeCars.filter((v) => v.id !== p.vehicle_id)} onDone={(m) => { setMoveFor(null); setMsg(m); load(); bump() }} />
                  : <button className="btn sm" onClick={() => setMoveFor(p.id)}>Move to another car…</button>
              )}
            </div>
          )
        })}
      </div>

      <div className="card stack">
        <h2>Recent visits</h2>
        {c.history.length === 0 ? <p className="muted">No visits yet.</p> : (
          <div className="scroll"><table>
            <thead><tr><th>When</th><th>What</th><th>Car</th><th>Detail</th><th>Staff</th></tr></thead>
            <tbody>{c.history.map((h, i) => <tr key={i}><td>{when(h.at)}</td><td>{h.what}</td><td>{h.plate}</td><td>{h.detail}</td><td>{h.staff ?? '—'}</td></tr>)}</tbody>
          </table></div>
        )}
      </div>
    </>
  )
}

function AddCar({ customerId, role, onDone }: { customerId: string; role: string; onDone: (m: string) => void }) {
  const [plate, setPlate] = useState(''); const [model, setModel] = useState(''); const [body, setBody] = useState<BodyType>('sedan')
  const [reason, setReason] = useState(''); const [error, setError] = useState<string | null>(null)
  async function save() {
    try {
      await api.addVehicle(customerId, plate, model, body, reason || null)
      onDone(role === 'counter' ? 'Car added. If the customer has an any-car package, a manager must approve it first.' : 'Car added.')
    } catch (e) { setError(errText(e)) }
  }
  return (
    <div className="stack" style={{ background: '#f6f7f9', padding: 14, borderRadius: 12 }}>
      <div className="row" style={{ alignItems: 'flex-end' }}>
        <div style={{ flex: '1 1 140px' }}><label htmlFor="np">Car plate</label><input id="np" value={plate} onChange={(e) => setPlate(e.target.value)} /></div>
        <div style={{ flex: '1 1 180px' }}><label htmlFor="nm">Brand and model</label><input id="nm" value={model} onChange={(e) => setModel(e.target.value)} /></div>
        <div style={{ flex: '1 1 140px' }}><label htmlFor="nb">Type</label>
          <select id="nb" value={body} onChange={(e) => setBody(e.target.value as BodyType)}>{Object.entries(bodyLabel).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></div>
      </div>
      {role === 'counter' && <div><label htmlFor="nr">Reason (needed if the customer has an any-car package)</label><input id="nr" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Wife's car" /></div>}
      {error && <div className="notice err">{error}</div>}
      <div><button className="btn primary" onClick={save} disabled={!plate.trim()}>Save car</button></div>
    </div>
  )
}

function MoveCar({ pkgId, cars, onDone }: { pkgId: string; cars: { id: string; plate: string }[]; onDone: (m: string) => void }) {
  const [car, setCar] = useState(cars[0]?.id ?? ''); const [reason, setReason] = useState(''); const [error, setError] = useState<string | null>(null)
  async function send() {
    try { await api.requestCarChange(pkgId, car, reason); onDone('Car change sent. Counter requests wait for a manager; managers apply it at once.') }
    catch (e) { setError(errText(e)) }
  }
  return (
    <div className="stack" style={{ gap: 8 }}>
      <select aria-label="New car" value={car} onChange={(e) => setCar(e.target.value)}>{cars.map((v) => <option key={v.id} value={v.id}>{v.plate}</option>)}</select>
      <input aria-label="Reason" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Reason, e.g. sold the old car" />
      {error && <div className="notice err">{error}</div>}
      <button className="btn sm" onClick={send} disabled={reason.trim().length < 3}>Send for approval</button>
    </div>
  )
}
