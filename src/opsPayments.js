// ── Payment tracking: the rules of the "Payment Tracking" tab of the shipment workbook ──
// One line per lot (reference). Ops types the payment terms, BL date, docs sent
// date and payment received date; total amount, due date, status and delay days
// are worked out here exactly as the workbook's formulas do:
//   due date    CAD → docs sent date + 3 days · "N days from BL date" → BL date + N
//   status      Paid once a payment received date is typed · else Overdue when
//               today is past the due date · else Pending
//   delay days  paid: received date − due date (never below 0) · not paid and
//               past due: today − due date
// One addition to the workbook, for its "Partial" status: when the amount
// received is typed and is less than the total, the lot is Partial and only that
// amount counts as received.
// Pure functions: no cloud access here.

export const PAYMENT_TERMS = ['CAD', '30 days from BL date', '15 days from BL date', '10 days from BL date']
export const PAYMENT_STATUSES = ['Pending', 'Overdue', 'Partial', 'Paid']

// The payment terms written on the invoice ("CAD (cash against documents)",
// "30 days after B/L date") as one of the terms above; '' when it is neither.
export function termsFromInvoice(text) {
  const s = String(text || '').trim()
  if (/^cad\b/i.test(s) || /cash against doc/i.test(s)) return 'CAD'
  const m = s.match(/(\d+)\s*days?\s*(?:from|after|of)?\s*(?:the\s*)?b\/?l/i)
  const t = m ? `${+m[1]} days from BL date` : ''
  return PAYMENT_TERMS.includes(t) ? t : ''
}

const ymdOk = v => (/^\d{4}-\d{2}-\d{2}/.test(String(v || '')) ? String(v).slice(0, 10) : '')
const dayNo = ymd => { const [y, m, d] = ymd.split('-').map(Number); return Math.round(Date.UTC(y, m - 1, d) / 86400000) }
export function addDays(ymd, n) {
  const d = new Date((dayNo(ymd) + n) * 86400000)
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`
}

export function dueDate(terms, blDate, docsSent) {
  if (terms === 'CAD') return docsSent ? addDays(docsSent, 3) : ''
  const m = String(terms || '').match(/^(\d+) days from BL date$/)
  return m && blDate ? addDays(blDate, +m[1]) : ''
}

// One lot's payment line.
//   row     — its cargo breakdown row (total amount = tons × price, as on the breakdown)
//   payment — its ops_payments row, if any
//   invoice — its saved invoice details, if any: payment terms and BL date start from them
export function paymentLine(row, payment, invoice, today) {
  const p = payment || {}, inv = invoice || {}
  const ownTerms = PAYMENT_TERMS.includes(p.terms) ? p.terms : ''
  const terms = ownTerms || termsFromInvoice(inv.payment_terms)
  const ownBl = ymdOk(p.bl_date)
  const blDate = ownBl || ymdOk(inv.bl_date)
  const docsSent = ymdOk(p.docs_sent)
  const receivedOn = ymdOk(p.received_on)
  const total = Math.round((Number(row.total) || 0) * 100) / 100
  const amount = p.received_amount == null || p.received_amount === '' ? null : Number(p.received_amount) || 0
  const due = dueDate(terms, blDate, docsSent)
  const pastDue = !!due && dayNo(today) > dayNo(due)

  const partial = amount != null && amount > 0 && amount < total - 0.005
  const paid = !partial && (!!receivedOn || (amount != null && amount > 0))
  const status = paid ? 'Paid' : partial ? 'Partial' : pastDue ? 'Overdue' : 'Pending'
  const received = paid ? total : partial ? amount : 0
  let delay = null
  if (paid) { if (receivedOn && due) delay = Math.max(0, dayNo(receivedOn) - dayNo(due)) }
  else if (pastDue) delay = dayNo(today) - dayNo(due)

  return {
    terms, termsFromInvoice: !ownTerms && !!terms,
    blDate, blFromInvoice: !ownBl && !!blDate,
    docsSent, receivedOn, receivedAmount: amount,
    total, due, status, delay,
    received, pending: Math.max(0, total - received), overdue: pastDue && !paid,
    // why there is no due date yet
    dueMissing: due ? '' : !terms ? 'Pick the payment terms' : terms === 'CAD' ? 'Needs the docs sent date' : 'Needs the BL date',
  }
}

// Every lot of every shipment with its payment line, vessel by vessel.
export function paymentLines(shipments, rowsByShipment, payments, invoices, today) {
  const payOf = {}, invOf = {}
  payments.forEach(p => { payOf[p.parcel_id] = p })
  invoices.forEach(i => { invOf[i.parcel_id] = i.data })
  const out = []
  shipments.forEach(sh => {
    (rowsByShipment[sh.id] || []).filter(r => !r.unsold).forEach(r => {
      out.push({ shipment: sh, row: r, parcelId: r.parcel.id, ...paymentLine(r, payOf[r.parcel.id], invOf[r.parcel.id], today) })
    })
  })
  return out
}

export function paymentTotals(lines) {
  const sum = k => lines.reduce((a, l) => a + (l[k] || 0), 0)
  return {
    total: sum('total'), received: sum('received'), pending: sum('pending'),
    overdue: lines.filter(l => l.overdue).reduce((a, l) => a + l.pending, 0),
    nOverdue: lines.filter(l => l.overdue).length,
  }
}
