// ── One question to DHL: where is this envelope? ──
// "Shipment Tracking - Unified" API. Returns what ops_tracking_store() saves:
//   { state, text, place, at }   DHL answered
//   { error, stop }              it did not (stop = asking for other numbers now is pointless)
// Not reachable as a route (underscore file).

const DHL_URL = 'https://api-eu.dhl.com/track/shipments'
const STATES = { 'pre-transit': 'pretransit', transit: 'transit', delivered: 'delivered', failure: 'problem', unknown: 'unknown' }

const clean = (v, max) => (typeof v === 'string' ? v.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max) : '')

export async function askDhl(number, apiKey, fetchFn = fetch) {
  let r
  try {
    // service=express: without it DHL may answer with another division's shipment
    r = await fetchFn(`${DHL_URL}?trackingNumber=${encodeURIComponent(number)}&service=express&language=en`, {
      headers: { 'DHL-API-Key': apiKey, Accept: 'application/json' },
      signal: AbortSignal.timeout(12000),
    })
  } catch { return { error: 'DHL could not be reached.' } }

  if (r.status === 401 || r.status === 403) return { error: 'DHL refused the key. It may not be active yet.', stop: true }
  if (r.status === 429) return { error: 'The DHL limit of checks was reached.', stop: true }
  if (r.status === 404) return { error: 'DHL does not recognise this number. A new number can take some hours to appear; if it stays, check the digits.' }
  if (!r.ok) return { error: `DHL had a problem answering (${r.status}).` }

  let data
  try { data = await r.json() } catch { return { error: 'DHL sent an answer that could not be read.' } }
  const list = Array.isArray(data?.shipments) ? data.shipments : []
  const s = list.find(x => String(x?.id ?? '').replace(/\s/g, '') === number)
  if (!s) return { error: 'DHL answered about a different number.' }
  const st = s.status || {}
  return {
    state: STATES[st.statusCode] || 'unknown',
    text: clean(st.description, 300) || clean(st.status, 300) || clean(st.statusCode, 300),
    place: clean(st.location?.address?.addressLocality, 120),
    at: /^\d{4}-\d{2}-\d{2}/.test(st.timestamp || '') ? st.timestamp.slice(0, 19) : '',
  }
}
