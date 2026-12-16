import { useState, useMemo } from 'react'
import styles from './Ops.module.css'
import { fmtT, fmtP, fmtN } from '../../cloudOps.js'
import { DIMENSIONS, dimLabel, volumeLines, monthsIn, monthLabel, filterLines, choices, groupLines, totals, exportVolumeXlsx, NOT_ON_VESSEL } from '../../opsVolume.js'

// Volume report: total volume sold, and by client, product, port, vessel, laycan
// month or trader, on screen and as an Excel download. Read only, so traders use
// it exactly as admin and ops do. The rules behind the figures are in opsVolume.js.

const pct = x => `${(x * 100).toFixed(1)}%`
const EMPTY = { from: '', to: '', status: '', client: '', product: '', port: '', vessel: '', trader: '', withUnallocated: false }

export default function OpsVolume({ shipments, rowsByShipment, unallocated, history, traderNames }) {
  const [f, setF] = useState(EMPTY)
  const [dim1, setDim1] = useState('client')
  const [dim2, setDim2] = useState('')
  const [family, setFamily] = useState(false)
  const set = patch => setF(x => ({ ...x, ...patch }))

  const all = useMemo(() => volumeLines({ shipments, rowsByShipment, unallocated, history, traderNames }), [shipments, rowsByShipment, unallocated, history, traderNames])
  const months = useMemo(() => monthsIn(all), [all])
  const base = all.filter(l => f.withUnallocated || l.onVessel)
  const lines = useMemo(() => filterLines(all, { ...f, family }), [all, f, family])
  const g = useMemo(() => groupLines(lines, dim1, dim2, family), [lines, dim1, dim2, family])
  const top = totals(lines)
  const grid = dim1 !== 'total' && dim2 && dim2 !== dim1
  const filtering = Object.keys(EMPTY).some(k => k !== 'withUnallocated' && f[k] !== '')

  const opts = {
    client: choices(base.filter(l => !l.unsold), 'client'),
    product: choices(base, 'product', family),
    port: choices(base, 'port'),
    trader: choices(base.filter(l => !l.unsold), 'trader'),
    vessel: [...new Set(base.map(l => l.vessel))],
  }

  function describe() {
    const bits = []
    if (f.from !== '' || f.to !== '') bits.push(`laycan ${f.from !== '' ? monthLabel(+f.from) : '…'} to ${f.to !== '' ? monthLabel(+f.to) : '…'}`)
    if (f.status) bits.push(`${f.status} vessels`)
    ;['client', 'product', 'port', 'trader'].forEach(d => { if (f[d]) bits.push(`${dimLabel(d).toLowerCase()} ${opts[d].find(o => o.key === f[d])?.label || f[d]}`) })
    if (f.vessel) bits.push(`vessel ${f.vessel}`)
    bits.push(f.withUnallocated ? 'sales not yet on a vessel included' : 'sales on vessels only')
    return bits.join(' · ')
  }

  const sel = (key, label, list) => (
    <select className={`${styles.select} ${styles.filterSelect}`} value={f[key]} onChange={e => set({ [key]: e.target.value })}>
      <option value="">{label}</option>
      {list.map(o => (typeof o === 'string' ? <option key={o} value={o}>{o}</option> : <option key={o.key} value={o.key}>{o.label}</option>))}
    </select>
  )

  return (
    <div className={styles.wrap}>
      <header className={styles.header}>
        <div>
          <h1 className={styles.title}>Volume report</h1>
          <p className={styles.sub}>{fmtT(top.tons)} t sold · {top.lots} lot{top.lots !== 1 ? 's' : ''} · {describe()}</p>
        </div>
        <div className={styles.headerBtns}>
          <button className={styles.btn} disabled={!lines.length} onClick={() => exportVolumeXlsx(lines, { dim1, dim2: grid ? dim2 : '', family }, describe())}>↓ Download Excel</button>
        </div>
      </header>

      <div className={styles.statsGrid}>
        <div className={styles.statCard}>
          <div className={styles.statNum}>{fmtT(top.tons)}</div>
          <div className={styles.statLbl}>Final volume sold (t)</div>
        </div>
        <div className={styles.statCard}>
          <div className={styles.statNum}>{fmtT(top.soldTons)}</div>
          <div className={styles.statLbl}>As originally sold (t) · diff {fmtT(top.tons - top.soldTons)}</div>
        </div>
        <div className={styles.statCard}>
          <div className={styles.statNum}>{top.avgPrice ? fmtP(top.avgPrice) : '—'}</div>
          <div className={styles.statLbl}>Avg price USD/t · value {fmtN(top.value)}</div>
        </div>
        <div className={styles.statCard}>
          <div className={`${styles.statNum} ${top.unsoldTons > 0 ? styles.statAmber : ''}`}>{fmtT(top.unsoldTons)}</div>
          <div className={styles.statLbl}>Unsold on vessels (t) · not counted</div>
        </div>
      </div>

      <section className={styles.section}>
        <h2 className={styles.sectionTitle}><span>Filters</span></h2>
        <div className={styles.filters}>
          <select className={`${styles.select} ${styles.filterSelect}`} value={f.from} onChange={e => set({ from: e.target.value })}>
            <option value="">Laycan from: first</option>
            {months.map(m => <option key={m} value={m}>from {monthLabel(m)}</option>)}
          </select>
          <select className={`${styles.select} ${styles.filterSelect}`} value={f.to} onChange={e => set({ to: e.target.value })}>
            <option value="">Laycan to: last</option>
            {months.map(m => <option key={m} value={m}>to {monthLabel(m)}</option>)}
          </select>
          <select className={`${styles.select} ${styles.filterSelect}`} value={f.status} onChange={e => set({ status: e.target.value })}>
            <option value="">Open and closed vessels</option>
            <option value="open">Open vessels</option>
            <option value="closed">Closed vessels</option>
          </select>
          {sel('client', 'All clients', opts.client)}
          {sel('product', family ? 'All product families' : 'All products', opts.product)}
          {sel('port', 'All discharge ports', opts.port)}
          {sel('vessel', 'All vessels', opts.vessel)}
          {sel('trader', 'All traders', opts.trader)}
          {filtering && <button className={styles.small} onClick={() => setF(x => ({ ...EMPTY, withUnallocated: x.withUnallocated }))}>Clear</button>}
        </div>
        <div className={styles.formRow}>
          <label className={styles.note} style={{ display: 'flex', alignItems: 'center', gap: 6, cursor: 'pointer' }}>
            <input type="checkbox" className={styles.chk} checked={f.withUnallocated} onChange={e => set({ withUnallocated: e.target.checked, vessel: '' })} />
            Include sales not yet on a vessel (their laycan month is read from the sale)
          </label>
          <label className={styles.note} style={{ display: 'flex', alignItems: 'center', gap: 6, cursor: 'pointer' }}>
            <input type="checkbox" className={styles.chk} checked={family} onChange={e => { setFamily(e.target.checked); set({ product: '' }) }} />
            Products by family (MC20%) instead of grade (MC20% (7% Sol))
          </label>
        </div>
      </section>

      <section className={styles.section}>
        <h2 className={styles.sectionTitle}>
          <span>Volume by {dimLabel(dim1).toLowerCase()}{grid ? ` and ${dimLabel(dim2).toLowerCase()}` : ''}</span>
          <span className={styles.filters}>
            <select className={`${styles.select} ${styles.filterSelect}`} value={dim1} onChange={e => setDim1(e.target.value)}>
              <option value="total">Group by: total only</option>
              {DIMENSIONS.map(d => <option key={d.id} value={d.id}>Group by: {d.label.toLowerCase()}</option>)}
            </select>
            {dim1 !== 'total' && (
              <select className={`${styles.select} ${styles.filterSelect}`} value={dim2} onChange={e => setDim2(e.target.value)}>
                <option value="">Then by: nothing</option>
                {DIMENSIONS.filter(d => d.id !== dim1).map(d => <option key={d.id} value={d.id}>Then by: {d.label.toLowerCase()}</option>)}
              </select>
            )}
          </span>
        </h2>
        <p className={styles.note}>
          final volume = the final quantity of each lot, as in the Cargo Breakdown · period = the vessel's laycan month · unsold volume is never counted as sold · the Excel has this table, a tab per breakdown and every lot counted
        </p>

        {!g.rows.length || !top.tons ? (
          <p className={styles.none}>{all.length ? 'No volume matches the filters.' : 'No sales on a vessel yet.'}</p>
        ) : grid ? (
          <div className={styles.tableWrap}>
            <table className={styles.table}>
              <thead>
                <tr>
                  <th className={styles.th}>{dimLabel(dim1)}</th>
                  {g.cols.map(c => <th key={c.key} className={`${styles.th} ${styles.r}`}>{c.label}</th>)}
                  <th className={`${styles.th} ${styles.r}`}>Total (t)</th>
                  <th className={`${styles.th} ${styles.r}`}>Share</th>
                </tr>
              </thead>
              <tbody>
                {g.rows.map(r => (
                  <tr key={r.key || r.label} className={styles.tr}>
                    <td className={styles.td}>{r.label}</td>
                    {g.cols.map(c => <td key={c.key} className={`${styles.td} ${styles.r} ${r.cells[c.key] ? '' : styles.dim}`}>{r.cells[c.key] ? fmtT(r.cells[c.key]) : '—'}</td>)}
                    <td className={`${styles.td} ${styles.r}`}>{fmtT(r.tons)}</td>
                    <td className={`${styles.td} ${styles.r} ${styles.dim}`}>{pct(r.share)}</td>
                  </tr>
                ))}
                <tr>
                  <td className={`${styles.td} ${styles.tot}`}>Total</td>
                  {g.cols.map(c => <td key={c.key} className={`${styles.td} ${styles.r} ${styles.tot}`}>{fmtT(c.tons)}</td>)}
                  <td className={`${styles.td} ${styles.r} ${styles.tot}`}>{fmtT(g.total.tons)}</td>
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
                  <th className={styles.th}>{dimLabel(dim1)}</th>
                  <th className={`${styles.th} ${styles.r}`}>Final volume (t)</th>
                  <th className={`${styles.th} ${styles.r}`}>Share</th>
                  <th className={`${styles.th} ${styles.r}`}>Originally sold (t)</th>
                  <th className={`${styles.th} ${styles.r}`}>Lots</th>
                  <th className={`${styles.th} ${styles.r}`}>Avg price USD/t</th>
                  <th className={`${styles.th} ${styles.r}`}>Value USD</th>
                </tr>
              </thead>
              <tbody>
                {g.rows.map(r => (
                  <tr key={r.key || r.label} className={styles.tr}>
                    <td className={`${styles.td} ${r.label === NOT_ON_VESSEL ? styles.dim : ''}`}>{r.label}</td>
                    <td className={`${styles.td} ${styles.r}`}>{fmtT(r.tons)}</td>
                    <td className={`${styles.td} ${styles.r} ${styles.dim}`}>{pct(r.share)}</td>
                    <td className={`${styles.td} ${styles.r} ${styles.dim}`}>{fmtT(r.soldTons)}</td>
                    <td className={`${styles.td} ${styles.r}`}>{r.lots}</td>
                    <td className={`${styles.td} ${styles.r}`}>{r.avgPrice ? fmtP(r.avgPrice) : '—'}</td>
                    <td className={`${styles.td} ${styles.r}`}>{fmtN(r.value)}</td>
                  </tr>
                ))}
                {dim1 !== 'total' && (
                  <tr>
                    <td className={`${styles.td} ${styles.tot}`}>Total</td>
                    <td className={`${styles.td} ${styles.r} ${styles.tot}`}>{fmtT(g.total.tons)}</td>
                    <td className={`${styles.td} ${styles.r} ${styles.tot}`}>100%</td>
                    <td className={`${styles.td} ${styles.r} ${styles.tot}`}>{fmtT(g.total.soldTons)}</td>
                    <td className={`${styles.td} ${styles.r} ${styles.tot}`}>{g.total.lots}</td>
                    <td className={`${styles.td} ${styles.r} ${styles.tot}`}>{g.total.avgPrice ? fmtP(g.total.avgPrice) : '—'}</td>
                    <td className={`${styles.td} ${styles.r} ${styles.tot}`}>{fmtN(g.total.value)}</td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  )
}
