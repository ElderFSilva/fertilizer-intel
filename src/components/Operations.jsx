import { useState, useEffect, useMemo } from 'react'
import Sidebar from './Sidebar.jsx'
import OpsShipments from './views/OpsShipments.jsx'
import OpsUnallocated from './views/OpsUnallocated.jsx'
import OpsShipmentDetail from './views/OpsShipmentDetail.jsx'
import OpsInvoice from './views/OpsInvoice.jsx'
import OpsInvoiceSettings from './views/OpsInvoiceSettings.jsx'
import OpsActivity from './views/OpsActivity.jsx'
import OpsPayments from './views/OpsPayments.jsx'
import OpsDemurrage from './views/OpsDemurrage.jsx'
import OpsTracking from './views/OpsTracking.jsx'
import OpsVolume from './views/OpsVolume.jsx'
import styles from './views/Ops.module.css'
import { opsLoadAll, breakdownRows } from '../cloudOps.js'
import { paymentLines } from '../opsPayments.js'
import { todayYMD, PAYMENT_TERMS } from '../opsInvoice.js'
import { trackingGroups, trackingTotals, numbersByClient, PROBLEM } from '../opsTracking.js'
import { opsSuggestions } from '../opsSuggest.js'
import { PORT_NAMES } from './views/PortSelect.jsx'

// ── Operations environment ──
// Used by the ops team (role 'ops') and by admin through the sidebar switch.
// Traders open it through the same switch and see everything admin sees, read
// only: no field can be changed and no action button is shown (and the database
// refuses their writes, see ops-demurrage-volume-trader-read.sql).
// Shipments are buckets of sales: the trader logs the sale, ops pulls it into
// a shipment, and the shipment's breakdown is built live from those sales.

function labelForProfile(p) {
  const src = p.email || p.user_email || p.display_name || p.full_name || p.name || p.username || ''
  const m = String(src).match(/trader\s*0*(\d+)/i)
  if (m) return `Trader ${m[1]}`
  if (p.role === 'admin') return 'Admin'
  if (src) return String(src).includes('@') ? String(src).split('@')[0] : String(src)
  return `Trader ${String(p.id).slice(0, 4)}`
}

export default function Operations({ onLogout, role, onSwitchEnv }) {
  const readOnly = role === 'trader'
  const [view, setView] = useState('shipments')   // 'shipments' | 'unallocated' | 'payments' | 'tracking' | 'demurrage' | 'volume' | 'detail' | 'invoice' | 'activity' | 'invsettings'
  const [invoiceParcelId, setInvoiceParcelId] = useState(null)
  const [openId, setOpenId] = useState(null)
  const [target, setTarget] = useState('')        // shipment preselected on the allocation bar
  const [payVessel, setPayVessel] = useState('')  // vessel preselected on the payment tracking filter
  const [data, setData] = useState({ shipments: [], parcels: [], sales: [], profiles: [], invoices: [], issues: [], presets: [], invoiceSettings: {}, invoicesReady: false, payments: [], paymentsReady: false, demurrage: [], demurrageReady: false, volumeHistory: [], tracking: [], trackingReady: false })
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')

  async function reload() {
    try {
      setData(await opsLoadAll({ reader: readOnly }))
      setError('')
    } catch (e) {
      setError(/permission denied|does not exist|schema cache/i.test(String(e?.message || ''))
        ? 'Operations tables are not set up yet, or this login has no access to them.'
        : 'Could not load operations data from the cloud.')
    }
  }

  useEffect(() => {
    let active = true
    ;(async () => { await reload(); if (active) setLoading(false) })()
    return () => { active = false }
  }, [])

  const { shipments, parcels, sales, profiles, invoices, issues, presets, invoiceSettings, invoicesReady, payments, paymentsReady, demurrage, demurrageReady, tracking, trackingReady } = data

  const saleById = useMemo(() => {
    const m = {}; sales.forEach(s => { m[s.id] = s }); return m
  }, [sales])

  const parcelsByShipment = useMemo(() => {
    const m = {}; parcels.forEach(p => { (m[p.shipment_id] = m[p.shipment_id] || []).push(p) }); return m
  }, [parcels])

  const rowsByShipment = useMemo(() => {
    const m = {}
    shipments.forEach(sh => { m[sh.id] = breakdownRows(sh, parcelsByShipment[sh.id] || [], saleById) })
    return m
  }, [shipments, parcelsByShipment, saleById])

  const unallocated = useMemo(() => {
    const taken = new Set(parcels.map(p => p.sale_id))
    return sales.filter(s => !taken.has(s.id))
  }, [sales, parcels])

  // Every lot's payment line (status, due date, delay) — the payment tracking tab, the
  // overdue count on the menu and the Payment Tracking sheet of the Excel export
  const payLines = useMemo(() => paymentLines(shipments, rowsByShipment, payments, invoices, todayYMD()), [shipments, rowsByShipment, payments, invoices])
  const payByParcel = useMemo(() => { const m = {}; payLines.forEach(l => { m[l.parcelId] = l }); return m }, [payLines])

  // Envelopes DHL reports a problem with: the count on the menu
  const docProblems = useMemo(() => trackingTotals(trackingGroups(shipments, rowsByShipment, tracking))[PROBLEM], [shipments, rowsByShipment, tracking])

  // What the typed fields offer: everything typed in them before (see opsSuggest.js)
  const suggest = useMemo(() => ({
    ...opsSuggestions({ shipments, parcels, sales, invoices, presets, settings: invoiceSettings, extra: { ports: PORT_NAMES, paymentTerms: PAYMENT_TERMS } }),
    parcels,
  }), [shipments, parcels, sales, invoices, presets, invoiceSettings])

  const traderNames = useMemo(() => {
    const m = {}
    profiles.forEach(p => { if (p?.id) m[p.id] = labelForProfile(p) })
    return m
  }, [profiles])

  function openShipment(id) { setOpenId(id); setView('detail') }
  function openInvoice(parcelId) { setInvoiceParcelId(parcelId); setView('invoice') }
  function goAllocate(shipmentId) { setTarget(shipmentId || ''); setView('unallocated') }
  function goPayments(shipmentId) { setPayVessel(shipmentId || ''); setView('payments') }
  function nav(v) { setTarget(''); setPayVessel(''); setView(v) }

  const openShipmentRow = shipments.find(s => s.id === openId)
  const invoiceParcel = parcels.find(p => p.id === invoiceParcelId)
  const invoiceShipment = invoiceParcel && shipments.find(s => s.id === invoiceParcel.shipment_id)

  if (loading) {
    return (
      <div style={{ minHeight: '100vh', display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'var(--bg, #0e0f0c)', color: 'var(--text3, #888)', fontFamily: 'DM Mono, monospace', fontSize: 14 }}>
        ◌ Loading operations…
      </div>
    )
  }

  const allocProps = { unallocated, shipments, parcelsByShipment, traderNames, suggest, readOnly, onDone: reload, onOpenShipment: openShipment }

  return (
    <div className={styles.layout}>
      <Sidebar
        view={view === 'detail' || view === 'invoice' ? 'shipments' : view}
        setView={nav}
        onLogout={onLogout}
        role={role}
        env="ops"
        onSwitchEnv={onSwitchEnv}
        badges={{ unallocated: unallocated.length, payments: payLines.filter(l => l.overdue).length, tracking: docProblems }}
      />
      {/* the payment table has 11 columns: it gets a wider page than the other screens */}
      <main className={styles.main} style={view === 'payments' ? { maxWidth: 1560, paddingLeft: 28, paddingRight: 28 } : undefined}>
        {error && <div className={styles.errorBar}>{error}</div>}
        {view === 'shipments' && (
          <OpsShipments
            shipments={shipments}
            rowsByShipment={rowsByShipment}
            unallocated={unallocated}
            history={data.volumeHistory}
            suggest={suggest}
            readOnly={readOnly}
            onOpen={openShipment}
            onChanged={reload}
            allocProps={allocProps}
          />
        )}
        {view === 'unallocated' && (
          <OpsUnallocated {...allocProps} initialTarget={target} standalone />
        )}
        {view === 'detail' && openShipmentRow && (
          <OpsShipmentDetail
            key={openShipmentRow.id}
            shipment={openShipmentRow}
            rows={rowsByShipment[openShipmentRow.id] || []}
            traderNames={traderNames}
            onBack={() => setView('shipments')}
            onChanged={reload}
            onAllocate={() => goAllocate(openShipmentRow.id)}
            invoices={invoices}
            issues={issues}
            invoiceCtx={{ parcels, saleById, presets, settings: invoiceSettings }}
            payByParcel={payByParcel}
            docNumbers={numbersByClient(openShipmentRow.id, tracking)}
            suggest={suggest}
            readOnly={readOnly}
            onPayments={() => goPayments(openShipmentRow.id)}
            onInvoice={openInvoice}
          />
        )}
        {view === 'invoice' && invoiceParcel && invoiceShipment && (
          <OpsInvoice
            key={invoiceParcel.id}
            parcel={invoiceParcel}
            lot={(rowsByShipment[invoiceShipment.id] || []).find(r => r.parcel.id === invoiceParcel.id)}
            suggest={suggest.invoice}
            shipment={invoiceShipment}
            sale={saleById[invoiceParcel.sale_id] || null}
            parcels={parcels}
            saleById={saleById}
            invoices={invoices}
            issues={issues}
            presets={presets}
            settings={invoiceSettings}
            ready={invoicesReady}
            readOnly={readOnly}
            onBack={() => openShipment(invoiceShipment.id)}
            onChanged={reload}
            onSettings={() => setView('invsettings')}
          />
        )}
        {view === 'payments' && (
          <OpsPayments
            key={payVessel}
            shipments={shipments}
            rowsByShipment={rowsByShipment}
            payments={payments}
            invoices={invoices}
            ready={paymentsReady}
            initialVessel={payVessel}
            readOnly={readOnly}
            onOpenShipment={openShipment}
            onChanged={reload}
          />
        )}
        {view === 'tracking' && (
          <OpsTracking
            shipments={shipments}
            rowsByShipment={rowsByShipment}
            records={tracking}
            payments={payments}
            ready={trackingReady}
            readOnly={readOnly}
            onOpenShipment={openShipment}
            onChanged={reload}
          />
        )}
        {view === 'demurrage' && (
          <OpsDemurrage
            shipments={shipments}
            rowsByShipment={rowsByShipment}
            records={demurrage}
            ready={demurrageReady}
            readOnly={readOnly}
            suggest={suggest}
            onOpenShipment={openShipment}
            onChanged={reload}
          />
        )}
        {view === 'volume' && (
          <OpsVolume shipments={shipments} rowsByShipment={rowsByShipment} unallocated={unallocated} history={data.volumeHistory} traderNames={traderNames} />
        )}
        {view === 'activity' && (
          <OpsActivity shipments={shipments} parcels={parcels} saleById={saleById} profiles={profiles} />
        )}
        {view === 'invsettings' && (
          <OpsInvoiceSettings settings={invoiceSettings} ready={invoicesReady} readOnly={readOnly} onChanged={reload} />
        )}
        {view === 'detail' && !openShipmentRow && (
          <p className={styles.none}>Shipment not found. <button className={styles.linkBtn} onClick={() => setView('shipments')}>Back to shipments</button></p>
        )}
      </main>
    </div>
  )
}
