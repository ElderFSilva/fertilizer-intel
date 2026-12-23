import { useState, useEffect, useMemo } from 'react'
import styles from './Ops.module.css'
import { opsLoadAudit, opsErrorText, num, fmtQ, fmtP, fmtN } from '../../cloudOps.js'
import { INVOICE_FIELDS } from '../../opsInvoice.js'

// Activity log: every change made in the Operations environment, with the login
// that made it. The rows are written by the database itself and cannot be
// edited or deleted from the app.

const q = v => (v === null || v === undefined || v === '' ? 'empty' : String(v))
const changed = (o, n, k) => String(o?.[k] ?? '') !== String(n?.[k] ?? '')

function describe(e, ctx) {
  const o = e.old_row || {}, n = e.new_row || {}
  const row = e.op === 'DELETE' ? o : n
  const vesselOf = id => ctx.shipmentById[id]?.vessel || 'a deleted shipment'
  const lotName = r => {
    const s = ctx.saleById[r.sale_id]
    const who = r.sale_id ? (s?.client || 'a sale') : `unsold ${r.unsold_product || 'volume'}`
    return `${who}${r.parcel_no ? ` ${r.parcel_no}` : ''}`
  }

  if (e.tbl === 'shipments') {
    if (e.op === 'INSERT') return `Created shipment ${n.vessel}${n.laycan ? ` · ${n.laycan}` : ''}`
    if (e.op === 'DELETE') return `Deleted shipment ${o.vessel}`
    const parts = []
    if (changed(o, n, 'vessel')) parts.push(`vessel renamed ${q(o.vessel)} → ${q(n.vessel)}`)
    if (changed(o, n, 'laycan')) parts.push(`laycan ${q(o.laycan)} → ${q(n.laycan)}`)
    if (changed(o, n, 'status')) parts.push(`status ${q(o.status)} → ${q(n.status)}`)
    return `Shipment ${o.vessel}: ${parts.join(', ') || 'saved'}`
  }

  if (e.tbl === 'shipment_parcels') {
    const vessel = vesselOf(row.shipment_id)
    if (e.op === 'INSERT') {
      if (!n.sale_id) return `Added unsold volume to ${vessel}: ${n.unsold_product || ''} ${fmtQ(n.final_qty)} t`
      // a row created with its own quantity is a lot split off an existing row
      return num(n.final_qty)
        ? `Split off a new lot on ${vessel}: ${lotName(n)} · ${fmtQ(n.final_qty)} t`
        : `Allocated ${lotName(n)} to ${vessel}`
    }
    if (e.op === 'DELETE') return `Removed ${lotName(o)} from ${vessel}${num(o.final_qty) ? ` (${fmtQ(o.final_qty)} t)` : ''}`
    if (changed(o, n, 'combined_into')) {
      const lead = ctx.parcelById[n.combined_into || o.combined_into]
      const into = lead ? lotName(lead) : 'another lot'
      return n.combined_into ? `Combined ${lotName(o)} into the lot of ${into} on ${vessel}` : `Took ${lotName(o)} out of the lot of ${into} on ${vessel}`
    }
    const parts = []
    if (changed(o, n, 'parcel_no')) parts.push(`reference ${q(o.parcel_no)} → ${q(n.parcel_no)}`)
    if (changed(o, n, 'load_port')) parts.push(`load port ${q(o.load_port)} → ${q(n.load_port)}`)
    if (changed(o, n, 'final_qty')) parts.push(`quantity ${o.final_qty == null ? 'as sold' : fmtQ(o.final_qty)} → ${n.final_qty == null ? 'as sold' : fmtQ(n.final_qty)} t`)
    if (changed(o, n, 'unsold_product')) parts.push(`product ${q(o.unsold_product)} → ${q(n.unsold_product)}`)
    if (changed(o, n, 'unsold_port')) parts.push(`discharge port ${q(o.unsold_port)} → ${q(n.unsold_port)}`)
    if (changed(o, n, 'final_price')) parts.push(`price ${o.final_price == null ? 'as sold' : fmtP(o.final_price)} → ${n.final_price == null ? 'as sold' : fmtP(n.final_price)}`)
    return `${lotName(n)} on ${vessel}: ${parts.join(', ') || 'saved'}`
  }

  if (e.tbl === 'sales') {
    const parts = []
    if (changed(o, n, 'volume')) parts.push(`quantity ${fmtQ(num(o.volume))} → ${fmtQ(num(n.volume))} t`)
    if (changed(o, n, 'donePrice')) parts.push(`price ${fmtP(num(o.donePrice))} → ${fmtP(num(n.donePrice))}`)
    return `Trader's sale ${n.client || ''} updated from Operations: ${parts.join(', ')}`
  }

  if (e.tbl === 'ops_invoices') {
    const p = ctx.parcelById[row.parcel_id]
    const name = p ? lotName(p) : 'a removed lot'
    if (e.op === 'INSERT') return `Started the invoice of ${name}`
    if (e.op === 'DELETE') return `Invoice draft of ${name} removed`
    const keys = Object.keys({ ...(o.data || {}), ...(n.data || {}) }).filter(k => changed(o.data, n.data, k))
    return `Edited the invoice of ${name}: ${keys.map(k => (INVOICE_FIELDS[k] || k).toLowerCase()).join(', ') || 'saved'}`
  }

  if (e.tbl === 'ops_invoice_issues') {
    return `Issued ${n.kind} invoice ${n.number || ''}${n.client ? ` · ${n.client}` : ''} · ${fmtQ(n.quantity)} t @ ${fmtP(n.cfr)} · USD ${fmtN(n.total)}`
  }

  if (e.tbl === 'ops_payments') {
    const p = ctx.parcelById[row.parcel_id]
    const name = p ? `${lotName(p)} on ${vesselOf(p.shipment_id)}` : 'a removed lot'
    if (e.op === 'DELETE') return `Payment line of ${name} removed`
    const LBL = { terms: 'payment terms', bl_date: 'BL date', docs_sent: 'docs sent date', received_on: 'payment received date', received_amount: 'amount received' }
    const parts = Object.keys(LBL).filter(k => changed(o, n, k)).map(k => `${LBL[k]} ${q(o[k])} → ${q(n[k])}`)
    return `Payment of ${name}: ${parts.join(', ') || 'saved'}`
  }

  if (e.tbl === 'ops_demurrage') {
    const sh = ctx.shipmentById?.[row.shipment_id]
    const name = `${row.client || '—'} on ${sh?.vessel || row.vessel || 'a vessel'}${row.port ? ` (${row.port})` : ''}`
    if (e.op === 'DELETE') return `Demurrage line of ${name} removed`
    const LBL = { laytime_sent: 'laytime sent', amount: 'amount', paid_on: 'payment date', status: 'status' }
    const parts = Object.keys(LBL).filter(k => changed(o, n, k)).map(k => `${LBL[k]} ${q(o[k])} → ${q(n[k])}`)
    return `Demurrage of ${name}: ${parts.join(', ') || (e.op === 'INSERT' ? 'line added' : 'saved')}`
  }

  if (e.tbl === 'ops_tracking') {
    const name = `${row.client || '—'} on ${vesselOf(row.shipment_id)}`
    if (e.op === 'INSERT') return `Added DHL number ${n.number} for ${name}`
    if (e.op === 'DELETE') return `Removed DHL number ${o.number} of ${name}`
    return `DHL number of ${name}: ${q(o.number)} → ${q(n.number)}`
  }

  if (e.tbl === 'ops_settings') {
    const keys = Object.keys({ ...(o.value || {}), ...(n.value || {}) }).filter(k => changed(o.value, n.value, k))
    return `Changed the invoice settings${keys.length ? `: ${keys.join(', ').replace(/_/g, ' ')}` : ''}`
  }
  return `${e.tbl} ${e.op.toLowerCase()}`
}

const AREA = { shipments: 'Shipment', shipment_parcels: 'Cargo', sales: 'Sale', ops_invoices: 'Invoice', ops_invoice_issues: 'Invoice issued', ops_settings: 'Settings', ops_payments: 'Payment', ops_demurrage: 'Demurrage', ops_tracking: 'Documents' }

function fmtWhen(ts) {
  const d = new Date(ts)
  if (isNaN(d.getTime())) return String(ts)
  return d.toLocaleString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })
}

export default function OpsActivity({ shipments, parcels, saleById, profiles }) {
  const [rows, setRows] = useState(null)
  const [error, setError] = useState('')
  const [who, setWho] = useState('')
  const [search, setSearch] = useState('')

  async function load() {
    try { setRows(await opsLoadAudit()); setError('') }
    catch (e) { setRows([]); setError(opsErrorText(e, 'Could not load the activity log.')) }
  }
  useEffect(() => { load() }, [])

  const ctx = useMemo(() => {
    const shipmentById = {}, parcelById = {}
    shipments.forEach(s => { shipmentById[s.id] = s })
    parcels.forEach(p => { parcelById[p.id] = p })
    return { shipmentById, parcelById, saleById }
  }, [shipments, parcels, saleById])

  const nameOf = e => e.user_email
    || profiles.find(p => p.id === e.user_id)?.display_name
    || (e.user_id ? `user ${String(e.user_id).slice(0, 8)}` : 'database (SQL editor)')

  const lines = useMemo(() => (rows || []).map(e => ({ id: e.id, when: fmtWhen(e.created_at), who: nameOf(e), area: AREA[e.tbl] || e.tbl, what: describe(e, ctx) })),
    [rows, ctx]) // eslint-disable-line react-hooks/exhaustive-deps
  const people = [...new Set(lines.map(l => l.who))].sort()
  const s = search.trim().toLowerCase()
  const shown = lines.filter(l => (!who || l.who === who) && (!s || `${l.what} ${l.who} ${l.area}`.toLowerCase().includes(s)))

  return (
    <div className={styles.wrap}>
      <header className={styles.header}>
        <div>
          <h1 className={styles.title}>Activity log</h1>
          <p className={styles.sub}>Who changed what in Operations · newest first · recorded by the database, cannot be edited</p>
        </div>
        <button className={styles.ghost} onClick={load}>Refresh</button>
      </header>

      {error && <div className={styles.errorBar}>{error}</div>}

      <section className={styles.section}>
        <h2 className={styles.sectionTitle}>
          <span>{rows === null ? 'Loading…' : `${shown.length} change${shown.length !== 1 ? 's' : ''}${rows.length >= 400 ? ' · latest 400' : ''}`}</span>
          <span className={styles.filters}>
            <select className={`${styles.select} ${styles.filterSelect}`} value={who} onChange={e => setWho(e.target.value)}>
              <option value="">All logins</option>
              {people.map(p => <option key={p} value={p}>{p}</option>)}
            </select>
            <input className={styles.search} placeholder="Search vessel, client, reference…" value={search} onChange={e => setSearch(e.target.value)} />
          </span>
        </h2>
        {rows !== null && shown.length === 0 ? (
          <p className={styles.none}>{rows.length === 0 ? 'Nothing recorded yet. Changes made from now on appear here.' : 'No change matches the filter.'}</p>
        ) : (
          <div className={styles.tableWrap}>
            <table className={styles.table}>
              <thead>
                <tr>
                  <th className={styles.th}>When</th>
                  <th className={styles.th}>Login</th>
                  <th className={styles.th}>Area</th>
                  <th className={styles.th}>Change</th>
                </tr>
              </thead>
              <tbody>
                {shown.map(l => (
                  <tr key={l.id} className={styles.tr}>
                    <td className={`${styles.td} ${styles.dim}`}>{l.when}</td>
                    <td className={styles.td}>{l.who}</td>
                    <td className={`${styles.td} ${styles.dim}`}>{l.area}</td>
                    <td className={styles.td} style={{ whiteSpace: 'normal' }}>{l.what}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  )
}
