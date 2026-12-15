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
          <p className={styles.sub}>Is the stance making us money, and when should we follow it?</p>
        </div>
      </header>

      {error && <p className={styles.error}>{error}</p>}
      {loading && <p className={styles.none}>◌ Loading…</p>}

      {!loading && record && (
        <>
          {(() => {
            const n = s.baseline ? s.baseline.n : 0
            const rules = s.points ? [
              { name: 'always LONG', v: s.points.alwaysLong },
              { name: 'always SHORT', v: -s.points.alwaysLong },
              ...(s.naive && s.naive.n === n ? [{ name: 'follow last week', v: s.naive.points }] : []),
            ] : []
            const best = rules.length ? rules.reduce((x, y) => (y.v > x.v ? y : x)) : null
            const ahead = best && s.points.total > best.v
            const cur = record.current
            const judged = n >= 10
            return (
              <>
                <div style={{
                  background: 'var(--bg2)', border: '1px solid var(--border)', borderRadius: 12,
                  padding: '14px 18px', margin: '0 0 14px', fontSize: 15, lineHeight: 1.6, maxWidth: 900,
                }}>
                  {best ? <>
                    Stance <b style={{ color: ptsColor(s.points.total) }}>{pts(s.points.total)}</b> against <b>{pts(best.v)}</b> for the best simple rule ({best.name}).{' '}
                    <b style={{ color: !judged ? 'var(--text3)' : ahead ? 'var(--accent)' : 'var(--red)' }}>
                      {!judged ? `Too few weeks to judge yet (${n}).` : ahead ? 'The stance is ahead.' : 'The stance is behind. No edge yet.'}
                    </b>
                  </> : 'No graded weeks yet.'}
                  {cur && <>
                    {' '}This week:{' '}
                    {cur.range
                      ? <b style={{ color: '#d4a72c' }}>RANGE, low conviction. Don&apos;t lean on it.</b>
                      : <b style={{ color: 'var(--accent)' }}>TREND, follow it.</b>}
                  </>}
                </div>

                <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap' }}>
                  <Tile label="Stance" value={<span style={{ color: ptsColor(s.points?.total) }}>{pts(s.points?.total)}</span>}
                    sub={s.points ? `${n} calls · ${s.points.wins} won avg ${pts(s.points.avgWin)} · ${s.points.losses} lost avg ${pts(s.points.avgLoss)}` : 'no scored weeks'} />
                  <Tile label="Best simple rule" value={best ? <span style={{ color: ptsColor(best.v) }}>{pts(best.v)}</span> : '—'}
                    sub={best ? `${best.name} · ${rules.filter(r => r !== best).map(r => `${r.name} ${pts(r.v)}`).join(' · ')}` : 'no scored weeks'} />
                  <Tile label="Trend vs range weeks"
                    value={<><span style={{ color: ptsColor(s.regime.trend.total ? s.regime.trend.points : null) }}>{s.regime.trend.total ? pts(s.regime.trend.points) : '—'}</span>
                      <span style={{ color: 'var(--text3)' }}> / </span>
                      <span style={{ color: ptsColor(s.regime.range.total ? s.regime.range.points : null) }}>{s.regime.range.total ? pts(s.regime.range.points) : '—'}</span></>}
                    sub={`${s.regime.trend.total} trend weeks / ${s.regime.range.total} range weeks`} />
                </div>

                <details style={{ margin: '14px 0 4px' }}>
                  <summary style={{ cursor: 'pointer', fontSize: 12, color: 'var(--text3)', fontFamily: "'DM Mono', monospace" }}>How this is calculated</summary>
                  <div style={{ marginTop: 10 }}>
          <p style={{ fontSize: 12, lineHeight: 1.6, color: 'var(--text2)', margin: '0 0 12px', maxWidth: 900 }}>Points = the 2-week move in the direction of the call (LONG and the mid rises 9% = +9; SHORT and it rises 3.8% = −3.8; NEUTRAL = 0). Range week = the mid moved less than {RANGE_PCT}% over the 2 weeks before the stance, so the stance is low conviction ("no call"). Follow last week = LONG if the mid rose the week before, SHORT if it fell. Every stance, graded against what the market actually did (same-week composite CFR mid — Argus/Fertecon/Agrinvest as available, following 2 weeks, ±1.5% threshold; hover a mid to see which sources formed it). Avg sold = volume-weighted Amsul GR done price in the stance week; Sold vs mkt +2wks = that price minus the mid two weeks later, USD/t — positive means the desk sold above where the market went.</p>
                    <p style={{ fontSize: 12, lineHeight: 1.6, color: 'var(--text2)', margin: '0 0 12px', maxWidth: 900 }}>
                      Calls are weekly and each is judged over 2 weeks, so neighbouring calls overlap; read totals as a score, not as money banked.
                      {cur && <> Latest week ({fmtDate(cur.week)}): the mid moved {pts(cur.priorMovePct)}% over the last 2 weeks; under {RANGE_PCT}% is range.</>}
                      {s.regime.range.total > 0 && <> In range weeks the market stayed inside ±1.5% {s.regime.range.stayedInBand} of {s.regime.range.total} times.</>}
                    </p>
                    <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap' }}>
                      <Tile label="Overall hit rate" value={rate(s.overall)} sub={`${frac(s.overall)} scored · ${s.pending} pending${s.coinFlips ? ` · ${s.coinFlips} coin flip${s.coinFlips === 1 ? '' : 's'}` : ''}`} />
                      <Tile label="Always LONG hit rate" value={s.baseline ? `${s.baseline.alwaysLong}%` : '—'} sub={s.baseline ? `always SHORT ${s.baseline.alwaysShort}%` : 'no scored weeks'} />
                      <Tile label="Follow last week hit rate" value={s.naive ? `${Math.round(s.naive.correct / s.naive.n * 100)}%` : '—'} sub={s.naive ? `${s.naive.correct}/${s.naive.n}` : 'not enough history'} />
                      <Tile label="Trend / range hit rate" value={`${rate(s.regime.trend)} / ${rate(s.regime.range)}`} sub={`${frac(s.regime.trend)} · ${frac(s.regime.range)}`} />
                      <Tile label="LONG calls" value={rate(s.byBias.LONG)} sub={frac(s.byBias.LONG)} />
                      <Tile label="SHORT calls" value={rate(s.byBias.SHORT)} sub={frac(s.byBias.SHORT)} />
                      <Tile label="NEUTRAL calls" value={rate(s.byBias.NEUTRAL)} sub={frac(s.byBias.NEUTRAL)} />
                    </div>
                  </div>
                </details>
              </>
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
