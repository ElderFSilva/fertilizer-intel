// ── Excel export of one shipment: the desk's own shipment workbook ──
// Formatted exactly as the workbook the desk uses: Cargo Breakdown, Docs
// Checklist, Adress Org. and Payment Tracking (logo, title band, tables, formats,
// formulas, pick-lists — no charts), then one invoice tab per reference, named by
// the reference. The file is produced by filling a template taken from that
// workbook (public/ops-workbook-template.xlsx): only the rows and the ranges that
// depend on them are written here.
import JSZip from 'jszip'
import { clientKey } from './opsTracking.js'

const TEMPLATE_URL = '/ops-workbook-template.xlsx'

// Cell styles of the original workbook (ids in its styles.xml), left to right
const ST = {
  cb: { cols: ['B', 'C', 'D', 'E', 'F', 'G', 'H', 'I'], title: [183, 184, 184, 184, 184, 184, 184, 185], header: [19, 16, 16, 17, 18, 19, 16, 17], data: [32, 29, 5, 9, 7, 36, 34, 30], total: [99, 99, 31, 31, 31, 100, 101, 102] },
  docs: { cols: ['B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J', 'K', 'L'], header: [81, 81, 82, 82, 82, 82, 82, 82, 82, 83, 84], data: [86, 87, 88, 88, 88, 88, 88, 88, 88, 89, 91] },
  addr: { header: [15, 15, 15], name: [11, 13, 13], body: [132, 133, 33], gap: 12, first: 10 },
  pay: { cols: ['B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J', 'K'], header: [20, 21, 22, 22, 22, 22, 22, 22, 23, 24], data: [113, 29, 8, 5, 2, 6, 6, 6, 6, 25] },
}
const CB_HEADERS = ['Clients', 'LG REF', 'Port of Loading', 'Port of Discharge', 'Product ', 'Vol. Tolerance +/- (MT)', 'Unit Price (USD)', 'Total Value (USD)']
const DOCS_HEADERS = ['Clients', 'LG REF', 'CONTRACT', 'Proforma', 'BL DRAFT', 'CERTIFICATE DRAFTS', 'COUNTER SIGNED CONTRACT', 'INVOICE', 'CERTIFICATES', 'ENDORSED', 'Concluído']
const PAY_HEADERS = ['Client', 'LG REF', 'Total Amount (USD)', 'Status', 'Payment Terms', 'BL date', 'Docs Sent Date', 'Payment Due Date', 'Payment Received Date', 'Delay Days']

const xml = s => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
const n2 = v => String(Math.round((Number(v) || 0) * 1000) / 1000)

// How the workbook writes things: "Nanjing - CN", "Vitória - BR", "AMSUL 20.5%"
function loadPortText(p) {
  const t = String(p || '').trim()
  if (!t) return ''
  return / - |^tbn$/i.test(t) ? t : `${t} - CN`
}
function dischPortText(p) {
  const t = String(p || '').trim()
  if (!t) return ''
  return / - /.test(t) ? t : `${t} - BR`
}
function productText(p) {
  const t = String(p || '').trim()
  if (/^amsul\s*gr/i.test(t)) return 'AMSUL 20.5%'
  return t.toUpperCase()
}
function titleText(vessel) {
  return String(vessel || '').trim().replace(/^m\/?v\.?\s+/i, '').toUpperCase()
}
// "CAD (cash against documents)" → "CAD": the wording the Payment Tracking formulas test for
function termsText(t) {
  const s = String(t || '').trim()
  return /^cad\b/i.test(s) ? 'CAD' : s
}
// yyyy-mm-dd → Excel date number
function excelDate(ymd) {
  const m = String(ymd || '').match(/^(\d{4})-(\d{2})-(\d{2})/)
  if (!m) return null
  return Math.round((Date.UTC(+m[1], +m[2] - 1, +m[3]) - Date.UTC(1899, 11, 30)) / 86400000)
}

// Builds the .xlsx as a Blob.
//   rows     — the cargo breakdown rows of the shipment page
//   invoices — the saved invoices (payment terms and BL date start from them)
//   issues   — the invoices issued (a proforma / commercial issued shows as "Pending Approval")
//   invoiceTabs — [{ parcelId, model, issued }] from invoiceTabsForExport(): one invoice tab each
//   docNumbers — { client key: DHL number(s) } from numbersByClient(): the document tracking tab
//   payments — { parcelId: payment line } from paymentLines(): what ops typed on the payment tracking tab
export async function buildWorkbookXlsx(shipment, rows, templateData, { invoices = [], issues = [], invoiceTabs = [], payments = {}, docNumbers = {} } = {}) {
  const zip = await JSZip.loadAsync(templateData)
  const read = name => zip.file(name).async('string')
  const put = (name, text) => zip.file(name, text, { createFolders: false })

  // shared strings
  const strings = [], index = new Map()
  const si = s => {
    const k = String(s ?? '')
    if (!index.has(k)) { index.set(k, strings.length); strings.push(k) }
    return index.get(k)
  }
  const cs = (ref, style, text) => (text === '' || text == null ? `<c r="${ref}" s="${style}"/>` : `<c r="${ref}" s="${style}" t="s"><v>${si(text)}</v></c>`)
  const cn = (ref, style, num) => (num == null ? `<c r="${ref}" s="${style}"/>` : `<c r="${ref}" s="${style}"><v>${n2(num)}</v></c>`)
  // first line and the rest of a cell in different fonts, as the workbook's address blocks
  const run = (text, { bold = false, size = 12 } = {}) => `<r><rPr>${bold ? '<b/>' : ''}<sz val="${size}"/><color theme="1"/><rFont val="Calibri"/><family val="2"/><scheme val="minor"/></rPr><t xml:space="preserve">${xml(text)}</t></r>`
  const rich = (ref, style, text, first, rest) => {
    const t = String(text ?? '').replace(/\r/g, '')
    if (!t.trim()) return `<c r="${ref}" s="${style}"/>`
    const cut = t.indexOf('\n')
    const body = cut < 0 ? run(t, first) : run(t.slice(0, cut), first) + run(t.slice(cut), rest)
    const k = `\u0000${body}`
    if (!index.has(k)) { index.set(k, strings.length); strings.push({ body }) }
    return `<c r="${ref}" s="${style}" t="s"><v>${index.get(k)}</v></c>`
  }
  const cf = (ref, style, formula, value) => `<c r="${ref}" s="${style}"><f>${xml(formula)}</f>${value == null ? '' : `<v>${n2(value)}</v>`}</c>`

  const lines = rows.map((r, i) => {
    const inv = invoices.find(x => x.parcel_id === r.parcel?.id)?.data || {}
    const mine = issues.filter(x => x.parcel_id === r.parcel?.id)
    const pay = payments[r.parcel?.id] || {}
    return {
      unsold: !!r.unsold,
      client: r.unsold ? 'Unsold' : r.client,
      ref: r.lgRef || '',
      load: loadPortText(r.loadPort),
      disch: dischPortText(r.port),
      product: productText(r.product),
      tons: Number(r.tons) || 0,
      price: r.unsold ? null : (Number(r.price) || 0),
      cbRow: 8 + i,                                   // its row on the Cargo Breakdown sheet
      terms: pay.terms || termsText(inv.payment_terms),
      blDate: excelDate(pay.blDate || inv.bl_date),
      docsSent: excelDate(pay.docsSent),
      receivedOn: excelDate(pay.receivedOn),
      // the workbook's status formula knows Paid / Overdue / Pending; these two cases it cannot work out
      payStatus: pay.status === 'Partial' ? 'Partial' : pay.status === 'Paid' && !pay.receivedOn ? 'Paid' : '',
      proforma: mine.some(x => x.kind === 'proforma'),
      commercial: mine.some(x => x.kind === 'commercial'),
    }
  })
  const sold = lines.filter(l => !l.unsold)           // the other three sheets list sales only

  // ───────── Cargo Breakdown
  {
    const n = lines.length, lastRow = 7 + n, totalRow = lastRow + 1, S = ST.cb
    const out = []
    out.push(`<row r="6" spans="2:9" ht="26.25" customHeight="1">${S.cols.map((c, i) => (i === 0 ? cs(`${c}6`, S.title[0], titleText(shipment.vessel)) : `<c r="${c}6" s="${S.title[i]}"/>`)).join('')}</row>`)
    out.push(`<row r="7" spans="2:9" s="4" customFormat="1" ht="30" customHeight="1">${S.cols.map((c, i) => cs(`${c}7`, S.header[i], CB_HEADERS[i])).join('')}</row>`)
    lines.forEach(l => {
      const r = l.cbRow
      out.push(`<row r="${r}" spans="2:9">`
        + cs(`B${r}`, S.data[0], l.client) + cs(`C${r}`, S.data[1], l.ref) + cs(`D${r}`, S.data[2], l.load)
        + cs(`E${r}`, S.data[3], l.disch) + cs(`F${r}`, S.data[4], l.product)
        + cn(`G${r}`, S.data[5], l.tons) + cn(`H${r}`, S.data[6], l.price)
        + cf(`I${r}`, S.data[7], `G${r}*H${r}`, l.tons * (l.price || 0)) + '</row>')
    })
    out.push(`<row r="${totalRow}" spans="2:9" ht="15.75" customHeight="1">${S.cols.map((c, i) => (c === 'G' ? cf(`G${totalRow}`, S.total[i], 'SUM(breakdown_tbl[Vol. Tolerance +/- (MT)])', lines.reduce((a, l) => a + l.tons, 0)) : `<c r="${c}${totalRow}" s="${S.total[i]}"/>`)).join('')}</row>`)

    // pick-lists on the product and port columns, as in the workbook, plus whatever this vessel uses
    const listRule = (col, base, used) => {
      const items = [...new Set([...base, ...used.filter(Boolean)])].filter(x => !/[,"]/.test(x))
      const text = items.join(',')
      if (!n || text.length > 250) return ''
      return `<dataValidation type="list" allowBlank="1" showErrorMessage="1" sqref="${col}8:${col}${lastRow}"><formula1>"${xml(text)}"</formula1></dataValidation>`
    }
    const rules = [
      listRule('F', ['AMSUL 21%', 'AMSUL 20.5%', 'AMSUL STD', 'SSP', 'NP 08-40', 'NK 42-00-04', 'TSP 45%'], lines.map(l => l.product)),
      listRule('D', ['Nanjing - CN', 'Tianjin - CN', 'Fangcheng - CN', 'TBN'], lines.map(l => l.load)),
      listRule('E', ['Aratu - BR', 'Paranaguá - BR', 'Vitória - BR', 'Santarém - BR', 'Santos - BR', 'Rio Grande - BR', 'Itaqui - BR', 'Itacoatiara - BR', 'São Francisco Do Sul - BR'], lines.map(l => l.disch)),
    ].filter(Boolean)
    put('xl/worksheets/sheet1.xml', (await read('xl/worksheets/sheet1.xml'))
      .replace('{{TOTAL_ROW}}', String(totalRow))
      .replace('{{VALIDATIONS}}', rules.length ? `<dataValidations count="${rules.length}">${rules.join('')}</dataValidations>` : '')
      .replace('{{ROWS}}', out.join('')))
    put('xl/tables/table1.xml', (await read('xl/tables/table1.xml')).replaceAll('{{TOTAL_ROW}}', String(totalRow)).replaceAll('{{LAST_ROW}}', String(lastRow)))
  }

  // a table needs at least one row under its header
  const soldRows = Math.max(sold.length, 1)
  const lastSold = 6 + soldRows

  // ───────── Docs Checklist
  {
    const S = ST.docs
    const out = [`<row r="6" spans="2:12" s="85" customFormat="1" ht="30" customHeight="1">${S.cols.map((c, i) => cs(`${c}6`, S.header[i], DOCS_HEADERS[i])).join('')}</row>`]
    for (let i = 0; i < soldRows; i++) {
      const l = sold[i], r = 7 + i
      // CONTRACT · Proforma · BL DRAFT · CERTIFICATE DRAFTS · COUNTER SIGNED CONTRACT · INVOICE · CERTIFICATES
      const status = l ? ['Not Recieved', l.proforma ? 'Pending Approval' : 'Not Recieved', 'Not Recieved', 'Not Recieved', 'Not Recieved', l.commercial ? 'Pending Approval' : 'Not Recieved', 'Not Recieved'] : ['', '', '', '', '', '', '']
      out.push(`<row r="${r}" spans="2:12">`
        + cs(`B${r}`, S.data[0], l?.client) + cs(`C${r}`, S.data[1], l?.ref)
        + status.map((v, k) => cs(`${S.cols[2 + k]}${r}`, S.data[2 + k], v)).join('')
        + cs(`K${r}`, S.data[9], l ? 'No' : '')
        + cf(`L${r}`, S.data[10], `COUNTIF(D${r}:J${r},"Approved")/COUNTA(D${r}:J${r})`, l ? 0 : null) + '</row>')
    }
    put('xl/worksheets/sheet2.xml', (await read('xl/worksheets/sheet2.xml')).replaceAll('{{LAST_ROW}}', String(lastSold)).replace('{{ROWS}}', out.join('')))
    put('xl/tables/table2.xml', (await read('xl/tables/table2.xml')).replaceAll('{{LAST_ROW}}', String(lastSold)))
  }

  // ───────── Adress Org.: one block per client — name, then the address box with that client's references
  let addrLast = 7
  {
    const S = ST.addr
    const out = [`<row r="6" spans="2:4">${['B', 'C', 'D'].map((c, i) => cs(`${c}6`, S.header[i], ['CLIENTS ADDRESES', 'BL REF', 'TRACKING NUMBER'][i])).join('')}</row>`,
      `<row r="7" spans="2:4"><c r="D7" s="${S.first}"/></row>`]
    const clients = []
    sold.forEach(l => { let g = clients.find(x => x.name === l.client); if (!g) { g = { name: l.client, refs: [] }; clients.push(g) } if (l.ref) g.refs.push(l.ref) })
    let r = 8
    clients.forEach(g => {
      out.push(`<row r="${r}" spans="2:4" ht="19">${cs(`B${r}`, S.name[0], String(g.name).toUpperCase())}${cs(`C${r}`, S.name[1], '#B/L')}${cs(`D${r}`, S.name[2], 'DHL')}</row>`)
      out.push(`<row r="${r + 1}" spans="2:4" ht="160.5" customHeight="1"><c r="B${r + 1}" s="${S.body[0]}"/>${cs(`C${r + 1}`, S.body[1], g.refs.join('\n'))}${docNumbers[clientKey(g.name)] ? cs(`D${r + 1}`, S.body[1], docNumbers[clientKey(g.name)]) : `<c r="D${r + 1}" s="${S.body[2]}"/>`}</row>`)
      out.push(`<row r="${r + 2}" spans="2:4"><c r="D${r + 2}" s="${S.gap}"/></row>`)
      addrLast = r + 2
      r += 3
    })
    put('xl/worksheets/sheet3.xml', (await read('xl/worksheets/sheet3.xml')).replace('{{LAST_ROW}}', String(addrLast)).replace('{{ROWS}}', out.join('')))
  }

  // ───────── Payment Tracking
  {
    const S = ST.pay
    const out = [
      '<row r="2" spans="2:11" ht="15" customHeight="1"><c r="E2" s="131"/><c r="G2" s="28"/><c r="J2" s="28"/></row>',
      `<row r="3" spans="2:11" ht="15" customHeight="1"><c r="E3" s="26"/>${cs('F3', 188, 'Amount Recived')}<c r="G3" s="188"/>${cs('I3', 189, 'Amount Pending')}<c r="J3" s="189"/></row>`,
      `<row r="4" spans="2:11" ht="15" customHeight="1">${cf('F4', 186, 'SUMIF(E$7:E$1048576,"Paid",D$7:D$1048576)', null)}<c r="G4" s="186"/>${cf('I4', 187, 'SUMIF(E$7:E$1048576,"Pending",D$7:D$1048576)+SUMIF(E$7:E$1048576,"Overdue",D$7:D$1048576)', null)}<c r="J4" s="187"/></row>`,
      `<row r="6" spans="2:11" ht="30" customHeight="1">${S.cols.map((c, i) => cs(`${c}6`, S.header[i], PAY_HEADERS[i])).join('')}</row>`,
    ]
    for (let i = 0; i < soldRows; i++) {
      const l = sold[i], r = 7 + i
      out.push(`<row r="${r}" spans="2:11">`
        + cs(`B${r}`, S.data[0], l?.client) + cs(`C${r}`, S.data[1], l?.ref)
        + (l ? cf(`D${r}`, S.data[2], `'Cargo Breakdown'!I${l.cbRow}`, l.tons * (l.price || 0)) : `<c r="D${r}" s="${S.data[2]}"/>`)
        + (l?.payStatus ? cs(`E${r}`, S.data[3], l.payStatus) : cf(`E${r}`, S.data[3], `IF(J${r}<>"","Paid",IF(TODAY()>I${r},"Overdue","Pending"))`, null))
        + cs(`F${r}`, S.data[4], l?.terms) + cn(`G${r}`, S.data[5], l?.blDate ?? null) + cn(`H${r}`, S.data[6], l?.docsSent ?? null)
        + cf(`I${r}`, S.data[7], `IF(F${r}="CAD",H${r}+3,IF(F${r}="30 Days from BL Date",G${r}+30,IF(F${r}="15 Days from BL Date",G${r}+15,IF(F${r}="10 Days from BL Date",G${r}+10,""))))`, null)
        + cn(`J${r}`, S.data[8], l?.receivedOn ?? null)
        + cf(`K${r}`, S.data[9], `IF(J${r}<>"",MAX(0,J${r}-I${r}),IF(AND(J${r}="",TODAY()>I${r}),TODAY()-I${r},""))`, null) + '</row>')
    }
    put('xl/worksheets/sheet4.xml', (await read('xl/worksheets/sheet4.xml')).replaceAll('{{LAST_ROW}}', String(lastSold)).replace('{{ROWS}}', out.join('')))
    put('xl/tables/table3.xml', (await read('xl/tables/table3.xml')).replaceAll('{{LAST_ROW}}', String(lastSold)))
  }

  // ───────── Invoice tabs: one per reference, after Payment Tracking
  {
    const sheetTpl = await read('tpl/invoice-sheet.xml'), drawTpl = await read('tpl/invoice-drawing.xml')
    zip.remove('tpl/invoice-sheet.xml'); zip.remove('tpl/invoice-drawing.xml'); zip.remove('tpl')
    const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
    const rels = items => `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${items.map(([t, target], i) => `<Relationship Id="rId${i + 1}" Type="${REL}/${t}" Target="${target}"/>`).join('')}</Relationships>`
    const names = new Set(['cargo breakdown', 'docs checklist', 'adress org.', 'payment tracking'])
    const tabName = (ref, k) => {
      const base = (String(ref || '').replace(/[\\/:*?\[\]]+/g, ' ').replace(/^'+|'+$/g, '').replace(/\s+/g, ' ').trim() || `No ref ${k}`).slice(0, 31)
      let name = base, i = 2
      while (names.has(name.toLowerCase())) { const tail = ` (${i++})`; name = base.slice(0, 31 - tail.length) + tail }
      names.add(name.toLowerCase())
      return name
    }
    const today = excelDate(new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString())
    const brDate = ymd => { const m = String(ymd || '').match(/^(\d{4})-(\d{2})-(\d{2})/); return m ? `${m[3]}/${m[2]}/${m[1]}` : String(ymd || '') }
    const sheets = [], wbRels = [], types = []
    sold.forEach((l, i) => {
      const tab = invoiceTabs.find(t => t.parcelId === rows[l.cbRow - 8].parcel?.id)
      if (!tab) return
      const m = tab.model, n = 5 + sheets.length, commercial = m.kind === 'commercial'
      const fob = l.price - (Number(m.freight) || 0)
      const issuedOn = tab.issued ? excelDate(m.date) : null
      const cell = {
        A1: cs('A1', 142, [m.company_cn, m.company].filter(Boolean).join('\n')),
        A2: cs('A2', 146, commercial ? 'COMMERCIAL INVOICE' : 'PROFORMA INVOICE'),
        A5: rich('A5', 157, m.seller, { bold: true, size: 12 }, { size: 11 }),
        D5: cs('D5', 43, l.ref),
        E5: rich('E5', 157, m.consignee, { bold: true, size: 12 }, { size: 12 }),
        // an invoice not issued yet carries today's date, as the workbook does
        D6: issuedOn != null ? cn('D6', 44, issuedOn) : cf('D6', 44, 'TODAY()', today),
        D7: cs('D7', 45, m.payment_terms), D8: cs('D8', 43, m.payment_method), D9: cs('D9', 47, m.buyer_ref),
        A11: rich('A11', 157, m.buyer, { bold: true, size: 12 }, { size: 12 }),
        D11: cs('D11', 43, m.packing), D12: cs('D12', 43, m.provenance), D13: cs('D13', 43, m.acquisition),
        D14: cs('D14', 43, m.load_port), D15: cs('D15', 43, m.disch_port), D16: cs('D16', 43, m.incoterm),
        A22: cs('A22', 134, m.ncm), B22: cs('B22', 191, m.description),
        D22: cn('D22', 53, l.tons), F22: cn('F22', 55, Number(m.freight) || 0),
        G22: cf('G22', 55, 'H22-F22', fob), H22: cn('H22', 55, l.price), I22: cf('I22', 55, 'H22*D22', l.price * l.tons),
        J22: cs('J22', 54, m.origin), K22: rich('K22', 61, m.manufacturer, { bold: true, size: 11 }, { size: 11 }),
        I24: cf('I24', 56, 'G22*D22', fob * l.tons), I25: cf('I25', 56, 'F22*D22', (Number(m.freight) || 0) * l.tons), I26: cf('I26', 58, 'I22', l.price * l.tons),
        A29: cs('A29', 190, m.bank_info), D40: cs('D40', 173, m.signature),
        // vessel closes the shipment box; a commercial invoice adds BL and BL date under it
        ROWS_17_19: commercial
          ? `<row r="17" spans="1:11"><c r="A17" s="169"/><c r="B17" s="174"/>${cs('C17', 42, 'Vessel Name: ')}${cs('D17', 43, m.vessel)}</row>`
            + `<row r="18" spans="1:11">${cs('C18', 42, 'BL:')}${cs('D18', 43, m.bl_no)}</row>`
            + `<row r="19" spans="1:11">${cs('C19', 50, 'BL Date:')}${cs('D19', 51, brDate(m.bl_date))}</row>`
          : `<row r="17" spans="1:11"><c r="A17" s="169"/><c r="B17" s="174"/>${cs('C17', 50, 'Vessel Name: ')}${cs('D17', 51, m.vessel)}</row>`,
      }
      put(`xl/worksheets/sheet${n}.xml`, sheetTpl.replace(/\{\{([A-Z0-9_]+)\}\}/g, (all, k) => cell[k] ?? ''))
      put(`xl/worksheets/_rels/sheet${n}.xml.rels`, rels([['drawing', `../drawings/drawing${n}.xml`]]))
      put(`xl/drawings/drawing${n}.xml`, drawTpl)
      put(`xl/drawings/_rels/drawing${n}.xml.rels`, rels([['image', '../media/image2.png']]))
      sheets.push(`<sheet name="${xml(tabName(l.ref, i + 1))}" sheetId="${n}" r:id="rId${100 + n}"/>`)
      wbRels.push(`<Relationship Id="rId${100 + n}" Type="${REL}/worksheet" Target="worksheets/sheet${n}.xml"/>`)
      types.push(`<Override PartName="/xl/worksheets/sheet${n}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/drawings/drawing${n}.xml" ContentType="application/vnd.openxmlformats-officedocument.drawing+xml"/>`)
    })
    if (!sheets.length) zip.remove('xl/media/image2.png')
    put('xl/workbook.xml', (await read('xl/workbook.xml')).replace('{{INV_SHEETS}}', sheets.join('')))
    put('xl/_rels/workbook.xml.rels', (await read('xl/_rels/workbook.xml.rels')).replace('{{INV_RELS}}', wbRels.join('')))
    put('[Content_Types].xml', (await read('[Content_Types].xml')).replace('{{INV_TYPES}}', types.join('')))
  }

  put('xl/sharedStrings.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="${strings.length}" uniqueCount="${strings.length}">${strings.map(s => (typeof s === 'string' ? `<si><t xml:space="preserve">${xml(s)}</t></si>` : `<si>${s.body}</si>`)).join('')}</sst>`)
  return zip.generateAsync({ type: 'blob', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', compression: 'DEFLATE' })
}

// "MV PRODIGY - Vitória.xlsx", as the desk names its workbooks
export function workbookFileName(shipment, rows) {
  const safe = s => String(s || '').replace(/[\\/:*?"<>|]+/g, ' ').replace(/\s+/g, ' ').trim()
  const ports = [...new Set(rows.map(r => r.port).filter(Boolean))].join('-')
  return `${[safe(String(shipment.vessel || '').toUpperCase()), safe(ports)].filter(Boolean).join(' - ')}.xlsx`
}

export async function exportWorkbookXlsx(shipment, rows, extra) {
  const res = await fetch(TEMPLATE_URL)
  if (!res.ok) throw new Error('template not found')
  const blob = await buildWorkbookXlsx(shipment, rows, await res.arrayBuffer(), extra)
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url; a.download = workbookFileName(shipment, rows)
  document.body.appendChild(a); a.click(); a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 2000)
}
