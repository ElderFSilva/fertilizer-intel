import { useState } from 'react'
import PortSelect from './PortSelect.jsx'
import { buildSalesStats, SALE_PRODUCTS } from '../../sales.js'
import { exportSalesXlsx, exportSalesPdf } from '../../salesExport.js'
import styles from './Sales.module.css'

function formatDate(dateStr) {
  if (!dateStr) return '—'
  const d = new Date(dateStr + 'T00:00:00')
  if (!isNaN(d.getTime())) return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
  return dateStr
}

// Tons: always 3 decimals, the same figure Operations shows for the sale
const TONS = { minimumFractionDigits: 3, maximumFractionDigits: 3 }
function formatVolume(val) {
  const num = parseFloat(val)
  if (isNaN(num)) return val || '—'
  return num.toLocaleString('en-US', TONS)
}

function parseDate(dateStr) {
  if (!dateStr) return new Date(0)
  const iso = new Date(dateStr + 'T00:00:00')
  if (!isNaN(iso.getTime())) return iso
  return new Date(0)
}

// Today's date as YYYY-MM-DD using LOCAL components (never toISOString, which
// shifts the day for Brazil/UTC-3 and would mis-file the deal's week).
function todayYMD() {
  const d = new Date()
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

function emptyForm() {
  return {
    date: todayYMD(),
    client: '', product: 'Amsul GR', volume: '', donePrice: '',
    laycan: '', vessel: '', port: '',
    offerPrice: '', bidPrice: '', linkedDemandId: ''
  }
}

export default function Sales({ calls, sales = [], onAddSale, onDeleteSale, onEditSale, role, traderNames = {} }) {
  const isAdmin = role === 'admin'
  const [form, setForm] = useState(emptyForm())
  const [editingId, setEditingId] = useState(null)
  const [error, setError] = useState('')
  const [saved, setSaved] = useState(false)
  const [showOptional, setShowOptional] = useState(false)
  const [busy, setBusy] = useState(false)

  // Search + filters for the log; stats and exports follow the filtered set
  const [search, setSearch] = useState('')
  const [fProduct, setFProduct] = useState('')
  const [fPort, setFPort] = useState('')
  const [fTrader, setFTrader] = useState('')
  const [fFrom, setFFrom] = useState('')
  const [fTo, setFTo] = useState('')
  const [showFilters, setShowFilters] = useState(false)

  // Known client spellings, most-used first, so normalization snaps to the
  // spelling the desk actually uses (exact-match rule: trim/case/whitespace only).
  const normKey = v => (v || '').trim().replace(/\s+/g, ' ').toLowerCase()
  const clientCounts = {}
  calls.forEach(c => { if (c.client) clientCounts[c.client] = (clientCounts[c.client] || 0) + 1 })
  const clientNames = Object.keys(clientCounts).sort((a, b) => (clientCounts[b] - clientCounts[a]) || a.localeCompare(b))
  const canonicalClient = name => {
    const t = (name || '').trim().replace(/\s+/g, ' ')
    if (!t) return t
    const hit = clientNames.find(k => normKey(k) === normKey(t))
    return hit || t
  }

  // Build demand options for the selected client (to optionally link).
  // When editing, the sale's own linked demand must remain selectable.
  const linkedDemandIds = new Set(
    sales.filter(s => s.id !== editingId).map(s => s.linkedDemandId).filter(Boolean)
  )
  const clientDemands = []
  if (form.client) {
    calls
      .filter(c => normKey(c.client) === normKey(form.client))
      .sort((a, b) => parseDate(b.date) - parseDate(a.date))
      .forEach(c => {
        (c.demandRows || []).forEach((r, idx) => {
          const did = r.id || `${c.id}-${idx}`
          const hasContent = r.product || r.volume || r.port || r.priceTarget
          if (hasContent && !linkedDemandIds.has(did)) {
            clientDemands.push({
              id: did,
              label: `${formatDate(c.date)} · ${r.product || '?'} ${r.volume || '?'}t ${r.port || ''} @ ${r.priceTarget || '?'}${r.laycan ? ` · ${r.laycan}` : ''}`
            })
          }
        })
      })
  }

  const saleDateOf = s => s.date || (s.created_at ? String(s.created_at).slice(0, 10) : '')
  const portOptions = [...new Set(sales.map(s => s.port).filter(Boolean))].sort()
  const traderOptions = isAdmin ? [...new Set(sales.map(s => s.trader_id).filter(Boolean))].map(id => ({ id, name: traderNames[id] || 'Trader' })).sort((a, b) => a.name.localeCompare(b.name)) : []
  const activeFilters = [fProduct, fPort, fTrader, fFrom, fTo].filter(Boolean).length

  const filteredSales = sales.filter(s => {
    if (search) {
      const q = search.toLowerCase()
      const hay = [s.client, s.vessel, s.port, s.laycan, s.product, isAdmin ? traderNames[s.trader_id] : ''].map(x => (x || '').toLowerCase())
      if (!hay.some(h => h.includes(q))) return false
    }
    if (fProduct && s.product !== fProduct) return false
    if (fPort && s.port !== fPort) return false
    if (fTrader && s.trader_id !== fTrader) return false
    const d = saleDateOf(s)
    if (fFrom && d < fFrom) return false
    if (fTo && d > fTo) return false
    return true
  })
  const filtersActive = Boolean(search) || activeFilters > 0
  function clearFilters() { setSearch(''); setFProduct(''); setFPort(''); setFTrader(''); setFFrom(''); setFTo('') }

  const stats = buildSalesStats(filteredSales)

  const exportOpts = () => ({
    isAdmin, traderNames,
    filters: { search, product: fProduct, port: fPort, trader: fTrader ? (traderNames[fTrader] || 'Trader') : '', dateFrom: fFrom, dateTo: fTo },
  })

  // Show newest deal first by deal date; fall back to created_at for any
  // legacy sale that predates the date field.
  const sortedSales = [...filteredSales].sort((a, b) => {
    const da = a.date ? parseDate(a.date).getTime() : (a.created_at ? new Date(a.created_at).getTime() : 0)
    const db = b.date ? parseDate(b.date).getTime() : (b.created_at ? new Date(b.created_at).getTime() : 0)
    return db - da
  })

  function set(field, val) { setForm(f => ({ ...f, [field]: val })) }

  function startEdit(s) {
    setEditingId(s.id)
    setForm({
      date: s.date || (s.created_at ? String(s.created_at).slice(0, 10) : todayYMD()),
      client: s.client || '',
      product: s.product || 'Amsul GR',
      volume: s.volume ?? '',
      donePrice: s.donePrice ?? '',
      laycan: s.laycan || '',
      vessel: s.vessel || '',
      port: s.port || '',
      offerPrice: s.offerPrice ?? '',
      bidPrice: s.bidPrice ?? '',
      linkedDemandId: s.linkedDemandId || '',
    })
    setShowOptional(Boolean(s.offerPrice || s.bidPrice || s.linkedDemandId))
    setError('')
    window.scrollTo({ top: 0, behavior: 'smooth' })
  }

  function cancelEdit() {
    setEditingId(null)
    setForm(emptyForm())
    setShowOptional(false)
    setError('')
  }

  async function handleSave() {
    if (!form.date) { setError('Deal date is required.'); return }
    if (!form.client.trim()) { setError('Client is required.'); return }
    if (!form.product) { setError('Product is required.'); return }
    if (!form.volume) { setError('Volume is required.'); return }
    if (!form.donePrice) { setError('Done price is required.'); return }
    if (!form.laycan) { setError('Laycan date is required.'); return }
    if (!form.vessel.trim()) { setError('Vessel name is required.'); return }
    if (!form.port) { setError('Port is required.'); return }

    setBusy(true)
    try {
      // Normalized copy: covers save-by-Enter before the blur handler ran
      const clean = { ...form, client: canonicalClient(form.client) }
      if (editingId) {
        await onEditSale(editingId, clean)
      } else {
        await onAddSale(clean)
      }
      setEditingId(null)
      setForm(emptyForm())
      setShowOptional(false)
      setError('')
      setSaved(true)
      setTimeout(() => setSaved(false), 2500)
    } catch (e) {
      setError(editingId ? 'Could not update the sale in the cloud.' : 'Could not save the sale to the cloud.')
    }
    setBusy(false)
  }

  async function handleDelete(id) {
    try {
      await onDeleteSale(id)
      if (id === editingId) cancelEdit()
    } catch (e) {
      // A sale that operations has put on a shipment cannot be deleted
      setError(/shipment_parcels/.test(String(e?.message || ''))
        ? 'This sale is allocated to a shipment. Ask operations to remove it from the shipment first.'
        : 'Could not delete the sale.')
    }
  }

  return (
    <div className={styles.wrap}>
      <header className={styles.header}>
        <div>
          <h1 className={styles.title}>Sales Log</h1>
          <p className={styles.sub}>{sales.length} deal{sales.length !== 1 ? 's' : ''} recorded</p>
        </div>
      </header>

      {/* Quick-add form — traders only (admin environment is read-only) */}
      {!isAdmin && (
      <section className={styles.section}>
        <h2 className={styles.sectionTitle}>{editingId ? '✎ Edit Sale' : '⊕ Log a Sale'}</h2>
        <div className={styles.quickAdd}>
          {/* Required fields */}
          <div className={styles.coreGrid}>
            <div className={styles.field}>
              <label className={styles.label}>Deal Date *</label>
              <input type="date" className={styles.input} value={form.date} max={todayYMD()} onChange={e => set('date', e.target.value)} />
            </div>
            <div className={styles.field}>
              <label className={styles.label}>Client *</label>
              <input className={styles.input} list="client-names" placeholder="Client" value={form.client} onChange={e => set('client', e.target.value)} onBlur={e => set('client', canonicalClient(e.target.value))} />
              <datalist id="client-names">
                {[...clientNames].sort((a, b) => a.localeCompare(b)).map(n => <option key={n} value={n} />)}
              </datalist>
            </div>
            <div className={styles.field}>
              <label className={styles.label}>Product *</label>
              <select className={styles.input} value={form.product} onChange={e => set('product', e.target.value)}>
                {/* a sale stored under a retired label (e.g. "MC 20%") keeps showing it when edited */}
                {(form.product && !SALE_PRODUCTS.includes(form.product) ? [...SALE_PRODUCTS, form.product] : SALE_PRODUCTS).map(p => <option key={p} value={p}>{p}</option>)}
              </select>
            </div>
            <div className={styles.field}>
              <label className={styles.label}>Volume (T) *</label>
              <input type="number" step="0.001" min="0" className={styles.input} placeholder="5,000.000" value={form.volume} onChange={e => set('volume', e.target.value)} />
            </div>
            <div className={styles.field}>
              <label className={styles.label}>Done Price *</label>
              <input className={styles.input} placeholder="e.g. 250" value={form.donePrice} onChange={e => set('donePrice', e.target.value)} />
            </div>
            <div className={styles.field}>
              <label className={styles.label}>Laycan *</label>
              <input className={styles.input} value={form.laycan} placeholder="e.g. Jul 15-30" onChange={e => set('laycan', e.target.value)} />
            </div>
            <div className={styles.field}>
              <label className={styles.label}>Vessel *</label>
              <input className={styles.input} placeholder="Vessel name" value={form.vessel} onChange={e => set('vessel', e.target.value)} />
            </div>
            <div className={styles.field}>
              <label className={styles.label}>Port *</label>
              <PortSelect value={form.port} onChange={val => set('port', val)} />
            </div>
          </div>

          {/* Optional toggle */}
          <button type="button" className={styles.optionalToggle} onClick={() => setShowOptional(s => !s)}>
            {showOptional ? '− Hide' : '+ Add'} offer price, bid price & link to demand
          </button>

          {showOptional && (
            <div className={styles.optionalGrid}>
              <div className={styles.field}>
                <label className={styles.label}>Offer Price</label>
                <input className={styles.input} placeholder="Your offer" value={form.offerPrice} onChange={e => set('offerPrice', e.target.value)} />
              </div>
              <div className={styles.field}>
                <label className={styles.label}>Bid Price</label>
                <input className={styles.input} placeholder="Their bid" value={form.bidPrice} onChange={e => set('bidPrice', e.target.value)} />
              </div>
              <div className={styles.field} style={{ gridColumn: 'span 2' }}>
                <label className={styles.label}>Link to Demand {form.client ? '' : '(select client first)'}</label>
                <select className={styles.input} value={form.linkedDemandId} onChange={e => set('linkedDemandId', e.target.value)} disabled={!form.client || clientDemands.length === 0}>
                  <option value="">{clientDemands.length === 0 ? 'No demands logged for this client' : '— None —'}</option>
                  {clientDemands.map(d => <option key={d.id} value={d.id}>{d.label}</option>)}
                </select>
              </div>
            </div>
          )}

          {error && <p className={styles.error}>{error}</p>}
          {saved && <p className={styles.success}>✓ Sale saved!</p>}

          <div style={{ display: 'flex', gap: 10 }}>
            <button className={styles.saveBtn} onClick={handleSave} disabled={busy} style={{ flex: 1 }}>
              {busy ? 'Saving…' : editingId ? '✓ Update Sale' : '◈ Log Sale'}
            </button>
            {editingId && (
              <button
                type="button"
                onClick={cancelEdit}
                disabled={busy}
                style={{ fontFamily: 'DM Mono, monospace', fontSize: 13, cursor: 'pointer', padding: '0 18px', borderRadius: 8, border: '1px solid var(--border2, #33362a)', background: 'transparent', color: 'var(--text2, #bbb)' }}
              >
                ✕ Cancel
              </button>
            )}
          </div>
        </div>
      </section>
      )}

      {/* Search, filters, export */}
      {sales.length > 0 && (
        <section className={styles.section}>
          <div className={styles.searchBar}>
            <input className={styles.search} placeholder="Search client, vessel, port, laycan…" value={search} onChange={e => setSearch(e.target.value)} />
            <button className={`${styles.filterToggle} ${activeFilters ? styles.filterToggleActive : ''}`} onClick={() => setShowFilters(v => !v)}>
              ⚙ Filters{activeFilters > 0 && <span className={styles.filterBadge}>{activeFilters}</span>}
            </button>
            {filtersActive && <button className={styles.clearBtn} onClick={clearFilters}>✕ Clear</button>}
            <span className={styles.showing}>showing {filteredSales.length} of {sales.length}</span>
            <span className={styles.exportGroup}>
              <button className={styles.exportBtn} disabled={!filteredSales.length} onClick={() => exportSalesXlsx(sortedSales, exportOpts())}>↓ Excel</button>
              <button className={styles.exportBtn} disabled={!filteredSales.length} onClick={() => { if (!exportSalesPdf(sortedSales, exportOpts())) setError('Pop-up blocked — allow pop-ups for this site to export the PDF.') }}>↓ PDF</button>
            </span>
          </div>
          {showFilters && (
            <div className={styles.filterBar}>
              <div className={styles.filterField}>
                <label className={styles.filterLabel}>Product</label>
                <select className={styles.filterSelect} value={fProduct} onChange={e => setFProduct(e.target.value)}>
                  <option value="">All</option>
                  {SALE_PRODUCTS.map(p => <option key={p} value={p}>{p}</option>)}
                </select>
              </div>
              <div className={styles.filterField}>
                <label className={styles.filterLabel}>Port</label>
                <select className={styles.filterSelect} value={fPort} onChange={e => setFPort(e.target.value)}>
                  <option value="">All</option>
                  {portOptions.map(p => <option key={p} value={p}>{p}</option>)}
                </select>
              </div>
              {isAdmin && (
                <div className={styles.filterField}>
                  <label className={styles.filterLabel}>Trader</label>
                  <select className={styles.filterSelect} value={fTrader} onChange={e => setFTrader(e.target.value)}>
                    <option value="">All</option>
                    {traderOptions.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}
                  </select>
                </div>
              )}
              <div className={styles.filterField}>
                <label className={styles.filterLabel}>Deal date from</label>
                <input type="date" className={styles.filterSelect} value={fFrom} onChange={e => setFFrom(e.target.value)} />
              </div>
              <div className={styles.filterField}>
                <label className={styles.filterLabel}>Deal date to</label>
                <input type="date" className={styles.filterSelect} value={fTo} onChange={e => setFTo(e.target.value)} />
              </div>
            </div>
          )}
        </section>
      )}

      {/* Stats (of the filtered set) */}
      {stats && (
        <section className={styles.section}>
          <h2 className={styles.sectionTitle}>◎ Performance{filtersActive ? ' — filtered' : ''}</h2>
          <div className={styles.statsGrid}>
            <div className={styles.statCard}>
              <div className={styles.statNum}>{stats.totalDeals}</div>
              <div className={styles.statLbl}>Total Deals</div>
            </div>
            <div className={styles.statCard}>
              <div className={styles.statNum}>{stats.totalVolume.toLocaleString('en-US', TONS)}</div>
              <div className={styles.statLbl}>Total Volume (T)</div>
            </div>
            <div className={styles.statCard}>
              <div className={styles.statNum}>{stats.avgSpread != null ? stats.avgSpread.toFixed(1) : '—'}</div>
              <div className={styles.statLbl}>Avg Spread (offer−done)</div>
            </div>
          </div>

          {stats.productStats.length > 0 && (
            <div className={styles.productStats}>
              {stats.productStats.map(p => (
                <div key={p.product} className={styles.productStatRow}>
                  <span className={styles.productStatName}>{p.product}</span>
                  <span className={styles.productStatVol}>{p.volume.toLocaleString('en-US', TONS)} T</span>
                  <span className={styles.productStatDeals}>{p.deals} deal{p.deals !== 1 ? 's' : ''}</span>
                  <span className={styles.productStatDone}>{p.avgDone != null ? `avg ${p.avgDone}` : '—'}</span>
                </div>
              ))}
            </div>
          )}
        </section>
      )}

      {/* Sales log */}
      <section className={styles.section}>
        <h2 className={styles.sectionTitle}>◧ Recorded Sales</h2>
        {sales.length === 0 ? (
          <p className={styles.none}>No sales logged yet.</p>
        ) : sortedSales.length === 0 ? (
          <p className={styles.none}>No sales match the current search/filters.</p>
        ) : (
          <div className={styles.tableWrap}>
            <table className={styles.table}>
              <thead>
                <tr>
                  <th className={styles.th}>Date</th>
                  <th className={styles.th}>Laycan</th>
                  <th className={styles.th}>Client</th>
                  {isAdmin && <th className={styles.th}>Trader</th>}
                  <th className={styles.th}>Product</th>
                  <th className={styles.th}>Volume</th>
                  <th className={styles.th}>Vessel</th>
                  <th className={styles.th}>Port</th>
                  <th className={styles.th}>Offer</th>
                  <th className={styles.th}>Bid</th>
                  <th className={styles.th} style={{ color: 'var(--accent)' }}>Done</th>
                  {!isAdmin && <th className={styles.th}></th>}
                </tr>
              </thead>
              <tbody>
                {sortedSales.map(s => (
                  <tr key={s.id} className={styles.tr}>
                    <td className={styles.td}>{formatDate(s.date)}</td>
                    <td className={styles.td}>{s.laycan || '—'}</td>
                    <td className={styles.td} style={{ fontWeight: 700 }}>{s.client}</td>
                    {isAdmin && (
                      <td className={styles.td}>
                        <span style={{ fontSize: 10, fontFamily: 'DM Mono, monospace', color: 'var(--accent, #c8f060)', border: '1px solid var(--accent, #c8f060)', borderRadius: 4, padding: '1px 6px', whiteSpace: 'nowrap' }}>
                          {traderNames[s.trader_id] || 'Trader'}
                        </span>
                      </td>
                    )}
                    <td className={styles.td}>{s.product}</td>
                    <td className={styles.td}>{formatVolume(s.volume)} T</td>
                    <td className={styles.td}>{s.vessel || '—'}</td>
                    <td className={styles.td}>{s.port || '—'}</td>
                    <td className={styles.td} style={{ color: 'var(--text3)' }}>{s.offerPrice || '—'}</td>
                    <td className={styles.td} style={{ color: 'var(--text3)' }}>{s.bidPrice || '—'}</td>
                    <td className={styles.td} style={{ color: 'var(--accent)', fontWeight: 700 }}>{s.donePrice || '—'}</td>
                    {!isAdmin && (
                      <td className={styles.td}>
                        <div style={{ display: 'flex', gap: 6 }}>
                          <button
                            onClick={() => startEdit(s)}
                            title="Edit sale"
                            style={{ fontFamily: 'DM Mono, monospace', fontSize: 13, cursor: 'pointer', padding: '2px 8px', borderRadius: 6, border: '1px solid var(--border2, #33362a)', background: editingId === s.id ? 'var(--accent, #c8f060)' : 'transparent', color: editingId === s.id ? '#0e0f0c' : 'var(--text2, #bbb)' }}
                          >
                            ✎
                          </button>
                          <button className={styles.deleteBtn} onClick={() => handleDelete(s.id)}>⊗</button>
                        </div>
                      </td>
                    )}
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
