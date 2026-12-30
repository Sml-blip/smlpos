import { reserveDocumentNumber } from '../../lib/numbering'
import { useState, useEffect, useCallback, Fragment, type ReactNode } from 'react'
import { GameInvite, useGame, type GameTransaction } from '../../components/GameMode'
import type { Vente, LigneVente, Reparation, Document as DocType, Produit } from '../../lib/types'

interface Client { id: string; nom: string; telephone?: string; adresse?: string; matricule_fiscal?: string; solde_credit: number }
import { formatPrice, formatDate, generateId } from '../../lib/utils'
import { cn } from '../../lib/utils'
import { useAppStore } from '../../store/appStore'
import { loadData, runAction } from '../../lib/apiCall'
import { showToast } from '../../lib/toast'
import {
  ShoppingBag, Wrench, Calendar, Download, RefreshCw, ChevronDown, ChevronUp,
  CreditCard, Banknote, FileCheck, Layers, X, Eye, TrendingUp, Bike,
  CheckCircle, Clock, Package, FileText, Ban, Plus, Search, Printer, ScrollText, Repeat2
} from 'lucide-react'
import * as XLSX from 'xlsx'
import DocumentPrintModal from './DocumentPrintModal'
import { ConvertVenteDocModal, VenteTicketPrintModal } from './VenteHistoriqueActions'
import SaleExchangeModal, { type ExchangeResult } from './SaleExchangeModal'
import TeamAttributionBadge from '../../components/TeamAttributionBadge'
import { ACTIVITY_LABELS, formatActivityDetails } from '../../lib/activityLabels'
import { printLabelHtml } from '../../lib/nativePrint'
import { SML_TICKET_LOGO_DATA_URL } from '../../assets/sml-ticket-logo-data'

const api = window.api
const venteDisplayTotal = (vente: Vente) => Number(vente.total_ttc || 0) + Number(vente.timbre_fiscal || 0)
const documentDisplayTotal = (document: DocType) => Number(document.total_ttc || 0) +
  (['FACTURE_VENTE', 'FACTURE_JOURNALIERE_F'].includes(document.type_document) ? Number(document.timbre || 0) : 0)
const HISTORIQUE_PRESET_KEY = 'smlpos_historique_preset'
const HISTORIQUE_FROM_KEY = 'smlpos_historique_from'
const HISTORIQUE_TO_KEY = 'smlpos_historique_to'

type SubTab = 'ventes' | 'reparations' | 'documents' | 'journal'
type StatutRep = 'EN_ATTENTE' | 'DIAGNOSTIC' | 'DEVIS' | 'ATTENTE_PIECES' | 'EN_COURS' | 'TERMINE' | 'NON_REPARABLE' | 'RENDU' | 'ANNULE'
type MissingDailyInvoiceDay = {
  local_date: string
  sale_count: number
  total_ttc: number
  day_sale_count: number
  day_total_ttc: number
}

type RepairPaymentInfo = {
  paid: boolean
  totalFinal?: number
  technicianSpent?: number
  at?: string
}

function getRepairPaymentInfo(repair: Reparation): RepairPaymentInfo | null {
  const marker = String(repair.notes_technicien ?? '').match(/\[SMLPOS_PAYMENT\](\{[^\r\n]*\})/)
  if (!marker) return null
  try {
    const parsed = JSON.parse(marker[1]) as RepairPaymentInfo
    return typeof parsed.paid === 'boolean' ? parsed : null
  } catch {
    return null
  }
}

const escapeReceipt = (value: unknown) => String(value ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

async function printRepairPaymentReceipt(repair: Reparation, amount: number, operator?: string) {
  const paidAt = new Date().toLocaleString('fr-TN')
  const html = `<!DOCTYPE html><html><head><meta charset="UTF-8"><title>Reçu ${escapeReceipt(repair.numero)}</title><style>@page{size:80mm auto;margin:0}*{box-sizing:border-box}body{width:80mm;margin:0;padding:5mm 4mm;font-family:Arial,sans-serif;color:#111;font-size:11px}.header{text-align:center;border-bottom:1px dashed #777;padding-bottom:3mm}.logo{display:block;width:42mm;max-width:76%;height:auto;margin:0 auto}.brand{font-size:17px;font-weight:900;margin-top:1mm}.subtitle{font-size:10px;margin-top:1mm}.number{display:inline-block;margin-top:2mm;border:1px solid #111;border-radius:10px;padding:1mm 3mm;font-family:monospace;font-weight:700}.section{padding:3mm 0;border-bottom:1px dashed #aaa}.row{display:flex;justify-content:space-between;gap:3mm;margin:1.3mm 0}.row span:first-child{color:#666}.value{text-align:right;font-weight:700}.paid{margin-top:3mm;border:2px solid #111;border-radius:3mm;padding:3mm;text-align:center}.paid small{display:block;text-transform:uppercase;letter-spacing:.8px}.paid strong{display:block;font-size:21px;margin-top:1mm}.status{display:inline-block;margin-top:2mm;border-radius:10px;background:#111;color:#fff;padding:1.5mm 4mm;font-weight:800}.footer{text-align:center;margin-top:4mm;font-size:9px;color:#555}</style></head><body><div class="header"><img class="logo" src="${SML_TICKET_LOGO_DATA_URL}" alt="SML"><div class="brand">SML informatique</div><div class="subtitle">Reçu de paiement réparation</div><div class="number">${escapeReceipt(repair.numero)}</div></div><div class="section"><div class="row"><span>Client</span><span class="value">${escapeReceipt(repair.client_nom || 'Client')}</span></div><div class="row"><span>Téléphone</span><span class="value">${escapeReceipt(repair.client_tel || '—')}</span></div><div class="row"><span>Appareil</span><span class="value">${escapeReceipt([repair.type_appareil,repair.marque,repair.modele].filter(Boolean).join(' '))}</span></div><div class="row"><span>Date paiement</span><span class="value">${escapeReceipt(paidAt)}</span></div>${operator?`<div class="row"><span>Agent</span><span class="value">${escapeReceipt(operator)}</span></div>`:''}</div><div class="paid"><small>Montant reçu</small><strong>${amount.toFixed(3)} DT</strong><span class="status">PAYÉ</span></div><div class="footer">Merci pour votre confiance</div></body></html>`
  await printLabelHtml(html, '80mm')
}

const STATUT_CONFIG: Record<StatutRep, { label: string; color: string; icon: ReactNode }> = {
  EN_ATTENTE: { label: 'En attente', color: 'bg-yellow-100 text-yellow-800 border border-yellow-200', icon: <Clock size={11} /> },
  DIAGNOSTIC: { label: 'Diagnostic', color: 'bg-purple-100 text-purple-800 border border-purple-200', icon: <Search size={11} /> },
  DEVIS: { label: 'Devis', color: 'bg-orange-100 text-orange-800 border border-orange-200', icon: <FileText size={11} /> },
  ATTENTE_PIECES: { label: 'Attente pièces', color: 'bg-cyan-100 text-cyan-800 border border-cyan-200', icon: <Package size={11} /> },
  EN_COURS: { label: 'En cours', color: 'bg-blue-100 text-blue-800 border border-blue-200', icon: <RefreshCw size={11} /> },
  TERMINE: { label: 'Terminé', color: 'bg-green-100 text-green-800 border border-green-200', icon: <CheckCircle size={11} /> },
  RENDU: { label: 'Rendu', color: 'bg-gray-100 text-gray-600 border border-gray-200', icon: <Package size={11} /> },
  NON_REPARABLE: { label: 'Non réparable', color: 'bg-red-100 text-red-700 border border-red-200', icon: <Ban size={11} /> },
  ANNULE: { label: 'Annulé', color: 'bg-red-100 text-red-700 border border-red-200', icon: <X size={11} /> },
}

const MODE_ICONS: Record<string, ReactNode> = {
  ESPECES: <Banknote size={13} />,
  CARTE: <CreditCard size={13} />,
  CHEQUE: <FileCheck size={13} />,
  MIXTE: <Layers size={13} />,
}

const MODE_LABELS: Record<string, string> = {
  ESPECES: 'Espèces',
  CARTE: 'Carte',
  CHEQUE: 'Chèque',
  MIXTE: 'Mixte',
}

const SALE_TYPE_CONFIG: Record<NonNullable<Vente['type_vente']>, { label: string; color: string }> = {
  TICKET: { label: 'Ticket', color: 'border-slate-200 bg-slate-50 text-slate-700' },
  FACTURE: { label: 'Facture', color: 'border-blue-200 bg-blue-50 text-blue-700' },
  BL_VENTE: { label: 'BL', color: 'border-emerald-200 bg-emerald-50 text-emerald-700' },
  DEVIS: { label: 'Devis', color: 'border-amber-200 bg-amber-50 text-amber-800' },
}

function getDateRange(preset: string): { from: string; to: string } {
  const now = new Date()
  const localDate = (date: Date) =>
    `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
  const today = localDate(now)
  if (preset === 'today') return { from: today, to: today + 'T23:59:59' }
  if (preset === 'yesterday') {
    const yesterday = new Date(now)
    yesterday.setDate(now.getDate() - 1)
    const date = localDate(yesterday)
    return { from: date, to: date + 'T23:59:59' }
  }
  if (preset === 'week') {
    const start = new Date(now)
    start.setDate(now.getDate() - now.getDay())
    return { from: localDate(start), to: today + 'T23:59:59' }
  }
  if (preset === 'month') {
    return { from: `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-01`, to: today + 'T23:59:59' }
  }
  if (preset === '90days') {
    const start = new Date(now)
    start.setDate(now.getDate() - 90)
    return { from: localDate(start), to: today + 'T23:59:59' }
  }
  return { from: '', to: '' }
}

function loadStoredPreset(): string {
  try { return localStorage.getItem(HISTORIQUE_PRESET_KEY) || 'month' } catch { return 'month' }
}

function loadStoredDate(key: string, fallback: string): string {
  try { return localStorage.getItem(key) || fallback } catch { return fallback }
}

export default function HistoriqueTab() {
  const { game, setGame } = useGame()
  const [gameInvite, setGameInvite] = useState<GameTransaction | null>(null)
  const { currentOperateur, currentShift } = useAppStore()
  const initialPreset = loadStoredPreset()
  const monthRange = getDateRange('month')
  const [subTab, setSubTab] = useState<SubTab>('ventes')
  const [dateFrom, setDateFrom] = useState(() =>
    initialPreset === 'custom'
      ? loadStoredDate(HISTORIQUE_FROM_KEY, new Date().toISOString().slice(0, 10))
      : getDateRange(initialPreset).from || monthRange.from
  )
  const [dateTo, setDateTo] = useState(() =>
    initialPreset === 'custom'
      ? loadStoredDate(HISTORIQUE_TO_KEY, new Date().toISOString().slice(0, 10))
      : getDateRange(initialPreset).to.slice(0, 10)
  )
  const [preset, setPreset] = useState<string>(initialPreset)
  const [ventes, setVentes] = useState<Vente[]>([])
  const [reparations, setReparations] = useState<Reparation[]>([])
  const [documents, setDocuments] = useState<DocType[]>([])
  const [loading, setLoading] = useState(false)
  const [expandedVente, setExpandedVente] = useState<string | null>(null)
  const [venteLignes, setVenteLignes] = useState<Record<string, LigneVente[]>>({})
  const [expandedRep, setExpandedRep] = useState<string | null>(null)
  const [updatingStatut, setUpdatingStatut] = useState<string | null>(null)
  const [paymentRepair, setPaymentRepair] = useState<Reparation | null>(null)
  const [cancelTarget, setCancelTarget] = useState<Vente | null>(null)
  const [exchangeTarget, setExchangeTarget] = useState<Vente | null>(null)
  const [showNewDoc, setShowNewDoc] = useState(false)
  const [printDoc, setPrintDoc] = useState<DocType | null>(null)
  const [printVente, setPrintVente] = useState<Vente | null>(null)
  const [convertVente, setConvertVente] = useState<Vente | null>(null)
  const [missingDailyInvoiceDays, setMissingDailyInvoiceDays] = useState<MissingDailyInvoiceDay[]>([])
  const [creatingDailyInvoiceDate, setCreatingDailyInvoiceDate] = useState<string | null>(null)
  const [activityLogs, setActivityLogs] = useState<Array<{
    id: string; shift_id?: string; operateur?: string; action: string; details?: unknown; montant?: number; created_at: string
  }>>([])
  const [journalActionFilter, setJournalActionFilter] = useState('')
  const [beneficeStats, setBeneficeStats] = useState<{
    overall: { benefice_net: number; nb: number }
    breakdown: {
      type_appareil: string; nb: number; total_pieces: number; total_encaisse: number; benefice_net: number
      part_technicien: number; part_hamdi: number | null; part_hamma: number | null
    }[]
    part_sml: number
    part_materiel: number
    part_techniciens: number
    benefice_mootez: number
  } | null>(null)

  const applyPreset = (p: string) => {
    setPreset(p)
    try {
      localStorage.setItem(HISTORIQUE_PRESET_KEY, p)
    } catch { /* ignore */ }
    if (p !== 'custom') {
      const { from, to } = getDateRange(p)
      setDateFrom(from)
      setDateTo(to.slice(0, 10))
      try {
        localStorage.setItem(HISTORIQUE_FROM_KEY, from)
        localStorage.setItem(HISTORIQUE_TO_KEY, to.slice(0, 10))
      } catch { /* ignore */ }
    }
  }

  const load = useCallback(async () => {
    const from = dateFrom
    const to = dateTo + 'T23:59:59'
    const data = await loadData('Chargement historique', async () => {
      const [v, r, docs, bStats, logs, missingDays] = await Promise.all([
        api.ventesList({ dateFrom: from, dateTo: to }) as Promise<Vente[]>,
        api.reparationsList({}) as Promise<Reparation[]>,
        api.documentsList({ dateFrom, dateTo }) as Promise<DocType[]>,
        api.reparationsGetBeneficeStats() as Promise<typeof beneficeStats>,
        api.logsList({ dateFrom: from, dateTo: to, limit: 500 }) as Promise<typeof activityLogs>,
        (api.documentsListMissingDailyFactureFDays?.(dateFrom, dateTo) ?? Promise.resolve([])) as Promise<MissingDailyInvoiceDay[]>,
      ])
      return { v, r, docs, bStats, logs, missingDays }
    }, { setLoading })
    if (!data) return
    setVentes(data.v || [])
    const filtered = (data.r || []).filter(rep => {
      const d = rep.created_at.slice(0, 10)
      return d >= dateFrom && d <= dateTo
    })
    setReparations(filtered)
    setDocuments(data.docs || [])
    setBeneficeStats(data.bStats)
    setActivityLogs(data.logs || [])
    setMissingDailyInvoiceDays(data.missingDays || [])
  }, [dateFrom, dateTo])

  useEffect(() => { load() }, [load])

  const toggleVente = async (id: string) => {
    if (expandedVente === id) { setExpandedVente(null); return }
    setExpandedVente(id)
    if (!venteLignes[id]) {
      const lignes = await loadData('Chargement lignes vente', () => api.ventesGetLignes(id) as Promise<LigneVente[]>, { silent: true })
      if (lignes) setVenteLignes(prev => ({ ...prev, [id]: lignes }))
    }
  }

  const handleCancelVente = async (vente: Vente, motif: string, creerAvoir: boolean, refund: { montant: number; mode: string }) => {
    await runAction('Annulation vente', async () => {
      if (vente.type_vente === 'FACTURE' && creerAvoir) {
        const linkedInvoice = (items: DocType[]) => items.find(doc =>
          doc.vente_id === vente.id
          && doc.type_document === 'FACTURE_VENTE'
          && !['ANNULE', 'REVOQUE'].includes(doc.statut),
        )
        const invoice = linkedInvoice(documents)
          ?? linkedInvoice(await api.documentsList({}) as DocType[])
        if (!invoice) throw new Error('Facture active liée introuvable — annulation avec avoir impossible')
        const result = await api.documentsAnnulerAvecAvoir?.(invoice.id, motif, {
          montant_rembourse: refund.montant,
          mode_remboursement: refund.mode,
          shift_id: currentShift?.id ?? null,
          operateur: currentOperateur?.nom ?? 'superadmin',
        })
        if (!result?.success) throw new Error(result?.error || 'Création de l’avoir impossible')
      } else {
        await api.ventesAnnuler(vente.id, {
          annule_par: currentOperateur?.nom ?? 'superadmin',
          annule_motif: motif,
          montant_rembourse: refund.montant,
          mode_remboursement: refund.mode,
          shift_id: currentShift?.id ?? null,
          ...(vente.type_vente === 'FACTURE' ? { creer_avoir: false } : {}),
        })
      }
      setCancelTarget(null)
      load()
    }, { successMessage: vente.type_vente === 'FACTURE' && creerAvoir ? 'Facture annulée et avoir créé' : 'Vente annulée' })
  }

  const handleConvertVente = async (vente: Vente) => {
    const lignes = await api.ventesGetLignes(vente.id) as LigneVente[]
    if (!lignes.length) {
      showToast('error', 'Conversion impossible : vente sans lignes.')
      return
    }
    setConvertVente(vente)
  }

  const handleExchangeVente = async (vente: Vente, payload: { returns: Array<Record<string, unknown>>; replacements: Array<Record<string, unknown>> }) => {
    let result: ExchangeResult | null = null
    const succeeded = await runAction('Échange vente', async () => {
      result = await api.ventesExchange(vente.id, {
        ...payload,
        shift_id: currentShift?.id ?? null,
        operateur: currentOperateur?.nom ?? currentShift?.operateur_nom ?? 'superadmin',
      })
      if (!result.success) throw new Error(result.error || 'Échange impossible')
    }, { successMessage: 'Échange enregistré et inventaire mis à jour', feedback: 'success' })
    if (!succeeded || !result) throw new Error('Échange impossible')
    const completed = result as ExchangeResult
    const documentNumbers = completed.updatedDocuments?.map(document => document.numero).filter(Boolean) ?? []
    if (documentNumbers.length > 0) {
      showToast('success', `Facture mise à jour automatiquement : ${documentNumbers.join(', ')}`)
    }
    setExchangeTarget(null)
    setVenteLignes(current => {
      const copy = { ...current }
      delete copy[vente.id]
      return copy
    })
    await load()
  }

  const createPastDailyInvoice = async (localDate: string) => {
    let createdDocumentId = ''
    const succeeded = await runAction('Facture journalière', async () => {
      const result = await api.documentsCreateDailyFactureF?.(localDate)
      if (!result?.success) throw new Error(result?.error || 'Création impossible')
      if (result.skipped || !result.documentId) throw new Error('Aucune vente F non facturée pour cette journée')
      createdDocumentId = result.documentId
    }, {
      setLoading: value => setCreatingDailyInvoiceDate(value ? localDate : null),
      successMessage: `Facture Client Passager du ${new Date(`${localDate}T12:00:00`).toLocaleDateString('fr-FR')} créée`,
      feedback: 'invoice',
    })
    if (!succeeded) return
    await load()
    if (createdDocumentId && api.documentsGet) {
      const created = await api.documentsGet(createdDocumentId)
      if (created) setPrintDoc(created as unknown as DocType)
    }
  }

  const updateStatut = async (repId: string, statut: StatutRep) => {
    setUpdatingStatut(repId)
    await runAction('Mise à jour réparation', async () => {
      await api.reparationsUpdateStatut(repId, statut)
      setReparations(prev => prev.map(r => r.id === repId ? { ...r, statut } : r))
    }, { successMessage: 'Statut mis à jour' })
    setUpdatingStatut(null)
  }

  const markRepairUnpaid = async (repair: Reparation) => {
    setUpdatingStatut(repair.id)
    await runAction('Paiement réparation', async () => {
      const result = await api.reparationsMarkPayment(repair.id, { paid: false })
      if (!result?.success) throw new Error(result?.error || 'Mise à jour impossible')
      await load()
    }, { successMessage: 'Réparation marquée non payée' })
    setUpdatingStatut(null)
  }

  const activeVentes = ventes.filter(v => v.type === 'VENTE' && v.statut !== 'ANNULEE' && v.type_vente !== 'DEVIS')
  const totalVentes = activeVentes.reduce((s, v) => s + venteDisplayTotal(v), 0)
  const totalReparations = reparations.filter(r => r.statut !== 'ANNULE').reduce((s, r) => s + r.total_estime, 0)

  const exportVentes = () => {
    const rows = ventes.map(v => ({
      'N°': v.numero,
      'Date': formatDate(v.created_at),
      'Opérateur': v.operateur_nom || '',
      'Type': SALE_TYPE_CONFIG[v.type_vente ?? 'TICKET'].label,
      'Mode': MODE_LABELS[v.mode_paiement] || v.mode_paiement,
      'Remises': v.total_remises,
      'Total TTC': venteDisplayTotal(v),
    }))
    const ws = XLSX.utils.json_to_sheet(rows)
    const wb = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(wb, ws, 'Ventes')
    XLSX.writeFile(wb, `ventes-${dateFrom}-${dateTo}.xlsx`)
  }

  const exportReparations = () => {
    const rows = reparations.map(r => ({
      'N°': r.numero,
      'Date': formatDate(r.created_at),
      'Client': r.client_nom || '',
      'Téléphone': r.client_tel || '',
      'Appareil': r.type_appareil,
      'Marque': r.marque || '',
      'Modèle': r.modele || '',
      'Panne': r.description_panne,
      'Main d\'œuvre': r.main_oeuvre,
      'Acompte': r.acompte,
      'Total estimé': r.total_estime,
      'Statut': STATUT_CONFIG[r.statut as StatutRep]?.label || r.statut,
    }))
    const ws = XLSX.utils.json_to_sheet(rows)
    const wb = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(wb, ws, 'Réparations')
    XLSX.writeFile(wb, `reparations-${dateFrom}-${dateTo}.xlsx`)
  }

  const PRESETS = [
    { id: 'today', label: "Aujourd'hui" },
    { id: 'yesterday', label: 'Hier' },
    { id: 'week', label: 'Cette semaine' },
    { id: 'month', label: 'Ce mois' },
    { id: '90days', label: '90 jours' },
    { id: 'custom', label: 'Personnalisé' },
  ]

  const filteredLogs = journalActionFilter
    ? activityLogs.filter(l => l.action === journalActionFilter)
    : activityLogs

  const journalActions = [...new Set(activityLogs.map(l => l.action))].sort()

  return (
    <div className="h-full flex flex-col overflow-hidden">
      {/* Toolbar */}
      <div className="flex items-center gap-3 px-4 py-2.5 bg-white border-b border-border flex-shrink-0 flex-wrap gap-y-2">
        {/* Preset buttons */}
        <div className="flex items-center gap-1 bg-muted rounded-lg p-0.5">
          {PRESETS.map(p => (
            <button
              key={p.id}
              onClick={() => applyPreset(p.id)}
              className={cn(
                'px-3 py-1.5 rounded-md text-xs font-semibold transition-colors',
                preset === p.id ? 'bg-white shadow-sm text-text-primary' : 'text-text-secondary hover:text-text-primary'
              )}
            >
              {p.label}
            </button>
          ))}
        </div>

        {/* Date range */}
        <div className="flex items-center gap-2">
          <Calendar size={14} className="text-text-muted" />
          <input
            type="date"
            value={dateFrom}
            onChange={e => { setDateFrom(e.target.value); setPreset('custom'); try { localStorage.setItem(HISTORIQUE_PRESET_KEY, 'custom'); localStorage.setItem(HISTORIQUE_FROM_KEY, e.target.value) } catch { /* ignore */ } }}
            className="border border-border rounded-lg px-2 py-1 text-xs font-mono"
          />
          <span className="text-text-muted text-xs">→</span>
          <input
            type="date"
            value={dateTo}
            onChange={e => { setDateTo(e.target.value); setPreset('custom'); try { localStorage.setItem(HISTORIQUE_PRESET_KEY, 'custom'); localStorage.setItem(HISTORIQUE_TO_KEY, e.target.value) } catch { /* ignore */ } }}
            className="border border-border rounded-lg px-2 py-1 text-xs font-mono"
          />
        </div>

        <button
          onClick={load}
          disabled={loading}
          className="flex items-center gap-1.5 px-3 py-1.5 bg-accent-500 hover:bg-accent-600 text-text-primary font-semibold rounded-lg text-xs transition-colors"
        >
          <RefreshCw size={13} className={loading ? 'animate-spin' : ''} />
          Actualiser
        </button>

        <div className="ml-auto flex items-center gap-2">
          <button
            onClick={subTab === 'ventes' ? exportVentes : exportReparations}
            className="flex items-center gap-1.5 px-3 py-1.5 bg-white hover:bg-muted border border-border text-text-secondary hover:text-text-primary font-semibold rounded-lg text-xs transition-colors"
          >
            <Download size={13} />
            Exporter Excel
          </button>
        </div>
      </div>

      {/* Stats */}
      <div className="grid grid-cols-4 gap-3 px-4 py-3 bg-surface border-b border-border flex-shrink-0">
        <div className="bg-white rounded-xl border border-border px-4 py-3 shadow-card">
          <div className="text-xs font-semibold text-text-secondary mb-1 flex items-center gap-1">
            <ShoppingBag size={12} /> Ventes (période)
          </div>
          <div className="text-lg font-bold font-price">{formatPrice(totalVentes)}</div>
          <div className="text-xs text-text-muted">{activeVentes.length} transactions actives</div>
        </div>
        <div className="bg-white rounded-xl border border-border px-4 py-3 shadow-card">
          <div className="text-xs font-semibold text-text-secondary mb-1 flex items-center gap-1">
            <Wrench size={12} /> Réparations
          </div>
          <div className="text-lg font-bold font-price">{formatPrice(totalReparations)}</div>
          <div className="text-xs text-text-muted">{reparations.length} dossiers</div>
        </div>
        <div className="bg-white rounded-xl border border-border px-4 py-3 shadow-card">
          <div className="text-xs font-semibold text-text-secondary mb-1 flex items-center gap-1">
            <TrendingUp size={12} /> Total encaissé
          </div>
          <div className="text-lg font-bold font-price text-success">{formatPrice(totalVentes + totalReparations)}</div>
          <div className="text-xs text-text-muted">Ventes + Réparations</div>
        </div>
        <div className="bg-white rounded-xl border border-border px-4 py-3 shadow-card">
          <div className="text-xs font-semibold text-text-secondary mb-1 flex items-center gap-1">
            <Clock size={12} /> Réparations en attente
          </div>
          <div className="text-lg font-bold font-price text-warning">
            {reparations.filter(r => r.statut === 'EN_ATTENTE' || r.statut === 'EN_COURS').length}
          </div>
          <div className="text-xs text-text-muted">À traiter</div>
        </div>
      </div>

      {/* Sub-tabs */}
      <div className="flex items-center gap-0 bg-white border-b border-border px-4 flex-shrink-0">
        {[
          { id: 'ventes' as SubTab, label: 'Ventes', icon: ShoppingBag, count: ventes.length },
          { id: 'reparations' as SubTab, label: 'Réparations', icon: Wrench, count: reparations.length },
          { id: 'documents' as SubTab, label: 'Documents Clients', icon: FileText, count: documents.length },
          { id: 'journal' as SubTab, label: 'Journal', icon: ScrollText, count: activityLogs.length },
        ].map(t => {
          const Icon = t.icon
          return (
            <button key={t.id} onClick={() => setSubTab(t.id)}
              className={cn('flex items-center gap-2 px-4 py-2 text-sm font-medium border-b-2 transition-all',
                subTab === t.id ? 'border-accent-500 text-text-primary' : 'border-transparent text-text-secondary hover:text-text-primary hover:bg-muted')}>
              <Icon size={14} />
              {t.label}
              <span className={cn('text-xs font-bold rounded-full px-1.5 py-0.5 min-w-[1.25rem] text-center',
                subTab === t.id ? 'bg-accent-500 text-text-primary' : 'bg-muted text-text-secondary')}>
                {t.count}
              </span>
            </button>
          )
        })}
        {subTab === 'documents' && (
          <div className="ml-auto pr-1 flex items-center">
            <button
              onClick={() => setShowNewDoc(true)}
              className="flex items-center gap-1.5 px-3 py-1.5 bg-accent-500 hover:bg-accent-600 text-black text-xs font-bold rounded-lg transition-colors"
            >
              <Plus size={12} /> Nouveau document
            </button>
          </div>
        )}
      </div>

      {/* Content */}
      <div className="flex-1 overflow-y-auto">
        {subTab === 'ventes' && (
          <>
            <MissingDailyInvoicesPanel
              days={missingDailyInvoiceDays}
              creatingDate={creatingDailyInvoiceDate}
              onCreate={localDate => void createPastDailyInvoice(localDate)}
            />
            <VentesTable
              ventes={ventes}
              expandedVente={expandedVente}
              venteLignes={venteLignes}
              onToggle={toggleVente}
              onCancel={setCancelTarget}
              onExchange={setExchangeTarget}
              onPrintTicket={setPrintVente}
              onConvert={(v) => void handleConvertVente(v)}
              emptyHint={preset === 'today' ? 'Essayez « Ce mois » ou « 90 jours » pour voir les ventes passées.' : undefined}
            />
            <TransactionsHistoryTable logs={activityLogs} />
          </>
        )}
        {subTab === 'reparations' && (
          <>
            {/* Bénéfice Dashboard v1.7 */}
            {beneficeStats && (
              <div className="px-4 py-4 bg-white border-b border-border flex-shrink-0 space-y-3">
                {/* Row 1 — totaux */}
                <div className="flex items-center gap-3 flex-wrap">
                  <div className="flex items-center gap-2 bg-green-50 border border-green-200 rounded-xl px-4 py-2.5 min-w-[160px]">
                    <TrendingUp size={15} className="text-green-600 flex-shrink-0" />
                    <div>
                      <div className="text-[10px] font-semibold text-green-700 uppercase tracking-wider">Total mois</div>
                      <div className="font-price font-bold text-green-800">{formatPrice(beneficeStats.overall.benefice_net ?? 0)}</div>
                    </div>
                  </div>
                  <div className="flex items-center gap-2 bg-yellow-50 border border-yellow-200 rounded-xl px-4 py-2.5 min-w-[140px]">
                    <div>
                      <div className="text-[10px] font-semibold text-yellow-700 uppercase tracking-wider">Bénéfice SML</div>
                      <div className="font-price font-bold text-yellow-800">{formatPrice(beneficeStats.part_sml ?? 0)}</div>
                      <div className="text-[9px] text-yellow-600">÷3</div>
                    </div>
                  </div>
                  <div className="flex items-center gap-2 bg-purple-50 border border-purple-200 rounded-xl px-4 py-2.5 min-w-[140px]">
                    <div>
                      <div className="text-[10px] font-semibold text-purple-700 uppercase tracking-wider">Matériel</div>
                      <div className="font-price font-bold text-purple-800">{formatPrice(beneficeStats.part_materiel ?? 0)}</div>
                      <div className="text-[9px] text-purple-600">÷3</div>
                    </div>
                  </div>
                  <div className="flex items-center gap-2 bg-blue-50 border border-blue-200 rounded-xl px-4 py-2.5 min-w-[140px]">
                    <div>
                      <div className="text-[10px] font-semibold text-blue-700 uppercase tracking-wider">Techniciens</div>
                      <div className="font-price font-bold text-blue-800">{formatPrice(beneficeStats.part_techniciens ?? 0)}</div>
                      <div className="text-[9px] text-blue-600">÷3</div>
                    </div>
                  </div>
                </div>
                {/* Row 2 — par catégorie */}
                {beneficeStats.breakdown.length > 0 && (
                  <div className="flex items-stretch gap-2 flex-wrap">
                    <span className="text-[10px] font-semibold text-text-muted uppercase tracking-wider self-center">Par catégorie :</span>
                    {beneficeStats.breakdown.map(b => {
                      const icon = b.type_appareil === 'PC' ? '💻' : b.type_appareil === 'SCOOTER' ? '🛵' : b.type_appareil === 'SMARTPHONE' ? '📱' : '🖨️'
                      return (
                        <div key={b.type_appareil} className="bg-muted border border-border rounded-xl px-3 py-2 text-xs">
                          <div className="font-semibold text-text-primary mb-0.5">{icon} {b.type_appareil}</div>
                          <div className="font-price font-bold">{formatPrice(b.benefice_net ?? 0)} total</div>
                          {b.type_appareil === 'SMARTPHONE' ? (
                            <div className="text-[10px] text-text-secondary mt-0.5">
                              Hamdi: <span className="font-bold text-text-primary">{formatPrice(b.part_hamdi ?? 0)}</span>
                              {' '}· Hamma: <span className="font-bold text-text-primary">{formatPrice(b.part_hamma ?? 0)}</span>
                            </div>
                          ) : (
                            <div className="text-[10px] text-text-secondary mt-0.5">
                              Technicien: <span className="font-bold text-text-primary">{formatPrice(b.part_technicien ?? 0)}</span>
                            </div>
                          )}
                          <div className="text-[10px] text-text-muted">{b.nb} répar.</div>
                        </div>
                      )
                    })}
                  </div>
                )}
              </div>
            )}
            <ReparationsTable
              reparations={reparations}
              expandedRep={expandedRep}
              setExpandedRep={setExpandedRep}
              updatingStatut={updatingStatut}
              onUpdateStatut={updateStatut}
              onPaymentDone={setPaymentRepair}
              onPaymentPending={markRepairUnpaid}
            />
          </>
        )}
        {subTab === 'documents' && (
          <DocumentsTable documents={documents} onRefresh={load} onPrint={setPrintDoc} />
        )}
        {subTab === 'journal' && (
          <div className="flex flex-col gap-3">
            <div className="flex items-center gap-3 px-1">
              <label className="text-xs font-semibold text-text-secondary">Filtrer par action</label>
              <select
                value={journalActionFilter}
                onChange={e => setJournalActionFilter(e.target.value)}
                className="border border-border rounded-lg px-3 py-1.5 text-sm bg-white focus:border-accent-500 outline-none"
              >
                <option value="">Toutes les actions</option>
                {journalActions.map(a => (
                  <option key={a} value={a}>{ACTIVITY_LABELS[a] ?? a}</option>
                ))}
              </select>
              <span className="text-xs text-text-muted ml-auto">{filteredLogs.length} entrée(s)</span>
            </div>
            {filteredLogs.length === 0 ? (
              <div className="flex flex-col items-center justify-center h-64 text-text-muted">
                <ScrollText size={36} className="mb-3 opacity-30" />
                <p className="font-medium">Aucune activité sur cette période</p>
                <p className="text-xs mt-1">
                  Période : {PRESETS.find(p => p.id === preset)?.label ?? preset} — essayez <button type="button" onClick={() => applyPreset('month')} className="text-accent-600 underline">Ce mois</button> ou <button type="button" onClick={() => applyPreset('90days')} className="text-accent-600 underline">90 jours</button>
                </p>
              </div>
            ) : (
              <div className="bg-white rounded-xl border border-border overflow-hidden">
                <table className="w-full text-sm">
                  <thead className="sticky top-0 bg-muted border-b border-border z-10">
                    <tr>
                      <th className="text-left px-4 py-2.5 text-xs font-semibold text-text-secondary">Date</th>
                      <th className="text-left px-4 py-2.5 text-xs font-semibold text-text-secondary">Opérateur</th>
                      <th className="text-left px-4 py-2.5 text-xs font-semibold text-text-secondary">Action</th>
                      <th className="text-right px-4 py-2.5 text-xs font-semibold text-text-secondary">Montant</th>
                      <th className="text-left px-4 py-2.5 text-xs font-semibold text-text-secondary">Détails</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredLogs.map(log => (
                      <tr key={log.id} className="border-b border-border hover:bg-muted/50">
                        <td className="px-4 py-2.5 text-xs text-text-secondary whitespace-nowrap">{formatDate(log.created_at)}</td>
                        <td className="px-4 py-2.5 text-xs">{log.operateur || '—'}</td>
                        <td className="px-4 py-2.5">
                          <span className="text-xs font-medium bg-muted px-2 py-0.5 rounded-full">
                            {ACTIVITY_LABELS[log.action] ?? log.action}
                          </span>
                        </td>
                        <td className="px-4 py-2.5 text-right font-price text-xs">
                          {log.montant != null && log.montant > 0 ? formatPrice(log.montant) : '—'}
                        </td>
                        <td className="px-4 py-2.5 text-xs text-text-secondary max-w-xs truncate" title={formatActivityDetails(log.details)}>
                          {formatActivityDetails(log.details) || '—'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Cancel Vente Modal */}
      {cancelTarget && (
        <CancelVenteModal
          vente={cancelTarget}
          onClose={() => setCancelTarget(null)}
          onConfirm={(motif, creerAvoir, refund) => handleCancelVente(cancelTarget, motif, creerAvoir, refund)}
        />
      )}
      {exchangeTarget && (
        <SaleExchangeModal
          vente={exchangeTarget}
          onClose={() => setExchangeTarget(null)}
          onConfirm={payload => handleExchangeVente(exchangeTarget, payload)}
        />
      )}
      {paymentRepair && (
        <RepairPaymentModal
          repair={paymentRepair}
          currentShift={currentShift}
          onClose={() => setPaymentRepair(null)}
          onSaved={() => {
            if (game?.accepting && Date.now() < game.deadline) setGameInvite({
              id: paymentRepair.id, numero: paymentRepair.numero, client_nom: paymentRepair.client_nom ?? '',
              client_tel: paymentRepair.client_tel ?? '', sourceType: 'REPARATION'
            })
            setPaymentRepair(null); void load()
          }}
        />
      )}
      {gameInvite && <GameInvite sale={gameInvite} close={updated => {
        if (updated) setGame(updated)
        setGameInvite(null)
      }}/>}
      {/* New Document Modal */}
      {showNewDoc && (
        <NewDocumentModal
          currentShift={currentShift as { id?: string; operateur_nom?: string } | null}
          currentOperateur={currentOperateur as { nom?: string } | null}
          onClose={() => setShowNewDoc(false)}
          onSaved={() => { setShowNewDoc(false); load() }}
        />
      )}
      {/* Document Print Modal */}
      {printDoc && (
        <DocumentPrintModal doc={printDoc} onClose={() => setPrintDoc(null)} />
      )}
      {printVente && (
        <VenteTicketPrintModal vente={printVente} onClose={() => setPrintVente(null)} />
      )}
      {convertVente && (
        <ConvertVenteDocModal
          vente={convertVente}
          initialType="FACTURE_VENTE"
          onClose={() => setConvertVente(null)}
          onCreated={() => { setConvertVente(null); load() }}
        />
      )}
    </div>
  )
}

function TransactionsHistoryTable({ logs }: { logs: Array<{ id: string; operateur?: string; action: string; details?: unknown; montant?: number; created_at: string }> }) {
  return <section className="mx-4 mb-5 rounded-xl border border-border bg-white overflow-hidden">
    <div className="flex items-center justify-between border-b border-border px-4 py-3"><div><h3 className="flex items-center gap-2 text-sm font-bold"><ScrollText size={15}/>Toutes les transactions</h3><p className="mt-0.5 text-xs text-text-muted">Ventes, avances, crédits, caisse, fournisseurs et autres mouvements — avec leur libellé.</p></div><span className="rounded-full bg-muted px-2 py-1 text-xs font-bold">{logs.length}</span></div>
    {logs.length === 0 ? <div className="px-4 py-7 text-center text-sm text-text-muted">Aucune transaction sur cette période</div> : <div className="max-h-80 overflow-y-auto"><table className="w-full text-sm"><thead className="sticky top-0 bg-muted text-xs text-text-secondary"><tr><th className="px-4 py-2 text-left">Date</th><th className="px-4 py-2 text-left">Transaction</th><th className="px-4 py-2 text-left">Opérateur</th><th className="px-4 py-2 text-right">Montant</th><th className="px-4 py-2 text-left">Détails</th></tr></thead><tbody>{logs.map(log=><tr key={log.id} className="border-t border-border hover:bg-muted/50"><td className="whitespace-nowrap px-4 py-2.5 text-xs text-text-secondary">{formatDate(log.created_at)}</td><td className="px-4 py-2.5"><span className="rounded-full bg-violet-50 px-2 py-1 text-xs font-semibold text-violet-800">{ACTIVITY_LABELS[log.action] ?? log.action}</span></td><td className="px-4 py-2.5 text-xs">{log.operateur || '—'}</td><td className="px-4 py-2.5 text-right font-price text-xs">{log.montant != null ? formatPrice(log.montant) : '—'}</td><td className="max-w-xs truncate px-4 py-2.5 text-xs text-text-secondary" title={formatActivityDetails(log.details)}>{formatActivityDetails(log.details) || '—'}</td></tr>)}</tbody></table></div>}
  </section>
}

// ─── Ventes Table ─────────────────────────────────────────────────────────────

function MissingDailyInvoicesPanel({
  days,
  creatingDate,
  onCreate,
}: {
  days: MissingDailyInvoiceDay[]
  creatingDate: string | null
  onCreate: (localDate: string) => void
}) {
  if (!days.length) return null
  return (
    <div className="m-4 mb-3 rounded-2xl border border-amber-200 bg-gradient-to-r from-amber-50 to-yellow-50 overflow-hidden shadow-sm">
      <div className="flex items-center justify-between gap-4 px-4 py-3 border-b border-amber-200/80">
        <div className="flex items-center gap-3">
          <div className="w-9 h-9 rounded-xl bg-amber-100 text-amber-700 flex items-center justify-center">
            <FileText size={17} />
          </div>
          <div>
            <h3 className="text-sm font-bold text-amber-950">Factures journalières oubliées</h3>
            <p className="text-xs text-amber-800">
              {days.length} journée{days.length > 1 ? 's' : ''} avec des ventes F non encore regroupées.
            </p>
          </div>
        </div>
        <span className="text-[11px] font-bold text-amber-800 bg-white/70 border border-amber-200 rounded-full px-2.5 py-1">
          NF et ventes déjà facturées exclues
        </span>
      </div>
      <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-2 p-3">
        {days.map(day => {
          const busy = creatingDate === day.local_date
          return (
            <div key={day.local_date} className="bg-white border border-amber-100 rounded-xl px-3 py-3 flex items-center gap-3">
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-1.5 text-xs font-semibold text-text-secondary">
                  <Calendar size={12} />
                  {new Date(`${day.local_date}T12:00:00`).toLocaleDateString('fr-FR', {
                    weekday: 'short', day: '2-digit', month: 'short', year: 'numeric',
                  })}
                </div>
                <div className="mt-1 flex items-baseline gap-2">
                  <span className="text-[11px] font-semibold text-amber-800">Facture F</span>
                  <span className="font-price font-bold text-text-primary">{formatPrice(day.total_ttc)}</span>
                </div>
                <div className="text-[11px] text-text-muted">
                  CA du jour : <span className="font-price font-semibold">{formatPrice(day.day_total_ttc)}</span>
                  {' · '}{day.sale_count}/{day.day_sale_count} vente{day.day_sale_count > 1 ? 's' : ''} incluse{day.sale_count > 1 ? 's' : ''}
                </div>
              </div>
              <button
                type="button"
                onClick={() => onCreate(day.local_date)}
                disabled={!!creatingDate}
                className="flex-shrink-0 px-3 py-2 rounded-lg bg-amber-500 hover:bg-amber-600 disabled:bg-gray-200 disabled:text-gray-400 text-white text-xs font-bold transition-colors"
              >
                {busy ? 'Création…' : 'Créer facture'}
              </button>
            </div>
          )
        })}
      </div>
    </div>
  )
}

function VentesTable({
  ventes, expandedVente, venteLignes, onToggle, onCancel, onExchange, onPrintTicket, onConvert, emptyHint,
}: {
  ventes: Vente[]; expandedVente: string | null; venteLignes: Record<string, LigneVente[]>
  onToggle: (id: string) => void; onCancel: (v: Vente) => void
  onExchange: (v: Vente) => void
  onPrintTicket: (v: Vente) => void; onConvert: (v: Vente) => void; emptyHint?: string
}) {
  if (ventes.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center h-64 text-text-muted">
        <ShoppingBag size={36} className="mb-3 opacity-30" />
        <p className="font-medium">Aucune vente sur cette période</p>
        {emptyHint && <p className="text-xs mt-1 text-center max-w-sm">{emptyHint}</p>}
      </div>
    )
  }

  return (
    <table className="w-full text-sm">
      <thead className="sticky top-0 bg-muted border-b border-border z-10">
        <tr>
          <th className="text-left px-4 py-2.5 text-xs font-semibold text-text-secondary">N°</th>
          <th className="text-left px-4 py-2.5 text-xs font-semibold text-text-secondary">Date</th>
          <th className="text-left px-4 py-2.5 text-xs font-semibold text-text-secondary">Opérateur</th>
          <th className="text-center px-4 py-2.5 text-xs font-semibold text-text-secondary">Type</th>
          <th className="text-center px-4 py-2.5 text-xs font-semibold text-text-secondary">Mode</th>
          <th className="text-right px-4 py-2.5 text-xs font-semibold text-text-secondary">Remises</th>
          <th className="text-right px-4 py-2.5 text-xs font-semibold text-text-secondary">Total TTC</th>
          <th className="text-center px-4 py-2.5 text-xs font-semibold text-text-secondary">Statut</th>
          <th className="text-center px-4 py-2.5 text-xs font-semibold text-text-secondary">Actions</th>
          <th className="w-8 px-4 py-2.5"></th>
        </tr>
      </thead>
      <tbody>
        {ventes.map(v => {
          const annulee = v.statut === 'ANNULEE'
          const saleType = SALE_TYPE_CONFIG[v.type_vente ?? 'TICKET']
          return (
            <Fragment key={v.id}>
              <tr
                onClick={() => onToggle(v.id)}
                className={cn('border-b border-border hover:bg-muted/50 cursor-pointer transition-colors', annulee && 'opacity-50')}
              >
                <td className={cn('px-4 py-2.5 font-mono text-xs font-semibold text-text-secondary', annulee && 'line-through')}>{v.numero}</td>
                <td className="px-4 py-2.5 text-xs text-text-secondary">{formatDate(v.created_at)}</td>
                <td className="px-4 py-2.5 text-xs font-medium">
                  <TeamAttributionBadge operatorName={v.operateur_nom} deviceId={(v as unknown as { device_id?: string }).device_id} />
                </td>
                <td className="px-4 py-2.5 text-center">
                  <span className={cn('inline-flex rounded-full border px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide', saleType.color)}>
                    {saleType.label}
                  </span>
                </td>
                <td className="px-4 py-2.5">
                  <div className="flex items-center justify-center gap-1 text-xs text-text-secondary">
                    {MODE_ICONS[v.mode_paiement]}
                    <span>{MODE_LABELS[v.mode_paiement] || v.mode_paiement}</span>
                  </div>
                </td>
                <td className="px-4 py-2.5 text-right">
                  {v.total_remises > 0 ? (
                    <span className="text-xs font-price text-danger">-{formatPrice(v.total_remises)}</span>
                  ) : <span className="text-xs text-text-muted">—</span>}
                </td>
                <td className="px-4 py-2.5 text-right font-price font-bold">{formatPrice(venteDisplayTotal(v))}</td>
                <td className="px-4 py-2.5 text-center">
                  {annulee ? (
                    <span className="text-xs bg-red-100 text-red-700 px-2 py-0.5 rounded-full">Annulée</span>
                  ) : (
                    <div className="flex items-center justify-center gap-1">
                      <button
                        onClick={e => { e.stopPropagation(); onCancel(v) }}
                        className="flex items-center gap-1 rounded-lg border border-red-200 px-2 py-0.5 text-xs text-red-600 hover:bg-red-50"
                      >
                        <Ban size={10} /> Annuler
                      </button>
                      <button
                        onClick={e => { e.stopPropagation(); onExchange(v) }}
                        className="flex items-center gap-1 rounded-lg border border-blue-200 px-2 py-0.5 text-xs font-semibold text-blue-700 hover:bg-blue-50"
                      >
                        <Repeat2 size={10} /> Échanger
                      </button>
                    </div>
                  )}
                </td>
                <td className="px-4 py-2.5" onClick={e => e.stopPropagation()}>
                  {!annulee && (
                    <div className="flex items-center justify-center gap-1 flex-wrap">
                      <button type="button" onClick={() => onPrintTicket(v)} title="Imprimer le ticket de cette opération (sans conversion)"
                        className="inline-flex items-center gap-1.5 p-1.5 border border-border rounded-lg hover:bg-muted text-text-secondary text-[10px] font-bold px-2">
                        <Printer size={12} /> Ticket
                      </button>
                      {(v.type_vente ?? 'TICKET') === 'TICKET' && (
                        <button type="button" onClick={() => onConvert(v)} title="Créer une facture, un BL ou un devis"
                          className="p-1.5 border border-border rounded-lg hover:bg-muted text-text-secondary text-[10px] font-bold px-2">
                          Doc
                        </button>
                      )}
                    </div>
                  )}
                </td>
                <td className="px-4 py-2.5 text-center text-text-muted">
                  {expandedVente === v.id ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
                </td>
              </tr>
              {expandedVente === v.id && (
                <tr className="bg-accent-50">
                  <td colSpan={10} className="px-6 py-3">
                    <div className="text-xs font-semibold text-text-secondary mb-2 flex items-center gap-1">
                      <Eye size={12} /> Détail de la vente
                      {annulee && v.annule_motif && <span className="ml-2 text-red-600">— Motif: {v.annule_motif}</span>}
                    </div>
                    {venteLignes[v.id] ? (
                      <div className="space-y-1.5">
                        {venteLignes[v.id].map(l => (
                          <div key={l.id} className="flex items-center gap-3 bg-white rounded-lg px-3 py-2 border border-border">
                            <span className={l.type_produit === 'F' ? 'badge-F' : 'badge-NF'}>{l.type_produit}</span>
                            <span className="flex-1 font-medium text-xs">{l.designation}</span>
                            <span className="text-xs text-text-muted">×{l.quantite}</span>
                            <span className="text-xs font-price text-text-secondary">{formatPrice(l.prix_unitaire)}</span>
                            {l.remise_pct > 0 && <span className="text-xs text-danger font-medium">-{l.remise_pct}%</span>}
                            <span className="text-xs font-price font-bold">{formatPrice(l.total_ligne)}</span>
                          </div>
                        ))}
                        <div className="flex justify-end pt-1">
                          <div className="text-right">
                            {v.total_remises > 0 && (
                              <div className="text-xs text-danger font-price mb-0.5">Remises: -{formatPrice(v.total_remises)}</div>
                            )}
                            <div className="text-sm font-bold font-price">Total: {formatPrice(venteDisplayTotal(v))}</div>
                            {v.monnaie_rendue && v.monnaie_rendue > 0 && (
                              <div className="text-xs text-success font-price">Monnaie: {formatPrice(v.monnaie_rendue)}</div>
                            )}
                            {v.montant_rembourse != null && v.montant_rembourse > 0 && (
                              <div className="text-xs text-red-700 font-price">Remboursé au client: {formatPrice(v.montant_rembourse)}</div>
                            )}
                          </div>
                        </div>
                      </div>
                    ) : (
                      <div className="text-xs text-text-muted py-2">Chargement...</div>
                    )}
                  </td>
                </tr>
              )}
            </Fragment>
          )
        })}
      </tbody>
    </table>
  )
}

function RepairPaymentModal({ repair, currentShift, onClose, onSaved }: { repair: Reparation; currentShift: { id?: string; operateur_nom?: string } | null; onClose: () => void; onSaved: () => void }) {
  const initialPrice = Number(repair.total_estime) > 0 ? Number(repair.total_estime).toFixed(3) : ''
  const [price, setPrice] = useState(initialPrice)
  const [spent, setSpent] = useState(Number(repair.main_oeuvre || 0).toFixed(3))
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const finalPrice = parseFloat(price.replace(',', '.')) || 0
  const technicianSpent = parseFloat(spent.replace(',', '.')) || 0
  const benefit = finalPrice - technicianSpent

  const save = async () => {
    if (finalPrice <= 0) { setError('Saisissez le montant total réellement payé'); return }
    if (technicianSpent < 0) { setError('Les dépenses ne peuvent pas être négatives'); return }
    const ok = await runAction('Paiement réparation', async () => {
      const result = await api.reparationsMarkPayment(repair.id, { paid: true, totalFinal: finalPrice, technicianSpent, shiftId: currentShift?.id, operateur: currentShift?.operateur_nom })
      if (!result?.success) throw new Error(result?.error || 'Confirmation impossible')
    }, { setSaving, onError: msg => setError(msg.replace(/^Paiement réparation : /, '')), successMessage: 'Paiement confirmé et bénéfice calculé' })
    if (ok) {
      await printRepairPaymentReceipt(repair, finalPrice, currentShift?.operateur_nom)
      onSaved()
    }
  }

  return (
    <div className="fixed inset-0 z-[150] bg-black/50 flex items-center justify-center p-4">
      <div className="w-full max-w-sm rounded-2xl bg-white shadow-2xl">
        <div className="flex items-center justify-between border-b border-border px-5 py-4">
          <div><h3 className="font-bold">Confirmer le paiement</h3><p className="text-xs text-text-muted mt-0.5">{repair.numero} · {repair.client_nom || 'Client'}</p></div>
          <button type="button" onClick={onClose} disabled={saving}><X size={17} /></button>
        </div>
        <div className="p-5 space-y-4">
          <div>
            <label className="block text-xs font-semibold text-text-secondary mb-1.5">Montant total payé par le client (TND)</label>
            <input autoFocus inputMode="decimal" value={price} onFocus={e => e.currentTarget.select()}
              onChange={e => { setPrice(e.target.value.replace(/[^0-9.,]/g, '')); setError('') }}
              className="w-full rounded-xl border border-accent-400 px-4 py-3 text-xl font-price font-bold outline-none focus:ring-2 focus:ring-accent-300" placeholder="0.000" />
          </div>
          <div>
            <label className="block text-xs font-semibold text-text-secondary mb-1.5">Dépenses technicien / pièces (TND, zéro autorisé)</label>
            <input inputMode="decimal" value={spent} onFocus={e => e.currentTarget.select()}
              onChange={e => { setSpent(e.target.value.replace(/[^0-9.,]/g, '')); setError('') }}
              className="w-full rounded-xl border border-border px-4 py-3 text-lg font-price font-bold outline-none focus:ring-2 focus:ring-accent-300" placeholder="0.000" />
          </div>
          <div className="rounded-xl bg-muted p-3 text-sm space-y-1">
            <div className="flex justify-between"><span className="text-text-muted">Total client</span><span className="font-price">{formatPrice(finalPrice)}</span></div>
            <div className="flex justify-between"><span className="text-text-muted">Dépenses technicien</span><span className="font-price">-{formatPrice(technicianSpent)}</span></div>
            <div className={cn('flex justify-between font-bold border-t border-border pt-1', benefit >= 0 ? 'text-success' : 'text-danger')}>
              <span>Bénéfice</span><span className="font-price">{benefit >= 0 ? '+' : ''}{formatPrice(benefit)}</span>
            </div>
          </div>
          {error && <p className="text-xs text-danger bg-red-50 border border-red-200 rounded-lg px-3 py-2">{error}</p>}
        </div>
        <div className="flex gap-2 border-t border-border px-5 py-4">
          <button type="button" onClick={onClose} disabled={saving} className="flex-1 rounded-xl bg-muted py-2.5 font-semibold">Fermer</button>
          <button type="button" onClick={() => void save()} disabled={saving || finalPrice <= 0} className="flex-1 rounded-xl bg-green-600 text-white py-2.5 font-bold disabled:opacity-50">{saving ? 'Enregistrement…' : 'Confirmer paiement reçu'}</button>
        </div>
      </div>
    </div>
  )
}

// ─── Réparations Table ────────────────────────────────────────────────────────

const STATUTS: StatutRep[] = ['EN_ATTENTE', 'DIAGNOSTIC', 'DEVIS', 'ATTENTE_PIECES', 'EN_COURS', 'TERMINE', 'NON_REPARABLE', 'RENDU']

function RepairTimeBar({ repair }: { repair: Reparation }) {
  const [now, setNow] = useState(Date.now())
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [])
  if (!repair.estimated_completion || ['TERMINE', 'RENDU', 'NON_REPARABLE', 'ANNULE'].includes(repair.statut)) return null
  const start = new Date(repair.created_at).getTime()
  const end = new Date(repair.estimated_completion).getTime()
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return null
  const remaining = end - now
  const progress = Math.max(0, Math.min(100, ((now - start) / (end - start)) * 100))
  const overdue = remaining < 0
  const urgent = !overdue && remaining <= (end - start) * 0.2
  const absMinutes = Math.ceil(Math.abs(remaining) / 60000)
  const days = Math.floor(absMinutes / 1440)
  const hours = Math.floor((absMinutes % 1440) / 60)
  const minutes = absMinutes % 60
  const timeLabel = [days ? `${days}j` : '', hours ? `${hours}h` : '', `${minutes}min`].filter(Boolean).join(' ')
  const barColor = overdue ? 'bg-red-500' : urgent ? 'bg-orange-500' : 'bg-green-500'
  return (
    <div className="px-4 py-2 bg-white">
      <div className="mb-1 flex items-center justify-between text-[10px] font-semibold">
        <span className={overdue ? 'text-red-700' : urgent ? 'text-orange-700' : 'text-green-700'}>{overdue ? `En retard de ${timeLabel}` : `Temps restant : ${timeLabel}`}</span>
        <span className="text-text-muted">Échéance {formatDate(repair.estimated_completion, 'dd/MM/yy HH:mm')}</span>
      </div>
      <div className="h-2 overflow-hidden rounded-full bg-slate-200">
        <div className={`h-full rounded-full ${barColor} transition-all duration-1000 ease-linear ${urgent || overdue ? 'animate-pulse' : ''}`} style={{ width: `${overdue ? 100 : Math.max(2, progress)}%` }} />
      </div>
    </div>
  )
}

function ReparationsTable({
  reparations,
  expandedRep,
  setExpandedRep,
  updatingStatut,
  onUpdateStatut,
  onPaymentDone,
  onPaymentPending,
}: {
  reparations: Reparation[]
  expandedRep: string | null
  setExpandedRep: (id: string | null) => void
  updatingStatut: string | null
  onUpdateStatut: (id: string, statut: StatutRep) => void
  onPaymentDone: (repair: Reparation) => void
  onPaymentPending: (repair: Reparation) => void
}) {
  const [searchRepairs, setSearchRepairs] = useState('')
  const [statusFilter, setStatusFilter] = useState('all')
  const [deviceFilter, setDeviceFilter] = useState('all')

  const query = searchRepairs.trim().toLowerCase()
  const filteredRepairs = reparations.filter(r => {
    const matchesSearch = !query || [r.numero, r.client_nom, r.client_tel, r.marque, r.modele, r.description_panne]
      .some(value => String(value ?? '').toLowerCase().includes(query))
    const matchesStatus = statusFilter === 'all' || r.statut === statusFilter
    const matchesDevice = deviceFilter === 'all' || r.type_appareil === deviceFilter
    return matchesSearch && matchesStatus && matchesDevice
  })

  const inProgress = reparations.filter(r => ['EN_ATTENTE', 'DIAGNOSTIC', 'DEVIS', 'ATTENTE_PIECES', 'EN_COURS'].includes(r.statut)).length
  const completed = reparations.filter(r => r.statut === 'TERMINE' || r.statut === 'RENDU').length

  const toggle = (id: string) => setExpandedRep(expandedRep === id ? null : id)

  return (
    <div className="p-4 space-y-4 bg-slate-50/60 min-h-full">
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
          <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">Total réparations</div>
          <div className="mt-1 text-2xl font-bold text-slate-900">{reparations.length}</div>
        </div>
        <div className="rounded-xl border border-blue-200 bg-blue-50 p-4 shadow-sm">
          <div className="text-[11px] font-semibold uppercase tracking-wide text-blue-600">En cours</div>
          <div className="mt-1 text-2xl font-bold text-blue-900">{inProgress}</div>
        </div>
        <div className="rounded-xl border border-green-200 bg-green-50 p-4 shadow-sm">
          <div className="text-[11px] font-semibold uppercase tracking-wide text-green-600">Terminées</div>
          <div className="mt-1 text-2xl font-bold text-green-900">{completed}</div>
        </div>
      </div>

      <div className="rounded-xl border border-slate-200 bg-white shadow-sm overflow-hidden">
        <div className="flex flex-col lg:flex-row gap-3 p-4 border-b border-slate-200">
          <div className="relative flex-1">
            <Search size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
            <input value={searchRepairs} onChange={e => setSearchRepairs(e.target.value)}
              placeholder="Rechercher nom, téléphone, numéro ou appareil…"
              className="w-full rounded-lg border border-slate-300 py-2 pl-9 pr-3 text-sm outline-none focus:border-accent-500 focus:ring-2 focus:ring-accent-200" />
          </div>
          <select value={statusFilter} onChange={e => setStatusFilter(e.target.value)} className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm outline-none">
            <option value="all">Tous les statuts</option>
            {STATUTS.map(s => <option key={s} value={s}>{STATUT_CONFIG[s].label}</option>)}
          </select>
          <select value={deviceFilter} onChange={e => setDeviceFilter(e.target.value)} className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm outline-none">
            <option value="all">Tous les appareils</option>
            <option value="SMARTPHONE">Smartphone</option><option value="PC">PC</option><option value="IMPRIMANTE">Imprimante</option><option value="SCOOTER">Scooter</option>
          </select>
        </div>
        <div className="overflow-x-auto">
    <table className="w-full text-sm">
      <thead className="sticky top-0 bg-muted border-b border-border z-10">
        <tr>
          <th className="text-left px-4 py-2.5 text-xs font-semibold text-text-secondary">N°</th>
          <th className="text-left px-4 py-2.5 text-xs font-semibold text-text-secondary">Date</th>
          <th className="text-left px-4 py-2.5 text-xs font-semibold text-text-secondary">Client</th>
          <th className="text-left px-4 py-2.5 text-xs font-semibold text-text-secondary">Appareil</th>
          <th className="text-left px-4 py-2.5 text-xs font-semibold text-text-secondary">Panne</th>
          <th className="text-center px-4 py-2.5 text-xs font-semibold text-text-secondary">Statut</th>
          <th className="text-right px-4 py-2.5 text-xs font-semibold text-text-secondary">Total estimé</th>
          <th className="sticky right-8 z-20 min-w-[230px] bg-muted px-4 py-2.5 text-center text-xs font-semibold text-text-secondary">Paiement</th>
          <th className="sticky right-0 z-20 w-8 bg-muted px-4 py-2.5"></th>
        </tr>
      </thead>
      <tbody>
        {filteredRepairs.map(r => {
          const sc = STATUT_CONFIG[r.statut as StatutRep] || STATUT_CONFIG.EN_ATTENTE
          const deviceIcon = r.type_appareil === 'PC' ? '💻' : r.type_appareil === 'SCOOTER' ? '🛵' : r.type_appareil === 'IMPRIMANTE' ? '🖨️' : '📱'
          const payment = getRepairPaymentInfo(r)
          const canTrackPayment = r.statut === 'TERMINE' || r.statut === 'RENDU'
          return (
            <Fragment key={r.id}>
              <tr
                onClick={() => toggle(r.id)}
                className="border-b border-slate-100 hover:bg-amber-50/50 cursor-pointer transition-colors"
              >
                <td className="px-4 py-2.5 font-mono text-xs font-semibold text-text-secondary">{r.numero}</td>
                <td className="px-4 py-2.5 text-xs text-text-secondary">{formatDate(r.created_at, 'dd/MM/yy HH:mm')}</td>
                <td className="px-4 py-2.5">
                  <div className="text-xs font-medium">{r.client_nom || '—'}</div>
                  <div className="flex flex-wrap items-center gap-1 mt-0.5">
                    {r.client_tel && <span className="text-xs text-text-muted font-mono">{r.client_tel}</span>}
                    <TeamAttributionBadge operatorName={r.operateur_nom} deviceId={(r as unknown as { device_id?: string }).device_id} />
                  </div>
                </td>
                <td className="px-4 py-2.5">
                  <div className="flex items-center gap-2">
                    <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-slate-100 text-base">{deviceIcon}</span>
                    <div><div className="text-xs font-semibold">{[r.marque, r.modele].filter(Boolean).join(' ') || r.type_appareil}</div><div className="text-[10px] text-text-muted">{r.type_appareil}</div></div>
                  </div>
                </td>
                <td className="px-4 py-2.5 text-xs text-text-secondary max-w-[180px] truncate">{r.description_panne}</td>
                <td className="px-4 py-2.5" onClick={e => e.stopPropagation()}>
                  <div className="flex justify-center">
                    <select
                      value={r.statut}
                      onChange={e => onUpdateStatut(r.id, e.target.value as StatutRep)}
                      disabled={updatingStatut === r.id}
                      className={cn(
                        'text-xs font-semibold px-2 py-1 rounded-full border cursor-pointer',
                        sc.color
                      )}
                    >
                      {STATUTS.map(s => (
                        <option key={s} value={s}>{STATUT_CONFIG[s].label}</option>
                      ))}
                    </select>
                  </div>
                </td>
                <td className="px-4 py-2.5 text-right font-price font-bold text-sm">{Number(r.total_final || r.total_estime) > 0 ? formatPrice(r.total_final || r.total_estime) : '—'}</td>
                <td className="sticky right-8 z-[5] min-w-[230px] border-l border-slate-100 bg-white px-3 py-2" onClick={e => e.stopPropagation()}>
                  {canTrackPayment ? (
                    <div className="flex items-center justify-center gap-1.5">
                      <button type="button" onClick={() => onPaymentPending(r)} className={cn(
                        'rounded-lg border px-2.5 py-1.5 text-[11px] font-semibold transition-colors',
                        !payment?.paid ? 'border-orange-300 bg-orange-50 text-orange-700' : 'border-slate-200 bg-white text-slate-500 hover:bg-slate-50'
                      )}>Non payé</button>
                      <button type="button" onClick={() => onPaymentDone(r)} className={cn(
                        'flex items-center gap-1 rounded-lg border px-2.5 py-1.5 text-[11px] font-semibold transition-colors',
                        payment?.paid ? 'border-green-300 bg-green-50 text-green-700' : 'border-slate-200 bg-white text-slate-600 hover:border-green-300 hover:bg-green-50'
                      )}><CheckCircle size={12} /> Payé</button>
                    </div>
                  ) : (
                    <div className="text-center text-[10px] font-medium text-slate-400">Disponible après Terminé</div>
                  )}
                </td>
                <td className="sticky right-0 z-[5] bg-white px-4 py-2.5 text-center text-text-muted">
                  {expandedRep === r.id ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
                </td>
              </tr>
              {r.estimated_completion && (
                <tr className="border-b border-slate-100"><td colSpan={9} className="p-0"><RepairTimeBar repair={r} /></td></tr>
              )}
              {expandedRep === r.id && (
                <tr className="bg-amber-50/70">
                  <td colSpan={9} className="px-6 py-3">
                    <div className="text-xs font-semibold text-text-secondary mb-2 flex items-center gap-1">
                      <Eye size={12} /> Détail de la réparation
                    </div>
                    <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
                      <div className="rounded-lg bg-white border border-amber-100 p-3">
                        <div className="text-text-muted mb-1">Description panne</div>
                        <div className="font-medium">{r.description_panne}</div>
                      </div>
                      <div className="rounded-lg bg-white border border-amber-100 p-3">
                        <div className="text-text-muted mb-1">Opérateur</div>
                        <div className="font-medium flex items-center gap-1.5 flex-wrap">
                          <span>{r.operateur_nom || '—'}</span>
                          <TeamAttributionBadge operatorName={r.operateur_nom} deviceId={(r as unknown as { device_id?: string }).device_id} />
                        </div>
                      </div>
                      <div className="rounded-lg bg-white border border-amber-100 p-3 text-right">
                        <div className={cn('mb-2 flex items-center justify-between rounded-md px-2 py-1.5 font-semibold', payment?.paid ? 'bg-green-50 text-green-700' : 'bg-orange-50 text-orange-700')}>
                          <span>Paiement</span>
                          <span>{payment?.paid ? 'Payé' : 'Non payé'}</span>
                        </div>
                        <div className="flex justify-between font-price">
                          <span className="text-text-muted">Dépenses technicien:</span>
                          <span>{formatPrice(payment?.technicianSpent ?? r.main_oeuvre)}</span>
                        </div>
                        <div className="flex justify-between font-price">
                          <span className="text-text-muted">Acompte:</span>
                          <span className="text-success">{formatPrice(r.acompte)}</span>
                        </div>
                        <div className="flex justify-between font-price font-bold mt-1 pt-1 border-t border-border">
                          <span>Total client:</span>
                          <span>{formatPrice(r.total_final ?? r.total_estime)}</span>
                        </div>
                        {(r.statut === 'TERMINE' || r.statut === 'RENDU') && r.benefice !== undefined && (
                          <div className={`flex justify-between font-price font-bold ${(r.benefice ?? 0) >= 0 ? 'text-success' : 'text-danger'}`}>
                            <span>Bénéfice:</span>
                            <span>{(r.benefice ?? 0) >= 0 ? '+' : ''}{formatPrice(r.benefice ?? 0)}</span>
                          </div>
                        )}
                      </div>
                    </div>
                  </td>
                </tr>
              )}
            </Fragment>
          )
        })}
        {filteredRepairs.length === 0 && (
          <tr><td colSpan={9} className="px-6 py-12 text-center text-sm text-text-muted"><Wrench size={28} className="mx-auto mb-2 opacity-30" />Aucune réparation ne correspond à cette recherche.</td></tr>
        )}
      </tbody>
    </table>
        </div>
        <div className="border-t border-slate-200 px-4 py-2 text-right text-xs text-slate-500">{filteredRepairs.length} résultat{filteredRepairs.length !== 1 ? 's' : ''}</div>
      </div>
    </div>
  )
}

// ─── Documents Table ───────────────────────────────────────────────────────────

const DOC_TYPE_LABELS: Record<string, string> = {
  FACTURE_VENTE: 'Facture', DEVIS: 'Devis', BON_LIVRAISON: 'Bon de Livraison',
  FACTURE_JOURNALIERE_F: 'Facture Journalière', TICKET: 'Ticket',
}
const DOC_TYPE_COLORS: Record<string, string> = {
  FACTURE_VENTE: 'bg-blue-100 text-blue-800', DEVIS: 'bg-yellow-100 text-yellow-800',
  BON_LIVRAISON: 'bg-purple-100 text-purple-800', FACTURE_JOURNALIERE_F: 'bg-teal-100 text-teal-800',
  TICKET: 'bg-gray-100 text-gray-700',
}

function DocumentsTable({ documents, onPrint }: { documents: DocType[]; onRefresh: () => void; onPrint: (d: DocType) => void }) {
  const [typeFilter, setTypeFilter] = useState<string>('all')
  if (documents.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center h-64 text-text-muted">
        <FileText size={36} className="mb-3 opacity-30" />
        <p className="font-medium">Aucun document sur cette période</p>
      </div>
    )
  }
  const filtered = typeFilter === 'all' ? documents : documents.filter(d => d.type_document === typeFilter)
  return (
    <div className="flex flex-col">
      <div className="flex items-center gap-2 px-4 py-2 border-b border-border bg-white sticky top-0 z-10">
        {['all', 'FACTURE_VENTE', 'DEVIS', 'BON_LIVRAISON'].map(t => (
          <button key={t} onClick={() => setTypeFilter(t)}
            className={cn('px-3 py-1 text-xs rounded-lg font-medium transition-colors',
              typeFilter === t ? 'bg-accent-500 text-black' : 'bg-muted text-text-secondary hover:bg-muted/80')}>
            {t === 'all' ? 'Tous' : DOC_TYPE_LABELS[t]}
          </button>
        ))}
        <span className="ml-auto text-xs text-text-muted">{filtered.length} document{filtered.length !== 1 ? 's' : ''}</span>
      </div>
      <table className="w-full text-sm">
        <thead className="bg-muted border-b border-border">
          <tr>
            <th className="text-left px-4 py-2.5 text-xs font-semibold text-text-secondary">N°</th>
            <th className="text-left px-4 py-2.5 text-xs font-semibold text-text-secondary">Type</th>
            <th className="text-left px-4 py-2.5 text-xs font-semibold text-text-secondary">Client</th>
            <th className="text-left px-4 py-2.5 text-xs font-semibold text-text-secondary">Date</th>
            <th className="text-right px-4 py-2.5 text-xs font-semibold text-text-secondary">Total TTC</th>
            <th className="text-center px-4 py-2.5 text-xs font-semibold text-text-secondary">Statut</th>
            <th className="w-10 px-2 py-2.5"></th>
          </tr>
        </thead>
        <tbody>
          {filtered.map(d => (
            <tr key={d.id} className="border-b border-border hover:bg-muted/50">
              <td className="px-4 py-2.5 font-mono text-xs font-semibold text-text-secondary">{d.numero}</td>
              <td className="px-4 py-2.5">
                <span className={cn('text-xs px-2 py-0.5 rounded-full font-medium', DOC_TYPE_COLORS[d.type_document] ?? 'bg-gray-100 text-gray-700')}>
                  {DOC_TYPE_LABELS[d.type_document] ?? d.type_document}
                </span>
              </td>
              <td className="px-4 py-2.5 text-xs font-medium">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span>{d.client_nom || '—'}</span>
                  <TeamAttributionBadge operatorName={(d as unknown as { operateur_nom?: string }).operateur_nom} deviceId={(d as unknown as { device_id?: string }).device_id} />
                </div>
              </td>
              <td className="px-4 py-2.5 text-xs text-text-secondary">{formatDate(d.created_at)}</td>
              <td className="px-4 py-2.5 text-right font-price font-bold">{formatPrice(documentDisplayTotal(d))}</td>
              <td className="px-4 py-2.5 text-center">
                <span className={cn('text-xs px-2 py-0.5 rounded-full',
                  d.statut === 'ACTIF' ? 'bg-green-100 text-green-700' : 'bg-red-100 text-red-700')}>
                  {d.statut === 'ACTIF' ? 'Actif' : d.statut}
                </span>
              </td>
              <td className="px-2 py-2.5 text-center">
                <button
                  onClick={() => onPrint(d)}
                  title="Imprimer"
                  className="p-1.5 rounded-lg text-text-muted hover:text-accent-600 hover:bg-accent-50 transition-colors"
                >
                  <Printer size={14} />
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

// ─── Cancel Vente Modal ────────────────────────────────────────────────────────

function CancelVenteModal({ vente, onClose, onConfirm }: {
  vente: Vente; onClose: () => void; onConfirm: (motif: string, creerAvoir: boolean, refund: { montant: number; mode: string }) => void
}) {
  const [motif, setMotif] = useState('')
  const [error, setError] = useState('')
  const defaultRefund = Math.max(0, venteDisplayTotal(vente) - Number(vente.avance_utilisee || 0))
  const [refundEnabled, setRefundEnabled] = useState(defaultRefund > 0)
  const [refundAmount, setRefundAmount] = useState(defaultRefund.toFixed(3))
  const [refundMode, setRefundMode] = useState(vente.mode_paiement || 'ESPECES')
  const isInvoice = vente.type_vente === 'FACTURE'
  const handleConfirm = (creerAvoir: boolean) => {
    if (!motif.trim()) { setError('Le motif est obligatoire'); return }
    const amount = refundEnabled ? Number(refundAmount.replace(',', '.')) : 0
    if (!Number.isFinite(amount) || amount < 0) { setError('Montant remboursé invalide'); return }
    onConfirm(motif, creerAvoir, { montant: amount, mode: refundMode })
  }
  return (
    <div className="fixed inset-0 z-50 bg-black/40 backdrop-blur-sm flex items-center justify-center p-4">
      <div className="bg-white rounded-2xl shadow-2xl w-full max-w-sm p-6 flex flex-col gap-4">
        <div className="flex items-center justify-between">
          <h2 className="font-bold text-red-700 flex items-center gap-2"><Ban size={16} /> Annuler la vente</h2>
          <button onClick={onClose}><X size={18} className="text-text-muted" /></button>
        </div>
        <p className="text-sm text-text-secondary">
          Confirmer l'annulation de <strong>{vente.numero}</strong> ({formatPrice(venteDisplayTotal(vente))}) ?<br />
          <span className="text-xs text-text-muted">
            {vente.type_vente === 'DEVIS' ? 'Le devis n’a aucun stock à restaurer.' : 'Le stock et les S/N seront automatiquement restaurés.'}
          </span>
        </p>
        {error && <p className="text-xs text-red-600">{error}</p>}
        <div className="flex flex-col gap-1">
          <label className="text-xs font-medium text-text-secondary">Motif (obligatoire)</label>
          <textarea value={motif} onChange={e => setMotif(e.target.value)} rows={2}
            placeholder="Ex: Erreur de saisie, client annulé..."
            className="px-3 py-2 border border-border rounded-lg text-sm resize-none focus:outline-none focus:ring-2 focus:ring-red-400/30" />
        </div>
        <div className="rounded-xl border border-orange-200 bg-orange-50 p-3 space-y-2">
          <label className="flex items-center gap-2 text-xs font-bold text-orange-900">
            <input type="checkbox" checked={refundEnabled} onChange={e => setRefundEnabled(e.target.checked)} />
            Argent rendu au client
          </label>
          {refundEnabled && <div className="grid grid-cols-2 gap-2">
            <label className="text-[11px] text-text-secondary">Montant remboursé
              <input value={refundAmount} onChange={e => setRefundAmount(e.target.value.replace(/[^0-9.,]/g, ''))} inputMode="decimal" className="mt-1 w-full rounded-lg border border-orange-200 bg-white px-2 py-1.5 font-price" />
            </label>
            <label className="text-[11px] text-text-secondary">Mode
              <select value={refundMode} onChange={e => setRefundMode(e.target.value as Vente['mode_paiement'])} className="mt-1 w-full rounded-lg border border-orange-200 bg-white px-2 py-1.5">
                <option value="ESPECES">Espèces</option><option value="CARTE">Carte</option><option value="CHEQUE">Chèque</option><option value="MIXTE">Mixte</option>
              </select>
            </label>
          </div>}
          <p className="text-[10px] text-orange-800">Ce remboursement sera enregistré dans le rapport de la caisse active.</p>
        </div>
        <div className="flex gap-2 justify-end">
          <button type="button" onClick={onClose} className="px-4 py-2 text-sm border border-border rounded-lg text-text-secondary">Fermer</button>
          {isInvoice ? (
            <>
              <button type="button" onClick={() => handleConfirm(false)}
                className="px-3 py-2 text-sm border border-red-300 bg-red-50 text-red-700 font-semibold rounded-lg">
                Sans avoir
              </button>
              <button type="button" onClick={() => handleConfirm(true)}
                className="px-3 py-2 text-sm bg-blue-600 hover:bg-blue-700 text-white font-semibold rounded-lg">
                Avec avoir
              </button>
            </>
          ) : (
            <button type="button" onClick={() => handleConfirm(false)}
              className="px-4 py-2 text-sm bg-red-600 hover:bg-red-700 text-white font-semibold rounded-lg">
              Confirmer l'annulation
            </button>
          )}
        </div>
      </div>
    </div>
  )
}

// ─── New Document Modal (Facture / Devis / BL) ─────────────────────────────────
const DOC_TYPES = [
  { id: 'FACTURE_VENTE', label: 'Facture', color: 'border-blue-500 bg-blue-50 text-blue-700' },
  { id: 'DEVIS',         label: 'Devis',   color: 'border-yellow-500 bg-yellow-50 text-yellow-700' },
  { id: 'BON_LIVRAISON', label: 'Bon de Livraison', color: 'border-purple-500 bg-purple-50 text-purple-700' },
]

function NewDocumentModal({
  currentShift, currentOperateur, onClose, onSaved,
}: {
  currentShift: { id?: string; operateur_nom?: string } | null
  currentOperateur: { nom?: string } | null
  onClose: () => void
  onSaved: () => void
}) {
  const [typeDoc, setTypeDoc] = useState<string>('FACTURE_VENTE')
  const [clients, setClients] = useState<Client[]>([])
  const [produits, setProduits] = useState<Produit[]>([])
  const [clientSearch, setClientSearch] = useState('')
  const [selectedClient, setSelectedClient] = useState<Client | null>(null)
  const [lignes, setLignes] = useState([{ id: generateId(), produit_id: '', designation: '', quantite: 1, prix_unitaire: 0, remise_pct: 0, tva_taux: 0, numero_serie: '' }])
  const [notes, setNotes] = useState('')
  const [dateEcheance, setDateEcheance] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [currentSettings, setCurrentSettings] = useState<Record<string, string>>({})

  useEffect(() => {
    loadData('Chargement clients', () => api.clientsList({}), { silent: true }).then(c => {
      if (c) setClients(c as Client[])
    })
    loadData('Chargement produits', () => api.produitsList({}), { silent: true }).then(p => {
      if (p) setProduits(p as Produit[])
    })
    loadData('Chargement paramètres', () => api.settingsGetAll(), { silent: true }).then(s => {
      if (s) setCurrentSettings(s as Record<string, string>)
    })
  }, [])

  // F-only products for FACTURE_VENTE and DEVIS, all for BON_LIVRAISON
  const availableProduits = (typeDoc === 'FACTURE_VENTE' || typeDoc === 'DEVIS')
    ? produits.filter(p => p.type === 'F')
    : produits

  const filteredClients = clientSearch
    ? clients.filter(c => c.nom.toLowerCase().includes(clientSearch.toLowerCase()) || (c.telephone ?? '').includes(clientSearch))
    : clients

  const addLigne = () => setLignes(prev => [...prev, { id: generateId(), produit_id: '', designation: '', quantite: 1, prix_unitaire: 0, remise_pct: 0, tva_taux: 0, numero_serie: '' }])
  const removeLigne = (id: string) => setLignes(prev => prev.filter(l => l.id !== id))
  const updateLigne = (id: string, field: string, value: unknown) => {
    setLignes(prev => prev.map(l => {
      if (l.id !== id) return l
      const updated = { ...l, [field]: value }
      if (field === 'produit_id' && value) {
        const p = produits.find(p => p.id === value)
        if (p) {
          updated.designation = p.nom
          updated.prix_unitaire = p.prix_vente
          updated.tva_taux = p.tva_taux ?? 19
          updated.numero_serie = ''
        }
      }
      return updated
    }))
  }

  const totalHT = lignes.reduce((s, l) => {
    const ttc = l.quantite * l.prix_unitaire * (1 - l.remise_pct / 100)
    const ht = ttc / (1 + (l.tva_taux || 0) / 100)
    return s + ht
  }, 0)
  const totalTVA = lignes.reduce((s, l) => {
    const ttc = l.quantite * l.prix_unitaire * (1 - l.remise_pct / 100)
    const ht = ttc / (1 + (l.tva_taux || 0) / 100)
    const tva = ttc - ht
    return s + tva
  }, 0)
  const totalTTC = totalHT + totalTVA

  const handleSave = async () => {
    const filled = lignes.filter(l => l.designation.trim())
    if (filled.length === 0) { setError('Ajoutez au moins une ligne'); return }
    if (typeDoc === 'DEVIS') {
      const hasNf = filled.some(l => {
        const p = produits.find(prod => prod.id === l.produit_id)
        return p?.type === 'NF'
      })
      if (hasNf) {
        setError('Les devis ne peuvent pas contenir de produits NF')
        return
      }
    }
    setError('')
    await runAction('Création document', async () => {
      const docId = generateId()
      const now = new Date().toISOString()
      const lastNum = await api.documentsGetLastNumber(typeDoc) as number
      const prefix = typeDoc === 'FACTURE_VENTE' ? 'FAC' : typeDoc === 'DEVIS' ? 'DEV' : 'BL'
      const date = now.slice(0, 10).replace(/-/g, '')
      const numero = await reserveDocumentNumber('documents', `${prefix}-${date}-${String((lastNum ?? 0) + 1).padStart(3, '0')}`)

      const lignesData = filled.map(l => {
        const ttc = l.quantite * l.prix_unitaire * (1 - l.remise_pct / 100)
        const ht = ttc / (1 + (l.tva_taux || 0) / 100)
        const tva = ttc - ht
        const pu_ht = l.prix_unitaire / (1 + (l.tva_taux || 0) / 100)

        const p = produits.find(prod => prod.id === l.produit_id)
        const typeProduit = p?.type ?? 'F'

        return {
          id: generateId(), document_id: docId,
          produit_id: l.produit_id || null,
          designation: l.designation,
          quantite: l.quantite,
          prix_unitaire: Math.round(pu_ht * 1000) / 1000,
          remise_pct: l.remise_pct,
          tva_taux: l.tva_taux,
          total_ht: Math.round(ht * 1000) / 1000,
          total_tva: Math.round(tva * 1000) / 1000,
          total_ttc: Math.round(ttc * 1000) / 1000,
          type_produit: typeProduit,
          numero_serie: l.numero_serie.trim() || null,
        }
      })

      let ht_7 = 0, tva_7 = 0, ht_19 = 0, tva_19 = 0
      for (const line of lignesData) {
        const rate = Math.round(line.tva_taux || 0)
        if (rate <= 7) {
          ht_7 += line.total_ht
          tva_7 += line.total_tva
        } else {
          ht_19 += line.total_ht
          tva_19 += line.total_tva
        }
      }

      const isFacture = typeDoc === 'FACTURE_VENTE' || typeDoc === 'FACTURE_JOURNALIERE_F'
      const timbre = isFacture ? 1.0 : 0.0
      const totalHTRounded = Math.round(totalHT * 1000) / 1000
      const totalTVARounded = Math.round(totalTVA * 1000) / 1000
      const totalTTCRounded = Math.round((totalHTRounded + totalTVARounded) * 1000) / 1000
      const netPay = Math.round((totalTTCRounded + timbre) * 1000) / 1000

      const doc = {
        id: docId, numero, type_document: typeDoc, statut: 'ACTIF',
        shift_id: currentShift?.id ?? null,
        client_id: selectedClient?.id ?? null,
        client_nom: selectedClient?.nom ?? null,
        client_tel: selectedClient?.telephone ?? null,
        client_adresse: selectedClient?.adresse ?? null,
        client_matricule: selectedClient?.matricule_fiscal ?? null,
        total_ht: totalHTRounded,
        total_tva: totalTVARounded,
        total_ttc: totalTTCRounded,
        statut_paiement: 'PAYE',
        montant_paye: netPay,
        date_echeance: dateEcheance || null,
        notes: notes || null, imprimee: 0,
        layout_snapshot: JSON.stringify(currentSettings),
        timbre,
        total_remise: 0,
        exo: null,
        tva_taux_principal: 19.0,
        ht_7: Math.round(ht_7 * 1000) / 1000,
        tva_7: Math.round(tva_7 * 1000) / 1000,
        ht_19: Math.round(ht_19 * 1000) / 1000,
        tva_19: Math.round(tva_19 * 1000) / 1000,
        created_at: now,
      }

      await api.documentsCreate(doc, lignesData)
      onSaved()
    }, { setSaving, silent: true, onError: setError, successMessage: 'Document créé' })
  }

  return (
    <div className="fixed inset-0 z-50 bg-black/40 backdrop-blur-sm flex items-center justify-center p-4">
      <div className="bg-white rounded-2xl shadow-2xl w-full max-w-2xl max-h-[90vh] overflow-y-auto">
        {/* Header */}
        <div className="sticky top-0 bg-white border-b border-border px-6 py-4 flex items-center justify-between z-10">
          <h2 className="font-bold text-base flex items-center gap-2"><FileText size={15} /> Nouveau document client</h2>
          <button onClick={onClose}><X size={18} className="text-text-muted" /></button>
        </div>

        <div className="p-6 flex flex-col gap-5">
          {/* Type selector */}
          <div>
            <p className="text-xs font-semibold text-text-secondary mb-2 uppercase tracking-wider">Type de document</p>
            <div className="flex gap-3">
              {DOC_TYPES.map(t => (
                <button key={t.id} onClick={() => setTypeDoc(t.id)}
                  className={cn('flex-1 py-2.5 rounded-xl border-2 text-sm font-bold transition-all', typeDoc === t.id ? t.color : 'border-border text-text-secondary hover:bg-muted')}>
                  {t.label}
                </button>
              ))}
            </div>
          </div>

          {/* Client search */}
          <div>
            <p className="text-xs font-semibold text-text-secondary mb-2 uppercase tracking-wider">Client</p>
            {selectedClient ? (
              <div className="flex items-center justify-between bg-accent-50 border border-accent-200 rounded-xl px-4 py-2.5">
                <div>
                  <p className="text-sm font-semibold">{selectedClient.nom}</p>
                  {selectedClient.telephone && <p className="text-xs text-text-muted">{selectedClient.telephone}</p>}
                </div>
                <button onClick={() => setSelectedClient(null)} className="text-text-muted hover:text-danger">
                  <X size={14} />
                </button>
              </div>
            ) : (
              <div>
                <div className="relative mb-2">
                  <Search size={13} className="absolute left-3 top-1/2 -translate-y-1/2 text-text-muted" />
                  <input value={clientSearch} onChange={e => setClientSearch(e.target.value)}
                    placeholder="Rechercher un client..."
                    className="w-full pl-9 pr-3 py-2.5 border border-border rounded-xl text-sm outline-none focus:border-accent-500" />
                </div>
                {clientSearch && (
                  <div className="border border-border rounded-xl overflow-hidden max-h-36 overflow-y-auto">
                    {filteredClients.slice(0, 8).map(c => (
                      <button key={c.id} onClick={() => { setSelectedClient(c); setClientSearch('') }}
                        className="w-full text-left px-4 py-2 text-sm hover:bg-muted border-b border-border last:border-0">
                        <p className="font-medium">{c.nom}</p>
                        {c.telephone && <p className="text-xs text-text-muted">{c.telephone}</p>}
                      </button>
                    ))}
                    {filteredClients.length === 0 && <p className="text-xs text-text-muted text-center py-3">Aucun client trouvé</p>}
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Lines */}
          <div>
            <div className="flex items-center justify-between mb-2">
              <p className="text-xs font-semibold text-text-secondary uppercase tracking-wider">Lignes</p>
              <button onClick={addLigne} className="flex items-center gap-1 text-xs px-2.5 py-1 bg-muted hover:bg-border rounded-lg font-semibold">
                <Plus size={11} /> Ajouter ligne
              </button>
            </div>
            <div className="space-y-2">
              {lignes.map((l, i) => (
                <div key={l.id} className="grid grid-cols-12 gap-1.5 items-center bg-muted rounded-xl p-2">
                  <div className="col-span-1 text-xs text-text-muted text-center font-bold">{i + 1}</div>
                  <div className="col-span-2">
                    <select value={l.produit_id} onChange={e => updateLigne(l.id, 'produit_id', e.target.value)}
                      className="w-full border border-border rounded-lg px-2 py-1.5 text-xs bg-white outline-none">
                      <option value="">Produit (optionnel)</option>
                      {availableProduits.map(p => <option key={p.id} value={p.id}>{p.type === 'NF' ? `[NF] ${p.nom}` : p.nom}</option>)}
                    </select>
                  </div>
                  <div className="col-span-2">
                    <input value={l.designation} onChange={e => updateLigne(l.id, 'designation', e.target.value)}
                      placeholder="Désignation *"
                      className="w-full border border-border rounded-lg px-2 py-1.5 text-xs bg-white outline-none" />
                  </div>
                  <div className="col-span-2">
                    {(() => {
                      const product = produits.find(p => p.id === l.produit_id)
                      const tracksSerial = !!product?.has_serial_number || !!product?.numero_serie?.trim()
                      return tracksSerial ? (
                        <input value={l.numero_serie} onChange={e => updateLigne(l.id, 'numero_serie', e.target.value)}
                          placeholder={l.quantite > 1 ? 'S/N séparés par ,' : 'S/N obligatoire'}
                          className="w-full border border-amber-300 rounded-lg px-2 py-1.5 text-xs font-mono bg-amber-50 outline-none" />
                      ) : <span className="block text-center text-[10px] text-text-muted">Sans S/N</span>
                    })()}
                  </div>
                  <div className="col-span-1">
                    <input type="text" inputMode="decimal" value={l.quantite} onChange={e => updateLigne(l.id, 'quantite', parseFloat(e.target.value.replace(/[^0-9.,]/g, '').replace(',', '.')) || 1)}
                      className="w-full border border-border rounded-lg px-2 py-1.5 text-xs font-price bg-white outline-none text-center" />
                  </div>
                  <div className="col-span-2">
                    <input type="text" inputMode="decimal" value={l.prix_unitaire} onChange={e => updateLigne(l.id, 'prix_unitaire', parseFloat(e.target.value.replace(/[^0-9.,]/g, '').replace(',', '.')) || 0)}
                      className="w-full border border-border rounded-lg px-2 py-1.5 text-xs font-price bg-white outline-none" placeholder="Prix" />
                  </div>
                  <div className="col-span-1 text-xs font-price text-right text-text-secondary">
                    {formatPrice(l.quantite * l.prix_unitaire)}
                  </div>
                  <div className="col-span-1 text-right">
                    {lignes.length > 1 && (
                      <button onClick={() => removeLigne(l.id)} className="text-danger hover:text-red-700"><X size={12} /></button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </div>

          {/* Totals + notes */}
          <div className="grid grid-cols-2 gap-4">
            <div>
              <p className="text-xs font-semibold text-text-secondary mb-1.5">Notes</p>
              <textarea value={notes} onChange={e => setNotes(e.target.value)} rows={3}
                className="w-full border border-border rounded-xl px-3 py-2 text-sm outline-none focus:border-accent-500 resize-none" />
              {(typeDoc === 'DEVIS' || typeDoc === 'BON_LIVRAISON') && (
                <div className="mt-2">
                  <p className="text-xs font-semibold text-text-secondary mb-1">Date d'échéance</p>
                  <input type="date" value={dateEcheance} onChange={e => setDateEcheance(e.target.value)}
                    className="w-full border border-border rounded-xl px-3 py-2 text-sm outline-none focus:border-accent-500" />
                </div>
              )}
            </div>
            <div className="bg-muted rounded-xl p-4 space-y-2">
              <div className="flex justify-between text-sm"><span className="text-text-secondary">Sous-total HT</span><span className="font-price">{formatPrice(totalHT)}</span></div>
              <div className="flex justify-between text-sm"><span className="text-text-secondary">TVA</span><span className="font-price">{formatPrice(totalTVA)}</span></div>
              <div className="flex justify-between font-bold text-base border-t border-border pt-2"><span>Total TTC</span><span className="font-price">{formatPrice(totalTTC)}</span></div>
            </div>
          </div>

          {error && <p className="text-xs text-red-600 bg-red-50 border border-red-200 rounded-lg px-3 py-2">{error}</p>}
        </div>

        <div className="sticky bottom-0 bg-white border-t border-border px-6 py-4 flex gap-3">
          <button type="button" onClick={onClose} className="flex-1 bg-muted hover:bg-border font-semibold py-2.5 rounded-xl text-sm">Annuler</button>
          <button type="button" onClick={handleSave} disabled={saving}
            className="flex-1 bg-accent-500 hover:bg-accent-600 disabled:bg-gray-200 disabled:text-gray-400 font-bold py-2.5 rounded-xl text-sm">
            {saving ? 'Enregistrement...' : `Créer ${DOC_TYPES.find(t => t.id === typeDoc)?.label} — ${formatPrice(totalTTC)}`}
          </button>
        </div>
      </div>
    </div>
  )
}
