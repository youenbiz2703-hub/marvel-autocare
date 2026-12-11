// Reading the old-data sheet: CSV files saved from Excel, or rows pasted
// straight from Excel (tab-separated). Column names are matched loosely so the
// old system's own headings ("HP No", "No Plat", "Baki") mostly work as they are.
import type { LegacyRow } from './api'

export const FIELDS: { key: keyof LegacyRow; label: string; required: boolean; example: string; names: string[] }[] = [
  { key: 'name', label: 'Customer name', required: true, example: 'Ahmad Faiz', names: ['name', 'customername', 'fullname', 'custname', 'membername', 'nama', 'customer'] },
  { key: 'phone', label: 'Phone', required: true, example: '012-777 1111', names: ['phone', 'phoneno', 'phonenumber', 'mobile', 'mobileno', 'hp', 'hpno', 'handphone', 'contact', 'contactno', 'tel', 'telno', 'notel', 'nohp', 'telefon'] },
  { key: 'plate', label: 'Car plate', required: false, example: 'WQA 1111', names: ['plate', 'plateno', 'carplate', 'carplateno', 'carno', 'vehicleno', 'registration', 'regno', 'noplat', 'noplate', 'nokenderaan', 'vehicle'] },
  { key: 'car_model', label: 'Car model', required: false, example: 'Proton X70', names: ['carmodel', 'model', 'car', 'brand', 'brandmodel', 'make', 'vehiclemodel', 'kereta'] },
  { key: 'body_type', label: 'Car type', required: false, example: 'SUV', names: ['bodytype', 'cartype', 'vehicletype', 'type', 'size', 'category'] },
  { key: 'package_name', label: 'Package', required: false, example: 'Wash 10', names: ['package', 'packagename', 'pkg', 'packagetype', 'plan', 'membership', 'pakej'] },
  { key: 'total_uses', label: 'Total uses', required: false, example: '10', names: ['totaluses', 'total', 'totalwashes', 'totalsessions', 'sessions', 'qty', 'quantity', 'uses'] },
  { key: 'uses_left', label: 'Uses left', required: false, example: '6', names: ['usesleft', 'left', 'remaining', 'balance', 'bal', 'washesleft', 'sessionsleft', 'baki'] },
  { key: 'expiry_date', label: 'Expiry date', required: false, example: '31/12/2027', names: ['expirydate', 'expiry', 'expire', 'expiredate', 'expiredon', 'validuntil', 'validtill', 'exp', 'tarikhluput'] },
  { key: 'car_rule', label: 'Which cars', required: false, example: 'any car / one car', names: ['carrule', 'rule', 'whichcars', 'cars'] },
  { key: 'customer_ref', label: 'Old customer ID', required: false, example: 'S001', names: ['customerref', 'customerid', 'custid', 'custno', 'customerno', 'customercode', 'memberid', 'memberno', 'membercode'] },
  { key: 'package_ref', label: 'Old package ID', required: false, example: 'P-9001', names: ['packageref', 'packageid', 'pkgid', 'packageno', 'invoiceno', 'invoice', 'receiptno', 'refno', 'ref'] },
]

const norm = (h: string) => h.toLowerCase().replace(/[^a-z0-9]/g, '')

export function parseTable(text: string): string[][] {
  text = text.replace(/^﻿/, '')
  const first = text.split(/\r?\n/, 1)[0] ?? ''
  const delim = first.includes('\t') ? '\t' : (first.split(';').length > first.split(',').length ? ';' : ',')
  const rows: string[][] = []
  let row: string[] = [], cell = '', quoted = false
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (quoted) {
      if (ch === '"') { if (text[i + 1] === '"') { cell += '"'; i++ } else quoted = false }
      else cell += ch
    } else if (ch === '"' && cell === '') quoted = true
    else if (ch === delim) { row.push(cell); cell = '' }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++
      row.push(cell); cell = ''
      if (row.some((c) => c.trim() !== '')) rows.push(row)
      row = []
    } else cell += ch
  }
  row.push(cell)
  if (row.some((c) => c.trim() !== '')) rows.push(row)
  return rows
}

export interface Mapped { rows: LegacyRow[]; matched: { field: string; column: string }[]; ignored: string[]; missing: string[] }

export function mapColumns(table: string[][]): Mapped {
  const [header = [], ...body] = table
  const used = new Set<number>()
  const colFor: Partial<Record<keyof LegacyRow, number>> = {}
  // exact names first, then the looser ones, so "Total" does not steal "Total uses"
  for (const f of FIELDS) {
    const idx = header.findIndex((h, i) => !used.has(i) && norm(h) === norm(f.key))
    if (idx >= 0) { colFor[f.key] = idx; used.add(idx) }
  }
  for (const f of FIELDS) {
    if (colFor[f.key] !== undefined) continue
    const idx = header.findIndex((h, i) => !used.has(i) && f.names.includes(norm(h)))
    if (idx >= 0) { colFor[f.key] = idx; used.add(idx) }
  }
  const rows = body.map((cells) => {
    const r: LegacyRow = {}
    for (const f of FIELDS) { const i = colFor[f.key]; if (i !== undefined) r[f.key] = (cells[i] ?? '').trim() }
    return r
  })
  return {
    rows,
    matched: FIELDS.filter((f) => colFor[f.key] !== undefined).map((f) => ({ field: f.label, column: header[colFor[f.key]!] })),
    ignored: header.filter((_, i) => !used.has(i) && header[i].trim() !== ''),
    missing: FIELDS.filter((f) => f.required && colFor[f.key] === undefined).map((f) => f.label),
  }
}

const q = (s: string) => (/[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s)
export const TEMPLATE_CSV = [
  FIELDS.map((f) => f.key).join(','),
  ['Ahmad Faiz', '012-777 1111', 'WQA 1111', 'Proton X70', 'SUV', 'Wash 10', '10', '6', '31/12/2027', 'any car', 'S001', 'P-9001'].map(q).join(','),
  ['Ahmad Faiz', '012-777 1111', 'WQA 2222', 'Perodua Myvi', 'Hatchback', '', '', '', '', '', 'S001', ''].map(q).join(','),
  ['Siti Rahmah', '019-888 2222', 'BKL 3333', 'Honda City', 'Sedan', 'Polish 3', '3', '1', '30/06/2027', 'one car', 'S002', 'P-9002'].map(q).join(','),
].join('\n') + '\n'

// A practice file for the demo, with a few deliberate mistakes.
export const SAMPLE_CSV = `Customer Name,HP No,No Plat,Model,Type,Package,Total,Baki,Expiry,Member ID
Ahmad Faiz,+60 12-777 1111,WQA 1111,Proton X70,SUV,Wash 10 (old),10,6,31/12/2027,S001
Ahmad Faiz,0127771111,WQA 2222,Perodua Myvi,Hatchback,,,,,S001
Siti Rahmah,019-888 2222,BKL 3333,Honda City,Sedan,Wash 5 (old),5,2,30/06/2027,S002
Kumar Raj,011-2345 6789,PKN 4567,Toyota Vios,Sedan,Wash 10 (old),10,10,15/03/2027,S003
Wong Li Ting,016-555 8080,VCC 8080,Honda HR-V,SUV,Wash 10 (old),10,3,01/01/2026,S004
Mei Chen,12345,JHK 22,Myvi,Hatchback,Wash 5 (old),5,1,31/12/2027,S005
Hafiz Nordin,013-404 4040,ABC 1234,Axia,Hatchback,,,,,S006
Grace Tan,017-909 0909,MCC 99,Mazda 3,Sedan,Wash 5 (old),5,8,31/12/2027,S007
`

export function downloadText(name: string, text: string) {
  try {
    const url = URL.createObjectURL(new Blob([text], { type: 'text/csv;charset=utf-8' }))
    const a = document.createElement('a')
    a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove()
    setTimeout(() => URL.revokeObjectURL(url), 2000)
  } catch { /* downloads blocked in some previews */ }
}
