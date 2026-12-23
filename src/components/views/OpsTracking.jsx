import { useState, useMemo, Fragment } from 'react'
import styles from './Ops.module.css'
import { opsAddTracking, opsSetTrackingNumber, opsDeleteTracking, opsCheckTracking, opsErrorText } from '../../cloudOps.js'
import { TRACKING_STATUSES, NOT_SENT, ON_WAY, PROBLEM, DELIVERED, NO_ANSWER, trackingGroups, trackingTotals, lineStatuses, isOldBlank, dhlNumber } from '../../opsTracking.js'
import { fmtInvDate } from '../../opsInvoice.js'

// Document tracking: where each client's original documents are. One line per
// client on a vessel (rules in opsTracking.js). Ops types the DHL number; the
// status is DHL's own, checked on saving and every morning until delivered.
// With readOnly (trader logins) nothing can be changed.

const STATUS_STYLE = {
  [DELIVERED]: { background: 'rgba(96, 200, 120, 0.16)', color: '#7ddc94' },
  [ON_WAY]: { background: 'rgba(110, 170, 255, 0.16)', color: '#8ab8ff' },
  [PROBLEM]: { background: 'rgba(240, 96, 96, 0.18)', color: '#ff8a8a' },
  [NO_ANSWER]: { background: 'rgba(240, 190, 80, 0.16)', color: '#f0c050' },
  [NOT_SENT]: { background: 'rgba(255, 255, 255, 0.06)', color: 'var(--text3)' },
}

const when = ts => new Date(ts).toLocaleString('en-GB', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })

function NumberCell({ value, resetKey, disabled, autoFocus, onSave, onCancel, label }) {
  return (
    <input
      key={`${value}|${resetKey}`}
      className={styles.cell}
      style={{ width: 120 }}
      defaultValue={value}
      placeholder={disabled ? '' : 'type the number'}
      aria-label={label}
      inputMode="numeric"
      autoFocus={autoFocus}
      disabled={disabled}
      onBlur={e => {
        const t = e.target.value.trim()
        if (t === value) { onCancel?.(); return }
        if (!onSave(t)) e.target.value = value
      }}
      onKeyDown={e => { if (e.key === 'Enter') e.target.blur() }}
    />
  )
}

export default function OpsTracking({ shipments, rowsByShipment, records, payments, ready, readOnly = false, onOpenShipment, onChanged }) {
  const [fVessel, setFVessel] = useState('')
  const [fClient, setFClient] = useState('')
  const [fStatus, setFStatus] = useState('')
  const [adding, setAdding] = useState('')          // line getting a second number
  const [checking, setChecking] = useState({})      // ids being asked to DHL now
  const [confirmRemove, setConfirmRemove] = useState(null)
  const [refused, setRefused] = useState(0)         // counts failed saves: puts the cells back to what is saved
  const [error, setError] = useState('')
  const locked = !ready || readOnly

  const groups = useMemo(() => trackingGroups(shipments, rowsByShipment, records, payments), [shipments, rowsByShipment, records, payments])
  const tot = trackingTotals(groups)
  const lastCheck = records.map(r => r.checked_at).filter(Boolean).sort().pop()

  const inVessel = groups.filter(g => !fVessel || g.shipment.id === fVessel)
  const clients = [...new Map(inVessel.flatMap(g => g.lines.map(l => [l.clientKey, l.client]))).entries()].sort((a, b) => a[1].localeCompare(b[1]))
  const shownGroups = inVessel
    .map(g => ({
      ...g,
      lines: g.lines.filter(l => (!fClient || l.clientKey === fClient)
        && (!fStatus || (lineStatuses(l).includes(fStatus) && !isOldBlank(g, l)))),
    }))
    // with no filter, a closed vessel that never had a number is left out
    .filter(g => g.lines.length && (fVessel || fClient || g.lines.some(l => !isOldBlank(g, l))))
  const hidden = groups.length - (fVessel || fClient || fStatus ? groups.length : shownGroups.length)
  const filtering = !!(fVessel || fClient || fStatus)

  async function check(id) {
    setChecking(c => ({ ...c, [id]: true }))
    try { await opsCheckTracking(id) }
    catch (e) { setError(`The number is saved, but its status could not be checked now: ${e.message}`) }
    await onChanged()
    setChecking(({ [id]: _done, ...rest }) => rest)
  }

  async function run(action, fallback) {
    setError('')
    let id = null
    try { id = await action() } catch (e) { setError(opsErrorText(e, fallback)); setRefused(n => n + 1); return }
    setAdding('')
    await onChanged()
    if (id) await check(id)
  }

  const BAD = 'A DHL number has 10 digits. Check what was typed.'
  // returns false when the text is refused, so the cell goes back to what it was
  function add(g, l, text) {
    const n = dhlNumber(text)
    if (!n) { setError(BAD); return false }
    run(() => opsAddTracking({ shipment_id: g.shipment.id, client_key: l.clientKey, client: l.client, number: n }), 'Could not save the number.')
    return true
  }
  function change(env, text) {
    const n = dhlNumber(text)
    if (!n) { setError(text ? BAD : 'To take a number away, use Remove.'); return false }
    if (n === env.number) return false
    run(async () => { await opsSetTrackingNumber(env.id, n); return env.id }, 'Could not save the number.')
    return true
  }
  function remove(env) {
    if (confirmRemove !== env.id) { setConfirmRemove(env.id); return }
    setConfirmRemove(null)
    run(() => opsDeleteTracking(env.id), 'Could not remove the number.')
  }

  function statusCells(l, env) {
    if (!env) {
      return (
        <>
          <td className={styles.td}><span className={styles.payChip} style={STATUS_STYLE[NOT_SENT]}>{NOT_SENT}</span></td>
          <td className={styles.td}>{l.docsSent && <span className={styles.dim}>Payment tracking says the docs were sent on {fmtInvDate(l.docsSent)}: the number is missing</span>}</td>
          <td className={styles.td}></td>
        </>
      )
    }
    const busy = checking[env.id]
    return (
      <>
        <td className={styles.td}><span className={styles.payChip} style={STATUS_STYLE[env.status]}>{env.status}</span></td>
        <td className={styles.td} style={{ whiteSpace: 'normal', minWidth: 240 }}>
          {busy ? <span className={styles.dim}>Asking DHL…</span> : (
            <>
              {env.text && <div>{env.on ? `${fmtInvDate(env.on)}: ` : ''}{env.text}</div>}
              {env.gaveUp
                ? <div className={styles.dim}>Not checked any more: the number was typed over 120 days ago.</div>
                : env.error
                  ? <div style={{ color: 'var(--amber)' }}>
                      Last check failed. {env.error}{env.checkedAt ? ` The status is from ${when(env.checkedAt)}.` : ''}
                      {!locked && <> <button className={styles.linkBtn} onClick={() => { setError(''); check(env.id) }}>Check again</button></>}
                    </div>
                  : !env.checkedAt && <div className={styles.dim}>Not checked with DHL yet.</div>}
            </>
          )}
        </td>
        <td className={styles.td} style={{ whiteSpace: 'nowrap' }}>{env.deliveredOn ? fmtInvDate(env.deliveredOn) : ''}</td>
      </>
    )
  }

  return (
    <div className={styles.wrap}>
      <header className={styles.header}>
        <div>
          <h1 className={styles.title}>Document tracking</h1>
          <p className={styles.sub}>Original documents sent by DHL · one line per client on a vessel{lastCheck ? ` · last DHL answer ${when(lastCheck)}` : ''}{readOnly ? ' · read only' : ''}</p>
        </div>
      </header>

      {!ready && <div className={styles.errorBar}>Document tracking is not set up in the database yet (run ops-document-tracking.sql). Nothing typed here can be saved until then.</div>}

      <div className={styles.statsGrid}>
        {[NOT_SENT, ON_WAY, PROBLEM, DELIVERED].map(s => (
          <div key={s} className={styles.statCard}>
            <div className={styles.statNum} style={tot[s] > 0 && s !== NOT_SENT ? { color: STATUS_STYLE[s].color } : undefined}>{tot[s]}</div>
            <div className={styles.statLbl}>{s}</div>
          </div>
        ))}
      </div>

      <section className={styles.section}>
        <h2 className={styles.sectionTitle}>
          <span>One line per client</span>
          <span className={styles.filters}>
            <select aria-label="Vessel" className={`${styles.select} ${styles.filterSelect}`} value={fVessel} onChange={e => { setFVessel(e.target.value); setFClient('') }}>
              <option value="">All vessels</option>
              {groups.map(({ shipment: sh }) => <option key={sh.id} value={sh.id}>{sh.vessel}{sh.laycan ? ` · ${sh.laycan}` : ''}</option>)}
            </select>
            <select aria-label="Client" className={`${styles.select} ${styles.filterSelect}`} value={fClient} onChange={e => setFClient(e.target.value)}>
              <option value="">All clients</option>
              {clients.map(([k, c]) => <option key={k} value={k}>{c}</option>)}
            </select>
            <select aria-label="Status" className={`${styles.select} ${styles.filterSelect}`} value={fStatus} onChange={e => setFStatus(e.target.value)}>
              <option value="">All statuses</option>
              {TRACKING_STATUSES.map(s => <option key={s} value={s}>{s}</option>)}
            </select>
            {filtering && <button className={styles.small} onClick={() => { setFVessel(''); setFClient(''); setFStatus('') }}>Clear</button>}
          </span>
        </h2>
        <p className={styles.note}>
          the status is checked with DHL when the number is saved and every morning until it is delivered
          {hidden > 0 && ` · ${hidden} closed vessel${hidden !== 1 ? 's' : ''} with no number not shown: pick the vessel to see it`}
        </p>
        {error && <p className={styles.error}>{error}</p>}

        {groups.length === 0 ? (
          <p className={styles.none}>No sales allocated to a shipment yet. A line appears here for every client on a vessel.</p>
        ) : shownGroups.length === 0 ? (
          <p className={styles.none}>{filtering ? 'No client matches the filter.' : 'No open vessel to show. Pick a vessel above.'}</p>
        ) : (
          <div className={styles.tableWrap}>
            <table className={`${styles.table} ${styles.payTable}`}>
              <tbody>
                {shownGroups.map(g => (
                  <Fragment key={g.shipment.id}>
                    <tr className={styles.payGroup}>
                      <td colSpan={7}>
                        <button className={styles.linkBtn} title="Open the shipment" onClick={() => onOpenShipment(g.shipment.id)}><b style={{ color: 'inherit' }}>{g.shipment.vessel}</b></button>
                        {g.shipment.laycan ? ` · ${g.shipment.laycan}` : ''} · {g.lines.length} client{g.lines.length !== 1 ? 's' : ''}
                      </td>
                    </tr>
                    <tr className={styles.payHead}>
                      <th className={styles.th}>Client</th>
                      <th className={styles.th}>BL refs</th>
                      <th className={styles.th}>DHL number</th>
                      <th className={styles.th}>Status</th>
                      <th className={styles.th}>Latest update</th>
                      <th className={styles.th}>Delivered</th>
                      <th className={styles.th}></th>
                    </tr>
                    {g.lines.map(l => {
                      const list = [...l.envelopes, ...(!l.envelopes.length || adding === l.key ? [null] : [])]
                      return list.map((env, i) => (
                        <tr key={env ? env.id : `${l.key}-new`} className={styles.tr}>
                          <td className={styles.td} style={{ fontWeight: 700 }}>
                            {i === 0 && l.client}
                            {i === 0 && !l.fromSales && <div className={styles.soldNote}>not on this vessel any more</div>}
                          </td>
                          <td className={`${styles.td} ${styles.ref}`} style={{ whiteSpace: 'normal', maxWidth: 260 }}>
                            {i === 0 && (l.refs.join(', ') || <span className={styles.dim}>no reference</span>)}
                          </td>
                          <td className={styles.td}>
                            <NumberCell
                              label={`DHL number of ${l.client}`}
                              value={env ? env.number : ''}
                              resetKey={refused}
                              disabled={locked || (env && checking[env.id])}
                              autoFocus={!env && adding === l.key}
                              onSave={t => (env ? change(env, t) : add(g, l, t))}
                              onCancel={!env ? () => setAdding('') : undefined}
                            />
                          </td>
                          {env || i === 0 ? statusCells(l, env) : <td className={styles.td} colSpan={3}></td>}
                          <td className={styles.td} style={{ whiteSpace: 'nowrap', textAlign: 'right' }}>
                            {env && !locked && (
                              <>
                                {i === l.envelopes.length - 1 && adding !== l.key && <button className={styles.small} title="This client's documents go in more than one envelope" onClick={() => setAdding(l.key)}>+ Number</button>}
                                {' '}<button className={styles.small} onClick={() => remove(env)} onBlur={() => setConfirmRemove(null)}>{confirmRemove === env.id ? 'Sure?' : 'Remove'}</button>
                              </>
                            )}
                          </td>
                        </tr>
                      ))
                    })}
                  </Fragment>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  )
}
