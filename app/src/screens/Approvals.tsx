import { useEffect, useState } from 'react'
import { api, type Approval } from '../api'
import { useApp } from '../App'
import { errText, rm, when } from '../format'

const kindLabel = { discount: 'Discount', car_change: 'Change car', add_car: 'Add car' }

export default function Approvals() {
  const { me, bump, tick } = useApp()
  const [rows, setRows] = useState<Approval[]>([])
  const [error, setError] = useState<string | null>(null)
  const [notes, setNotes] = useState<Record<string, string>>({})
  const canDecide = me.role !== 'counter'

  useEffect(() => { api.approvals(false).then(setRows).catch((e) => setError(errText(e))) }, [tick])

  async function decide(id: string, approve: boolean) {
    setError(null)
    try { await api.decideApproval(id, approve, notes[id] ?? null); bump() } catch (e) { setError(errText(e)) }
  }
  const pending = rows.filter((r) => r.status === 'pending')
  const done = rows.filter((r) => r.status !== 'pending').slice(0, 15)

  return (
    <div className="stack" style={{ maxWidth: 820 }}>
      <div className="row between"><h1>{canDecide ? 'Approvals' : 'My requests'}</h1><span className="tag warn">{pending.length} waiting</span></div>
      {error && <div className="notice err">{error}</div>}
      {pending.length === 0 && <div className="card muted">Nothing waiting.</div>}
      {pending.map((r) => (
        <article key={r.id} className="card stack" style={{ border: '1.5px solid var(--warn)' }}>
          <div className="row between"><span className="tag warn">{kindLabel[r.kind]}</span><span className="small muted">{when(r.requested_at)}</span></div>
          <b style={{ fontSize: 18 }}>{r.kind === 'discount' ? `${rm(r.amount_sen)} off` : r.kind === 'car_change' ? `Move package to ${r.plate}` : `Add ${r.plate}`}</b>
          <span>{r.item}</span>
          <span className="small muted">{r.customer ?? 'Walk-in'}{r.plate ? ` · ${r.plate}` : ''} · asked by {r.requested_by ?? 'staff'}<br />Reason: “{r.reason}”</span>
          {canDecide && (
            <>
              <input aria-label="Note (optional)" placeholder="Note (optional)" value={notes[r.id] ?? ''} onChange={(e) => setNotes({ ...notes, [r.id]: e.target.value })} />
              <div className="row"><button className="btn primary" onClick={() => decide(r.id, true)}>Approve</button><button className="btn" onClick={() => decide(r.id, false)}>Decline</button></div>
            </>
          )}
        </article>
      ))}
      {done.length > 0 && (
        <div className="card stack">
          <h2>Decided</h2>
          <div className="scroll"><table>
            <thead><tr><th>When</th><th>What</th><th>Customer</th><th>Result</th><th>By</th></tr></thead>
            <tbody>{done.map((r) => (
              <tr key={r.id}><td>{when(r.requested_at)}</td><td>{kindLabel[r.kind]}{r.amount_sen ? ` ${rm(r.amount_sen)}` : ''} · {r.item}</td><td>{r.customer ?? 'Walk-in'}</td>
                <td><span className={'tag ' + (r.status === 'approved' ? 'good' : 'grey')}>{r.status}</span></td><td>{r.decided_by ?? '—'}</td></tr>
            ))}</tbody>
          </table></div>
        </div>
      )}
    </div>
  )
}
