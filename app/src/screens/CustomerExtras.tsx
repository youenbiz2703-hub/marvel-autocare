// Phase 2 parts of the customer's own page: buy a package online, chat with
// the shop, and choose whether to get offers on WhatsApp. Everything goes
// through the customer's personal link code; there is no login.
import { useEffect, useRef, useState } from 'react'
import { api, type ChatMsg, type CustomerShop, type Purchase } from '../api'
import { errText, rm, when } from '../format'

export function BuyPackage({ token, onBought }: { token: string; onBought: () => void }) {
  const [shop, setShop] = useState<CustomerShop | null>(null)
  const [car, setCar] = useState<string>('')
  const [purchases, setPurchases] = useState<Purchase[]>([])
  const [busy, setBusy] = useState<string | null>(null)
  const [demoSale, setDemoSale] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [msg, setMsg] = useState<string | null>(null)

  async function load() {
    try {
      const [s, p] = await Promise.all([api.customerShop(token), api.customerPurchases(token)])
      setShop(s); setPurchases(p)
      if (s && !car && s.cars[0]) setCar(s.cars[0].id)
    } catch (e) { setError(errText(e)) }
  }
  useEffect(() => { load() }, [token])
  // after returning from the payment page, keep checking until the gateway confirms
  useEffect(() => {
    if (!purchases.some((p) => p.status === 'awaiting_payment')) return
    const t = setInterval(load, 5000)
    return () => clearInterval(t)
  }, [purchases])

  if (!shop || shop.packages.length === 0) return null
  const priceFor = (p: CustomerShop['packages'][number]) => (car && p.prices?.[car]) || p.price_sen

  async function buy(pkgId: string) {
    setBusy(pkgId); setError(null); setMsg(null)
    try {
      const r = await api.customerBuyPackage(token, pkgId, car || null)
      if (r.url.startsWith('demo-payment:')) { setDemoSale(r.sale_id); setMsg('Demo: in the live system you now go to the secure payment page.'); await load() }
      else { try { sessionStorage.setItem('marvel:return', location.pathname) } catch { /* private mode: /paid shows a thank-you instead */ } window.location.href = r.url }
    } catch (e) { setError(errText(e)) } finally { setBusy(null) }
  }
  async function demoPay() {
    if (!demoSale) return
    try { await api.simulateCustomerPayment!(demoSale); setDemoSale(null); setMsg('Paid. Your new package is on your account.'); await load(); onBought() } catch (e) { setError(errText(e)) }
  }
  const open = purchases.filter((p) => p.status === 'awaiting_payment')
  const done = purchases.filter((p) => p.status === 'completed').slice(0, 3)

  return (
    <section className="card stack" style={{ padding: 16 }} aria-label="Buy a package">
      <b>Buy a package</b>
      {shop.cars.length > 1 && (
        <div><label htmlFor="shop-car">For car</label>
          <select id="shop-car" value={car} onChange={(e) => setCar(e.target.value)}>{shop.cars.map((c) => <option key={c.id} value={c.id}>{c.plate}</option>)}</select></div>
      )}
      {shop.packages.map((p) => (
        <div key={p.id} className="row between" style={{ flexWrap: 'nowrap', borderTop: '1px solid var(--line)', paddingTop: 8 }}>
          <span><b>{p.name}</b><br /><span className="small muted">{p.uses_total} uses{p.validity_days ? `, valid ${p.validity_days} days` : ''}{p.car_rule === 'one_named_car' ? ', for this car only' : ''}</span></span>
          <button className="btn sm primary" disabled={!!busy} onClick={() => buy(p.id)}>{busy === p.id ? '…' : `Buy ${rm(priceFor(p))}`}</button>
        </div>
      ))}
      <span className="small muted">Pay by DuitNow, online banking, card or e-wallet. The package appears here as soon as payment is confirmed.</span>
      {demoSale && api.simulateCustomerPayment && <button className="btn warn sm" onClick={demoPay}>Demo: complete the payment</button>}
      {open.map((p) => (
        <div key={p.sale_id} className="notice warn small">{p.item}: waiting for payment{p.checkout_url && !p.checkout_url.startsWith('demo-') ? <> · <a href={p.checkout_url}>continue paying</a></> : ''}</div>
      ))}
      {done.map((p) => <div key={p.sale_id} className="small muted">Bought {p.item} on {when(p.at)}, {rm(p.total_sen)}</div>)}
      {msg && <div className="notice ok small" role="status">{msg}</div>}
      {error && <div className="notice err small">{error}</div>}
    </section>
  )
}

export function CustomerChat({ token }: { token: string }) {
  const [open, setOpen] = useState(false)
  const [msgs, setMsgs] = useState<ChatMsg[]>([])
  const [text, setText] = useState('')
  const [error, setError] = useState<string | null>(null)
  const end = useRef<HTMLDivElement>(null)
  async function load() { try { setMsgs(await api.customerChat(token)) } catch (e) { setError(errText(e)) } }
  useEffect(() => { if (!open) return; load(); const t = setInterval(load, 10000); return () => clearInterval(t) }, [open, token])
  useEffect(() => { end.current?.scrollIntoView({ block: 'nearest' }) }, [msgs.length])
  async function send(e: React.FormEvent) {
    e.preventDefault(); setError(null)
    try { await api.customerSendMessage(token, text); setText(''); await load() } catch (err) { setError(errText(err)) }
  }
  if (!open) return <button className="btn" onClick={() => setOpen(true)}>Message us</button>
  return (
    <section className="card stack" style={{ padding: 16, gap: 8 }} aria-label="Messages">
      <div className="row between"><b>Messages</b><button className="btn sm ghost" onClick={() => setOpen(false)}>Close</button></div>
      <div className="stack" style={{ gap: 6, maxHeight: 260, overflowY: 'auto' }}>
        {msgs.length === 0 && <span className="small muted">Ask us anything: booking a time, prices, your package.</span>}
        {msgs.map((m) => (
          <div key={m.id} style={{ alignSelf: m.sender === 'customer' ? 'flex-end' : 'flex-start', maxWidth: '85%', background: m.sender === 'customer' ? 'var(--accent-tint, #eaf1fd)' : 'var(--ground)', borderRadius: 12, padding: '6px 10px' }}>
            <div>{m.body}</div>
            <div className="small muted">{m.sender === 'staff' ? `${m.staff ?? 'Marvel Autocare'} · ` : ''}{when(m.at)}</div>
          </div>
        ))}
        <div ref={end} />
      </div>
      <form className="row" style={{ flexWrap: 'nowrap' }} onSubmit={send}>
        <input aria-label="Your message" value={text} maxLength={1000} onChange={(e) => setText(e.target.value)} placeholder="Type a message" />
        <button className="btn primary sm" type="submit" disabled={!text.trim()}>Send</button>
      </form>
      {error && <div className="notice err small">{error}</div>}
    </section>
  )
}

export function OffersToggle({ token }: { token: string }) {
  const [on, setOn] = useState<boolean | null>(null)
  useEffect(() => { api.customerShop(token).then((s) => setOn(!!s?.marketing_opt_in)).catch(() => setOn(null)) }, [token])
  if (on === null) return null
  return (
    <label className="row small" style={{ flexWrap: 'nowrap', gap: 8, cursor: 'pointer' }}>
      <input type="checkbox" checked={on} style={{ width: 18, height: 18 }}
        onChange={async (e) => { const v = e.target.checked; setOn(v); try { await api.setMarketingPreference(token, v) } catch { setOn(!v) } }} />
      Send me offers and reminders on WhatsApp (you can turn this off any time)
    </label>
  )
}
