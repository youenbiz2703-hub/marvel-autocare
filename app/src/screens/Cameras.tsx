import { useEffect, useState } from 'react'
import { api, type Camera, type CameraException, type Sighting } from '../api'
import { useApp } from '../App'
import { errText, todayKL, when } from '../format'

const outcomeLabel: Record<string, string> = {
  queued_customer: 'Customer car, added to queue', queued_new_car: 'New car, added to queue', already_in_queue: 'Already in queue',
  seen_customer: 'Customer car', seen_new_car: 'New car', collected: 'Left: marked collected', left_before_ready: 'Left before it was ready', left: 'Left',
}

// Number-plate cameras: what they saw today, and cars that were washed with
// no sale or package use recorded.
export default function Cameras() {
  const { tick, bump, me } = useApp()
  const [day, setDay] = useState(todayKL())
  const [cams, setCams] = useState<Camera[]>([])
  const [seen, setSeen] = useState<Sighting[]>([])
  const [alerts, setAlerts] = useState<CameraException[]>([])
  const [error, setError] = useState<string | null>(null)
  const [msg, setMsg] = useState<string | null>(null)
  const [nc, setNc] = useState({ name: '', direction: 'entry' as 'entry' | 'exit', auto: true })
  const [sim, setSim] = useState({ cam: '', plate: '' })

  async function load() {
    try {
      const [c, s, a] = await Promise.all([api.cameras(), api.sightings(day), api.cameraExceptions(day)])
      setCams(c); setSeen(s); setAlerts(a)
      if (!sim.cam && c[0]) setSim((x) => ({ ...x, cam: c[0].id }))
    } catch (e) { setError(errText(e)) }
  }
  useEffect(() => { load() }, [day, tick])
  useEffect(() => { const t = setInterval(load, 15000); return () => clearInterval(t) }, [day])
  const run = async (fn: () => Promise<unknown>, done: string) => { setError(null); setMsg(null); try { await fn(); setMsg(done); bump() } catch (e) { setError(errText(e)) } }

  return (
    <div className="stack">
      <div className="row between">
        <h1>Cameras</h1>
        <div style={{ width: 200 }}><label htmlFor="cam-day" className="small">Day</label><input id="cam-day" type="date" value={day} onChange={(e) => setDay(e.target.value)} /></div>
      </div>
      {msg && <div className="notice ok" role="status">{msg}</div>}
      {error && <div className="notice err">{error}</div>}

      <section className="card stack" style={{ border: alerts.length ? '1.5px solid var(--warn)' : undefined }}>
        <h2>Washed with no sale or package use ({alerts.length})</h2>
        <p className="small muted" style={{ margin: 0 }}>Cars the entry camera saw this day with nothing recorded for them at the counter. Check each one with the staff on duty.</p>
        {alerts.length === 0 ? <p className="small" style={{ margin: 0 }}>Nothing to check.</p> : (
          <div className="scroll"><table>
            <thead><tr><th>Plate</th><th>Customer</th><th>Arrived</th><th>Last seen</th><th>Why flagged</th></tr></thead>
            <tbody>{alerts.map((a) => <tr key={a.plate}><td><b>{a.plate}</b></td><td>{a.customer ?? 'Not registered'}</td><td>{when(a.first_seen)}</td><td>{when(a.last_seen)}</td><td className="small">{a.reason}</td></tr>)}</tbody>
          </table></div>
        )}
      </section>

      <section className="card stack">
        <h2>Plate reads ({seen.length})</h2>
        {seen.length === 0 ? <p className="small muted" style={{ margin: 0 }}>No plates read on this day.</p> : (
          <div className="scroll" style={{ maxHeight: 360 }}><table>
            <thead><tr><th>Time</th><th>Camera</th><th>Plate</th><th>Customer</th><th>What happened</th><th>Read</th></tr></thead>
            <tbody>{seen.map((v) => <tr key={v.id}><td>{when(v.seen_at)}</td><td>{v.camera}</td><td><b>{v.plate}</b></td><td>{v.customer ?? '—'}</td>
              <td>{outcomeLabel[v.outcome ?? ''] ?? v.outcome}</td><td className="small muted">{v.confidence != null ? `${Math.round(v.confidence)}%` : ''}</td></tr>)}</tbody>
          </table></div>
        )}
        {api.simulateSighting && cams.length > 0 && (
          <div className="row" style={{ alignItems: 'flex-end' }}>
            <div style={{ flex: '1 1 160px' }}><label htmlFor="sim-cam">Demo: camera</label><select id="sim-cam" value={sim.cam} onChange={(e) => setSim({ ...sim, cam: e.target.value })}>{cams.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></div>
            <div style={{ flex: '1 1 140px' }}><label htmlFor="sim-plate">Plate</label><input id="sim-plate" value={sim.plate} onChange={(e) => setSim({ ...sim, plate: e.target.value.toUpperCase() })} /></div>
            <button className="btn" disabled={sim.plate.trim().length < 2} onClick={() => run(async () => { const r = await api.simulateSighting!(sim.cam, sim.plate); setSim({ ...sim, plate: '' }); return r }, 'Plate read recorded.')}>Simulate a plate read</button>
          </div>
        )}
      </section>

      <section className="card stack">
        <h2>Cameras at this branch</h2>
        {cams.length === 0 && <p className="small muted" style={{ margin: 0 }}>No cameras yet.</p>}
        {cams.map((c) => (
          <div key={c.id} className="row between" style={{ borderTop: '1px solid var(--line)', paddingTop: 8 }}>
            <span><b>{c.name}</b> <span className="small muted">· {c.direction === 'entry' ? 'Entry' : 'Exit'}{c.direction === 'entry' ? (c.auto_queue ? ' · adds cars to the queue' : ' · records only') : ' · marks ready cars collected'}{c.active ? '' : ' · off'}</span>
              {api.cameraWebhookUrl && me.role === 'owner' && <><br /><code className="small" style={{ wordBreak: 'break-all' }}>{api.cameraWebhookUrl(c.id)}</code></>}</span>
            {me.role === 'owner' && <button className="btn sm ghost" onClick={() => run(() => api.updateCamera(c.id, { active: !c.active }), c.active ? 'Camera switched off.' : 'Camera switched on.')}>{c.active ? 'Switch off' : 'Switch on'}</button>}
          </div>
        ))}
        {me.role === 'owner' && (
          <div className="row" style={{ alignItems: 'flex-end' }}>
            <div style={{ flex: '2 1 180px' }}><label htmlFor="nc-name">New camera</label><input id="nc-name" value={nc.name} onChange={(e) => setNc({ ...nc, name: e.target.value })} placeholder="e.g. Entry gate" /></div>
            <div className="seg" role="group" aria-label="Direction">{(['entry', 'exit'] as const).map((d) => <button key={d} className={nc.direction === d ? 'on' : ''} onClick={() => setNc({ ...nc, direction: d })}>{d === 'entry' ? 'Entry' : 'Exit'}</button>)}</div>
            {nc.direction === 'entry' && <label className="row small" style={{ flexWrap: 'nowrap' }}><input type="checkbox" checked={nc.auto} onChange={(e) => setNc({ ...nc, auto: e.target.checked })} style={{ width: 18, height: 18 }} /> Add arriving cars to the queue</label>}
            <button className="btn sm" disabled={nc.name.trim().length < 2} onClick={() => run(async () => { await api.addCamera({ name: nc.name.trim(), direction: nc.direction, auto_queue: nc.auto }); setNc({ ...nc, name: '' }) }, 'Camera added. Give the installer its address (shown above).')}>Add camera</button>
          </div>
        )}
      </section>
    </div>
  )
}
