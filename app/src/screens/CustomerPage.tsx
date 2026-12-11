import { useEffect, useState } from 'react'
import { api, type CustomerPageData } from '../api'
import { useApp } from '../App'
import { dateOnly, errText } from '../format'
import { BuyPackage, CustomerChat, OffersToggle } from './CustomerExtras'

export default function CustomerPage() {
  const { pageToken, go } = useApp()
  if (!pageToken) return (
    <div className="card stack" style={{ maxWidth: 560 }}>
      <h2>Customer page preview</h2>
      <p className="muted" style={{ margin: 0 }}>Open a customer on the Customers screen and press "Customer page & QR", then Preview, to see what they see on their phone. In the live system each customer gets a personal link and QR code.</p>
      <div><button className="btn" onClick={() => go('counter')}>Go to customers</button></div>
    </div>
  )
  return (
    <div className="stack" style={{ alignItems: 'center' }}>
      <p className="small muted" style={{ margin: 0 }}>Preview of the customer's phone page, loaded through their personal link only (no staff login).</p>
      <CustomerPhone token={pageToken} />
    </div>
  )
}

// What a customer sees when they open their personal link or scan their QR code.
export function PublicCustomerPage({ token }: { token: string }) {
  return <div style={{ padding: '16px 0' }}><CustomerPhone token={token} /></div>
}

function CustomerPhone({ token: pageToken }: { token: string }) {
  const [data, setData] = useState<CustomerPageData | null>(null)
  const [rating, setRating] = useState(0)
  const [comment, setComment] = useState('')
  const [sent, setSent] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [loaded, setLoaded] = useState(false)

  const [reload, setReload] = useState(0)
  useEffect(() => {
    api.customerPage(pageToken).then((d) => { setData(d); setLoaded(true) }).catch((e) => setError(errText(e)))
  }, [pageToken, reload])

  async function send() {
    try { await api.submitReview(pageToken!, rating, comment); setSent(true) } catch (e) { setError(errText(e)) }
  }

  return (
      <div className="phone">
        <header><div className="small" style={{ fontWeight: 700, letterSpacing: '.04em' }}>MARVEL AUTOCARE</div><h1 style={{ fontSize: 24, marginTop: 4 }}>Hi{data ? `, ${data.first_name}` : loaded ? '' : ', …'}</h1><div className="small" style={{ color: '#c9cfd7' }}>Your packages, updated live</div></header>
        <main>
          {error && <div className="notice err">{error}</div>}
          {loaded && !data && <div className="notice warn">This link is no longer valid. Please ask the Marvel Autocare counter for your new link.</div>}
          {data && data.packages.length === 0 && <div className="card muted">No active packages.</div>}
          {data?.packages.map((p, i) => (
            <section key={i} className={'pkg' + (i === 0 ? ' live' : '')} style={{ background: '#fff' }}>
              <b>{p.name}</b>
              <div className="row" style={{ alignItems: 'baseline', gap: 8 }}><span className="big-num">{p.uses_remaining}</span><span className="muted">of {p.uses_total} left</span></div>
              <div className="bar"><div style={{ width: `${(p.uses_remaining / p.uses_total) * 100}%` }} /></div>
              <span className="small muted">{p.expires_at ? `Valid until ${dateOnly(p.expires_at)}` : 'No expiry'} · {p.car_rule === 'one_named_car' ? `${p.named_car} only` : 'Any of your cars'}</span>
            </section>
          ))}
          {data?.promotions.map((p, i) => (
            <section key={i} style={{ background: 'var(--warn-tint)', borderRadius: 16, padding: '14px 16px' }}>
              <div className="small" style={{ fontWeight: 700, color: 'var(--warn-ink)', letterSpacing: '.04em' }}>PROMOTION</div>
              <b>{p.title}</b><div className="small">{p.details}</div><div className="small muted">Until {dateOnly(p.ends_on)}</div>
            </section>
          ))}
          {data && <BuyPackage token={pageToken} onBought={() => setReload((n) => n + 1)} />}
          {data && <CustomerChat token={pageToken} />}
          {data && <section className="card stack" style={{ padding: 16 }}>
            {sent ? <div className="notice ok">Thank you for your review!</div> : (
              <>
                <b>How was your last visit?</b>
                <div className="row" style={{ flexWrap: 'nowrap', gap: 6 }}>
                  {[1, 2, 3, 4, 5].map((n) => <button key={n} aria-label={`${n} star${n > 1 ? 's' : ''}`} className={'btn sm' + (rating === n ? ' primary' : '')} style={{ flex: 1 }} onClick={() => setRating(n)}>{n}</button>)}
                </div>
                <label htmlFor="cm">Comments (optional)</label>
                <textarea id="cm" value={comment} onChange={(e) => setComment(e.target.value)} />
                <button className="btn primary" disabled={!rating} onClick={send}>Send review</button>
              </>
            )}
          </section>}
          {data && <OffersToggle token={pageToken} />}
          {data && <p className="small muted" style={{ textAlign: 'center', margin: 0 }}>Cars: {data.cars.join(', ')}. This is your personal link; please don't share it.</p>}
        </main>
      </div>
  )
}
