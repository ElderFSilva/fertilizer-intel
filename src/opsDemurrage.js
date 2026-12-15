// ── Demurrage / despatch collection: the rules of the desk's control sheet ──
// ("Laytime & Demurrages": the Demurrage Control table and the Demurrage Dashboard)
// One line per client on a vessel (all its lots and ports together: demurrage and
// despatch are worked out on the client's total volume). The laytime calculation
// itself is made outside the app; ops types its result here and follows the
// collection:
//   laytime sent   the day the calculation went to the client
//   amount         above zero = demurrage (to receive) · below zero = despatch (to pay)
//   status         Pending → Accepted & Not Paid → Paid
//   days pending   today − laytime sent; it stops on the payment date once paid
// Every field can be typed over: client, port and tons show what the sales say
// until ops types something else. A line exists for every client on a shipment as soon as its sales are
// allocated ("Not sent" until something is typed). Lines for vessels or clients
// that are not in the app are added by hand.
// Pure functions: no cloud access here.

export const DEMURRAGE_STATUSES = ['Pending', 'Accepted & Not Paid', 'Paid']
export const NOT_SENT = 'Not sent'

const fold = s => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/\s+/g, ' ').trim().toLowerCase()
// "MV Cotinga", "M/V COTINGA" and "Cotinga" are one vessel
export const vesselKey = v => fold(v).replace(/^(m\/v|m\.v\.|mv)\s+/, '')
// "Vitória - BR" and "Vitoria" are one port
const portKey = p => fold(p).replace(/\s*-\s*br$/, '')

const ymdOk = v => (/^\d{4}-\d{2}-\d{2}/.test(String(v || '')) ? String(v).slice(0, 10) : '')
const dayNo = ymd => { const [y, m, d] = ymd.split('-').map(Number); return Math.round(Date.UTC(y, m - 1, d) / 86400000) }

// What ops typed as an amount: "36,535.49", "-8,033.07", "(8,033.07)", "$ 1,000", "8.033,07".
// null when empty, NaN when it is not a number.
export function parseAmount(text) {
  const t = String(text ?? '').trim()
  if (!t) return null
  const neg = /^\(.*\)$/.test(t) || /^[-−–]/.test(t.replace(/[\s$]|usd/gi, ''))
  let s = t.replace(/[^0-9.,]/g, '')
  if (!/\d/.test(s)) return NaN
  const dot = s.lastIndexOf('.'), comma = s.lastIndexOf(',')
  if (dot >= 0 && comma >= 0) {
    // both marks: the later one is the decimal mark ("8,033.07" or "8.033,07")
    s = comma > dot ? s.replace(/\./g, '').replace(',', '.') : s.replace(/,/g, '')
  } else if (comma >= 0) {
    // commas only: "36,535" is thirty-six thousand, "36,5" is thirty-six and a half
    const parts = s.split(',')
    s = parts.length === 2 && parts[1].length !== 3 ? parts.join('.') : parts.join('')
  } else if (s.split('.').length > 2) s = s.replace(/\./g, '')
  const n = Number(s)
  return isNaN(n) ? NaN : (neg ? -n : n)
}

function build(record, base, today) {
  const r = record || {}
  const sent = ymdOk(r.laytime_sent), paidOn = ymdOk(r.paid_on)
  const amount = r.amount == null || r.amount === '' ? null : Number(r.amount)
  const status = DEMURRAGE_STATUSES.includes(r.status) ? r.status : (sent || amount != null ? 'Pending' : NOT_SENT)
  const paid = status === 'Paid'
  let days = null
  if (sent) days = paid ? (paidOn ? Math.max(0, dayNo(paidOn) - dayNo(sent)) : null) : dayNo(today) - dayNo(sent)
  // What ops typed over wins; an empty field shows what the sales say
  const client = (r.client && String(r.client).trim()) || base.client
  // On a line from the sales, a saved port that is one of the lots' ports was
  // filled in by the app, not typed over: the line shows all the lots' ports then.
  const savedPort = r.port ? String(r.port).trim() : ''
  const salesPorts = base.fromSales ? String(base.port || '').split(' / ').map(portKey) : []
  const port = savedPort && !(base.fromSales && salesPorts.includes(portKey(savedPort))) ? savedPort : (base.port || savedPort || '')
  const salesTons = base.salesTons ?? null
  const typedTons = r.volume == null || r.volume === '' ? null : Number(r.volume)
  const tons = typedTons ?? salesTons
  return { ...base, salesClient: base.fromSales ? base.client : null, salesPort: base.fromSales ? base.port : null, client, port, salesTons, typedTons, tons, record: record || null, id: record?.id || null, sent, paidOn, amount, status, paid, days }
}

// The sales client a saved line belongs to: link_key is set the first time the
// line is saved, so ops can retype the client's name without losing the link.
const recKey = rec => (rec.link_key ? String(rec.link_key) : fold(rec.client))
// "Santos" and "Santos / Paranaguá": every discharge port of the client's lots
const joinPorts = ports => [...new Map(ports.filter(Boolean).map(p => [portKey(p), p])).values()].join(' / ')
const has = rec => rec.laytime_sent || rec.amount != null || rec.paid_on || rec.status

// Every line, vessel by vessel.
//   shipments      — in the order they are listed everywhere (laycan, most recent first)
//   rowsByShipment — the cargo breakdown rows of each shipment
//   records        — the ops_demurrage rows
// One line per client on a vessel: a client with two or more lots on the same
// vessel has its demurrage / despatch worked out on the total volume, so its lots
// make one line, with the tons added up and every discharge port shown.
// Returns [{ key, vessel, shipment, lines: [...] }]: the shipments first, then the
// vessels that exist only on this screen (the one with the latest laytime sent first).
export function demurrageGroups(shipments, rowsByShipment, records, today) {
  const byId = {}, byName = {}
  shipments.forEach(sh => { byId[sh.id] = sh; const k = vesselKey(sh.vessel); if (k && !byName[k]) byName[k] = sh })
  const left = new Map()      // shipment id or vessel name → records not yet placed on a line
  ;(records || []).forEach(rec => {
    const sh = byId[rec.shipment_id] || byName[vesselKey(rec.vessel)]
    const k = sh ? `s:${sh.id}` : `v:${vesselKey(rec.vessel)}`
    if (!left.has(k)) left.set(k, [])
    left.get(k).push(rec)
  })
  const sortLines = ls => ls.sort((a, b) => fold(a.client).localeCompare(fold(b.client)) || fold(a.port).localeCompare(fold(b.port)))

  const groups = []
  shipments.forEach(sh => {
    const mine = left.get(`s:${sh.id}`) || []
    left.delete(`s:${sh.id}`)
    // the client's lots on this vessel, added up
    const byClient = new Map()
    ;(rowsByShipment[sh.id] || []).filter(r => !r.unsold && r.client).forEach(r => {
      const k = fold(r.client)
      if (!byClient.has(k)) byClient.set(k, { client: r.client, ports: [], tons: 0, lots: 0 })
      const c = byClient.get(k)
      c.ports.push(r.port); c.tons += Number(r.tons) || 0; c.lots += 1
    })
    const lines = []
    byClient.forEach((c, k) => {
      // the client's saved line: before this change there could be one per port, so
      // the one with something typed on it is taken; any other stays as its own line
      const cand = mine.filter(rec => recKey(rec) === k)
      const pick = cand.find(has) || cand[0]
      if (pick) mine.splice(mine.indexOf(pick), 1)
      // the client's other saved lines with nothing typed on them are not shown
      cand.filter(rec => rec !== pick && !has(rec)).forEach(rec => mine.splice(mine.indexOf(rec), 1))
      lines.push(build(pick || null, {
        key: `${sh.id}|${k}`, linkKey: k, shipment: sh, vessel: sh.vessel, client: c.client, port: joinPorts(c.ports),
        salesTons: Math.round(c.tons * 1000) / 1000, lots: c.lots, fromSales: true,
      }, today))
    })
    // typed here for this vessel, with no sale behind it in the app
    mine.forEach(rec => lines.push(build(rec, { key: rec.id, shipment: sh, vessel: sh.vessel, client: rec.client, port: rec.port || '', fromSales: false }, today)))
    if (lines.length) groups.push({ key: `s:${sh.id}`, vessel: sh.vessel, shipment: sh, lines: sortLines(lines) })
  })
  const loose = [...left.entries()].map(([k, recs]) => {
    const lines = recs.map(rec => build(rec, { key: rec.id, shipment: null, vessel: rec.vessel || '—', client: rec.client, port: rec.port || '', fromSales: false }, today))
    return { key: k, vessel: recs[0].vessel || '—', shipment: null, lines: sortLines(lines), last: lines.map(l => l.sent).sort().pop() || '' }
  }).sort((a, b) => b.last.localeCompare(a.last) || a.vessel.localeCompare(b.vessel))
  return [...groups, ...loose]
}

// The dashboard figures, as the sheet works them out
export function demurrageTotals(lines) {
  const sum = f => Math.round(lines.filter(l => l.amount != null && f(l)).reduce((a, l) => a + l.amount, 0) * 100) / 100
  const pendingDemurrage = sum(l => !l.paid && l.amount > 0)
  const pendingDespatch = sum(l => !l.paid && l.amount < 0)
  return {
    pendingDemurrage, pendingDespatch,
    toReceive: Math.round((pendingDemurrage + pendingDespatch) * 100) / 100,
    paid: sum(l => l.paid),
    accepted: sum(l => l.status === 'Accepted & Not Paid' && l.amount > 0),
    pending: sum(l => (l.status === 'Pending' || l.status === NOT_SENT) && l.amount > 0),
    nUnpaid: lines.filter(l => !l.paid && l.status !== NOT_SENT).length,
  }
}

// Urgent cases: what was sent and is not paid, the longest pending first
export function urgentCases(lines) {
  return lines.filter(l => !l.paid && l.sent).sort((a, b) => b.days - a.days || Math.abs(b.amount || 0) - Math.abs(a.amount || 0))
}
