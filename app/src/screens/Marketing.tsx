import { useEffect, useState } from 'react'
import { api, type AudienceRow, type Campaign, type Recipient, type Segment } from '../api'
import { useApp } from '../App'
import { errText, when } from '../format'
import { customerUrl } from './CustomerLink'

const SEGMENTS: { s: Segment; label: string; days: number | null; dayLabel?: string }[] = [
  { s: 'inactive', label: 'Haven\'t visited lately', days: 60, dayLabel: 'No visit in (days)' },
  { s: 'expiring', label: 'Package expiring soon', days: 14, dayLabel: 'Expires within (days)' },
  { s: 'low_balance', label: 'Package almost used up', days: 1, dayLabel: 'Uses left at most' },
  { s: 'no_package', label: 'No active package', days: null },
  { s: 'all', label: 'Everyone who agreed to offers', days: null },
]
const fill = (msg: string, r: { full_name: string; page_token: string }) =>
  msg.replace(/\{first_name\}/g, r.full_name.split(' ')[0]).replace(/\{link\}/g, customerUrl(r.page_token))

export default function Marketing() {
  const { tick, bump } = useApp()
  const [seg, setSeg] = useState<Segment>('inactive')
  const [days, setDays] = useState<string>('60')
  const [audience, setAudience] = useState<AudienceRow[] | null>(null)
  const [name, setName] = useState('')
  const [message, setMessage] = useState('Hi {first_name}, we miss you at Marvel Autocare! Come by this week for 10% off any wash. Your page: {link}')
  const [campaigns, setCampaigns] = useState<Campaign[]>([])
  const [openId, setOpenId] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [msg, setMsg] = useState<string | null>(null)
  const def = SEGMENTS.find((x) => x.s === seg)!

  useEffect(() => { api.campaigns().then(setCampaigns).catch((e) => setError(errText(e))) }, [tick])
  useEffect(() => { setAudience(null) }, [seg, days])

  async function preview() {
    setError(null)
    try { setAudience(await api.marketingAudience(seg, def.days == null ? null : Number(days) || def.days)) } catch (e) { setError(errText(e)) }
  }
  async function create() {
    setError(null); setMsg(null)
    try {
      const id = await api.createCampaign(name, seg, def.days == null ? null : Number(days) || def.days, message)
      setMsg(`Campaign "${name}" created.`); setName(''); setAudience(null); setOpenId(id); bump()
    } catch (e) { setError(errText(e)) }
  }

  return (
    <div className="stack">
      <h1>Marketing</h1>
      <p className="muted" style={{ margin: 0 }}>Only customers who agreed to offers are included. They can switch offers off on their own page at any time.</p>
      {msg && <div className="notice ok" role="status">{msg}</div>}
      {error && <div className="notice err">{error}</div>}
      <section className="card stack">
        <h2>1. Who to message</h2>
        <div className="seg" role="group" aria-label="Customer group" style={{ flexWrap: 'wrap' }}>
          {SEGMENTS.map((x) => <button key={x.s} className={seg === x.s ? 'on' : ''} onClick={() => { setSeg(x.s); setDays(x.days == null ? '' : String(x.days)) }}>{x.label}</button>)}
        </div>
        <div className="row" style={{ alignItems: 'flex-end' }}>
          {def.days != null && <div style={{ flex: '0 1 180px' }}><label htmlFor="mk-days">{def.dayLabel}</label><input id="mk-days" inputMode="numeric" value={days} onChange={(e) => setDays(e.target.value.replace(/\D/g, ''))} /></div>}
          <button className="btn" onClick={preview}>Show who</button>
        </div>
        {audience && (audience.length === 0 ? <p className="muted small" style={{ margin: 0 }}>Nobody in this group yet.</p> : (
          <div className="scroll" style={{ maxHeight: 240 }}><table>
            <thead><tr><th>Customer ({audience.length})</th><th>Phone</th><th>Why</th></tr></thead>
            <tbody>{audience.map((a) => <tr key={a.customer_id}><td>{a.full_name}</td><td>{a.phone}</td><td className="small">{a.detail ?? ''}</td></tr>)}</tbody>
          </table></div>
        ))}
      </section>
      <section className="card stack">
        <h2>2. The message</h2>
        <div style={{ maxWidth: 420 }}><label htmlFor="mk-name">Campaign name</label><input id="mk-name" value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. December comeback offer" /></div>
        <div><label htmlFor="mk-msg">Message ({'{first_name}'} and {'{link}'} are filled in for each customer)</label>
          <textarea id="mk-msg" value={message} maxLength={1000} onChange={(e) => setMessage(e.target.value)} style={{ minHeight: 90 }} /></div>
        {audience && audience[0] && <div className="notice small" style={{ background: 'var(--ground)' }}><b>Preview for {audience[0].full_name}:</b><br />{fill(message, audience[0])}</div>}
        <div><button className="btn primary" disabled={name.trim().length < 3 || message.trim().length < 10} onClick={create}>Create campaign</button></div>
      </section>
      <section className="card stack">
        <h2>Campaigns</h2>
        {campaigns.length === 0 ? <p className="muted small" style={{ margin: 0 }}>No campaigns yet.</p> : campaigns.map((c) => (
          <div key={c.id} className="stack" style={{ borderTop: '1px solid var(--line)', paddingTop: 10, gap: 6 }}>
            <div className="row between">
              <span><b>{c.name}</b> <span className="small muted">· {SEGMENTS.find((x) => x.s === c.segment)?.label} · {when(c.created_at)}</span></span>
              <span className="row"><span className="small">{c.sent} sent · {c.pending} to go{c.skipped ? ` · ${c.skipped} skipped` : ''}{c.failed ? ` · ${c.failed} failed` : ''}</span>
                <button className="btn sm" onClick={() => setOpenId(openId === c.id ? null : c.id)}>{openId === c.id ? 'Close' : 'Open'}</button></span>
            </div>
            {openId === c.id && <CampaignDetail c={c} />}
          </div>
        ))}
      </section>
    </div>
  )
}

function CampaignDetail({ c }: { c: Campaign }) {
  const { bump } = useApp()
  const [rows, setRows] = useState<Recipient[]>([])
  const [error, setError] = useState<string | null>(null)
  const [note, setNote] = useState<string | null>(null)
  async function load() { try { setRows(await api.campaignRecipients(c.id)) } catch (e) { setError(errText(e)) } }
  useEffect(() => { load() }, [c.id, c.sent, c.pending])
  async function mark(r: Recipient, status: 'sent' | 'skipped') { try { await api.markRecipient(c.id, r.customer_id, status); await load(); bump() } catch (e) { setError(errText(e)) } }
  async function sendAll() {
    setError(null); setNote(null)
    try { const r = await api.sendCampaignApi(c.id); setNote(`${r.sent} sent${r.failed ? `, ${r.failed} failed` : ''}${r.more ? '. Press again for the next batch.' : '.'}`); await load(); bump() } catch (e) { setError(errText(e)) }
  }
  return (
    <div className="stack" style={{ gap: 8 }}>
      <div className="notice small" style={{ background: 'var(--ground)' }}>{c.message}</div>
      <div className="row">
        <button className="btn sm primary" disabled={!rows.some((r) => r.status === 'pending')} onClick={sendAll}>Send all through WhatsApp Business</button>
        <span className="small muted">{api.mode === 'demo' ? 'Demo: nothing is really sent.' : 'Needs the WhatsApp Business account connected. Or send one by one below.'}</span>
      </div>
      {note && <div className="notice ok small">{note}</div>}
      {error && <div className="notice err small">{error}</div>}
      <div className="scroll" style={{ maxHeight: 320 }}><table>
        <thead><tr><th>Customer</th><th>Phone</th><th>Status</th><th></th></tr></thead>
        <tbody>{rows.map((r) => (
          <tr key={r.customer_id}><td>{r.full_name}</td><td>{r.phone}</td>
            <td><span className={'tag ' + (r.status === 'sent' ? 'good' : r.status === 'pending' ? 'warn' : 'grey')}>{r.status}</span>{r.error && <span className="small muted"> {r.error}</span>}</td>
            <td>{r.status === 'pending' && <span className="row" style={{ flexWrap: 'nowrap' }}>
              <a className="btn sm" href={`https://wa.me/${r.phone.replace(/^0/, '60')}?text=${encodeURIComponent(fill(c.message, r))}`} target="_blank" rel="noreferrer" onClick={() => setTimeout(() => mark(r, 'sent'), 300)}>Send on WhatsApp</a>
              <button className="btn sm ghost" onClick={() => mark(r, 'skipped')}>Skip</button></span>}</td></tr>
        ))}</tbody>
      </table></div>
    </div>
  )
}
