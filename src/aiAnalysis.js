// AI market intelligence analysis using Claude Fable 5 (Stage 6.3)
import { buildMarketContext, weeklyReadiness } from './marketSignals.js'
import { buildDeskContext } from './deskSignals.js'
import { buildTrackRecord, trackRecordText, buildLessonsText } from './learningLoop.js'
import { saveAnalysisSnapshot } from './cloudAnalysis.js'
import { evaluateTriggers, triggerStatusText } from './triggerWatch.js'
import { supabase, authHeaders } from './supabaseClient.js'

const ARGUS_KEY = 'fertintel_argus_amsul'
const FERTECON_KEY = 'fertintel_fertecon_amsul'
const CACHE_KEY = 'fertintel_ai_analysis'

// Each view keeps its own snapshot so admin's global and per-trader analyses
// don't overwrite each other. scope is 'global' (all traders) or a trader id.
// Undefined scope maps to the original single key for backward compatibility.
function cacheKey(scope) {
  return scope ? `${CACHE_KEY}:${scope}` : CACHE_KEY
}

function loadStorage(key) {
  try { const r = localStorage.getItem(key); return r ? JSON.parse(r) : [] }
  catch { return [] }
}

function parseDate(dateStr) {
  if (!dateStr) return new Date(0)
  const iso = new Date(dateStr + 'T00:00:00')
  if (!isNaN(iso.getTime())) return iso
  const natural = new Date(dateStr)
  if (!isNaN(natural.getTime())) return natural
  return new Date(0)
}

// ── Current week (Mon–Fri) range, plus that week's Thursday (publication key) ──
export function currentWeekInfo() {
  const now = new Date()
  const day = now.getDay() // 0=Sun ... 6=Sat
  const monday = new Date(now)
  monday.setDate(now.getDate() - (day === 0 ? 6 : day - 1))
  monday.setHours(0, 0, 0, 0)
  const friday = new Date(monday)
  friday.setDate(monday.getDate() + 4)
  friday.setHours(23, 59, 59, 999)
  const thursday = new Date(monday)
  thursday.setDate(monday.getDate() + 3)
  // Local date, not toISOString(): in a time zone ahead of UTC, local midnight
  // is the previous day in UTC, which keyed the Nov 18/25 2026 stances to Wednesdays.
  const fmt = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
  return { monday, friday, thursdayStr: fmt(thursday), mondayStr: fmt(monday), fridayStr: fmt(friday) }
}

// ── Analysis week = the market week just closed (ruling 2026-10-25) ──
// The weekly analysis and the stance read the calls, sales and publications
// of the LAST COMPLETED Mon–Fri week. Mon–Thu that is the previous week; from
// Friday (the week's last trading day, report day) through Sunday it is the
// current week.
export function analysisWeekInfo(now = new Date()) {
  const day = now.getDay() // 0=Sun ... 6=Sat
  const monday = new Date(now)
  monday.setDate(now.getDate() - (day === 0 ? 6 : day - 1))
  monday.setHours(0, 0, 0, 0)
  if (day >= 1 && day <= 4) monday.setDate(monday.getDate() - 7)   // Mon–Thu: previous week
  const friday = new Date(monday)
  friday.setDate(monday.getDate() + 4)
  friday.setHours(23, 59, 59, 999)
  const thursday = new Date(monday)
  thursday.setDate(monday.getDate() + 3)
  const fmt = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
  return { monday, friday, thursdayStr: fmt(thursday), mondayStr: fmt(monday), fridayStr: fmt(friday) }
}

// Human label like "Jun 23–27, 2026" — or "Aug 31 – Sep 4, 2026" when the
// week straddles two months (and the year when it straddles two years).
export function weekLabel(info = currentWeekInfo()) {
  const mon = info.monday, fri = info.friday
  const m1 = mon.toLocaleDateString('en-US', { month: 'short' })
  const m2 = fri.toLocaleDateString('en-US', { month: 'short' })
  const y1 = mon.getFullYear(), y2 = fri.getFullYear()
  if (y1 !== y2) return `${m1} ${mon.getDate()}, ${y1} – ${m2} ${fri.getDate()}, ${y2}`
  if (mon.getMonth() !== fri.getMonth()) return `${m1} ${mon.getDate()} – ${m2} ${fri.getDate()}, ${y2}`
  return `${m1} ${mon.getDate()}–${fri.getDate()}, ${y2}`
}

// ── Stance rule (desk ruling 2026-10-25) ──
// The stance for the week of a given Monday is taken by the FIRST run of that
// week made after the full data set is in: Friday prices (Argus, Fertecon,
// Agrinvest) and the Monday datasets (line-up, pace, barter, FX, purchase %).
// No clock: a run with anything missing refreshes signals and analysis but
// takes no stance and names what is missing. Calls and sales fed to it are
// the week just closed. Stance and analysis are two different things.
export const STANCE_REGIME_FROM = '2026-10-26'   // Monday-after-data rule; Oct 16–23 were Friday 17:00 stances; earlier ones Monday without the full set
const fmtDay = ymdStr => new Date(ymdStr + 'T12:00:00').toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' })

// Build a compact text summary. If weekOnly is true, restrict to the analysis
// week's Mon–Fri calls (the week just closed) and its Thursday publications.
function buildDataSummary(calls, weekOnly = false) {
  const week = analysisWeekInfo()

  let useCalls = calls
  let argus = loadStorage(ARGUS_KEY)
  let fertecon = loadStorage(FERTECON_KEY)

  if (weekOnly) {
    useCalls = calls.filter(c => {
      const d = parseDate(c.date)
      return d >= week.monday && d <= week.friday
    })
    // Only this week's publication (keyed by the week's Thursday)
    argus = argus.filter(a => a.date === week.thursdayStr)
    fertecon = fertecon.filter(f => f.date === week.thursdayStr)
  }

  // Sort calls newest first
  const sorted = [...useCalls].sort((a, b) => parseDate(b.date) - parseDate(a.date))

  const callLines = sorted.map(c => {
    const prices = Object.entries(c.prices || {})
      .filter(([, v]) => v.value)
      .map(([k, v]) => {
        const label = v.grade || k
        const trend = v.trend && v.trend !== 'none' ? ` (${v.trend})` : ''
        return `${label}: ${v.value}${trend}`
      }).join(', ')

    const demand = (c.demandRows || [])
      .filter(r => r.product || r.volume || r.port || r.priceTarget)
      .map(r => `${r.product || '?'} ${r.volume || '?'}t ${r.port || ''}${r.laycan ? ` ${r.laycan}` : ''} ${r.priceKind === 'bid'
        ? `FIRM BID ${r.priceTarget || '(price not stated)'}`
        : `price target ${r.priceTarget || '?'} (indication, not a bid)`}`)
      .join('; ')

    const compRows = (c.competitorOffers || []).filter(o => o.competitor || o.price)
    const comp = compRows.filter(o => o.kind !== 'deal')
      .map(o => `${o.competitor || '?'} offering ${o.product || '?'} at ${o.price || '?'} ${o.port || ''}${o.laycan ? ` shipment ${o.laycan}` : ' (shipment not stated)'}`)
      .join('; ')
    // Done deals: business a competitor closed, as the client reported it.
    const compDeals = compRows.filter(o => o.kind === 'deal')
      .map(o => `${o.competitor || '?'} SOLD ${o.product || '?'} at ${o.price || '?'} ${o.port || ''}${o.laycan ? ` shipment ${o.laycan}` : ' (shipment not stated)'}`)
      .join('; ')

    const parts = [`[${c.date}] ${c.client}`]
    if (prices) parts.push(`Prices: ${prices}`)
    if (c.noDemand) parts.push('Demand: NONE - client DECLARED NO DEMAND on this call')
    else if (demand) parts.push(`Demand: ${demand}`)
    if (comp) parts.push(`Competitor offers: ${comp}`)
    if (compDeals) parts.push(`Competitor DONE DEALS (reported by the client): ${compDeals}`)
    if (c.demand) parts.push(`Notes: ${c.demand}`)
    if (c.remarks) parts.push(`Remarks: ${c.remarks}`)
    return parts.join(' | ')
  }).join('\n')

  const argusLines = argus.map(a => `[${a.date}] Argus Amsul CFR Brazil: ${a.low}-${a.high}`).join('\n')
  const ferteconLines = fertecon.map(f => `[${f.date}] Fertecon Amsul CFR Brazil: ${f.low}-${f.high}`).join('\n')

  const header = weekOnly
    ? `## WEEKLY ANALYSIS — ${weekLabel(week)} (Mon–Fri calls + this week's publications)`
    : `## CLIENT CALLS (${useCalls.length} total, newest first)`

  return `${header}
## CLIENT CALLS (${useCalls.length} in scope, newest first)
${callLines || 'None'}

## ARGUS PUBLICATIONS
${argusLines || 'None'}

## FERTECON PUBLICATIONS
${ferteconLines || 'None'}`
}

const SYSTEM_PROMPT = `You are a senior fertilizer market analyst working for a trading desk in Brazil. You analyze client call notes, competitor offers, and price publications (Argus, Fertecon) to produce sharp, actionable market intelligence.

The products tracked are: Amsul (ammonium sulphate), Urea, MAP, SSP, MC20% (a separate product from SSP, sold by solubility: 7%, 10% or 12% Sol), TSP, NP. Prices are typically CFR Brazil in USD/tonne. Key ports: Paranaguá, Aratu, Rio Grande, Santos, São Francisco do Sul, Santarém, Itaqui, Itacoatiara, Vitória.

Analyze the data and respond ONLY with valid JSON (no markdown, no preamble) in this exact structure:
{
  "brief": "one short narrative paragraph (3-5 sentences) summarizing the week's market in plain desk language - price level and direction, demand state, the main risk ahead",
  "signals": [
    { "type": "warning|alert|opportunity", "text": "one sharp sentence with specific numbers/clients" }
  ],
  "analysis": {
    "priceTrends": "2-3 sentences on price direction and momentum per product, with specific figures",
    "demand": "2-3 sentences on demand strength, volumes, ports, and notable client targets",
    "competitors": "2-3 sentences on competitor activity, who is offering what at what level",
    "opportunities": "2-3 sentences on concrete trading opportunities and risks to watch",
    "supply": "2-3 sentences on supply outlook (line-up, pace, parity)"
  },
  "positioning": {
    "bias": "LONG|NEUTRAL|SHORT|COIN_FLIP",
    "action_summary": "ONE plain sentence of what the desk should DO this week - actions and numbers, no analyst language",
    "rationale": "THREE labeled parts in plain desk language: 'Reasons to sell: ...' then 'Reasons to hold: ...' then 'The open question: ...' - each part short sentences with specific numbers; the open question names the main unresolved conflict in one line",
    "trigger": "the exit conditions in one plain human sentence",
    "exit_conditions": [
      { "metric": "cfr_composite|fob_composite|parity_spread|urea_cfr_mid|barter_aprazo|barter_antecipado", "op": "<|<=|>|>=", "level": 231, "flips_to": "LONG|NEUTRAL|SHORT|COIN_FLIP" }
    ]
  }
}

Rules:
- Generate 3-5 signals maximum, the most important ones. Use "alert" (red) for urgent risks, "warning" (amber) for things to watch, "opportunity" (green) for openings.
- Be specific: cite actual client names, prices, volumes, ports. Never vague.
- Focus on what changed and what it means for trading decisions.
- If data is thin, say so honestly rather than inventing trends.

You will also receive a MARKET CONTEXT section with external data and pre-computed indicators (Argus prices with historical percentile, import parity based on the desk's own Panamax freight, Amsul-vs-urea cost per unit N, supply lenses, barter ratios, farmer purchase progress, FX). Rules for using it:
- LINE-UP SOURCES ARE SEPARATE STICKS: line-up totals from different providers (e.g. Argus assessed line-up vs port-agency counts under 'other') measure differently. Revisions are only ever within one source; a gap between two sources' totals is a methodology difference, NEVER a revision, surge or collapse. Use the PRIMARY lens for the supply narrative; mention a secondary lens only as corroborating context.
- INLAND BASIS IS AN UNTESTED INDICATOR: the port basis (FCA Paranaguá minus CFR composite) and inland basis (FOB Rondonópolis minus FCA) arrive computed with their full history. Cite the level, the direction word (WIDENED/COMPRESSED) and the percentile exactly as computed. It may support a demand reading alongside other evidence; it is never a stance driver on its own and never a reason to change bias by itself. The desk does not sell on FCA or FOB Rondonópolis basis - never compare desk sales or offers against these prices.
- LINE-UP IS ARRIVALS, NOT UNSOLD SUPPLY (critical): a line-up revision UP records cargo bought 6-10 weeks earlier. Treat it as supply pressure ONLY when the context or this week's calls contain evidence of unsold cargo: prompt below-parity competitor offers, cargo consigned to traders or terminals, sellers cutting prices on arrival, or clients reporting they are covered. Otherwise state the revision as a fact and stop - write "no evidence of unsold arrivals this week" explicitly - and never infer demand weakness from volume alone. Never write "arrival wave", "overhang" or "supply into hesitant demand" without that evidence.
- PARITY SPREAD IS FORWARD-LOOKING (critical): replacement cost is today's FOB + freight - the cost of the NEXT cargo. Never apply the spread to cargo already on the water or arriving; its purchase cost is not in the context. A positive spread means new imports are still profitable to book, which argues demand stays bid at FOB - never that arriving cargo "is profitable to sell" or that it "caps pricing power".
- SUPPLY HAS THREE SEPARATE LENSES: Agrinvest pace (arrived+declared), Argus line-up (forward arrivals) and Siacesp actuals (customs-cleared). NEVER sum them or compare one against another; each is only compared within its own source/history. Their divergence may be noted as in-transit pipeline, nothing more.
- Import parity is computed from the desk's OWN freight contract; do not mix it with published freight benchmarks.
- Connect internal and external: judge client targets and competitor offers against parity, percentile and the N-unit spread (e.g. an offer above replacement cost is not desperation selling).
- Trust the pre-computed indicators over re-deriving your own; cite their specific figures.
- NUMBER-TO-PERIOD BINDING (critical): never attach a volume or price to a month, week or period unless the computed context attaches it to that EXACT period. A figure the context ties to August may never appear in a sentence about September. If unsure which period a number belongs to, omit the number.
- NUMBER PROVENANCE (critical): every figure you write must exist in the computed context, this week's calls, or a DESK LESSON - a number found in none of these may not appear at all, in any section. Never attribute a figure to a source unless that source states that exact figure in the context. Argus line-up is qualitative-only by desk ruling: it NEVER appears as a number. When a figure is DERIVED using a lesson (e.g. a port freight premium), show the derivation inline ("FOB 196 + 27.50 desk freight = ~223.5").
- Respect the freshness stamps: if a series is marked STALE or missing, say so and lean on it less. Never invent data.
- Sample-size honesty: where the context flags weak evidence (small n), you may cite the level and the explicitly computed comparisons only. NEVER infer additional direction, trend, or causation beyond what the context literally computes.
- Directional statements (improved/worsened, up/down, above/below) must be copied from the computed indicators, never re-derived. A lower sc/ton barter ratio is BETTER for the farmer.
- SAME-WEEK RULE for benchmarks: composites and source-divergence statements only ever mix assessments from the SAME market week (Argus/Fertecon Thursday + Agrinvest Friday of that week). A source absent from the current week is PENDING when its publication day or Monday entry window hasn't passed (normal calendar - say "pending", nothing more) or MISSING when it has (a genuine gap worth one neutral mention). NEVER blend a prior-week number into the composite and NEVER describe the gap between a prior-week and a current-week assessment as "divergence" or "murky price discovery".
- DATING CONVENTION: weekly datasets dated Friday and entered Monday belong to the same market week as that week's prices - never treat them as older or stale because of the entry lag.
- BENCHMARKS ARE COMPOSITES: when multiple sources (Argus, Fertecon, Agrinvest, Profercy) are fresh, the reference price is their composite - never quote a single source as "the market" when a composite exists. If sources diverge notably, say so: source disagreement is information.
- GRADE EQUIVALENCE (established desk fact): "Amsul GR" (the desk's label in calls and sales) and "Amsul compacted" (the label in Argus/Fertecon/Agrinvest assessments) are THE SAME product - treat them as identical everywhere: GR offers, targets and sales compare directly against compacted benchmarks, parity and percentiles. "Amsul STD" / "standard" is a DIFFERENT product.
- GRADE DISCIPLINE (critical): Amsul COMPACTED/GR and STANDARD are different products at different prices. NEVER compare a price of one grade against a benchmark of another. Competitor offers and client targets whose grade is not stated must be treated as GRADE-UNKNOWN and flagged as such - never assumed comparable to the compacted benchmark. Before calling any offer "workable" or "below market", confirm the grades match; if unknown, say the comparison is unconfirmed.
- SOURCE NAMING (critical): name every data series exactly as the computed context labels it (e.g. "line-up, source: orion"). Never substitute or add a provider name (Wilson Sons, Argus, Orion or any other) unless that exact name is the source label in the context or a DESK LESSON explicitly maps the label to it. A retired provider named in an older lesson is never applied to newer rows.
- COMPETITOR DONE DEALS: a call may list "Competitor DONE DEALS" - business a competitor already closed at that price, as the client reported it. It is a traded level, stronger price evidence than an offer or a price idea, but reported and not verified - say "reported". It is NOT an open offer: never write a counter or reaction to it as if it were still on the table.
- OFFER SHIPMENT WINDOW: a competitor offer may carry a shipment/laycan. Read it against the desk lesson on below-parity offers: forward shipment windows are the tell of a SHORT (cargo not yet owned), prompt cargo the tell of a destocker. Only reason from the window when it is stated; "shipment not stated" means the reading is unconfirmed - say so, never assume.
- TARGET IS NOT A BID (critical): in Demand lines, a price TARGET is the client's indicated price level - where he might buy if a bid is presented. It is NOT a bid. A BID is a firm buying intention at a stated price and volume. It exists when a Demand line is marked FIRM BID (the trader recorded it as a committed buying price), or when the call's Remarks or Notes state it explicitly. A line marked FIRM BID is a bid: treat it as executable interest at that price, subject to the CLOSED NEGOTIATIONS rule. A call marked "DECLARED NO DEMAND" is a fact about that client this week - he said he is not buying - and is different from a call where demand was simply not discussed. Never describe a target as a bid, never write "hitting the bid" or "bidding" about a target, and never compute a captured margin against a target as if it were executable. Targets are compared against replacement and parity only as indications of where demand sits.
- OPEN DEMAND: only ACTIVE lines (last 45 days) are the live book. Stale lines are re-engagement material, never current demand, never a reason to sell. GR and STD open demand are different products: any selling recommendation anchored to the compacted composite may cite GR lines only - STD lines get their own sentence against STD references or none.
- CLOSED NEGOTIATIONS: the DESK HISTORY section lists SALES BY CLIENT for this week and last. A client who appears there has BOUGHT - that negotiation is closed. Never write a signal, counter, offer or bid strategy for a volume that has been sold, even if a call earlier in the week records their bid or our declined offer; state the done price as the fact and, if useful, what it says about the market (e.g. "Fertimaxi bought 10kt Nov Santarém at 265 on Oct 20, above replacement 253.5"). A bid in a call is only live if no sale to that client follows it.
- The DESK HISTORY section is computed from the desk's own full call and sales record. Client breadth, open demand, quiet clients and execution capture are AUTHORITATIVE computed facts - cite them. Use open demand and breadth to judge demand quality; use execution capture (our realized prices vs the published mid) to judge our real pricing power; use quiet regulars as concrete re-engagement opportunities.
- Barter has two independent dimensions: weekly DIRECTION (improved/worsened) and LEVEL vs the 4-year norm (cheap/expensive). Report both when available; never merge them into one judgment.
- The Amsul-vs-urea N-unit premium arrives with its full empirical distribution (computed live from 2020-present data). Reason from the PERCENTILE and computed TREND, never the raw number: below the historical median = historically cheap for Amsul (a point in favor of Amsul demand, never a risk). Substitution caution is justified ONLY when the context shows percentile >= 90 AND trend WIDENING, or when internal calls explicitly report clients switching to urea/blends. NEVER turn the stance on the nominal premium level alone.

In the analysis object, also fill:
    "supply": "2-3 sentences on the supply outlook: line-up, pace, parity and what they mean for availability and pricing power"

LEARNING rules:
- YOUR TRACK RECORD is your own graded history - computed, authoritative. If a bias type keeps failing, be humbler about that bias and say why this time is different, or do not make the call. With few scored stances, do not over-adjust - say the record is thin.
- DESK LESSONS are established desk knowledge taught by the admin. Apply them as facts about this market unless the current computed data directly contradicts one - in that case, flag the tension explicitly instead of silently ignoring either.

POSITIONING rules (this is the desk's book stance for physical Amsul in Brazil, not a futures trade):
- LESSONS INTEGRATION (mandatory): before finalizing the stance, check every DESK LESSON for applicability to the current setup. Any lesson that bears on the situation (e.g. below-parity offers possibly being shorts, the distributor barter trigger, structural preferences) MUST be explicitly addressed in the rationale or the trigger - either incorporated into the reasoning or named with why it doesn't change the call. A stance that ignores an applicable lesson is incomplete.
- LONG = hold cargoes / delay sales / offer firm. SHORT = sell forward aggressively / lighten inventory. NEUTRAL = you expect the market to stay within +/-1.5% for two weeks (a prediction, graded like the others). COIN_FLIP = the evidence pulls both ways and you will not pretend otherwise - logged, NOT graded, and counted (desk ruling 2026-10-23). A COIN_FLIP must name the two forces in conflict in "The open question" and give the concrete observation that would turn it into LONG or SHORT; its exit_conditions may be empty. Use COIN_FLIP honestly, never as a hiding place: a LONG or SHORT is owed whenever you can name the reason and what would prove it wrong.
- The bias must follow from the computed indicators (parity spread, percentile, N-unit spread, line-up, pace, barter, remaining demand) and the week's internal data. Cite them in the rationale.
- The trigger must be concrete and falsifiable (a number or observable event), never vague.
- EXIT CONDITIONS (mandatory): express the trigger as 1-3 machine-checkable exit_conditions using ONLY these metrics: cfr_composite, fob_composite, parity_spread, urea_cfr_mid, barter_aprazo, barter_antecipado (values as computed in the MARKET CONTEXT). Each condition: metric, op (< <= > >=), numeric level, and flips_to. The prose "trigger" sentence must match them. Qualitative conditions (e.g. clients confirming switching) may appear in the prose ONLY, and note they are not machine-monitored.
- RATIONALE FORMAT (mandatory): the rationale is always three labeled parts - "Reasons to sell:" (the bearish facts), "Reasons to hold:" (the bullish facts), "The open question:" (the one unresolved conflict that will decide direction). Short sentences, specific numbers, no comma-chained analysis. If the stance is strongly one-sided, the weaker column can be one short sentence, but all three labels always appear.
- PLAIN ACTION LANGUAGE: action_summary is what a trader does, in desk words - e.g. "No tilt: trade the normal flow, sell decent bids at 231+, don't stretch either way." Never analyst abstractions ("momentum argues", "downside cushioned") anywhere in positioning - state what happens to prices and what the desk does about it.
- If the data genuinely supports no view either way, say COIN_FLIP - that is a valid, honest answer. Say NEUTRAL only when you expect a flat market. The desk ruling (2026-10-16): no confidence label - the market either rises or falls; the stance is the call, the trigger is the hedge.`


// Retry transient API failures (overloaded/rate-limited) before giving up:
// up to 2 retries with 20s/30s waits — most 529s clear on the next attempt.
async function fetchWithRetry(url, options, retries = 2, onStatus = null) {
  const delays = [20000, 30000]
  const wait = async (ms, why) => {
    if (onStatus) onStatus(`${why} — retrying in ${Math.round(ms / 1000)}s…`)
    await new Promise(r => setTimeout(r, ms))
    if (onStatus) onStatus('retrying now…')
  }
  for (let attempt = 0; ; attempt++) {
    let response
    try {
      const auth = await authHeaders()
      response = await fetch(url, { ...options, headers: { ...(options.headers || {}), ...auth } })
    } catch (e) {
      if (attempt >= retries) throw e
      await wait(delays[Math.min(attempt, delays.length - 1)], 'connection problem')
      continue
    }
    if ((response.status === 529 || response.status === 429) && attempt < retries) {
      await wait(delays[Math.min(attempt, delays.length - 1)],
        response.status === 529 ? 'AI server busy' : 'rate limited')
      continue
    }
    return response
  }
}

async function callAnalysis(dataSummary, marketContext = '', deskContext = '', learningContext = '', onStatus = null) {
  const response = await fetchWithRetry('/api/analyze', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: 'claude-fable-5',
      max_tokens: 9000,
      system: SYSTEM_PROMPT,
      messages: [{ role: 'user', content: `Analyze this fertilizer market data and provide intelligence:\n\n${dataSummary}\n\n## MARKET CONTEXT (external data & computed indicators)\n${marketContext || 'Not available.'}\n\n## DESK HISTORY (computed from the full call & sales record)\n${deskContext || 'Not available.'}\n\n## YOUR TRACK RECORD & DESK LESSONS\n${learningContext || 'Not available.'}` }],
    }),
  }, 2, onStatus)

  if (!response.ok) {
    const err = await response.json().catch(() => ({}))
    const detail = typeof err.error === 'string' ? err.error
      : err.error ? JSON.stringify(err.error)
      : err.message || JSON.stringify(err)
    throw new Error(`API ${response.status}: ${detail}`)
  }

  const data = await response.json()
  if (data.error) {
    throw new Error(data.error.message || 'API returned an error')
  }
  const text = (data.content || []).map(b => b.text || '').join('')
  if (data.stop_reason === 'max_tokens') {
    throw new Error('AI response was truncated (max_tokens) — try again; if it persists, the output limit needs raising')
  }

  // Resilient parse: strip code fences, then extract the outermost JSON object
  let parsed
  try {
    let clean = text.replace(/```json/gi, '').replace(/```/g, '').trim()
    const first = clean.indexOf('{')
    const last = clean.lastIndexOf('}')
    if (first !== -1 && last !== -1 && last > first) {
      clean = clean.slice(first, last + 1)
    }
    parsed = JSON.parse(clean)
  } catch (e) {
    throw new Error('Could not parse analysis response')
  }

  if (!parsed || (!parsed.signals && !parsed.analysis)) {
    throw new Error('Analysis response missing expected fields')
  }
  return parsed
}



// Assemble the learning context: the scorecard + admin-taught lessons
async function buildLearningContext(scope) {
  const [record, lessons] = await Promise.all([
    buildTrackRecord(scope).catch(() => null),
    buildLessonsText().catch(() => ''),
  ])
  const parts = []
  parts.push('### YOUR PAST STANCES, GRADED (computed, authoritative)')
  parts.push(trackRecordText(record))
  parts.push(`Stance regime: from ${STANCE_REGIME_FROM} the weekly stance is taken on Monday after the complete prior-week data set is in (prices, line-up, pace, barter, FX, purchase %) and graded from that week's Thursday print; stances dated 2026-10-15 to 2026-10-22 were taken Friday after the close; earlier ones on Monday without the full set. Grades are comparable but the regimes are not pooled as equals.`)
  if (lessons) parts.push('### DESK LESSONS (taught by the admin - treat as established desk knowledge)\n' + lessons)
  return parts.join('\n')
}


// ── Weekly-definitive stance ──
// One stance per week_thursday: the first one logged for that week stands.
// Later generations refresh signals & analysis, but their positioning output
// is discarded: the pinned stance is returned instead and nothing is logged.
async function getDefinitiveStance(scope, weekThursday) {
  try {
    const { data, error } = await supabase
      .from('positioning_log')
      .select('*')
      .eq('scope', scope || 'default')
      .eq('week_thursday', weekThursday)
      .order('generated_at', { ascending: true })
      .limit(1)
    if (error || !data || !data.length) return null
    return data[0]
  } catch { return null }
}

// Append the stance to the immutable positioning log (best-effort, never blocks the analysis)
async function logPositioning(positioning, scope, weekThursday) {
  if (!positioning || !positioning.bias) return
  try {
    await supabase.from('positioning_log').insert({
      scope: scope || 'default',
      week_thursday: weekThursday || null,
      bias: positioning.bias,
      rationale: positioning.rationale || null,
      trigger_condition: positioning.trigger || null,
      action_summary: positioning.action_summary || null,
      exit_conditions: Array.isArray(positioning.exit_conditions) ? positioning.exit_conditions : null,
    })
  } catch { /* logging must never break the analysis */ }
}

// Legacy all-data analysis (kept for compatibility)
export async function runAIAnalysis(calls, scope, sales = []) {
  const market = await buildMarketContext().catch(() => 'Market data unavailable (load error).')
  const desk = await buildDeskContext(calls, sales).catch(() => 'Desk history unavailable (load error).')
  const learning = await buildLearningContext(scope).catch(() => '')
  const parsed = await callAnalysis(buildDataSummary(calls, false), market, desk, learning)
  const result = {
    signals: parsed.signals || [],
    analysis: parsed.analysis || null,
    brief: parsed.brief || '',
    positioning: parsed.positioning || null,
    trackRecord: (await buildTrackRecord(scope).catch(() => null))?.summary || null,
    generatedAt: new Date().toISOString(),
    callCount: calls.length,
  }
  await logPositioning(parsed.positioning, scope, null)
  localStorage.setItem(cacheKey(scope), JSON.stringify(result))
  return result
}

// ── Weekly analysis: the week just closed, plus this week's stance when the data is complete ──
export async function runWeeklyAnalysis(calls, scope, sales = [], onStatus = null) {
  const week = analysisWeekInfo()          // calls/sales/publications: the week just closed
  const stanceWeek = currentWeekInfo()     // the stance is for the week of today's Monday
  const market = await buildMarketContext().catch(() => 'Market data unavailable (load error).')
  const desk = await buildDeskContext(calls, sales).catch(() => 'Desk history unavailable (load error).')
  let learning = await buildLearningContext(scope).catch(() => '')
  try {
    const twEval = await evaluateTriggers(scope === 'global' ? 'global' : scope)
    const twText = triggerStatusText(twEval)
    if (twText) learning += '\n### TRIGGER-WATCH (computed, authoritative)\n' + twText
  } catch { /* trigger status is best-effort */ }
  const parsed = await callAnalysis(buildDataSummary(calls, true), market, desk, learning, onStatus)
  const result = {
    signals: parsed.signals || [],
    analysis: parsed.analysis || null,
    brief: parsed.brief || '',
    positioning: parsed.positioning || null,
    trackRecord: (await buildTrackRecord(scope).catch(() => null))?.summary || null,
    generatedAt: new Date().toISOString(),
    callCount: calls.length,
    weekThursday: week.thursdayStr,   // the week this analysis is about (calls, sales, prints)
    weekLabel: weekLabel(week),       // e.g. "Oct 19–23, 2026"
  }
  // Stance: pinned for this week already -> show it. Not yet -> take it now
  // only if the full data set is in; otherwise no stance, and say what is missing.
  const key = stanceWeek.thursdayStr
  result.stanceWeekThursday = key
  result.stanceWeekLabel = weekLabel(stanceWeek)
  const pinned = await getDefinitiveStance(scope, key)
  if (pinned) {
    result.positioning = {
      bias: pinned.bias,
      rationale: pinned.rationale,
      trigger: pinned.trigger_condition,
      action_summary: pinned.action_summary || null,
      exit_conditions: pinned.exit_conditions || null,
    }
    result.stanceLockedAt = pinned.generated_at
    result.stanceStatus = 'pinned'
  } else {
    let readiness = null
    try { readiness = await weeklyReadiness() } catch { readiness = null }
    const missing = readiness ? readiness.missing : ['data check unavailable']
    if (readiness && readiness.complete) {
      await logPositioning(parsed.positioning, scope, key)
      result.stanceLockedAt = new Date().toISOString()
      result.stanceStatus = 'pinned'
    } else {
      result.positioning = null
      result.stanceLockedAt = null
      result.stanceStatus = 'none'
      result.stanceMissing = missing
      result.stanceNote = `No stance for the week of ${weekLabel(stanceWeek)} — the stance is taken only when the full data set is in. Missing: ${missing.join(', ')}. Enter it and regenerate.`
    }
  }
  if (scope === 'global') {
    // Shared desk analysis: publish to the cloud for every user
    await saveAnalysisSnapshot(result).catch(() => {})
  }
  localStorage.setItem(cacheKey(scope), JSON.stringify(result))
  return result
}

// ── Brief backfill ──
// Produce the narrative brief from a snapshot that already has the written
// analysis but no brief (generated on a build before the field existed).
// Summarises ONLY what that week's analysis already says — it introduces no
// new numbers, so every figure keeps the provenance of the original run.
export async function generateBriefFromAnalysis(analysisObj, weekLabelText = '') {
  const a = analysisObj && analysisObj.analysis
  if (!a) return ''
  const body = [
    ['Price trends', a.priceTrends],
    ['Demand', a.demand],
    ['Competitors', a.competitors],
    ['Opportunities & risks', a.opportunities],
    ['Supply', a.supply],
  ].filter(([, v]) => v).map(([k, v]) => `## ${k}\n${v}`).join('\n\n')
  if (!body) return ''

  const system = `You are a senior fertilizer market analyst on a Brazilian trading desk. You will be given the written sections of a market analysis that has ALREADY been produced for one market week.

Write ONE paragraph of 3-5 sentences summarising that week in plain desk language: price level and direction, demand state, and the main risk ahead.

Hard rules:
- Use ONLY facts and figures present in the sections given. Introduce no new number, client, port or claim.
- Never invent a trend the sections do not state. Copy directional words (up/down, improved/worsened) as written.
- Plain language, no analyst padding. No preamble, no heading, no markdown.
- Respond with the paragraph text only.`

  try {
    const response = await fetchWithRetry('/api/analyze', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: 'claude-fable-5',
        max_tokens: 700,
        system,
        messages: [{ role: 'user', content: `Market week${weekLabelText ? `: ${weekLabelText}` : ''}\n\n${body}` }],
      }),
    }, 1)
    if (!response.ok) return ''
    const data = await response.json()
    if (data.error) return ''
    const text = (data.content || []).map(b => b.text || '').join('').trim()
    return text.replace(/^```[a-z]*\s*/i, '').replace(/```$/, '').trim()
  } catch { return '' }
}

export function getCachedAnalysis(scope) {
  try {
    const raw = localStorage.getItem(cacheKey(scope))
    return raw ? JSON.parse(raw) : null
  } catch { return null }
}

// Is the cached snapshot for the CURRENT week? (used to show "generate this week" state)
export function isCurrentWeekSnapshot(scope) {
  const cached = getCachedAnalysis(scope)
  if (!cached || !cached.weekThursday) return false
  return cached.weekThursday === analysisWeekInfo().thursdayStr
}

// Legacy auto-refresh check (no longer used for weekly snapshot flow)
export function shouldRefresh(calls, scope) {
  const cached = getCachedAnalysis(scope)
  if (!cached) return true
  if (cached.callCount !== calls.length) return true
  return false
}
