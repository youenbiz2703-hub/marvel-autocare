import { useEffect, useRef, useState } from 'react'
import { api, type Job, type JobPhoto, type JobStatus, type QueueStats, type Service } from '../api'
import { useApp } from '../App'
import { errText, when } from '../format'
import { customerUrl } from './CustomerLink'

const COLUMNS: { status: JobStatus; title: string; tint: string }[] = [
  { status: 'waiting', title: 'Waiting', tint: 'var(--ground)' },
  { status: 'washing', title: 'Washing', tint: 'var(--accent-tint, #eaf1fd)' },
  { status: 'ready', title: 'Ready for pickup', tint: 'var(--good-tint, #e8f6ec)' },
]
const mins = (from: string | null, to?: string | null) => (from ? Math.max(0, Math.round(((to ? Date.parse(to) : Date.now()) - Date.parse(from)) / 60000)) : 0)
const ago = (m: number) => (m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`)

export default function Queue() {
  const { tick, bump } = useApp()
  const [jobs, setJobs] = useState<Job[]>([])
  const [stats, setStats] = useState<QueueStats | null>(null)
  const [services, setServices] = useState<Service[]>([])
  const [plate, setPlate] = useState('')
  const [what, setWhat] = useState('')
  const [bay, setBay] = useState('')
  const [notes, setNotes] = useState('')
  const [washer, setWasher] = useState<Record<string, string>>({})
  const [error, setError] = useState<string | null>(null)
  const [, setNow] = useState(0)

  async function load() {
    try { const [j, s] = await Promise.all([api.jobs(), api.queueStats()]); setJobs(j); setStats(s) } catch (e) { setError(errText(e)) }
  }
  useEffect(() => { load() }, [tick])
  useEffect(() => { api.services().then((s) => setServices(s.filter((x) => x.active))).catch(() => {}) }, [])
  // refresh every 15 s so several screens (counter, washers' tablet) stay in step
  useEffect(() => { const t = setInterval(() => { load(); setNow((n) => n + 1) }, 15000); return () => clearInterval(t) }, [])

  async function checkIn(e: React.FormEvent) {
    e.preventDefault(); setError(null)
    try { await api.checkIn({ plate, services: what, bay, notes }); setPlate(''); setWhat(''); setBay(''); setNotes(''); bump() } catch (err) { setError(errText(err)) }
  }
  async function move(j: Job, status: JobStatus) {
    setError(null)
    try { await api.setJobStatus(j.id, status, washer[j.id]); bump() } catch (err) { setError(errText(err)) }
  }
  const readyMsg = (j: Job) => `https://wa.me/${(j.phone ?? '').replace(/^0/, '60')}?text=${encodeURIComponent(
    `Hi ${(j.customer ?? '').split(' ')[0]}, your car ${j.plate} is ready for pickup at Marvel Autocare.` + (j.page_token ? ` Your package balance: ${customerUrl(j.page_token)}` : ''))}`
  const done = jobs.filter((j) => j.status === 'collected' || j.status === 'cancelled')

  return (
    <div className="stack">
      <div className="row between">
        <h1>Wash queue</h1>
        {stats && <span className="small muted">Today: {stats.checked_in} cars · {stats.collected} collected{stats.avg_wash_minutes ? ` · average wash ${stats.avg_wash_minutes} min` : ''}{stats.avg_wait_minutes ? ` · average wait ${stats.avg_wait_minutes} min` : ''}</span>}
      </div>
      <form className="card row" style={{ alignItems: 'flex-end' }} onSubmit={checkIn}>
        <div style={{ flex: '1 1 130px' }}><label htmlFor="q-plate">Car plate</label><input id="q-plate" value={plate} onChange={(e) => setPlate(e.target.value.toUpperCase())} placeholder="ABC 1234" /></div>
        <div style={{ flex: '2 1 220px' }}><label htmlFor="q-what">Service</label>
          <input id="q-what" list="q-services" value={what} onChange={(e) => setWhat(e.target.value)} placeholder="e.g. Single wash + interior" />
          <datalist id="q-services">{['Wash from package', ...services.map((s) => s.name)].map((n) => <option key={n} value={n} />)}</datalist></div>
        <div style={{ flex: '0 1 100px' }}><label htmlFor="q-bay">Bay</label><input id="q-bay" value={bay} onChange={(e) => setBay(e.target.value)} placeholder="Bay 1" /></div>
        <div style={{ flex: '2 1 200px' }}><label htmlFor="q-notes">Notes (scratches, keys, requests)</label><input id="q-notes" value={notes} onChange={(e) => setNotes(e.target.value)} /></div>
        <button className="btn primary" type="submit" disabled={plate.trim().length < 2 || what.trim().length < 2}>Check in car</button>
      </form>
      {error && <div className="notice err">{error}</div>}
      <div className="grid3" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', gap: 16 }}>
        {COLUMNS.map((col) => {
          const list = jobs.filter((j) => j.status === col.status)
          return (
            <section key={col.status} className="card stack" style={{ background: col.tint, minHeight: 200 }} aria-label={col.title}>
              <div className="row between"><h2>{col.title}</h2><span className="pill">{list.length}</span></div>
              {list.length === 0 && <p className="small muted" style={{ margin: 0 }}>No cars.</p>}
              {list.map((j) => (
                <article key={j.id} className="card stack" style={{ gap: 6, padding: 12 }}>
                  <div className="row between"><b style={{ fontSize: 18, letterSpacing: '.03em' }}>{j.plate}</b>{j.bay && <span className="tag grey">{j.bay}</span>}</div>
                  <span>{j.services}</span>
                  <span className="small muted">{j.customer ?? 'Walk-in'}{j.washer ? ` · ${j.washer}` : ''} · {col.status === 'waiting' ? `waiting ${ago(mins(j.created_at))}` : col.status === 'washing' ? `washing ${ago(mins(j.started_at))}` : `ready ${ago(mins(j.ready_at))}`}</span>
                  {j.notes && <span className="small" style={{ background: 'var(--warn-tint)', borderRadius: 8, padding: '4px 8px' }}>{j.notes}</span>}
                  <Photos job={j} stage={col.status === 'ready' ? 'collection' : 'check_in'} />
                  {col.status === 'waiting' && (
                    <div className="row" style={{ flexWrap: 'nowrap' }}>
                      <input aria-label={`Washer for ${j.plate}`} placeholder="Washer" value={washer[j.id] ?? ''} onChange={(e) => setWasher({ ...washer, [j.id]: e.target.value })} style={{ height: 36 }} />
                      <button className="btn sm primary" onClick={() => move(j, 'washing')}>Start</button>
                      <button className="btn sm ghost" onClick={() => move(j, 'cancelled')}>Cancel</button>
                    </div>
                  )}
                  {col.status === 'washing' && <div className="row"><button className="btn sm primary" onClick={() => move(j, 'ready')}>Ready</button><button className="btn sm ghost" onClick={() => move(j, 'waiting')}>Back to waiting</button></div>}
                  {col.status === 'ready' && (
                    <div className="row">
                      <button className="btn sm primary" onClick={() => move(j, 'collected')}>Collected</button>
                      {j.phone && <a className="btn sm" href={readyMsg(j)} target="_blank" rel="noreferrer">Tell customer on WhatsApp</a>}
                    </div>
                  )}
                </article>
              ))}
            </section>
          )
        })}
      </div>
      {done.length > 0 && (
        <details className="card">
          <summary style={{ cursor: 'pointer' }}><b>Done today ({done.length})</b></summary>
          <div className="scroll" style={{ marginTop: 8 }}><table>
            <thead><tr><th>Plate</th><th>Service</th><th>Washer</th><th>Waited</th><th>Wash time</th><th>Result</th></tr></thead>
            <tbody>{done.map((j) => (
              <tr key={j.id}><td>{j.plate}</td><td>{j.services}</td><td>{j.washer ?? '—'}</td><td>{j.started_at ? ago(mins(j.created_at, j.started_at)) : '—'}</td>
                <td>{j.ready_at && j.started_at ? ago(mins(j.started_at, j.ready_at)) : '—'}</td><td>{j.status === 'collected' ? 'Collected' : 'Cancelled'}</td></tr>
            ))}</tbody>
          </table></div>
        </details>
      )}
    </div>
  )
}

// Condition photos: taken on the tablet at drop-off and again at pick-up, so
// any dispute about scratches can be settled by looking at them.
function Photos({ job, stage }: { job: Job; stage: 'check_in' | 'collection' }) {
  const [photos, setPhotos] = useState<JobPhoto[] | null>(null)
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const input = useRef<HTMLInputElement>(null)
  async function load() { try { setPhotos(await api.jobPhotos(job.id)) } catch (e) { setError(errText(e)) } }
  useEffect(() => { if (open && !photos) load() }, [open])
  async function add(files: FileList | null) {
    if (!files?.length) return
    setBusy(true); setError(null); setOpen(true)
    try { for (const f of Array.from(files)) await api.addJobPhoto(job.id, stage, f, ''); await load() } catch (e) { setError(errText(e)) } finally { setBusy(false); if (input.current) input.current.value = '' }
  }
  const label = stage === 'collection' ? 'pick-up' : 'drop-off'
  return (
    <div className="stack" style={{ gap: 4 }}>
      <div className="row" style={{ gap: 6 }}>
        <button className="btn sm" disabled={busy} onClick={() => input.current?.click()}>{busy ? 'Saving…' : `Photo (${label})`}</button>
        <button className="btn sm ghost" onClick={() => setOpen(!open)}>{open ? 'Hide photos' : 'Photos'}</button>
        <input ref={input} type="file" accept="image/*" capture="environment" multiple hidden aria-label={`Add ${label} photo for ${job.plate}`} onChange={(e) => add(e.target.files)} />
      </div>
      {open && photos && (photos.length === 0 ? <span className="small muted">No photos yet.</span> : (
        <div className="row" style={{ gap: 6 }}>
          {photos.map((p) => (
            <a key={p.id} href={p.url} target="_blank" rel="noreferrer" title={`${p.stage === 'collection' ? 'Pick-up' : 'Drop-off'} · ${when(p.taken_at)}`}>
              <img src={p.url} alt={`${p.stage === 'collection' ? 'Pick-up' : 'Drop-off'} photo`} style={{ width: 64, height: 48, objectFit: 'cover', borderRadius: 6, border: p.stage === 'collection' ? '2px solid var(--good)' : '1px solid var(--line)' }} />
            </a>
          ))}
        </div>
      ))}
      {error && <span className="small" style={{ color: 'var(--bad)' }}>{error}</span>}
    </div>
  )
}
