import { supabase, authHeaders } from './supabaseClient.js'

// ── Cloud data layer for the OPERATIONS environment ──
// Ops (and admin) read every sale but never edit one. The only thing written
// back to a sale is the vessel name, through the ops_sync_vessel() database
// function. Nothing here touches the localStorage mirrors the trading side uses.

export const num = v => {
  if (v == null || v === '') return 0
  const n = parseFloat(String(v).replace(/[^0-9.\-]/g, ''))
  return isNaN(n) ? 0 : n
}

export const normVessel = v => (v || '').trim().replace(/\s+/g, ' ').toLowerCase()
export const isTBN = v => /\btbn\b/i.test(v || '') || /to be nominated/i.test(v || '')

// Each sale on a shipment carries its own reference, typed by ops (e.g. LG261001-10).
// Sort by that reference, numbers in natural order; sales with no reference yet go last.
export function byParcelNo(a, b) {
  const ra = (a.parcel_no || '').trim(), rb = (b.parcel_no || '').trim()
  if (!ra || !rb) return (ra ? 0 : 1) - (rb ? 0 : 1) || String(a.created_at).localeCompare(String(b.created_at))
  return ra.localeCompare(rb, undefined, { numeric: true, sensitivity: 'base' })
}

// ── Laycan: a month picked from a list, never typed ──
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

// Months from 6 back to 18 ahead, e.g. "Nov 2026". A value already saved on
// the shipment that is not in the list (older text) stays selectable.
export function laycanOptions(current) {
  const now = new Date()
  const out = []
  for (let i = -6; i <= 18; i++) {
    const d = new Date(now.getFullYear(), now.getMonth() + i, 1)
    out.push(`${MONTHS[d.getMonth()]} ${d.getFullYear()}`)
  }
  const cur = (current || '').trim()
  if (cur && !out.includes(cur)) out.unshift(cur)
  return out
}

// Order of the shipments everywhere in Operations: by laycan month, the most
// recent on top; inside a month, the shipment created last first. A laycan that
// is not a month (older free text, or none) goes to the bottom.
export function laycanRank(laycan) {
  const m = String(laycan || '').toLowerCase().match(/(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+(\d{4})/)
  return m ? +m[2] * 12 + MONTHS.findIndex(x => x.toLowerCase() === m[1]) : -1
}
export const byLaycan = (a, b) => laycanRank(b.laycan) - laycanRank(a.laycan) || String(b.created_at).localeCompare(String(a.created_at))

// The laycan's year ("Feb 2027" -> 2027), or null when the laycan is not a month.
export function laycanYear(laycan) {
  const r = laycanRank(laycan)
  return r < 0 ? null : Math.floor(r / 12)
}

// Best guess of the laycan month from what the trader typed on the sale
// ("Dec 1-15", "TBN December"). Ops can always pick another month.
export function guessLaycan(text, saleDate) {
  const m = String(text || '').toLowerCase().match(/jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec/)
  if (!m) return ''
  const mi = MONTHS.findIndex(x => x.toLowerCase() === m[0])
  const base = saleDate ? new Date(String(saleDate).slice(0, 10) + 'T00:00:00') : new Date()
  const ref = isNaN(base.getTime()) ? new Date() : base
  // A month well before the sale date means next year (a December sale for "Jan")
  const year = mi < ref.getMonth() - 2 ? ref.getFullYear() + 1 : ref.getFullYear()
  return `${MONTHS[mi]} ${year}`
}

// A shipment IS its vessel: "SMIRNI · Nov 2026"
export const shipmentLabel = s => `${s.vessel}${s.laycan ? ` · ${s.laycan}` : ''}`

// reader: a trader login, who sees Operations read only. A trader's own access
// to the sales table shows only their own sales (the trading side relies on it),
// so in Operations every sale and every login's name come through two read-only
// database functions (ops-demurrage-volume-trader-read.sql) instead.
export async function opsLoadAll({ reader = false } = {}) {
  const [sh, pa, sa] = await Promise.all([
    supabase.from('shipments').select('*').order('created_at', { ascending: false }),
    supabase.from('shipment_parcels').select('*'),
    reader
      ? supabase.rpc('ops_read_sales')
      : supabase.from('sales').select('id, trader_id, data, created_at').order('created_at', { ascending: false }),
  ])
  if (sh.error) throw sh.error
  if (pa.error) throw pa.error
  if (sa.error) throw sa.error
  const sales = (sa.data || []).map(r => ({ ...r.data, id: r.id, trader_id: r.trader_id, created_at: r.created_at }))
  let profiles = []
  try {
    const { data } = reader ? await supabase.rpc('ops_read_profiles') : await supabase.from('profiles').select('*')
    profiles = data || []
  } catch { /* trader labels fall back to a short id */ }
  // Invoice tables: each read stands alone, so Operations still opens if the
  // invoice SQL has not been run yet (invoicesReady tells the screens).
  const safe = async q => { try { const { data, error } = await q; return error ? null : (data || []) } catch { return null } }
  const [invoices, issues, presets, settingsRows, payments, demurrage, volumeHistory, tracking] = await Promise.all([
    safe(supabase.from('ops_invoices').select('*')),
    safe(supabase.from('ops_invoice_issues').select('*').order('created_at', { ascending: true })),
    safe(supabase.from('ops_invoice_presets').select('*').order('label', { ascending: true })),
    safe(supabase.from('ops_settings').select('*')),
    safe(supabase.from('ops_payments').select('*')),
    safe(supabase.from('ops_demurrage').select('*').order('created_at', { ascending: true })),
    // Past vessels loaded from the desk's Cargo Breakdown workbooks (volume report only)
    safe(supabase.from('ops_volume_history').select('*')),
    safe(supabase.from('ops_tracking').select('*')),
  ])
  const invoiceSettings = (settingsRows || []).find(r => r.key === 'invoice')?.value || {}
  return {
    shipments: (sh.data || []).sort(byLaycan), parcels: pa.data || [], sales, profiles,
    invoices: invoices || [], issues: issues || [], presets: presets || [], invoiceSettings,
    invoicesReady: invoices !== null && issues !== null && settingsRows !== null,
    payments: payments || [], paymentsReady: payments !== null,
    demurrage: demurrage || [], demurrageReady: demurrage !== null,
    volumeHistory: volumeHistory || [],
    tracking: tracking || [], trackingReady: tracking !== null,
  }
}

// ── Demurrage / despatch collection ──

// Saves one line of the demurrage control. With an id, only the fields in `patch`
// change; without one the line is created (patch then carries shipment_id or
// vessel, client and port too). Fields: laytime_sent, amount, paid_on, status
// ('' / null clears one).
export async function opsSaveDemurrage(id, patch) {
  const row = { updated_at: new Date().toISOString() }
  Object.entries(patch).forEach(([k, v]) => { row[k] = v === '' || v === undefined ? null : v })
  const run = r => (id ? supabase.from('ops_demurrage').update(r).eq('id', id) : supabase.from('ops_demurrage').insert(r))
  let { error } = await run(row)
  // before ops-demurrage-volume-trader-read.sql is run, the table has no
  // volume / link_key columns: save the rest
  if (error && /link_key|volume/.test(String(error.message || '')) && /column|schema cache/i.test(String(error.message || ''))) {
    if (row.volume != null) throw new Error('The volume column is not set up in the database yet (run ops-demurrage-volume-trader-read.sql).')
    const { link_key: _k, volume: _v, ...rest } = row
    ;({ error } = await run(rest))
  }
  if (error) throw error
}

export async function opsDeleteDemurrage(id) {
  const { error } = await supabase.from('ops_demurrage').delete().eq('id', id)
  if (error) throw error
}

// ── Document tracking (DHL) ──

// row: { shipment_id, client_key, client, number }. Returns the new row's id.
export async function opsAddTracking(row) {
  const { data, error } = await supabase.from('ops_tracking').insert(row).select('id').single()
  if (error) throw error
  return data.id
}

// A new number wipes the old number's status (done by the database).
export async function opsSetTrackingNumber(id, number) {
  const { error } = await supabase.from('ops_tracking').update({ number }).eq('id', id)
  if (error) throw error
}

export async function opsDeleteTracking(id) {
  const { error } = await supabase.from('ops_tracking').delete().eq('id', id)
  if (error) throw error
}

// Asks DHL about one number now. The answer is written to the database by the server.
export async function opsCheckTracking(id) {
  const r = await fetch('/api/track', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(await authHeaders()) },
    body: JSON.stringify({ id }),
  }).catch(() => { throw new Error('the server could not be reached.') })
  if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || 'the check did not run.')
}

// ── Payment tracking ──

// Saves what ops typed on one lot's payment line; only the fields in `patch` change.
// patch keys: terms, bl_date, docs_sent, received_on, received_amount ('' / null clears one).
export async function opsSavePayment(parcelId, patch) {
  const row = { parcel_id: parcelId, updated_at: new Date().toISOString() }
  Object.entries(patch).forEach(([k, v]) => { row[k] = v === '' || v === undefined ? null : v })
  const { error } = await supabase.from('ops_payments').upsert(row, { onConflict: 'parcel_id' })
  if (error) throw error
}

// ── Invoices ──

export async function opsSaveInvoice(parcelId, data) {
  const { error } = await supabase
    .from('ops_invoices')
    .upsert({ parcel_id: parcelId, data, updated_at: new Date().toISOString() }, { onConflict: 'parcel_id' })
  if (error) throw error
}

// Freezes the invoice exactly as issued. Issued invoices are never edited or deleted.
export async function opsIssueInvoice(parcelId, kind, issuedOn, snapshot) {
  const { error } = await supabase
    .from('ops_invoice_issues')
    .insert({ parcel_id: parcelId, kind, issued_on: issuedOn, snapshot })
  if (error) throw error
}

export async function opsSaveInvoiceSettings(value) {
  const { error } = await supabase
    .from('ops_settings')
    .upsert({ key: 'invoice', value, updated_at: new Date().toISOString() }, { onConflict: 'key' })
  if (error) throw error
}

// Latest stage reached by a sale's invoice: 'commercial' | 'proforma' | 'draft' | ''
export function invoiceStage(parcelId, invoices, issues) {
  const mine = issues.filter(i => i.parcel_id === parcelId)
  if (mine.some(i => i.kind === 'commercial')) return 'commercial'
  if (mine.some(i => i.kind === 'proforma')) return 'proforma'
  return invoices.some(i => i.parcel_id === parcelId) ? 'draft' : ''
}

export async function opsCreateShipment({ vessel, laycan }) {
  const { data, error } = await supabase
    .from('shipments')
    .insert({ vessel: vessel.trim(), laycan: (laycan || '').trim() || null })
    .select('*').single()
  if (error) throw error
  return data
}

// Saves the shipment header. The vessel name is then copied onto every sale
// allocated to it, so the trader's Sales Log shows the nominated vessel.
export async function opsUpdateShipment(id, patch) {
  const clean = { updated_at: new Date().toISOString() }
  ;['vessel', 'laycan', 'status'].forEach(k => {
    if (patch[k] !== undefined) clean[k] = typeof patch[k] === 'string' ? (patch[k].trim() || null) : patch[k]
  })
  const { data, error } = await supabase.from('shipments').update(clean).eq('id', id).select('*').single()
  if (error) throw error
  if (patch.vessel !== undefined) await opsSyncVessel(id)
  return data
}

export async function opsDeleteShipment(id) {
  const { error } = await supabase.from('shipments').delete().eq('id', id)
  if (error) throw error
}

export async function opsSyncVessel(shipmentId) {
  const { error } = await supabase.rpc('ops_sync_vessel', { p_shipment: shipmentId })
  if (error) throw error
}

// rows: [{ sale_id, ref, load_port }] — ref is the sale's own reference, typed by ops (may be blank for now)
export async function opsAllocate(shipmentId, rows) {
  const payload = rows.map(r => ({
    shipment_id: shipmentId, sale_id: r.sale_id,
    parcel_no: String(r.ref || '').trim() || null, load_port: (r.load_port || '').trim() || null,
  }))
  const { error } = await supabase.from('shipment_parcels').insert(payload)
  if (error) throw error
  await opsSyncVessel(shipmentId)
}

export async function opsUpdateParcel(id, patch) {
  const clean = {}
  if (patch.parcel_no !== undefined) clean.parcel_no = String(patch.parcel_no || '').trim() || null
  if (patch.load_port !== undefined) clean.load_port = (patch.load_port || '').trim() || null
  const { error } = await supabase.from('shipment_parcels').update(clean).eq('id', id)
  if (error) throw error
}

// Ops sets the final quantity and/or price of one lot. The database writes the
// change onto the trader's sale too (a split sale gets the sum of its lots and
// their volume-weighted price) and records who did it.
export async function opsSetLot(parcelId, { qty, price } = {}) {
  const { error } = await supabase.rpc('ops_set_lot', {
    p_parcel: parcelId,
    p_qty: qty === undefined ? null : num(qty),
    p_price: price === undefined ? null : num(price),
  })
  if (error) throw error
}

// Activity log: who changed what in Operations (written by the database itself)
export async function opsLoadAudit(limit = 400) {
  const { data, error } = await supabase.from('ops_audit').select('*').order('id', { ascending: false }).limit(limit)
  if (error) throw error
  return data || []
}

// Splits one lot off a row: the new lot gets newQty and its own reference, the
// original row keeps `remaining`. Done in one database step.
export async function opsSplitParcel(parcelId, newQty, remaining, ref) {
  const { error } = await supabase.rpc('ops_split_parcel', { p_parcel: parcelId, p_new_qty: newQty, p_remaining: remaining, p_ref: ref || '' })
  if (error) throw error
}

// Combines sales into one lot (one reference, one BL, one invoice): the rows in
// memberIds join the lot of leadId, which keeps its reference and invoice.
export async function opsCombineParcels(leadId, memberIds) {
  const { error } = await supabase.rpc('ops_combine_parcels', { p_lead: leadId, p_members: memberIds })
  if (error) throw error
}

// Takes one sale out of a combined lot; on the lot's own row, separates the whole lot.
export async function opsUncombineParcel(parcelId) {
  const { error } = await supabase.rpc('ops_uncombine_parcel', { p_parcel: parcelId })
  if (error) throw error
}

// Unsold volume on the vessel: a row with no sale behind it.
export async function opsAddUnsold(shipmentId, { product, tons, load_port, port, ref }) {
  const { error } = await supabase.from('shipment_parcels').insert({
    shipment_id: shipmentId, sale_id: null,
    parcel_no: String(ref || '').trim() || null, load_port: (load_port || '').trim() || null,
    final_qty: num(tons), unsold_product: (product || '').trim(), unsold_port: (port || '').trim() || null,
  })
  if (error) throw error
}

// Changes an unsold volume already on a vessel: product, tons, ports and reference.
export async function opsUpdateUnsold(parcelId, { product, tons, load_port, port, ref }) {
  const { error } = await supabase.from('shipment_parcels').update({
    parcel_no: String(ref || '').trim() || null, load_port: (load_port || '').trim() || null,
    final_qty: num(tons), unsold_product: (product || '').trim(), unsold_port: (port || '').trim() || null,
  }).eq('id', parcelId).is('sale_id', null)
  if (error) throw error
}

// Back to "unallocated". The sale itself is left exactly as it is.
export async function opsUnallocate(parcelId) {
  const { error } = await supabase.from('shipment_parcels').delete().eq('id', parcelId)
  if (error) throw error
}

// Plain-words message for the errors ops will actually meet.
export function opsErrorText(e, fallback) {
  const m = String(e?.message || '')
  if (/ops_tracking_shipment_id_number_key/.test(m)) return 'That DHL number is already on this vessel.'
  if (/ops_tracking/.test(m) && /does not exist|schema cache|could not find/i.test(m)) return 'Document tracking is not set up in the database yet (run ops-document-tracking.sql).'
  if (/shipment_parcels_shipment_id_parcel_no_key/.test(m)) return 'That reference is already used on this vessel.'
  if (/shipment_parcels_sale_id_key/.test(m)) return 'One of these sales is already allocated to a shipment. Reload and try again.'
  if (/ops_invoice_issues/.test(m) && /violates foreign key/.test(m)) return 'This sale has an issued invoice, so it stays on this vessel.'
  if (/violates foreign key/.test(m) && /shipment_parcels/.test(m)) return 'This shipment still has sales on it. Remove them first.'
  if (/ops_demurrage/.test(m) && /does not exist|schema cache|could not find/i.test(m)) return 'The demurrage control is not set up in the database yet (run 13-operations-demurrage.sql).'
  if (/ops_payments/.test(m) && /does not exist|schema cache|could not find/i.test(m)) return 'Payment tracking is not set up in the database yet (run 12-operations-payment-tracking.sql).'
  if (/combine: (.+)/.test(m)) { const t = m.match(/combine: (.+)/)[1]; return t.charAt(0).toUpperCase() + t.slice(1) + '.' }
  if (/ops_combine_parcels|ops_uncombine_parcel|combined_into/.test(m)) return 'Combining sales is not set up in the database yet (run 11-operations-combine-lots.sql).'
  if (/unsold_|ops_split_parcel|null value in column "sale_id"|schema cache/.test(m)) return 'Lots and unsold volume are not set up in the database yet (run 7-operations-lots-unsold.sql).'
  if (/ops_set_lot|ops_audit|final_price/.test(m)) return 'This is not set up in the database yet (run 9-operations-writeback-audit.sql).'
  if (/must be above zero/.test(m)) return 'Quantity and price must be above zero.'
  if (/final_qty/.test(m)) return 'Final quantities are not set up in the database yet (run 6-operations-final-quantity.sql).'
  if (/permission denied|row-level security|not allowed/i.test(m)) return 'This login has no access to Operations.'
  return fallback || 'Could not save to the cloud.'
}

// ── Pure helpers shared by the Operations views ──

export const fmtN = n => (Number(n) || 0).toLocaleString('en-US', { maximumFractionDigits: 0 })
export const fmtP = n => (Number(n) || 0).toLocaleString('en-US', { maximumFractionDigits: 2 })
export const fmtQ = n => (Number(n) || 0).toLocaleString('en-US', { maximumFractionDigits: 3 })
// Tons as shown everywhere in Operations: always 3 decimals (64,160.000), the precision of a BL quantity
export const fmtT = n => (Number(n) || 0).toLocaleString('en-US', { minimumFractionDigits: 3, maximumFractionDigits: 3 })

export function fmtSaleDate(d) {
  if (!d) return '—'
  const x = new Date(String(d).slice(0, 10) + 'T00:00:00')
  return isNaN(x.getTime()) ? String(d) : x.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
}

export const saleDateOf = s => s.date || (s.created_at ? String(s.created_at).slice(0, 10) : '')

// One breakdown row per lot on the vessel. A lot is normally a whole sale; a sale
// split into several BLs has one row per lot; a row with no sale is unsold volume.
// Client, product and discharge port are read live from the trader's sale.
// Quantity and price: when ops changes them, the change is written onto the
// trader's sale as well (the figures as originally sold are kept on the sale as
// opsOriginal). A whole sale reads its figures from the sale; lots of a split
// sale and unsold rows carry their own.
// Several sales combined into one lot make ONE row: it carries the reference,
// load port and invoice of the row the others were joined to, its quantity is
// the sum of the sales in it and its price their volume-weighted average
// (2 decimals). The sales in it are listed in row.parts, each with its own figures.
export function breakdownRows(shipment, parcels, saleById) {
  const flat = lotRows(shipment, parcels, saleById)
  const ids = new Set(flat.map(r => r.parcel.id))
  const leadOf = r => (r.parcel.combined_into && ids.has(r.parcel.combined_into) ? r.parcel.combined_into : null)
  const joined = {}
  flat.forEach(r => { const l = leadOf(r); if (l) (joined[l] = joined[l] || []).push(r) })
  return flat.filter(r => !leadOf(r)).map(r => {
    const parts = joined[r.parcel.id] ? [r, ...joined[r.parcel.id]] : null
    if (!parts) return r
    const tons = Math.round(parts.reduce((a, x) => a + x.tons, 0) * 1000) / 1000
    const price = tons ? Math.round(parts.reduce((a, x) => a + x.total, 0) / tons * 100) / 100 : 0
    const saleTons = parts.reduce((a, x) => a + x.soldTons, 0)
    return { ...r, combined: true, parts, tons, price, total: tons * price, soldTons: saleTons, saleTons, salePrice: price }
  })
}

function lotRows(shipment, parcels, saleById) {
  const sorted = [...parcels].sort(byParcelNo)
  const lotsOf = {}
  sorted.forEach(p => { if (p.sale_id) lotsOf[p.sale_id] = (lotsOf[p.sale_id] || 0) + 1 })
  const seen = {}
  return sorted.map(p => {
    const unsold = !p.sale_id
    const s = unsold ? null : (saleById[p.sale_id] || null)
    const lots = unsold ? 1 : lotsOf[p.sale_id]
    const lotIndex = unsold ? 1 : (seen[p.sale_id] = (seen[p.sale_id] || 0) + 1)
    const curTons = s ? num(s.volume) : 0
    const curPrice = s ? num(s.donePrice) : 0
    // As originally sold by the trader, before any change by ops
    const saleTons = num(s?.opsOriginal?.volume) || curTons
    const salePrice = num(s?.opsOriginal?.donePrice) || curPrice
    const own = num(p.final_qty) > 0 ? num(p.final_qty) : 0
    const tons = unsold || lots > 1 ? own : (own || curTons)
    const price = unsold ? 0 : (num(p.final_price) > 0 ? num(p.final_price) : curPrice)
    return {
      parcel: p, sale: s, unsold, lots, lotIndex, saleTons, salePrice,
      lgRef: (p.parcel_no || '').trim(),
      client: unsold ? 'Unsold' : s ? (s.client || '—') : '(sale not found)',
      loadPort: p.load_port || '',
      port: unsold ? (p.unsold_port || '') : (s?.port || ''),
      product: unsold ? (p.unsold_product || '') : (s?.product || ''),
      // soldTons: the quantity originally sold, counted once per sale (on its first lot)
      tons, soldTons: lotIndex === 1 ? saleTons : 0, price, total: tons * price,
    }
  })
}

export function sumBy(rows, key) {
  const m = {}
  rows.forEach(r => { const k = r[key] || '—'; m[k] = (m[k] || 0) + r.tons })
  return Object.entries(m).map(([name, tons]) => ({ name, tons })).sort((a, b) => b.tons - a.tons)
}
