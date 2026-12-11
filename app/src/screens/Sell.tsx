import { useEffect, useMemo, useState } from 'react'
import QRCode from 'qrcode'
import { api, type Approver, type CustomerDetail, type PackageType, type PaymentMethod, type PriceList, type SaleDetail } from '../api'
import { useApp } from '../App'
import { errText, methodLabel, rm, toSen } from '../format'

export default function Sell() {
  const { sellFor, setSellFor, go, bump } = useApp()
  const [prices, setPrices] = useState<PriceList | null>(null)
  const [tab, setTab] = useState<'package' | 'service'>('package')
  const [cart, setCart] = useState<Record<string, number>>({})
  const [cust, setCust] = useState<CustomerDetail | null>(null)
  const [vehicleId, setVehicleId] = useState<string | null>(sellFor.vehicleId)
  const [discount, setDiscount] = useState('')
  const [reason, setReason] = useState('')
  const [method, setMethod] = useState<PaymentMethod>('cash')
  const [error, setError] = useState<string | null>(null)
  const [sale, setSale] = useState<SaleDetail | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => { api.priceList().then(setPrices).catch((e) => setError(errText(e))) }, [])
  useEffect(() => {
    if (!sellFor.customerId) { setCust(null); setTab('service'); return }
    api.customer(sellFor.customerId).then((c) => { setCust(c); setVehicleId(sellFor.vehicleId ?? c.vehicles.find((v) => v.active)?.id ?? null) })
  }, [sellFor.customerId])

  const body = cust?.vehicles.find((v) => v.id === vehicleId)?.body_type ?? null
  const priceOf = (type: 'package' | 'service', id: string, base: number) =>
    (body && prices?.size_prices.find((sp) => sp.body_type === body && (type === 'package' ? sp.package_type_id === id : sp.service_id === id))?.price_sen) ?? base
  const lines = useMemo(() => {
    if (!prices) return []
    return Object.entries(cart).filter(([, q]) => q > 0).map(([key, qty]) => {
      const [type, id] = key.split(':') as ['package' | 'service', string]
      const item = type === 'package' ? prices.packages.find((p) => p.id === id)! : prices.services.find((s) => s.id === id)!
      return { key, type, id, qty, name: item.name, price: priceOf(type, id, item.price_sen) }
    })
  }, [cart, prices, body])
  const subtotal = lines.reduce((t, l) => t + l.price * l.qty, 0)
  const disc = toSen(discount)
  const add = (key: string, d: number) => setCart((c) => ({ ...c, [key]: Math.max(0, Math.min(20, (c[key] ?? 0) + d)) }))

  async function submit() {
    setBusy(true); setError(null)
    try {
      const id = await api.createSale({
        customer_id: cust?.id ?? null, vehicle_id: cust ? vehicleId : null,
        items: lines.map((l) => ({ type: l.type, id: l.id, qty: l.qty })), payment_method: method,
        discount_sen: disc, reason: disc > 0 ? reason : null,
      })
      setSale(await api.sale(id)); bump()
    } catch (e) { setError(errText(e)) } finally { setBusy(false) }
  }
  function reset() { setSale(null); setCart({}); setDiscount(''); setReason(''); setError(null) }

  if (sale) return <SaleResult sale={sale} setSale={setSale} onNew={reset} onDone={() => go('counter')} />

  return (
    <div className="split">
      <section className="main">
        <div className="card stack">
          <div className="row between">
            <div className="seg">
              <button className={tab === 'package' ? 'on' : ''} onClick={() => setTab('package')} disabled={!cust}>Packages</button>
              <button className={tab === 'service' ? 'on' : ''} onClick={() => setTab('service')}>Single services</button>
            </div>
            <span className="small muted">Prices come from the owner's price list.</span>
          </div>
          {!cust && <p className="small muted" style={{ margin: 0 }}>Packages need a registered customer. Find one on the Customers screen first.</p>}
          <div className="grid2">
            {(tab === 'package' ? prices?.packages ?? [] : prices?.services ?? []).map((it) => {
              const key = `${tab}:${it.id}`; const q = cart[key] ?? 0
              return (
                <div key={key} className={'pkg' + (q > 0 ? ' live' : '')}>
                  <b>{it.name}</b>
                  {tab === 'package' && (() => { const pk = it as PackageType; return <span className="small muted">{pk.car_rule === 'one_named_car' ? 'One named car' : 'Any registered car'}{pk.validity_days ? ` · valid ${pk.validity_days} days` : ''}</span> })()}
                  <div className="row between"><span style={{ fontSize: 20, fontWeight: 700 }}>{rm(priceOf(tab, it.id, it.price_sen))}{body && priceOf(tab, it.id, it.price_sen) !== it.price_sen && <span className="small muted" style={{ fontWeight: 400 }}> {body.toUpperCase()} price</span>}</span>
                    <span className="row"><button className="btn sm" aria-label={'Remove ' + it.name} onClick={() => add(key, -1)} disabled={q === 0}>−</button><b aria-live="polite">{q}</b><button className="btn sm" aria-label={'Add ' + it.name} onClick={() => add(key, 1)}>+</button></span></div>
                </div>
              )
            })}
          </div>
        </div>
      </section>
      <aside className="side">
        <div className="card stack">
          <h2>This sale</h2>
          {cust ? (
            <div className="stack" style={{ gap: 8 }}>
              <div className="row between"><span>For <b>{cust.full_name}</b></span><button className="btn sm" onClick={() => setSellFor({ customerId: null, vehicleId: null })}>Walk-in instead</button></div>
              <div><label htmlFor="sv">Car</label>
                <select id="sv" value={vehicleId ?? ''} onChange={(e) => setVehicleId(e.target.value || null)}>
                  <option value="">No car</option>
                  {cust.vehicles.filter((v) => v.active).map((v) => <option key={v.id} value={v.id}>{v.plate}</option>)}
                </select></div>
            </div>
          ) : <span className="muted">Walk-in customer</span>}
          {lines.length === 0 ? <p className="muted small" style={{ margin: 0 }}>Add a package or service.</p> : lines.map((l) => (
            <div key={l.key} className="row between"><span>{l.name}{l.qty > 1 && ` ×${l.qty}`}</span><b>{rm(l.price * l.qty)}</b></div>
          ))}
          <div className="row" style={{ alignItems: 'flex-end' }}>
            <div style={{ flex: '1 1 120px' }}><label htmlFor="sd">Discount (RM)</label><input id="sd" inputMode="decimal" value={discount} onChange={(e) => setDiscount(e.target.value)} placeholder="0" /></div>
          </div>
          {disc > 0 && (
            <div className="notice warn stack" style={{ gap: 8 }}>
              <span>A discount needs a manager's approval and a reason.</span>
              <div><label htmlFor="sr" style={{ color: 'inherit' }}>Reason</label><input id="sr" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Long-time customer, 3rd package" /></div>
            </div>
          )}
          <div className="row between" style={{ fontSize: 18, fontWeight: 700, borderTop: '1px solid #e6e9ee', paddingTop: 12 }}><span>Total</span><span>{rm(Math.max(0, subtotal - disc))}</span></div>
          <div>
            <label id="pm">Payment received by</label>
            <div className="seg" role="group" aria-labelledby="pm">
              {(['cash', 'card', 'duitnow', 'ewallet', 'online'] as PaymentMethod[]).map((m) => <button key={m} className={method === m ? 'on' : ''} onClick={() => setMethod(m)} style={{ minWidth: 80 }}>{m === 'online' ? 'Online (QR link)' : methodLabel[m]}</button>)}
            </div>
          </div>
          {error && <div className="notice err">{error}</div>}
          <button className="btn primary big" disabled={busy || lines.length === 0 || (disc > 0 && reason.trim().length < 3)} onClick={submit}>
            {disc > 0 ? 'Send for approval' : method === 'online' ? 'Continue to online payment' : 'Complete sale'}
          </button>
        </div>
      </aside>
    </div>
  )
}

function SaleResult({ sale, setSale, onNew, onDone }: { sale: SaleDetail; setSale: (s: SaleDetail) => void; onNew: () => void; onDone: () => void }) {
  const { bump } = useApp()
  const [approvers, setApprovers] = useState<Approver[]>([])
  const [who, setWho] = useState('')
  const [pin, setPin] = useState('')
  const [error, setError] = useState<string | null>(null)
  useEffect(() => { api.approvers().then((a) => { setApprovers(a); setWho(a[0]?.id ?? '') }).catch(() => {}) }, [])
  const refresh = async () => setSale(await api.sale(sale.id))

  async function approve() {
    setError(null)
    try {
      const r = await api.approveWithPin(sale.request!.id, who, pin, true)
      if (r === 'wrong_pin') { setError('Wrong PIN'); setPin(''); return }
      await refresh(); bump()
    } catch (e) { setError(errText(e)) }
  }
  async function listPrice() {
    try { await api.sellAtListPrice(sale.id); await refresh(); bump() } catch (e) { setError(errText(e)) }
  }

  if (sale.status === 'awaiting_payment') return <OnlinePayment sale={sale} setSale={setSale} />
  if (sale.status === 'completed') return (
    <div className="card stack" style={{ maxWidth: 560 }}>
      <div className="notice ok" role="status"><b>Sale complete: {rm(sale.total_sen)}{sale.payment_method === 'online' ? ', paid online' : ''}</b>{sale.discount_sen > 0 && ` (after ${rm(sale.discount_sen)} approved discount)`}. Any package is now on the customer's account.</div>
      <Receipt sale={sale} />
      <AddToQueue sale={sale} />
      <div className="row"><button className="btn primary" onClick={onNew}>New sale</button><button className="btn" onClick={onDone}>Back to customers</button></div>
    </div>
  )
  const declined = sale.request?.status === 'declined'
  return (
    <div className="card stack" style={{ maxWidth: 560 }}>
      <h2>{declined ? 'Discount declined' : 'Waiting for manager approval'}</h2>
      <p className="muted" style={{ margin: 0 }}>Discount {rm(sale.discount_sen)} on {rm(sale.subtotal_sen)}. {declined ? `Note: ${sale.request?.decision_note ?? 'none'}` : 'The manager can approve on their phone (Approvals screen) or enter their PIN here.'}</p>
      {!declined && (
        <div className="notice warn stack" style={{ gap: 10 }}>
          <div className="row" style={{ alignItems: 'flex-end' }}>
            <div style={{ flex: '1 1 160px' }}><label htmlFor="ap" style={{ color: 'inherit' }}>Approver</label>
              <select id="ap" value={who} onChange={(e) => setWho(e.target.value)}>{approvers.map((a) => <option key={a.id} value={a.id}>{a.full_name}</option>)}</select></div>
            <div style={{ flex: '1 1 120px' }}><label htmlFor="pin" style={{ color: 'inherit' }}>PIN</label><input id="pin" type="password" inputMode="numeric" value={pin} onChange={(e) => setPin(e.target.value)} /></div>
            <button className="btn warn" onClick={approve} disabled={!who || pin.length < 4}>Approve</button>
          </div>
        </div>
      )}
      {error && <div className="notice err">{error}</div>}
      <div className="row"><button className="btn" onClick={refresh}>Check again</button><button className="btn" onClick={listPrice}>Cancel discount, sell at list price</button></div>
    </div>
  )
}

function OnlinePayment({ sale, setSale }: { sale: SaleDetail; setSale: (s: SaleDetail) => void }) {
  const { bump } = useApp()
  const [qr, setQr] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const open = sale.payment?.status === 'pending' ? sale.payment.checkout_url : null
  const first = (sale.customer_name ?? '').split(' ')[0]

  useEffect(() => {
    if (!open) { setQr(null); return }
    QRCode.toDataURL(open, { margin: 1, width: 320, errorCorrectionLevel: 'M' }).then(setQr).catch(() => setQr(null))
  }, [open])
  // The gateway confirms the payment in the background; check every 3 seconds.
  useEffect(() => {
    if (!open) return
    const t = setInterval(async () => {
      try {
        const s = await api.sale(sale.id)
        if (s.status !== sale.status || s.payment?.status !== sale.payment?.status) { setSale(s); if (s.status === 'completed') bump() }
      } catch { /* try again next tick */ }
    }, 3000)
    return () => clearInterval(t)
  }, [open, sale.id, sale.status, sale.payment?.status])

  async function start() {
    setBusy(true); setError(null)
    try { await api.startOnlinePayment(sale.id); setSale(await api.sale(sale.id)) } catch (e) { setError(errText(e)) } finally { setBusy(false) }
  }
  async function atCounter(m: PaymentMethod) {
    setError(null)
    try { await api.payAtCounterInstead(sale.id, m); setSale(await api.sale(sale.id)); bump() } catch (e) { setError(errText(e)) }
  }
  async function simulate() {
    try { await api.simulatePayment!(sale.id); setSale(await api.sale(sale.id)); bump() } catch (e) { setError(errText(e)) }
  }
  const wa = open && sale.customer_phone
    ? `https://wa.me/${sale.customer_phone.replace(/^0/, '60')}?text=${encodeURIComponent(`Hi ${first}, here is your Marvel Autocare payment link for ${rm(sale.total_sen)}: ${open}`)}`
    : null
  const stale = sale.payment && ['failed', 'expired', 'cancelled'].includes(sale.payment.status)

  return (
    <div className="card stack" style={{ maxWidth: 620 }}>
      <h2>Online payment: {rm(sale.total_sen)}</h2>
      {!open ? (
        <>
          <p className="muted" style={{ margin: 0 }}>{stale ? `The last link ${sale.payment!.status === 'cancelled' ? 'was replaced' : 'did not go through'}. Make a new one.` : 'Make a payment link. The customer pays with DuitNow, online banking, card or e-wallet, and the sale completes by itself.'}</p>
          <div><button className="btn primary big" disabled={busy} onClick={start}>{busy ? 'Making the link…' : 'Show payment QR'}</button></div>
        </>
      ) : (
        <div className="row" style={{ alignItems: 'flex-start', gap: 20 }}>
          <div className="print-card" style={{ width: 220 }}>
            {qr ? <img src={qr} alt="Payment QR code" width={190} height={190} /> : <div className="spinner" />}
            <div className="small">Scan to pay {rm(sale.total_sen)}</div>
          </div>
          <div className="stack" style={{ flex: '1 1 240px', minWidth: 0 }}>
            <div className="notice warn" role="status"><span className="spinner" style={{ width: 14, height: 14, display: 'inline-block', marginRight: 8, verticalAlign: 'middle' }} />Waiting for payment. This updates by itself.</div>
            <div className="row">
              {wa && <a className="btn sm primary" href={wa} target="_blank" rel="noreferrer">Send link on WhatsApp</a>}
              <button className="btn sm" onClick={start} disabled={busy}>New link</button>
              {api.simulatePayment && <button className="btn sm warn" onClick={simulate}>Demo: customer paid</button>}
            </div>
            {api.mode === 'demo' && <span className="small muted">Demo: no real payment gateway is connected. In the live system this QR opens the gateway's payment page.</span>}
          </div>
        </div>
      )}
      <div className="stack" style={{ gap: 6, borderTop: '1px solid var(--line)', paddingTop: 12 }}>
        <span className="small muted">Customer paid at the counter instead?</span>
        <div className="row">{(['cash', 'card', 'duitnow', 'ewallet'] as PaymentMethod[]).map((m) => <button key={m} className="btn sm" onClick={() => atCounter(m)}>{methodLabel[m]}</button>)}</div>
      </div>
      {error && <div className="notice err">{error}</div>}
    </div>
  )
}

function Receipt({ sale }: { sale: SaleDetail }) {
  const no = sale.id.replace(/-/g, '').slice(0, 8).toUpperCase()
  const when = sale.completed_at ? new Date(sale.completed_at).toLocaleString('en-MY', { timeZone: 'Asia/Kuala_Lumpur', dateStyle: 'medium', timeStyle: 'short' }) : ''
  const text = [
    'MARVEL AUTOCARE', `Receipt ${no}`, when, sale.plate ? `Car ${sale.plate}` : '', '',
    ...sale.items.map((i) => `${i.description}${i.quantity > 1 ? ` x${i.quantity}` : ''}  ${rm(i.list_price_sen * i.quantity)}`),
    sale.discount_sen > 0 ? `Discount  -${rm(sale.discount_sen)}` : '', `TOTAL  ${rm(sale.total_sen)}`, `Paid by ${methodLabel[sale.payment_method]}`, '', 'Thank you!',
  ].filter((l, i, a) => l !== '' || a[i - 1] !== '').join('\n')
  const wa = sale.customer_phone ? `https://wa.me/${sale.customer_phone.replace(/^0/, '60')}?text=${encodeURIComponent(text)}` : null
  return (
    <div className="stack" style={{ gap: 8 }}>
      <div className="print-card receipt" style={{ width: 300, alignItems: 'stretch', textAlign: 'left', fontFamily: 'ui-monospace, Menlo, monospace', fontSize: 13 }} aria-label="Receipt">
        <b style={{ textAlign: 'center' }}>MARVEL AUTOCARE</b>
        <span className="small" style={{ textAlign: 'center' }}>Receipt {no} · {when}</span>
        {sale.plate && <span>Car {sale.plate}{sale.customer_name ? ` · ${sale.customer_name}` : ''}</span>}
        <hr style={{ border: 0, borderTop: '1px dashed #aaa', width: '100%' }} />
        {sale.items.map((i, k) => <div key={k} className="row between" style={{ flexWrap: 'nowrap' }}><span>{i.description}{i.quantity > 1 ? ` ×${i.quantity}` : ''}</span><span>{rm(i.list_price_sen * i.quantity)}</span></div>)}
        {sale.discount_sen > 0 && <div className="row between"><span>Discount</span><span>−{rm(sale.discount_sen)}</span></div>}
        <div className="row between" style={{ fontWeight: 700 }}><span>TOTAL</span><span>{rm(sale.total_sen)}</span></div>
        <span>Paid by {methodLabel[sale.payment_method]}{sale.staff ? ` · served by ${sale.staff}` : ''}</span>
      </div>
      <div className="row">
        <button className="btn sm" onClick={() => { try { window.print() } catch { /* blocked in previews */ } }}>Print receipt</button>
        {wa && <a className="btn sm" href={wa} target="_blank" rel="noreferrer">Send receipt on WhatsApp</a>}
      </div>
    </div>
  )
}

function AddToQueue({ sale }: { sale: SaleDetail }) {
  const { bump, go } = useApp()
  const services = sale.items.map((i) => i.description).join(' + ')
  const [plate, setPlate] = useState(sale.plate ?? '')
  const [done, setDone] = useState(false)
  const [error, setError] = useState<string | null>(null)
  if (done) return <div className="notice ok row between"><span>{plate} is in the wash queue.</span><button className="btn sm" onClick={() => go('queue')}>Open queue</button></div>
  return (
    <div className="row" style={{ alignItems: 'flex-end' }}>
      <div style={{ flex: '0 1 160px' }}><label htmlFor="aq-plate">Car plate</label><input id="aq-plate" value={plate} onChange={(e) => setPlate(e.target.value.toUpperCase())} /></div>
      <button className="btn" disabled={plate.trim().length < 2} onClick={async () => {
        setError(null)
        try { await api.checkIn({ plate, services, sale_id: sale.id }); setDone(true); bump() } catch (e) { setError(errText(e)) }
      }}>Add car to wash queue</button>
      {error && <span className="small" style={{ color: 'var(--danger, #b42318)' }}>{error}</span>}
    </div>
  )
}
