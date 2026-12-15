import { useState, useMemo, Fragment } from 'react'
import styles from './Ops.module.css'
import Suggest from './Suggest.jsx'
import { DateCell } from './OpsPayments.jsx'
import { opsSaveDemurrage, opsDeleteDemurrage, opsErrorText } from '../../cloudOps.js'
import { DEMURRAGE_STATUSES, NOT_SENT, demurrageGroups, demurrageTotals, urgentCases, parseAmount } from '../../opsDemurrage.js'
import { distinct } from '../../opsSuggest.js'
import { todayYMD } from '../../opsInvoice.js'
import { PORT_NAMES, canonicalPort } from './PortSelect.jsx'

// Demurrage / despatch collection: the desk's control sheet ("Laytime &
// Demurrages"), for every vessel in one place. The top is the sheet's dashboard
// (pending demurrage, pending despatch, total to be received, urgent cases);
// the table is its Demurrage Control. One line per client on a vessel: a client
// with two or more lots on the same vessel has one line for its total volume.
// Every field on a line can be typed over. The laytime calculation is made
// outside the app: ops types the day it was sent, its result and the payment
// (rules in opsDemurrage.js). With readOnly (trader logins) nothing can be changed.

const usd = n => (Number(n) || 0).toLocaleString('en-US', { style: 'currency', currency: 'USD' })
const amountText = n => (n == null ? '' : n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }))
// the sheet's colours: Paid green, Accepted & Not Paid amber, Pending red
const STATUS_STYLE = {
  Paid: { background: 'rgba(96, 200, 120, 0.16)', color: '#7ddc94' },
  'Accepted & Not Paid': { background: 'rgba(240, 190, 80, 0.16)', color: '#f0c050' },
  Pending: { background: 'rgba(240, 96, 96, 0.18)', color: '#ff8a8a' },
  [NOT_SENT]: { background: 'rgba(255, 255, 255, 0.06)', color: 'var(--text3)' },
}
const RED = '#ff8a8a', BLUE = '#8ab8ff'
const emptyLine = () => ({ vessel: '', client: '', port: '', tons: '', sent: '', amount: '', status: 'Pending' })
const tonsText = n => (n == null ? '' : n.toLocaleString('en-US', { maximumFractionDigits: 3 }))

export default function OpsDemurrage({ shipments, rowsByShipment, records, ready, readOnly = false, suggest = {}, onOpenShipment, onChanged }) {
  const [fVessel, setFVessel] = useState('')
  const [fClient, setFClient] = useState('')
  const [fStatus, setFStatus] = useState('')
  const [allUrgent, setAllUrgent] = useState(false)
  const [adding, setAdding] = useState(null)       // the "add a line" form while open
  const [confirmRemove, setConfirmRemove] = useState(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const today = todayYMD()
  const locked = !ready || readOnly

  const groups = useMemo(() => demurrageGroups(shipments, rowsByShipment, records, today), [shipments, rowsByShipment, records, today])
  const lines = groups.flatMap(g => g.lines)
  const tot = demurrageTotals(lines)
  const urgent = urgentCases(lines)

  const inVessel = groups.filter(g => !fVessel || g.key === fVessel)
  const clients = [...new Set(inVessel.flatMap(g => g.lines.map(l => l.client)).filter(Boolean))].sort((a, b) => a.localeCompare(b))
  const shownGroups = inVessel
    .map(g => ({ ...g, lines: g.lines.filter(l => (!fClient || l.client === fClient) && (!fStatus || l.status === fStatus)) }))
    .filter(g => g.lines.length)
  const shown = shownGroups.flatMap(g => g.lines)
  const filtering = !!(fVessel || fClient || fStatus)

  // Saves what was typed on one line. A line that comes from the allocated sales
  // has no row of its own until something is typed on it: it is created then.
  async function save(line, patch) {
    setError('')
    try {
      // a line from the sales keeps its link to the sales client (link_key), so its
      // client can be retyped; its port and tons are only saved once typed over
      const link = line.fromSales && !line.record?.link_key ? { link_key: line.linkKey } : {}
      await opsSaveDemurrage(line.id, line.id
        ? { ...patch, ...link, ...(line.shipment && !line.record.shipment_id ? { shipment_id: line.shipment.id } : {}) }
        : { shipment_id: line.shipment?.id || null, vessel: line.vessel, client: line.client, port: line.fromSales ? null : (line.port || null), ...link, ...patch })
    } catch (e) { setError(opsErrorText(e, 'Could not save the line.')) }
    await onChanged()
  }

  function saveAmount(line, text) {
    const v = parseAmount(text)
    if (Number.isNaN(v)) { setError('The amount must be a number: above zero for demurrage, with a minus sign for despatch.'); return }
    if ((v ?? null) === (line.amount ?? null)) return
    save(line, { amount: v })
  }

  function saveClient(line, text) {
    const v = text.trim()
    if (v === line.client) return
    if (!v && !line.fromSales) { setError('The client cannot be empty. Use Remove to take the line away.'); return }
    save(line, { client: v || line.salesClient })
  }

  function savePort(line, text) {
    const v = canonicalPort(text.trim())
    if (v === (line.port || '')) return
    // emptied on a line from the sales: back to the lots' ports
    save(line, { port: v && v !== line.salesPort ? v : null })
  }

  function saveTons(line, text) {
    const v = parseAmount(text)
    if (Number.isNaN(v) || (v != null && v < 0)) { setError('The volume must be a number of tons.'); return }
    if ((v ?? null) === (line.typedTons ?? null)) return
    // the same as the sales total: nothing to type over
    save(line, { volume: v != null && line.salesTons != null && Math.abs(v - line.salesTons) < 0.0005 ? null : v })
  }

  // Renames the vessel of the lines that are only on this screen (not a shipment in the app)
  async function renameVessel(group, text) {
    const v = text.trim()
    if (!v || v === group.vessel) return
    setError('')
    try {
      for (const l of group.lines) if (l.id) await opsSaveDemurrage(l.id, { vessel: v })
    } catch (e) { setError(opsErrorText(e, 'Could not rename the vessel.')) }
    await onChanged()
  }

  // A payment date marks the line as paid; a line marked Paid with no date gets today's
  const savePaidOn = (line, v) => save(line, v && line.status !== 'Paid' ? { paid_on: v, status: 'Paid' } : { paid_on: v })
  const saveStatus = (line, v) => save(line, v === 'Paid' && !line.paidOn ? { status: v, paid_on: today } : { status: v || null })

  async function addLine() {
    const a = adding
    const amount = parseAmount(a.amount)
    const tons = parseAmount(a.tons)
    if (!a.vessel.trim() || !a.client.trim()) { setError('Vessel and client are required.'); return }
    if (Number.isNaN(tons) || (tons != null && tons < 0)) { setError('The volume must be a number of tons.'); return }
    if (Number.isNaN(amount)) { setError('The amount must be a number: above zero for demurrage, with a minus sign for despatch.'); return }
    setBusy(true); setError('')
    try {
      await opsSaveDemurrage(null, { vessel: a.vessel.trim(), client: a.client.trim(), port: canonicalPort(a.port) || null, laytime_sent: a.sent, amount, status: a.status, ...(tons != null ? { volume: tons } : {}) })
      setAdding(null)
    } catch (e) { setError(opsErrorText(e, 'Could not add the line.')) }
    await onChanged()
    setBusy(false)
  }

  async function remove(line) {
    if (confirmRemove !== line.id) { setConfirmRemove(line.id); return }
    setConfirmRemove(null); setError('')
    try { await opsDeleteDemurrage(line.id) } catch (e) { setError(opsErrorText(e, 'Could not remove the line.')) }
    await onChanged()
  }

  const amountCell = l => (
    <span style={{ color: l.amount == null ? undefined : l.amount < 0 ? BLUE : 'var(--text)', fontWeight: 700, whiteSpace: 'nowrap' }}>
      {l.amount == null ? '—' : usd(l.amount)}
    </span>
  )

  return (
    <div className={styles.wrap}>
      <header className={styles.header}>
        <div>
          <h1 className={styles.title}>Demurrage</h1>
          <p className={styles.sub}>Demurrage and despatch collection · {tot.nUnpaid} line{tot.nUnpaid !== 1 ? 's' : ''} sent and not paid · one line per client on a vessel, on its total volume{readOnly ? ' · read only' : ''}</p>
        </div>
        <div className={styles.headerBtns}>
          {!readOnly && <button className={styles.btn} onClick={() => { setAdding(adding ? null : emptyLine()); setError('') }} disabled={!ready}>+ Add line</button>}
        </div>
      </header>

      {!ready && <div className={styles.errorBar}>The demurrage control is not set up in the database yet (run 13-operations-demurrage.sql). Nothing typed here can be saved until then.</div>}

      <div className={styles.statsGrid}>
        <div className={styles.statCard}>
          <div className={styles.statNum} style={tot.pendingDemurrage > 0 ? { color: RED } : undefined}>{usd(tot.pendingDemurrage)}</div>
          <div className={styles.statLbl}>Pending demurrage</div>
          <div className={styles.statLbl} style={{ textTransform: 'none', letterSpacing: 0 }}>accepted &amp; not paid {usd(tot.accepted)} · pending {usd(tot.pending)}</div>
        </div>
        <div className={styles.statCard}>
          <div className={styles.statNum} style={tot.pendingDespatch < 0 ? { color: BLUE } : undefined}>{usd(tot.pendingDespatch)}</div>
          <div className={styles.statLbl}>Pending despatch</div>
        </div>
        <div className={styles.statCard}>
          <div className={styles.statNum}>{usd(tot.toReceive)}</div>
          <div className={styles.statLbl}>Total to be received</div>
        </div>
        <div className={styles.statCard}>
          <div className={styles.statNum} style={{ color: STATUS_STYLE.Paid.color }}>{usd(tot.paid)}</div>
          <div className={styles.statLbl}>Paid</div>
        </div>
      </div>

      {adding && !readOnly && (
        <section className={styles.section}>
          <h2 className={styles.sectionTitle}>Add a line · for a vessel or a client that is not on a shipment in the app</h2>
          <div className={styles.card}>
            <div className={styles.grid5} style={{ gridTemplateColumns: 'repeat(6, minmax(0, 1fr))' }}>
              <div className={styles.field}>
                <label className={styles.label}>Vessel *</label>
                <Suggest options={distinct(groups.map(g => g.vessel), suggest.vessel)} className={styles.input} placeholder="e.g. MV Mehmet Aksoy" value={adding.vessel} onChange={v => setAdding(a => ({ ...a, vessel: v }))} autoFocus />
              </div>
              <div className={styles.field}>
                <label className={styles.label}>Client *</label>
                <Suggest options={distinct(lines.map(l => l.client))} className={styles.input} value={adding.client} onChange={v => setAdding(a => ({ ...a, client: v }))} />
              </div>
              <div className={styles.field}>
                <label className={styles.label}>Port of discharge</label>
                <Suggest options={distinct(PORT_NAMES, suggest.port)} className={styles.input} value={adding.port} onChange={v => setAdding(a => ({ ...a, port: v }))} onBlur={e => setAdding(a => (a ? { ...a, port: canonicalPort(e.target.value) } : a))} />
              </div>
              <div className={styles.field}>
                <label className={styles.label}>Volume (t)</label>
                <input className={styles.input} inputMode="decimal" value={adding.tons} onChange={e => setAdding(a => ({ ...a, tons: e.target.value }))} />
              </div>
              <div className={styles.field}>
                <label className={styles.label}>Laytime sent</label>
                <input type="date" className={`${styles.input} ${styles.dateInput}`} value={adding.sent} onChange={e => setAdding(a => ({ ...a, sent: e.target.value }))} />
              </div>
              <div className={styles.field}>
                <label className={styles.label}>Demurrage / despatch (USD)</label>
                <input className={styles.input} placeholder="minus sign for despatch" inputMode="decimal" value={adding.amount} onChange={e => setAdding(a => ({ ...a, amount: e.target.value }))} onKeyDown={e => { if (e.key === 'Enter') addLine() }} />
              </div>
            </div>
            <div className={styles.formRow} style={{ marginTop: 14 }}>
              <button className={styles.btn} onClick={addLine} disabled={busy}>{busy ? 'Adding…' : 'Add line'}</button>
              <button className={styles.ghost} onClick={() => { setAdding(null); setError('') }} disabled={busy}>Cancel</button>
            </div>
          </div>
        </section>
      )}
      {error && <p className={styles.error}>{error}</p>}

      <section className={styles.section}>
        <h2 className={styles.sectionTitle}>
          <span>Urgent cases · sent and not paid, the longest pending first</span>
          {urgent.length > 10 && <button className={styles.small} onClick={() => setAllUrgent(v => !v)}>{allUrgent ? 'Show the first 10' : `Show all ${urgent.length}`}</button>}
        </h2>
        {urgent.length === 0 ? (
          <p className={styles.none}>Nothing sent is waiting for payment.</p>
        ) : (
          <div className={styles.tableWrap}>
            <table className={styles.table}>
              <thead>
                <tr>
                  <th className={styles.th}>Vessel</th>
                  <th className={styles.th}>Client</th>
                  <th className={`${styles.th} ${styles.r}`}>Days pending</th>
                  <th className={`${styles.th} ${styles.r}`}>Demurrage / desp</th>
                  <th className={styles.th}>Status</th>
                </tr>
              </thead>
              <tbody>
                {(allUrgent ? urgent : urgent.slice(0, 10)).map(l => (
                  <tr key={l.key} className={styles.tr}>
                    <td className={styles.td}>{l.vessel}</td>
                    <td className={styles.td} style={{ fontWeight: 700 }}>{l.client}</td>
                    <td className={`${styles.td} ${styles.r}`}>{l.days}</td>
                    <td className={`${styles.td} ${styles.r}`}>{amountCell(l)}</td>
                    <td className={styles.td}><span className={styles.payChip} style={STATUS_STYLE[l.status]}>{l.status}</span></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className={styles.section}>
        <h2 className={styles.sectionTitle}>
          <span>Demurrage control</span>
          <span className={styles.filters}>
            <select className={`${styles.select} ${styles.filterSelect}`} value={fVessel} onChange={e => { setFVessel(e.target.value); setFClient('') }}>
              <option value="">All vessels</option>
              {groups.map(g => <option key={g.key} value={g.key}>{g.vessel}{g.shipment?.laycan ? ` · ${g.shipment.laycan}` : ''}</option>)}
            </select>
            <select className={`${styles.select} ${styles.filterSelect}`} value={fClient} onChange={e => setFClient(e.target.value)}>
              <option value="">All clients</option>
              {clients.map(c => <option key={c} value={c}>{c}</option>)}
            </select>
            <select className={`${styles.select} ${styles.filterSelect}`} value={fStatus} onChange={e => setFStatus(e.target.value)}>
              <option value="">All statuses</option>
              {[NOT_SENT, ...DEMURRAGE_STATUSES].map(s => <option key={s} value={s}>{s}</option>)}
            </select>
            {filtering && <button className={styles.small} onClick={() => { setFVessel(''); setFClient(''); setFStatus('') }}>Clear</button>}
          </span>
        </h2>
        <p className={styles.note}>
          {readOnly
            ? 'read only: this login can see the demurrage control but not change it'
            : 'every field can be typed over · a client with two or more lots on a vessel has one line, on the total volume · client, port and volume show what the sales say until you type something else (empty a field to go back to it) · above zero = demurrage to receive · minus sign = despatch to pay · days pending = today − laytime sent, until the payment date'}
        </p>

        {lines.length === 0 ? (
          <p className={styles.none}>No lines yet. A line appears here for every client on a shipment{readOnly ? '' : '; use + Add line for anything else'}.</p>
        ) : shown.length === 0 ? (
          <p className={styles.none}>No line matches the filter.</p>
        ) : (
          <div className={styles.tableWrap}>
            <table className={`${styles.table} ${styles.payTable}`}>
              <tbody>
                {shownGroups.map(g => {
                  const gt = demurrageTotals(g.lines)
                  return (
                    <Fragment key={g.key}>
                      <tr className={styles.payGroup}>
                        <td colSpan={9}>
                          {g.shipment
                            ? <button className={styles.linkBtn} title="Open the shipment (its name is changed there)" onClick={() => onOpenShipment(g.shipment.id)}><b style={{ color: 'inherit' }}>{g.vessel}</b></button>
                            : locked
                              ? <b>{g.vessel}</b>
                              : <input
                                  key={`${g.key}-v-${g.vessel}`}
                                  className={styles.cell}
                                  style={{ width: 220, fontWeight: 700 }}
                                  defaultValue={g.vessel}
                                  title="The vessel's name: changes it on every line of this vessel"
                                  onBlur={e => renameVessel(g, e.target.value)}
                                  onKeyDown={e => { if (e.key === 'Enter') e.target.blur() }}
                                />}
                          {g.shipment?.laycan ? ` · ${g.shipment.laycan}` : ''} · {g.lines.length} line{g.lines.length !== 1 ? 's' : ''}
                          {gt.pendingDemurrage > 0 && <span style={{ color: RED }}> · demurrage to receive {usd(gt.pendingDemurrage)}</span>}
                          {gt.pendingDespatch < 0 && <span style={{ color: BLUE }}> · despatch to pay {usd(gt.pendingDespatch)}</span>}
                          {gt.paid !== 0 && <span> · paid {usd(gt.paid)}</span>}
                        </td>
                      </tr>
                      {/* the column titles, repeated under every vessel */}
                      <tr>
                        <th className={styles.th}>Client</th>
                        <th className={styles.th}>Port of discharge</th>
                        <th className={`${styles.th} ${styles.r}`}>Volume (t)</th>
                        <th className={styles.th}>Laytime sent</th>
                        <th className={`${styles.th} ${styles.r}`}>Days pending</th>
                        <th className={`${styles.th} ${styles.r}`}>Demurrage / desp (USD)</th>
                        <th className={styles.th}>Payment</th>
                        <th className={styles.th}>Status</th>
                        <th className={styles.th}></th>
                      </tr>
                      {g.lines.map(l => (
                        <tr key={l.key} className={styles.tr}>
                          <td className={styles.td}>
                            <input
                              key={`${l.key}-c-${l.client}`}
                              className={styles.cell}
                              style={{ width: 180, fontWeight: 700 }}
                              defaultValue={l.client}
                              disabled={locked}
                              title={l.fromSales ? `The client on the sales: ${l.salesClient}` : 'The client'}
                              onBlur={e => saveClient(l, e.target.value)}
                              onKeyDown={e => { if (e.key === 'Enter') e.target.blur() }}
                            />
                            {l.fromSales && l.lots > 1 && <div className={styles.soldNote} style={{ color: 'var(--text3)' }}>{l.lots} lots, one line</div>}
                          </td>
                          <td className={styles.td}>
                            <input
                              key={`${l.key}-p-${l.port}`}
                              className={styles.cell}
                              style={{ width: 170 }}
                              defaultValue={l.port}
                              placeholder="—"
                              disabled={locked}
                              list="ops-demurrage-ports"
                              onBlur={e => savePort(l, e.target.value)}
                              onKeyDown={e => { if (e.key === 'Enter') e.target.blur() }}
                            />
                          </td>
                          <td className={`${styles.td} ${styles.r}`}>
                            <input
                              key={`${l.key}-t-${l.tons ?? ''}`}
                              className={`${styles.cell} ${styles.cellQty}`}
                              style={{ width: 104 }}
                              defaultValue={tonsText(l.tons)}
                              placeholder="—"
                              inputMode="decimal"
                              disabled={locked}
                              title={l.fromSales ? `The client's lots on this vessel add up to ${tonsText(l.salesTons)} t` : 'The volume'}
                              onBlur={e => saveTons(l, e.target.value)}
                              onKeyDown={e => { if (e.key === 'Enter') e.target.blur() }}
                            />
                            {l.fromSales && l.typedTons != null && <div className={styles.soldNote} style={{ color: 'var(--text3)' }}>sales: {tonsText(l.salesTons)} t</div>}
                          </td>
                          <td className={styles.td}><DateCell value={l.sent} disabled={locked} onError={setError} onSave={v => save(l, { laytime_sent: v })} /></td>
                          <td className={`${styles.td} ${styles.r}`}>{l.days == null ? '' : l.days}</td>
                          <td className={`${styles.td} ${styles.r}`}>
                            <input
                              key={`${l.key}-a-${l.amount ?? ''}`}
                              className={`${styles.cell} ${styles.cellQty}`}
                              style={{ width: 128, color: l.amount != null && l.amount < 0 ? BLUE : undefined }}
                              defaultValue={amountText(l.amount)}
                              placeholder="—"
                              inputMode="decimal"
                              disabled={locked}
                              title="The result of the laytime calculation: above zero = demurrage to receive, minus sign = despatch to pay"
                              onBlur={e => saveAmount(l, e.target.value)}
                              onKeyDown={e => { if (e.key === 'Enter') e.target.blur() }}
                            />
                            {l.amount != null && l.amount !== 0 && <div className={styles.soldNote} style={{ color: 'var(--text3)' }}>{l.amount < 0 ? 'despatch' : 'demurrage'}</div>}
                          </td>
                          <td className={styles.td}><DateCell value={l.paidOn} disabled={locked} onError={setError} onSave={v => savePaidOn(l, v)} /></td>
                          <td className={styles.td}>
                            <select
                              className={styles.cell}
                              style={{ width: 172, cursor: 'pointer', fontWeight: 700, color: STATUS_STYLE[l.status].color }}
                              value={l.status === NOT_SENT ? '' : l.status}
                              disabled={locked}
                              onChange={e => saveStatus(l, e.target.value)}
                            >
                              {l.status === NOT_SENT && <option value="">{NOT_SENT}</option>}
                              {DEMURRAGE_STATUSES.map(s => <option key={s} value={s}>{s}</option>)}
                            </select>
                          </td>
                          <td className={styles.td}>
                            {!readOnly && !l.fromSales && l.id && (
                              <button
                                className={`${styles.small} ${styles.danger} ${confirmRemove === l.id ? styles.dangerOn : ''}`}
                                title="Remove this line (it was added by hand or loaded from the sheet)"
                                onClick={() => remove(l)} onBlur={() => setConfirmRemove(null)}
                              >
                                {confirmRemove === l.id ? 'Click again' : 'Remove'}
                              </button>
                            )}
                          </td>
                        </tr>
                      ))}
                    </Fragment>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
      <datalist id="ops-demurrage-ports">{distinct(PORT_NAMES, suggest.port).map(p => <option key={p} value={p} />)}</datalist>
    </div>
  )
}
