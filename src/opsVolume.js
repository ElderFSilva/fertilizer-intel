// ── Volume report: how many tonnes were sold, broken down any way ──
// One flat line per sale on a vessel (a combined lot is opened back into its
// sales, so each client and trader gets its own tonnes), then grouped by one or
// two dimensions. Rulings (Elder, 2026-12-16):
//   · the main figure is the FINAL quantity of each lot, the "Vol. Tolerance +/- (MT)"
//     number of the Cargo Breakdown; the quantity as originally sold sits beside it
//   · the period follows the shipment's LAYCAN MONTH, not the sale date
//   · unsold volume on a vessel is never counted as sold (shown apart)
//   · sales not yet on a vessel are left out unless asked for
//   · past vessels (2025) come from the table ops_volume_history, one row per
//     Cargo Breakdown line, loaded by SQL from the desk's workbooks. They are
//     closed vessels with no trader (Elder, 2026-12-16) and touch nothing else.
// Texts are grouped without regard to case and spacing ("Ferticel" and
// "FERTICEL " are one client), shown in their most used spelling.
import * as XLSX from 'xlsx'
import { num, laycanRank, guessLaycan, saleDateOf, shipmentLabel } from './cloudOps.js'

export const NOT_ON_VESSEL = 'Not yet on a vessel'

export const DIMENSIONS = [
  { id: 'client', label: 'Client' },
  { id: 'product', label: 'Product' },
  { id: 'port', label: 'Discharge port' },
  { id: 'loadPort', label: 'Load port' },
  { id: 'vessel', label: 'Vessel' },
  { id: 'month', label: 'Laycan month' },
  { id: 'year', label: 'Year' },
  { id: 'trader', label: 'Trader' },
]
export const dimLabel = id => DIMENSIONS.find(d => d.id === id)?.label || 'Total'

// Product family of a grade, also for free text typed on unsold rows ("AMSUL 21%")
export function productFamily(p) {
  const t = String(p || '').trim()
  if (!t) return ''
  if (/^mc\s*20/i.test(t)) return 'MC20%'
  if (/\bn\s*43\b/i.test(t)) return 'N43 + 2.5S'
  if (/amsul|ammonium\s*sul/i.test(t)) return 'Amsul'
  if (/urea/i.test(t)) return 'Urea'
  if (/\bmap\b/i.test(t)) return 'MAP'
  if (/\bssp\b/i.test(t)) return 'SSP'
  if (/\btsp\b/i.test(t)) return 'TSP'
  if (/^np\b/i.test(t)) return 'NP'
  return t
}

const keyOf = v => String(v ?? '').trim().replace(/\s+/g, ' ').toLowerCase()
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
export const monthLabel = rank => (rank >= 0 ? `${MONTHS[rank % 12]} ${Math.floor(rank / 12)}` : 'No laycan month')
export const yearOf = rank => (rank >= 0 ? Math.floor(rank / 12) : null)
// "Paranaguá - BR" (as the workbooks write it) and "Paranaguá" are one port
const portText = v => String(v ?? '').trim().replace(/\s+/g, ' ').replace(/\s+-\s+[A-Za-z]{2}$/, '')

// Every line the report can count.
//   rowsByShipment — breakdownRows() of each shipment
//   unallocated    — sales on no shipment yet
//   history        — rows of ops_volume_history (past vessels)
export function volumeLines({ shipments, rowsByShipment, unallocated = [], history = [], traderNames = {} }) {
  const out = []
  const trader = s => (s ? traderNames[s.trader_id] || 'Trader' : '—')
  shipments.forEach(sh => {
    const month = laycanRank(sh.laycan)
    ;(rowsByShipment[sh.id] || []).forEach(r => {
      const parts = r.parts || [r]
      parts.forEach(p => {
        out.push({
          lotKey: r.parcel.id,                   // a combined lot counts as one lot
          shipmentId: sh.id, vessel: shipmentLabel(sh), status: sh.status || 'open', month,
          onVessel: true, unsold: !!p.unsold,
          ref: r.lgRef || '', client: p.unsold ? 'Unsold' : p.client, trader: p.unsold ? '—' : trader(p.sale),
          product: p.product || '', port: p.port || '', loadPort: r.loadPort || '',
          saleDate: p.sale ? saleDateOf(p.sale) : '',
          tons: num(p.tons), soldTons: p.unsold ? 0 : num(p.soldTons), price: p.unsold ? 0 : num(p.price),
        })
      })
    })
  })
  history.forEach(h => {
    const sh = { vessel: h.vessel, laycan: h.laycan }
    out.push({
      lotKey: `hist:${h.id}`, shipmentId: `hist:${h.vessel}|${h.laycan}`, vessel: shipmentLabel(sh), status: 'closed',
      month: laycanRank(h.laycan), onVessel: true, unsold: false, history: true,
      ref: h.lg_ref || '', client: h.client || '—', trader: '—',
      product: h.product || '', port: h.port || '', loadPort: h.load_port || '',
      saleDate: '',
      tons: num(h.final_qty), soldTons: num(h.sold_qty) || num(h.final_qty), price: num(h.price),
    })
  })
  unallocated.forEach(s => {
    const tons = num(s.volume)
    out.push({
      lotKey: `sale:${s.id}`, shipmentId: '', vessel: NOT_ON_VESSEL, status: '', month: laycanRank(guessLaycan(s.laycan, saleDateOf(s))),
      onVessel: false, unsold: false,
      ref: '', client: s.client || '—', trader: trader(s),
      product: s.product || '', port: s.port || '', loadPort: '',
      saleDate: saleDateOf(s),
      tons, soldTons: num(s.opsOriginal?.volume) || tons, price: num(s.donePrice),
    })
  })
  return out
}

// The laycan months present in the lines, oldest first (for the period pickers)
export function monthsIn(lines) {
  return [...new Set(lines.map(l => l.month).filter(m => m >= 0))].sort((a, b) => a - b)
}

// The laycan years present in the lines, newest first
export function yearsIn(lines) {
  return [...new Set(lines.map(l => yearOf(l.month)).filter(y => y != null))].sort((a, b) => b - a)
}

// f: { year, from, to (month ranks or ''), status ('open'|'closed'|''), client, product, port, vessel, trader (keys or ''), withUnallocated, family }
export function filterLines(lines, f) {
  return lines.filter(l => {
    if (!l.onVessel && !f.withUnallocated) return false
    if (f.year && String(yearOf(l.month)) !== String(f.year)) return false
    if (f.from !== '' && f.from != null && !(l.month >= +f.from)) return false
    if (f.to !== '' && f.to != null && !(l.month >= 0 && l.month <= +f.to)) return false
    if (f.status && l.onVessel && l.status !== f.status) return false
    for (const d of ['client', 'port', 'trader']) if (f[d] && keyOf(valueOf(l, d)) !== f[d]) return false
    if (f.product && keyOf(valueOf(l, 'product', f.family)) !== f.product) return false
    if (f.vessel && l.vessel !== f.vessel) return false
    return true
  })
}

// The value of a line on one dimension (the display text)
export function valueOf(l, dim, family) {
  if (dim === 'product') return (family ? productFamily(l.product) : l.product) || '—'
  if (dim === 'month') return monthLabel(l.month)
  if (dim === 'year') return l.month >= 0 ? String(yearOf(l.month)) : 'No laycan'
  if (dim === 'port' || dim === 'loadPort') return portText(l[dim]) || '—'
  if (dim === 'total') return 'Total'
  return String(l[dim] ?? '').trim().replace(/\s+/g, ' ') || '—'
}

// Choices of a filter: [{ key, label }] in alphabetical order
export function choices(lines, dim, family) {
  const g = groupText(lines, dim, family)
  return [...g.values()].map(x => ({ key: x.key, label: x.label })).sort((a, b) => a.label.localeCompare(b.label))
}

function groupText(lines, dim, family) {
  const m = new Map()
  lines.forEach(l => {
    const v = valueOf(l, dim, family)
    const k = dim === 'vessel' ? `${l.shipmentId}|${v}` : dim === 'month' ? String(l.month) : dim === 'year' ? String(yearOf(l.month)) : keyOf(v)
    let g = m.get(k)
    if (!g) { g = { key: dim === 'vessel' ? l.vessel : k, spell: {}, lines: [], order: dim === 'month' ? l.month : dim === 'year' ? (yearOf(l.month) ?? -1) : null }; m.set(k, g) }
    g.spell[v] = (g.spell[v] || 0) + 1
    g.lines.push(l)
  })
  m.forEach(g => { g.label = Object.entries(g.spell).sort((a, b) => b[1] - a[1])[0][0] })
  return m
}

// Totals of a set of lines. Unsold lines are kept apart and never in "tons".
export function totals(lines) {
  let tons = 0, soldTons = 0, value = 0, pricedTons = 0, unsoldTons = 0
  const lots = new Set()
  lines.forEach(l => {
    if (l.unsold) { unsoldTons += l.tons; return }
    tons += l.tons; soldTons += l.soldTons; lots.add(l.lotKey)
    if (l.price > 0) { value += l.tons * l.price; pricedTons += l.tons }
  })
  return { tons, soldTons, value, avgPrice: pricedTons ? value / pricedTons : 0, lots: lots.size, unsoldTons }
}

// Groups the SOLD lines by dim1 (and dim2). Rows sorted by tonnes, months and
// vessels in time order. Each row: { label, ...totals, share, cells: { dim2 key: tons } }
export function groupLines(lines, dim1, dim2, family) {
  const sold = lines.filter(l => !l.unsold)
  const all = totals(sold)
  const cols = dim2 && dim2 !== dim1
    ? [...groupText(sold, dim2, family).values()].map(g => ({ key: g.key, label: g.label, order: g.order, tons: totals(g.lines).tons, lines: g.lines }))
    : []
  sortGroups(cols, dim2, sold)
  const rows = dim1 === 'total'
    ? [{ label: 'Total', lines: sold }]
    : [...groupText(sold, dim1, family).values()].map(g => ({ label: g.label, key: g.key, order: g.order, lines: g.lines }))
  rows.forEach(r => {
    Object.assign(r, totals(r.lines))
    r.share = all.tons ? r.tons / all.tons : 0
    if (cols.length) {
      r.cells = {}
      const sub = groupText(r.lines, dim2, family)
      sub.forEach(g => { r.cells[g.key] = totals(g.lines).tons })
    }
  })
  sortGroups(rows, dim1, sold)
  return { rows, cols, total: all }
}

function sortGroups(arr, dim, sold) {
  if (dim === 'month' || dim === 'year') arr.sort((a, b) => (a.order ?? -1) - (b.order ?? -1))
  else if (dim === 'vessel') {
    const first = {}
    sold.forEach(l => { if (first[l.vessel] == null || l.month < first[l.vessel]) first[l.vessel] = l.month })
    arr.sort((a, b) => (first[a.key] ?? -1) - (first[b.key] ?? -1) || String(a.label).localeCompare(String(b.label)))
  } else arr.sort((a, b) => (b.tons ?? 0) - (a.tons ?? 0) || String(a.label).localeCompare(String(b.label)))
}

// ── Excel ──
const T = '#,##0.000', U = '#,##0.00', P = '0.0%'

function sheetFrom(aoa, formats, widths) {
  const ws = XLSX.utils.aoa_to_sheet(aoa)
  // formats: { colIndex: fmt } applied to every numeric cell of that column
  Object.keys(ws).forEach(ref => {
    if (ref[0] === '!') return
    const c = ws[ref]
    if (c.t !== 'n') return
    const col = XLSX.utils.decode_cell(ref).c
    if (formats[col]) c.z = formats[col]
  })
  ws['!cols'] = widths.map(w => ({ wch: w }))
  return ws
}

const r3 = n => Math.round((Number(n) || 0) * 1000) / 1000
const r2 = n => Math.round((Number(n) || 0) * 100) / 100

// One-level table: rows of the dimension with all the figures
function plainTable(g, dim) {
  const head = [dimLabel(dim), 'Final volume (t)', 'Share', 'Originally sold (t)', 'Difference (t)', 'Lots', 'Avg price (USD/t)', 'Value (USD)']
  const body = g.rows.map(r => [r.label, r3(r.tons), r.share, r3(r.soldTons), r3(r.tons - r.soldTons), r.lots, r2(r.avgPrice), r2(r.value)])
  const t = g.total
  body.push(['TOTAL', r3(t.tons), t.tons ? 1 : 0, r3(t.soldTons), r3(t.tons - t.soldTons), t.lots, r2(t.avgPrice), r2(t.value)])
  return { head, body, formats: { 1: T, 2: P, 3: T, 4: T, 6: U, 7: U }, widths: [30, 16, 9, 18, 14, 7, 16, 16] }
}

// Two-level table: dim1 down, dim2 across, tonnes in the cells
function gridTable(g, dim1, dim2) {
  const head = [`${dimLabel(dim1)} \\ ${dimLabel(dim2)}`, ...g.cols.map(c => c.label), 'Total (t)', 'Share']
  const body = g.rows.map(r => [r.label, ...g.cols.map(c => (r.cells[c.key] ? r3(r.cells[c.key]) : null)), r3(r.tons), r.share])
  body.push(['TOTAL', ...g.cols.map(c => r3(c.tons)), r3(g.total.tons), g.total.tons ? 1 : 0])
  const formats = {}
  for (let i = 1; i <= g.cols.length + 1; i++) formats[i] = T
  formats[g.cols.length + 2] = P
  return { head, body, formats, widths: [30, ...g.cols.map(c => Math.max(12, Math.min(22, String(c.label).length + 2))), 14, 9] }
}

// lines: the filtered lines (unsold included); view: { dim1, dim2, family }; describe: filter text
export function exportVolumeXlsx(lines, view, describe) {
  const wb = XLSX.utils.book_new()
  const fam = view.family
  const top = totals(lines)
  const today = new Date().toISOString().slice(0, 10)
  const intro = [
    ['FertIntel · Volume report'],
    ['Filters', describe],
    ['Products', fam ? 'by family' : 'by grade'],
    ['Volume', 'Final volume = the final quantity of each lot (Cargo Breakdown "Vol. Tolerance +/- (MT)"); originally sold = as the trader logged it'],
    ['Exported', today],
    ['Final volume sold (t)', r3(top.tons)],
    ['Unsold on vessels (t), not counted', r3(top.unsoldTons)],
    [],
  ]

  // Summary: what is on screen
  const g = groupLines(lines, view.dim1, view.dim2, fam)
  const tbl = view.dim2 && view.dim2 !== view.dim1 && view.dim1 !== 'total' ? gridTable(g, view.dim1, view.dim2) : plainTable(g, view.dim1)
  const fm = { ...tbl.formats }
  const summary = sheetFrom([...intro, tbl.head, ...tbl.body], fm, tbl.widths)
  // the intro's two number cells are tonnes
  ;['B6', 'B7'].forEach(a => { if (summary[a]) summary[a].z = T })
  summary['!cols'][1] = { wch: Math.max(tbl.widths[1] || 16, 18) }
  XLSX.utils.book_append_sheet(wb, summary, 'Summary')

  // One tab per standard breakdown
  DIMENSIONS.forEach(d => {
    const t = plainTable(groupLines(lines, d.id, '', fam), d.id)
    XLSX.utils.book_append_sheet(wb, sheetFrom([t.head, ...t.body], t.formats, t.widths), `By ${d.label.toLowerCase()}`.slice(0, 31))
  })

  // Every line counted, to trace any figure back
  const head = ['Vessel', 'Laycan month', 'Vessel status', 'LG ref', 'Client', 'Trader', 'Product', 'Family', 'Load port', 'Discharge port', 'Sale date', 'Final volume (t)', 'Originally sold (t)', 'Price (USD/t)', 'Value (USD)', 'Counted as']
  const body = [...lines]
    .sort((a, b) => a.month - b.month || a.vessel.localeCompare(b.vessel) || a.ref.localeCompare(b.ref, undefined, { numeric: true }))
    .map(l => [l.vessel, monthLabel(l.month), l.status, l.ref, l.client, l.trader, l.product, productFamily(l.product), l.loadPort, l.port, l.saleDate,
      r3(l.tons), r3(l.soldTons), l.price ? r2(l.price) : null, l.price ? r2(l.tons * l.price) : null,
      l.unsold ? 'Unsold (not counted)' : l.onVessel ? 'Sold' : 'Sold, not yet on a vessel'])
  XLSX.utils.book_append_sheet(wb, sheetFrom([head, ...body], { 11: T, 12: T, 13: U, 14: U }, [26, 12, 10, 16, 26, 12, 18, 12, 14, 16, 11, 16, 18, 13, 15, 24]), 'Lots')

  XLSX.writeFile(wb, `fertintel-volume-${today}.xlsx`)
}
