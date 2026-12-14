import { useState, useEffect } from 'react'
import styles from './MarketData.module.css'
import { buildTrackRecord, RANGE_PCT } from '../../learningLoop.js'

// ── Track Record: how right has the system's stance been? ──
// Outcomes are recomputed from the positioning log + Argus prices on every
// load — nothing stored, nothing editable, nothing to drift.

function fmtDate(v) {
  if (!v) return '—'
  const d = new Date(String(v).slice(0, 10) + 'T00:00:00')
  return isNaN(d.getTime()) ? v : d.toLocaleDateString('en-US', { year: '2-digit', month: 'short', day: 'numeric' })
}

const BIAS_COLOR = { LONG: 'var(--accent)', SHORT: 'var(--red)', NEUTRAL: '#d4a72c', COIN_FLIP: 'var(--text3)' }
const BIAS_LABEL = { COIN_FLIP: 'COIN FLIP' }
const RESULT_ICON = { correct: '✓', wrong: '✗', pending: '⏳', coin_flip: '○' }
const RESULT_LABEL = { coin_flip: 'not graded' }
const RESULT_COLOR = { correct: 'var(--accent)', wrong: 'var(--red)', pending: 'var(--text3)', coin_flip: 'var(--text3)' }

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

const rate = t => t.total ? `${Math.round(t.correct / t.total * 100)}%` : '—'
const pts = v => v == null ? '—' : `${v >= 0 ? '+' : ''}${v.toFixed(1)}`
const ptsColor = v => v == null ? 'var(--text3)' : v > 0 ? 'var(--accent)' : v < 0 ? 'var(--red)' : 'var(--text2)'
const frac = t => t.total ? `${t.correct}/${t.total}` : 'no data'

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
          <p className={styles.sub}>Points = the 2-week move in the direction of the call (LONG and the mid rises 9% = +9; SHORT and it rises 3.8% = −3.8; NEUTRAL = 0). Range week = the mid moved less than {RANGE_PCT}% over the 2 weeks before the stance, so the stance is low conviction ("no call"). Follow last week = LONG if the mid rose the week before, SHORT if it fell. Every stance, graded against what the market actually did (same-week composite CFR mid — Argus/Fertecon/Agrinvest as available, following 2 weeks, ±1.5% threshold; hover a mid to see which sources formed it). Avg sold = volume-weighted Amsul GR done price in the stance week; Sold vs mkt +2wks = that price minus the mid two weeks later, USD/t — positive means the desk sold above where the market went.</p>
        </div>
      </header>

      {error && <p className={styles.error}>{error}</p>}
      {loading && <p className={styles.none}>◌ Loading…</p>}

      {!loading && record && (
        <>
          {record.current && (
            <div style={{
              background: 'var(--bg2)', border: '1px solid var(--border)', borderRadius: 12, padding: '10px 16px',
              margin: '0 0 12px', fontSize: 13, color: 'var(--text2)',
            }}>
              <b>Latest week ({fmtDate(record.current.week)}):</b>{' '}
              {record.current.range
                ? <><b style={{ color: '#d4a72c' }}>RANGE, low conviction — no call.</b> The mid moved {pts(record.current.priorMovePct)}% over the last 2 weeks (less than {RANGE_PCT}%). Lean less on the stance this week.</>
                : <><b style={{ color: 'var(--accent)' }}>TREND.</b> The mid moved {pts(record.current.priorMovePct)}% over the last 2 weeks ({RANGE_PCT}% or more). The stance is a real call this week.</>}
            </div>
          )}

          <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', marginBottom: 12 }}>
            <Tile label="Stance points (total)" value={<span style={{ color: ptsColor(s.points?.total) }}>{pts(s.points?.total)}</span>}
              sub={s.points ? `${s.points.wins} wins avg ${pts(s.points.avgWin)} · ${s.points.losses} losses avg ${pts(s.points.avgLoss)}` : 'no scored weeks'} />
            <Tile label="Trend weeks (real calls)" value={<span style={{ color: ptsColor(s.regime.trend.total ? s.regime.trend.points : null) }}>{s.regime.trend.total ? pts(s.regime.trend.points) : '—'}</span>}
              sub={s.regime.trend.total ? `${frac(s.regime.trend)} right (${rate(s.regime.trend)})` : 'no trend weeks yet'} />
            <Tile label="Range weeks (no call)" value={<span style={{ color: ptsColor(s.regime.range.total ? s.regime.range.points : null) }}>{s.regime.range.total ? pts(s.regime.range.points) : '—'}</span>}
              sub={s.regime.range.total ? `stance ${frac(s.regime.range)} right · market stayed in ±1.5% in ${s.regime.range.stayedInBand}/${s.regime.range.total}` : 'no range weeks yet'} />
            <Tile label="Follow last week (naive)" value={<span style={{ color: ptsColor(s.naive?.points) }}>{pts(s.naive?.points)}</span>}
              sub={s.naive ? `${s.naive.correct}/${s.naive.n} right · stance ${pts(s.naive.stancePoints)} on the same ${s.naive.n} weeks` : 'not enough price history'} />
            <Tile label="Always LONG (naive)" value={<span style={{ color: ptsColor(s.points?.alwaysLong) }}>{pts(s.points?.alwaysLong)}</span>}
              sub={s.baseline ? `${s.baseline.alwaysLong}% right · always SHORT ${pts(s.points ? -s.points.alwaysLong : null)}, ${s.baseline.alwaysShort}% right` : 'no scored weeks'} />
          </div>

          <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap' }}>
            <Tile label="Overall hit rate" value={rate(s.overall)} sub={`${frac(s.overall)} scored · ${s.pending} pending${s.coinFlips ? ` · ${s.coinFlips} coin flip${s.coinFlips === 1 ? '' : 's'}` : ''}`} />
            <Tile label="LONG calls" value={rate(s.byBias.LONG)} sub={frac(s.byBias.LONG)} />
            <Tile label="SHORT calls" value={rate(s.byBias.SHORT)} sub={frac(s.byBias.SHORT)} />
            <Tile label="NEUTRAL calls" value={rate(s.byBias.NEUTRAL)} sub={frac(s.byBias.NEUTRAL)} />
          </div>

          {s.points && (() => {
            const n = s.baseline.n
            const bars = [{ name: 'always LONG', v: s.points.alwaysLong }, { name: 'always SHORT', v: -s.points.alwaysLong }]
            if (s.naive && s.naive.n === n) bars.push({ name: 'follow last week', v: s.naive.points })
            const best = bars.reduce((a, b) => (b.v > a.v ? b : a))
            const edge = s.points.total - best.v
            const verdict = n < 10 ? `Too few weeks to judge (${n}). The bar to beat is ${pts(best.v)} points (${best.name}).`
              : edge > 0 ? `The stance beats the best simple rule (${best.name}, ${pts(best.v)}) by ${edge.toFixed(1)} points. It is adding something.`
              : `The stance is ${(-edge).toFixed(1)} points BEHIND just ${best.name} (${pts(best.v)}). No edge yet.`
            const color = n < 10 ? 'var(--text3)' : edge > 0 ? 'var(--accent)' : 'var(--red)'
            return (
              <p style={{ fontSize: 13, lineHeight: 1.6, color: 'var(--text2)', margin: '14px 0 4px', maxWidth: 900 }}>
                Over the {n} graded weeks the stance made <b style={{ color: ptsColor(s.points.total) }}>{pts(s.points.total)} points</b> while being right {s.overall.correct} times ({rate(s.overall)}).
                {' '}In trend weeks it made <b>{pts(s.regime.trend.points)}</b>, in range weeks <b>{pts(s.regime.range.points)}</b>.
                {' '}<b style={{ color }}>{verdict}</b>
                {' '}<span style={{ color: 'var(--text3)' }}>(Calls are weekly and each is judged over 2 weeks, so neighbouring calls overlap; read totals as a score, not as money banked.)</span>
              </p>
            )
          })()}

          <section className={styles.section}>
            <h2 className={styles.sectionTitle}>◧ Stance History</h2>
            {record.rows.length === 0 ? (
              <p className={styles.none}>No stances logged yet — generate a weekly analysis to start the record.</p>
            ) : (
              <div className={styles.tableScroll}>
                <table className={styles.table}>
                  <thead>
                    <tr>
                      <th className={styles.th}>Week</th>
                      <th className={styles.th}>Call</th>
                      <th className={styles.th}>Mid then</th>
                      <th className={styles.th}>Mid +2wks</th>
                      <th className={styles.th}>Move</th>
                      <th className={styles.th}>Result</th>
                      <th className={styles.th}>Points</th>
                      <th className={styles.th}>Running total</th>
                      <th className={styles.th}>Market</th>
                      <th className={styles.th}>Follow last week</th>
                      <th className={styles.th}>Avg sold (Amsul GR){salesLabel ? ` · ${salesLabel}` : ''}</th>
                      <th className={styles.th}>Sold vs mkt +2wks{salesLabel ? ` · ${salesLabel}` : ''}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {record.rows.map((r, i) => {
                      const ws = weekSales(sales, r.week)
                      const perf = ws && r.priceAfter != null ? ws.avg - r.priceAfter : null
                      return (
                      <tr key={i} className={styles.tr}>
                        <td className={styles.td}>{fmtDate(r.week)}</td>
                        <td className={styles.td} style={{ color: BIAS_COLOR[r.bias] || 'var(--text)', fontWeight: 700 }}>{BIAS_LABEL[r.bias] || r.bias}</td>
                        <td className={styles.td} title={r.srcThen || ''}>{r.priceThen != null ? r.priceThen.toFixed(0) : '—'}</td>
                        <td className={styles.td} title={r.srcAfter || ''}>{r.priceAfter != null ? r.priceAfter.toFixed(0) : '—'}</td>
                        <td className={styles.td}>{r.changePct != null ? `${r.changePct >= 0 ? '+' : ''}${r.changePct.toFixed(1)}%` : '—'}</td>
                        <td className={styles.td} style={{ color: RESULT_COLOR[r.result] }}>{RESULT_ICON[r.result]} {RESULT_LABEL[r.result] || r.result}</td>
                        <td className={styles.td} style={{ fontWeight: 700, color: ptsColor(r.points) }}>{pts(r.points)}</td>
                        <td className={styles.td} style={{ color: ptsColor(r.runningPoints) }}>{pts(r.runningPoints)}</td>
                        <td className={styles.td} title={r.priorMovePct != null ? `mid moved ${pts(r.priorMovePct)}% over the 2 weeks before the stance` : 'not enough price history'}
                          style={{ color: r.range ? '#d4a72c' : r.range === false ? 'var(--text2)' : 'var(--text3)' }}>
                          {r.range ? 'Range · no call' : r.range === false ? 'Trend' : '—'}
                        </td>
                        <td className={styles.td} title={r.naiveResult ? `${r.naiveResult}` : ''}>
                          {r.naiveBias ? <><span style={{ color: BIAS_COLOR[r.naiveBias] }}>{r.naiveBias}</span>{r.naivePoints != null && <span style={{ color: ptsColor(r.naivePoints) }}> {pts(r.naivePoints)}</span>}</> : '—'}
                        </td>
                        <td className={styles.td} title={ws ? `${ws.deals} deal${ws.deals === 1 ? '' : 's'}, ${Math.round(ws.vol).toLocaleString('en-US')} t` : 'no Amsul GR sales that week'}>
                          {ws ? <>{ws.avg.toFixed(1)} <span style={{ color: 'var(--text3)', fontSize: 11 }}>· {fmtKt(ws.vol)}</span></> : '—'}
                        </td>
                        <td className={styles.td} style={{ fontWeight: 700, color: perf == null ? 'var(--text3)' : perf >= 0 ? 'var(--accent)' : 'var(--red)' }} title={perf != null ? `avg done ${ws.avg.toFixed(1)} vs mid +2wks ${r.priceAfter.toFixed(1)}` : ws ? 'mid +2wks not published yet' : ''}>
                          {perf != null ? `${perf >= 0 ? '+' : ''}${perf.toFixed(1)}` : ws ? '⏳' : '—'}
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
