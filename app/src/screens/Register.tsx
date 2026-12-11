import { useState } from 'react'
import { api, type BodyType } from '../api'
import { useApp } from '../App'
import { bodyLabel, errText } from '../format'

export default function Register() {
  const { go, setCustomerId, setSellFor, bump } = useApp()
  const [f, setF] = useState({ full_name: '', phone: '', plate: '', brand_model: '', body_type: 'sedan' as BodyType, consent: false })
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const set = (k: keyof typeof f, v: string | boolean) => setF({ ...f, [k]: v })

  async function save(thenSell: boolean) {
    setBusy(true); setError(null)
    try {
      const id = await api.registerCustomer(f)
      setCustomerId(id); bump()
      if (thenSell) {
        const c = await api.customer(id)
        setSellFor({ customerId: id, vehicleId: c.vehicles[0]?.id ?? null }); go('sell')
      } else go('counter')
    } catch (e) { setError(errText(e)) } finally { setBusy(false) }
  }
  const ready = f.full_name.trim() && f.phone.trim() && f.plate.trim() && f.consent

  return (
    <div className="card stack" style={{ maxWidth: 820 }}>
      <div className="stack" style={{ gap: 4 }}><h1>Register a new customer</h1><span className="muted">Only what we need: no address, no IC number.</span></div>
      <div className="grid2">
        <div><label htmlFor="rn">Name</label><input id="rn" value={f.full_name} onChange={(e) => set('full_name', e.target.value)} /></div>
        <div><label htmlFor="rp">Phone number</label><input id="rp" type="tel" value={f.phone} onChange={(e) => set('phone', e.target.value)} placeholder="012-345 6789" /></div>
        <div><label htmlFor="rc">Car plate</label><input id="rc" value={f.plate} onChange={(e) => set('plate', e.target.value.toUpperCase())} /></div>
        <div><label htmlFor="rm">Car brand and model</label><input id="rm" value={f.brand_model} onChange={(e) => set('brand_model', e.target.value)} /></div>
      </div>
      <div>
        <label id="bt">Car type</label>
        <div className="seg" role="group" aria-labelledby="bt">
          {Object.entries(bodyLabel).map(([k, v]) => <button key={k} className={f.body_type === k ? 'on' : ''} onClick={() => set('body_type', k)}>{v}</button>)}
        </div>
      </div>
      <div className="row" style={{ alignItems: 'flex-start', background: '#f6f7f9', borderRadius: 12, padding: '12px 14px', flexWrap: 'nowrap' }}>
        <input id="consent" type="checkbox" checked={f.consent} onChange={(e) => set('consent', e.target.checked)} style={{ width: 22, height: 22, marginTop: 2 }} />
        <label htmlFor="consent" style={{ margin: 0, fontWeight: 400, lineHeight: 1.5 }}>Customer has seen the privacy notice (Bahasa Malaysia and English) and agrees to us keeping their name, phone and car details to manage their packages.</label>
      </div>
      {error && <div className="notice err">{error}</div>}
      <div className="row">
        <button className="btn primary big" disabled={!ready || busy} onClick={() => save(false)}>Save customer</button>
        <button className="btn big" disabled={!ready || busy} onClick={() => save(true)}>Save and sell a package</button>
      </div>
    </div>
  )
}
