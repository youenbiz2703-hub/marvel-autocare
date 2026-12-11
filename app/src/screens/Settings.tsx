import { useEffect, useState } from 'react'
import { api, type BodyType, type Branch, type CarRule, type PackageType, type Promotion, type Role, type Service, type SizePrice, type StaffRow } from '../api'
import { useApp } from '../App'
import { dateOnly, errText, rm, toSen, todayKL } from '../format'

const roleLabel: Record<Role, string> = { owner: 'Owner', manager: 'Manager', counter: 'Counter staff' }

export default function Settings() {
  const { tick, bump, me } = useApp()
  const [pkgs, setPkgs] = useState<PackageType[]>([])
  const [svcs, setSvcs] = useState<Service[]>([])
  const [promos, setPromos] = useState<Promotion[]>([])
  const [staff, setStaff] = useState<StaffRow[]>([])
  const [branches, setBranches] = useState<Branch[]>([])
  const [sizes, setSizes] = useState<SizePrice[]>([])
  const [edit, setEdit] = useState<Record<string, string>>({})
  const [msg, setMsg] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    Promise.all([api.packageTypes(), api.services(), api.promotions(), api.staffList(), api.branches(), api.priceList()])
      .then(([p, s, pr, st, b, pl]) => { setPkgs(p); setSvcs(s); setPromos(pr); setStaff(st); setBranches(b); setSizes(pl.size_prices) })
      .catch((e) => setError(errText(e)))
  }, [tick])

  async function run(fn: () => Promise<unknown>, done: string) {
    setError(null); setMsg(null)
    try { const warn = await fn(); setMsg(typeof warn === 'string' && warn ? warn : done); bump() } catch (e) { setError(errText(e)) }
  }
  const priceCell = (kind: 'package' | 'service', id: string, price: number) => (
    <span className="row" style={{ flexWrap: 'nowrap' }}>
      <input aria-label="New price in RM" style={{ width: 110, height: 38 }} placeholder={rm(price)} value={edit[id] ?? ''} onChange={(e) => setEdit({ ...edit, [id]: e.target.value })} />
      <button className="btn sm" disabled={!edit[id]} onClick={() => run(async () => {
        const price_sen = toSen(edit[id] ?? '')
        if (kind === 'package') await api.updatePackageType(id, { price_sen }); else await api.updateService(id, { price_sen })
        setEdit({ ...edit, [id]: '' })
      }, `Price saved: ${rm(toSen(edit[id] ?? ''))}. The counter uses it from the next sale.`)}>Save</button>
    </span>
  )
  const toggle = (kind: 'package' | 'service', id: string, active: boolean) =>
    run(() => (kind === 'package' ? api.updatePackageType(id, { active }) : api.updateService(id, { active })), active ? 'Back on sale.' : 'Taken off sale.')

  return (
    <div className="stack">
      <h1>Packages, prices and staff</h1>
      <p className="muted" style={{ margin: 0 }}>Only the owner can change these. Counter staff always sell at these prices.</p>
      {msg && <div className="notice ok" role="status">{msg}</div>}
      {error && <div className="notice err">{error}</div>}

      <section className="card stack">
        <h2>Packages</h2>
        <div className="scroll"><table>
          <thead><tr><th>Package</th><th>Uses</th><th>Price</th><th>Change price</th><th>Valid</th><th>Which cars</th><th>On sale</th></tr></thead>
          <tbody>{pkgs.map((p) => (
            <tr key={p.id}><td><b>{p.name}</b></td><td>{p.uses_total}</td><td>{rm(p.price_sen)}</td><td>{priceCell('package', p.id, p.price_sen)}</td>
              <td>{p.validity_days ? `${p.validity_days} days` : 'No expiry'}</td><td>{p.car_rule === 'one_named_car' ? 'One named car' : 'Any registered car'}</td>
              <td><input type="checkbox" aria-label={'On sale: ' + p.name} checked={p.active} onChange={(e) => toggle('package', p.id, e.target.checked)} style={{ width: 20, height: 20 }} /></td></tr>
          ))}</tbody>
        </table></div>
        <AddPackage onAdd={(p) => run(() => api.createPackageType(p), `${p.name} added. It is on sale now.`)} />
      </section>

      <section className="card stack">
        <h2>Single services</h2>
        <div className="scroll"><table>
          <thead><tr><th>Service</th><th>Price</th><th>Change price</th><th>On sale</th></tr></thead>
          <tbody>{svcs.map((s) => (
            <tr key={s.id}><td><b>{s.name}</b></td><td>{rm(s.price_sen)}</td><td>{priceCell('service', s.id, s.price_sen)}</td>
              <td><input type="checkbox" aria-label={'On sale: ' + s.name} checked={s.active} onChange={(e) => toggle('service', s.id, e.target.checked)} style={{ width: 20, height: 20 }} /></td></tr>
          ))}</tbody>
        </table></div>
        <AddService onAdd={(s) => run(() => api.createService(s), `${s.name} added.`)} />
      </section>

      <SizePrices pkgs={pkgs} svcs={svcs} sizes={sizes} run={run} />

      <section className="card stack">
        <h2>Promotions on the customer page</h2>
        {promos.length === 0 ? <p className="muted small" style={{ margin: 0 }}>No promotions yet.</p> : (
          <div className="scroll"><table>
            <thead><tr><th>Promotion</th><th>From</th><th>Until</th><th>Showing</th></tr></thead>
            <tbody>{promos.map((p) => (
              <tr key={p.id}><td><b>{p.title}</b>{p.details && <div className="small muted">{p.details}</div>}</td><td>{dateOnly(p.starts_on)}</td><td>{dateOnly(p.ends_on)}</td>
                <td><input type="checkbox" aria-label={'Showing: ' + p.title} checked={p.active} onChange={(e) => run(() => api.updatePromotion(p.id, { active: e.target.checked }), e.target.checked ? 'Promotion showing.' : 'Promotion hidden.')} style={{ width: 20, height: 20 }} /></td></tr>
            ))}</tbody>
          </table></div>
        )}
        <AddPromotion onAdd={(p) => run(() => api.createPromotion(p), `"${p.title}" added. Customers see it on their page between those dates.`)} />
      </section>

      <section className="card stack">
        <h2>Staff</h2>
        <div className="scroll"><table>
          <thead><tr><th>Name</th><th>Role</th><th>Branch</th><th>Discount approval</th><th>PIN</th><th>Access</th><th></th></tr></thead>
          <tbody>{staff.map((s) => <StaffLine key={s.id} s={s} branches={branches} self={s.id === me.id} run={run} />)}</tbody>
        </table></div>
        <InviteStaff branches={branches} onInvite={(i) => run(() => api.inviteStaff(i), api.mode === 'live' ? `Invite sent to ${i.email}. They set their own password from the email.` : `${i.full_name} added (demo: no email is sent).`)} />
      </section>

      <section className="card stack">
        <h2>Back up the data</h2>
        <p className="small muted" style={{ margin: 0 }}>Downloads the customers, cars and package balances as spreadsheets (CSV). The database also keeps its own daily backups. Keep these files private: they have customer phone numbers.</p>
        <div><button className="btn" onClick={() => run(async () => {
          const files = await api.exportData()
          for (const f of files) download(`marvel-${f.name}-${todayKL()}.csv`, toCsv(f.rows))
        }, 'Download started: customers, cars and packages.')}>Download backup files</button></div>
      </section>
    </div>
  )
}

function AddPackage({ onAdd }: { onAdd: (p: Omit<PackageType, 'id' | 'active'>) => void }) {
  const [open, setOpen] = useState(false)
  const [f, setF] = useState({ name: '', uses: '10', price: '', days: '365', rule: 'any_registered_car' as CarRule })
  if (!open) return <div><button className="btn sm" onClick={() => setOpen(true)}>+ Add a package</button></div>
  const valid = f.name.trim().length >= 2 && Number(f.uses) >= 1 && toSen(f.price) > 0
  return (
    <div className="notice stack" style={{ gap: 10, background: 'var(--ground)' }}>
      <div className="row" style={{ alignItems: 'flex-end' }}>
        <div style={{ flex: '2 1 200px' }}><label htmlFor="np-name">Package name</label><input id="np-name" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder="e.g. Wash 10" /></div>
        <div style={{ flex: '1 1 90px' }}><label htmlFor="np-uses">Number of uses</label><input id="np-uses" inputMode="numeric" value={f.uses} onChange={(e) => setF({ ...f, uses: e.target.value })} /></div>
        <div style={{ flex: '1 1 100px' }}><label htmlFor="np-price">Price (RM)</label><input id="np-price" inputMode="decimal" value={f.price} onChange={(e) => setF({ ...f, price: e.target.value })} /></div>
        <div style={{ flex: '1 1 110px' }}><label htmlFor="np-days">Valid for (days, blank = no expiry)</label><input id="np-days" inputMode="numeric" value={f.days} onChange={(e) => setF({ ...f, days: e.target.value })} /></div>
      </div>
      <div className="seg" role="group" aria-label="Which cars">
        <button className={f.rule === 'any_registered_car' ? 'on' : ''} onClick={() => setF({ ...f, rule: 'any_registered_car' })}>Any registered car</button>
        <button className={f.rule === 'one_named_car' ? 'on' : ''} onClick={() => setF({ ...f, rule: 'one_named_car' })}>One named car</button>
      </div>
      <div className="row">
        <button className="btn primary sm" disabled={!valid} onClick={() => { onAdd({ name: f.name.trim(), uses_total: Number(f.uses), price_sen: toSen(f.price), validity_days: f.days.trim() ? Number(f.days) : null, car_rule: f.rule }); setOpen(false); setF({ ...f, name: '', price: '' }) }}>Add package</button>
        <button className="btn sm ghost" onClick={() => setOpen(false)}>Cancel</button>
      </div>
    </div>
  )
}

function AddService({ onAdd }: { onAdd: (s: { name: string; price_sen: number }) => void }) {
  const [name, setName] = useState('')
  const [price, setPrice] = useState('')
  return (
    <div className="row" style={{ alignItems: 'flex-end' }}>
      <div style={{ flex: '2 1 200px' }}><label htmlFor="ns-name">New service</label><input id="ns-name" value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Engine bay cleaning" /></div>
      <div style={{ flex: '1 1 100px' }}><label htmlFor="ns-price">Price (RM)</label><input id="ns-price" inputMode="decimal" value={price} onChange={(e) => setPrice(e.target.value)} /></div>
      <button className="btn sm" disabled={name.trim().length < 2 || toSen(price) <= 0} onClick={() => { onAdd({ name: name.trim(), price_sen: toSen(price) }); setName(''); setPrice('') }}>Add service</button>
    </div>
  )
}

function AddPromotion({ onAdd }: { onAdd: (p: Omit<Promotion, 'id' | 'active'>) => void }) {
  const today = todayKL()
  const [f, setF] = useState({ title: '', details: '', from: today, to: today })
  const valid = f.title.trim().length >= 3 && f.to >= f.from
  return (
    <div className="row" style={{ alignItems: 'flex-end' }}>
      <div style={{ flex: '2 1 180px' }}><label htmlFor="pr-title">New promotion</label><input id="pr-title" value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} placeholder="e.g. Free interior vacuum" /></div>
      <div style={{ flex: '2 1 200px' }}><label htmlFor="pr-details">Details</label><input id="pr-details" value={f.details} onChange={(e) => setF({ ...f, details: e.target.value })} placeholder="With any 10-wash package" /></div>
      <div style={{ flex: '1 1 140px' }}><label htmlFor="pr-from">From</label><input id="pr-from" type="date" value={f.from} onChange={(e) => setF({ ...f, from: e.target.value })} /></div>
      <div style={{ flex: '1 1 140px' }}><label htmlFor="pr-to">Until</label><input id="pr-to" type="date" value={f.to} onChange={(e) => setF({ ...f, to: e.target.value })} /></div>
      <button className="btn sm" disabled={!valid} onClick={() => { onAdd({ title: f.title.trim(), details: f.details.trim() || null, starts_on: f.from, ends_on: f.to }); setF({ title: '', details: '', from: today, to: today }) }}>Add promotion</button>
    </div>
  )
}

function StaffLine({ s, branches, self, run }: { s: StaffRow; branches: Branch[]; self: boolean; run: (fn: () => Promise<unknown>, done: string) => void }) {
  const [editing, setEditing] = useState(false)
  const [f, setF] = useState({ name: s.full_name, role: s.role, branch: s.branch_id ?? branches[0]?.id ?? '', limit: s.max_discount_sen != null ? String(s.max_discount_sen / 100) : '50' })
  const input = (active: boolean) => ({ full_name: f.name, role: f.role, branch_id: f.role === 'owner' ? null : f.branch || null, max_discount_sen: f.role === 'manager' ? toSen(f.limit) : null, active })
  if (editing) return (
    <tr>
      <td><input aria-label="Name" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} style={{ height: 38 }} /></td>
      <td><select aria-label="Role" value={f.role} disabled={self} onChange={(e) => setF({ ...f, role: e.target.value as Role })} style={{ height: 38 }}>
        {(['counter', 'manager', 'owner'] as Role[]).map((r) => <option key={r} value={r}>{roleLabel[r]}</option>)}</select></td>
      <td>{f.role === 'owner' ? 'All' : <select aria-label="Branch" value={f.branch} onChange={(e) => setF({ ...f, branch: e.target.value })} style={{ height: 38 }}>{branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</select>}</td>
      <td>{f.role === 'manager' ? <span className="row" style={{ flexWrap: 'nowrap' }}>Up to RM <input aria-label="Discount limit in RM" inputMode="decimal" value={f.limit} onChange={(e) => setF({ ...f, limit: e.target.value })} style={{ width: 80, height: 38 }} /></span> : f.role === 'owner' ? 'Any amount' : 'No'}</td>
      <td colSpan={3}><span className="row"><button className="btn sm primary" onClick={() => { run(() => api.updateStaff(s.id, input(s.active)), `${f.name} updated.`); setEditing(false) }}>Save</button><button className="btn sm ghost" onClick={() => setEditing(false)}>Cancel</button></span></td>
    </tr>
  )
  return (
    <tr style={{ opacity: s.active ? 1 : 0.55 }}>
      <td>{s.full_name}{self && <span className="small muted"> (you)</span>}</td><td>{roleLabel[s.role]}</td><td>{s.branch ?? 'All'}</td>
      <td>{s.role === 'owner' ? 'Any amount' : s.role === 'manager' ? `Up to ${rm(s.max_discount_sen ?? 0)}` : 'No'}</td>
      <td>{s.role === 'counter' ? '—' : s.has_pin ? <span className="row" style={{ flexWrap: 'nowrap' }}>Set <button className="btn sm ghost" onClick={() => run(() => api.resetStaffPin(s.id), `${s.full_name}'s PIN cleared. They set a new one under My account.`)}>Reset</button></span> : <span className="tag warn">Not set</span>}</td>
      <td>{s.active ? 'Active' : 'Switched off'}</td>
      <td><span className="row" style={{ flexWrap: 'nowrap' }}>
        <button className="btn sm" onClick={() => setEditing(true)}>Edit</button>
        {!self && <button className="btn sm ghost" onClick={() => run(() => api.updateStaff(s.id, { ...input(!s.active), full_name: s.full_name, role: s.role, branch_id: s.branch_id, max_discount_sen: s.max_discount_sen }), s.active ? `${s.full_name} can no longer sign in.` : `${s.full_name} can sign in again.`)}>{s.active ? 'Switch off' : 'Switch on'}</button>}
      </span></td>
    </tr>
  )
}

function InviteStaff({ branches, onInvite }: { branches: Branch[]; onInvite: (i: { email: string; full_name: string; role: Role; branch_id: string | null; max_discount_sen: number | null }) => void }) {
  const [open, setOpen] = useState(false)
  const [f, setF] = useState({ name: '', email: '', role: 'counter' as Role, branch: '', limit: '50' })
  if (!open) return <div><button className="btn sm" onClick={() => setOpen(true)}>+ Add staff</button></div>
  const branch = f.branch || branches[0]?.id || ''
  const valid = f.name.trim().length >= 2 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(f.email.trim())
  return (
    <div className="notice stack" style={{ gap: 10, background: 'var(--ground)' }}>
      <div className="row" style={{ alignItems: 'flex-end' }}>
        <div style={{ flex: '2 1 180px' }}><label htmlFor="st-name">Name</label><input id="st-name" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></div>
        <div style={{ flex: '2 1 200px' }}><label htmlFor="st-email">Email (they get an invite to set a password)</label><input id="st-email" type="email" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} /></div>
      </div>
      <div className="row" style={{ alignItems: 'flex-end' }}>
        <div className="seg" role="group" aria-label="Role">{(['counter', 'manager', 'owner'] as Role[]).map((r) => <button key={r} className={f.role === r ? 'on' : ''} onClick={() => setF({ ...f, role: r })}>{roleLabel[r]}</button>)}</div>
        {f.role !== 'owner' && <div style={{ flex: '1 1 140px' }}><label htmlFor="st-branch">Branch</label><select id="st-branch" value={branch} onChange={(e) => setF({ ...f, branch: e.target.value })}>{branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</select></div>}
        {f.role === 'manager' && <div style={{ flex: '1 1 140px' }}><label htmlFor="st-limit">Can approve discounts up to (RM)</label><input id="st-limit" inputMode="decimal" value={f.limit} onChange={(e) => setF({ ...f, limit: e.target.value })} /></div>}
      </div>
      <div className="row">
        <button className="btn primary sm" disabled={!valid} onClick={() => { onInvite({ email: f.email.trim(), full_name: f.name.trim(), role: f.role, branch_id: f.role === 'owner' ? null : branch, max_discount_sen: f.role === 'manager' ? toSen(f.limit) : null }); setOpen(false); setF({ ...f, name: '', email: '' }) }}>Add staff</button>
        <button className="btn sm ghost" onClick={() => setOpen(false)}>Cancel</button>
      </div>
    </div>
  )
}

function toCsv(rows: Record<string, unknown>[]): string {
  if (!rows.length) return ''
  const cols = Object.keys(rows[0])
  const cell = (v: unknown) => {
    const s = v == null ? '' : v instanceof Date ? v.toISOString() : String(v)
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
  }
  return '﻿' + [cols.join(','), ...rows.map((r) => cols.map((c) => cell(r[c])).join(','))].join('\n') + '\n'
}
function download(name: string, text: string) {
  try {
    const url = URL.createObjectURL(new Blob([text], { type: 'text/csv;charset=utf-8' }))
    const a = document.createElement('a'); a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove()
    setTimeout(() => URL.revokeObjectURL(url), 2000)
  } catch { /* downloads are blocked in some previews */ }
}

const BODIES: { b: BodyType; label: string }[] = [
  { b: 'hatchback', label: 'Hatchback' }, { b: 'sedan', label: 'Sedan' }, { b: 'suv', label: 'SUV' }, { b: 'mpv', label: 'MPV' }, { b: 'other', label: 'Other' },
]
function SizePrices({ pkgs, svcs, sizes, run }: { pkgs: PackageType[]; svcs: Service[]; sizes: SizePrice[]; run: (fn: () => Promise<unknown>, done: string) => void }) {
  const items = [...svcs.map((x) => ({ kind: 'service' as const, ...x })), ...pkgs.map((x) => ({ kind: 'package' as const, ...x }))]
  const [sel, setSel] = useState('')
  const [vals, setVals] = useState<Record<string, string>>({})
  const item = items.find((i) => `${i.kind}:${i.id}` === sel)
  const current = (b: BodyType) => sizes.find((sp) => sp.body_type === b && (item?.kind === 'package' ? sp.package_type_id === item.id : sp.service_id === item?.id))
  useEffect(() => {
    if (!item) { setVals({}); return }
    setVals(Object.fromEntries(BODIES.map(({ b }) => [b, current(b) ? String(current(b)!.price_sen / 100) : ''])))
  }, [sel, sizes])
  const summary = items.filter((i) => sizes.some((sp) => (i.kind === 'package' ? sp.package_type_id === i.id : sp.service_id === i.id)))
  return (
    <section className="card stack">
      <h2>Prices by car size</h2>
      <p className="small muted" style={{ margin: 0 }}>Optional. Leave a size blank to use the normal price. The counter charges the price for the car chosen in the sale.</p>
      {summary.length > 0 && <span className="small">Size prices set for: {summary.map((i) => i.name).join(', ')}</span>}
      <div style={{ maxWidth: 360 }}><label htmlFor="sz-item">Package or service</label>
        <select id="sz-item" value={sel} onChange={(e) => setSel(e.target.value)}>
          <option value="">Choose…</option>
          {items.map((i) => <option key={`${i.kind}:${i.id}`} value={`${i.kind}:${i.id}`}>{i.name} (normal {rm(i.price_sen)})</option>)}
        </select></div>
      {item && (
        <>
          <div className="row" style={{ alignItems: 'flex-end' }}>
            {BODIES.map(({ b, label }) => (
              <div key={b} style={{ flex: '1 1 100px' }}><label htmlFor={`sz-${b}`}>{label} (RM)</label>
                <input id={`sz-${b}`} inputMode="decimal" placeholder={String(item.price_sen / 100)} value={vals[b] ?? ''} onChange={(e) => setVals({ ...vals, [b]: e.target.value })} /></div>
            ))}
          </div>
          <div><button className="btn sm primary" onClick={() => run(async () => {
            for (const { b } of BODIES) {
              const was = current(b)?.price_sen ?? null
              const now = vals[b]?.trim() ? toSen(vals[b]) : null
              if (now !== was) await api.setSizePrice(item.kind, item.id, b, now)
            }
          }, `Size prices saved for ${item.name}.`)}>Save size prices</button></div>
        </>
      )}
    </section>
  )
}
