// ── Invoices (proforma → commercial) for the Operations environment ──
// Layout and fields follow the desk's shipment workbook (one invoice per sale).
// Client, product, discharge port and vessel come from the trader's sale.
// (Quantity and price changed by ops are also written onto that sale.)
// Quantity is the final quantity ops set for the sale (else the quantity sold);
// CFR price is the sale's unless ops overrides it on the invoice. The sale itself
// is never changed. Everything else is filled by ops. An issued invoice is stored
// as a frozen snapshot and printed from that snapshot.

import { num } from './cloudOps.js'

export const PAYMENT_TERMS = ['CAD (cash against documents)', '30 Days from BL Date', '15 Days from BL Date']

// Fields ops fills in, with the label used in "still missing" messages
export const INVOICE_FIELDS = {
  consignee: 'Consignee', buyer: 'Buyer', payment_terms: 'Payment terms', payment_method: 'Payment method',
  buyer_ref: 'Buyer ref', packing: 'Packing', provenance: 'Country of provenance', acquisition: 'Country of acquisition',
  load_port_text: 'Load port', disch_port_text: 'Discharge port', incoterm: 'Incoterm',
  bank_id: 'Bank account', bank_text: 'Bank details (typed by hand)',
  ncm: 'NCM', description: 'Description of goods', origin: 'Country of origin', manufacturer: 'Manufacturer',
  freight: 'Freight per ton', bl_no: 'BL number', bl_date: 'BL date',
}

// The seller's bank accounts. Several can be saved in Invoice settings; each
// invoice prints the one ops picks. Settings saved before there was a list hold
// a single account in bank_info — that one is shown as the only bank.
export function invoiceBanks(settings) {
  const s = settings || {}
  const list = Array.isArray(s.banks) ? s.banks.filter(b => b && (b.info || '').trim()) : []
  if (list.length) return list
  return (s.bank_info || '').trim() ? [{ id: 'bank-1', label: bankLabel(s.bank_info), info: s.bank_info }] : []
}
export function bankLabel(info) {
  const first = String(info || '').split('\n')[0].replace(/^bank name:\s*/i, '').trim()
  return first || 'Bank account'
}
export function defaultBankId(settings) {
  const banks = invoiceBanks(settings)
  return (banks.find(b => b.id === settings?.default_bank) || banks[0])?.id || ''
}
// The bank printed on an invoice: the one picked on it, else the default one
export function bankFor(settings, bankId) {
  const banks = invoiceBanks(settings)
  return banks.find(b => b.id === bankId) || banks.find(b => b.id === settings?.default_bank) || banks[0] || null
}

export function todayYMD() {
  const d = new Date()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

export function fmtInvDate(ymd) {
  if (!ymd) return ''
  const x = new Date(String(ymd).slice(0, 10) + 'T00:00:00')
  if (isNaN(x.getTime())) return String(ymd)
  const M = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
  return `${String(x.getDate()).padStart(2, '0')} ${M[x.getMonth()]} ${x.getFullYear()}`
}

const norm = v => (v || '').trim().replace(/\s+/g, ' ').toLowerCase()
const money = n => (Number(n) || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const qty = n => (Number(n) || 0).toLocaleString('en-US', { maximumFractionDigits: 3 })

// Starting values for a sale that has no invoice yet: what was used last time
// for the same client / product / vessel, then the saved lists, then defaults.
export function prefillInvoice({ parcel, sale, shipmentParcelIds, invoices, saleByParcel, presets, settings }) {
  const s = settings || {}
  const others = invoices
    .filter(i => i.parcel_id !== parcel.id)
    .sort((a, b) => String(b.updated_at).localeCompare(String(a.updated_at)))
  const sameClient = others.find(i => norm(saleByParcel[i.parcel_id]?.client) === norm(sale?.client))
  const sameProduct = others.find(i => (saleByParcel[i.parcel_id]?.product || '') === (sale?.product || ''))
  const sameVessel = others.find(i => shipmentParcelIds.has(i.parcel_id) && i.data?.freight !== undefined && i.data?.freight !== '')
  const partyHits = presets.filter(p => p.kind === 'party' && norm(p.label) === norm(sale?.client))
  const party = sameClient?.data || (partyHits.length === 1 ? partyHits[0].data : {})
  const productHits = presets.filter(p => p.kind === 'product' && p.label === (sale?.product || ''))
  const goods = sameProduct?.data || (productHits.length === 1 ? productHits[0].data : {})
  const port = sale?.port || ''
  return {
    consignee: party.consignee || '',
    buyer: party.buyer || '',
    payment_terms: party.payment_terms || '',
    payment_method: s.payment_method || 'T/T Bank Transfer',
    // same bank as this client's last invoice, else the default bank
    bank_id: (invoiceBanks(s).some(b => b.id === party.bank_id) && party.bank_id) || defaultBankId(s),
    buyer_ref: '',
    packing: s.packing || 'Bulk',
    provenance: s.provenance || 'China',
    acquisition: s.acquisition || 'Singapore',
    load_port_text: parcel.load_port ? `${parcel.load_port} - China` : '',
    disch_port_text: (norm(party.disch_port_text).includes(norm(port).slice(0, 5)) && party.disch_port_text) || (port ? `${port} - Brazil` : ''),
    incoterm: port ? `CFR ${port}` : '',
    ncm: goods.ncm || '',
    description: goods.description || '',
    origin: goods.origin || s.provenance || 'China',
    manufacturer: goods.manufacturer || '',
    freight: sameVessel?.data?.freight ?? '',
    cfr_override: '',
    bl_no: '',
    bl_date: '',
  }
}

// Everything printed on one invoice, in one flat object. This is what gets frozen at issue.
export function buildInvoiceModel({ kind, date, shipment, parcel, sale, data, settings }) {
  const s = settings || {}
  // Quantity = the final quantity ops set for this sale (the same figure the cargo
  // breakdown shows), else the quantity sold. Price = the final price ops set for the
  // lot (also shown in the breakdown), else the price on the sale.
  const quantity = num(parcel.final_qty) || num(sale?.volume)
  const cfr = num(parcel.final_price) || num(data.cfr_override) || num(sale?.donePrice)
  const freight = num(data.freight)
  const r2 = n => Math.round(n * 100) / 100
  const fob = r2(cfr - freight)
  return {
    kind, date,
    company_cn: s.company_cn || '', company: s.company || '', seller: s.seller || '',
    // bank details typed by hand on this invoice win over the saved bank
    bank_info: (data.bank_text || '').trim() || bankFor(s, data.bank_id)?.info || '', signature: s.signature || s.company || '',
    logo: s.logo || '',
    number: (parcel.parcel_no || '').trim(),
    bl_no: data.bl_no || '', bl_date: data.bl_date || '',
    payment_terms: data.payment_terms || '', payment_method: data.payment_method || '', buyer_ref: data.buyer_ref || '',
    consignee: data.consignee || '', buyer: (data.buyer || '').trim() || data.consignee || '',
    packing: data.packing || '', provenance: data.provenance || '', acquisition: data.acquisition || '',
    load_port: data.load_port_text || '', disch_port: data.disch_port_text || '', incoterm: data.incoterm || '',
    vessel: shipment.vessel || '',
    client: sale?.client || '', product: sale?.product || '',
    ncm: data.ncm || '', description: data.description || '', origin: data.origin || '', manufacturer: data.manufacturer || '',
    quantity, freight, fob, cfr,
    total: r2(cfr * quantity), total_fob: r2(fob * quantity), total_freight: r2(freight * quantity),
  }
}

// The invoice of every sale on a vessel, for the invoice tabs of the Excel export:
// what the invoice screen would show now (saved details, else the same starting
// values), as the latest kind issued — a proforma when none was issued yet.
export function invoiceTabsForExport({ shipment, rows, parcels, saleById, invoices, issues, presets, settings }) {
  const saleByParcel = {}
  parcels.forEach(p => { saleByParcel[p.id] = saleById[p.sale_id] })
  const shipmentParcelIds = new Set(parcels.filter(p => p.shipment_id === shipment.id).map(p => p.id))
  return rows.filter(r => !r.unsold && r.parcel).map(r => {
    const saved = invoices.find(i => i.parcel_id === r.parcel.id)
    const data = saved?.data || prefillInvoice({ parcel: r.parcel, sale: r.sale, shipmentParcelIds, invoices, saleByParcel, presets, settings })
    const mine = issues.filter(i => i.parcel_id === r.parcel.id)
    const last = [...mine].reverse().find(i => i.kind === 'commercial') || mine[mine.length - 1]
    const model = buildInvoiceModel({ kind: last?.kind || 'proforma', date: last?.issued_on || todayYMD(), shipment, parcel: r.parcel, sale: r.sale, data, settings })
    return { parcelId: r.parcel.id, model, issued: !!last }
  })
}

// What still has to be filled before this kind of invoice can be issued
export function missingForIssue(kind, model, settings) {
  const miss = []
  if (!model.number) miss.push("the sale's reference (type it on the shipment page)")
  if (!(settings?.company) || !model.bank_info) miss.push('seller and bank details (Invoice settings)')
  if (!model.quantity) miss.push('quantity')
  if (!model.cfr) miss.push('CFR price')
  if (!model.consignee.trim()) miss.push('consignee')
  if (!model.payment_terms.trim()) miss.push('payment terms')
  if (!model.load_port.trim()) miss.push('load port')
  if (!model.disch_port.trim()) miss.push('discharge port')
  if (!model.ncm.trim()) miss.push('NCM')
  if (!model.description.trim()) miss.push('description of goods')
  if (!model.manufacturer.trim()) miss.push('manufacturer')
  if (!model.freight) miss.push('freight per ton')
  if (model.freight && model.freight >= model.cfr) miss.push('a freight lower than the CFR price')
  if (kind === 'commercial') {
    if (!model.bl_no.trim()) miss.push('BL number')
    if (!model.bl_date) miss.push('BL date')
  }
  return miss
}

const esc = s => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
const block = s => esc(s).replace(/\n/g, '<br>')
const nameBlock = s => { const [first, ...rest] = String(s ?? '').split('\n'); return `<div class="nm">${esc(first)}</div>${rest.map(esc).join('<br>')}` }

// The invoice page: a copy of the invoice the desk prints from its Excel
// workbook — same blocks, order, wording, borders, colours, number and date
// formats (10.000,00 · USD 33,95 · 03/12/2026) — on one A4 landscape sheet.
// Used for the on-screen preview and, with print:true, for the PDF.
export const INVOICE_PAGE = { width: 1123, height: 794 }   // A4 landscape at 96dpi

const brNum = n => (Number(n) || 0).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
// Quantity: 2 decimals as on the desk's invoice, and the third one when the quantity has it (9.449,045)
const brQty = n => (Number(n) || 0).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 3 })
const brDate = ymd => {
  const m = String(ymd || '').match(/^(\d{4})-(\d{2})-(\d{2})/)
  return m ? `${m[3]}/${m[2]}/${m[1]}` : String(ymd || '')
}

export function renderInvoiceHTML(m, { print = false } = {}) {
  const commercial = m.kind === 'commercial'
  const title = commercial ? 'COMMERCIAL INVOICE' : 'PROFORMA INVOICE'
  const row = (k, v) => `<tr><td class="k">${k}</td><td>${esc(v)}</td></tr>`
  const details = [
    row('Invoice number:', m.number),
    row('Date:', brDate(m.date)),
    commercial ? row('BL:', m.bl_no) : '',
    commercial ? row('BL Date:', brDate(m.bl_date)) : '',
    `<tr class="sp"><td colspan="2"></td></tr>`,
    row('Payment terms:', m.payment_terms),
    `<tr class="sp"><td colspan="2"></td></tr>`,
    row('Payment method:', m.payment_method),
    `<tr class="sp"><td colspan="2"></td></tr>`,
    row('Buyer Ref:', m.buyer_ref),
  ].join('')
  const shipment = [
    row('Packing:', m.packing),
    row('Country of providence:', m.provenance),
    row('Country of Acquisition:', m.acquisition),
    row('Load Port:', m.load_port),
    row('Disch. Port:', m.disch_port),
    row('Incoterm:', m.incoterm),
    row('Vessel Name:', m.vessel),
  ].join('')
  return `<!doctype html><html><head><meta charset="utf-8"><title>${esc(title)} ${esc(m.number)}</title>
<style>
  /* margin 0 = the browser prints no date / title / page-number lines of its own */
  @page { size: A4 landscape; margin: 0; }
  * { box-sizing: border-box; }
  html, body { margin: 0; padding: 0; }
  body { background: #fff; color: #000; font-family: Calibri, Carlito, 'Segoe UI', Arial, Helvetica, sans-serif; font-size: 7.8px; line-height: 1.3; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  .sheet { width: 1123px; height: 794px; overflow: hidden; }
  .page { width: 1123px; padding: 73px 69px 0 68px; transform-origin: top left; }
  table { border-collapse: collapse; }
  b, .b { font-weight: 700; }

  .band { background: #b8cce4; border: 1.5px solid #000; text-align: center; padding: 3px 0 2px; }
  .band .cn { font-size: 10px; line-height: 1.25; }
  .band .co { font-size: 9px; font-weight: 700; line-height: 1.3; }
  .title { background: #ffff00; border: 1.5px solid #000; border-top: none; text-align: center; font-size: 9px; font-weight: 700; padding: 3px 0 4px; }

  .top { display: flex; margin-top: 13px; }
  .blk { width: 58%; table-layout: fixed; }
  .blk > tbody > tr > td { vertical-align: top; padding: 1px 2px 2px; }
  .blk > tbody > tr > td.c { background: #b8cce4; border: 1.5px solid #000; }
  .blk > tbody > tr > td.e { border: none; background: #fff; }
  .blk > tbody > tr.r1 > td { height: 83px; }
  .blk > tbody > tr.r2 > td { height: 79px; }
  .hd { font-weight: 700; }
  .hc { font-weight: 700; text-align: center; }
  .nm { font-weight: 700; }
  .kv { width: 100%; }
  .kv td { padding: 0; vertical-align: top; }
  .kv td.k { font-weight: 700; width: 50%; white-space: nowrap; }
  .kv tr.sp td { height: 5px; }
  .logo { flex: 1; display: flex; align-items: center; justify-content: center; padding-right: 150px; }
  .logo img { width: 185px; height: auto; }

  .goods { width: 100%; table-layout: fixed; margin-top: 29px; }
  .goods th { border: 1px solid #000; font-weight: 700; text-align: center; padding: 0 2px; height: 11px; line-height: 1.15; white-space: nowrap; }
  .goods td { border-left: 1px solid #000; border-right: 1px solid #000; border-bottom: 1px solid #000; padding: 1px 2px 2px; vertical-align: top; height: 59px; }
  .goods td.ncm { vertical-align: middle; text-align: center; padding-bottom: 1px; }
  .goods td.q { text-align: right; padding-right: 4px; }
  .goods td.ctr { text-align: center; }
  .goods td.desc { text-transform: none; }

  .tots { margin-top: 10px; margin-left: 57.97%; width: 19.5%; table-layout: fixed; }
  .tots td { border: 1px solid #000; padding: 0 2px; height: 12px; font-size: 8.6px; line-height: 1.2; }
  .tots td.l { text-align: center; width: 59%; }
  .tots td.v { text-align: right; }
  .tots tr.due td { background: #ffff00; font-weight: 700; }

  .bankh { margin-top: 12px; border: 1.5px solid #000; text-align: center; font-weight: 700; font-size: 8.6px; padding: 0 0 1px; line-height: 1.2; }
  .bankb { background: #b8cce4; border: 1.5px solid #000; border-top: none; padding: 1px 2px 2px; line-height: 1.42; }

  .sig { margin: 66px auto 0; width: 33.1%; border-top: 1px solid #000; text-align: center; font-weight: 700; padding-top: 3px; }
</style></head><body><div class="sheet"><div class="page">
  <div class="band"><div class="cn">${esc(m.company_cn)}</div><div class="co">${esc(m.company)}</div></div>
  <div class="title">${title}</div>

  <div class="top">
    <table class="blk">
      <colgroup><col style="width:33.8%"><col style="width:37.8%"><col style="width:28.4%"></colgroup>
      <tr class="r1">
        <td class="c"><div class="hd">Seller:</div>${nameBlock(m.seller)}</td>
        <td class="c"><div class="hc">Invoice Details</div><table class="kv">${details}</table></td>
        <td class="c"><div class="hd">Consignee:</div>${nameBlock(m.consignee)}</td>
      </tr>
      <tr class="r2">
        <td class="c"><div class="hd">Buyer:</div>${nameBlock(m.buyer)}</td>
        <td class="c"><div class="hc">Shipment details</div><table class="kv">${shipment}</table></td>
        <td class="e"></td>
      </tr>
    </table>
    <div class="logo">${m.logo ? `<img src="${esc(m.logo)}" alt="">` : ''}</div>
  </div>

  <table class="goods">
    <colgroup><col style="width:5.7%"><col style="width:24.84%"><col style="width:10.95%"><col style="width:6.41%"><col style="width:10.06%"><col style="width:5.7%"><col style="width:5.79%"><col style="width:8.01%"><col style="width:7.93%"><col style="width:14.61%"></colgroup>
    <tr><th>NCM</th><th>Description of Goods</th><th>QUANTITY</th><th>UN.</th><th>FREIGHT</th><th>FOB PRICE</th><th>CFR PRICE</th><th>TOTAL</th><th>COUNTRY OF ORIGIN</th><th>MANUFACTURER</th></tr>
    <tr>
      <td class="ncm">${esc(m.ncm)}</td>
      <td class="desc">${block(m.description)}</td>
      <td class="q">${brQty(m.quantity)}</td>
      <td class="ctr">MT</td>
      <td class="ctr">USD ${brNum(m.freight)}</td>
      <td class="ctr">USD ${brNum(m.fob)}</td>
      <td class="ctr">USD ${brNum(m.cfr)}</td>
      <td class="ctr">USD ${brNum(m.total)}</td>
      <td class="ctr">${esc(m.origin)}</td>
      <td>${nameBlock(m.manufacturer)}</td>
    </tr>
  </table>

  <table class="tots">
    <tr><td class="l">TOTAL FOB</td><td class="v">USD ${brNum(m.total_fob)}</td></tr>
    <tr><td class="l">TOTAL FREIGHT</td><td class="v">USD ${brNum(m.total_freight)}</td></tr>
    <tr class="due"><td class="l">TOTAL AMOUNT DUE</td><td class="v">USD ${brNum(m.total)}</td></tr>
  </table>

  <div class="bankh">BANK ACCOUNT INFORMATION</div>
  <div class="bankb">${block(m.bank_info)}</div>

  <div class="sig">${esc(m.signature)}</div>
</div></div>
<script>
  // One sheet always: a long description or address shrinks the page a little instead of spilling over
  (function () {
    const fit = () => {
      const page = document.querySelector('.page')
      const max = 794 - 30
      if (page.scrollHeight > max) page.style.transform = 'scale(' + (max / page.scrollHeight) + ')'
    }
    window.addEventListener('load', () => { fit(); ${print ? 'window.print()' : ''} })
  })()
</script></body></html>`
}

// Opens the invoice in a new tab with the print dialog → "Save as PDF".
export function printInvoice(model) {
  const win = window.open('', '_blank')
  if (!win) return false
  win.document.write(renderInvoiceHTML(model, { print: true }))
  win.document.close()
  return true
}
