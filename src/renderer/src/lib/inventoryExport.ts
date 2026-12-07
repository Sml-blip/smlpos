import * as XLSX from 'xlsx'
import type { Produit } from './types'

export interface CorrectionRow { id: string; nom: string; baseline: number; before: number; movements: number; delta: number; after: number }
const headers = ['CODE A BARRE', 'REFERENCE', 'NOM', 'CATEGORIE', 'PRIX D’ACHAT HT', 'TVA', 'STOCK REEL']
const escape = (value: unknown) => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]!))
const values = (p: Produit) => [p.code_barre || '', p.reference, p.nom, p.categorie || '', p.prix_achat ?? 0, p.tva_achat_pct ?? 0, p.stock_actuel]

export function inventoryWorkbook(rows: Produit[], sessionId?: string): string {
  const correction = !!sessionId
  const titles = [...headers, ...(correction ? ['ECART (+/-)'] : []), 'TOTAL HT', ...(correction ? ['IDENTIFIANT (ne pas modifier)'] : [])]
  const data = [titles, ...rows.map(p => [...values(p), ...(correction ? [''] : []), (p.prix_achat ?? 0) * p.stock_actuel, ...(correction ? [p.id] : [])])]
  const sheet = XLSX.utils.aoa_to_sheet(data)
  const totalCol = correction ? 8 : 7
  for (let i = 0; i < rows.length; i++) {
    const address = XLSX.utils.encode_cell({ r: i + 1, c: totalCol })
    sheet[address].f = `E${i + 2}*G${i + 2}`
    for (const c of [4, totalCol]) sheet[XLSX.utils.encode_cell({r:i+1,c})].z = '#,##0.000'
  }
  sheet['!cols'] = [18,18,34,22,18,10,14,...(correction ? [16] : []),18,...(correction ? [0] : [])].map(wch => ({wch, hidden: wch === 0}))
  sheet['!autofilter'] = { ref: `A1:${correction ? 'I' : 'H'}${rows.length + 1}` }
  const book = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(book, sheet, 'Inventaire')
  if (sessionId) {
    XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([['SMLPOS_INVENTORY_V1', sessionId], ['Consigne', 'Saisir seulement un écart entier (+2 ou -1) dans ECART (+/-). Ne pas modifier STOCK REEL ni les identifiants. Les ventes et retours après export sont conservés.']]), 'Session')
  }
  // SheetJS CE does not export custom styles/panes. Use its public ZIP API to
  // finish the template without introducing another runtime dependency.
  const zip = XLSX.CFB.read(XLSX.write(book, {type:'base64', bookType:'xlsx'}), {type:'base64'})
  const decode = (name: string) => {
    const entry = XLSX.CFB.find(zip, '/' + name)
    if (!entry) throw new Error(`Fichier Excel incomplet : ${name}`)
    // CFB returns Buffer in Node but can return number[] in the renderer.
    // A TypeScript cast does not convert that array into a BufferSource.
    return new TextDecoder().decode(Uint8Array.from(entry.content as ArrayLike<number>))
  }
  const put = (name: string, xml: string) => XLSX.CFB.utils.cfb_add(zip, '/' + name, new TextEncoder().encode(xml))
  put('xl/styles.xml', `<?xml version="1.0" encoding="UTF-8"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><numFmts count="1"><numFmt numFmtId="164" formatCode="#,##0.000"/></numFmts><fonts count="2"><font><sz val="10"/><name val="Arial"/></font><font><b/><sz val="10"/><name val="Arial"/></font></fonts><fills count="4"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FFE8EEF5"/></patternFill></fill><fill><patternFill patternType="solid"><fgColor rgb="FFFFF3CD"/></patternFill></fill></fills><borders count="2"><border/><border><left style="thin"><color rgb="FF777777"/></left><right style="thin"><color rgb="FF777777"/></right><top style="thin"><color rgb="FF777777"/></top><bottom style="thin"><color rgb="FF777777"/></bottom></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="5"><xf numFmtId="0" fontId="0" fillId="0" borderId="1" applyAlignment="1"><alignment vertical="center"/></xf><xf numFmtId="0" fontId="1" fillId="2" borderId="1" applyAlignment="1"><alignment horizontal="center" vertical="center" wrapText="1"/></xf><xf numFmtId="164" fontId="0" fillId="0" borderId="1" applyNumberFormat="1"/><xf numFmtId="0" fontId="0" fillId="3" borderId="1"/><xf numFmtId="0" fontId="1" fillId="2" borderId="1"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`)
  let xml = decode('xl/worksheets/sheet1.xml')
  xml = xml.replace(/<c\b([^>]*)>/g, (_match, attributes: string) => {
    const address = /\br="([A-Z]+)(\d+)"/.exec(attributes)
    if (!address) return `<c${attributes}>`
    const style = address[2] === '1' ? 1 : address[1] === 'E' || address[1] === (correction ? 'I' : 'H') ? 2 : correction && address[1] === 'H' ? 3 : 0
    return `<c${attributes.replace(/\s+s="\d+"/, '')} s="${style}">`
  })
  xml = xml.replace(/<row r="1"/, '<row ht="42" customHeight="1" r="1"')
  xml = xml.replace(/<sheetView([^>]*)\/>/, '<sheetView$1><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView>')
  put('xl/worksheets/sheet1.xml', xml)
  return XLSX.CFB.write(zip, {type:'base64', fileType:'zip'}) as string
}

export function readInventoryCorrection(buffer: ArrayBuffer): {id: string; changes: {id: string; delta: number; reference: string}[]} {
  const book = XLSX.read(buffer, {type:'array'})
  const meta = book.Sheets.Session
  if (meta?.A1?.v !== 'SMLPOS_INVENTORY_V1' || !meta.B1?.v) throw new Error('Ce fichier n’est pas un export de correction SMLPOS.')
  const sheet = book.Sheets.Inventaire
  if (!sheet || sheet.H1?.v !== 'ECART (+/-)' || sheet.J1?.v !== 'IDENTIFIANT (ne pas modifier)') throw new Error('Structure du fichier modifiée.')
  const range = XLSX.utils.decode_range(sheet['!ref'] || 'A1')
  if (range.e.r > 100000) throw new Error('Fichier trop volumineux.')
  const changes: {id: string; delta: number; reference: string}[] = [], seen = new Set<string>()
  for (let r = 2; r <= range.e.r + 1; r++) {
    const cell = sheet[`H${r}`], raw = cell?.v
    if (raw == null || raw === '') continue
    if (cell.f || (typeof raw !== 'number' && !/^[+-]?\d+$/.test(String(raw).trim()))) throw new Error(`Ligne ${r} : saisissez un écart entier, pas une formule.`)
    const delta = Number(raw), id = String(sheet[`J${r}`]?.v || '')
    if (!Number.isSafeInteger(delta) || !id || seen.has(id)) throw new Error(`Ligne ${r} : identifiant ou écart invalide / répété.`)
    seen.add(id)
    if (delta) changes.push({id, delta, reference: String(sheet[`B${r}`]?.v || '')})
  }
  if (!changes.length) throw new Error('Aucun écart non nul dans le fichier.')
  return {id: String(meta.B1.v), changes}
}

export function inventoryPdf(rows: Produit[], correction: boolean): string {
  const titles = [...headers, ...(correction ? ['ECART (+/-)'] : []), 'TOTAL HT']
  const total = rows.reduce((sum,p) => sum + (p.prix_achat ?? 0) * p.stock_actuel, 0)
  return `<!doctype html><html lang="fr"><head><meta charset="utf-8"><style>@page{size:A4 landscape;margin:10mm}body{font:10pt Arial;color:#222}h1{font-size:18pt}table{width:100%;border-collapse:collapse;table-layout:fixed}th,td{border:1px solid #777;padding:5px;overflow-wrap:anywhere}th{background:#E8EEF5;font-size:9pt}td:nth-child(n+5){text-align:right}td:nth-child(3){width:20%}thead{display:table-header-group}tr{break-inside:avoid}.hint{background:#fff3cd;padding:10px;border-radius:8px}</style></head><body><h1>SML informatique — ${correction ? 'Feuille de comptage' : 'Inventaire'}</h1><p>${escape(new Date().toLocaleString('fr-TN'))} — ${rows.length} produits, stocks à zéro exclus. Montants en TND.</p>${correction ? '<p class="hint">Notez uniquement les écarts (+2 / -1). Ce PDF sert au comptage papier. Pour importer les corrections, utilisez l’export Excel avec session.</p>' : ''}<table><thead><tr>${titles.map(t=>`<th>${escape(t)}</th>`).join('')}</tr></thead><tbody>${rows.map(p=>`<tr>${[...values(p).map((v,i)=>i===4 ? Number(v).toFixed(3) : v),...(correction ? [''] : []),((p.prix_achat??0)*p.stock_actuel).toFixed(3)].map(v=>`<td>${escape(v)}</td>`).join('')}</tr>`).join('')}</tbody></table><p><strong>Total HT : ${total.toFixed(3)} TND</strong></p></body></html>`
}
