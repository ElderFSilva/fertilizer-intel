import { useState, useEffect } from 'react'
import styles from './MarketData.module.css'
import { buildTrackRecord, verdictText, fmtUsd, RANGE_PCT, MIN_SEPARATE_CALLS } from '../../learningLoop.js'

// ── Track Record: did the stance beat a simple rule, and did we follow it? ──
// Outcomes are recomputed from the positioning log + published prices on every
// load — nothing stored, nothing editable, nothing to drift. The scoring rules
// are at the top of learningLoop.js.

const fmtDay = v => {
  if (!v) return '—'
  const d = new Date(v + 'T00:00:00')
  return isNaN(d.getTime()) ? v : d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
}
// The day the stance was taken, in Brazil time like the grading
const fmtTaken = v => {
  const d = new Date(v)
  return !v || isNaN(d.getTime()) ? '—' : d.toLocaleDateString('en-US', { timeZone: 'America/Sao_Paulo', weekday: 'short', month: 'short', day: 'numeric' })
}

const BIAS_COLOR = { LONG: 'var(--accent)', SHORT: 'var(--red)', NEUTRAL: '#d4a72c', COIN_FLIP: 'var(--text3)' }
const BIAS_LABEL = { COIN_FLIP: 'COIN FLIP' }
const BIAS_MEANING = { LONG: 'hold', SHORT: 'sell', NEUTRAL: 'flat market', COIN_FLIP: 'no call' }

function Tile({ label, value, sub }) {
  return (
    <div style={{
      background: 'var(--bg2)', border: '1px solid var(--border)', borderRadius: 12,
      padding: '14px 18px', flex: 1, minWidth: 150,
    }}>
      <div style={{ fontSize: 10, color: 'var(--text3)', fontFamily: "'DM Mono', monospace", textTransform: 'uppercase', letterSpacing: '0.06em' }}>{label}</div>
      <div style={{ fontSize: 26, fontFamily: 'Fraunces, serif', fontWeight: 600, marginTop: 4 }}>{value}</div>
      {sub && <div style={{ fontSize: 11, color: 'var(--text3)', fontFamily: "'DM Mono', monospace", marginTop: 2 }}>{sub}</div>}
    </div>
  )
}

const usdColor = v => v == null ? 'var(--text3)' : v > 0 ? 'var(--accent)' : v < 0 ? 'var(--red)' : 'var(--text2)'
const small = { color: 'var(--text3)', fontSize: 11 }

// ── Sales of the stance week (ruling 2026-10-22) ──
// Amsul GR deals (the benchmark is compacted CFR) dated inside the market
// week of the stance (Mon→Sun around its Thursday). Avg done price is
// volume-weighted. "Sold vs mkt +2wks" = avg done minus the composite mid two
// weeks later: positive = the desk sold above where the market went (good
// timing), negative = it would have fetched more by waiting.
const num = v => { if (v == null || v === '') return null; const n = parseFloat(String(v).replace(/[^0-9.\-]/g, '')); return isNaN(n) ? null : n }
const saleDate = s => String(s.dealDate || s.deal_date || s.date || s.created_at || '').slice(0, 10)
const shiftDays = (ymd, n) => { const d = new Date(ymd + 'T00:00:00'); d.setDate(d.getDate() + n); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}` }
function weekSales(sales, weekThu) {
  const from = shiftDays(weekThu, -3), to = shiftDays(weekThu, 3)
  const rows = (sales || []).filter(s => (s.product || '').trim().toLowerCase() === 'amsul gr' && num(s.donePrice) != null && num(s.volume) > 0)
    .filter(s => { const d = saleDate(s); return d >= from && d <= to })
  if (!rows.length) return null
  const vol = rows.reduce((a, s) => a + num(s.volume), 0)
  const avg = rows.reduce((a, s) => a + num(s.donePrice) * num(s.volume), 0) / vol
  return { avg, vol, deals: rows.length }
}
const fmtKt = v => v >= 1000 ? `${(v / 1000).toFixed(1)}kt` : `${Math.round(v)}t`

// Tonnes sold by what the stance said that week, against the mid 2 weeks later
function followStance(rows, sales) {
  const out = {}
  rows.forEach(r => {
    const ws = weekSales(sales, r.week)
    if (!ws || r.soldRef == null) return
    const o = (out[r.bias] = out[r.bias] || { vol: 0, usd: 0 })
    o.vol += ws.vol
    o.usd += (ws.avg - r.soldRef) * ws.vol
  })
  return out
}

export default function TrackRecord({ scope, sales = [], salesLabel = '' }) {
  const [record, setRecord] = useState(null)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    let active = true
    ;(async () => {
      setLoading(true)
      try {
        const r = await buildTrackRecord(scope)
        if (active) { setRecord(r); setError('') }
      } catch {
        if (active) setError('Could not load the track record.')
      }
      if (active) setLoading(false)
    })()
    return () => { active = false }
  }, [scope])

  const s = record?.summary

  return (
    <div className={styles.wrap}>
      <header className={styles.header}>
        <div>
          <h1 className={styles.title}>Track Record</h1>
          <p className={styles.sub}>Is the stance making us money, and when should we follow it?</p>
        </div>
      </header>

      {error && <p className={styles.error}>{error}</p>}
      {loading && <p className={styles.none}>◌ Loading…</p>}

      {!loading && record && (
        <>
          {(() => {
            const { score, regime } = s
            const latest = record.rows[0]
            const cur = record.current
            const sold = followStance(record.rows, sales)
            const soldLines = [
              ['SHORT', 'with the stance (SHORT weeks)'],
              ['LONG', 'against it (LONG weeks)'],
              ['NEUTRAL', 'in NEUTRAL weeks'],
            ].filter(([b]) => sold[b])
            return (
              <>
                <div style={{
                  background: 'var(--bg2)', border: '1px solid var(--border)', borderRadius: 12,
                  padding: '14px 18px', fontSize: 15, lineHeight: 1.6, maxWidth: 900,
                }}>
                  <b>{verdictText(score)}</b>
                  {latest && <>
                    <br />Latest stance, taken {fmtTaken(latest.takenAt)}:{' '}
                    <b style={{ color: BIAS_COLOR[latest.bias] }}>{BIAS_LABEL[latest.bias] || latest.bias}</b> ({BIAS_MEANING[latest.bias]}).
                    {cur && <> Price moved {cur.priorMovePct >= 0 ? '+' : '−'}{Math.abs(cur.priorMovePct).toFixed(1)}% in the 2 weeks to {fmtDay(cur.week)}: {cur.range ? 'sideways market' : 'trending market'}.</>}
                  </>}
                </div>

                <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap' }}>
                  <Tile label="Stance, average per call"
                    value={<span style={{ color: usdColor(score?.avg) }}>{fmtUsd(score?.avg)} $/t</span>}
                    sub={score ? `${score.n} calls · ${score.wins} gained, avg ${fmtUsd(score.avgWin)} · ${score.losses} lost, avg ${fmtUsd(score.avgLoss)}` : 'no graded calls'} />
                  <Tile label="Best simple rule, same weeks"
                    value={<span style={{ color: usdColor(score?.best.avg) }}>{fmtUsd(score?.best.avg)} $/t</span>}
                    sub={score ? score.rules.map(r => `${r.name} ${fmtUsd(r.avg)}`).join(' · ') : 'no graded calls'} />
                  <Tile label={`Did we follow it?${salesLabel ? ` · ${salesLabel}` : ''}`}
                    value={soldLines.length ? <div style={{ fontSize: 13, fontFamily: "'DM Mono', monospace", fontWeight: 400, lineHeight: 1.7 }}>
                      {soldLines.map(([b, text]) => (
                        <div key={b}><b>{fmtKt(sold[b].vol)}</b> {text}: <b style={{ color: usdColor(sold[b].usd) }}>{fmtUsd(sold[b].usd / sold[b].vol)} $/t</b></div>
                      ))}
                    </div> : '—'}
                    sub={soldLines.length ? 'our Amsul GR price minus the market 2 weeks later' : 'no Amsul GR sales to compare'} />
                </div>

                <details>
                  <summary style={{ cursor: 'pointer', fontSize: 12, color: 'var(--text3)', fontFamily: "'DM Mono', monospace" }}>How this is calculated</summary>
                  <ul style={{ fontSize: 12, lineHeight: 1.7, color: 'var(--text2)', margin: '10px 0 0', paddingLeft: 18, maxWidth: 900 }}>
                    <li>Only the first stance of each week counts.</li>
                    <li>Start price: the last one known when the stance was taken (average of Argus, Fertecon and Agrinvest, CFR Brazil). End price: exactly 2 weeks later. If that week has no price, the call is not counted.</li>
                    <li>LONG gains when the price rises, SHORT gains when it falls, NEUTRAL counts as 0.</li>
                    <li>Follow last week: LONG if the last known price was up on the week before, SHORT if it was down.</li>
                    <li>Calls are weekly but judged over 2 weeks, so neighbours overlap: {score ? score.n : 0} calls are worth about {score ? score.separate : 0} separate ones. The verdict waits for {MIN_SEPARATE_CALLS}. Read the averages as a score, not as money banked.</li>
                    <li>Trending or sideways: sideways means the price moved less than {RANGE_PCT}% in the 2 weeks before. The stance averaged {fmtUsd(regime.trend.avg)} $/t in {regime.trend.total} trending weeks and {fmtUsd(regime.range.avg)} $/t in {regime.range.total} sideways weeks.</li>
                    <li>We sold: volume-weighted Amsul GR price of deals dated Monday to Sunday of the stance week. The last column is that price minus the market price 2 weeks after that week; positive means we sold above where the market went.</li>
                    {s.noPrice > 0 && <li>{s.noPrice} call{s.noPrice === 1 ? '' : 's'} not counted: no price was published.</li>}
                  </ul>
                </details>
              </>
            )
          })()}

          <section className={styles.section}>
            <h2 className={styles.sectionTitle}>◧ Every call, newest first</h2>
            {record.rows.length === 0 ? (
              <p className={styles.none}>No stances logged yet — generate a weekly analysis to start the record.</p>
            ) : (
              <div className={styles.tableScroll}>
                <table className={styles.table}>
                  <thead>
                    <tr>
                      <th className={styles.th}>Stance taken</th>
                      <th className={styles.th}>Call</th>
                      <th className={styles.th}>Price then</th>
                      <th className={styles.th}>Price 2 weeks later</th>
                      <th className={styles.th}>Call gained / lost, $/t</th>
                      <th className={styles.th}>We sold that week{salesLabel ? ` · ${salesLabel}` : ''}</th>
                      <th className={styles.th}>Our price vs market 2 weeks later, $/t</th>
                    </tr>
                  </thead>
                  <tbody>
                    {record.rows.map(r => {
                      const ws = weekSales(sales, r.week)
                      const perf = ws && r.soldRef != null ? ws.avg - r.soldRef : null
                      const price = (v, week, src) => v != null
                        ? <span title={src}>{v.toFixed(0)} <span style={small}>{fmtDay(week)}</span></span>
                        : <span style={small}>{r.result === 'no_price' ? 'no price' : 'due'} {fmtDay(week)}</span>
                      return (
                      <tr key={r.week} className={styles.tr}>
                        <td className={styles.td} title={r.runs > 1 ? `first of ${r.runs} stances run for that week` : ''}>{fmtTaken(r.takenAt)}</td>
                        <td className={styles.td} style={{ color: BIAS_COLOR[r.bias] || 'var(--text)', fontWeight: 700 }}>{BIAS_LABEL[r.bias] || r.bias}</td>
                        <td className={styles.td}>{price(r.priceThen, r.startWeek, r.srcThen)}</td>
                        <td className={styles.td}>{price(r.priceAfter, r.endWeek, r.srcAfter)}</td>
                        <td className={styles.td} style={{ fontWeight: 700, color: usdColor(r.usd) }}>
                          {r.usd != null ? fmtUsd(r.usd) : <span style={{ ...small, fontWeight: 400 }}>{r.result === 'no_price' || r.result === 'coin_flip' ? 'not counted' : 'waiting'}</span>}
                        </td>
                        <td className={styles.td} title={ws ? `${ws.deals} deal${ws.deals === 1 ? '' : 's'}` : ''}>
                          {ws ? <>{fmtKt(ws.vol)} at {ws.avg.toFixed(1)}</> : '—'}
                        </td>
                        <td className={styles.td} style={{ fontWeight: 700, color: usdColor(perf) }}>
                          {perf != null ? fmtUsd(perf) : ws ? <span style={{ ...small, fontWeight: 400 }}>waiting</span> : '—'}
                        </td>
                      </tr>
                      )
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </>
      )}
    </div>
  )
}
