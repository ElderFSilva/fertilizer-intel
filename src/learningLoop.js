// ── Learning loop: the app grades its own past stances and remembers lessons ──
// 1) scoreStances: every logged LONG/NEUTRAL/SHORT call is scored against what
//    the Argus Amsul CFR Brazil (compacted) mid actually did over the following
//    ~2 weeks. Nothing is stored — outcomes are recomputed from source data on
//    every run, so the scorecard can never drift from the evidence.
// 2) buildTrackRecord: the scorecard, as data (for the UI) and as text (for the
//    AI prompt, so the stance is disciplined by the record, not by feeling).
// 3) buildLessonsText: desk-taught lessons, injected into every analysis.
//
// Scoring rules (documented, fixed; revised with the desk 2026-12-22):
//  - ONE STANCE PER WEEK: the FIRST one logged for the week, the same one the
//    app pins. Re-runs are never graded.
//  - START PRICE: the last composite mid known when the stance was taken. A
//    stance taken Monday to Thursday starts from the previous week's price; from
//    Friday on, that week's price is out. Never a price published later.
//  - END PRICE: the composite mid exactly 2 weeks after the start price. If that
//    week was never published (holidays) the call is NO PRICE and is not counted.
//  - RIGHT/WRONG: LONG needs >= +1.5%, SHORT <= -1.5%, NEUTRAL within +/-1.5%.
//  - $/T: the 2-week move in the direction of the call. LONG and the mid rises
//    from 250 to 260 = +10; SHORT on the same move = -10; NEUTRAL = 0.
//  - RANGE: a fixed price rule, never the AI. The mid moved less than RANGE_PCT
//    over the 2 weeks before the start price.
//  - SIMPLE RULES on the same weeks, start and end prices: always LONG, always
//    SHORT, and "follow last week" (LONG if the last known mid was up on the
//    week before, SHORT if down). The stance must beat the best of them.

import { supabase } from './supabaseClient.js'
import { loadMarketRows } from './cloudMarketData.js'

const ymd = v => String(v).slice(0, 10)
const THRESHOLD_PCT = 1.5
const HORIZON_DAYS = 14
export const RANGE_PCT = 2.0          // < 2% move over the prior 2 weeks = range week
const RANGE_LOOKBACK_DAYS = 14
const MOMENTUM_LOOKBACK_DAYS = 7
// Calls are weekly but judged over 2 weeks, so two neighbours share half their
// window: N calls are worth about N/2 separate ones. No verdict before this many.
export const MIN_SEPARATE_CALLS = 30

function addDays(dateStr, n) {
  const d = new Date(ymd(dateStr) + 'T00:00:00')
  d.setDate(d.getDate() + n)
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const dd = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${dd}`
}

// Same-week COMPOSITE Amsul CFR compacted mids (argus + fertecon + agrinvest
// as available each week), keyed by the week's Thursday, ascending.
// The stance is FORMED from the composite, so it is GRADED against the
// composite - never a single source. Membership per week is disclosed.
function weekThuOf(dateStr) {
  const d = new Date(ymd(dateStr) + 'T00:00:00')
  if (isNaN(d.getTime())) return null
  const day = d.getDay()
  const monday = new Date(d)
  monday.setDate(d.getDate() - (day === 0 ? 6 : day - 1))
  monday.setDate(monday.getDate() + 3)
  const y = monday.getFullYear()
  const m = String(monday.getMonth() + 1).padStart(2, '0')
  const dd = String(monday.getDate()).padStart(2, '0')
  return `${y}-${m}-${dd}`
}

function benchSeries(pubs) {
  const weeks = {}
  pubs
    .filter(r => r.frequency === 'weekly' && r.product === 'amsul'
      && r.price_point === 'cfr_brazil' && r.grade === 'compacted')
    .forEach(r => {
      const wk = weekThuOf(r.pub_date)
      if (!wk) return
      const w = (weeks[wk] = weeks[wk] || {})
      const prev = w[r.source]
      if (!prev || ymd(r.pub_date) > prev.d) {
        w[r.source] = { d: ymd(r.pub_date), mid: (Number(r.price_low) + Number(r.price_high != null ? r.price_high : r.price_low)) / 2 }
      }
    })
  return Object.entries(weeks)
    .map(([date, srcs]) => {
      const entries = Object.entries(srcs)
      return {
        date,
        mid: entries.reduce((s2, [, v]) => s2 + v.mid, 0) / entries.length,
        sources: entries.map(([k]) => k).sort().join('+'),
      }
    })
    .sort((a, b) => a.date.localeCompare(b.date))
}

// The composite of exactly that week, or null when nothing was published
const midOf = (series, week) => series.find(x => x.date === week) || null

// The week whose price was the last one known when a stance was taken: prices
// come out Thursday/Friday, so before Friday it is the previous week. Read in
// Brazil time, so the grade is the same whatever time zone the viewer is in.
function lastKnownWeek(generatedAt, stanceWeek) {
  const t = new Date(generatedAt)
  if (!generatedAt || isNaN(t.getTime())) return addDays(stanceWeek, -7)
  const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit', day: '2-digit' }).format(t)
  const dow = new Date(day + 'T00:00:00').getDay()
  const week = weekThuOf(day)
  return dow >= 1 && dow <= 4 ? addDays(week, -7) : week
}

export async function loadPositioningLog(scope) {
  let q = supabase.from('positioning_log').select('*').order('generated_at', { ascending: false }).limit(1000)
  if (scope) q = q.eq('scope', scope)
  const { data, error } = await q
  if (error) throw error
  return data || []
}

const pct = (a, b) => ((b - a) / a) * 100

// Grade a direction against a 2-week move (the fixed rule above)
function grade(bias, changePct) {
  if (bias === 'LONG') return changePct >= THRESHOLD_PCT ? 'correct' : 'wrong'
  if (bias === 'SHORT') return changePct <= -THRESHOLD_PCT ? 'correct' : 'wrong'
  return Math.abs(changePct) < THRESHOLD_PCT ? 'correct' : 'wrong'
}
// $/t gained by the call: the move in its direction; NEUTRAL holds no position
const usdFor = (bias, move) => bias === 'LONG' ? move : bias === 'SHORT' ? -move : 0

// Range flag: the move over the 2 weeks up to `week`. null = not enough history.
export function rangeCheck(series, week) {
  const now = midOf(series, week)
  const before = midOf(series, addDays(week, -RANGE_LOOKBACK_DAYS))
  if (!now || !before) return null
  const priorMovePct = pct(before.mid, now.mid)
  return { priorMovePct, range: Math.abs(priorMovePct) < RANGE_PCT }
}

// "Follow last week": the direction of the mid over the week up to `week`
function momentumBias(series, week) {
  const now = midOf(series, week)
  const before = midOf(series, addDays(week, -MOMENTUM_LOOKBACK_DAYS))
  if (!now || !before) return null
  const m = now.mid - before.mid
  return m > 0 ? 'LONG' : m < 0 ? 'SHORT' : 'NEUTRAL'
}

export function scoreStances(log, pubs) {
  const series = benchSeries(pubs)
  const lastWeek = series.length ? series[series.length - 1].date : ''
  // First stance of each week per scope. Weeks are snapped to their Thursday.
  const byWeek = {}
  for (const r of log) {
    const week = weekThuOf(r.week_thursday ? ymd(r.week_thursday) : ymd(r.generated_at))
    if (!week) continue
    const w = (byWeek[`${r.scope}|${week}`] = byWeek[`${r.scope}|${week}`] || { week, runs: 0, first: null })
    w.runs++
    if (!w.first || new Date(r.generated_at) < new Date(w.first.generated_at)) w.first = r
  }
  const rows = Object.values(byWeek).map(({ week, runs, first: r }) => {
    const startWeek = lastKnownWeek(r.generated_at, week)
    const endWeek = addDays(startWeek, HORIZON_DAYS)
    const start = midOf(series, startWeek)
    const end = midOf(series, endWeek)
    const rc = rangeCheck(series, startWeek)
    const naiveBias = momentumBias(series, startWeek)
    const sold = midOf(series, addDays(week, HORIZON_DAYS))
    let result = 'pending'
    let changePct = null, move = null, usd = null, naiveUsd = null
    if (start && end) {
      changePct = pct(start.mid, end.mid)
      move = end.mid - start.mid
      if (r.bias === 'COIN_FLIP') result = 'coin_flip'   // logged, never graded (ruling 2026-10-23)
      else { result = grade(r.bias, changePct); usd = usdFor(r.bias, move) }
      if (naiveBias) naiveUsd = usdFor(naiveBias, move)
    } else if (lastWeek > endWeek || (!start && lastWeek > startWeek)) {
      result = 'no_price'   // a later week is out, so the missing one never will be
    }
    return {
      week, bias: r.bias, takenAt: r.generated_at, runs,
      startWeek, endWeek,
      priceThen: start ? start.mid : null,
      priceAfter: end ? end.mid : null,
      srcThen: start ? start.sources : null,
      srcAfter: end ? end.sources : null,
      changePct, move, result, usd,
      range: rc ? rc.range : null,
      priorMovePct: rc ? rc.priorMovePct : null,
      naiveBias, naiveUsd,
      // Reference for the desk's own sales: the mid 2 weeks after the stance week
      soldRef: sold ? sold.mid : null,
      rationale: r.rationale, trigger: r.trigger_condition,
    }
  }).sort((a, b) => b.week.localeCompare(a.week))
  return rows
}

const isGraded = r => r.result === 'correct' || r.result === 'wrong'

function tally(rows, pred) {
  const set = rows.filter(r => isGraded(r) && pred(r))
  const correct = set.filter(r => r.result === 'correct').length
  const usd = set.reduce((a, r) => a + r.usd, 0)
  return { correct, total: set.length, usd, avg: set.length ? usd / set.length : null }
}

export function summarize(rows) {
  const overall = tally(rows, () => true)
  const count = res => rows.filter(r => r.result === res).length
  const byBias = {}
  ;['LONG', 'SHORT', 'NEUTRAL'].forEach(b => { byBias[b] = tally(rows, r => r.bias === b) })
  const scored = rows.filter(isGraded)
  const n = scored.length
  const sum = (arr, f) => arr.reduce((a, r) => a + f(r), 0)
  // The stance and the simple rules on the SAME weeks. Average $/t per call.
  let score = null
  if (n) {
    const long = sum(scored, r => r.move)
    const rule = (name, usd) => ({ name, usd, avg: usd / n })
    // "Follow last week" holds nothing in a week without a price the week before
    const rules = [
      rule('always LONG', long),
      rule('always SHORT', -long),
      rule('follow last week', sum(scored, r => r.naiveUsd || 0)),
    ].sort((a, b) => b.usd - a.usd)
    const wins = scored.filter(r => r.usd > 0), losses = scored.filter(r => r.usd < 0)
    const separate = Math.ceil(n / 2)
    score = {
      n, separate, usd: overall.usd, avg: overall.avg, rules, best: rules[0],
      ahead: overall.usd > rules[0].usd,
      proven: separate >= MIN_SEPARATE_CALLS,
      wins: wins.length, losses: losses.length,
      avgWin: wins.length ? sum(wins, r => r.usd) / wins.length : null,
      avgLoss: losses.length ? sum(losses, r => r.usd) / losses.length : null,
    }
  }
  return {
    overall, byBias, score,
    pending: rows.filter(r => r.result === 'pending' && r.bias !== 'COIN_FLIP').length,
    noPrice: count('no_price'),
    coinFlips: rows.filter(r => r.bias === 'COIN_FLIP').length,
    regime: {
      trend: tally(rows, r => r.range === false),
      range: tally(rows, r => r.range === true),
    },
  }
}

// The verdict in words: one wording for the tab, the Overview and the AI
export function verdictText(score) {
  if (!score) return 'No graded calls yet.'
  const side = score.ahead ? 'Ahead' : 'Behind'
  return score.proven ? `${side} of the best simple rule.`
    : `${side}, not proven: about ${score.separate} separate calls so far, ${MIN_SEPARATE_CALLS} needed.`
}
export const fmtUsd = v => {
  if (v == null) return '—'
  const n = Math.abs(v).toFixed(1)
  return n === '0.0' ? n : `${v < 0 ? '−' : '+'}${n}`
}

// This week's range flag, from the latest published mids (for the UI)
export function currentRange(pubs) {
  const series = benchSeries(pubs)
  if (!series.length) return null
  const last = series[series.length - 1]
  const rc = rangeCheck(series, last.date)
  return rc ? { week: last.date, ...rc } : null
}

export async function buildTrackRecord(scope) {
  const [log, pubs] = await Promise.all([
    loadPositioningLog(scope),
    loadMarketRows('intl_publications', 2000).catch(() => []),
  ])
  const rows = scoreStances(log, pubs)
  const summary = summarize(rows)
  return { rows, summary, current: currentRange(pubs) }
}


// Compact text for the AI prompt: the same score the Track Record tab shows
export function trackRecordText(record) {
  if (!record || !record.rows.length) return 'No stance history yet - this is an early call; the record is thin.'
  const { summary, rows } = record
  const { score } = summary
  if (!score) return `No graded stances yet, ${summary.pending} pending.`
  const usd = v => `${fmtUsd(v)} $/t`
  const parts = [
    `Score: ${usd(score.avg)} per call over ${score.n} graded stances (${summary.pending} pending). Scoring rule: the composite CFR mid (argus/fertecon/agrinvest as available) 2 weeks after the last price known when the stance was taken, in the direction of the call; NEUTRAL = 0.`,
    `Simple rules on the same weeks: ${score.rules.map(r => `${r.name} ${usd(r.avg)}`).join(', ')}.`,
    `Verdict: ${verdictText(score)}`,
  ]
  if (summary.coinFlips) parts.push(`Coin flips (no call, not graded): ${summary.coinFlips}.`)
  const biasBits = Object.entries(summary.byBias).filter(([, v]) => v.total > 0)
    .map(([b, v]) => `${b} ${usd(v.avg)} per call (${v.total} calls)`)
  if (biasBits.length) parts.push(`By bias: ${biasBits.join(', ')}.`)
  const recent = rows.filter(isGraded).slice(0, 4)
    .map(r => `${r.week}: ${r.bias} -> market ${usd(r.move)} -> ${usd(r.usd)}`)
  if (recent.length) parts.push(`Most recent graded: ${recent.join('; ')}.`)
  return parts.join('\n')
}

// Desk lessons: admin-taught knowledge, injected into every analysis
export async function buildLessonsText() {
  try {
    const rows = await loadMarketRows('desk_lessons', 100)
    if (!rows.length) return ''
    return rows
      .sort((a, b) => ymd(a.lesson_date).localeCompare(ymd(b.lesson_date)))
      .map(r => `- [${ymd(r.lesson_date)}] ${r.lesson}`)
      .join('\n')
  } catch { return '' }
}
