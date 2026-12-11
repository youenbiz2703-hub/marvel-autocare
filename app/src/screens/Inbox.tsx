import { useEffect, useRef, useState } from 'react'
import { api, type ChatMsg, type ChatThread } from '../api'
import { useApp } from '../App'
import { errText, when } from '../format'

// Customer messages from their own page. Refreshes every 10 seconds.
export default function Inbox() {
  const { bump, setCustomerId, go } = useApp()
  const [threads, setThreads] = useState<ChatThread[]>([])
  const [sel, setSel] = useState<string | null>(null)
  const [msgs, setMsgs] = useState<ChatMsg[]>([])
  const [text, setText] = useState('')
  const [error, setError] = useState<string | null>(null)
  const end = useRef<HTMLDivElement>(null)

  async function loadThreads() { try { setThreads(await api.chatThreads()) } catch (e) { setError(errText(e)) } }
  async function loadThread(id: string) { try { setMsgs(await api.chatThread(id)); bump() } catch (e) { setError(errText(e)) } }
  useEffect(() => { loadThreads(); const t = setInterval(loadThreads, 10000); return () => clearInterval(t) }, [])
  useEffect(() => { if (!sel) return; loadThread(sel); const t = setInterval(() => loadThread(sel), 10000); return () => clearInterval(t) }, [sel])
  useEffect(() => { end.current?.scrollIntoView({ block: 'nearest' }) }, [msgs.length])

  async function reply(e: React.FormEvent) {
    e.preventDefault(); if (!sel) return; setError(null)
    try { await api.staffReply(sel, text); setText(''); await loadThread(sel); await loadThreads() } catch (err) { setError(errText(err)) }
  }
  const current = threads.find((t) => t.customer_id === sel)

  return (
    <div className="stack">
      <h1>Customer messages</h1>
      {error && <div className="notice err">{error}</div>}
      <div className="split">
        <aside className="side card stack" style={{ gap: 4, padding: 8 }}>
          {threads.length === 0 && <p className="muted small" style={{ margin: 8 }}>No messages yet. Customers write from their own page.</p>}
          {threads.map((t) => (
            <button key={t.customer_id} className={'hit' + (t.customer_id === sel ? ' on' : '')} onClick={() => setSel(t.customer_id)} style={{ textAlign: 'left' }}>
              <div className="row between" style={{ flexWrap: 'nowrap' }}><b>{t.full_name}</b>{t.unread > 0 && <span className="badge">{t.unread}</span>}</div>
              <div className="small muted" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{t.last_sender === 'staff' ? 'You: ' : ''}{t.last_body}</div>
              <div className="small muted">{when(t.last_at)}</div>
            </button>
          ))}
        </aside>
        <section className="main card stack">
          {!current ? <p className="muted">Choose a conversation.</p> : (
            <>
              <div className="row between"><h2>{current.full_name}</h2>
                <span className="row"><span className="small muted">{current.phone}</span>
                  <button className="btn sm" onClick={() => { setCustomerId(current.customer_id); go('counter') }}>Open customer</button></span></div>
              <div className="stack" style={{ gap: 6, maxHeight: 420, overflowY: 'auto' }}>
                {msgs.map((m) => (
                  <div key={m.id} style={{ alignSelf: m.sender === 'staff' ? 'flex-end' : 'flex-start', maxWidth: '75%', background: m.sender === 'staff' ? 'var(--accent-tint, #eaf1fd)' : 'var(--ground)', borderRadius: 12, padding: '8px 12px' }}>
                    <div>{m.body}</div>
                    <div className="small muted">{m.sender === 'staff' ? `${m.staff ?? 'Staff'} · ` : ''}{when(m.at)}{m.sender === 'staff' && m.read ? ' · seen' : ''}</div>
                  </div>
                ))}
                <div ref={end} />
              </div>
              <form className="row" style={{ flexWrap: 'nowrap' }} onSubmit={reply}>
                <input aria-label="Reply" value={text} maxLength={1000} onChange={(e) => setText(e.target.value)} placeholder="Write a reply" />
                <button className="btn primary" type="submit" disabled={!text.trim()}>Send</button>
              </form>
            </>
          )}
        </section>
      </div>
    </div>
  )
}
