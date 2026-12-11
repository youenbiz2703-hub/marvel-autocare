import { useEffect, useState } from 'react'
import QRCode from 'qrcode'
import { api, type CustomerDetail } from '../api'
import { useApp } from '../App'
import { errText } from '../format'

// Where customers open their page. In the live system this is Marvel's web
// address (set VITE_PUBLIC_URL), e.g. https://<address>/c/<personal code>.
export function customerUrl(token: string) {
  const base = (import.meta.env.VITE_PUBLIC_URL as string | undefined) || location.origin
  return `${base.replace(/\/$/, '')}/c/${token}`
}
const waNumber = (phone: string) => phone.replace(/^0/, '60')

export default function CustomerLink({ c, onChanged }: { c: CustomerDetail; onChanged: () => void }) {
  const { me, setPageToken, go } = useApp()
  const [qr, setQr] = useState<string | null>(null)
  const [msg, setMsg] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const url = customerUrl(c.page_token)
  const first = c.full_name.split(' ')[0]
  const wa = `https://wa.me/${waNumber(c.phone)}?text=${encodeURIComponent(`Hi ${first}, this is Marvel Autocare. You can check your package balance and our promotions anytime here: ${url}`)}`

  useEffect(() => { QRCode.toDataURL(url, { margin: 1, width: 360, errorCorrectionLevel: 'M' }).then(setQr).catch(() => setQr(null)) }, [url])

  async function copy() {
    try { await navigator.clipboard.writeText(url); setMsg('Link copied.') } catch { setError('Copy was blocked here. Long-press the link to copy it.') }
  }
  async function reissue() {
    setError(null)
    try { await api.reissuePageToken(c.id); setMsg('New link made. The old link and QR code no longer work.'); onChanged() } catch (e) { setError(errText(e)) }
  }
  function print() { try { window.print() } catch { setError('Printing is blocked in this preview.') } }

  return (
    <div className="card stack">
      <div className="row between"><h2>Customer's own page</h2><span className="small muted">No app or login needed</span></div>
      <div className="row" style={{ alignItems: 'flex-start', gap: 20 }}>
        <div className="print-card">
          <div className="small" style={{ fontWeight: 700, letterSpacing: '.06em' }}>MARVEL AUTOCARE</div>
          <div style={{ fontWeight: 700, fontSize: 18 }}>Hi {first}</div>
          {qr ? <img src={qr} alt={`QR code for ${first}'s page`} width={180} height={180} /> : <div className="spinner" />}
          <div className="small">Scan to see your washes left, promotions and leave a review.</div>
          <div className="small muted">Personal link. Please keep it private.</div>
        </div>
        <div className="stack" style={{ flex: '1 1 260px', minWidth: 0 }}>
          <span className="small muted" style={{ wordBreak: 'break-all' }}>{url}</span>
          {api.mode === 'demo' && <span className="small muted">Demo: the link and QR code work once the system is live on Marvel's web address. Use Preview to see the page now.</span>}
          <div className="row">
            <a className="btn sm primary" href={wa} target="_blank" rel="noreferrer">Send on WhatsApp</a>
            <button className="btn sm" onClick={copy}>Copy link</button>
            <button className="btn sm" onClick={print}>Print card</button>
            <button className="btn sm" onClick={() => { setPageToken(c.page_token); go('customer-page') }}>Preview</button>
            {me.role !== 'counter' && <button className="btn sm" onClick={reissue}>New link</button>}
          </div>
          <span className="small muted">WhatsApp opens with the message ready for {c.phone}. If a customer's link gets shared by mistake, a manager can make a new one.</span>
          {msg && <div className="notice ok" role="status">{msg}</div>}
          {error && <div className="notice err">{error}</div>}
        </div>
      </div>
    </div>
  )
}
