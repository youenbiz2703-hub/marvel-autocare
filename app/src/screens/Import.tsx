import { useState } from 'react'
import { api, type ImportResult, type LegacyRow } from '../api'
import { useApp } from '../App'
import { FIELDS, SAMPLE_CSV, TEMPLATE_CSV, downloadText, mapColumns, parseTable, type Mapped } from '../csv'
import { errText } from '../format'

export default function Import() {
  const { bump } = useApp()
  const [mapped, setMapped] = useState<Mapped | null>(null)
  const [source, setSource] = useState('')
  const [paste, setPaste] = useState('')
  const [result, setResult] = useState<ImportResult | null>(null)
  const [filter, setFilter] = useState<'all' | 'problems'>('all')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)

  function load(text: string, from: string) {
    setResult(null); setError(null)
    const table = parseTable(text)
    if (table.length < 2) { setMapped(null); setError('The file needs a heading row and at least one customer row.'); return }
    const m = mapColumns(table)
    setMapped(m); setSource(from)
    if (m.missing.length) setError(`No column found for: ${m.missing.join(', ')}. Rename that column heading and try again.`)
  }
  async function onFile(f: File | undefined) {
    if (!f) return
    if (/\.xlsx?$/i.test(f.name)) { setError('Save the Excel sheet as CSV first (File, Save As, CSV), or copy the rows and paste them below.'); return }
    load(await f.text(), f.name)
  }
  async function run(commit: boolean) {
    if (!mapped) return
    setBusy(true); setError(null)
    try { setResult(await api.importLegacy(mapped.rows as LegacyRow[], commit)); if (commit) bump() }
    catch (e) { setError(errText(e)) } finally { setBusy(false) }
  }
  async function copyTemplate() {
    try { await navigator.clipboard.writeText(TEMPLATE_CSV); setCopied(true); setTimeout(() => setCopied(false), 2000) } catch { setError('Copy was blocked here. Use Download template instead.') }
  }

  const S = result?.summary
  const shown = (result?.rows ?? []).filter((r) => filter === 'all' || r.status === 'error' || r.notes.length > 0)
  const canImport = !!mapped && !mapped.missing.length && !!result && !result.committed && result.summary.rows > result.summary.errors

  return (
    <div className="stack" style={{ maxWidth: 1100 }}>
      <h1>Bring over old customers and packages</h1>
      <p className="muted" style={{ margin: 0 }}>For moving data from the old SIS system. Check the file first: nothing is saved until you press Import, rows with problems are left out, and running the same file again will not add anything twice.</p>

      <section className="card stack">
        <h2>1. Get the sheet ready</h2>
        <p className="small muted" style={{ margin: 0 }}>One row per customer package. A customer with two cars and one package can have a second row with just the name, phone and the other plate. Only name and phone are required. Headings like "HP No", "No Plat" or "Baki" are recognised too.</p>
        <div className="scroll"><table>
          <thead><tr><th>Column</th><th>Needed?</th><th>Example</th></tr></thead>
          <tbody>{FIELDS.map((f) => <tr key={f.key}><td><b>{f.label}</b> <span className="small muted">({f.key})</span></td><td>{f.required ? 'Yes' : 'Optional'}</td><td>{f.example}</td></tr>)}</tbody>
        </table></div>
        <div className="row">
          <button className="btn sm" onClick={() => downloadText('marvel-import-template.csv', TEMPLATE_CSV)}>Download template</button>
          <button className="btn sm" onClick={copyTemplate}>{copied ? 'Copied' : 'Copy template'}</button>
        </div>
      </section>

      <section className="card stack">
        <h2>2. Choose the file</h2>
        <div className="row" style={{ alignItems: 'flex-end' }}>
          <div style={{ flex: '1 1 260px' }}><label htmlFor="file">CSV file</label><input id="file" type="file" accept=".csv,.txt,.xls,.xlsx" onChange={(e) => onFile(e.target.files?.[0])} /></div>
          {api.mode === 'demo' && <button className="btn" onClick={() => load(SAMPLE_CSV, 'practice file')}>Use a practice file</button>}
        </div>
        <details>
          <summary className="small" style={{ cursor: 'pointer' }}>Or paste rows copied from Excel (include the heading row)</summary>
          <textarea aria-label="Pasted rows" value={paste} onChange={(e) => setPaste(e.target.value)} style={{ minHeight: 120, marginTop: 8, fontFamily: 'ui-monospace, monospace', fontSize: 13 }} />
          <button className="btn sm" style={{ marginTop: 8 }} disabled={!paste.trim()} onClick={() => load(paste, 'pasted rows')}>Read pasted rows</button>
        </details>
        {mapped && (
          <div className="notice ok stack" style={{ gap: 6 }}>
            <b>{mapped.rows.length} rows read from {source}.</b>
            <span className="small">Matched: {mapped.matched.map((m) => `${m.field} ← "${m.column}"`).join(', ')}</span>
            {mapped.ignored.length > 0 && <span className="small">Not used: {mapped.ignored.join(', ')}</span>}
          </div>
        )}
        {error && <div className="notice err">{error}</div>}
        <div className="row">
          <button className="btn primary" disabled={!mapped || mapped.missing.length > 0 || busy} onClick={() => run(false)}>{busy && !result ? 'Checking…' : 'Check the file'}</button>
          {canImport && <button className="btn warn" disabled={busy} onClick={() => run(true)}>Import {result!.summary.rows - result!.summary.errors} good rows</button>}
        </div>
      </section>

      {S && (
        <section className="card stack">
          <div className="row between">
            <h2>3. {result!.committed ? 'Imported' : 'Check result (nothing saved yet)'}</h2>
            <div className="seg">
              <button className={filter === 'all' ? 'on' : ''} onClick={() => setFilter('all')}>All {S.rows}</button>
              <button className={filter === 'problems' ? 'on' : ''} onClick={() => setFilter('problems')}>Needs a look {S.errors + S.with_notes}</button>
            </div>
          </div>
          {result!.committed && <div className="notice ok" role="status">Saved. Imported customers show a reminder to confirm the privacy notice at their next visit.</div>}
          <div className="tiles">
            <div className="tile"><span className="muted small">New customers</span><span className="v">{S.customers_new}</span>{S.customers_existing > 0 && <span className="small muted">+{S.customers_existing} already in the system</span>}</div>
            <div className="tile"><span className="muted small">Cars</span><span className="v">{S.cars_new}</span></div>
            <div className="tile"><span className="muted small">Packages</span><span className="v">{S.packages_new}</span><span className="small muted">{S.washes_carried_over} uses carried over</span></div>
            <div className={'tile' + (S.errors ? ' warn' : '')}><span className="small">Rows with problems</span><span className="v">{S.errors}</span><span className="small">{S.errors ? 'left out, fix and run again' : 'none'}</span></div>
          </div>
          <div className="scroll"><table>
            <thead><tr><th>Row</th><th>Name</th><th>Phone</th><th>Plate</th><th>Package</th><th>Result</th><th>Notes</th></tr></thead>
            <tbody>{shown.slice(0, 500).map((r) => (
              <tr key={r.row}><td>{r.row + 1}</td><td>{r.name}</td><td>{r.phone}</td><td>{r.plate}</td><td>{r.package}</td>
                <td><span className={'tag ' + (r.status === 'error' ? 'warn' : r.status === 'imported' ? 'good' : 'grey')}>{r.status === 'error' ? 'problem' : result!.committed ? r.status : r.status === 'imported' ? 'ready' : 'skip'}</span></td>
                <td className="small">{r.notes.join('; ')}</td></tr>
            ))}</tbody>
          </table></div>
          {shown.length > 500 && <p className="small muted">Showing the first 500 rows.</p>}
          <p className="small muted" style={{ margin: 0 }}>Row numbers match the spreadsheet (row 1 is the heading).</p>
        </section>
      )}
    </div>
  )
}
