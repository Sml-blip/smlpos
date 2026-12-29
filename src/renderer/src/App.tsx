import { useEffect, useState, useRef, useCallback } from 'react'
import { useAppStore, type TabId } from './store/appStore'
import ShiftModal from './components/ShiftModal'
import SplashScreen from './components/SplashScreen'
import LockScreen from './components/LockScreen'
import TitleBar from './components/TitleBar'
import DeviceApprovalPopup from './components/DeviceApprovalPopup'
import StatusBar from './components/StatusBar'
import POSTab from './modules/pos/POSTab'
import HistoriqueTab from './modules/historique/HistoriqueTab'
import InventaireTab from './modules/inventaire/InventaireTab'
import DashboardTab from './modules/dashboard/DashboardTab'
import AchatsTab from './modules/achats/AchatsTab'
import CaisseInterneTab from './modules/caisse/CaisseInterneTab'
import VenteEnLigneTab from './modules/venteligne/VenteEnLigneTab'
import CreditsTab from './modules/credits/CreditsTab'
import RetoursTab from './modules/retours/RetoursTab'
import SettingsTab from './modules/settings/SettingsTab'
import ClientsTab from './modules/clients/ClientsTab'
import PersonnelsTab from './modules/personnels/PersonnelsTab'
import DocumentsTab from './modules/documents/DocumentsTab'
import DemandesTab from './modules/demandes/DemandesTab'
import {
  ShoppingCart, History, Package, LayoutDashboard, Truck,
  Vault, ShoppingBag, CreditCard, Settings, RotateCcw, Users, Users2, FolderOpen, ClipboardList,
  Eye, LockKeyhole, Play
} from 'lucide-react'
import { cn } from './lib/utils'
import { invalidateProduitsCache } from './lib/produitsCache'
import { bootstrapSync, startSyncPolling } from './lib/sync'
import ToastProvider from './components/ToastProvider'
import { PrintManagerProvider } from './components/PrintManagerProvider'
import UpdateModal from './components/UpdateModal'
import { useAppUpdater } from './lib/useAppUpdater'
import { showToast } from './lib/toast'
import { applyAgentTheme, loadAgentTheme } from './lib/agentTheme'
import { installGlobalInteractionFeedback, playFeedback } from './lib/feedback'
import type { Operateur, Shift } from './lib/types'

const api = window.api

const TABS: { id: TabId; label: string; icon: React.ReactNode; short: string }[] = [
  { id: 'pos',            label: 'Point de Vente',   short: 'POS',        icon: <ShoppingCart size={13} /> },
  { id: 'historique',     label: 'Historique',        short: 'Historique', icon: <History size={13} /> },
  { id: 'inventaire',     label: 'Inventaire',        short: 'Inventaire', icon: <Package size={13} /> },
  { id: 'achats',         label: 'Achats',            short: 'Achats',     icon: <Truck size={13} /> },
  { id: 'vente_en_ligne', label: 'Ventes en Ligne',   short: 'En Ligne',   icon: <ShoppingBag size={13} /> },
  { id: 'clients',        label: 'Clients',           short: 'Clients',    icon: <Users size={13} /> },
  { id: 'credits',        label: 'Crédits Clients',   short: 'Crédits',    icon: <CreditCard size={13} /> },
  { id: 'retours',        label: 'Retours',           short: 'Retours',    icon: <RotateCcw size={13} /> },
  { id: 'personnels',     label: 'Personnels',        short: 'Personnels', icon: <Users2 size={13} /> },
  { id: 'caisse_interne', label: 'Caisse Interne',    short: 'Trésorerie', icon: <Vault size={13} /> },
  { id: 'documents',      label: 'Documents',         short: 'Documents',  icon: <FolderOpen size={13} /> },
  { id: 'dashboard',      label: 'Tableau de bord',   short: 'Dashboard',  icon: <LayoutDashboard size={13} /> },
  { id: 'demandes',       label: 'Demandes / Rappels', short: 'Demandes',   icon: <ClipboardList size={13} /> },
  { id: 'settings',       label: 'Paramètres',        short: 'Paramètres', icon: <Settings size={13} /> },
]

export default function App() {
  useEffect(() => window.api.onSync2Changed?.((applied) => {
    invalidateProduitsCache()
    window.dispatchEvent(new CustomEvent('smlpos:sync-pull-complete', { detail: { applied } }))
  }), [])
  const { showShiftModal, activeTab, setActiveTab, setOperateurs, setIsOnline, currentOperateur, currentShift,
    setCurrentShift, setCurrentOperateur, setShowShiftModal, previewMode, setPreviewMode } = useAppStore()
  const [showSplash, setShowSplash] = useState(true)
  const [locked, setLocked] = useState(false)
  const [currentPin, setCurrentPin] = useState('')
  const [appVersion, setAppVersion] = useState('1.9.2')
  const [showTreasuryUpdateHint, setShowTreasuryUpdateHint] = useState(false)
  const [pendingDemandes, setPendingDemandes] = useState(0)
  const [pendingSupplierPayments, setPendingSupplierPayments] = useState(0)
  const [pendingTreasuryMovements, setPendingTreasuryMovements] = useState(0)
  const lockTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const {
    status: updateStatus,
    latestVersion: updateLatestVersion,
    showModal: showUpdateModal,
    isManualChecking,
    checkForUpdates,
    installUpdate,
    dismissError,
    snoozeOneHour,
    openModal: openUpdateModal,
  } = useAppUpdater(appVersion)

  const setupLock = useCallback(async () => {
    try {
      const settings = await api.settingsGetAll()
      if (settings.demo_mode === 'true') return
      const minutes = parseInt(settings.lock_screen_minutes ?? '30') || 0
      if (minutes === 0 || !currentOperateur) return

      const resetTimer = () => {
        if (lockTimerRef.current) clearTimeout(lockTimerRef.current)
        lockTimerRef.current = setTimeout(() => setLocked(true), minutes * 60 * 1000)
      }

      const opId = currentOperateur.identifiant.toLowerCase()
      setCurrentPin(settings[`pin_${opId}`] ?? settings.caisse_interne_pin ?? 'sml2023')

      window.addEventListener('mousemove', resetTimer)
      window.addEventListener('keydown', resetTimer)
      window.addEventListener('click', resetTimer)
      resetTimer()

      return () => {
        if (lockTimerRef.current) clearTimeout(lockTimerRef.current)
        window.removeEventListener('mousemove', resetTimer)
        window.removeEventListener('keydown', resetTimer)
        window.removeEventListener('click', resetTimer)
      }
    } catch { /* settings not ready */ }
  }, [currentOperateur])

  useEffect(() => {
    return installGlobalInteractionFeedback()
  }, [])

  useEffect(() => {
    let active = true
    const refresh = () => {
      void api.facturesFournisseursList({})
        .then(rows => {
          if (!active) return
          const pending = (rows as Array<{ statut_paiement?: string }>).filter(row =>
            !['PAYE', 'ANNULE', 'BROUILLON'].includes(String(row.statut_paiement ?? ''))
          ).length
          setPendingSupplierPayments(pending)
        })
        .catch(() => { /* database may still be starting */ })
    }
    refresh()
    const timer = window.setInterval(refresh, 30_000)
    window.addEventListener('smlpos:supplier-payments-changed', refresh)
    return () => {
      active = false
      window.clearInterval(timer)
      window.removeEventListener('smlpos:supplier-payments-changed', refresh)
    }
  }, [])

  useEffect(() => {
    let active = true
    const refresh = () => {
      void api.caisseInternePendingCount()
        .then(count => { if (active) setPendingTreasuryMovements(Number(count) || 0) })
        .catch(() => { /* migration may still be starting */ })
    }
    refresh()
    const timer = window.setInterval(refresh, 10_000)
    window.addEventListener('smlpos:treasury-movements-changed', refresh)
    return () => {
      active = false
      window.clearInterval(timer)
      window.removeEventListener('smlpos:treasury-movements-changed', refresh)
    }
  }, [])

  useEffect(() => {
    let active = true
    const refresh = () => {
      void api.demandesClientsCountPending()
        .then(count => { if (active) setPendingDemandes(Number(count) || 0) })
        .catch(() => { /* migration may still be starting */ })
    }
    refresh()
    const timer = window.setInterval(refresh, 15_000)
    window.addEventListener('smlpos:demandes-changed', refresh)
    return () => {
      active = false
      window.clearInterval(timer)
      window.removeEventListener('smlpos:demandes-changed', refresh)
    }
  }, [])

  useEffect(() => {
    api.appVersion?.().then(v => {
      if (!v) return
      setAppVersion(v)
      const hintKey = `smlpos-update-hint-${v}`
      if (v === '1.9.1038' && window.localStorage.getItem(hintKey) !== 'seen') {
        setShowTreasuryUpdateHint(true)
      }
    }).catch(() => {})

    api.operateursList().then((ops) => {
      if (ops) setOperateurs(ops as Operateur[])
    })

    // Restore open shift so demo doesn't re-block on ShiftModal
    api.shiftsGetActive().then(async (shift) => {
      if (!shift) {
        setCurrentShift(null)
        setCurrentOperateur(null)
        setPreviewMode(false)
        setShowShiftModal(true)
        return
      }
      const s = shift as Shift
      setCurrentShift(s)
      const ops = await api.operateursList() as Operateur[]
      const op = ops.find(o => o.id === s.operateur_id || o.nom === s.operateur_nom)
      if (op) setCurrentOperateur(op)
      else setCurrentOperateur({ id: s.operateur_id ?? '', nom: s.operateur_nom, identifiant: s.operateur_nom.toLowerCase(), role: 'caissier', actif: 1 })
      setShowShiftModal(false)
    }).catch(() => { /* no active shift */ })

    api.appHealth?.().then((h: { ok?: boolean; error?: string } | undefined) => {
      if (h && !h.ok) showToast('error', `Base de données : ${h.error ?? 'erreur'}`)
    }).catch(() => { /* health optional in browser */ })

    bootstrapSync().then(() => startSyncPolling())
    const handleOnline = () => setIsOnline(true)
    const handleOffline = () => setIsOnline(false)
    window.addEventListener('online', handleOnline)
    window.addEventListener('offline', handleOffline)
    return () => {
      window.removeEventListener('online', handleOnline)
      window.removeEventListener('offline', handleOffline)
    }
  }, [])

  useEffect(() => {
    let cleanup: (() => void) | undefined
    setupLock().then(fn => { cleanup = fn })
    return () => cleanup?.()
  }, [setupLock])

  useEffect(() => {
    applyAgentTheme(loadAgentTheme(currentOperateur?.id))
  }, [currentOperateur?.id])

  useEffect(() => {
    if (!previewMode) return
    const blockShortcuts = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null
      if (target?.closest('[data-preview-allowed="true"]')) return
      if (event.key === 'Tab' || event.key.startsWith('Arrow') || event.key === 'PageDown' || event.key === 'PageUp' || event.key === 'Home' || event.key === 'End') return
      event.preventDefault()
      event.stopImmediatePropagation()
    }
    window.addEventListener('keydown', blockShortcuts, true)
    return () => window.removeEventListener('keydown', blockShortcuts, true)
  }, [previewMode])

  return (
    <PrintManagerProvider>
    <div className="h-screen flex flex-col bg-surface overflow-hidden">
      {showSplash && <SplashScreen onDone={() => { setShowSplash(false); playFeedback('startup') }} />}
      {locked && currentPin && (
        <LockScreen
          operateurNom={currentOperateur?.nom ?? ''}
          pin={currentPin}
          onUnlock={() => setLocked(false)}
        />
      )}

      <TitleBar />

      {/* Tab Navigation — scrollable to fit all 12 tabs */}
      <div className="flex items-center gap-0 bg-[var(--bg-primary)] border-b border-border px-2 pt-1 flex-shrink-0 overflow-x-auto">
        {TABS.map(tab => {
          const active = activeTab === tab.id
          return (
            <button
              key={tab.id}
              onClick={() => setActiveTab(tab.id)}
              title={tab.label}
              className={cn(
                'relative flex items-center gap-1.5 px-3 py-2 text-xs font-medium border-b-2 transition-all whitespace-nowrap flex-shrink-0',
                active
                  ? 'border-accent-500 text-text-primary bg-accent-50'
                  : 'border-transparent text-text-secondary hover:text-text-primary hover:bg-muted'
              )}
            >
              {tab.icon}
              {tab.short}
              {tab.id === 'demandes' && pendingDemandes > 0 && (
                <span className="inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-red-600 px-1 text-[10px] font-bold leading-none text-white shadow-sm">
                  {pendingDemandes > 99 ? '99+' : pendingDemandes}
                </span>
              )}
              {tab.id === 'achats' && pendingSupplierPayments > 0 && (
                <span className="inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-red-600 px-1 text-[10px] font-bold leading-none text-white shadow-sm">
                  {pendingSupplierPayments > 99 ? '99+' : pendingSupplierPayments}
                </span>
              )}
              {tab.id === 'caisse_interne' && pendingTreasuryMovements > 0 && (
                <span className="inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-red-600 px-1 text-[10px] font-bold leading-none text-white shadow-sm animate-pulse">
                  {pendingTreasuryMovements > 99 ? '99+' : pendingTreasuryMovements}
                </span>
              )}
            </button>
          )
        })}
      </div>

      {previewMode && (
        <div className="flex flex-shrink-0 items-center gap-3 border-b border-blue-200 bg-blue-50 px-4 py-2 text-xs text-blue-950">
          <Eye size={15} className="text-blue-700"/>
          <div className="min-w-0 flex-1"><strong>Mode aperçu · lecture seule</strong><span className="ml-2 text-blue-700">Consultation, recherche inventaire et impression restent disponibles. Les modifications sont bloquées.</span></div>
          <button
            type="button"
            onClick={() => { setPreviewMode(false); setShowShiftModal(true) }}
            className="flex items-center gap-1.5 rounded-lg bg-blue-700 px-3 py-1.5 font-bold text-white hover:bg-blue-800"
          >
            <Play size={12}/> Ouvrir une caisse
          </button>
          <LockKeyhole size={14} className="text-blue-700"/>
        </div>
      )}

      {/* Content */}
      <div
        key={activeTab}
        className="flex-1 overflow-hidden app-view-enter"
        onClickCapture={(event) => {
          if (!previewMode) return
          const target = event.target as HTMLElement
          const control = target.closest('button,a,input,textarea,select,[contenteditable="true"]') as HTMLElement | null
          if (!control) return
          const label = `${control.getAttribute('title') ?? ''} ${control.getAttribute('aria-label') ?? ''} ${control.textContent ?? ''}`.toLowerCase()
          if (control.closest('[data-preview-allowed="true"]') || /imprim|ticket|étiquette|etiquette|télécharger pdf|telecharger pdf/.test(label)) return
          event.preventDefault()
          event.stopPropagation()
          showToast('info', 'Mode aperçu : action bloquée — ouvrez une caisse pour modifier.')
        }}
        onInputCapture={(event) => {
          if (!previewMode) return
          const target = event.target as HTMLElement
          if (target.closest('[data-preview-allowed="true"]')) return
          event.preventDefault()
          event.stopPropagation()
        }}
      >
        {activeTab === 'pos'            && <POSTab />}
        {activeTab === 'historique'     && <HistoriqueTab />}
        {activeTab === 'inventaire'     && <InventaireTab />}
        {activeTab === 'achats'         && <AchatsTab />}
        {activeTab === 'dashboard'      && <DashboardTab />}
        {activeTab === 'caisse_interne' && <CaisseInterneTab />}
        {activeTab === 'vente_en_ligne' && <VenteEnLigneTab />}
        {activeTab === 'credits'        && <CreditsTab />}
        {activeTab === 'retours'        && <RetoursTab />}
        {activeTab === 'clients'        && <ClientsTab />}
        {activeTab === 'personnels'     && <PersonnelsTab />}
        {activeTab === 'documents'      && <DocumentsTab />}
        {activeTab === 'demandes'       && <DemandesTab />}
        {activeTab === 'settings'       && <SettingsTab onCheckForUpdates={checkForUpdates} updateChecking={isManualChecking} />}
      </div>

      <StatusBar
        updateStatus={updateStatus}
        latestVersion={updateLatestVersion}
        onOpenUpdate={openUpdateModal}
        onInstallUpdate={installUpdate}
      />

      {showShiftModal && <ShiftModal />}

      {showTreasuryUpdateHint && (
        <div className="fixed inset-0 z-[10020] flex items-center justify-center bg-black/45 p-5 backdrop-blur-[2px]">
          <div className="w-full max-w-lg overflow-hidden rounded-3xl border border-violet-200 bg-[var(--bg-primary)] shadow-2xl">
            <div className="flex items-center gap-3 border-b border-border bg-gradient-to-r from-violet-50 to-amber-50 px-6 py-5">
              <span className="flex h-11 w-11 items-center justify-center rounded-2xl bg-violet-600 text-white shadow-sm"><Vault size={22}/></span>
              <div><p className="text-xs font-bold uppercase tracking-wider text-violet-600">Mise à jour v1.9.1038</p><h2 className="text-lg font-black text-text-primary">Montant final de caisse corrigé</h2></div>
            </div>
            <div className="space-y-3 px-6 py-5 text-sm text-text-secondary">
              <p className="rounded-2xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-emerald-950"><strong>Montant complet :</strong> la Trésorerie reprend désormais exactement le résultat final Matin + Soir affiché dans le rapport de caisse.</p>
              <p className="rounded-2xl border border-blue-200 bg-blue-50 px-4 py-3 text-blue-950"><strong>Éléments inclus :</strong> les timbres fiscaux et toutes les opérations déjà présentes dans le rapport final ne sont plus oubliés par un second calcul.</p>
              <p className="rounded-2xl border border-amber-200 bg-amber-50 px-4 py-3 text-amber-950"><strong>Correction automatique :</strong> les totaux journaliers déjà en attente ou déjà acceptés sont réalignés sans dupliquer les mouvements.</p>
            </div>
            <div className="border-t border-border px-6 py-4">
              <button
                type="button"
                onClick={() => {
                  window.localStorage.setItem('smlpos-update-hint-1.9.1038', 'seen')
                  setShowTreasuryUpdateHint(false)
                }}
                className="w-full rounded-2xl bg-violet-600 px-4 py-3 font-bold text-white transition hover:bg-violet-700"
              >
                Compris
              </button>
            </div>
          </div>
        </div>
      )}

      {showUpdateModal && (
        <UpdateModal
          status={updateStatus}
          currentVersion={appVersion}
          latestVersion={updateLatestVersion}
          onInstall={installUpdate}
          onRetry={() => checkForUpdates(true)}
          onSnooze={snoozeOneHour}
          onDismiss={updateStatus.state === 'error' ? dismissError : undefined}
        />
      )}

      <DeviceApprovalPopup />
      <ToastProvider />
    </div>
    </PrintManagerProvider>
  )
}
