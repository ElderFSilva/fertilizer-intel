import { useState, useEffect, useMemo, Fragment } from 'react'
import styles from './Ops.module.css'
import Suggest from './Suggest.jsx'
import OpsUnallocated from './OpsUnallocated.jsx'
import { opsCreateShipment, opsErrorText, isTBN, num, fmtN, fmtT, laycanOptions, byLaycan, laycanYear } from '../../cloudOps.js'

const EMPTY = { vessel: '', laycan: '' }
const YEAR_KEY = 'fertintel.ops.shipmentsYear'
const savedYear = () => { try { return localStorage.getItem(YEAR_KEY) || '' } catch { return '' } }

// Past vessels (2025) live in ops_volume_history, one row per Cargo Breakdown
// line. They are listed here as closed shipments, read only: a click opens their
// lines in place. They have no sales behind them, so they never reach payments,
// demurrage, invoices or the trading side.
function historyShipments(history) {
  const m = new Map()
  ;(history || []).forEach(h => {
    const id = `hist:${h.vessel}|${h.laycan}`
    if (!m.has(id)) m.set(id, { id, vessel: h.vessel, laycan: h.laycan, status: 'closed', history: true, created_at: '', lines: [] })
    m.get(id).lines.push(h)
  })
  m.forEach(s => s.lines.sort((a, b) => String(a.source_file).localeCompare(String(b.source_file)) || a.source_row - b.source_row))
  return [...m.values()]
}

// A shipment is a vessel. It is created with the vessel name (or the TBN name)
// and a laycan month; sales are then allocated to it.
export default function OpsShipments({ shipments: liveShipments, rowsByShipment, unallocated, history, onOpen, onChanged, allocProps, suggest, readOnly = false }) {
  const shipments = useMemo(() => [...liveShipments, ...historyShipments(history)], [liveShipments, history])
  const [expanded, setExpanded] = useState('')
  const [showNew, setShowNew] = useState(false)
  const [form, setForm] = useState(EMPTY)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [fVessel, setFVessel] = useState('')
  const [fLaycan, setFLaycan] = useState('')
  const [year, setYear] = useState(savedYear) // '' = all years

  // Years come from the shipments' laycans, newest first. A shipment whose
  // laycan is not a month shows only under "All".
  const yearCounts = {}
  shipments.forEach(s => { const y = laycanYear(s.laycan); if (y) yearCounts[y] = (yearCounts[y] || 0) + 1 })
  const years = Object.keys(yearCounts).sort((a, b) => b - a)
  // A remembered year that no longer has shipments falls back to All
  const fYear = years.includes(year) ? year : ''
  const inYear = s => !fYear || String(laycanYear(s.laycan)) === fYear
  const yearShipments = shipments.filter(inYear)

  function pickYear(y) {
    setYear(y)
    try { y ? localStorage.setItem(YEAR_KEY, y) : localStorage.removeItem(YEAR_KEY) } catch { /* private mode */ }
  }

  // The summary cards follow the year (unallocated sales have no vessel yet, so they stay all)
  const open = yearShipments.filter(s => s.status !== 'closed')
  const totals = id => {
    const past = shipments.find(s => s.id === id && s.history)
    if (past) {
      const ls = past.lines
      return {
        n: ls.length,
        tons: ls.reduce((a, l) => a + num(l.final_qty), 0),
        usd: ls.reduce((a, l) => a + num(l.final_qty) * num(l.price), 0),
        ports: [...new Set(ls.map(l => l.port).filter(Boolean))].join(' · '),
        loads: [...new Set(ls.map(l => l.load_port).filter(Boolean))].join(' · '),
      }
    }
    const rows = rowsByShipment[id] || []
    return {
      n: rows.length,
      tons: rows.reduce((a, r) => a + r.tons, 0),
      usd: rows.reduce((a, r) => a + r.total, 0),
      ports: [...new Set(rows.map(r => r.port).filter(Boolean))].join(' · '),
      loads: [...new Set(rows.map(r => r.loadPort).filter(Boolean))].join(' · '),
    }
  }
  const allocatedOpenTons = open.reduce((a, s) => a + totals(s.id).tons, 0)
  const unallocTons = unallocated.reduce((a, s) => a + num(s.volume), 0)

  // By laycan month, the most recent on top
  const sorted = [...yearShipments].sort(byLaycan)

  // The vessel and laycan lists only offer what is in the chosen year
  const vesselNames = [...new Set(yearShipments.map(s => s.vessel).filter(Boolean))].sort((a, b) => a.localeCompare(b))
  const laycans = [...new Set(sorted.map(s => s.laycan).filter(Boolean))]
  // Drop a vessel/laycan filter that is not in the newly chosen year
  useEffect(() => {
    if (fVessel && !vesselNames.includes(fVessel)) setFVessel('')
    if (fLaycan && !laycans.includes(fLaycan)) setFLaycan('')
  }, [fYear]) // eslint-disable-line react-hooks/exhaustive-deps
  const yr = fYear ? ` · ${fYear}` : ''
  const shown = sorted.filter(s => (!fVessel || s.vessel === fVessel) && (!fLaycan || s.laycan === fLaycan))

  async function create() {
    if (!form.vessel.trim()) { setError('Vessel name is required — type the TBN name if not nominated (e.g. TBN December).'); return }
    if (!form.laycan) { setError('Choose the laycan month.'); return }
    setBusy(true)
    try {
      const sh = await opsCreateShipment(form)
      setForm(EMPTY); setShowNew(false); setError('')
      await onChanged()
      onOpen(sh.id)
    } catch (e) {
      setError(opsErrorText(e, 'Could not create the shipment.'))
    }
    setBusy(false)
  }

  const set = (k, v) => setForm(f => ({ ...f, [k]: v }))

  return (
    <div className={styles.wrap}>
      <header className={styles.header}>
        <div>
          <h1 className={styles.title}>Operations</h1>
          <p className={styles.sub}>Shipments by vessel · sales allocated by ops · the trader's sale is never edited here</p>
        </div>
        <div className={styles.headerRight}>
          {years.length > 0 && (
            <div className={styles.yearSwitch} role="group" aria-label="Laycan year">
              {['', ...years].map(y => (
                <button
                  key={y || 'all'}
                  className={`${styles.yearBtn} ${fYear === y ? styles.yearOn : ''}`}
                  aria-pressed={fYear === y}
                  title={y ? `Shipments with a ${y} laycan` : 'Shipments of every year'}
                  onClick={() => pickYear(y)}
                >
                  {y || 'All years'}{y && <span className={styles.yearCount}>{yearCounts[y]}</span>}
                </button>
              ))}
            </div>
          )}
          {!readOnly && <button className={styles.btn} onClick={() => { setShowNew(v => !v); setError('') }}>{showNew ? 'Cancel' : '+ New shipment'}</button>}
        </div>
      </header>

      {showNew && (
        <div className={styles.card}>
          <div className={styles.grid3}>
            <div className={styles.field}>
              <label className={styles.label}>Vessel name *</label>
              <Suggest options={suggest?.vessel} className={styles.input} placeholder="e.g. MV COTINGA or TBN December" value={form.vessel} onChange={v => set('vessel', v)} autoFocus />
            </div>
            <div className={styles.field}>
              <label className={styles.label}>Laycan *</label>
              <select className={styles.select} value={form.laycan} onChange={e => set('laycan', e.target.value)}>
                <option value="">Choose month…</option>
                {laycanOptions().map(m => <option key={m} value={m}>{m}</option>)}
              </select>
            </div>
          </div>
          <div className={styles.formRow}>
            <button className={styles.btn} onClick={create} disabled={busy}>{busy ? 'Saving…' : 'Create shipment'}</button>
            {error && <span className={styles.error}>{error}</span>}
          </div>
        </div>
      )}

      <div className={styles.statsGrid}>
        <div className={styles.statCard}>
          <div className={styles.statNum}>{open.length}</div>
          <div className={styles.statLbl}>Open shipments{yr}</div>
        </div>
        <div className={styles.statCard}>
          <div className={`${styles.statNum} ${unallocated.length ? styles.statAmber : ''}`}>{unallocated.length}</div>
          <div className={styles.statLbl}>Unallocated sales · {fmtT(unallocTons)} t</div>
        </div>
        <div className={styles.statCard}>
          <div className={styles.statNum}>{fmtT(allocatedOpenTons)} t</div>
          <div className={styles.statLbl}>Allocated · open shipments{yr}</div>
        </div>
        <div className={styles.statCard}>
          <div className={styles.statNum}>{open.filter(s => isTBN(s.vessel)).length}</div>
          <div className={styles.statLbl}>Vessels still TBN{yr}</div>
        </div>
      </div>

      <section className={styles.section}>
        <h2 className={styles.sectionTitle}>
          <span>Shipments{yr}</span>
          {yearShipments.length > 0 && (
            <span className={styles.filters}>
              <select className={`${styles.select} ${styles.filterSelect}`} value={fVessel} onChange={e => setFVessel(e.target.value)}>
                <option value="">All vessels</option>
                {vesselNames.map(v => <option key={v} value={v}>{v}</option>)}
              </select>
              <select className={`${styles.select} ${styles.filterSelect}`} value={fLaycan} onChange={e => setFLaycan(e.target.value)}>
                <option value="">All laycans</option>
                {laycans.map(l => <option key={l} value={l}>{l}</option>)}
              </select>
              {(fVessel || fLaycan) && <button className={styles.small} onClick={() => { setFVessel(''); setFLaycan('') }}>Clear</button>}
            </span>
          )}
        </h2>
        {shipments.length > 0 && sorted.length === 0 ? (
          <p className={styles.none}>No shipment with a {fYear} laycan.</p>
        ) : sorted.length === 0 ? (
          <p className={styles.none}>No shipments yet. Create one with "+ New shipment", or tick sales below and allocate them to a new vessel.</p>
        ) : shown.length === 0 ? (
          <p className={styles.none}>No shipment matches the filter.</p>
        ) : (
          <div className={styles.tableWrap}>
            <table className={styles.table}>
              <thead>
                <tr>
                  <th className={styles.th}>Vessel</th>
                  <th className={styles.th}>Laycan</th>
                  <th className={styles.th}>Load</th>
                  <th className={styles.th}>Discharge</th>
                  <th className={`${styles.th} ${styles.r}`}>Lots</th>
                  <th className={`${styles.th} ${styles.r}`}>Tons</th>
                  <th className={`${styles.th} ${styles.r}`}>USD</th>
                  <th className={styles.th}>Status</th>
                  <th className={styles.th}></th>
                </tr>
              </thead>
              <tbody>
                {shown.map(s => {
                  const t = totals(s.id)
                  const open = () => (s.history ? setExpanded(x => (x === s.id ? '' : s.id)) : onOpen(s.id))
                  return (
                    <Fragment key={s.id}>
                    <tr className={`${styles.tr} ${styles.trClick}`} onClick={open}>
                      <td className={`${styles.td} ${styles.ref}`}>{s.vessel}{isTBN(s.vessel) && <span className={`${styles.pill} ${styles.pillTbn}`}>TBN</span>}</td>
                      <td className={styles.td}>{s.laycan || '—'}</td>
                      <td className={styles.td}>{t.loads || '—'}</td>
                      <td className={styles.td}>{t.ports || '—'}</td>
                      <td className={`${styles.td} ${styles.r}`}>{t.n}</td>
                      <td className={`${styles.td} ${styles.r}`}>{fmtT(t.tons)}</td>
                      <td className={`${styles.td} ${styles.r}`}>{fmtN(t.usd)}</td>
                      <td className={styles.td}><span className={`${styles.pill} ${s.status === 'closed' ? styles.pillClosed : styles.pillOpen}`}>{s.status}</span>{s.history && <span className={`${styles.pill} ${styles.pillClosed}`} style={{ marginLeft: 6 }} title="Loaded from the Cargo Breakdown workbook, read only">record</span>}</td>
                      <td className={styles.td}><button className={styles.small} onClick={e => { e.stopPropagation(); open() }}>{s.history && expanded === s.id ? 'Close' : 'Open'}</button></td>
                    </tr>
                    {s.history && expanded === s.id && (
                      <tr className={styles.tr}>
                        <td className={styles.td} colSpan={9}>
                          <table className={styles.table}>
                            <thead>
                              <tr>
                                <th className={styles.th}>Client</th>
                                <th className={styles.th}>LG ref</th>
                                <th className={styles.th}>Load</th>
                                <th className={styles.th}>Discharge</th>
                                <th className={styles.th}>Product</th>
                                <th className={`${styles.th} ${styles.r}`}>Tons</th>
                                <th className={`${styles.th} ${styles.r}`}>USD/t</th>
                                <th className={`${styles.th} ${styles.r}`}>USD</th>
                              </tr>
                            </thead>
                            <tbody>
                              {s.lines.map(l => (
                                <tr key={l.id} className={styles.tr}>
                                  <td className={styles.td}>{l.client}</td>
                                  <td className={`${styles.td} ${styles.ref}`}>{l.lg_ref || '—'}</td>
                                  <td className={styles.td}>{l.load_port || '—'}</td>
                                  <td className={styles.td}>{l.port || '—'}</td>
                                  <td className={styles.td}>{l.product}</td>
                                  <td className={`${styles.td} ${styles.r}`}>{fmtT(num(l.final_qty))}</td>
                                  <td className={`${styles.td} ${styles.r}`}>{num(l.price) ? fmtN(num(l.price)) : '—'}</td>
                                  <td className={`${styles.td} ${styles.r}`}>{num(l.price) ? fmtN(num(l.final_qty) * num(l.price)) : '—'}</td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                          <p className={styles.none}>Record from the Cargo Breakdown workbook ({s.lines[0].source_file}), read only. Not in payments, demurrage or invoices.</p>
                        </td>
                      </tr>
                    )}
                    </Fragment>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <OpsUnallocated {...allocProps} />
    </div>
  )
}
