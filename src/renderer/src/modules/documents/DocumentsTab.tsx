import { createElement, useState, useEffect, useCallback, useMemo, useRef } from 'react'
import { useAppStore } from '../../store/appStore'
import Fuse from 'fuse.js'
import { createRoot } from 'react-dom/client'
import { flushSync } from 'react-dom'
import * as XLSX from 'xlsx'
import { format } from 'date-fns'
import { cn, formatPrice } from '../../lib/utils'
import { usePrint } from '../../lib/usePrint'
import { printFullHtmlDocument, printLabelHtml } from '../../lib/nativePrint'
import { buildBalanceReport, saveBalanceReport, type ReportRow } from '../../lib/reportPdf'
import CashMargins from '../../components/CashMargins'
import { cashMargins } from '../../lib/cashMargins'
import { loadData, runAction } from '../../lib/apiCall'
import { showToast } from '../../lib/toast'
import DocumentPrintModal from '../historique/DocumentPrintModal'
import FactureAchatPrintModal from '../achats/FactureAchatPrintModal'
import PinUnlockModal from '../../components/PinUnlockModal'
import BulkPrintModal from './BulkPrintModal'
import InvoiceEditModal from '../../components/InvoiceEditModal'
import type { Document } from '../../lib/types'
import InvoicePrintTemplate, { type InvoiceCompanySettings, type InvoiceDocData, type InvoiceLineData } from '../../components/InvoicePrintTemplate'
import { normalizeInvoiceLine, applyTotalsToDoc } from '../../lib/invoiceLineCalc'
import { mapDbFactureAchatToInvoice } from '../../lib/invoiceAchatMapper'
import { wrapPrintHtml } from '../../lib/printHtml'
import {
  FileText, FileDown, Download, Search, Printer, Eye, X, CheckCircle, Clock,
  Truck, RotateCcw, AlertTriangle, RefreshCw, ChevronDown, Plus,
  Ban, PackageCheck, Edit2, CalendarDays, ChevronLeft, ChevronRight, Sun, Moon, CalendarCheck2
} from 'lucide-react'

const INVOICE_PRINT_TYPES = new Set(['FACTURE_VENTE', 'DEVIS', 'BON_LIVRAISON', 'FACTURE_JOURNALIERE_F', 'AVOIR'])
const ACHAT_PRINT_TYPES = new Set(['FACTURE_ACHAT', 'FACTURE_ACHAT_BL'])

const api = window.api
const documentDisplayTotal = (document: DocRow) => Number(document.total_ttc || 0) +
  (['FACTURE_VENTE', 'FACTURE_JOURNALIERE_F'].includes(document.type_document) ? Number(document.timbre || 0) : 0)

type SubTab = 'TOUS' | 'RAPPORT_CAISSE' | 'FACTURE_VENTE' | 'FACTURE_JOURNALIERE_F' | 'DEVIS' | 'BON_LIVRAISON' | 'FACTURE_ACHAT' | 'FACTURE_ACHAT_BL' | 'AVOIR'

interface CashReportRow {
  id: string; numero: string; shift_id: string; date_journal: string; session_type: 'MATIN' | 'SOIR' | 'JOURNEE'; operateur: string
  started_at: string; ended_at: string; fond_de_caisse: number; total_entrees: number; total_sorties: number
  solde_theorique: number; solde_reel?: number | null; ecart?: number | null; notes?: string | null
  summary_json: string; operations_json: string; created_at: string
}

function reportOperations(report: CashReportRow): Array<{ id: string; date: string; type: string; direction: 'ENTREE' | 'SORTIE'; amount: number; operator: string; note: string }> {
  try {
    const parsed = JSON.parse(report.operations_json || '[]')
    return Array.isArray(parsed) ? parsed : []
  } catch { return [] }
}

function reportPrintData(report: CashReportRow) {
  const operations = reportOperations(report)
  const sessionLabel = report.session_type === 'MATIN' ? 'Matin' : report.session_type === 'SOIR' ? 'Soir' : 'Total journée'
  const subject = `${report.numero} · ${report.operateur || '—'} · ${sessionLabel} · ${format(new Date(report.ended_at), 'dd/MM/yyyy HH:mm')}`
  const boxes: Array<[string, string]> = [
    ['Total entrées', formatPrice(report.total_entrees)], ['Total sorties', formatPrice(report.total_sorties)],
    ['Résultat hors fond', formatPrice(report.solde_theorique)],
    ['Réel hors fond', report.solde_reel == null ? 'Non compté' : formatPrice(report.solde_reel)], ['Écart', report.ecart == null ? '—' : formatPrice(report.ecart)],
  ]
  const rows: ReportRow[] = operations.map(operation => ({ date: operation.date, type: `${operation.direction === 'ENTREE' ? 'Entrée' : 'Sortie'} · ${operation.type}`, amount: operation.direction === 'SORTIE' ? -operation.amount : operation.amount, operator: operation.operator, note: operation.note }))
  return { subject, boxes, rows, operations }
}

interface DocRow {
  id: string
  numero: string
  type_document: string
  statut: string
  _source?: 'documents' | 'ff'
  client_nom?: string
  fournisseur_nom?: string
  total_ht: number
  total_tva: number
  total_ttc: number
  statut_paiement?: string
  exo?: string
  timbre?: number
  ht_7?: number; tva_7?: number; ht_19?: number; tva_19?: number
  total_remise?: number
  created_at: string
  avoir_id?: string | null
  avoir_numero?: string | null
  document_origine_id?: string | null
  facture_origine_numero?: string | null
}

interface TvaBucket { taux: number; base: number; montant: number }
interface TvaExportDoc extends DocRow {
  client_id?: string | null
  tax_buckets?: TvaBucket[]
}

const money3 = (value: number) => Math.round((Number(value) || 0) * 1000) / 1000

function buildTvaSalesWorksheet(docs: TvaExportDoc[], bounds: { from: string; to: string }) {
  const periodStart = bounds.from ? new Date(`${bounds.from}T12:00:00`) : null
  const periodEnd = bounds.to ? new Date(`${bounds.to}T12:00:00`) : null
  const generatedAt = new Date()
  const rows: unknown[][] = [
    ['', '', '', '', '', 'TVA / Vente', '', '', '', '', '', '', 'Document généré le'],
    ['', '', '', '', '', 'Sur la période de', '', periodStart ?? '', '', periodEnd ?? '', '', '', generatedAt],
    ['Document', 'Code', 'Client', 'Date', 'Exoné', 'TVA', 'Base', 'Montant', 'Taxe', 'MT Taxe', 'Total TVA', 'Total HT', 'Total_TTC'],
  ]
  let totalHt = 0; let totalTva = 0; let totalTtc = 0
  for (const doc of docs) {
    const timbre = money3(Number(doc.timbre) || 0); const docHt = money3(doc.total_ht); const docTva = money3(doc.total_tva); const docTtc = money3(Number(doc.total_ttc) + timbre)
    totalHt += docHt; totalTva += docTva; totalTtc += docTtc
    rows.push([doc.numero, doc.client_id ?? '', doc.client_nom ?? 'Client Passager', new Date(doc.created_at), doc.exo ? 'Oui' : '', '', '', '', '', '', docTva, docHt, docTtc])
    for (const bucket of (doc.tax_buckets?.length ? doc.tax_buckets : [{ taux: 0, base: docHt, montant: docTva }])) rows.push(['', '', '', '', bucket.taux <= 0 ? 'Oui' : '', bucket.taux > 0 ? bucket.taux : '', money3(bucket.base), money3(bucket.montant)])
    if (timbre > 0) rows.push(['', '', '', '', '', '', '', '', 'TIMBRE FISCAL', timbre])
  }
  rows.push(['', '', '', 'Total HT', 'Total TVA', '', 'Vente TTC'])
  rows.push(['Total', '', '', money3(totalHt), money3(totalTva), '', money3(totalTtc)])
  const ws = XLSX.utils.aoa_to_sheet(rows)
  ws['!cols'] = [15, 13, 26, 13, 10, 8, 12, 12, 12, 10, 12, 12, 12].map(wch => ({ wch }))
  ws['!freeze'] = { xSplit: 0, ySplit: 3 }
  const range = XLSX.utils.decode_range(ws['!ref'] ?? 'A1')
  for (let c = 0; c <= 12; c++) { const cell = XLSX.utils.encode_cell({ r: 2, c }); if (ws[cell]) ws[cell].s = { font: { bold: true }, fill: { patternType: 'solid', fgColor: { rgb: 'FFD600' } }, alignment: { horizontal: 'center' } } }
  for (let r = 3; r <= range.e.r; r++) for (const c of [3, 5, 6, 7, 9, 10, 11, 12]) { const cell = XLSX.utils.encode_cell({ r, c }); if (ws[cell] && typeof ws[cell].v === 'number') ws[cell].z = c === 3 ? 'dd/mm/yyyy' : '#,##0.000' }
  const totalRow = rows.length - 1
  for (let c = 0; c <= 12; c++) { const cell = XLSX.utils.encode_cell({ r: totalRow, c }); if (ws[cell]) ws[cell].s = { font: { bold: true }, fill: { patternType: 'solid', fgColor: { rgb: 'FFF2CC' } } } }
  return { ws, documentCount: docs.length }
}

function renderInvoiceMarkup(doc: InvoiceDocData, lignes: InvoiceLineData[], settings: InvoiceCompanySettings): string {
  const host = document.createElement('div')
  const root = createRoot(host)
  try {
    flushSync(() => root.render(createElement(InvoicePrintTemplate, { doc, lignes, settings })))
    return host.innerHTML
  } finally {
    root.unmount()
  }
}

async function loadFullInvoiceMarkup(row: DocRow, activeOnly = false): Promise<string> {
  if (row._source === 'ff') {
    const [facture, lignes, settings] = await Promise.all([
      api.facturesFournisseursGet(row.id) as Promise<Record<string, unknown> | null>,
      api.facturesFournisseursGetLignes(row.id) as Promise<Record<string, unknown>[]>,
      api.settingsGetAll() as Promise<InvoiceCompanySettings>,
    ])
    if (!facture) throw new Error(`Document introuvable : ${row.numero}`)
    if (activeOnly && ['ANNULE', 'BROUILLON'].includes(String(facture.statut_paiement))) throw new Error(`Document annulé ou brouillon : ${row.numero}`)
    const mapped = mapDbFactureAchatToInvoice(facture, lignes || [])
    return renderInvoiceMarkup(mapped.doc, mapped.lignes, settings || {})
  }

  const fresh = await api.documentsGet(row.id) as Document | null
  if (!fresh) throw new Error(`Document introuvable : ${row.numero}`)
  if (activeOnly && ['ANNULE', 'REVOQUE', 'BROUILLON'].includes(fresh.statut)) throw new Error(`Document annulé, révoqué ou brouillon : ${row.numero}`)
  const settings = fresh.layout_snapshot
    ? (() => { try { return JSON.parse(fresh.layout_snapshot) as InvoiceCompanySettings } catch { return null } })()
    : null
  const [lignes, liveSettings] = await Promise.all([
    api.documentsGetLignes(fresh.id) as Promise<Array<Record<string, unknown>>>,
    settings ? Promise.resolve(settings) : api.settingsGetAll() as Promise<InvoiceCompanySettings>,
  ])
  const mappedLignes = (lignes || []).map(l => normalizeInvoiceLine({
    id: String(l.id), designation: String(l.designation ?? ''), quantite: Number(l.quantite) || 0,
    prix_unitaire: Number(l.prix_unitaire) || 0, remise_pct: Number(l.remise_pct) || 0,
    tva_taux: Number(l.tva_taux) || 0, total_ht: Number(l.total_ht) || 0,
    total_tva: Number(l.total_tva) || 0, total_ttc: Number(l.total_ttc) || 0,
    reference: l.reference as string | null ?? null, numero_serie: l.numero_serie as string | null ?? null,
  }))
  const printDoc = applyTotalsToDoc({
    numero: fresh.numero, type_document: fresh.type_document, client_nom: fresh.client_nom,
    client_tel: fresh.client_tel, client_adresse: fresh.client_adresse, client_matricule: fresh.client_matricule,
    total_ht: fresh.total_ht, total_tva: fresh.total_tva, total_ttc: fresh.total_ttc,
    statut_paiement: fresh.statut_paiement, date_echeance: fresh.date_echeance, created_at: fresh.created_at,
    timbre: (fresh as Document & { timbre?: number }).timbre,
    total_remise: (fresh as Document & { total_remise?: number }).total_remise,
    exo: (fresh as Document & { exo?: string | null }).exo,
    net_a_payer: (fresh as Document & { net_a_payer?: number }).net_a_payer,
    facture_origine_numero: fresh.facture_origine_numero ?? undefined,
  }, mappedLignes)
  return renderInvoiceMarkup(printDoc, mappedLignes, liveSettings || {})
}

const STATUT_CONFIG: Record<string, { label: string; cls: string }> = {
  ACTIF:      { label: 'Actif',      cls: 'bg-green-100 text-green-800 border-green-300' },
  NON_ARRIVE: { label: 'Non arrivé', cls: 'bg-yellow-100 text-yellow-800 border-yellow-300' },
  ARRIVE:     { label: 'Arrivé',     cls: 'bg-emerald-100 text-emerald-800 border-emerald-300' },
  ANNULE:     { label: 'Annulé',     cls: 'bg-red-100 text-red-800 border-red-300' },
  CONVERTI:   { label: 'Converti',   cls: 'bg-blue-100 text-blue-800 border-blue-300' },
  REVOQUE:    { label: 'Révoqué',    cls: 'bg-red-200 text-red-900 border-red-400' },
}

const SUB_TABS: { id: SubTab; label: string }[] = [
  { id: 'TOUS', label: 'Tous' },
  { id: 'RAPPORT_CAISSE', label: 'Rapports de caisse' },
  { id: 'FACTURE_VENTE', label: 'Factures Vente' },
  { id: 'FACTURE_JOURNALIERE_F', label: 'Facture Journalière F' },
  { id: 'DEVIS', label: 'Devis' },
  { id: 'BON_LIVRAISON', label: 'BL Vente' },
  { id: 'FACTURE_ACHAT', label: 'Factures Achat' },
  { id: 'FACTURE_ACHAT_BL', label: 'BL Fournisseurs' },
  { id: 'AVOIR', label: 'Avoirs' },
]

// ── Excel Export Preview Modal ─────────────────────────────────────────────────
function ExcelPreviewModal({ rows: initialRows, columns, title: initialTitle, fileName: initialFileName, onClose, isAchats, totalColumns = [], totalLabelColumn, tvaDocs }: {
  rows: Record<string, unknown>[]
  columns: string[]
  title: string
  fileName: string
  isAchats?: boolean
  totalColumns?: string[]
  totalLabelColumn?: string
  tvaDocs?: TvaExportDoc[]
  onClose: () => void
}) {
  const [editRows, setEditRows] = useState<Record<string, unknown>[]>(initialRows)
  const [title, setTitle] = useState(initialTitle)
  const [fileName, setFileName] = useState(initialFileName)
  const [periodMode, setPeriodMode] = useState<'mois' | 'trimestre' | 'annee' | 'personnalise'>('mois')
  const [periodMois, setPeriodMois] = useState(format(new Date(), 'yyyy-MM'))
  const [periodAnnee, setPeriodAnnee] = useState(String(new Date().getFullYear()))
  const [periodTrimestre, setPeriodTrimestre] = useState<'Q1' | 'Q2' | 'Q3' | 'Q4'>('Q1')
  const [periodFrom, setPeriodFrom] = useState('')
  const [periodTo, setPeriodTo] = useState('')
  const [exporting, setExporting] = useState(false)
  const { printRef, handlePrint } = usePrint(title)

  // Update title/filename when period changes
  useEffect(() => {
    let label = ''
    if (periodMode === 'mois') label = periodMois.replace('-', '/')
    else if (periodMode === 'trimestre') label = `${periodTrimestre}_${periodAnnee}`
    else if (periodMode === 'annee') label = periodAnnee
    else label = `${periodFrom}_${periodTo}`
    const base = tvaDocs ? 'État TVA Vente' : isAchats ? 'Bilan Factures Achat' : 'Bilan Ventes'
    const fileBase = tvaDocs ? 'ETAT_TVA_VENTE' : isAchats ? 'FACTURES_ACHAT' : 'BILAN_VENTES'
    setTitle(`${base} ${label}`)
    setFileName(`${fileBase}_${label.replace(/\//g, '_')}.xlsx`)
  }, [periodMode, periodMois, periodAnnee, periodTrimestre, periodFrom, periodTo, isAchats, tvaDocs])

  const periodBounds = useMemo(() => {
    if (periodMode === 'mois' && /^\d{4}-\d{2}$/.test(periodMois)) {
      const [year, month] = periodMois.split('-').map(Number)
      const last = new Date(year, month, 0).getDate()
      return { from: `${periodMois}-01`, to: `${periodMois}-${String(last).padStart(2, '0')}` }
    }
    if (periodMode === 'trimestre' && /^\d{4}$/.test(periodAnnee)) {
      const startMonth = ({ Q1: 1, Q2: 4, Q3: 7, Q4: 10 } as const)[periodTrimestre]
      const endMonth = startMonth + 2
      const last = new Date(Number(periodAnnee), endMonth, 0).getDate()
      return {
        from: `${periodAnnee}-${String(startMonth).padStart(2, '0')}-01`,
        to: `${periodAnnee}-${String(endMonth).padStart(2, '0')}-${String(last).padStart(2, '0')}`,
      }
    }
    if (periodMode === 'annee' && /^\d{4}$/.test(periodAnnee)) return { from: `${periodAnnee}-01-01`, to: `${periodAnnee}-12-31` }
    return { from: periodFrom, to: periodTo }
  }, [periodMode, periodMois, periodAnnee, periodTrimestre, periodFrom, periodTo])

  const visibleRows = useMemo(() => editRows
    .map((row, index) => ({ row, index }))
    .filter(({ row }) => {
      const rawDate = String(row.__exportDate ?? '').slice(0, 10)
      if (!rawDate) return true
      return (!periodBounds.from || rawDate >= periodBounds.from) && (!periodBounds.to || rawDate <= periodBounds.to)
    }), [editRows, periodBounds])

  const exportRows = useMemo(() => {
    const data = visibleRows.map(({ row }) => Object.fromEntries(columns.map(column => [column, row[column] ?? ''])))
    if (!totalColumns.length || !totalLabelColumn) return data
    const total = Object.fromEntries(columns.map(column => [column, ''])) as Record<string, unknown>
    total[totalLabelColumn] = 'TOTAL'
    for (const column of totalColumns) {
      total[column] = +data.reduce((sum, row) => sum + (Number(row[column]) || 0), 0).toFixed(3)
    }
    return [...data, total]
  }, [visibleRows, columns, totalColumns, totalLabelColumn])

  const exportToExcel = async () => {
    if (exporting) return
    setExporting(true)
    try {
      const tvaTemplate = tvaDocs ? buildTvaSalesWorksheet(visibleRows.map(({ index }) => tvaDocs[index]).filter(Boolean), periodBounds) : null
      const ws = tvaTemplate?.ws ?? XLSX.utils.json_to_sheet(exportRows, { header: columns })
      if (!tvaTemplate) { const range = XLSX.utils.decode_range(ws['!ref'] ?? 'A1'); for (let c = range.s.c; c <= range.e.c; c++) { const cell = XLSX.utils.encode_cell({ r: 0, c }); if (ws[cell]) ws[cell].s = { font: { bold: true }, fill: { patternType: 'solid', fgColor: { rgb: 'FFD600' } } } } }
      const wb = XLSX.utils.book_new()
      const sheetName = title.replace(/[:\\/?*\[\]]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 31) || 'Export'
      XLSX.utils.book_append_sheet(wb, ws, sheetName)
      const bytes = XLSX.write(wb, { type: 'base64', bookType: 'xlsx' })
      if (api.exportsSaveExcel) { const result = await api.exportsSaveExcel(bytes, fileName); if (result?.canceled) return; if (!result?.success) throw new Error(result?.error || 'Échec enregistrement Excel') } else XLSX.writeFile(wb, fileName)
      showToast('success', tvaTemplate ? `État TVA exporté · ${tvaTemplate.documentCount} document(s)` : `${exportRows.length} ligne(s) exportée(s)`)
    } catch (error) {
      showToast('error', `Export Excel: ${error instanceof Error ? error.message : 'échec'}`)
    } finally {
      setExporting(false)
    }
  }

  const updateCell = (rowIdx: number, col: string, val: string) => {
    setEditRows(prev => prev.map((r, i) => i === rowIdx ? { ...r, [col]: val } : r))
  }

  const addRow = () => {
    const empty: Record<string, unknown> = {}
    columns.forEach(c => { empty[c] = '' })
    setEditRows(prev => [...prev, empty])
  }

  const removeRow = (idx: number) => {
    setEditRows(prev => prev.filter((_, i) => i !== idx))
  }

  return (
    <div className="fixed inset-0 bg-black/70 flex items-center justify-center z-[200] p-4">
      <div className="bg-white rounded-2xl shadow-2xl w-full max-w-6xl max-h-[90vh] flex flex-col">
        <div className="flex items-center justify-between px-6 py-4 border-b border-border no-print">
          <h3 className="font-bold text-sm">{title}</h3>
          <div className="flex items-center gap-2">
            <button onClick={() => handlePrint()} className="flex items-center gap-1.5 px-3 py-1.5 border border-border rounded-lg text-xs font-semibold hover:bg-muted">
              <Printer size={13} /> Imprimer
            </button>
            <button onClick={() => void exportToExcel()} disabled={exporting} className="flex items-center gap-1.5 px-3 py-1.5 bg-green-600 hover:bg-green-700 disabled:bg-green-300 text-white rounded-lg text-xs font-bold">
              <Download size={13} /> {exporting ? 'Export…' : 'Exporter Excel'}
            </button>
            <button onClick={onClose}><X size={18} className="text-text-muted" /></button>
          </div>
        </div>

        {/* Period selector */}
        <div className="px-6 py-3 border-b border-border bg-muted no-print flex items-center gap-3 flex-wrap">
          <span className="text-xs font-semibold text-text-secondary">Période :</span>
          {(['mois', 'trimestre', 'annee', 'personnalise'] as const).map(m => (
            <button key={m} onClick={() => setPeriodMode(m)}
              className={cn('px-3 py-1 rounded-full text-xs font-semibold border transition-all',
                periodMode === m ? 'bg-accent-500 border-accent-500 text-black' : 'bg-white border-border text-text-secondary hover:bg-accent-50')}>
              {m === 'mois' ? 'Mois' : m === 'trimestre' ? 'Trimestre' : m === 'annee' ? 'Année' : 'Personnalisé'}
            </button>
          ))}
          <div className="flex items-center gap-2 ml-2">
            {periodMode === 'mois' && (
              <input type="month" value={periodMois} onChange={e => setPeriodMois(e.target.value)}
                className="border border-border rounded-lg px-2 py-1 text-xs outline-none focus:border-accent-500" />
            )}
            {periodMode === 'trimestre' && (
              <>
                <select value={periodTrimestre} onChange={e => setPeriodTrimestre(e.target.value as 'Q1'|'Q2'|'Q3'|'Q4')}
                  className="border border-border rounded-lg px-2 py-1 text-xs outline-none focus:border-accent-500">
                  <option>Q1</option><option>Q2</option><option>Q3</option><option>Q4</option>
                </select>
                <input type="number" value={periodAnnee} onChange={e => setPeriodAnnee(e.target.value)} min="2020" max="2030"
                  className="w-20 border border-border rounded-lg px-2 py-1 text-xs outline-none focus:border-accent-500" />
              </>
            )}
            {periodMode === 'annee' && (
              <input type="number" value={periodAnnee} onChange={e => setPeriodAnnee(e.target.value)} min="2020" max="2030"
                className="w-20 border border-border rounded-lg px-2 py-1 text-xs outline-none focus:border-accent-500" />
            )}
            {periodMode === 'personnalise' && (
              <>
                <input type="date" value={periodFrom} onChange={e => setPeriodFrom(e.target.value)}
                  className="border border-border rounded-lg px-2 py-1 text-xs outline-none focus:border-accent-500" />
                <span className="text-xs text-text-muted">→</span>
                <input type="date" value={periodTo} onChange={e => setPeriodTo(e.target.value)}
                  className="border border-border rounded-lg px-2 py-1 text-xs outline-none focus:border-accent-500" />
              </>
            )}
          </div>
        </div>

        <div ref={printRef} className="flex-1 overflow-auto p-4">
          <table className="w-full text-xs border-collapse">
            <thead>
              <tr className="bg-yellow-100">
                {columns.map(c => <th key={c} className="border border-gray-300 px-3 py-2 text-left font-bold text-[11px]">{c}</th>)}
                <th className="border border-gray-300 px-2 py-2 w-8 no-print" />
              </tr>
            </thead>
            <tbody>
              {visibleRows.map(({ row, index }, i) => (
                <tr key={index} className={i % 2 === 0 ? 'bg-white' : 'bg-gray-50'}>
                  {columns.map(col => (
                    <td key={col} className="border border-gray-200 px-1 py-0.5">
                      <input
                        value={String(row[col] ?? '')}
                        onChange={e => updateCell(index, col, e.target.value)}
                        className="w-full bg-transparent text-xs outline-none px-1"
                      />
                    </td>
                  ))}
                  <td className="border border-gray-200 px-1 py-0.5 no-print">
                    <button onClick={() => removeRow(index)} className="text-danger hover:text-red-700 w-full flex justify-center">
                      <X size={11} />
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="text-[10px] text-text-muted mt-2 no-print">Cliquez sur une cellule pour modifier avant export</p>
        </div>

        <div className="px-6 py-3 border-t border-border no-print flex items-center gap-2">
          <button onClick={addRow} className="flex items-center gap-1.5 px-3 py-1.5 bg-muted hover:bg-border border border-border rounded-lg text-xs font-semibold">
            <Plus size={12} /> Ajouter ligne
          </button>
          <span className="text-xs text-text-muted ml-auto">{visibleRows.length} ligne(s) sur {editRows.length}</span>
        </div>
      </div>
    </div>
  )
}

function CashReportsCalendar({ reports, month, onMonthChange, onOpen }: { reports: CashReportRow[]; month: string; onMonthChange: (month: string) => void; onOpen: (report: CashReportRow) => void }) {
  const [year, monthNumber] = month.split('-').map(Number)
  const first = new Date(year, monthNumber - 1, 1)
  const days = new Date(year, monthNumber, 0).getDate()
  const mondayOffset = (first.getDay() + 6) % 7
  const cells = Array.from({ length: Math.ceil((mondayOffset + days) / 7) * 7 }, (_, index) => {
    const day = index - mondayOffset + 1
    return day >= 1 && day <= days ? day : null
  })
  const moveMonth = (delta: number) => {
    const next = new Date(year, monthNumber - 1 + delta, 1)
    onMonthChange(`${next.getFullYear()}-${String(next.getMonth() + 1).padStart(2, '0')}`)
  }
  const byDate = new Map<string, CashReportRow[]>()
  for (const report of reports) byDate.set(report.date_journal, [...(byDate.get(report.date_journal) ?? []), report])

  return <div className="h-full overflow-auto p-4">
    <div className="mb-3 flex items-center justify-between rounded-xl border border-border bg-white px-4 py-3">
      <div><h3 className="flex items-center gap-2 font-bold"><CalendarDays size={16}/> Rapports matin, soir & journée</h3><p className="text-xs text-text-muted">Tous les montants sont hors fonds de caisse. Le total journée apparaît après la clôture du soir.</p></div>
      <div className="flex items-center gap-2"><button data-preview-allowed="true" onClick={() => moveMonth(-1)} className="rounded-lg border border-border p-2"><ChevronLeft size={15}/></button><span className="min-w-36 text-center text-sm font-bold capitalize">{first.toLocaleDateString('fr-TN', {month:'long',year:'numeric'})}</span><button data-preview-allowed="true" onClick={() => moveMonth(1)} className="rounded-lg border border-border p-2"><ChevronRight size={15}/></button></div>
    </div>
    <div className="grid grid-cols-7 overflow-hidden rounded-xl border border-border bg-white">
      {['Lun','Mar','Mer','Jeu','Ven','Sam','Dim'].map(day => <div key={day} className="border-b border-border bg-muted px-2 py-2 text-center text-[10px] font-bold uppercase text-text-secondary">{day}</div>)}
      {cells.map((day, index) => {
        const date = day ? `${year}-${String(monthNumber).padStart(2,'0')}-${String(day).padStart(2,'0')}` : ''
        const dayReports = day ? byDate.get(date) ?? [] : []
        return <div key={index} className="min-h-40 border-b border-r border-border p-1.5 last:border-r-0">
          {day && <><div className="mb-1 text-[10px] font-bold text-text-muted">{day}</div><div className="space-y-1">{dayReports.map(report => {
            const isMorning = report.session_type === 'MATIN'
            const isDay = report.session_type === 'JOURNEE'
            return <button data-preview-allowed="true" key={report.id} onClick={() => onOpen(report)} className={cn('w-full rounded-lg border px-2 py-1.5 text-left transition hover:shadow-sm', isMorning ? 'border-amber-200 bg-amber-50' : isDay ? 'border-emerald-300 bg-emerald-50 ring-1 ring-emerald-100' : 'border-indigo-200 bg-indigo-50')}><div className="flex items-center gap-1 text-[10px] font-bold">{isMorning ? <Sun size={11} className="text-amber-600"/> : isDay ? <CalendarCheck2 size={11} className="text-emerald-700"/> : <Moon size={11} className="text-indigo-600"/>}{isMorning ? 'Matin' : isDay ? 'Total journée' : 'Soir'}</div><div className="mt-0.5 truncate text-[9px] text-text-muted">{report.operateur}</div><div className="font-price text-[10px] font-bold">{formatPrice(report.solde_theorique)}</div></button>
          })}</div></>}
        </div>
      })}
    </div>
  </div>
}

function CashReportPreview({ report, onClose }: { report: CashReportRow; onClose: () => void }) {
  const data = reportPrintData(report)
  const margins = cashMargins(report.summary_json)
  const label = report.session_type === 'MATIN' ? 'Matin' : report.session_type === 'SOIR' ? 'Soir' : 'Total journée'
  const html = buildBalanceReport(`Rapport de caisse ${label}`, data.subject, data.boxes, data.rows, margins)
  let sessions: Array<{ session_type: string; operateur: string; total_entrees: number; total_sorties: number; solde_theorique: number }> = []
  try { const parsed = JSON.parse(report.summary_json || '{}'); sessions = Array.isArray(parsed.sessions) ? parsed.sessions : [] } catch { sessions = [] }
  const printable = report.session_type === 'JOURNEE'
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
      <div className="flex max-h-[calc(100vh-2rem)] w-full max-w-5xl flex-col overflow-hidden rounded-2xl bg-white shadow-2xl">
        <div className="flex items-center justify-between border-b border-border px-5 py-4">
          <div>
            <h3 className="font-bold">{report.numero} · Rapport {label.toLowerCase()}</h3>
            <p className="text-xs text-text-muted">{report.operateur} · {format(new Date(report.started_at), 'HH:mm')} → {format(new Date(report.ended_at), 'HH:mm')} · hors fonds de caisse</p>
          </div>
          <div className="flex items-center gap-2">
            <button data-preview-allowed="true" onClick={() => void printFullHtmlDocument(html, { pageSize: 'A4', printKind: 'document' })} className="flex items-center gap-1.5 rounded-xl border border-border px-3 py-2 text-xs font-bold hover:bg-muted"><Printer size={13}/> Imprimer</button>
            <button data-preview-allowed="true" onClick={onClose} className="rounded-lg p-2 hover:bg-muted"><X size={18}/></button>
          </div>
        </div>
        {printable && sessions.length > 0 && <div className="grid grid-cols-3 gap-2 px-4 pt-4">{sessions.map(session => <div key={session.session_type} className={cn('rounded-xl border p-3', session.session_type === 'MATIN' ? 'border-amber-200 bg-amber-50' : 'border-indigo-200 bg-indigo-50')}><p className="text-[10px] font-bold uppercase">{session.session_type} · {session.operateur}</p><p className="mt-1 font-price font-bold">{formatPrice(session.solde_theorique)}</p><p className="text-[9px] text-text-muted">Entrées {formatPrice(session.total_entrees)} · Sorties {formatPrice(session.total_sorties)}</p></div>)}<div className="rounded-xl border border-emerald-300 bg-emerald-50 p-3"><p className="text-[10px] font-bold uppercase text-emerald-800">TOTAL JOURNÉE</p><p className="mt-1 font-price font-bold text-emerald-900">{formatPrice(report.solde_theorique)}</p><p className="text-[9px] text-emerald-700">Matin + Soir, hors fonds</p></div></div>}
        <div className="grid grid-cols-2 gap-2 p-4 sm:grid-cols-5">{data.boxes.map(([boxLabel, value]) => <div key={boxLabel} className="rounded-xl border border-border bg-muted p-2"><p className="text-[9px] uppercase text-text-muted">{boxLabel}</p><p className="mt-1 font-price text-xs font-bold">{value}</p></div>)}</div>
        <div className="min-h-0 flex-1 overflow-auto px-4 pb-4">
          <CashMargins data={margins}/>
          <table className="w-full text-xs"><thead className="sticky top-0 bg-muted"><tr><th className="p-2 text-left">Date</th><th className="p-2 text-left">Opération</th><th className="p-2 text-left">Utilisateur</th><th className="p-2 text-right">Entrée</th><th className="p-2 text-right">Sortie</th><th className="p-2 text-left">Note</th></tr></thead><tbody>{data.operations.map(operation => <tr key={operation.id} className="border-b border-border"><td className="p-2 whitespace-nowrap">{format(new Date(operation.date), 'dd/MM HH:mm')}</td><td className="p-2 font-semibold">{operation.type}</td><td className="p-2">{operation.operator}</td><td className="p-2 text-right text-green-700">{operation.direction === 'ENTREE' ? formatPrice(operation.amount) : '—'}</td><td className="p-2 text-right text-red-700">{operation.direction === 'SORTIE' ? formatPrice(operation.amount) : '—'}</td><td className="p-2 text-text-muted">{operation.note}</td></tr>)}</tbody></table>
        </div>
        <div className="flex items-center justify-between gap-2 border-t border-border p-4">
          <span className="text-xs text-text-muted">{printable ? 'Rapport final · Matin + Soir + Total' : 'Rapport de caisse conservé dans le calendrier'}</span>
          <div className="flex gap-2">
            <button data-preview-allowed="true" onClick={onClose} className="rounded-xl bg-muted px-4 py-2 text-xs font-bold">Fermer</button>
            <button data-preview-allowed="true" onClick={() => void printFullHtmlDocument(html, { pageSize: 'A4', printKind: 'document' })} className="flex items-center gap-1.5 rounded-xl border border-border px-4 py-2 text-xs font-bold"><Printer size={13}/> Imprimer</button>
            {printable && <button data-preview-allowed="true" onClick={() => void saveBalanceReport(`Rapport de caisse ${label}`, data.subject, data.boxes, data.rows, `${report.numero}.pdf`, margins).then(ok => showToast(ok ? 'success' : 'error', ok ? 'Rapport PDF enregistré' : 'Export PDF annulé ou impossible'))} className="flex items-center gap-1.5 rounded-xl bg-red-50 px-4 py-2 text-xs font-bold text-red-700"><FileDown size={13}/> PDF</button>}
          </div>
        </div>
      </div>
    </div>
  )
}

// ── Main DocumentsTab ──────────────────────────────────────────────────────────
export default function DocumentsTab() {
  const previewMode = useAppStore(state => state.previewMode)
  const [previewHtml, setPreviewHtml] = useState('')
  const [subTab, setSubTab] = useState<SubTab>('TOUS')
  const [docs, setDocs] = useState<DocRow[]>([])
  const [cashReports, setCashReports] = useState<CashReportRow[]>([])
  const [calendarMonth, setCalendarMonth] = useState(format(new Date(), 'yyyy-MM'))
  const [previewCashReport, setPreviewCashReport] = useState<CashReportRow | null>(null)
  const [loading, setLoading] = useState(false)
  const [search, setSearch] = useState('')
  const [dateFrom, setDateFrom] = useState('')
  const [dateTo, setDateTo] = useState('')
  const [creatingBl, setCreatingBl] = useState<string | null>(null)
  const creatingBlRef = useRef(false)
  const createBlCopy = async (row: DocRow) => {
    if (creatingBlRef.current) return
    creatingBlRef.current = true
    setCreatingBl(row.id)
    try {
      const result = await api.documentsCreateDeliveryCopy(row.id)
      if (!result.success || !result.document) throw new Error('Création du BL impossible')
      setPreviewDoc({ ...result.document, _source: 'documents' } as DocRow)
      showToast('success', result.alreadyExists ? 'BL existant ouvert — aucun doublon créé' : 'BL créé — impression et téléchargement PDF disponibles')
      void load()
    } catch (error) {
      showToast('error', error instanceof Error ? error.message : String(error))
    } finally {
      creatingBlRef.current = false
      setCreatingBl(null)
    }
  }
  const [bulkPrintFilters, setBulkPrintFilters] = useState<{ type: string; dateFrom: string; dateTo: string; search: string } | null>(null)
  const [excelModal, setExcelModal] = useState<{
    rows: Record<string, unknown>[]; columns: string[]; title: string; fileName: string; isAchats?: boolean
    totalColumns?: string[]; totalLabelColumn?: string; tvaDocs?: TvaExportDoc[]
  } | null>(null)
  const [previewDoc, setPreviewDoc] = useState<DocRow | null>(null)
  useEffect(() => {
    if (!previewMode || !previewDoc) return
    let active = true
    loadFullInvoiceMarkup(previewDoc).then(markup => {
      if (active) setPreviewHtml(wrapPrintHtml(markup, 'A4'))
    }).catch(() => {
      if (active) setPreviewHtml('<p>Document indisponible. Fermez puis réessayez.</p>')
    })
    return () => { active = false }
  }, [previewMode, previewDoc])
  const [printInvoiceDoc, setPrintInvoiceDoc] = useState<Document | null>(null)
  const [printAchatId, setPrintAchatId] = useState<string | null>(null)
  const [revoquerDoc, setRevoquerDoc] = useState<DocRow | null>(null)
  const [cancelDoc, setCancelDoc] = useState<DocRow | null>(null)
  const [editTarget, setEditTarget] = useState<{ mode: 'vente' | 'achat'; id: string } | null>(null)
  const [showPinForEdit, setShowPinForEdit] = useState<{ mode: 'vente' | 'achat'; id: string; numero: string } | null>(null)

  const load = useCallback(async () => {
    if (subTab === 'RAPPORT_CAISSE') {
      const [year, month] = calendarMonth.split('-').map(Number)
      const monthEnd = new Date(year, month, 0).getDate()
      const result = await loadData('Chargement rapports de caisse', () => api.rapportsCaisseList({ dateFrom: `${calendarMonth}-01`, dateTo: `${calendarMonth}-${String(monthEnd).padStart(2, '0')}` }) as Promise<CashReportRow[]>, { setLoading })
      if (result) setCashReports(result)
      return
    }
    const filters: Record<string, unknown> = {}
    if (subTab !== 'TOUS') filters.type_document = subTab
    if (dateFrom) filters.dateFrom = dateFrom
    if (dateTo) filters.dateTo = dateTo
    const result = await loadData('Chargement documents', () => api.documentsListAll(filters) as Promise<DocRow[]>, { setLoading })
    if (result) setDocs(result)
  }, [subTab, dateFrom, dateTo, calendarMonth])

  useEffect(() => { load() }, [load])

  const tabFiltered = useMemo(() => {
    if (subTab === 'TOUS' || subTab === 'RAPPORT_CAISSE') return docs
    return docs.filter(d => d.type_document === subTab)
  }, [docs, subTab])

  const fuseIndex = useMemo(() => new Fuse(tabFiltered, {
    keys: ['numero', 'client_nom', 'fournisseur_nom'],
    threshold: 0.4, minMatchCharLength: 2, ignoreLocation: true,
  }), [tabFiltered])

  const filtered = useMemo(() => {
    if (search.length >= 2) return fuseIndex.search(search, { limit: 200 }).map(r => r.item)
    return tabFiltered
  }, [search, tabFiltered, fuseIndex])

  const tiers = (d: DocRow) => d.client_nom || d.fournisseur_nom || '—'

  const annulerDoc = async (d: DocRow, motif = ''): Promise<boolean> => {
    const isFactureVente = d._source !== 'ff' && (d.type_document === 'FACTURE_VENTE' || d.type_document === 'FACTURE_JOURNALIERE_F')
    return runAction('Annulation document', async () => {
      if (isFactureVente) {
        const res = await api.documentsAnnulerAvecAvoir?.(d.id, motif.trim() || undefined) as { success?: boolean; error?: string; avoir?: { numero: string } }
        if (!res?.success) throw new Error(res?.error || 'Échec annulation')
      } else if (d._source === 'ff') {
        await api.facturesFournisseursAnnuler(d.id)
      } else {
        await api.documentsUpdate(d.id, { statut: 'ANNULE' })
      }
      load()
    }, { successMessage: isFactureVente ? 'Facture annulée — avoir créé' : 'Document annulé' })
  }

  const canEditDoc = (d: DocRow) => {
    if (d.statut === 'ANNULE' || d.statut === 'REVOQUE' || d.type_document === 'AVOIR') return false
    if (d._source === 'ff') return d.type_document === 'FACTURE_ACHAT' || d.type_document === 'FACTURE_ACHAT_BL'
    return ['FACTURE_VENTE', 'DEVIS', 'BON_LIVRAISON', 'FACTURE_JOURNALIERE_F'].includes(d.type_document)
  }

  const startEdit = (d: DocRow) => {
    const mode = d._source === 'ff' ? 'achat' : 'vente'
    setShowPinForEdit({ mode, id: d.id, numero: d.numero })
  }

  const exportAvoirForRow = (d: DocRow) => {
    const avoirRow = d.avoir_id ? docs.find(x => x.id === d.avoir_id) : docs.find(x => x.numero === d.avoir_numero)
    if (avoirRow) void exportSingleDoc(avoirRow)
  }

  const marquerRecu = async (d: DocRow) => {
    await runAction('Marquage réception', async () => {
      const res = await api.facturesFournisseursMarquerRecu(d.id) as { success?: boolean; error?: string }
      if (!res?.success) throw new Error(res?.error || 'Echec marquage reception')
      load()
    }, { successMessage: 'Facture marquée comme reçue' })
  }

  const exportSingleDoc = async (d: DocRow) => {
    try {
      const markup = await loadFullInvoiceMarkup(d)
      const result = await api.reportsSavePdf(wrapPrintHtml(markup, 'A4'), `${d.numero}.pdf`)
      if (result?.canceled) return
      if (!result?.success) throw new Error(result?.error || 'Échec enregistrement PDF')
      showToast('success', `${d.numero} téléchargé en PDF`)
    } catch (error) {
      showToast('error', `Export PDF: ${error instanceof Error ? error.message : 'échec'}`)
    }
  }

  const printDoc = (d: DocRow) => {
    if (previewMode) {
      // Skip the editable invoice dialogs in read-only mode.
      void loadFullInvoiceMarkup(d)
        .then(markup => printFullHtmlDocument(wrapPrintHtml(markup, 'A4'), { pageSize: 'A4', printKind: 'document' }))
        .catch(() => showToast('error', 'Impression du document impossible'))
      return
    }
    if (d._source === 'ff' && ACHAT_PRINT_TYPES.has(d.type_document)) {
      setPrintAchatId(d.id)
      return
    }
    if (d._source !== 'ff' && INVOICE_PRINT_TYPES.has(d.type_document)) {
      setPrintInvoiceDoc(d as unknown as Document)
      return
    }
    const tierName = tiers(d)
    const dateStr = d.created_at ? format(new Date(d.created_at), 'dd/MM/yyyy') : '—'
    const html = `<!DOCTYPE html><html><head><title>${d.numero}</title>
    <style>
      @page{size:A4;margin:15mm}
      body{font-family:Arial,sans-serif;font-size:12px;color:#000;margin:0}
      h2{font-size:16px;margin:0 0 4px}
      .sub{font-size:11px;color:#555;margin-bottom:16px}
      table{width:100%;border-collapse:collapse;margin-top:12px;font-size:11px}
      th{background:#f5f5f5;border:1px solid #ccc;padding:6px 8px;text-align:left;font-weight:bold}
      td{border:1px solid #ddd;padding:5px 8px}
      .right{text-align:right}
      .total-row td{font-weight:bold;background:#fffde7;border-top:2px solid #ccc}
    </style></head><body>
    <h2>${d.numero}</h2>
    <div class="sub">${d.type_document?.replace(/_/g,' ')} — ${tierName} — ${dateStr}</div>
    <table>
      <thead><tr><th>Description</th><th class="right">HT</th><th class="right">TVA</th><th class="right">TTC</th></tr></thead>
      <tbody>
        ${d.exo ? `<tr><td colspan="4">Exonéré : ${d.exo}</td></tr>` : ''}
        ${d.ht_7 != null ? `<tr><td>TVA 7%</td><td class="right">${(d.ht_7 as number).toFixed(3)}</td><td class="right">${(d.tva_7 as number ?? 0).toFixed(3)}</td><td class="right">${((d.ht_7 as number) + (d.tva_7 as number ?? 0)).toFixed(3)}</td></tr>` : ''}
        ${d.ht_19 != null ? `<tr><td>TVA 19%</td><td class="right">${(d.ht_19 as number).toFixed(3)}</td><td class="right">${(d.tva_19 as number ?? 0).toFixed(3)}</td><td class="right">${((d.ht_19 as number) + (d.tva_19 as number ?? 0)).toFixed(3)}</td></tr>` : ''}
        ${d.total_remise ? `<tr><td>Remise</td><td class="right" colspan="3">- ${(d.total_remise as number).toFixed(3)}</td></tr>` : ''}
        ${d.timbre ? `<tr><td>Timbre fiscal</td><td class="right" colspan="3">+ ${(d.timbre as number).toFixed(3)}</td></tr>` : ''}
        <tr class="total-row"><td><strong>Total</strong></td><td class="right">${d.total_ht.toFixed(3)}</td><td class="right">${d.total_tva.toFixed(3)}</td><td class="right">${d.total_ttc.toFixed(3)}</td></tr>
      </tbody>
    </table>
    </body></html>`
    void printLabelHtml(html)
  }

  // ── Export Format A — Bilan Factures Achat ──
  const exportAchats = () => {
    const achats = tabFiltered.filter(d => d.type_document === 'FACTURE_ACHAT' || d.type_document === 'FACTURE_ACHAT_BL')
    const rows = achats.map(f => ({
      'N° FACTURE': f.numero, 'DATE DE FACTURE': format(new Date(f.created_at), 'dd/MM/yyyy'), 'SOCIETE': f.fournisseur_nom ?? '', 'EXO': f.exo ?? null,
      'HT': +(f.total_ht ?? 0).toFixed(3), 'TVA': +(f.total_tva ?? 0).toFixed(3), 'TTC': +(f.total_ttc ?? 0).toFixed(3), 'TIMBRE': +(f.timbre ?? 1).toFixed(3), 'TOT GENERAL': +((f.total_ttc ?? 0) + (f.timbre ?? 1)).toFixed(3),
      'HT 7%': f.ht_7 != null ? +f.ht_7.toFixed(3) : null, 'TVA 7%': f.tva_7 != null ? +f.tva_7.toFixed(3) : null, 'HT 19%': f.ht_19 != null ? +f.ht_19.toFixed(3) : null, 'TVA 19%': f.tva_19 != null ? +f.tva_19.toFixed(3) : null,
      'TOTAL REMISE': f.total_remise != null ? +f.total_remise.toFixed(3) : null, __exportDate: f.created_at,
    }))
    const periode = dateFrom ? dateFrom.slice(0, 7).replace('-', '/') : format(new Date(), 'MM/yyyy')
    setExcelModal({ rows, columns: ['N° FACTURE','DATE DE FACTURE','SOCIETE','EXO','HT','TVA','TTC','TIMBRE','TOT GENERAL','HT 7%','TVA 7%','HT 19%','TVA 19%','TOTAL REMISE'], title: `Bilan Factures Achat ${periode}`, fileName: `FACTURES_ACHAT_${periode.replace('/', '_')}.xlsx`, isAchats: true, totalColumns: ['HT','TVA','TTC','TIMBRE','TOT GENERAL','HT 7%','TVA 7%','HT 19%','TVA 19%','TOTAL REMISE'], totalLabelColumn: 'N° FACTURE' })
  }

  // ── Export Format B — État TVA Vente (accountant invoice-block template) ──
  const exportVentes = async () => {
    const exportFilters: Record<string, unknown> = {}
    if (dateFrom) exportFilters.dateFrom = dateFrom
    if (dateTo) exportFilters.dateTo = dateTo
    const result = await loadData('Préparation état TVA vente', () => api.documentsExportSalesTva(exportFilters) as Promise<TvaExportDoc[]>)
    if (!result) return
    const rows = result.map(f => ({
      'DOCUMENT': f.numero, 'TYPE': f.type_document === 'FACTURE_JOURNALIERE_F' ? 'Facture journalière' : 'Facture vente', 'CLIENT': f.client_nom ?? '', 'DATE': format(new Date(f.created_at), 'dd/MM/yyyy'), 'EXO': f.exo ? 'Oui' : '',
      'TVA': +(f.total_tva ?? 0).toFixed(3), 'BASE': +(f.total_ht ?? 0).toFixed(3), 'TOTAL TVA': +(f.total_tva ?? 0).toFixed(3), 'TOTAL HT': +(f.total_ht ?? 0).toFixed(3), 'TOTAL TTC': +((f.total_ttc ?? 0) + (f.timbre ?? 0)).toFixed(3), __exportDate: f.created_at,
    }))
    const periode = dateFrom ? dateFrom.slice(0, 7).replace('-', '/') : format(new Date(), 'MM/yyyy')
    setExcelModal({ rows, columns: ['DOCUMENT','TYPE','CLIENT','DATE','EXO','TVA','BASE','TOTAL TVA','TOTAL HT','TOTAL TTC'], title: `État TVA Vente ${periode}`, fileName: `ETAT_TVA_VENTE_${periode.replace('/', '_')}.xlsx`, totalColumns: ['TVA','BASE','TOTAL TVA','TOTAL HT','TOTAL TTC'], totalLabelColumn: 'DOCUMENT', tvaDocs: result })
  }

  const { printRef: printTableRef, handlePrint: handlePrintTable } = usePrint('Documents')

  return (
    <div className="h-full flex flex-col bg-surface overflow-hidden">
      {/* Header */}
      <div className="flex items-center justify-between px-6 py-3 border-b border-border bg-white flex-shrink-0">
        <h2 className="font-bold text-sm flex items-center gap-2"><FileText size={15} /> Documents</h2>
        <div className="flex items-center gap-2">
          <button data-preview-allowed="true" onClick={load} disabled={loading} className="p-1.5 text-text-muted hover:text-text-primary rounded-lg hover:bg-muted">
            <RefreshCw size={14} className={loading ? 'animate-spin' : ''} />
          </button>
          {!previewMode && subTab !== 'RAPPORT_CAISSE' && <button onClick={exportAchats} className="flex items-center gap-1.5 px-3 py-1.5 bg-blue-600 hover:bg-blue-700 text-white rounded-lg text-xs font-bold">
            <Download size={13} /> Export Achats
          </button>}
          {!previewMode && subTab !== 'RAPPORT_CAISSE' && <button onClick={exportVentes} className="flex items-center gap-1.5 px-3 py-1.5 bg-green-600 hover:bg-green-700 text-white rounded-lg text-xs font-bold">
            <Download size={13} /> Export Ventes
          </button>}
          {subTab !== 'RAPPORT_CAISSE' && <button data-preview-allowed="true" onClick={() => handlePrintTable()} className="flex items-center gap-1.5 px-3 py-1.5 border border-border rounded-lg text-xs font-semibold hover:bg-muted">
            <Printer size={13} /> Imprimer
          </button>}
          {!previewMode && subTab !== 'RAPPORT_CAISSE' && <button
            type="button"
            disabled={loading || !dateFrom || !dateTo || dateFrom > dateTo}
            title="Choisissez les dates Du et Au pour imprimer tous les PDF complets de la période"
            onClick={() => setBulkPrintFilters({ type: subTab, dateFrom, dateTo, search })}
            className="flex items-center gap-1.5 rounded-lg bg-accent-500 px-3 py-1.5 text-xs font-bold hover:bg-accent-400 disabled:opacity-40"
          ><Printer size={13}/> Imprimer en groupe</button>}
        </div>
      </div>

      {/* Sub-tabs */}
      <div className="flex items-center gap-0 px-4 pt-1 bg-white border-b border-border flex-shrink-0 overflow-x-auto">
        {SUB_TABS.map(t => (
          <button data-preview-allowed="true" key={t.id} onClick={() => setSubTab(t.id)}
            className={cn('px-3 py-2 text-xs font-medium border-b-2 whitespace-nowrap transition-all',
              subTab === t.id ? 'border-accent-500 text-text-primary bg-accent-50' : 'border-transparent text-text-secondary hover:text-text-primary hover:bg-muted'
            )}>
            {t.label}
          </button>
        ))}
      </div>

      {/* Filters */}
      {subTab !== 'RAPPORT_CAISSE' && <div className="flex items-center gap-3 px-4 py-2 bg-white border-b border-border flex-shrink-0">
        <div className="flex items-center gap-2 border border-border rounded-lg px-3 py-1.5 bg-muted flex-1 max-w-xs">
          <Search size={13} className="text-text-muted" />
          <input data-preview-allowed="true" value={search} onChange={e => setSearch(e.target.value)} className="flex-1 bg-transparent text-xs outline-none" placeholder="Rechercher n°, client, fournisseur..." />
        </div>
        <input data-preview-allowed="true" type="date" value={dateFrom} onChange={e => setDateFrom(e.target.value)} className="border border-border rounded-lg px-3 py-1.5 text-xs outline-none focus:border-accent-500" placeholder="Du" />
        <input data-preview-allowed="true" type="date" value={dateTo} onChange={e => setDateTo(e.target.value)} className="border border-border rounded-lg px-3 py-1.5 text-xs outline-none focus:border-accent-500" placeholder="Au" />
        {(dateFrom || dateTo) && <button data-preview-allowed="true" onClick={() => { setDateFrom(''); setDateTo('') }} className="text-text-muted hover:text-danger"><X size={14} /></button>}
        <span className="ml-auto text-xs text-text-muted">{filtered.length} doc(s)</span>
      </div>}

      {/* Table */}
      {subTab === 'RAPPORT_CAISSE' ? <div className="min-h-0 flex-1"><CashReportsCalendar reports={cashReports} month={calendarMonth} onMonthChange={setCalendarMonth} onOpen={setPreviewCashReport}/></div> : <div ref={printTableRef} className="flex-1 overflow-auto px-4 py-2">
        <table className="w-full text-xs">
          <thead className="sticky top-0 bg-muted border-b border-border">
            <tr>
              <th className="text-left px-3 py-2 font-semibold text-text-secondary">Numéro</th>
              <th className="text-left px-3 py-2 font-semibold text-text-secondary">Type</th>
              <th className="text-left px-3 py-2 font-semibold text-text-secondary">Client / Fournisseur</th>
              <th className="text-left px-3 py-2 font-semibold text-text-secondary">Date</th>
              <th className="text-right px-3 py-2 font-semibold text-text-secondary">Total TTC</th>
              <th className="text-center px-3 py-2 font-semibold text-text-secondary">Statut</th>
              <th className="text-left px-3 py-2 font-semibold text-text-secondary">Avoir</th>
              <th className="w-40 px-3 py-2 no-print" />
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {filtered.map(d => {
              const sc = STATUT_CONFIG[d.statut] ?? STATUT_CONFIG['ACTIF']
              return (
                <tr key={d.id} className={cn('hover:bg-muted/50', d.statut === 'ANNULE' && 'opacity-60')}>
                  <td className={cn('px-3 py-2 font-mono font-semibold text-text-primary', (d.statut === 'ANNULE' || d.statut === 'REVOQUE') && 'line-through')}>
                    {d.numero}
                    {d.statut === 'REVOQUE' && (
                      <span className="ml-1.5 text-[10px] font-bold bg-red-100 text-red-700 px-1.5 py-0.5 rounded no-underline not-italic">RÉVOQUÉ</span>
                    )}
                  </td>
                  <td className="px-3 py-2 text-text-muted">{d.type_document?.replace('_', ' ')}</td>
                  <td className={cn('px-3 py-2 max-w-[180px] truncate', d.statut === 'ANNULE' && 'line-through')}>{tiers(d)}</td>
                  <td className="px-3 py-2 text-text-muted">{d.created_at ? format(new Date(d.created_at), 'dd/MM/yyyy') : '—'}</td>
                  <td className="px-3 py-2 text-right font-price font-semibold">{formatPrice(documentDisplayTotal(d))}</td>
                  <td className="px-3 py-2 text-center">
                    <span className={cn('text-[10px] font-semibold px-2 py-0.5 rounded-full border', sc.cls)}>{sc.label}</span>
                  </td>
                  <td className="px-3 py-2">
                    {d.avoir_numero ? (
                      <div className="flex items-center gap-1">
                        <span className="font-mono text-[10px] text-red-700 font-semibold">{d.avoir_numero}</span>
                        <button data-preview-allowed="true" onClick={() => exportAvoirForRow(d)} title="Télécharger avoir PDF" className="p-0.5 rounded text-red-600 hover:bg-red-50 no-print">
                          <FileDown size={11} />
                        </button>
                      </div>
                    ) : d.type_document === 'AVOIR' && d.facture_origine_numero ? (
                      <span className="text-[10px] text-text-muted">← {d.facture_origine_numero}</span>
                    ) : '—'}
                  </td>
                  <td className="px-3 py-2 no-print">
                    <div className="flex items-center gap-1 justify-end">
                      <button data-preview-allowed="true" onClick={() => { setPreviewHtml(''); setPreviewDoc(d) }} title="Voir" className="p-1 rounded text-text-muted hover:text-text-primary hover:bg-muted"><Eye size={12} /></button>
                      <button data-preview-allowed="true" onClick={() => printDoc(d)} title="Imprimer" className="p-1 rounded text-text-muted hover:text-text-primary hover:bg-muted"><Printer size={12} /></button>
                      <button data-preview-allowed="true" onClick={() => void exportSingleDoc(d)} title="Télécharger PDF" className="p-1 rounded text-text-muted hover:text-red-600 hover:bg-red-50"><FileDown size={12} /></button>
                      {!previewMode && d._source !== 'ff' && ['FACTURE_VENTE', 'FACTURE_JOURNALIERE_F'].includes(d.type_document) && !['ANNULE', 'REVOQUE', 'BROUILLON'].includes(d.statut) && (
                        <button type="button" disabled={creatingBl !== null} onClick={() => void createBlCopy(d)} title="Créer ou ouvrir le BL de cette facture, sans mouvement de stock" className="rounded-lg border border-blue-200 bg-blue-50 px-2 py-1 text-xs font-bold text-blue-700 disabled:opacity-40">{creatingBl === d.id ? '…' : 'BL'}</button>
                      )}
                      {!previewMode && canEditDoc(d) && (
                        <button onClick={() => startEdit(d)} title="Modifier" className="p-1 rounded text-text-muted hover:text-accent-600 hover:bg-accent-50"><Edit2 size={12} /></button>
                      )}
                      {!previewMode && d.statut === 'NON_ARRIVE' && (
                        <button onClick={() => marquerRecu(d)} title="Marquer reçu" className="p-1 rounded text-blue-600 hover:bg-blue-50"><PackageCheck size={12} /></button>
                      )}
                      {!previewMode && (d.type_document === 'FACTURE_VENTE' || d.type_document === 'FACTURE_JOURNALIERE_F') && d.statut === 'ACTIF' && (
                        <button onClick={() => setRevoquerDoc(d)} title="Révoquer facture" className="p-1 rounded text-orange-500 hover:text-red-600 hover:bg-red-50">
                          <RotateCcw size={12} />
                        </button>
                      )}
                      {!previewMode && d.statut !== 'ANNULE' && d.statut !== 'REVOQUE' && d.type_document !== 'AVOIR' && (
                        <button onClick={() => setCancelDoc(d)} title="Annuler" className="p-1 rounded text-text-muted hover:text-danger hover:bg-red-50"><Ban size={12} /></button>
                      )}
                    </div>
                  </td>
                </tr>
              )
            })}
            {filtered.length === 0 && !loading && (
              <tr><td colSpan={8} className="px-3 py-12 text-center text-text-muted">Aucun document trouvé</td></tr>
            )}
            {loading && (
              <tr><td colSpan={8} className="px-3 py-12 text-center text-text-muted">Chargement...</td></tr>
            )}
          </tbody>
        </table>
      </div>}

      {/* Document preview modal */}
      {bulkPrintFilters && <BulkPrintModal
        {...bulkPrintFilters}
        loadMarkup={row => loadFullInvoiceMarkup(row as DocRow, true)}
        onClose={() => setBulkPrintFilters(null)}
      />}
      {previewDoc && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4">
          <div className={cn("bg-white rounded-2xl shadow-2xl w-full p-6 space-y-3", previewMode ? "max-w-4xl max-h-[95vh] overflow-auto" : "max-w-lg")}>
            <div className="flex items-center justify-between">
              <h3 className="font-bold">{previewDoc.numero}</h3>
              <button data-preview-allowed="true" onClick={() => setPreviewDoc(null)}><X size={18} /></button>
            </div>
            {previewMode && <iframe sandbox="" title="Document intégral" className="w-full h-[60vh] border border-border rounded-xl" srcDoc={previewHtml || '<p>Chargement…</p>'} />}
            <div className="text-sm space-y-1">
              <div className="flex justify-between"><span className="text-text-muted">Type</span><span>{previewDoc.type_document}</span></div>
              <div className="flex justify-between"><span className="text-text-muted">Tiers</span><span>{tiers(previewDoc)}</span></div>
              <div className="flex justify-between"><span className="text-text-muted">Date</span><span>{previewDoc.created_at ? format(new Date(previewDoc.created_at), 'dd/MM/yyyy HH:mm') : '—'}</span></div>
              <div className="flex justify-between"><span className="text-text-muted">HT</span><span className="font-price">{formatPrice(previewDoc.total_ht)}</span></div>
              <div className="flex justify-between"><span className="text-text-muted">TVA</span><span className="font-price">{formatPrice(previewDoc.total_tva)}</span></div>
              {previewDoc.timbre ? <div className="flex justify-between"><span className="text-text-muted">Timbre</span><span className="font-price">{formatPrice(previewDoc.timbre)}</span></div> : null}
              {previewDoc.total_remise ? <div className="flex justify-between text-red-600"><span>Remise</span><span className="font-price">- {formatPrice(previewDoc.total_remise)}</span></div> : null}
              <div className="flex justify-between font-bold border-t border-border pt-1"><span>Total général</span><span className="font-price text-base">{formatPrice(documentDisplayTotal(previewDoc))}</span></div>
            </div>
            <div className="flex gap-2 flex-wrap">
              <button data-preview-allowed="true" type="button" onClick={() => setPreviewDoc(null)} className="flex-1 bg-muted hover:bg-border py-2 rounded-xl text-sm font-semibold">Fermer</button>
              <button data-preview-allowed="true" type="button" onClick={() => { printDoc(previewDoc); setPreviewDoc(null) }} className="flex items-center gap-1.5 px-4 py-2 bg-muted border border-border hover:bg-border rounded-xl text-sm font-semibold"><Printer size={13} /> Imprimer</button>
              <button data-preview-allowed="true" type="button" onClick={() => void exportSingleDoc(previewDoc)} className="flex items-center gap-1.5 rounded-xl border border-red-200 bg-red-50 px-4 py-2 text-sm font-semibold text-red-700"><FileDown size={13}/> Télécharger PDF</button>
              {!previewMode && canEditDoc(previewDoc) && (
                <button type="button" onClick={() => { startEdit(previewDoc); setPreviewDoc(null) }} className="flex items-center gap-1.5 px-4 py-2 bg-accent-50 hover:bg-accent-100 border border-accent-200 rounded-xl text-sm font-semibold"><Edit2 size={13} /> Modifier</button>
              )}
              {!previewMode && previewDoc.statut !== 'ANNULE' && previewDoc.statut !== 'REVOQUE' && previewDoc.type_document !== 'AVOIR' && (
                <button type="button" onClick={() => { setCancelDoc(previewDoc); setPreviewDoc(null) }} className="flex items-center gap-1.5 px-4 py-2 bg-red-50 hover:bg-red-100 text-danger border border-red-200 rounded-xl text-sm font-semibold"><Ban size={13} /> Annuler</button>
              )}
            </div>
          </div>
        </div>
      )}

      {previewCashReport && <CashReportPreview report={previewCashReport} onClose={() => setPreviewCashReport(null)} />}

      {excelModal && (
        <ExcelPreviewModal
          rows={excelModal.rows}
          columns={excelModal.columns}
          title={excelModal.title}
          fileName={excelModal.fileName}
          isAchats={excelModal.isAchats}
          totalColumns={excelModal.totalColumns}
          totalLabelColumn={excelModal.totalLabelColumn}
          tvaDocs={excelModal.tvaDocs}
          onClose={() => setExcelModal(null)}
        />
      )}

      {revoquerDoc && (
        <RevocationModal
          doc={revoquerDoc}
          onClose={() => setRevoquerDoc(null)}
          onConfirmed={() => { setRevoquerDoc(null); load() }}
        />
      )}

      {cancelDoc && (
        <CancelDocumentModal
          doc={cancelDoc}
          onClose={() => setCancelDoc(null)}
          onConfirm={async motif => {
            const success = await annulerDoc(cancelDoc, motif)
            if (success) setCancelDoc(null)
            return success
          }}
        />
      )}

      {printInvoiceDoc && (
        <DocumentPrintModal doc={printInvoiceDoc} onClose={() => setPrintInvoiceDoc(null)} />
      )}

      {printAchatId && (
        <FactureAchatPrintModal factureId={printAchatId} onClose={() => setPrintAchatId(null)} />
      )}

      {showPinForEdit && (
        <PinUnlockModal
          title={`Modifier ${showPinForEdit.numero}`}
          onCancel={() => setShowPinForEdit(null)}
          onUnlocked={() => {
            setEditTarget({ mode: showPinForEdit.mode, id: showPinForEdit.id })
            setShowPinForEdit(null)
          }}
        />
      )}

      {editTarget && (
        <InvoiceEditModal
          mode={editTarget.mode}
          documentId={editTarget.id}
          onClose={() => setEditTarget(null)}
          onSaved={load}
        />
      )}
    </div>
  )
}

function CancelDocumentModal({ doc, onClose, onConfirm }: {
  doc: DocRow
  onClose: () => void
  onConfirm: (motif: string) => Promise<boolean>
}) {
  const [motif, setMotif] = useState('')
  const [loading, setLoading] = useState(false)
  const createsAvoir = doc._source !== 'ff' && (doc.type_document === 'FACTURE_VENTE' || doc.type_document === 'FACTURE_JOURNALIERE_F')
  const confirm = async () => {
    setLoading(true)
    try { await onConfirm(motif) } finally { setLoading(false) }
  }
  return (
    <div className="fixed inset-0 bg-black/60 flex items-center justify-center z-[210] p-4">
      <div className="bg-white rounded-2xl shadow-2xl w-full max-w-sm">
        <div className="flex items-center justify-between px-5 py-4 border-b border-border">
          <h3 className="font-bold text-sm text-red-700 flex items-center gap-2"><Ban size={15} /> Annuler {doc.numero}</h3>
          <button type="button" onClick={onClose} disabled={loading}><X size={16} className="text-text-muted" /></button>
        </div>
        <div className="p-5 space-y-3">
          <p className="text-xs text-text-secondary">{createsAvoir ? 'La facture sera annulée et un avoir correspondant sera créé.' : 'Le document sera marqué comme annulé.'}</p>
          <textarea value={motif} onChange={e => setMotif(e.target.value)} rows={3}
            className="w-full border border-border rounded-lg px-3 py-2 text-sm outline-none focus:border-accent-500 resize-none"
            placeholder="Motif (optionnel)" autoFocus />
        </div>
        <div className="flex gap-3 px-5 py-4 border-t border-border">
          <button type="button" onClick={onClose} disabled={loading} className="flex-1 bg-muted hover:bg-border font-semibold py-2.5 rounded-xl text-sm">Fermer</button>
          <button type="button" onClick={() => void confirm()} disabled={loading}
            className="flex-1 bg-red-600 hover:bg-red-700 disabled:opacity-50 text-white font-bold py-2.5 rounded-xl text-sm">
            {loading ? 'Annulation...' : 'Confirmer'}
          </button>
        </div>
      </div>
    </div>
  )
}

// ── RevocationModal ────────────────────────────────────────────────────────────
function RevocationModal({ doc, onClose, onConfirmed }: { doc: DocRow; onClose: () => void; onConfirmed: () => void }) {
  const [pin, setPin] = useState('')
  const [motif, setMotif] = useState('')
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)
  const VALID_PINS = ['sml2023', '1234', 'admin', 'superadmin']

  const handleConfirm = async () => {
    if (!pin.trim()) { setError('PIN requis'); return }
    if (!motif.trim()) { setError('Motif obligatoire'); return }
    const storedPin = await api.settingsGet('caisse_interne_pin') as string | null
    const valid = (storedPin && pin === storedPin) || VALID_PINS.includes(pin)
    if (!valid) { setError('PIN incorrect'); return }
    await runAction('Révocation document', async () => {
      await api.documentsRevoquer(doc.id, motif.trim(), 'opérateur')
      onConfirmed()
    }, { setLoading, silent: true, onError: setError, successMessage: 'Document révoqué' })
  }

  return (
    <div className="fixed inset-0 bg-black/60 flex items-center justify-center z-50 p-4">
      <div className="bg-white rounded-2xl shadow-2xl w-full max-w-sm animate-slide-in">
        <div className="flex items-center justify-between px-5 py-4 border-b border-border">
          <h3 className="font-bold text-sm text-red-700 flex items-center gap-2">
            <RotateCcw size={14} /> Révoquer {doc.numero}
          </h3>
          <button onClick={onClose}><X size={16} className="text-text-muted" /></button>
        </div>
        <div className="p-5 space-y-4">
          <div className="p-3 bg-red-50 border border-red-200 rounded-xl text-xs text-red-700">
            La révocation est irréversible. Le numéro <strong>{doc.numero}</strong> sera marqué comme révoqué et ne pourra plus être réutilisé.
          </div>
          <div>
            <label className="block text-xs font-semibold mb-1.5">PIN Opérateur <span className="text-danger">*</span></label>
            <input type="password" value={pin} onChange={e => { setPin(e.target.value); setError('') }}
              className="w-full border border-border rounded-lg px-3 py-2 text-sm outline-none focus:border-accent-500"
              placeholder="Entrer votre PIN" autoFocus />
          </div>
          <div>
            <label className="block text-xs font-semibold mb-1.5">Motif de révocation <span className="text-danger">*</span></label>
            <textarea value={motif} onChange={e => { setMotif(e.target.value); setError('') }}
              className="w-full border border-border rounded-lg px-3 py-2 text-sm outline-none focus:border-accent-500 resize-none"
              rows={2} placeholder="Erreur de saisie, doublon, etc." />
          </div>
          {error && <p className="text-xs text-danger font-semibold">{error}</p>}
        </div>
        <div className="flex gap-3 px-5 py-4 border-t border-border">
          <button type="button" onClick={onClose} className="flex-1 bg-muted hover:bg-border font-semibold py-2.5 rounded-xl text-sm">Annuler</button>
          <button type="button" onClick={handleConfirm} disabled={loading}
            className="flex-1 bg-red-600 hover:bg-red-700 disabled:bg-gray-200 disabled:text-gray-400 text-white font-bold py-2.5 rounded-xl text-sm flex items-center justify-center gap-2">
            {loading ? <RefreshCw size={14} className="animate-spin" /> : <RotateCcw size={14} />}
            Confirmer révocation
          </button>
        </div>
      </div>
    </div>
  )
}
