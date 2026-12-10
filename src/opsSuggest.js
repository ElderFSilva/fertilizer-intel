// ── Operations: what the typed fields suggest ──
// Every text field in Operations offers what was typed in it before: type the
// first letters and the matching earlier values drop down, as a cell in Excel
// does. Nothing is stored for this — the lists are read from what Operations
// already holds (shipments, lots, invoices, the traders' sales).
// Pure functions: no cloud access here.

const fold = s => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/\s+/g, ' ').trim().toLowerCase()

// Distinct values, the most used first; "nanjing" and "Nanjing" are one value,
// shown in the spelling used most. Earlier groups keep their place ahead of later ones.
export function distinct(...groups) {
  const out = [], seen = new Set()
  groups.forEach(values => {
    const by = new Map()
    ;(values || []).forEach(v => {
      const t = String(v ?? '').replace(/\r/g, '').trim()
      const k = fold(t)
      if (!k) return
      const e = by.get(k) || { n: 0, spell: new Map() }
      e.n++; e.spell.set(t, (e.spell.get(t) || 0) + 1)
      by.set(k, e)
    })
    ;[...by.entries()].sort((a, b) => b[1].n - a[1].n).forEach(([k, e]) => {
      if (seen.has(k)) return
      seen.add(k)
      out.push([...e.spell.entries()].sort((a, b) => b[1] - a[1])[0][0])
    })
  })
  return out
}

// The earlier values that match what is typed: those starting with it first,
// then those with a later word starting with it ("gran" finds "Rio Grande").
// Case and accents do not matter. A value identical to what is typed is not offered.
export function matchSuggestions(text, options, limit = 8) {
  const q = fold(text)
  if (!q) return []
  const starts = [], inside = []
  for (const o of options || []) {
    const k = fold(o)
    if (!k || k === q) continue
    if (k.startsWith(q)) starts.push(o)
    else if (k.includes(' ' + q)) inside.push(o)
  }
  return [...starts, ...inside].slice(0, limit)
}

// The next free reference of each numbering already used on a vessel:
// with LG260702-1 … LG260702-9 on it, "LG260702-10". `also` are references
// typed in a form but not saved yet, so two rows of one form never get the same.
export function nextRefs(parcels, shipmentId, also = []) {
  const all = [
    ...(parcels || []).filter(p => p.shipment_id === shipmentId).map(p => p.parcel_no),
    ...also,
  ].map(r => String(r ?? '').trim()).filter(Boolean)
  const taken = new Set(all.map(fold))
  const series = new Map()
  all.forEach((r, i) => {
    const m = r.match(/^(.*?)(\d+)$/)
    if (!m || !m[1]) return
    const k = fold(m[1])
    const s = series.get(k) || { prefix: m[1], max: -1, width: 0, last: 0 }
    const n = parseInt(m[2], 10)
    if (n > s.max) { s.max = n; s.prefix = m[1]; s.width = m[2].startsWith('0') ? m[2].length : 0 }
    s.last = i
    series.set(k, s)
  })
  return [...series.values()].sort((a, b) => b.last - a.last).map(s => {
    let n = s.max + 1, ref
    do { ref = s.prefix + String(n++).padStart(s.width, '0') } while (taken.has(fold(ref)))
    return ref
  })
}

const INVOICE_KEYS = ['consignee', 'buyer', 'payment_terms', 'payment_method', 'buyer_ref', 'packing', 'provenance', 'acquisition',
  'load_port_text', 'disch_port_text', 'incoterm', 'ncm', 'description', 'origin', 'manufacturer', 'bl_no', 'bank_text']

// Every list at once.
//   extra — values that belong in a list although nobody typed them here yet:
//           { ports, paymentTerms } (the app's own port list and payment terms)
export function opsSuggestions({ shipments = [], parcels = [], sales = [], invoices = [], presets = [], settings = {}, extra = {} }) {
  const s = settings || {}
  const invoice = {}
  INVOICE_KEYS.forEach(k => {
    invoice[k] = distinct(invoices.map(i => i.data?.[k]), presets.map(p => p.data?.[k]))
  })
  // consignee and buyer are both parties: a name typed in one is offered in the other
  const consignees = invoice.consignee
  invoice.consignee = distinct(consignees, invoice.buyer)
  invoice.buyer = distinct(invoice.buyer, consignees)
  invoice.payment_terms = distinct(invoice.payment_terms, extra.paymentTerms)
  invoice.payment_method = distinct(invoice.payment_method, [s.payment_method])
  invoice.packing = distinct(invoice.packing, [s.packing])
  invoice.provenance = distinct(invoice.provenance, [s.provenance])
  invoice.acquisition = distinct(invoice.acquisition, [s.acquisition])
  invoice.origin = distinct(invoice.origin, invoice.provenance)
  invoice.bank_text = distinct(invoice.bank_text, (Array.isArray(s.banks) ? s.banks : []).map(b => b.info))
  return {
    // vessels the traders named on their sales first, then the shipments' own names
    vessel: distinct(sales.map(x => x.vessel), shipments.map(x => x.vessel)),
    loadPort: distinct(parcels.map(p => p.load_port)),
    port: distinct(sales.map(x => x.port), parcels.map(p => p.unsold_port), extra.ports),
    product: distinct(sales.map(x => x.product), parcels.map(p => p.unsold_product)),
    invoice,
  }
}
