export const PRODUCTS = ['Amsul', 'Urea', 'N43 + 2.5S', 'MAP', 'SSP', 'MC20%', 'TSP', 'NP']

export const TREND = { up: '↑', stable: '↔', down: '↓', none: '—' }

// localStorage key
const KEY = 'fertintel_calls'

export function loadCalls() {
  try {
    const raw = localStorage.getItem(KEY)
    return raw ? JSON.parse(raw) : []
  } catch { return [] }
}

export function saveCalls(calls) {
  localStorage.setItem(KEY, JSON.stringify(calls))
}

export function addCall(calls, entry) {
  const updated = [{ ...entry, id: Date.now() }, ...calls]
  saveCalls(updated)
  return updated
}

export function deleteCall(calls, id) {
  const updated = calls.filter(c => c.id !== id)
  saveCalls(updated)
  return updated
}

// Summarize price data across calls for charts
export function buildPriceSeries(calls, product) {
  return calls
    .filter(c => c.prices?.[product]?.value)
    .sort((a, b) => new Date(a.date) - new Date(b.date))
    .map(c => ({
      date: c.date,
      client: c.client,
      price: parseFloat(c.prices[product].value),
      trend: c.prices[product].trend,
    }))
}

function parseDate(dateStr) {
  if (!dateStr) return new Date(0)
  const iso = new Date(dateStr + 'T00:00:00')
  if (!isNaN(iso.getTime())) return iso
  const natural = new Date(dateStr)
  if (!isNaN(natural.getTime())) return natural
  return new Date(0)
}

export function buildDemandSummary(calls) {
  const map = {}
  // Get latest call per client
  const latestByClient = {}
  calls.forEach(c => {
    if (!latestByClient[c.client] || parseDate(c.date) > parseDate(latestByClient[c.client].date)) {
      latestByClient[c.client] = c
    }
  })
  // Evaluate demand only from the latest call, and only if within 7 days
  Object.values(latestByClient).forEach(c => {
    const withinWeek = (new Date() - parseDate(c.date)) / (1000 * 60 * 60 * 24) <= 7
    if (!map[c.client]) map[c.client] = { active: 0, none: 0, potential: 0 }
    if (!withinWeek) {
      map[c.client].none++
    } else {
      const d = (c.demand || '').toLowerCase()
      if (d.includes('no demand') || d.includes('no demanda')) map[c.client].none++
      else if (d.includes('possible') || d.includes('posible') || d.includes('looking')) map[c.client].potential++
      else if (d.trim()) map[c.client].active++
      else map[c.client].none++
    }
  })
  return map
}

export function buildMarketSignals(calls) {
  const signals = []
  const recent = calls.slice(0, 10)

  // Price pressure signal
  const downCalls = recent.filter(c =>
    Object.values(c.prices || {}).some(p => p.trend === 'down')
  )
  if (downCalls.length >= 2) {
    signals.push({
      type: 'warning',
      text: `${downCalls.length} recent calls show downward price trends.`,
      calls: downCalls.map(c => ({
        client: c.client, date: c.date,
        detail: Object.entries(c.prices || {})
          .filter(([, v]) => v.trend === 'down' && v.value)
          .map(([k, v]) => `${k}: ${v.value}`).join(', ')
      }))
    })
  }

  // Supply overhang from remarks
  const supplyKeywords = ['unsold', 'overhang', 'arriving', 'excess', 'surplus']
  const supplyAlerts = recent.filter(c =>
    supplyKeywords.some(kw => (c.remarks || '').toLowerCase().includes(kw))
  )
  if (supplyAlerts.length) {
    signals.push({
      type: 'alert',
      text: `Supply overhang mentioned by: ${supplyAlerts.map(c => c.client).join(', ')}.`,
      calls: supplyAlerts.map(c => ({ client: c.client, date: c.date, detail: c.remarks }))
    })
  }

  // Demand silence
  const noDemand = recent.filter(c =>
    (c.demand || '').toLowerCase().includes('no demand') ||
    (c.demand || '').toLowerCase().includes('no demanda')
  )
  if (noDemand.length >= 2) {
    signals.push({
      type: 'warning',
      text: `${noDemand.length} clients report no current demand.`,
      calls: noDemand.map(c => ({ client: c.client, date: c.date, detail: c.demand }))
    })
  }

  // Opportunities
  const opportunity = recent.filter(c =>
    ['possible', 'looking', 'target', 'opportunity'].some(kw =>
      (c.remarks || '').toLowerCase().includes(kw) ||
      (c.demand || '').toLowerCase().includes(kw)
    )
  )
  if (opportunity.length) {
    signals.push({
      type: 'opportunity',
      text: `Potential opportunities: ${opportunity.map(c => c.client).join(', ')}.`,
      calls: opportunity.map(c => ({ client: c.client, date: c.date, detail: c.demand || c.remarks }))
    })
  }

  return signals
}

export function editCall(calls, id, updates) {
  const updated = calls.map(c => c.id === id ? { ...c, ...updates } : c)
  saveCalls(updated)
  return updated
}
