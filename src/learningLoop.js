// ── Learning loop: the app grades its own past stances and remembers lessons ──
// 1) scoreStances: every logged LONG/NEUTRAL/SHORT call is scored against what
//    the Argus Amsul CFR Brazil (compacted) mid actually did over the following
//    ~2 weeks. Nothing is stored — outcomes are recomputed from source data on
//    every run, so the scorecard can never drift from the evidence.
// 2) buildTrackRecord: the scorecard, as data (for the UI) and as text (for the
//    AI prompt, so the stance is disciplined by the record, not by feeling).
// 3) buildLessonsText: desk-taught lessons, injected into every analysis.
//
// Scoring rule (documented, fixed): over the following 2 weeks,
//   LONG    correct if the mid moved >= +1.5%
//   SHORT   correct if the mid moved <= -1.5%
//   NEUTRAL correct if the mid stayed within +/-1.5%
// Stances younger than 2 weeks are PENDING.
//
// Three measures on top of right/wrong (agreed with the desk 2026-12-14):
//  - POINTS: the 2-week move in the direction of the call. LONG and the mid
//    rises 9% = +9; SHORT and it rises 3.8% = -3.8; NEUTRAL = 0 (no position).
//    Shown as a running total in week order.
//  - RANGE ("no call"): a fixed price rule, never the AI. A week is RANGE when
//    the composite mid moved less than RANGE_PCT over the 2 weeks BEFORE the
//    stance (only data known at the time). In range weeks the stance is low
//    conviction; the record shows how the stance did in trend vs range weeks.
//  - NAIVE BASELINE ("follow last week"): LONG if the mid rose over the week
//    before the stance, SHORT if it fell. Graded with the same rules and the
//    same points, on the same weeks, so the stance must beat it to show edge.

import { supabase } from './supabaseClient.js'
import { loadMarketRows } from './cloudMarketData.js'

const ymd = v => String(v).slice(0, 10)
const THRESHOLD_PCT = 1.5
const HORIZON_DAYS = 14
export const RANGE_PCT = 2.0          // < 2% move over the prior 2 weeks = range week
const RANGE_LOOKBACK_DAYS = 14
const MOMENTUM_LOOKBACK_DAYS = 7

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

// Latest assessment on/before a date; earliest assessment on/after a date
const midAt = (series, d) => { const c = series.filter(x => x.date <= d); return c.length ? c[c.length - 1] : null }
const midFrom = (series, d) => series.find(x => x.date >= d) || null

export async function loadPositioningLog(scope) {
  let q = supabase.from('positioning_log').select('*').order('generated_at', { ascending: false }).limit(200)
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
// Points = the move in the direction of the call; NEUTRAL holds no position
const pointsFor = (bias, changePct) => bias === 'LONG' ? changePct : bias === 'SHORT' ? -changePct : 0

// Range flag from prices known on the stance date: the move from the mid
// 2 weeks earlier to the mid on the stance week. null = not enough history.
export function rangeCheck(series, week) {
  const now = midAt(series, week)
  const before = midAt(series, addDays(week, -RANGE_LOOKBACK_DAYS))
  if (!now || !before || before.date >= now.date) return null
  const priorMovePct = pct(before.mid, now.mid)
  return { priorMovePct, range: Math.abs(priorMovePct) < RANGE_PCT }
}

// "Follow last week": the direction of the mid over the week before the stance
function momentumBias(series, week) {
  const now = midAt(series, week)
  const before = midAt(series, addDays(week, -MOMENTUM_LOOKBACK_DAYS))
  if (!now || !before || before.date >= now.date) return null
  const m = now.mid - before.mid
  return m > 0 ? 'LONG' : m < 0 ? 'SHORT' : 'NEUTRAL'
}

export function scoreStances(log, pubs) {
  const series = benchSeries(pubs)
  // One stance per week per scope: keep the latest generated for each week.
  // Weeks are snapped to their Thursday, so a stance logged with a non-Thursday
  // week_thursday (the Nov 18/25 2026 date bug) is graded on its real week.
  const seen = new Set()
  const rows = []
  for (const r of log) {
    const week = weekThuOf(r.week_thursday ? ymd(r.week_thursday) : ymd(r.generated_at))
    if (!week) continue
    const key = `${r.scope}|${week}`
    if (seen.has(key)) continue
    seen.add(key)
    const start = midAt(series, week)
    const end = midFrom(series, addDays(week, HORIZON_DAYS))
    let result = 'pending'
    let changePct = null
    let points = null
    const rc = rangeCheck(series, week)
    const naiveBias = momentumBias(series, week)
    let naiveResult = null, naivePoints = null
    if (start && end && end.date > start.date) {
      changePct = pct(start.mid, end.mid)
      if (r.bias === 'COIN_FLIP') result = 'coin_flip'   // logged, never graded (ruling 2026-10-23)
      else { result = grade(r.bias, changePct); points = pointsFor(r.bias, changePct) }
      if (naiveBias) { naiveResult = grade(naiveBias, changePct); naivePoints = pointsFor(naiveBias, changePct) }
    }
    rows.push({
      week, bias: r.bias,
      priceThen: start ? start.mid : null,
      priceAfter: end ? end.mid : null,
      srcThen: start ? start.sources : null,
      srcAfter: end ? end.sources : null,
      changePct, result, points,
      range: rc ? rc.range : null,
      priorMovePct: rc ? rc.priorMovePct : null,
      naiveBias, naiveResult, naivePoints,
      rationale: r.rationale, trigger: r.trigger_condition,
    })
  }
  // Running points total in week order (oldest first); rows stay newest first
  let run = 0
  ;[...rows].sort((a, b) => a.week.localeCompare(b.week)).forEach(r => {
    if (r.points != null) run += r.points
    r.runningPoints = r.points != null ? run : null
  })
  return rows
}

function tally(rows, pred) {
  const set = rows.filter(r => r.result !== 'pending' && pred(r))
  const correct = set.filter(r => r.result === 'correct').length
  return { correct, total: set.length }
}

export function summarize(rows) {
  const graded = rows.filter(r => r.bias !== 'COIN_FLIP')
  const overall = tally(graded, () => true)
  const pending = graded.filter(r => r.result === 'pending').length
  const coinFlips = rows.filter(r => r.bias === 'COIN_FLIP').length
  const byBias = {}
  ;['LONG', 'SHORT', 'NEUTRAL'].forEach(b => { byBias[b] = tally(graded, r => r.bias === b) })
  // Baselines on the SAME scored weeks: what always-LONG / always-SHORT would have scored
  const scored = graded.filter(r => r.result === 'correct' || r.result === 'wrong')
  const n = scored.length
  const baseline = n ? {
    n,
    alwaysLong: Math.round(scored.filter(r => r.changePct >= THRESHOLD_PCT).length / n * 100),
    alwaysShort: Math.round(scored.filter(r => r.changePct <= -THRESHOLD_PCT).length / n * 100),
  } : null
  // Points, trend vs range weeks, and the naive baseline on the SAME weeks
  const sum = (arr, f) => arr.reduce((a, r) => a + f(r), 0)
  const wins = scored.filter(r => r.points > 0), losses = scored.filter(r => r.points < 0)
  const points = n ? {
    total: sum(scored, r => r.points),
    avgWin: wins.length ? sum(wins, r => r.points) / wins.length : null,
    avgLoss: losses.length ? sum(losses, r => r.points) / losses.length : null,
    wins: wins.length, losses: losses.length,
    alwaysLong: sum(scored, r => r.changePct),
  } : null
  const trendRows = scored.filter(r => r.range === false)
  const rangeRows = scored.filter(r => r.range === true)
  const regime = {
    trend: { ...tally(trendRows, () => true), points: sum(trendRows, r => r.points) },
    range: {
      ...tally(rangeRows, () => true), points: sum(rangeRows, r => r.points),
      stayedInBand: rangeRows.filter(r => Math.abs(r.changePct) < THRESHOLD_PCT).length,
    },
    unknown: scored.filter(r => r.range == null).length,
  }
  const naiveRows = scored.filter(r => r.naiveResult)
  const stanceSame = naiveRows  // stance scored on exactly the weeks the baseline exists
  const naive = naiveRows.length ? {
    n: naiveRows.length,
    correct: naiveRows.filter(r => r.naiveResult === 'correct').length,
    points: sum(naiveRows, r => r.naivePoints),
    stanceCorrect: stanceSame.filter(r => r.result === 'correct').length,
    stancePoints: sum(stanceSame, r => r.points),
  } : null
  return { overall, pending, coinFlips, byBias, baseline, points, regime, naive }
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


// Compact text for the AI prompt
export function trackRecordText(record) {
  if (!record || !record.rows.length) return 'No stance history yet - this is an early call; the record is thin.'
  const { summary, rows } = record
  const o = summary.overall
  const parts = [
    `Scored stances: ${o.correct} of ${o.total} correct (${o.total ? Math.round(o.correct / o.total * 100) + '%' : 'n/a'}), ${summary.pending} pending. Scoring rule: same-week COMPOSITE CFR mid (argus/fertecon/agrinvest as available) move over the following 2 weeks, +/-${THRESHOLD_PCT}% threshold.`,
  ]
  if (summary.baseline) parts.push(`Baselines on the same ${summary.baseline.n} weeks: always-LONG would have scored ${summary.baseline.alwaysLong}%, always-SHORT ${summary.baseline.alwaysShort}%. A hit rate below the better baseline is no edge.`)
  if (summary.coinFlips) parts.push(`Coin flips (no call, not graded): ${summary.coinFlips}.`)
  const biasBits = Object.entries(summary.byBias).filter(([, v]) => v.total > 0)
    .map(([b, v]) => `${b} ${v.correct}/${v.total}`)
  if (biasBits.length) parts.push(`By bias: ${biasBits.join(', ')}.`)
  const recent = rows.filter(r => r.result === 'correct' || r.result === 'wrong').slice(0, 4)
    .map(r => `${r.week}: ${r.bias} -> market ${r.changePct >= 0 ? '+' : ''}${r.changePct.toFixed(1)}% -> ${r.result.toUpperCase()}`)
  if (recent.length) parts.push(`Most recent scored: ${recent.join('; ')}.`)
  if (o.total < 6) parts.push(`[only ${o.total} scored stances - the record itself is weak evidence; do not over-adjust on it]`)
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
