// ── Document tracking: the DHL envelopes with each client's original documents ──
// Laid out as the "Adress Org." tab of the shipment workbook: one line per client
// on a vessel, with all its BL references and the DHL number. A client whose
// documents go in two envelopes has two numbers. Ops only types the number; the
// status comes from DHL (api/track.js) when it is saved and then every morning,
// until the envelope is delivered.
// Pure functions: no cloud access here.

export const NOT_SENT = 'Not sent yet', ON_WAY = 'On the way', PROBLEM = 'Problem', DELIVERED = 'Delivered', NO_ANSWER = 'No DHL status'
export const TRACKING_STATUSES = [NOT_SENT, ON_WAY, PROBLEM, DELIVERED, NO_ANSWER]
const OF_STATE = { pretransit: NOT_SENT, transit: ON_WAY, problem: PROBLEM, delivered: DELIVERED }

export const clientKey = s => String(s ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/\s+/g, ' ').trim().toLowerCase()

// What ops typed or pasted ("DHL: 1234 5678 90") → the 10 digits; '' when it is not a DHL Express number.
export function dhlNumber(text) {
  const d = String(text ?? '').replace(/dhl|[\s.:\-]/gi, '')
  return /^\d{10}$/.test(d) ? d : ''
}

function envelope(rec) {
  const gaveUp = rec.state !== 'delivered' && Date.now() - new Date(rec.number_at).getTime() > 120 * 86400000
  return {
    id: rec.id, number: rec.number,
    status: OF_STATE[rec.state] || NO_ANSWER,
    text: [rec.update_text, rec.update_place].filter(Boolean).join(', '),
    on: rec.update_at ? rec.update_at.slice(0, 10) : '',
    deliveredOn: rec.state === 'delivered' && rec.update_at ? rec.update_at.slice(0, 10) : '',
    checkedAt: rec.checked_at || null, tried: !!rec.tried_at, error: rec.error || '', gaveUp,
  }
}

// [{ shipment, lines: [{ key, clientKey, client, refs, envelopes, docsSent }] }]
// Vessels in the order they are listed everywhere; clients in the order of their references.
//   payments — the ops_payments rows (docs sent date typed on Payment tracking)
export function trackingGroups(shipments, rowsByShipment, records, payments = []) {
  const sentOf = {}
  payments.forEach(p => { if (p.docs_sent) sentOf[p.parcel_id] = String(p.docs_sent).slice(0, 10) })
  const recsOf = {}
  ;[...records].sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)))
    .forEach(r => { (recsOf[r.shipment_id] = recsOf[r.shipment_id] || []).push(r) })
  return shipments.map(sh => {
    const byClient = new Map()
    const line = (k, client) => {
      if (!byClient.has(k)) byClient.set(k, { key: `${sh.id}|${k}`, clientKey: k, client, refs: [], envelopes: [], docsSent: '', fromSales: false })
      return byClient.get(k)
    }
    ;(rowsByShipment[sh.id] || []).filter(r => !r.unsold && r.client).forEach(r => {
      const l = line(clientKey(r.client), r.client)
      l.fromSales = true
      if (r.lgRef) l.refs.push(r.lgRef)
      const sent = sentOf[r.parcel.id]
      if (sent && sent > l.docsSent) l.docsSent = sent
    })
    // a number whose client is no longer on the vessel still shows, under the name it was saved with
    ;(recsOf[sh.id] || []).forEach(rec => line(rec.client_key, rec.client).envelopes.push(envelope(rec)))
    return { shipment: sh, lines: [...byClient.values()] }
  }).filter(g => g.lines.length)
}

export const lineStatuses = l => (l.envelopes.length ? l.envelopes.map(e => e.status) : [NOT_SENT])

// Closed vessels from before this tab have no number typed: they are not "to send".
export const isOldBlank = (g, l) => g.shipment.status === 'closed' && !l.envelopes.length

export function trackingTotals(groups) {
  const n = Object.fromEntries(TRACKING_STATUSES.map(s => [s, 0]))
  groups.forEach(g => g.lines.forEach(l => { if (!isOldBlank(g, l)) lineStatuses(l).forEach(s => { n[s]++ }) }))
  return n
}

// { client key: 'number\nnumber' } of one vessel, for the "Adress Org." tab of the Excel export
export function numbersByClient(shipmentId, records) {
  const m = {}
  ;[...records].filter(r => r.shipment_id === shipmentId).sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)))
    .forEach(r => { m[r.client_key] = m[r.client_key] ? `${m[r.client_key]}\n${r.number}` : r.number })
  return m
}
