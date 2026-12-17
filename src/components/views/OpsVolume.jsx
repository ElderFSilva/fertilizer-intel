import { useState, useMemo } from 'react'
import styles from './Ops.module.css'
import { fmtN } from '../../cloudOps.js'
import { DIMENSIONS, dimLabel, volumeLines, monthsIn, yearsIn, yearOf, monthLabel, filterLines, choices, groupLines, totals, exportVolumeXlsx, NOT_ON_VESSEL } from '../../opsVolume.js'

// Volume report: total volume sold, and by client, product, port, vessel, laycan
// month, year or trader, on screen and as an Excel download. Read only, so traders
// use it exactly as admin and ops do. The rules behind the figures are in opsVolume.js.
// Layout: year switch (as on Shipments) → headline cards → one row of filters →
// "view by" tabs → one table with a share bar per row. On screen tonnes are whole;
// the Excel keeps 3 decimals.

const p2 = n => (Number(n) || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const pct = x => `${(x * 100).toFixed(1)}%`
const usdM = n => (Math.abs(n) >= 1e6 ? `$${(n / 1e6).toFixed(1)}M` : `$${fmtN(n)}`)
const EMPTY = { from: '', to: '', status: '', client: '', product: '', port: '', vessel: '', trader: '' }
const YEAR_KEY = 'fertintel.ops.volumeYear'
const savedYear = () => { try { return localStorage.getItem(YEAR_KEY) || '' } catch { return '' } }

export default function OpsVolume({ shipments, rowsByShipment, unallocated, history, traderNames }) {
  const [year, setYear] = useState(savedYear)
  const [f, setF] = useState(EMPTY)
  const [dim1, setDim1] = useState('client')
  const [dim2, setDim2] = useState('')
  const [family, setFamily] = useState(false)
  const [withUnallocated, setWithUnallocated] = useState(false)
  const [more, setMore] = useState(false)
  const set = patch => setF(x => ({ ...x, ...patch }))

  const all = useMemo(() => volumeLines({ shipments, rowsByShipment, unallocated, history, traderNames }), [shipments, rowsByShipment, unallocated, history, traderNames])
  const onVessels = all.filter(l => withUnallocated || l.onVessel)
  const years = yearsIn(onVessels)
  const fYear = years.map(String).includes(String(year)) ? String(year) : ''
  const inYear = onVessels.filter(l => !fYear || String(yearOf(l.month)) === fYear)
  const months = monthsIn(inYear)

  const filt = { ...f, year: fYear, withUnallocated, family }
  const lines = filterLines(all, filt)
  const top = totals(lines)
  const partial = f.from !== '' || f.to !== ''
  // the same filters one year earlier, for the comparison on the first card
  const prev = fYear && !partial && years.includes(+fYear - 1) ? totals(filterLines(all, { ...filt, year: +fYear - 1, vessel: '' })) : null
  const change = prev && prev.tons ? (top.tons - prev.tons) / prev.tons : null

  const grid = dim1 !== 'total' && dim2 && dim2 !== dim1
  const g = useMemo(() => groupLines(lines, dim1, grid ? dim2 : '', family), [lines, dim1, dim2, grid, family])
  const maxTons = Math.max(...g.rows.map(r => r.tons), 1)
  const maxCell = Math.max(1, ...g.rows.flatMap(r => Object.values(r.cells || {})))
  const showOrig = g.rows.some(r => Math.abs(r.tons - r.soldTons) > 0.5)
  const clientsCount = new Set(lines.filter(l => !l.unsold).map(l => l.client.trim().toLowerCase())).size
  const vesselsCount = new Set(lines.filter(l => l.onVessel).map(l => l.vessel)).size

  const sold = inYear.filter(l => !l.unsold)
  const opts = {
    client: choices(sold, 'client'),
    product: choices(inYear, 'product', family),
    port: choices(inYear, 'port'),
    trader: choices(sold, 'trader').filter(o => o.label !== '—'),
    vessel: [...new Set(inYear.map(l => l.vessel))],
  }
  const filtering = Object.keys(EMPTY).some(k => f[k] !== '')

  function pickYear(y) {
    setYear(y); set({ from: '', to: '', vessel: '' })
    try { y ? localStorage.setItem(YEAR_KEY, y) : localStorage.removeItem(YEAR_KEY) } catch { /* private mode */ }
  }

  function describe() {
    const bits = [fYear ? `laycan ${fYear}` : 'all years']
    if (partial) bits.push(`${f.from !== '' ? monthLabel(+f.from) : '…'} to ${f.to !== '' ? monthLabel(+f.to) : '…'}`)
    if (f.status) bits.push(`${f.status} vessels`)
    ;['client', 'product', 'port', 'trader'].forEach(d => { if (f[d]) bits.push(`${dimLabel(d).toLowerCase()} ${opts[d].find(o => o.key === f[d])?.label || f[d]}`) })
    if (f.vessel) bits.push(`vessel ${f.vessel}`)
    if (withUnallocated) bits.push('incl. sales not yet on a vessel')
    return bits.join(' · ')
  }

  const sel = (key, label, list) => (
    <select className={`${styles.select} ${styles.volSelect} ${f[key] !== '' ? styles.volSelectOn : ''}`} value={f[key]} onChange={e => set({ [key]: e.target.value })}>
      <option value="">{label}</option>
      {list.map(o => (typeof o === 'string' ? <option key={o} value={o}>{o}</option> : <option key={o.key} value={o.key}>{o.label}</option>))}
    </select>
  )

  const tabs = [{ id: 'total', label: 'Total' }, ...DIMENSIONS]
  const plural = n => `${n} ${dimLabel(dim1).toLowerCase()}${n === 1 ? '' : /s$/.test(dimLabel(dim1)) ? 'es' : 's'}`

  return (
    <div className={styles.wrap}>
      <header className={styles.header}>
        <div>
          <h1 className={styles.title}>Volume report</h1>
          <p className={styles.sub}>Tonnes sold by laycan month of the vessel · final quantities, as in the Cargo Breakdown</p>
        </div>
        <div className={styles.headerRight}>
          {years.length > 0 && (
            <div className={styles.yearSwitch} role="group" aria-label="Laycan year">
              {['', ...years.map(String)].map(y => (
                <button key={y || 'all'} className={`${styles.yearBtn} ${fYear === y ? styles.yearOn : ''}`} aria-pressed={fYear === y} onClick={() => pickYear(y)}>
                  {y || 'All years'}
                </button>
              ))}
            </div>
          )}
          <button className={styles.btn} disabled={!lines.length} onClick={() => exportVolumeXlsx(lines, { dim1, dim2: grid ? dim2 : '', family }, describe())}>↓ Excel</button>
        </div>
      </header>

      <div className={styles.statsGrid}>
        <div className={styles.statCard}>
          <div className={styles.statNum}>{fmtN(top.tons)} <span className={styles.volUnit}>t</span></div>
          <div className={styles.statLbl}>
            Volume sold{fYear ? ` ${fYear}` : ''}
            {change != null && <span className={change >= 0 ? styles.volUp : styles.volDown}> · {change >= 0 ? '+' : ''}{pct(change)} vs {+fYear - 1}</span>}
          </div>
        </div>
        <div className={styles.statCard}>
          <div className={styles.statNum}>{usdM(top.value)}</div>
          <div className={styles.statLbl}>Value · avg {top.avgPrice ? `$${p2(top.avgPrice)}` : '—'}/t</div>
        </div>
        <div className={styles.statCard}>
          <div className={styles.statNum}>{clientsCount}</div>
          <div className={styles.statLbl}>Clients · {top.lots} lot{top.lots !== 1 ? 's' : ''}</div>
        </div>
        <div className={styles.statCard}>
          <div className={styles.statNum}>{vesselsCount}</div>
          <div className={styles.statLbl}>Vessels{top.unsoldTons > 0 && <span className={styles.statAmber}> · {fmtN(top.unsoldTons)} t unsold</span>}</div>
        </div>
      </div>

      <div className={styles.volFilterBox}>
        <div className={styles.volFilters}>
          {sel('client', 'All clients', opts.client)}
          {sel('product', family ? 'All product families' : 'All products', opts.product)}
          {sel('port', 'All discharge ports', opts.port)}
          {sel('trader', 'All traders', opts.trader)}
          <button className={`${styles.small} ${more ? styles.volMoreOn : ''}`} onClick={() => setMore(v => !v)}>{more ? '− Fewer filters' : '+ More filters'}</button>
          {filtering && <button className={styles.small} onClick={() => setF(EMPTY)}>Clear filters</button>}
        </div>
        {more && (
          <div className={styles.volFilters}>
            <select className={`${styles.select} ${styles.volSelect} ${f.from !== '' ? styles.volSelectOn : ''}`} value={f.from} onChange={e => set({ from: e.target.value })}>
              <option value="">From the first month</option>
              {months.map(m => <option key={m} value={m}>From {monthLabel(m)}</option>)}
            </select>
            <select className={`${styles.select} ${styles.volSelect} ${f.to !== '' ? styles.volSelectOn : ''}`} value={f.to} onChange={e => set({ to: e.target.value })}>
              <option value="">To the last month</option>
              {months.map(m => <option key={m} value={m}>To {monthLabel(m)}</option>)}
            </select>
            {sel('vessel', 'All vessels', opts.vessel)}
            {sel('status', 'Open and closed vessels', [{ key: 'open', label: 'Open vessels' }, { key: 'closed', label: 'Closed vessels' }])}
            <label className={styles.volCheck}>
              <input type="checkbox" className={styles.chk} checked={family} onChange={e => { setFamily(e.target.checked); set({ product: '' }) }} />
              Products by family
            </label>
            <label className={styles.volCheck}>
              <input type="checkbox" className={styles.chk} checked={withUnallocated} onChange={e => { setWithUnallocated(e.target.checked); set({ vessel: '' }) }} />
              Include sales not yet on a vessel
            </label>
          </div>
        )}
      </div>

      <section className={styles.section}>
        <div className={styles.volTabsRow}>
          <div className={styles.volTabs} role="tablist" aria-label="View by">
            {tabs.map(t => (
              <button key={t.id} role="tab" aria-selected={dim1 === t.id} className={`${styles.volTab} ${dim1 === t.id ? styles.volTabOn : ''}`} onClick={() => { setDim1(t.id); if (dim2 === t.id) setDim2('') }}>
                {t.label}
              </button>
            ))}
          </div>
          {dim1 !== 'total' && (
            <select className={`${styles.select} ${styles.volSelect} ${dim2 ? styles.volSelectOn : ''}`} value={dim2} onChange={e => setDim2(e.target.value)} title="Split each row into columns">
              <option value="">No columns</option>
              {DIMENSIONS.filter(d => d.id !== dim1).map(d => <option key={d.id} value={d.id}>Columns: {d.label.toLowerCase()}</option>)}
            </select>
          )}
        </div>

        {!lines.length || !top.tons ? (
          <p className={styles.none}>{all.length ? 'No volume matches the filters.' : 'No sales on a vessel yet.'}</p>
        ) : grid ? (
          <div className={styles.tableWrap}>
            <table className={styles.table}>
              <thead>
                <tr>
                  <th className={styles.th}>{dimLabel(dim1)}</th>
                  {g.cols.map(c => <th key={c.key} className={`${styles.th} ${styles.r}`}>{c.label}</th>)}
                  <th className={`${styles.th} ${styles.r}`}>Total t</th>
                  <th className={`${styles.th} ${styles.r}`}>Share</th>
                </tr>
              </thead>
              <tbody>
                {g.rows.map(r => (
                  <tr key={r.key || r.label} className={styles.tr}>
                    <td className={`${styles.td} ${styles.volName}`}>{r.label}</td>
                    {g.cols.map(c => {
                      const v = r.cells[c.key] || 0
                      return (
                        <td key={c.key} className={`${styles.td} ${styles.r} ${v ? '' : styles.dim}`} style={v ? { background: `rgba(200, 240, 96, ${(0.03 + 0.2 * v / maxCell).toFixed(3)})` } : undefined}>
                          {v ? fmtN(v) : '·'}
                        </td>
                      )
                    })}
                    <td className={`${styles.td} ${styles.r} ${styles.volStrong}`}>{fmtN(r.tons)}</td>
                    <td className={`${styles.td} ${styles.r} ${styles.dim}`}>{pct(r.share)}</td>
                  </tr>
                ))}
                <tr>
                  <td className={`${styles.td} ${styles.tot}`}>Total</td>
                  {g.cols.map(c => <td key={c.key} className={`${styles.td} ${styles.r} ${styles.tot}`}>{fmtN(c.tons)}</td>)}
                  <td className={`${styles.td} ${styles.r} ${styles.tot}`}>{fmtN(g.total.tons)}</td>
                  <td className={`${styles.td} ${styles.r} ${styles.tot}`}>100%</td>
                </tr>
              </tbody>
            </table>
          </div>
        ) : (
          <div className={styles.tableWrap}>
            <table className={styles.table}>
              <thead>
                <tr>
                  <th className={styles.th}>{dim1 === 'total' ? '' : dimLabel(dim1)}</th>
                  <th className={`${styles.th} ${styles.r}`}>Volume t</th>
                  <th className={`${styles.th} ${styles.volBarCol}`}>Share</th>
                  {showOrig && <th className={`${styles.th} ${styles.r}`} title="As the trader logged the sale, before ops set the final quantity">As sold t</th>}
                  <th className={`${styles.th} ${styles.r}`}>Lots</th>
                  <th className={`${styles.th} ${styles.r}`}>Avg $/t</th>
                  <th className={`${styles.th} ${styles.r}`}>Value $</th>
                </tr>
              </thead>
              <tbody>
                {g.rows.map(r => (
                  <tr key={r.key || r.label} className={styles.tr}>
                    <td className={`${styles.td} ${styles.volName} ${r.label === NOT_ON_VESSEL ? styles.dim : ''}`}>{r.label}</td>
                    <td className={`${styles.td} ${styles.r} ${styles.volStrong}`}>{fmtN(r.tons)}</td>
                    <td className={`${styles.td} ${styles.volBarCol}`}>
                      <div className={styles.volBarWrap}>
                        <div className={styles.volBar}><div className={styles.volBarFill} style={{ width: `${(r.tons / maxTons) * 100}%` }} /></div>
                        <span className={styles.volPct}>{pct(r.share)}</span>
                      </div>
                    </td>
                    {showOrig && <td className={`${styles.td} ${styles.r} ${styles.dim}`}>{fmtN(r.soldTons)}</td>}
                    <td className={`${styles.td} ${styles.r} ${styles.dim}`}>{r.lots}</td>
                    <td className={`${styles.td} ${styles.r}`}>{r.avgPrice ? p2(r.avgPrice) : '—'}</td>
                    <td className={`${styles.td} ${styles.r}`}>{fmtN(r.value)}</td>
                  </tr>
                ))}
                {dim1 !== 'total' && g.rows.length > 1 && (
                  <tr>
                    <td className={`${styles.td} ${styles.tot}`}>Total · {plural(g.rows.length)}</td>
                    <td className={`${styles.td} ${styles.r} ${styles.tot}`}>{fmtN(g.total.tons)}</td>
                    <td className={`${styles.td} ${styles.tot}`} />
                    {showOrig && <td className={`${styles.td} ${styles.r} ${styles.tot}`}>{fmtN(g.total.soldTons)}</td>}
                    <td className={`${styles.td} ${styles.r} ${styles.tot}`}>{g.total.lots}</td>
                    <td className={`${styles.td} ${styles.r} ${styles.tot}`}>{g.total.avgPrice ? p2(g.total.avgPrice) : '—'}</td>
                    <td className={`${styles.td} ${styles.r} ${styles.tot}`}>{fmtN(g.total.value)}</td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        )}
        <p className={styles.note}>Unsold volume on a vessel is never counted as sold. The Excel has this table, one tab per breakdown and every lot behind the figures.</p>
      </section>
    </div>
  )
}
