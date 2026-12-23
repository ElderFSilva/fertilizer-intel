import { useState, useRef, Fragment } from 'react'
import styles from './Ops.module.css'
import Suggest from './Suggest.jsx'
import { nextRefs, distinct } from '../../opsSuggest.js'
import { opsUpdateShipment, opsDeleteShipment, opsUpdateParcel, opsUnallocate, opsSplitParcel, opsCombineParcels, opsUncombineParcel, opsAddUnsold, opsUpdateUnsold, opsSetLot, opsErrorText, isTBN, sumBy, fmtN, fmtP, fmtT, num, laycanOptions, invoiceStage } from '../../cloudOps.js'
import { exportWorkbookXlsx } from '../../opsExport.js'
import { invoiceTabsForExport } from '../../opsInvoice.js'
import { PORT_NAMES, canonicalPort } from './PortSelect.jsx'

// One shipment: the header ops maintains, and the cargo breakdown built live
// from the sales allocated to it. A sale can be split into lots (one BL each),
// several sales can be combined into one lot, and unsold volume can be added as
// a row of its own. Quantities and prices
// changed here are written onto the trader's sale by the database.
export default function OpsShipmentDetail({ shipment, rows, traderNames, onBack, onChanged, onAllocate, invoices = [], issues = [], onInvoice, invoiceCtx, payByParcel = {}, docNumbers = {}, onPayments, suggest = {}, readOnly = false }) {
  const initial = { vessel: shipment.vessel || '', laycan: shipment.laycan || '', status: shipment.status || 'open' }
  const [form, setForm] = useState(initial)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [saved, setSaved] = useState('')
  const [confirmRemove, setConfirmRemove] = useState(null)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [split, setSplit] = useState(null)        // { id, qty, ref } while a row is being split
  const [unsold, setUnsold] = useState(null)      // the unsold volume form while open: a new one, or the one being edited (it then carries its id)
  const unsoldForm = useRef(null)
  const [combine, setCombine] = useState(null)    // { id, picks: [parcel ids] } while sales are being joined to a row

  const [filter, setFilter] = useState({ client: '', product: '', port: '' })   // what the breakdown table shows

  const dirty = Object.keys(initial).some(k => form[k] !== initial[k])
  const set = (k, v) => { setForm(f => ({ ...f, [k]: v })); setSaved('') }

  const rowOf = {}
  rows.forEach(r => { rowOf[r.parcel.id] = r; (r.parts || []).forEach(x => { rowOf[x.parcel.id] = x }) })
  const nSales = new Set(rows.filter(r => !r.unsold).flatMap(r => (r.parts || [r]).map(x => x.parcel.sale_id))).size
  // Sales that can share a BL with a row: same client, product and discharge port, invoice not issued yet
  const same = (a, b) => (a || '').trim().toLowerCase() === (b || '').trim().toLowerCase()
  const issuedOn = r => ['proforma', 'commercial'].includes(invoiceStage(r.parcel.id, invoices, issues))
  const combinable = r => rows.filter(x => x !== r && !x.unsold && x.sale && same(x.client, r.client) && same(x.product, r.product) && same(x.port, r.port) && !issuedOn(x))
  const productNames = [...new Set(rows.map(r => r.product).filter(Boolean))]
  // the next free number of each reference series already used on this vessel
  const refOptions = nextRefs(suggest.parcels, shipment.id)
  const totTons = rows.reduce((a, r) => a + r.tons, 0)
  const totUsd = rows.reduce((a, r) => a + r.total, 0)
  const ports = [...new Set(rows.map(r => r.port).filter(Boolean))]
  const loads = [...new Set(rows.map(r => r.loadPort).filter(Boolean))]
  const byClient = sumBy(rows, 'client')
  const byProduct = sumBy(rows, 'product')

  // Filter of the breakdown table: by client, product and discharge port
  const choices = key => [...new Set(rows.map(r => r[key]).filter(Boolean))].sort((a, b) => a.localeCompare(b))
  const filtering = !!(filter.client || filter.product || filter.port)
  const shown = rows.filter(r => (!filter.client || r.client === filter.client) && (!filter.product || r.product === filter.product) && (!filter.port || r.port === filter.port))
  const shownTons = shown.reduce((a, r) => a + r.tons, 0)
  const shownUnsold = shown.filter(r => r.unsold).reduce((a, r) => a + r.tons, 0)
  const shownSold = shown.reduce((a, r) => a + r.soldTons, 0)
  const shownUsd = shown.reduce((a, r) => a + r.total, 0)

  async function save() {
    if (!form.vessel.trim()) { setError('Vessel cannot be empty — type the TBN name if not nominated.'); return }
    setBusy(true); setError('')
    try {
      const patch = {}
      Object.keys(initial).forEach(k => { if (form[k] !== initial[k]) patch[k] = form[k] })
      await opsUpdateShipment(shipment.id, patch)
      setSaved(patch.vessel !== undefined && nSales
        ? `✓ Saved. Vessel name updated on ${nSales} sale${nSales !== 1 ? 's' : ''} in the traders' Sales Log.`
        : '✓ Saved.')
      await onChanged()
    } catch (e) {
      setError(opsErrorText(e, 'Could not save the shipment.'))
    }
    setBusy(false)
  }

  async function saveParcel(parcel, field, value) {
    if (field === 'final_qty' || field === 'final_price') {
      // Quantity or price typed by ops: saved on the lot and written onto the trader's sale
      const row = rowOf[parcel.id]
      const typed = num(value)
      const isQty = field === 'final_qty'
      if (!(typed > 0)) { setError(isQty ? 'A quantity cannot be empty. To drop the row, use Remove.' : 'A price cannot be empty.'); await onChanged(); return }
      if (typed === (isQty ? row.tons : row.price)) return
      setError('')
      try { await opsSetLot(parcel.id, isQty ? { qty: typed } : { price: typed }) } catch (e) { setError(opsErrorText(e, isQty ? 'Could not save the quantity.' : 'Could not save the price.')) }
      await onChanged()
      return
    }
    const current = field === 'parcel_no' ? (parcel.parcel_no || '') : (parcel.load_port || '')
    const next = String(value).trim()
    if (next === current) return
    setError('')
    try {
      await opsUpdateParcel(parcel.id, { [field]: next })
    } catch (e) {
      setError(opsErrorText(e, 'Could not save the change.'))
    }
    await onChanged()
  }

  async function remove(parcel) {
    setError('')
    try {
      await opsUnallocate(parcel.id)
      setConfirmRemove(null)
    } catch (e) {
      setError(opsErrorText(e, 'Could not remove the sale from the shipment.'))
    }
    await onChanged()
  }

  async function doSplit() {
    const row = rowOf[split.id]
    const qty = num(split.qty)
    if (!(qty > 0)) { setError('Type the quantity of the new lot.'); return }
    if (qty >= row.tons) { setError(`The new lot must be smaller than this row (${fmtT(row.tons)} t).`); return }
    setBusy(true); setError('')
    try {
      await opsSplitParcel(row.parcel.id, qty, Math.round((row.tons - qty) * 1000) / 1000, split.ref)
      setSplit(null)
    } catch (e) { setError(opsErrorText(e, 'Could not split the row.')) }
    await onChanged()
    setBusy(false)
  }

  async function doCombine() {
    if (!combine.picks.length) { setError('Tick the sales to join to this lot.'); return }
    setBusy(true); setError('')
    try {
      await opsCombineParcels(combine.id, combine.picks)
      setCombine(null)
    } catch (e) { setError(opsErrorText(e, 'Could not combine the sales.')) }
    await onChanged()
    setBusy(false)
  }

  async function separate(parcel) {
    setError('')
    try { await opsUncombineParcel(parcel.id) } catch (e) { setError(opsErrorText(e, 'Could not separate the lot.')) }
    await onChanged()
  }

  // Opens the unsold volume form on an existing unsold row, with what it holds now
  function editUnsold(r) {
    setUnsold({ id: r.parcel.id, product: r.product || '', tons: String(r.tons || ''), load_port: r.parcel.load_port || '', port: r.port || '', ref: r.parcel.parcel_no || '' })
    setSplit(null); setCombine(null); setError('')
    setTimeout(() => unsoldForm.current?.scrollIntoView({ behavior: 'smooth', block: 'center' }), 0)
  }

  async function addUnsold() {
    if (!unsold.product.trim()) { setError('Type the product of the unsold volume.'); return }
    if (!(num(unsold.tons) > 0)) { setError('Type the unsold quantity in tons.'); return }
    setBusy(true); setError('')
    try {
      if (unsold.id) await opsUpdateUnsold(unsold.id, unsold)
      else await opsAddUnsold(shipment.id, unsold)
      setUnsold(null)
    } catch (e) { setError(opsErrorText(e, unsold.id ? 'Could not save the unsold volume.' : 'Could not add the unsold volume.')) }
    await onChanged()
    setBusy(false)
  }

  async function deleteShipment() {
    setBusy(true); setError('')
    try {
      await opsDeleteShipment(shipment.id)
      await onChanged()
      onBack()
    } catch (e) {
      setError(opsErrorText(e, 'Could not delete the shipment.'))
      setBusy(false)
    }
  }

  return (
    <div className={styles.wrap}>
      <header className={styles.header}>
        <div>
          <div className={styles.crumb}><button className={styles.linkBtn} onClick={onBack}>Operations › Shipments</button> › {shipment.vessel}</div>
          <h1 className={styles.title}>{shipment.vessel}{isTBN(shipment.vessel) && <span className={`${styles.pill} ${styles.pillTbn}`} style={{ verticalAlign: 'middle' }}>TBN</span>}</h1>
          <p className={styles.sub}>{shipment.laycan ? `Laycan ${shipment.laycan} · ` : ''}{ports.join(' – ') || 'No discharge port yet'} · {rows.length} lot{rows.length !== 1 ? 's' : ''} · {fmtT(totTons)} t · USD {fmtN(totUsd)}</p>
        </div>
        <div className={styles.headerBtns}>
          <button className={styles.ghost} onClick={() => exportWorkbookXlsx(shipment, rows, { invoices, issues, payments: payByParcel, docNumbers, invoiceTabs: invoiceCtx ? invoiceTabsForExport({ shipment, rows, invoices, issues, ...invoiceCtx }) : [] }).catch(() => setError('Could not create the Excel file. Reload the page and try again.'))} disabled={!rows.length}>Export to Excel</button>
          {onPayments && <button className={styles.ghost} title="Payment tracking of this vessel" onClick={onPayments} disabled={!rows.some(r => !r.unsold)}>Payments</button>}
          {!readOnly && <button className={styles.ghost} onClick={() => { setUnsold({ product: '', tons: '', load_port: loads.length === 1 ? loads[0] : '', port: ports.length === 1 ? ports[0] : '', ref: '' }); setError('') }}>+ Add unsold volume</button>}
          {!readOnly && <button className={styles.ghost} onClick={onAllocate}>+ Allocate sales</button>}
        </div>
      </header>

      <div className={styles.card}>
        {/* read only (trader logins): the shipment's fields are shown, none can be changed */}
        <fieldset disabled={readOnly} style={{ border: 0, padding: 0, margin: 0, minWidth: 0 }}>
        <div className={styles.grid3}>
          <div className={styles.field}>
            <label className={styles.label}>Vessel name · renaming updates every allocated sale</label>
            <Suggest options={suggest.vessel} className={styles.input} value={form.vessel} onChange={v => set('vessel', v)} />
          </div>
          <div className={styles.field}>
            <label className={styles.label}>Laycan</label>
            <select className={styles.select} value={form.laycan} onChange={e => set('laycan', e.target.value)}>
              <option value="">Choose month…</option>
              {laycanOptions(form.laycan).map(m => <option key={m} value={m}>{m}</option>)}
            </select>
          </div>
          <div className={styles.field}>
            <label className={styles.label}>Status</label>
            <select className={styles.select} value={form.status} onChange={e => set('status', e.target.value)}>
              <option value="open">Open</option>
              <option value="closed">Closed</option>
            </select>
          </div>
          <div className={styles.field}>
            <label className={styles.label}>Load ports (from the sales below)</label>
            <input className={`${styles.input} ${styles.readonly}`} value={loads.join(' · ') || '—'} readOnly />
          </div>
          <div className={styles.field}>
            <label className={styles.label}>Discharge ports (from the sales)</label>
            <input className={`${styles.input} ${styles.readonly}`} value={ports.join(' · ') || '—'} readOnly />
          </div>
        </div>
        </fieldset>
        {!readOnly && (
        <div className={styles.formRow}>
          <button className={styles.btn} onClick={save} disabled={busy || !dirty}>{busy ? 'Saving…' : 'Save'}</button>
          {dirty && <button className={styles.ghost} onClick={() => { setForm(initial); setError('') }} disabled={busy}>Undo changes</button>}
          {saved && <span className={styles.success}>{saved}</span>}
          {error && <span className={styles.error}>{error}</span>}
          {rows.length === 0 && (
            <button
              className={`${styles.small} ${styles.danger} ${confirmDelete ? styles.dangerOn : ''}`}
              style={{ marginLeft: 'auto' }}
              onClick={() => (confirmDelete ? deleteShipment() : setConfirmDelete(true))}
              disabled={busy}
            >
              {confirmDelete ? 'Click again to delete this shipment' : 'Delete empty shipment'}
            </button>
          )}
        </div>
        )}
        {readOnly && error && <div className={styles.formRow}><span className={styles.error}>{error}</span></div>}
      </div>

      {unsold && !readOnly && (
        <div className={styles.card} ref={unsoldForm}>
          <div className={styles.cardTitle}>{unsold.id ? `Edit unsold volume on ${shipment.vessel}` : `Add unsold volume to ${shipment.vessel}`}</div>
          <div className={styles.grid5}>
            <div className={styles.field}>
              <label className={styles.label}>Product *</label>
              <Suggest key={unsold.id || 'new'} options={distinct(productNames, suggest.product)} className={styles.input} placeholder="e.g. Amsul GR" value={unsold.product} onChange={v => setUnsold(u => ({ ...u, product: v }))} autoFocus />
            </div>
            <div className={styles.field}>
              <label className={styles.label}>Tons *</label>
              <input className={styles.input} inputMode="decimal" placeholder="e.g. 3000" value={unsold.tons} onChange={e => setUnsold(u => ({ ...u, tons: e.target.value }))} />
            </div>
            <div className={styles.field}>
              <label className={styles.label}>Load port</label>
              <Suggest options={suggest.loadPort} className={styles.input} value={unsold.load_port} onChange={v => setUnsold(u => ({ ...u, load_port: v }))} />
            </div>
            <div className={styles.field}>
              <label className={styles.label}>Discharge port</label>
              <Suggest options={distinct(PORT_NAMES, suggest.port)} className={styles.input} value={unsold.port} onChange={v => setUnsold(u => ({ ...u, port: v }))} onBlur={e => setUnsold(u => (u ? { ...u, port: canonicalPort(e.target.value) } : u))} />
            </div>
            <div className={styles.field}>
              <label className={styles.label}>Reference</label>
              <Suggest options={refOptions} className={styles.input} placeholder="optional" value={unsold.ref} onChange={v => setUnsold(u => ({ ...u, ref: v }))} />
            </div>
          </div>
          <div className={styles.formRow}>
            <button className={styles.btn} onClick={addUnsold} disabled={busy}>{busy ? 'Saving…' : unsold.id ? 'Save changes' : 'Add to the vessel'}</button>
            <button className={styles.ghost} onClick={() => { setUnsold(null); setError('') }} disabled={busy}>Cancel</button>
            {error && <span className={styles.error}>{error}</span>}
          </div>
        </div>
      )}

      <section className={styles.section}>
        <h2 className={styles.sectionTitle}>
          <span>Cargo breakdown · one row per lot (BL)</span>
          <span className={styles.note}>type the final tons or price over the sold figure · the change also goes to the trader's sale · Split divides a row into lots · Combine joins sales into one lot</span>
        </h2>
        {rows.length === 0 ? (
          <p className={styles.none}>Nothing on this shipment yet.{!readOnly && <> <button className={styles.linkBtn} onClick={onAllocate}>Allocate sales →</button></>}</p>
        ) : (
          <>
          <div className={styles.filters} style={{ margin: '4px 0 12px' }}>
            {[['client', 'All clients'], ['product', 'All products'], ['port', 'All discharge ports']].map(([key, all]) => (
              <select key={key} className={`${styles.select} ${styles.filterSelect}`} value={filter[key]} onChange={e => setFilter(f => ({ ...f, [key]: e.target.value }))}>
                <option value="">{all}</option>
                {choices(key).map(v => <option key={v} value={v}>{v}</option>)}
              </select>
            ))}
            {filtering && <button className={styles.small} onClick={() => setFilter({ client: '', product: '', port: '' })}>Clear</button>}
            {filtering && <span className={styles.note}>showing {shown.length} of {rows.length} lots</span>}
          </div>
          <div className={styles.tableWrap}>
            <table className={styles.table}>
              <thead>
                <tr>
                  <th className={styles.th}>Client</th>
                  <th className={styles.th}>Reference</th>
                  <th className={styles.th}>Load</th>
                  <th className={styles.th}>Discharge</th>
                  <th className={styles.th}>Product</th>
                  <th className={`${styles.th} ${styles.r}`}>Tons</th>
                  <th className={`${styles.th} ${styles.r}`}>USD/t</th>
                  <th className={`${styles.th} ${styles.r}`}>Total USD</th>
                  <th className={styles.th}>Trader</th>
                  <th className={styles.th}>Invoice</th>
                  <th className={styles.th}></th>
                </tr>
              </thead>
              <tbody>
                {shown.map(r => (
                  <Fragment key={r.parcel.id}>
                  <tr className={styles.tr}>
                    <td className={styles.td} style={{ fontWeight: 700 }}>{r.unsold ? <span className={`${styles.pill} ${styles.pillTbn}`} style={{ marginLeft: 0 }}>UNSOLD</span> : r.client}</td>
                    <td className={styles.td}>
                      <Suggest
                        options={refOptions}
                        key={`${r.parcel.id}-no-${r.parcel.parcel_no || ''}`}
                        className={`${styles.cell} ${styles.cellNo}`}
                        defaultValue={r.parcel.parcel_no || ''}
                        placeholder="type reference"
                        title="This lot's reference — type to change"
                        disabled={readOnly}
                        onBlur={e => saveParcel(r.parcel, 'parcel_no', e.target.value)}
                        onKeyDown={e => { if (e.key === 'Enter') e.target.blur() }}
                      />
                    </td>
                    <td className={styles.td}>
                      <Suggest
                        options={suggest.loadPort}
                        key={`${r.parcel.id}-lp-${r.parcel.load_port || ''}`}
                        className={`${styles.cell} ${styles.cellPort}`}
                        defaultValue={r.parcel.load_port || ''}
                        placeholder="load port"
                        disabled={readOnly}
                        onBlur={e => saveParcel(r.parcel, 'load_port', e.target.value)}
                        onKeyDown={e => { if (e.key === 'Enter') e.target.blur() }}
                      />
                    </td>
                    <td className={styles.td}>{r.port || '—'}</td>
                    <td className={styles.td}>{r.product || '—'}</td>
                    {r.combined ? (
                      <>
                        <td className={`${styles.td} ${styles.r}`} style={{ fontWeight: 700 }}>{fmtT(r.tons)}<div className={styles.soldNote}>{r.parts.length} sales combined</div></td>
                        <td className={`${styles.td} ${styles.r}`} style={{ fontWeight: 700 }}>{fmtP(r.price)}{r.parts.some(x => x.price !== r.parts[0].price) && <div className={styles.soldNote}>average</div>}</td>
                      </>
                    ) : (
                    <>
                    <td className={`${styles.td} ${styles.r}`}>
                      <input
                        key={`${r.parcel.id}-q-${r.tons}`}
                        className={`${styles.cell} ${styles.cellQty}`}
                        defaultValue={fmtT(r.tons)}
                        inputMode="decimal"
                        title="Final quantity — a change here also updates the trader's sale"
                        disabled={readOnly}
                        onBlur={e => saveParcel(r.parcel, 'final_qty', e.target.value)}
                        onKeyDown={e => { if (e.key === 'Enter') e.target.blur() }}
                      />
                      {r.lots > 1
                        ? <div className={styles.soldNote}>lot {r.lotIndex} of {r.lots} · sold {fmtT(r.saleTons)}</div>
                        : !r.unsold && r.tons !== r.saleTons && <div className={styles.soldNote}>sold {fmtT(r.saleTons)}</div>}
                    </td>
                    <td className={`${styles.td} ${styles.r}`}>
                      {r.unsold ? '—' : (
                        <>
                          <input
                            key={`${r.parcel.id}-p-${r.price}`}
                            className={`${styles.cell} ${styles.cellPrice}`}
                            defaultValue={fmtP(r.price)}
                            inputMode="decimal"
                            title="Final price — a change here also updates the trader's sale"
                            disabled={readOnly}
                        onBlur={e => saveParcel(r.parcel, 'final_price', e.target.value)}
                            onKeyDown={e => { if (e.key === 'Enter') e.target.blur() }}
                          />
                          {r.price !== r.salePrice && <div className={styles.soldNote}>sold {fmtP(r.salePrice)}</div>}
                        </>
                      )}
                    </td>
                    </>
                    )}
                    <td className={`${styles.td} ${styles.r}`}>{r.unsold ? '—' : fmtN(r.total)}</td>
                    <td className={`${styles.td} ${styles.dim}`}>{r.combined ? [...new Set(r.parts.map(x => (x.sale ? (traderNames[x.sale.trader_id] || 'Trader') : '—')))].join(', ') : r.sale ? (traderNames[r.sale.trader_id] || 'Trader') : '—'}</td>
                    <td className={styles.td}>
                      {!r.unsold && (() => {
                        const st = invoiceStage(r.parcel.id, invoices, issues)
                        return (
                          <span style={{ display: 'inline-flex', gap: 8, alignItems: 'center' }}>
                            {st && <span className={`${styles.pill} ${st === 'commercial' ? styles.pillOpen : st === 'proforma' ? styles.pillPro : styles.pillClosed}`}>{st}</span>}
                            <button className={styles.small} onClick={() => onInvoice && onInvoice(r.parcel.id)}>{st ? 'Open' : 'Invoice'}</button>
                          </span>
                        )
                      })()}
                    </td>
                    <td className={styles.td}>
                      {!readOnly && (<>
                      {r.unsold && <button className={styles.small} style={{ marginRight: 6 }} title="Change the product, tons, ports or reference of this unsold volume" onClick={() => editUnsold(r)}>Edit</button>}
                      {!r.combined && <button className={styles.small} style={{ marginRight: 6 }} title="Split this row into two lots, each with its own reference and BL" onClick={() => { setSplit({ id: r.parcel.id, qty: '', ref: '' }); setCombine(null); setError('') }}>Split</button>}
                      {!r.unsold && r.sale && <button className={styles.small} style={{ marginRight: 6 }} title="Join other sales of this client to this row: one reference, one BL, one invoice" onClick={() => { setCombine({ id: r.parcel.id, picks: [] }); setSplit(null); setError('') }}>Combine</button>}
                      {r.combined ? (
                        <button className={styles.small} title="Back to one row per sale. This row keeps the reference and the invoice." onClick={() => separate(r.parcel)}>Separate</button>
                      ) : (
                      <button
                        className={`${styles.small} ${styles.danger} ${confirmRemove === r.parcel.id ? styles.dangerOn : ''}`}
                        title={r.unsold ? 'Remove this unsold volume from the vessel.' : r.lots > 1 ? 'Remove this lot. The other lots of the sale stay.' : 'Send this sale back to Unallocated. The sale itself is not deleted.'}
                        onClick={() => (confirmRemove === r.parcel.id ? remove(r.parcel) : setConfirmRemove(r.parcel.id))}
                        onBlur={() => setConfirmRemove(null)}
                      >
                        {confirmRemove === r.parcel.id ? 'Click again' : 'Remove'}
                      </button>
                      )}
                      </>)}
                    </td>
                  </tr>
                  {r.combined && r.parts.map((x, k) => (
                    <tr key={x.parcel.id} className={styles.tr}>
                      <td className={`${styles.td} ${styles.dim}`} colSpan={5} style={{ paddingLeft: 28 }}>↳ sale {k + 1} of {r.parts.length}{x.sale?.date ? ` · sold ${x.sale.date}` : ''}{x.lots > 1 ? ` · lot ${x.lotIndex} of ${x.lots} of that sale` : ''}</td>
                      <td className={`${styles.td} ${styles.r}`}>
                        <input
                          key={`${x.parcel.id}-q-${x.tons}`}
                          className={`${styles.cell} ${styles.cellQty}`}
                          defaultValue={fmtT(x.tons)}
                          inputMode="decimal"
                          title="Final quantity of this sale — a change here also updates the trader's sale"
                          disabled={readOnly}
                        onBlur={e => saveParcel(x.parcel, 'final_qty', e.target.value)}
                          onKeyDown={e => { if (e.key === 'Enter') e.target.blur() }}
                        />
                        {x.lots === 1 && x.tons !== x.saleTons && <div className={styles.soldNote}>sold {fmtT(x.saleTons)}</div>}
                      </td>
                      <td className={`${styles.td} ${styles.r}`}>
                        <input
                          key={`${x.parcel.id}-p-${x.price}`}
                          className={`${styles.cell} ${styles.cellPrice}`}
                          defaultValue={fmtP(x.price)}
                          inputMode="decimal"
                          title="Final price of this sale — a change here also updates the trader's sale"
                          disabled={readOnly}
                        onBlur={e => saveParcel(x.parcel, 'final_price', e.target.value)}
                          onKeyDown={e => { if (e.key === 'Enter') e.target.blur() }}
                        />
                        {x.price !== x.salePrice && <div className={styles.soldNote}>sold {fmtP(x.salePrice)}</div>}
                      </td>
                      <td className={`${styles.td} ${styles.r} ${styles.dim}`}>{fmtN(x.total)}</td>
                      <td className={`${styles.td} ${styles.dim}`}>{x.sale ? (traderNames[x.sale.trader_id] || 'Trader') : '—'}</td>
                      <td className={styles.td}></td>
                      <td className={styles.td}>
                        {k > 0 && !readOnly && <button className={styles.small} title="Take this sale out of the lot: it becomes a row of its own again, with no reference" onClick={() => separate(x.parcel)}>Take out</button>}
                      </td>
                    </tr>
                  ))}
                  {combine?.id === r.parcel.id && (() => {
                    const options = combinable(r)
                    return (
                      <tr className={styles.tr}>
                        <td className={styles.td} colSpan={11}>
                          <div className={styles.splitBar}>
                            {options.length === 0 ? (
                              <span>No other sale on this vessel can share a BL with this row: it takes the same client, product and discharge port, and an invoice not issued yet.</span>
                            ) : (
                              <>
                                <span>Join to {r.client}{r.lgRef ? ` · ${r.lgRef}` : ''} (one reference, one BL, one invoice):</span>
                                {options.map(x => (
                                  <label key={x.parcel.id} style={{ display: 'inline-flex', gap: 6, alignItems: 'center', cursor: 'pointer' }}>
                                    <input type="checkbox" checked={combine.picks.includes(x.parcel.id)} onChange={e => setCombine(c => ({ ...c, picks: e.target.checked ? [...c.picks, x.parcel.id] : c.picks.filter(id => id !== x.parcel.id) }))} />
                                    {x.lgRef || 'no reference'} · {fmtT(x.tons)} t @ {fmtP(x.price)}
                                  </label>
                                ))}
                                <button className={styles.btn} onClick={doCombine} disabled={busy}>Combine</button>
                              </>
                            )}
                            <button className={styles.ghost} onClick={() => { setCombine(null); setError('') }} disabled={busy}>{options.length ? 'Cancel' : 'Close'}</button>
                            {error && <span className={styles.error}>{error}</span>}
                          </div>
                        </td>
                      </tr>
                    )
                  })()}
                  {split?.id === r.parcel.id && (
                    <tr className={styles.tr}>
                      <td className={styles.td} colSpan={11}>
                        <div className={styles.splitBar}>
                          <span>Split {r.unsold ? 'unsold volume' : r.client} · {fmtT(r.tons)} t → new lot of</span>
                          <input className={`${styles.input} ${styles.splitInput}`} inputMode="decimal" placeholder="tons" autoFocus value={split.qty} onChange={e => setSplit(s => ({ ...s, qty: e.target.value }))} onKeyDown={e => { if (e.key === 'Enter') doSplit() }} />
                          <span>reference</span>
                          <Suggest options={refOptions} className={`${styles.input} ${styles.splitRef}`} placeholder="e.g. LG261101-5" value={split.ref} onChange={v => setSplit(s => ({ ...s, ref: v }))} onKeyDown={e => { if (e.key === 'Enter') doSplit() }} />
                          <span className={styles.dim}>this row keeps {num(split.qty) > 0 && num(split.qty) < r.tons ? fmtT(r.tons - num(split.qty)) : '…'} t</span>
                          <button className={styles.btn} onClick={doSplit} disabled={busy}>Split</button>
                          <button className={styles.ghost} onClick={() => { setSplit(null); setError('') }} disabled={busy}>Cancel</button>
                          {error && <span className={styles.error}>{error}</span>}
                        </div>
                      </td>
                    </tr>
                  )}
                  </Fragment>
                ))}
                <tr>
                  <td className={`${styles.td} ${styles.tot}`} colSpan={5}>{filtering ? 'TOTAL SHOWN' : 'TOTAL'} · {shown.length} lot{shown.length !== 1 ? 's' : ''}{shownUnsold > 0 ? ` · of which unsold ${fmtT(shownUnsold)} t` : ''}</td>
                  <td className={`${styles.td} ${styles.tot} ${styles.r}`}>{fmtT(shownTons)}{shownTons - shownUnsold !== shownSold && <div className={styles.soldNote}>sold {fmtT(shownSold)}</div>}</td>
                  <td className={`${styles.td} ${styles.tot}`}></td>
                  <td className={`${styles.td} ${styles.tot} ${styles.r}`}>{fmtN(shownUsd)}</td>
                  <td className={`${styles.td} ${styles.tot}`} colSpan={3}></td>
                </tr>
              </tbody>
            </table>
          </div>
          </>
        )}
      </section>

      {rows.length > 0 && (
        <div className={styles.grid2}>
          {[['By client', 'Client', byClient], ['By product', 'Product', byProduct]].map(([title, head, list]) => (
            <section key={title} className={styles.section}>
              <h2 className={styles.sectionTitle}>{title}</h2>
              <table className={styles.table}>
                <thead>
                  <tr>
                    <th className={styles.th}>{head}</th>
                    <th className={`${styles.th} ${styles.r}`}>Tons</th>
                    <th className={`${styles.th} ${styles.r}`}>Share</th>
                  </tr>
                </thead>
                <tbody>
                  {list.map(x => (
                    <tr key={x.name} className={styles.tr}>
                      <td className={styles.td}>{x.name}</td>
                      <td className={`${styles.td} ${styles.r}`}>{fmtT(x.tons)}</td>
                      <td className={`${styles.td} ${styles.r} ${styles.dim}`}>{totTons ? (x.tons / totTons * 100).toFixed(1) : '0.0'}%</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </section>
          ))}
        </div>
      )}
    </div>
  )
}
