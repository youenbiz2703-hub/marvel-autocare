import { useEffect, useState } from 'react'
import { api, type DailyReport, type DayClosing, type Review, type SaleRow } from '../api'
import { useApp } from '../App'
import { errText, methodLabel, rm, toSen, todayKL, when } from '../format'

export default function Reports() {
  const { tick, me } = useApp()
  const [day, setDay] = useState(todayKL())
  const [rep, setRep] = useState<DailyReport | null>(null)
  const [sales, setSales] = useState<SaleRow[]>([])
  const [error, setError] = useState<string | null>(null)
  const [reviews, setReviews] = useState<Review[]>([])
  useEffect(() => { api.reviews().then(setReviews).catch(() => setReviews([])) }, [tick])

  useEffect(() => {
    setError(null)
    Promise.all([api.reportDaily(day), api.salesOn(day)]).then(([r, s]) => { setRep(r); setSales(s) }).catch((e) => setError(errText(e)))
  }, [day, tick])

  const methods = Object.entries(rep?.by_method ?? {})
  const maxM = Math.max(1, ...methods.map(([, v]) => v))
  return (
    <div className="stack">
      <div className="row between">
        <div className="row"><h1>Daily report</h1><span className="pill">{me.role === 'owner' ? 'All branches' : me.branch_name}</span></div>
        <div style={{ width: 200 }}><label htmlFor="day" className="small">Day</label><input id="day" type="date" value={day} onChange={(e) => setDay(e.target.value)} /></div>
      </div>
      {error && <div className="notice err">{error}</div>}
      {rep && (
        <div className="tiles">
          <div className="tile"><span className="muted small">Sales received</span><span className="v">{rm(rep.sales_received_sen)}</span><span className="small muted">{rep.payments} payments</span></div>
          <div className="tile"><span className="muted small">Packages sold</span><span className="v">{rep.packages_sold}</span></div>
          <div className="tile"><span className="muted small">Washes used from packages</span><span className="v">{rep.package_uses}</span></div>
          <div className="tile warn"><span className="small" style={{ color: 'var(--warn-ink)' }}>Discounts approved</span><span className="v">{rep.discounts_approved} · {rm(rep.discounts_approved_sen)}</span><span className="small" style={{ color: 'var(--warn-ink)' }}>{rep.discounts_declined} declined</span></div>
        </div>
      )}
      <div className="split">
        <section className="main card stack">
          <h2>Sales</h2>
          {sales.length === 0 ? <p className="muted">No completed sales on this day.</p> : (
            <div className="scroll"><table>
              <thead><tr><th>Time</th><th>Customer</th><th>Car</th><th>What</th><th>Paid</th><th style={{ textAlign: 'right' }}>Amount</th><th>Staff</th></tr></thead>
              <tbody>{sales.map((s) => (
                <tr key={s.id}><td>{when(s.at)}</td><td>{s.customer ?? 'Walk-in'}</td><td>{s.plate}</td><td>{s.items}{s.discount_sen > 0 && <span className="tag warn" style={{ marginLeft: 6 }}>−{rm(s.discount_sen)}</span>}</td>
                  <td>{methodLabel[s.payment_method]}</td><td style={{ textAlign: 'right' }}>{rm(s.total_sen)}</td><td>{s.staff ?? '—'}</td></tr>
              ))}</tbody>
            </table></div>
          )}
        </section>
        <aside className="side card stack">
          <h2>By payment method</h2>
          {methods.length === 0 ? <p className="muted small">No payments.</p> : methods.map(([m, v]) => (
            <div key={m} className="row" style={{ flexWrap: 'nowrap' }}>
              <span style={{ width: 90 }}>{methodLabel[m] ?? m}</span>
              <div className="bar" style={{ flex: 1, height: 10 }}><div style={{ width: `${(v / maxM) * 100}%` }} /></div>
              <span style={{ width: 90, textAlign: 'right' }}>{rm(v)}</span>
            </div>
          ))}
        </aside>
      </div>
      <Closing day={day} />
      <section className="card stack">
        <div className="row between"><h2>Customer reviews</h2>{reviews.length > 0 && <span className="pill">Average {(reviews.reduce((t, r) => t + r.rating, 0) / reviews.length).toFixed(1)} / 5 from {reviews.length}</span>}</div>
        {reviews.length === 0 ? <p className="muted small" style={{ margin: 0 }}>No reviews yet. Customers leave them on their own page.</p> : (
          <div className="scroll"><table>
            <thead><tr><th>When</th><th>Customer</th><th>Rating</th><th>Comment</th></tr></thead>
            <tbody>{reviews.slice(0, 20).map((r) => (
              <tr key={r.id}><td>{when(r.created_at)}</td><td>{r.customer ?? '—'}</td><td aria-label={`${r.rating} out of 5`}>{'★'.repeat(r.rating)}<span className="muted">{'★'.repeat(5 - r.rating)}</span></td><td>{r.comment ?? ''}</td></tr>
            ))}</tbody>
          </table></div>
        )}
      </section>
    </div>
  )
}

function Closing({ day }: { day: string }) {
  const { tick, bump } = useApp()
  const [d, setD] = useState<DayClosing | null>(null)
  const [counted, setCounted] = useState('')
  const [note, setNote] = useState('')
  const [error, setError] = useState<string | null>(null)
  useEffect(() => { setError(null); api.dayClosing(day).then(setD).catch((e) => setError(errText(e))) }, [day, tick])
  if (!d) return null
  const diff = counted ? toSen(counted) - d.expected_cash_sen : 0
  return (
    <section className="card stack">
      <h2>Close the day (cash drawer)</h2>
      {d.closing ? (
        <div className={'notice ' + (d.closing.variance_sen === 0 ? 'ok' : 'warn')}>
          Closed{d.closing.closed_by ? ` by ${d.closing.closed_by}` : ''} at {when(d.closing.closed_at)}. Expected {rm(d.expected_cash_sen)}, counted {rm(d.closing.counted_cash_sen)}
          {d.closing.variance_sen === 0 ? ', exact.' : `, ${d.closing.variance_sen > 0 ? 'over' : 'short'} by ${rm(Math.abs(d.closing.variance_sen))}. Note: ${d.closing.note}`}
        </div>
      ) : (
        <>
          <p className="small muted" style={{ margin: 0 }}>Cash sales recorded for this day: <b>{rm(d.expected_cash_sen)}</b>. Count the drawer (minus the opening float) and enter it below. Any difference needs a note.</p>
          <div className="row" style={{ alignItems: 'flex-end' }}>
            <div style={{ flex: '0 1 160px' }}><label htmlFor="cl-count">Cash counted (RM)</label><input id="cl-count" inputMode="decimal" value={counted} onChange={(e) => setCounted(e.target.value)} /></div>
            <div style={{ flex: '2 1 240px' }}><label htmlFor="cl-note">Note {diff !== 0 && counted ? '(needed)' : '(optional)'}</label><input id="cl-note" value={note} onChange={(e) => setNote(e.target.value)} /></div>
            <button className="btn primary" disabled={!counted || (diff !== 0 && note.trim().length < 3)} onClick={async () => {
              setError(null)
              try { await api.closeDay(day, toSen(counted), note); setCounted(''); setNote(''); bump() } catch (e) { setError(errText(e)) }
            }}>Close day</button>
          </div>
          {counted && <span className="small" style={{ color: diff === 0 ? 'inherit' : 'var(--warn-ink)' }}>{diff === 0 ? 'Matches the system.' : `${diff > 0 ? 'Over' : 'Short'} by ${rm(Math.abs(diff))}.`}</span>}
        </>
      )}
      {error && <div className="notice err">{error}</div>}
    </section>
  )
}
