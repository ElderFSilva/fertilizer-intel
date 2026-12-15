import { useState } from 'react'
import styles from './Ops.module.css'
import { opsSaveInvoiceSettings, opsErrorText } from '../../cloudOps.js'
import { invoiceBanks, defaultBankId, bankLabel } from '../../opsInvoice.js'

const FIELDS = { logo: '', company_cn: '', company: '', seller: '', signature: '', packing: 'Bulk', provenance: 'China', acquisition: 'Singapore', payment_method: 'T/T Bank Transfer' }

// The seller's own details, printed on every invoice. Stored in the database,
// never in the app's code.
export default function OpsInvoiceSettings({ settings, ready, readOnly = false, onChanged }) {
  const [form, setForm] = useState({ ...FIELDS, ...(settings || {}) })
  // Bank accounts: a list, one of them the default for new invoices
  const [banks, setBanks] = useState(() => invoiceBanks(settings))
  const [defBank, setDefBank] = useState(() => defaultBankId(settings))
  const setBank = (id, k, v) => { setBanks(list => list.map(b => (b.id === id ? { ...b, [k]: v } : b))); setMsg('') }
  const addBank = () => { const id = `bank-${Date.now()}`; setBanks(list => [...list, { id, label: '', info: '' }]); if (!banks.length) setDefBank(id); setMsg('') }
  const removeBank = id => { const rest = banks.filter(b => b.id !== id); setBanks(rest); if (defBank === id) setDefBank(rest[0]?.id || ''); setMsg('') }
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState('')
  const [error, setError] = useState('')
  const set = (k, v) => { setForm(f => ({ ...f, [k]: v })); setMsg('') }

  async function save() {
    const kept = banks.filter(b => (b.info || '').trim()).map(b => ({ ...b, label: (b.label || '').trim() || bankLabel(b.info) }))
    if (banks.some(b => !(b.info || '').trim())) { setError('A bank account has no details. Fill it in or remove it.'); return }
    const def = kept.find(b => b.id === defBank)?.id || kept[0]?.id || ''
    setBusy(true); setError('')
    try {
      // bank_info keeps the default account, so anything reading the old single field still works
      await opsSaveInvoiceSettings({ ...form, banks: kept, default_bank: def, bank_info: kept.find(b => b.id === def)?.info || '' })
      setBanks(kept); setDefBank(def)
      setMsg('✓ Saved. New invoices use these details; invoices already issued keep what they were issued with.')
      await onChanged()
    } catch (e) { setError(opsErrorText(e, 'Could not save the settings.')) }
    setBusy(false)
  }

  if (!ready) return <div className={styles.wrap}><p className={styles.none}>Invoices are not set up in the database yet (run <b>4-operations-invoices.sql</b> in Supabase).</p></div>

  // The logo is kept with the settings in the database, never in the app's code
  function pickLogo(e) {
    const file = e.target.files?.[0]
    if (!file) return
    if (file.size > 300 * 1024) { setError('That image is over 300 KB. Use a smaller PNG or JPG of the logo.'); return }
    const reader = new FileReader()
    reader.onload = () => { set('logo', String(reader.result)); setError('') }
    reader.readAsDataURL(file)
  }

  const txt = (key, label) => (
    <div className={styles.field}>
      <label className={styles.label}>{label}</label>
      <input className={styles.input} value={form[key] || ''} onChange={e => set(key, e.target.value)} />
    </div>
  )
  const area = (key, label, rows) => (
    <div className={styles.field}>
      <label className={styles.label}>{label}</label>
      <textarea className={styles.textarea} rows={rows} value={form[key] || ''} onChange={e => set(key, e.target.value)} />
    </div>
  )

  return (
    <div className={styles.wrap}>
      <header className={styles.header}>
        <div>
          <h1 className={styles.title}>Invoice settings</h1>
          <p className={styles.sub}>Seller, bank accounts and defaults printed on the invoices{readOnly ? ' · read only' : ''}</p>
        </div>
      </header>
      {/* read only (trader logins): every field is shown, none can be changed */}
      <fieldset disabled={readOnly} style={{ border: 0, padding: 0, margin: 0, minWidth: 0 }}>
      <div className={styles.card}>
        <div className={styles.cardTitle}>Seller</div>
        <div className={styles.gridForm}>
          {txt('company_cn', 'Company name (Chinese), top line')}
          {txt('company', 'Company name, second line')}
          {area('seller', 'Seller block (name and address)', 4)}
          {txt('signature', 'Signature line')}
          <div className={styles.field}>
            <label className={styles.label}>Logo (top right of the invoice)</label>
            <div className={styles.formRow}>
              {form.logo && <img src={form.logo} alt="Logo" style={{ height: 64, background: '#fff', borderRadius: 6, padding: 4 }} />}
              <input type="file" accept="image/png,image/jpeg" onChange={pickLogo} style={{ fontSize: 12, color: 'var(--text2)' }} />
              {form.logo && <button className={styles.small} onClick={() => set('logo', '')}>Remove logo</button>}
            </div>
          </div>
        </div>
      </div>
      <div className={styles.card}>
        <div className={styles.cardTitle}>Bank accounts · each invoice prints the one picked on it</div>
        {banks.length === 0 && <p className={styles.none}>No bank account saved yet.</p>}
        {banks.map(b => (
          <div key={b.id} className={styles.bankRow}>
            <div className={styles.field}>
              <label className={styles.label}>Name shown in the list</label>
              <input className={styles.input} placeholder="e.g. OCBC Singapore" value={b.label || ''} onChange={e => setBank(b.id, 'label', e.target.value)} />
              <label className={styles.bankDefault}>
                <input type="radio" name="default-bank" className={styles.chk} checked={defBank === b.id} onChange={() => { setDefBank(b.id); setMsg('') }} />
                Default for new invoices
              </label>
              <button className={`${styles.small} ${styles.danger}`} style={{ alignSelf: 'flex-start' }} onClick={() => removeBank(b.id)}>Remove this bank</button>
            </div>
            <div className={styles.field}>
              <label className={styles.label}>Bank account information, as printed</label>
              <textarea className={styles.textarea} rows={7} value={b.info || ''} onChange={e => setBank(b.id, 'info', e.target.value)} />
            </div>
          </div>
        ))}
        <div className={styles.formRow}>
          <button className={styles.ghost} onClick={addBank}>+ Add bank account</button>
        </div>
      </div>
      <div className={styles.card}>
        <div className={styles.cardTitle}>Defaults for a new invoice</div>
        <div className={styles.grid4}>
          {txt('packing', 'Packing')}
          {txt('provenance', 'Country of provenance')}
          {txt('acquisition', 'Country of acquisition')}
          {txt('payment_method', 'Payment method')}
        </div>
      </div>
      {!readOnly && (
        <div className={styles.formRow}>
          <button className={styles.btn} onClick={save} disabled={busy}>{busy ? 'Saving…' : 'Save settings'}</button>
          {msg && <span className={styles.success}>{msg}</span>}
          {error && <span className={styles.error}>{error}</span>}
        </div>
      )}
      </fieldset>
    </div>
  )
}
