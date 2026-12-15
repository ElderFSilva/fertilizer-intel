import { useState, useMemo, Fragment } from 'react'
import styles from './Ops.module.css'
import { opsSavePayment, opsErrorText, num } from '../../cloudOps.js'
import { PAYMENT_TERMS, PAYMENT_STATUSES, paymentLines, paymentTotals } from '../../opsPayments.js'
import { todayYMD, fmtInvDate } from '../../opsInvoice.js'

// Payment tracking: the "Payment Tracking" tab of the shipment workbook, for
// every vessel in one place. One line per lot (reference). Ops types the payment
// terms, BL date, docs sent date and payment received date; total amount, due
// date, status and delay days follow the workbook's rules (see opsPayments.js).

const usd = n => (Number(n) || 0).toLocaleString('en-US', { style: 'currency', currency: 'USD' })
const STATUS_STYLE = {
  Paid: { background: 'rgba(96, 200, 120, 0.16)', color: '#7ddc94' },
  Pending: { background: 'rgba(240, 190, 80, 0.16)', color: '#f0c050' },
  Overdue: { background: 'rgba(240, 96, 96, 0.18)', color: '#ff8a8a' },
  Partial: { background: 'rgba(110, 170, 255, 0.16)', color: '#8ab8ff' },
}

// A date typed in a table cell. It is saved when the field is left, not while it is being typed.
export function DateCell({ value, disabled, onSave, onError }) {
  return (
    <input
      key={value}
      type="date"
      className={`${styles.cell} ${styles.payDate}`}
      defaultValue={value}
      disabled={disabled}
      onBlur={e => {
        const v = e.target.value
        if (v === value) return
        if (v && !/^20\d\d-\d\d-\d\d$/.test(v)) { onError('That date does not look right. Check the year.'); e.target.value = value; return }
        onSave(v)
      }}
      onKeyDown={e => { if (e.key === 'Enter') e.target.blur() }}
    />
  )
}

export default function OpsPayments({ shipments, rowsByShipment, payments, invoices, ready, initialVessel = '', readOnly = false, onOpenShipment, onChanged }) {
  const [fVessel, setFVessel] = useState(initialVessel)
  const [fClient, setFClient] = useState('')
  const [fStatus, setFStatus] = useState('')
  const [error, setError] = useState('')
  const today = todayYMD()

  const lines = useMemo(() => paymentLines(shipments, rowsByShipment, payments, invoices, today), [shipments, rowsByShipment, payments, invoices, today])
  const vessels = shipments.filter(sh => lines.some(l => l.shipment.id === sh.id))
  const inVessel = lines.filter(l => !fVessel || l.shipment.id === fVessel)
  const clients = [...new Set(inVessel.map(l => l.row.client).filter(Boolean))].sort((a, b) => a.localeCompare(b))
  const shown = inVessel.filter(l => (!fClient || l.row.client === fClient) && (!fStatus || l.status === fStatus))
  const tot = paymentTotals(shown)
  // one block per vessel, as one Payment Tracking sheet per vessel in the workbook
  const groups = shipments.map(sh => ({ shipment: sh, lines: shown.filter(l => l.shipment.id === sh.id) })).filter(g => g.lines.length)
  const filtering = !!(fVessel || fClient || fStatus)

  async function save(line, patch) {
    setError('')
    try { await opsSavePayment(line.parcelId, patch) }
    catch (e) { setError(opsErrorText(e, 'Could not save the payment line.')) }
    await onChanged()
  }

  function saveAmount(line, text) {
    const t = String(text || '').trim()
    const v = t ? num(t) : null
    if (t && !(v > 0)) { setError('The amount received must be a number above zero. Leave it empty for a payment in full.'); return }
    if ((v ?? null) === (line.receivedAmount ?? null)) return
    save(line, { received_amount: v })
  }

  return (
    <div className={styles.wrap}>
      <header className={styles.header}>
        <div>
          <h1 className={styles.title}>Payment tracking</h1>
          <p className={styles.sub}>
            {shown.length} lot{shown.length !== 1 ? 's' : ''}{filtering ? ` of ${lines.length}` : ''} · total {usd(tot.total)}
          </p>
        </div>
      </header>

      {!ready && <div className={styles.errorBar}>Payment tracking is not set up in the database yet (run 12-operations-payment-tracking.sql). Nothing typed here can be saved until then.</div>}

      <div className={styles.statsGrid}>
        <div className={styles.statCard}>
          <div className={styles.statNum} style={{ color: STATUS_STYLE.Paid.color }}>{usd(tot.received)}</div>
          <div className={styles.statLbl}>Amount received</div>
        </div>
        <div className={styles.statCard}>
          <div className={`${styles.statNum} ${tot.pending > 0 ? styles.statAmber : ''}`}>{usd(tot.pending)}</div>
          <div className={styles.statLbl}>Amount pending</div>
        </div>
        <div className={styles.statCard}>
          <div className={styles.statNum} style={tot.overdue > 0 ? { color: STATUS_STYLE.Overdue.color } : undefined}>{usd(tot.overdue)}</div>
          <div className={styles.statLbl}>Of which overdue · {tot.nOverdue} lot{tot.nOverdue !== 1 ? 's' : ''}</div>
        </div>
        <div className={styles.statCard}>
          <div className={styles.statNum}>{tot.total > 0 ? Math.round(tot.received / tot.total * 100) : 0}%</div>
          <div className={styles.statLbl}>Received of the total</div>
        </div>
      </div>

      <section className={styles.section}>
        <h2 className={styles.sectionTitle}>
          <span>One line per lot (reference)</span>
          <span className={styles.filters}>
            <select className={`${styles.select} ${styles.filterSelect}`} value={fVessel} onChange={e => { setFVessel(e.target.value); setFClient('') }}>
              <option value="">All vessels</option>
              {vessels.map(sh => <option key={sh.id} value={sh.id}>{sh.vessel}{sh.laycan ? ` · ${sh.laycan}` : ''}</option>)}
            </select>
            <select className={`${styles.select} ${styles.filterSelect}`} value={fClient} onChange={e => setFClient(e.target.value)}>
              <option value="">All clients</option>
              {clients.map(c => <option key={c} value={c}>{c}</option>)}
            </select>
            <select className={`${styles.select} ${styles.filterSelect}`} value={fStatus} onChange={e => setFStatus(e.target.value)}>
              <option value="">All statuses</option>
              {PAYMENT_STATUSES.map(s => <option key={s} value={s}>{s}</option>)}
            </select>
            {filtering && <button className={styles.small} onClick={() => { setFVessel(''); setFClient(''); setFStatus('') }}>Clear</button>}
          </span>
        </h2>
        <p className={styles.note}>
          due date: CAD = docs sent date + 3 days · "N days from BL date" = BL date + N · paid once the payment received date is typed · amount received only for a payment that is not in full
        </p>
        {error && <p className={styles.error}>{error}</p>}

        {lines.length === 0 ? (
          <p className={styles.none}>No sales allocated to a shipment yet. A payment line appears here for every lot on a vessel.</p>
        ) : shown.length === 0 ? (
          <p className={styles.none}>No lot matches the filter.</p>
        ) : (
          <div className={styles.tableWrap}>
            <table className={`${styles.table} ${styles.payTable}`}>
              <tbody>
                {groups.map(g => {
                  const gt = paymentTotals(g.lines)
                  return (
                  <Fragment key={g.shipment.id}>
                  <tr className={styles.payGroup}>
                    <td colSpan={11}>
                      <button className={styles.linkBtn} title="Open the shipment" onClick={() => onOpenShipment(g.shipment.id)}><b style={{ color: 'inherit' }}>{g.shipment.vessel}</b></button>
                      {g.shipment.laycan ? ` · ${g.shipment.laycan}` : ''} · {g.lines.length} lot{g.lines.length !== 1 ? 's' : ''} · received {usd(gt.received)} · pending {usd(gt.pending)}
                      {gt.nOverdue > 0 && <span style={{ color: STATUS_STYLE.Overdue.color }}> · overdue {usd(gt.overdue)}</span>}
                    </td>
                  </tr>
                  <tr className={styles.payHead}>
                    <th className={styles.th}>Client</th>
                    <th className={styles.th}>LG ref</th>
                    <th className={`${styles.th} ${styles.r}`}>Total amount (USD)</th>
                    <th className={styles.th}>Status</th>
                    <th className={styles.th}>Payment terms</th>
                    <th className={styles.th}>BL date</th>
                    <th className={styles.th}>Docs sent date</th>
                    <th className={styles.th}>Payment due date</th>
                    <th className={styles.th}>Payment received date</th>
                    <th className={`${styles.th} ${styles.r}`}>Amount received</th>
                    <th className={`${styles.th} ${styles.r}`}>Delay days</th>
                  </tr>
                  {g.lines.map(l => (
                  <tr key={l.parcelId} className={styles.tr}>
                    <td className={styles.td} style={{ fontWeight: 700 }}>{l.row.client}</td>
                    <td className={`${styles.td} ${styles.ref}`}>{l.row.lgRef || <span className={styles.dim}>no reference</span>}</td>
                    <td className={`${styles.td} ${styles.r}`}>{usd(l.total)}</td>
                    <td className={styles.td}><span className={styles.payChip} style={STATUS_STYLE[l.status]}>{l.status}</span></td>
                    <td className={styles.td}>
                      <select className={styles.cell} style={{ width: 164, cursor: 'pointer', paddingLeft: 2, paddingRight: 0 }} value={l.terms} disabled={!ready || readOnly} onChange={e => save(l, { terms: e.target.value })}>
                        <option value="">—</option>
                        {PAYMENT_TERMS.map(t => <option key={t} value={t}>{t}</option>)}
                      </select>
                      {l.termsFromInvoice && <div className={styles.soldNote} style={{ paddingLeft: 6 }}>from the invoice</div>}
                    </td>
                    <td className={styles.td}>
                      <DateCell value={l.blDate} disabled={!ready || readOnly} onError={setError} onSave={v => save(l, { bl_date: v })} />
                      {l.blFromInvoice && <div className={styles.soldNote} style={{ paddingLeft: 6 }}>from the invoice</div>}
                    </td>
                    <td className={styles.td}>
                      <DateCell value={l.docsSent} disabled={!ready || readOnly} onError={setError} onSave={v => save(l, { docs_sent: v })} />
                    </td>
                    <td className={styles.td} style={{ whiteSpace: 'nowrap' }}>
                      {l.due ? fmtInvDate(l.due) : <span className={styles.payHint}>{l.dueMissing.toLowerCase()}</span>}
                    </td>
                    <td className={styles.td}>
                      <DateCell value={l.receivedOn} disabled={!ready || readOnly} onError={setError} onSave={v => save(l, { received_on: v })} />
                    </td>
                    <td className={`${styles.td} ${styles.r}`}>
                      <input
                        key={`${l.parcelId}-a-${l.receivedAmount ?? ''}`}
                        className={`${styles.cell} ${styles.cellQty}`}
                        style={{ width: 84 }}
                        defaultValue={l.receivedAmount == null ? '' : l.receivedAmount.toLocaleString('en-US', { maximumFractionDigits: 2 })}
                        placeholder={l.status === 'Paid' ? 'in full' : '—'}
                        inputMode="decimal"
                        disabled={!ready || readOnly}
                        title="Only for a payment that is not in full: type what was received. Empty = paid in full once the received date is typed."
                        onBlur={e => saveAmount(l, e.target.value)}
                        onKeyDown={e => { if (e.key === 'Enter') e.target.blur() }}
                      />
                      {l.status === 'Partial' && <div className={styles.soldNote}>missing {usd(l.pending)}</div>}
                    </td>
                    <td className={`${styles.td} ${styles.r}`} style={l.delay > 1 ? { color: STATUS_STYLE.Overdue.color, fontWeight: 700 } : undefined}>{l.delay == null ? '' : l.delay}</td>
                  </tr>
                  ))}
                  </Fragment>
                  )
                })}
                <tr>
                  <td className={`${styles.td} ${styles.tot}`} colSpan={2}>{filtering ? 'TOTAL SHOWN' : 'TOTAL'} · {shown.length} lot{shown.length !== 1 ? 's' : ''}</td>
                  <td className={`${styles.td} ${styles.tot} ${styles.r}`}>{usd(tot.total)}</td>
                  <td className={styles.td} colSpan={6}></td>
                  <td className={`${styles.td} ${styles.tot} ${styles.r}`}>{usd(tot.received)}</td>
                  <td className={styles.td}></td>
                </tr>
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  )
}
