import { reserveDocumentNumber } from '../../lib/numbering'
import { useState, useRef, useEffect, useCallback } from 'react'
import { GameCard, GameInvite, useGame } from '../../components/GameMode'
import Fuse from 'fuse.js'
import { useAppStore } from '../../store/appStore'
import { useCartStore } from '../../store/cartStore'
import type { Produit, ServicePOS, Vente, CartItem } from '../../lib/types'
import { cn, formatPrice } from '../../lib/utils'
import { loadData, runAction } from '../../lib/apiCall'
import { loadAvailableSerials, productTracksSerial } from '../../lib/productSerial'
import { printAdvanceReceipt, printCreditReceipt } from '../../lib/clientPaymentReceipt'
import { parseInstallmentPlan, upcomingInstallments } from '../../lib/creditInstallments'
import ClientPicker, { clientFromRecord, emptyClientForm, type ClientFormValue } from '../../components/ClientPicker'
import { Search, Plus, Minus, Trash2, ShoppingBag, Wrench, ArrowDownCircle, AlertCircle, CheckCircle, Zap, FileText, LogOut, ScanLine, CreditCard, DollarSign, User, X as XIcon, RotateCcw, Tag, Save, Clock, ClipboardList, History, PackageCheck } from 'lucide-react'
import ReparationModal from './ReparationModal'
import RetourModal from './RetourModal'
import SortieCaisseModal from './SortieCaisseModal'
import UnknownBarcodeModal from './UnknownBarcodeModal'
import CheckoutModal from './CheckoutModal'
import ServicePOSModal from './ServicePOSModal'
import FactureClientModal from './FactureClientModal'
import TicketModal from './TicketModal'
import { DemandeClientModal } from '../demandes/DemandesTab'
import {
  deleteSavedPanier,
  loadActiveCartDraft,
  listSavedPaniers,
  saveActiveCartDraft,
  savePanierHold,
  syncSavedPaniers,
  type SavedPanier,
} from '../../lib/panierHold'

const api = window.api
const saleStock = (product: Produit) => product.stock_disponible_vente ?? product.stock_actuel

export default function POSTab() {
  const { currentShift, showShiftModal, sessionClient, setSessionClient } = useAppStore()
  const { items, addItem, updateItem, removeItem, clearCart, loadCart, total, totalRemises, sousTotal, remiseTotale, setRemiseTotale } = useCartStore()

  const [scanInput, setScanInput] = useState('')
  const [scannedProduct, setScannedProduct] = useState<Produit | null>(null)
  const [qty, setQty] = useState(1)
  const [remise, setRemise] = useState(0)
  const [remiseTotaleInput, setRemiseTotaleInput] = useState('')
  const [searchResults, setSearchResults] = useState<Produit[]>([])
  const [showSearch, setShowSearch] = useState(false)
  const [unknownBarcode, setUnknownBarcode] = useState<string | null>(null)
  const [showReparation, setShowReparation] = useState(false)
  const [showSortie, setShowSortie] = useState(false)
  const [showCheckout, setShowCheckout] = useState(false)
  const [showService, setShowService] = useState<ServicePOS | 'select' | null>(null)
  const [showFacture, setShowFacture] = useState(false)
  const [showCreditPaiement, setShowCreditPaiement] = useState(false)
  const [showClientAdvance, setShowClientAdvance] = useState(false)
  const [showLastTicket, setShowLastTicket] = useState(false)
  const [showRetour, setShowRetour] = useState(false)
  const [showProductBrowse, setShowProductBrowse] = useState(false)
  const [showSavedPaniers, setShowSavedPaniers] = useState(false)
  const [showDemandeClient, setShowDemandeClient] = useState(false)
  const [savedPanierCount, setSavedPanierCount] = useState(() => listSavedPaniers().length)
  const [cartDraftReady, setCartDraftReady] = useState(false)
  const [availableSerials, setAvailableSerials] = useState<string[]>([])
  const [selectedSerials, setSelectedSerials] = useState<string[]>([])
  const [sessionClientForm, setSessionClientForm] = useState<ClientFormValue>(
    () => (sessionClient ? clientFromRecord(sessionClient) : emptyClientForm()),
  )
  const [lastVente, setLastVente] = useState<{ vente: Vente; items: CartItem[] } | null>(null)
  const {game,setGame}=useGame()
  const [invite,setInvite]=useState<Vente | null>(null)
  const [notification, setNotification] = useState<{ msg: string; type: 'success' | 'error' } | null>(null)

  const scanRef = useRef<HTMLInputElement>(null)
  const firstCharTimeRef = useRef<number>(0)
  const liveSearchTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const autoSubmitTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const searchVersion = useRef(0)
  const fuseRef = useRef<Fuse<Produit> | null>(null)
  const [scanFocused, setScanFocused] = useState(false)

  // SCANNER_SPEED_MS: max total ms for a full barcode scan (USB scanners: 30–80ms)
  const SCANNER_SPEED_MS = 200

  const refocusScanner = useCallback(() => {
    setTimeout(() => {
      // Only steal focus back to scanner if no other input is currently focused
      const ae = document.activeElement
      const otherFocused = ae instanceof HTMLInputElement || ae instanceof HTMLTextAreaElement || ae instanceof HTMLSelectElement
      if (!otherFocused) scanRef.current?.focus()
    }, 100)
  }, [])

  useEffect(() => {
    refocusScanner()
  }, [scannedProduct])

  // Load all products on mount and build Fuse index for instant text search
  useEffect(() => {
    api.produitsList({}).then(prods => {
      const list = (prods as Produit[]) || []
      fuseRef.current = new Fuse(list, {
        keys: ['nom', 'reference', 'code_barre', 'categorie', 'fournisseur'],
        threshold: 0.35,
        minMatchCharLength: 2,
        ignoreLocation: true,
      })
    }).catch(err => console.error('[POS] Failed to load product index:', err))
  }, [])

  // Keyboard shortcuts
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (showShiftModal || invite) return
      if (e.key === 'F2') { e.preventDefault(); scanRef.current?.focus() }
      if (e.key === 'F3') { e.preventDefault(); setShowService('select') }
      if (e.key === 'F4') { e.preventDefault(); setShowReparation(true) }
      if (e.key === 'F5') { e.preventDefault(); setShowSortie(true) }
      if (e.key === 'F7') { e.preventDefault(); setShowCreditPaiement(true) }
      if (e.key === 'F8') { e.preventDefault(); if (items.length > 0) setShowCheckout(true) }
      if (e.key === 'F9') { e.preventDefault(); setShowRetour(true) }
      if (e.key === 'F10') { e.preventDefault(); window.dispatchEvent(new CustomEvent('smlpos:openFermeture')) }
      if (e.ctrlKey && e.key === 'p') { e.preventDefault(); if (lastVente) setShowLastTicket(true) }
      if (e.key === 'Escape') { e.preventDefault(); setScannedProduct(null); setScanInput('') }
      if (e.ctrlKey && e.key === 'z') {
        e.preventDefault()
        if (items.length > 0) removeItem(items.length - 1)
      }

      // Global auto-scan: redirect printable chars to scanner when no modal open,
      // scan not focused, AND no other input/textarea/select is focused
      const noModalOpen = !showCheckout && !showReparation && !showDemandeClient && !showSortie && !showService && !showFacture && !showCreditPaiement && !showClientAdvance && !showLastTicket && !unknownBarcode && !showRetour
      const ae = document.activeElement
      const otherInputFocused = ae instanceof HTMLInputElement || ae instanceof HTMLTextAreaElement || ae instanceof HTMLSelectElement
      const scanInputFocused = ae === scanRef.current
      if (noModalOpen && !scanInputFocused && !otherInputFocused && !e.ctrlKey && !e.altKey && !e.metaKey && e.key.length === 1) {
        e.preventDefault()
        scanRef.current?.focus()
        setScanInput(prev => {
          if (prev.length === 0) firstCharTimeRef.current = Date.now()
          return prev + e.key
        })
      }
    }
    window.addEventListener('keydown', handler)
    return () => window.removeEventListener('keydown', handler)
  }, [items, lastVente, showCheckout, showReparation, showDemandeClient, showSortie, showService, showFacture, showCreditPaiement, showClientAdvance, showLastTicket, unknownBarcode, showRetour, scanFocused, showShiftModal, invite])

  const showNotif = (msg: string, type: 'success' | 'error' = 'success') => {
    setNotification({ msg, type })
    setTimeout(() => setNotification(null), 2500)
  }

  useEffect(() => {
    void syncSavedPaniers()
      .then(paniers => setSavedPanierCount(paniers.length))
      .catch(error => {
        console.error('[POS] Saved cart recovery failed:', error)
        showNotif('Protection des paniers indisponible — panier actuel conservé', 'error')
      })
  }, [])

  useEffect(() => {
    void loadActiveCartDraft()
      .then(draft => {
        if (!draft?.items?.length || useCartStore.getState().items.length) return
        loadCart(draft.items, draft.remiseTotale)
        setRemiseTotaleInput(draft.remiseTotale > 0 ? String(draft.remiseTotale) : '')
        if (draft.clientForm) {
          setSessionClientForm(draft.clientForm)
          setSessionClient(draft.clientForm.clientId ? {
            id: draft.clientForm.clientId,
            nom: draft.clientForm.nom,
            telephone: draft.clientForm.tel,
            adresse: draft.clientForm.adresse,
            matricule_fiscal: draft.clientForm.matricule,
            solde_credit: 0,
            created_at: new Date().toISOString(),
          } : null)
        }
        showNotif('Panier actif récupéré après le redémarrage')
      })
      .catch(error => console.error('[POS] Active cart recovery failed:', error))
      .finally(() => setCartDraftReady(true))
  }, [])

  useEffect(() => {
    if (!cartDraftReady) return
    const timer = window.setTimeout(() => {
      void saveActiveCartDraft({
        items,
        remiseTotale,
        clientForm: sessionClientForm,
        shiftId: currentShift?.id,
      }).catch(error => console.error('[POS] Active cart checkpoint failed:', error))
    }, 250)
    return () => window.clearTimeout(timer)
  }, [cartDraftReady, items, remiseTotale, sessionClientForm, currentShift?.id])

  useEffect(() => {
    if (!scannedProduct || !productTracksSerial(scannedProduct)) {
      setAvailableSerials([])
      setSelectedSerials([])
      return
    }
    void loadAvailableSerials(scannedProduct, items).then(sns => {
      setAvailableSerials(sns)
      setSelectedSerials(prev => {
        const kept = prev.filter(sn => sns.includes(sn))
        if (kept.length) return kept.slice(0, qty)
        if (sns.length === 1 && qty === 1) return [sns[0]]
        return []
      })
    })
  }, [scannedProduct, items, qty])

  useEffect(() => {
    setSelectedSerials(prev => prev.slice(0, qty))
  }, [qty])

  const toggleSerialPick = (sn: string) => {
    setSelectedSerials(prev => {
      if (prev.includes(sn)) return prev.filter(s => s !== sn)
      if (prev.length >= qty) return prev
      return [...prev, sn]
    })
  }

  const pushProductToCart = (product: Produit, quantity: number, remisePct: number, serials: string[]) => {
    const unitTotal = product.prix_vente * (1 - remisePct / 100)
    if (serials.length > 1 && quantity === serials.length) {
      for (const sn of serials) {
        addItem({
          produit_id: product.id,
          designation: product.nom,
          quantite: 1,
          prix_unitaire: product.prix_vente,
          remise_pct: remisePct,
          total_ligne: unitTotal,
          type_produit: product.type,
          tva_taux: product.tva_taux ?? 0,
          numero_serie: sn,
        })
      }
      showNotif(`${product.nom} ×${serials.length} ajouté(s) au panier`)
    } else {
      addItem({
        produit_id: product.id,
        designation: product.nom,
        quantite: quantity,
        prix_unitaire: product.prix_vente,
        remise_pct: remisePct,
        total_ligne: unitTotal * quantity,
        type_produit: product.type,
        tva_taux: product.tva_taux ?? 0,
        numero_serie: serials.length ? serials.join(', ') : undefined,
      })
      showNotif(`${product.nom} ajouté au panier`)
    }
    setScannedProduct(null)
    setSelectedSerials([])
    setAvailableSerials([])
    setScanInput('')
    setRemise(0)
    refocusScanner()
  }

  const handleScanSubmit = async (code: string, fromScanner = false) => {
    // Cancel any pending auto-submit to avoid double-fire
    if (autoSubmitTimer.current) { clearTimeout(autoSubmitTimer.current); autoSubmitTimer.current = null }
    if (!code.trim()) return
    const trimmed = code.trim()
    setScanInput('')
    setShowSearch(false)
    firstCharTimeRef.current = 0

    // STEP 1 — Services POS (13-char barcodes)
    const service = await loadData('Recherche service', () => api.servicesPosFind(trimmed) as Promise<ServicePOS | null>, { silent: true })
    if (service) {
      setShowService(service)
      return
    }

    // STEP 2 — Product by barcode
    const product = await loadData('Recherche produit', () => api.produitsFindByBarcode(trimmed) as Promise<Produit | null>, { silent: true })
    if (product) {
      if (fromScanner && !productTracksSerial(product)) {
        if (product.type === 'F' && saleStock(product) <= 0) {
          showNotif(`Stock épuisé — ${product.nom} ne peut pas être ajouté`, 'error')
          return
        }
        const alreadyInCart = items.some(i => i.produit_id === product.id && !i.numero_serie)
        const currentQty = items.find(i => i.produit_id === product.id && !i.numero_serie)?.quantite ?? 0
        addItem({
          produit_id: product.id,
          designation: product.nom,
          quantite: 1,
          prix_unitaire: product.prix_vente,
          remise_pct: 0,
          total_ligne: product.prix_vente,
          type_produit: product.type,
          tva_taux: product.tva_taux ?? 0,
        })
        if (alreadyInCart) {
          showNotif(`+1 × ${product.nom}  ×${currentQty + 1}`)
        } else {
          showNotif(`✓ ${product.nom} — ${formatPrice(product.prix_vente)}`)
        }
        refocusScanner()
        return
      }
      if (fromScanner && productTracksSerial(product)) {
        if (product.type === 'F' && saleStock(product) <= 0) {
          showNotif(`Stock épuisé — ${product.nom} ne peut pas être ajouté`, 'error')
          return
        }
        showNotif(`Confirmer le S/N — ${product.nom}`, 'success')
      }
      setScannedProduct(product)
      setQty(1)
      setRemise(0)
      return
    }

    // STEP 3 — Text search
    const results = await loadData('Recherche produits', () => api.produitsList({ search: trimmed }) as Promise<Produit[]>, { silent: true }) ?? []
    if (results.length === 1) {
      if (fromScanner && !productTracksSerial(results[0])) {
        if (results[0].type === 'F' && saleStock(results[0]) <= 0) {
          showNotif(`Stock épuisé — ${results[0].nom} ne peut pas être ajouté`, 'error')
          return
        }
        const alreadyInCart = items.some(i => i.produit_id === results[0].id && !i.numero_serie)
        const currentQty = items.find(i => i.produit_id === results[0].id && !i.numero_serie)?.quantite ?? 0
        addItem({
          produit_id: results[0].id,
          designation: results[0].nom,
          quantite: 1,
          prix_unitaire: results[0].prix_vente,
          remise_pct: 0,
          total_ligne: results[0].prix_vente,
          type_produit: results[0].type,
          tva_taux: results[0].tva_taux ?? 0,
        })
        if (alreadyInCart) {
          showNotif(`+1 × ${results[0].nom}  ×${currentQty + 1}`)
        } else {
          showNotif(`✓ ${results[0].nom} — ${formatPrice(results[0].prix_vente)}`)
        }
        refocusScanner()
        return
      }
      setScannedProduct(results[0])
      setQty(1)
      setRemise(0)
      return
    }
    if (results.length > 1) {
      setSearchResults(results)
      setShowSearch(true)
      return
    }

    // STEP 4 — Unknown barcode
    if (/^\d{8,}$/.test(trimmed)) {
      setUnknownBarcode(trimmed)
    } else if (trimmed.length > 0) {
      showNotif(`Aucun produit trouvé pour "${trimmed}"`, 'error')
    }
  }

  const handleAddToCart = () => {
    if (!scannedProduct) return
    if (scannedProduct.type === 'F' && saleStock(scannedProduct) <= 0) {
      showNotif(`Stock épuisé — ${scannedProduct.nom} ne peut pas être ajouté`, 'error')
      return
    }
    const effectivePct = scannedProduct.prix_vente > 0
      ? Math.min(100, (remise / scannedProduct.prix_vente) * 100)
      : 0
    const needsSerial = productTracksSerial(scannedProduct)
    if (needsSerial) {
      if (!availableSerials.length) {
        showNotif(`Aucun S/N disponible pour ${scannedProduct.nom}`, 'error')
        return
      }
      if (selectedSerials.length !== qty) {
        showNotif(`Sélectionnez ${qty} numéro(s) de série`, 'error')
        return
      }
    }
    pushProductToCart(scannedProduct, qty, effectivePct, needsSerial ? selectedSerials : [])
  }

  const handleServiceConfirm = (service: ServicePOS, montantFrais: number, note: string) => {
    addItem({
      designation: note.trim() ? `${service.nom} — ${note.trim()}` : service.nom,
      quantite: 1,
      prix_unitaire: montantFrais,
      remise_pct: 0,
      total_ligne: montantFrais,
      type_produit: 'NF',
      is_service: true,
      tva_taux: 0,
    })
    showNotif(`Service ${service.nom} — ${formatPrice(montantFrais)}`)
    setShowService(null)
    refocusScanner()
  }

  const handleCheckoutSuccess = async (vente?: Vente, cartItems?: CartItem[]) => {
    showNotif('Vente enregistrée avec succès !')
    if (vente && cartItems) setLastVente({ vente, items: cartItems })
    if (vente && vente.type_vente !== 'DEVIS' && game?.accepting && Date.now()<game.deadline) setInvite(vente)
    setShowCheckout(false)
    try {
      await window.api.posCartDraftClear()
    } catch (error) {
      console.error('[POS] Could not clear completed cart checkpoint:', error)
    }
    clearCart()
    refocusScanner()
  }

  const hasItemsF = items.some(i => i.type_produit === 'F' && !i.is_service)
  const cartTotal = total()
  const cartSousTotal = sousTotal()
  const cartRemises = totalRemises()
  const effectiveTotal = Math.max(0, cartTotal - remiseTotale)
  const totalAllRemises = cartRemises + remiseTotale

  const handleRemiseTotaleChange = (val: string) => {
    setRemiseTotaleInput(val)
    const num = parseFloat(val.replace(',', '.')) || 0
    setRemiseTotale(Math.min(cartTotal, num))
  }

  const refreshSavedPanierCount = () => setSavedPanierCount(listSavedPaniers().length)

  const handleSavePanier = async () => {
    if (!items.length) return
    try {
      const saved = await savePanierHold({
        items,
        remiseTotale,
        clientForm: sessionClientForm,
        shiftId: currentShift?.id,
      })
      await window.api.posCartDraftClear()
      clearCart()
      setRemiseTotaleInput('')
      setRemiseTotale(0)
      refreshSavedPanierCount()
      showNotif(`Panier protégé — ${saved.label}`)
      refocusScanner()
    } catch (error) {
      console.error('[POS] Durable cart save failed:', error)
      showNotif('Sauvegarde impossible — le panier actuel n’a pas été vidé', 'error')
    }
  }

  const handleRestorePanier = async (panier: SavedPanier) => {
    if (items.length > 0 && !window.confirm('Remplacer le panier actuel par le panier en attente ?')) return
    loadCart(panier.items, panier.remiseTotale)
    if (panier.clientForm) {
      setSessionClientForm(panier.clientForm)
      setSessionClient(panier.clientForm.clientId ? {
        id: panier.clientForm.clientId,
        nom: panier.clientForm.nom,
        telephone: panier.clientForm.tel,
        adresse: panier.clientForm.adresse,
        matricule_fiscal: panier.clientForm.matricule,
        solde_credit: sessionClient?.id === panier.clientForm.clientId ? sessionClient.solde_credit : 0,
        created_at: sessionClient?.created_at ?? new Date().toISOString(),
      } : null)
    }
    setRemiseTotaleInput(panier.remiseTotale > 0 ? String(panier.remiseTotale) : '')
    try {
      await deleteSavedPanier(panier.id)
      refreshSavedPanierCount()
    } catch (error) {
      console.error('[POS] Saved cart delete failed after restore:', error)
      showNotif('Panier repris, mais sa copie protégée reste disponible', 'error')
    }
    setShowSavedPaniers(false)
    if (listSavedPaniers().every(p => p.id !== panier.id)) showNotif(`Panier repris — ${panier.label}`)
    refocusScanner()
  }

  return (
    <div className="h-full flex overflow-hidden">
      {/* Left panel */}
      <div className="flex-1 p-4 flex flex-col gap-4 overflow-y-auto">
        {notification && (
          <div className={cn(
            'flex items-center gap-2 px-4 py-2.5 rounded-lg text-sm font-medium animate-slide-in',
            notification.type === 'success' ? 'bg-green-50 text-green-800 border border-green-200' : 'bg-red-50 text-red-800 border border-red-200'
          )}>
            {notification.type === 'success' ? <CheckCircle size={15} /> : <AlertCircle size={15} />}
            {notification.msg}
          </div>
        )}

        {/* Scanner */}
        <div className={cn(
          'rounded-xl border p-4 shadow-card transition-all',
          scanFocused ? 'bg-accent-50 border-accent-400' : 'bg-white border-border'
        )}>
          <div className="flex items-center justify-between mb-2">
            <label className="text-xs font-semibold text-text-secondary uppercase tracking-wider">
              Scanner / Code-barres
            </label>
            {scanFocused && (
              <span className="flex items-center gap-1 text-xs font-bold text-accent-600 animate-pulse">
                <ScanLine size={13} /> SCAN ACTIF
              </span>
            )}
          </div>
          <div className="flex gap-2">
            <div className={cn(
              'flex-1 flex items-center gap-2 rounded-lg px-3 py-2.5 border transition-colors',
              scanFocused ? 'bg-white border-accent-500' : 'bg-muted border-border'
            )}>
              <Search size={16} className="text-text-muted flex-shrink-0" />
              <input
                ref={scanRef}
                type="text"
                value={scanInput}
                onChange={e => {
                  const val = e.target.value
                  // Track start time when first character arrives
                  if (val.length === 1 && scanInput.length === 0) {
                    firstCharTimeRef.current = Date.now()
                  }
                  setScanInput(val)

                  // Clear all pending timers
                  if (liveSearchTimer.current) clearTimeout(liveSearchTimer.current)
                  if (autoSubmitTimer.current) clearTimeout(autoSubmitTimer.current)

                  if (/^\d+$/.test(val)) {
                    // Barcode mode: hide text search dropdown
                    setShowSearch(false)
                    setSearchResults([])
                    // Auto-submit after 120ms pause (scanner sends chars fast then stops)
                    if (val.length >= 6) {
                      autoSubmitTimer.current = setTimeout(() => {
                        autoSubmitTimer.current = null
                        handleScanSubmit(val, true)
                      }, 120)
                    }
                  } else if (val.length >= 2) {
                    // Fuse.js instant in-memory search (no IPC round-trip, no debounce needed)
                    if (fuseRef.current) {
                      const hits = fuseRef.current.search(val, { limit: 10 }).map(r => r.item)
                      if (hits.length > 0) {
                        setSearchResults(hits)
                        setShowSearch(true)
                      } else {
                        setSearchResults([])
                        setShowSearch(false)
                      }
                    } else {
                      // Fuse not ready yet — fall back to IPC with stale guard
                      const version = ++searchVersion.current
                      liveSearchTimer.current = setTimeout(async () => {
                        const results = await loadData('Recherche produits', () => api.produitsList({ search: val }) as Promise<Produit[]>, { silent: true })
                        if (searchVersion.current !== version) return
                        if (results && results.length > 0) { setSearchResults(results.slice(0, 10)); setShowSearch(true) }
                        else { setSearchResults([]); setShowSearch(false) }
                      }, 220)
                    }
                  } else {
                    setShowSearch(false)
                    setSearchResults([])
                  }
                }}
                onKeyDown={e => {
                  if (e.key === 'Enter') {
                    const elapsed = Date.now() - firstCharTimeRef.current
                    // Auto-add if: pure numeric barcode, or chars arrived very fast (USB scanner)
                    const isBarcode = /^\d{6,}$/.test(scanInput)
                    const fromScanner = isBarcode || (scanInput.length >= 6 && elapsed < SCANNER_SPEED_MS && elapsed > 0)
                    handleScanSubmit(scanInput, fromScanner)
                  }
                }}
                onFocus={() => setScanFocused(true)}
                onBlur={() => setScanFocused(false)}
                className="flex-1 bg-transparent outline-none text-sm"
                placeholder="Scanner code-barres ou saisir nom/référence..."
                autoFocus
              />
            </div>
            <button
              onClick={() => {
                // Auto-add for pure numeric barcodes; show panel for name searches
                const isBarcode = /^\d{6,}$/.test(scanInput)
                handleScanSubmit(scanInput, isBarcode)
              }}
              className="px-4 bg-accent-500 hover:bg-accent-600 text-text-primary font-semibold rounded-lg transition-colors text-sm"
            >
              OK
            </button>
          </div>

          <button
            onClick={() => setShowProductBrowse(true)}
            className="mt-2 w-full flex items-center justify-center gap-2 px-3 py-2 rounded-lg border border-dashed border-border hover:border-accent-400 hover:bg-accent-50 text-text-secondary hover:text-text-primary text-xs font-semibold transition-colors"
          >
            <ShoppingBag size={13} /> Parcourir produits
          </button>

          {showSearch && searchResults.length > 0 && (
            <div className="mt-2 border border-border rounded-lg overflow-hidden">
              {searchResults.slice(0, 8).map(p => (
                <button
                  key={p.id}
                  onClick={() => { setScannedProduct(p); setQty(1); setRemise(0); setShowSearch(false); setScanInput('') }}
                  className="w-full flex items-center gap-3 px-3 py-2.5 hover:bg-muted text-left transition-colors border-b border-border last:border-0"
                >
                  <span className={p.type === 'F' ? 'badge-F' : 'badge-NF'}>{p.type}</span>
                  <span className="flex-1 text-sm font-medium">{p.nom}</span>
                  <span className="text-sm font-price text-text-secondary">{formatPrice(p.prix_vente)}</span>
                  <span className="text-xs text-text-muted">Stock dispo: {saleStock(p)}{saleStock(p)!==p.stock_actuel?` / ${p.stock_actuel}`:''}</span>
                </button>
              ))}
            </div>
          )}
        </div>

        {game?.enabled && <GameCard game={game}/>}
        {/* Product detail */}
        {scannedProduct && (
          <div className="bg-white rounded-xl border-2 border-accent-400 p-4 shadow-card animate-slide-in">
            <div className="flex items-start justify-between mb-3">
              <div>
                <div className="flex items-center gap-2 mb-1">
                  <span className={scannedProduct.type === 'F' ? 'badge-F' : 'badge-NF'}>{scannedProduct.type}</span>
                  <span className="text-xs text-text-muted">Réf: {scannedProduct.reference}</span>
                </div>
                <h3 className="font-bold text-text-primary text-base">{scannedProduct.nom}</h3>
                {scannedProduct.categorie && <span className="text-xs text-text-muted">{scannedProduct.categorie}</span>}
              </div>
              <div className="text-right">
                <div className="text-lg font-bold font-price text-text-primary">{formatPrice(scannedProduct.prix_vente)}</div>
                {saleStock(scannedProduct) <= scannedProduct.stock_minimum && (
                  <div className="flex items-center gap-1 text-xs text-warning">
                    <AlertCircle size={11} /> Stock disponible: {saleStock(scannedProduct)}
                  </div>
                )}
              </div>
            </div>

            <div className="grid grid-cols-2 gap-4">
              <div>
                <label className="block text-xs font-semibold text-text-secondary mb-1.5">Quantité</label>
                <div className="flex items-center gap-2">
                  <button onClick={() => setQty(Math.max(1, qty - 1))} className="w-8 h-8 rounded-lg bg-muted hover:bg-border flex items-center justify-center transition-colors"><Minus size={14} /></button>
                  <input
                    type="text"
                    inputMode="numeric"
                    value={qty}
                    onChange={e => {
                      const cleaned = e.target.value.replace(/[^0-9]/g, '')
                      setQty(Math.max(1, parseInt(cleaned) || 1))
                    }}
                    onKeyDown={e => { if (e.key === 'Enter') handleAddToCart() }}
                    className="w-16 text-center border border-border rounded-lg py-1.5 font-price font-semibold"
                  />
                  <button onClick={() => setQty(qty + 1)} className="w-8 h-8 rounded-lg bg-muted hover:bg-border flex items-center justify-center transition-colors"><Plus size={14} /></button>
                </div>
              </div>
              <div>
                <label className="block text-xs font-semibold text-text-secondary mb-1.5">Remise unitaire (DT)</label>
                <div className="flex items-center gap-2">
                  <input
                    type="text"
                    inputMode="decimal"
                    value={remise}
                    onChange={e => {
                      const val = e.target.value.replace(/[^0-9.,]/g, '')
                      const v = parseFloat(val.replace(',', '.')) || 0
                      setRemise(Math.min(scannedProduct?.prix_vente ?? 0, Math.max(0, v)))
                    }}
                    onKeyDown={e => { if (e.key === 'Enter') handleAddToCart() }}
                    className="w-20 text-center border border-border rounded-lg py-1.5 font-price font-semibold"
                    min={0} step={0.001}
                  />
                  <span className="text-text-secondary text-sm font-medium">DT</span>
                </div>
              </div>
            </div>

            {scannedProduct && productTracksSerial(scannedProduct) && (
              <div className="mt-3 pt-3 border-t border-border">
                <label className="block text-xs font-semibold text-text-secondary mb-2">
                  Numéro(s) de série * <span className="text-text-muted">({selectedSerials.length}/{qty})</span>
                </label>
                {availableSerials.length === 0 ? (
                  <p className="text-xs text-red-600 bg-red-50 border border-red-200 rounded-lg px-3 py-2">
                    Aucun S/N disponible — vérifiez l&apos;inventaire.
                  </p>
                ) : (
                  <div className="flex flex-wrap gap-1.5 max-h-28 overflow-y-auto">
                    {availableSerials.map(sn => {
                      const checked = selectedSerials.includes(sn)
                      return (
                        <button
                          key={sn}
                          type="button"
                          onClick={() => toggleSerialPick(sn)}
                          className={cn(
                            'text-[10px] px-2 py-1 rounded-lg border font-mono transition-colors',
                            checked ? 'bg-accent-100 border-accent-500 text-text-primary' : 'bg-muted border-border hover:bg-border',
                          )}
                        >
                          {sn}
                        </button>
                      )
                    })}
                  </div>
                )}
              </div>
            )}

            <div className="flex items-center justify-between mt-3 pt-3 border-t border-border">
              <span className="text-sm text-text-secondary font-medium">Prix final :</span>
              <span className="text-lg font-bold font-price text-text-primary">
                {formatPrice(Math.max(0, scannedProduct.prix_vente - remise) * qty)}
              </span>
            </div>

            <button
              onClick={handleAddToCart}
              disabled={!!scannedProduct && productTracksSerial(scannedProduct) && selectedSerials.length !== qty}
              className="w-full mt-3 flex items-center justify-center gap-2 bg-accent-500 hover:bg-accent-600 disabled:bg-gray-200 disabled:text-gray-400 text-text-primary font-bold py-2.5 rounded-xl transition-colors"
            >
              <Plus size={16} />
              Ajouter au Panier
            </button>
          </div>
        )}

        {/* Action buttons */}
        <div className="grid grid-cols-2 gap-2 mt-auto">
          <button onClick={() => setShowService('select')} className="flex items-center justify-center gap-2 bg-blue-50 hover:bg-blue-100 border border-blue-200 text-blue-800 py-3 rounded-xl font-semibold transition-colors text-sm">
            <Zap size={15} />Service (F3)
          </button>
          <button onClick={() => setShowReparation(true)} className="flex items-center justify-center gap-2 bg-white hover:bg-muted border border-border text-text-primary py-3 rounded-xl font-semibold transition-colors text-sm">
            <Wrench size={15} />Réparation (F4)
          </button>
          <button onClick={() => setShowDemandeClient(true)} className="col-span-2 justify-self-center w-4/5 flex items-center justify-center gap-2 bg-amber-50 hover:bg-amber-100 border-2 border-amber-300 text-amber-900 py-3 rounded-xl font-bold transition-colors text-sm">
            <ClipboardList size={16} /> Demande client / Rappels
          </button>
          <button onClick={() => setShowSortie(true)} className="flex items-center justify-center gap-2 bg-white hover:bg-muted border border-border text-text-primary py-3 rounded-xl font-semibold transition-colors text-sm">
            <ArrowDownCircle size={15} />Sortie Caisse (F5)
          </button>
          <button onClick={() => setShowCreditPaiement(true)} className="flex items-center justify-center gap-2 bg-green-50 hover:bg-green-100 border border-green-300 text-green-800 py-2.5 rounded-xl font-semibold transition-colors text-sm">
            <CreditCard size={15} />Crédit Client (F7)
          </button>
          <button onClick={() => setShowClientAdvance(true)} className="flex items-center justify-center gap-2 bg-violet-50 hover:bg-violet-100 border border-violet-300 text-violet-800 py-2.5 rounded-xl font-semibold transition-colors text-sm">
            <DollarSign size={15} />Avance client
          </button>
          <button onClick={() => setShowRetour(true)} className="flex items-center justify-center gap-2 bg-red-50 hover:bg-red-100 border border-red-300 text-red-800 py-2.5 rounded-xl font-semibold transition-colors text-sm">
            <RotateCcw size={15} />Retour (F9)
          </button>
        </div>

        <div className="text-xs text-text-muted text-center flex flex-wrap gap-x-3 gap-y-1 justify-center">
          {['F2 Scanner','F3 Service','F4 Répar.','F5 Sortie','F7 Crédit','F8 Encaiss.','F9 Retour','F10 Clôture','Ctrl+P Ticket','Ctrl+Z Annuler'].map(s => (
            <span key={s}>{s}</span>
          ))}
        </div>
      </div>

      {/* Right panel - Cart */}
      <div className="w-80 bg-white border-l border-border flex flex-col">
        <div className="px-4 py-3 border-b border-border space-y-2">
          <h2 className="font-bold text-sm text-text-primary flex items-center gap-2">
            <ShoppingBag size={15} />
            Panier Actuel
            {items.length > 0 && (
              <span className="ml-auto bg-accent-500 text-text-primary text-xs font-bold w-5 h-5 rounded-full flex items-center justify-center">
                {items.length}
              </span>
            )}
          </h2>
          <ClientPicker
            compact
            value={sessionClientForm}
            onChange={v => {
              setSessionClientForm(v)
              setSessionClient(v.clientId ? {
                id: v.clientId,
                nom: v.nom,
                telephone: v.tel,
                adresse: v.adresse,
                matricule_fiscal: v.matricule,
                solde_credit: sessionClient?.id === v.clientId ? sessionClient.solde_credit : 0,
                created_at: sessionClient?.created_at ?? new Date().toISOString(),
              } : null)
            }}
          />
        </div>

        <div className="flex-1 overflow-y-auto px-3 py-2">
          {items.length === 0 ? (
            <div className="flex flex-col items-center justify-center h-full text-text-muted gap-3">
              <ShoppingBag size={32} className="mb-2 opacity-30" />
              <p className="text-sm">Panier vide</p>
              {savedPanierCount > 0 && (
                <button
                  onClick={() => setShowSavedPaniers(true)}
                  className="mt-1 bg-amber-50 hover:bg-amber-100 border border-amber-300 text-amber-900 font-semibold px-4 py-2 rounded-xl transition-colors flex items-center justify-center gap-2 text-sm"
                >
                  <Clock size={14} /> Paniers en attente ({savedPanierCount})
                </button>
              )}
            </div>
          ) : (
            <div className="space-y-2">
              {items.map((item, idx) => (
                <div key={idx} className={cn('flex items-start gap-2 p-2.5 rounded-lg group', item.is_service ? 'bg-blue-50' : 'bg-muted')}>
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-1.5 mb-0.5">
                      {item.avance_dossier_id
                        ? <span className="rounded bg-violet-100 px-1.5 py-0.5 text-[10px] font-bold text-violet-800 border border-violet-200">PRODUIT AVEC AVANCE</span>
                        : item.is_service
                        ? <span className="text-xs px-1.5 py-0.5 rounded bg-blue-100 text-blue-800 font-semibold border border-blue-200">SVC</span>
                        : <span className={item.type_produit === 'F' ? 'badge-F' : 'badge-NF'}>{item.type_produit}</span>
                      }
                    </div>
                    <p className="text-xs font-medium truncate">{item.designation}</p>
                    {item.numero_serie && (
                      <p className="text-[10px] font-mono text-accent-700 truncate">S/N: {item.numero_serie}</p>
                    )}
                    <div className="flex items-center gap-2 mt-1">
                      <button onClick={() => { const nq = item.quantite - 1; if (nq <= 0) removeItem(idx); else if (!item.numero_serie) updateItem(idx, { quantite: nq }); else removeItem(idx) }} className="w-5 h-5 rounded bg-white flex items-center justify-center hover:bg-border text-xs">-</button>
                      <span className="font-price text-xs font-semibold">{item.quantite}</span>
                      {!item.numero_serie && (
                        <button onClick={() => updateItem(idx, { quantite: item.quantite + 1 })} className="w-5 h-5 rounded bg-white flex items-center justify-center hover:bg-border text-xs">+</button>
                      )}
                      <div className="ml-1 flex items-center gap-1 rounded-md border border-red-200 bg-white px-1.5 py-0.5" title="Remise unitaire en dinars">
                        <Tag size={10} className="text-red-500" />
                        <input
                          aria-label={`Remise en dinars ${item.designation}`}
                          inputMode="decimal"
                          value={item.remise_pct > 0 ? Number((item.prix_unitaire * item.remise_pct / 100).toFixed(3)) : ''}
                          onClick={e => e.stopPropagation()}
                          onChange={e => {
                            const discountDt = Math.min(item.prix_unitaire, Math.max(0, Number(e.target.value.replace(',', '.')) || 0))
                            updateItem(idx, { remise_pct: item.prix_unitaire > 0 ? discountDt / item.prix_unitaire * 100 : 0 })
                          }}
                          className="w-12 bg-transparent text-right text-[11px] font-semibold text-red-600 outline-none"
                          placeholder="0"
                        />
                        <span className="text-[10px] font-semibold text-red-500">DT</span>
                      </div>
                    </div>
                  </div>
                  <div className="flex flex-col items-end gap-1">
                    <span className="font-price text-xs font-bold">{formatPrice(item.total_ligne)}</span>
                    <button onClick={() => removeItem(idx)} className="opacity-0 group-hover:opacity-100 text-danger hover:text-red-700 transition-all">
                      <Trash2 size={12} />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        {items.length > 0 && (
          <div className="border-t border-border p-4">
            {cartSousTotal > cartTotal && (
              <div className="flex justify-between text-sm text-text-secondary mb-1">
                <span>Sous-total</span><span className="font-price">{formatPrice(cartSousTotal)}</span>
              </div>
            )}
            {cartRemises > 0 && (
              <div className="flex justify-between text-sm text-danger mb-1">
                <span>Remises article</span><span className="font-price">-{formatPrice(cartRemises)}</span>
              </div>
            )}
            {/* Remise totale sur panier */}
            <div className="flex items-center gap-2 mb-2">
              <Tag size={11} className="text-text-muted flex-shrink-0" />
              <span className="text-xs text-text-secondary flex-1">Remise panier</span>
              <input
                type="text"
                inputMode="decimal"
                value={remiseTotaleInput}
                onChange={e => handleRemiseTotaleChange(e.target.value.replace(/[^0-9.,]/g, ''))}
                className="w-16 border border-border rounded px-2 py-0.5 text-xs font-price text-center outline-none focus:border-accent-500"
                placeholder="0"
              />
              <span className="text-[10px] font-bold text-text-secondary">DT</span>
            </div>
            {remiseTotale > 0 && (
              <div className="flex justify-between text-sm text-danger mb-1">
                <span>Remise panier</span><span className="font-price">-{formatPrice(remiseTotale)}</span>
              </div>
            )}
            <div className="flex justify-between font-bold text-base mb-4">
              <span>Total TTC</span>
              <span className="font-price text-lg">{formatPrice(effectiveTotal)}</span>
            </div>

            <button onClick={() => setShowCheckout(true)} className="w-full bg-accent-500 hover:bg-accent-600 text-text-primary font-bold py-3 rounded-xl mb-2 transition-colors flex items-center justify-center gap-2">
              <ShoppingBag size={16} />Encaisser (F8)
            </button>
            <button
              onClick={handleSavePanier}
              className="w-full bg-blue-50 hover:bg-blue-100 border border-blue-200 text-blue-800 font-semibold py-2.5 rounded-xl mb-2 transition-colors flex items-center justify-center gap-2 text-sm"
            >
              <Save size={14} />Mettre en attente
            </button>
            {savedPanierCount > 0 && (
              <button
                onClick={() => setShowSavedPaniers(true)}
                className="w-full bg-amber-50 hover:bg-amber-100 border border-amber-300 text-amber-900 font-semibold py-2 rounded-xl mb-2 transition-colors flex items-center justify-center gap-2 text-sm"
              >
                <Clock size={14} />Paniers en attente ({savedPanierCount})
              </button>
            )}
            <button onClick={clearCart} className="w-full bg-white hover:bg-red-50 border border-border hover:border-red-200 text-text-secondary hover:text-danger font-medium py-2 rounded-xl transition-colors flex items-center justify-center gap-2 text-sm">
              <Trash2 size={14} />Vider le panier
            </button>
          </div>
        )}

        <div className="px-4 pb-3">
          <button
            onClick={() => window.dispatchEvent(new CustomEvent('smlpos:openFermeture'))}
            className="w-full flex items-center justify-center gap-2 text-xs text-text-muted hover:text-danger py-2 rounded-lg hover:bg-red-50 transition-colors"
          >
            <LogOut size={12} />Clôturer shift (F10)
          </button>
        </div>
      </div>

      {/* Modals */}
      {unknownBarcode && (
        <UnknownBarcodeModal
          barcode={unknownBarcode}
          onClose={() => { setUnknownBarcode(null); refocusScanner() }}
          onProductCreated={p => { setScannedProduct(p); setUnknownBarcode(null) }}
          onFreeAdd={(designation, prix) => {
            addItem({ designation, quantite: 1, prix_unitaire: prix, remise_pct: 0, total_ligne: prix, type_produit: 'NF', is_libre: true, tva_taux: 0 })
            setUnknownBarcode(null)
            showNotif('Vente libre ajoutée')
            refocusScanner()
          }}
        />
      )}
      {showReparation && <ReparationModal onClose={() => { setShowReparation(false); refocusScanner() }} />}
      {showDemandeClient && <DemandeClientModal onClose={() => { setShowDemandeClient(false); refocusScanner() }} />}
      {showSortie && <SortieCaisseModal onClose={() => { setShowSortie(false); refocusScanner() }} />}
      {showCheckout && (
        <CheckoutModal
          items={items} total={effectiveTotal} sousTotal={cartSousTotal} totalRemises={totalAllRemises}
          initialClient={sessionClientForm}
          onClose={() => { setShowCheckout(false); refocusScanner() }}
          onSuccess={handleCheckoutSuccess}
        />
      )}
      {showService === 'select' && <ServiceSelectorModal onSelect={s => setShowService(s)} onClose={() => { setShowService(null); refocusScanner() }} />}
      {showService && showService !== 'select' && (
        <ServicePOSModal
          service={showService as ServicePOS}
          onClose={() => { setShowService(null); refocusScanner() }}
          onConfirm={handleServiceConfirm}
        />
      )}
      {showFacture && <FactureClientModal items={items} onClose={() => { setShowFacture(false); refocusScanner() }} />}
      {invite && <GameInvite sale={invite} close={updated=>{
        if(updated){setGame(updated);showNotif('Participation enregistrée · une chance par numéro')}
        setInvite(null)
        refocusScanner()
      }}/>}
      {showLastTicket && lastVente && (
        <TicketModal
          vente={lastVente.vente}
          items={lastVente.items}
          onClose={() => { setShowLastTicket(false); refocusScanner() }}
        />
      )}
      {showRetour && (
        <RetourModal
          currentShift={currentShift as { id?: string; operateur_nom?: string } | null}
          onClose={() => { setShowRetour(false); refocusScanner() }}
          onSuccess={(msg) => { showNotif(msg); setShowRetour(false); refocusScanner() }}
        />
      )}
      {showCreditPaiement && (
        <CreditClientPaiementModal
          currentShift={currentShift as { id?: string; operateur_nom?: string } | null}
          onClose={() => { setShowCreditPaiement(false); refocusScanner() }}
          onSuccess={(clientNom, montant) => {
            showNotif(`Paiement de ${formatPrice(montant)} encaissé — ${clientNom}`)
            setShowCreditPaiement(false)
            refocusScanner()
          }}
        />
      )}
      {showClientAdvance && (
        <ClientAdvanceModal
          currentShift={currentShift as { id?: string; operateur_nom?: string } | null}
          onClose={() => { setShowClientAdvance(false); refocusScanner() }}
          onSuccess={(clientNom, montant, invoiceNumber) => {
            showNotif(invoiceNumber ? `Avance soldée — facture ${invoiceNumber} créée sans double encaissement` : `Avance de ${formatPrice(montant)} enregistrée — ${clientNom}`)
            setShowClientAdvance(false)
            refocusScanner()
          }}
          onCheckoutAdvance={(client, items, dossierId) => {
            for (const item of items) addItem({
              produit_id: item.product.id,
              designation: item.product.nom,
              quantite: item.quantity,
              prix_unitaire: item.product.prix_vente,
              remise_pct: 0,
              total_ligne: item.product.prix_vente * item.quantity,
              type_produit: item.product.type,
              tva_taux: item.product.tva_taux ?? 0,
              numero_serie: item.serial || undefined,
              avance_dossier_id: dossierId,
            })
            const nextClient = { clientId: client.id, nom: client.nom, tel: client.telephone || '', adresse: client.adresse || '', matricule: '' }
            setSessionClientForm(nextClient)
            setSessionClient({ id: client.id, nom: client.nom, telephone: client.telephone, adresse: client.adresse, solde_credit: client.solde_credit || 0, created_at: new Date().toISOString() })
            setShowClientAdvance(false)
            setShowCheckout(true)
            showNotif(`Produit avec avance ajouté — solde à encaisser`)
          }}
        />
      )}
      {showProductBrowse && (
        <ProductBrowseModal
          onClose={() => { setShowProductBrowse(false); refocusScanner() }}
          onSelect={(p) => {
            setShowProductBrowse(false)
            setScannedProduct(p)
            setQty(1)
            setRemise(0)
          }}
        />
      )}
      {showSavedPaniers && (
        <SavedPaniersModal
          onClose={() => { setShowSavedPaniers(false); refocusScanner() }}
          onRestore={panier => void handleRestorePanier(panier)}
          onDelete={async id => {
            try {
              await deleteSavedPanier(id)
              refreshSavedPanierCount()
            } catch (error) {
              console.error('[POS] Saved cart delete failed:', error)
              showNotif('Suppression impossible — panier conservé', 'error')
            }
          }}
        />
      )}
    </div>
  )
}

function SavedPaniersModal({
  onClose,
  onRestore,
  onDelete,
}: {
  onClose: () => void
  onRestore: (p: SavedPanier) => void
  onDelete: (id: string) => void | Promise<void>
}) {
  const [paniers, setPaniers] = useState(() => listSavedPaniers())
  const [pendingDelete, setPendingDelete] = useState<SavedPanier | null>(null)
  const [holdProgress, setHoldProgress] = useState(0)
  const [deleting, setDeleting] = useState(false)
  const holdTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const progressTimer = useRef<ReturnType<typeof setInterval> | null>(null)
  const holdDuration = 1600

  const refresh = () => setPaniers(listSavedPaniers())

  const cancelHold = useCallback(() => {
    if (holdTimer.current) clearTimeout(holdTimer.current)
    if (progressTimer.current) clearInterval(progressTimer.current)
    holdTimer.current = null
    progressTimer.current = null
    if (!deleting) setHoldProgress(0)
  }, [deleting])

  const startHoldDelete = () => {
    if (!pendingDelete || deleting || holdTimer.current) return
    const startedAt = Date.now()
    setHoldProgress(0)
    progressTimer.current = setInterval(() => {
      setHoldProgress(Math.min(100, ((Date.now() - startedAt) / holdDuration) * 100))
    }, 30)
    holdTimer.current = setTimeout(() => {
      if (progressTimer.current) clearInterval(progressTimer.current)
      holdTimer.current = null
      progressTimer.current = null
      setHoldProgress(100)
      setDeleting(true)
      void Promise.resolve(onDelete(pendingDelete.id)).then(() => {
        refresh()
        setPendingDelete(null)
      }).finally(() => {
        setDeleting(false)
        setHoldProgress(0)
      })
    }, holdDuration)
  }

  useEffect(() => {
    void syncSavedPaniers().then(setPaniers).catch(error => {
      console.error('[POS] Failed to load protected carts:', error)
    })
  }, [])

  useEffect(() => () => {
    if (holdTimer.current) clearTimeout(holdTimer.current)
    if (progressTimer.current) clearInterval(progressTimer.current)
  }, [])

  return (
    <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4">
      <div className="bg-white rounded-2xl shadow-2xl w-full max-w-md animate-slide-in">
        <div className="flex items-center justify-between px-5 py-4 border-b border-border">
          <h2 className="font-bold text-sm flex items-center gap-2">
            <Clock size={15} className="text-amber-600" /> Paniers en attente
          </h2>
          <button type="button" onClick={onClose}><XIcon size={18} className="text-text-muted" /></button>
        </div>
        <div className="max-h-[60vh] overflow-y-auto p-3 space-y-2">
          {paniers.length === 0 ? (
            <p className="text-sm text-text-muted text-center py-8">Aucun panier en attente</p>
          ) : paniers.map(p => {
            const qty = p.items.reduce((s, i) => s + i.quantite, 0)
            const totalPanier = p.items.reduce((s, i) => s + i.total_ligne, 0) - p.remiseTotale
            return (
              <div key={p.id} className="border border-border rounded-xl p-3 flex items-start gap-3">
                <div className="flex-1 min-w-0">
                  <div className="font-semibold text-sm truncate">{p.label}</div>
                  <div className="text-xs text-text-muted mt-0.5">
                    {new Date(p.savedAt).toLocaleString('fr-FR')} · {qty} art. · {formatPrice(Math.max(0, totalPanier))}
                  </div>
                  {p.clientForm?.nom && (
                    <div className="text-[10px] text-text-secondary mt-1 truncate">Client : {p.clientForm.nom}</div>
                  )}
                </div>
                <div className="flex flex-col gap-1">
                  <button
                    type="button"
                    onClick={() => onRestore(p)}
                    className="px-3 py-1.5 bg-accent-500 hover:bg-accent-600 text-text-primary text-xs font-bold rounded-lg"
                  >
                    Reprendre
                  </button>
                  <button
                    type="button"
                    onClick={() => { cancelHold(); setPendingDelete(p) }}
                    className="px-3 py-1.5 bg-muted hover:bg-red-50 text-danger text-xs font-semibold rounded-lg"
                  >
                    Suppr.
                  </button>
                </div>
              </div>
            )
          })}
        </div>
        <div className="px-5 py-3 border-t border-border">
          <button type="button" onClick={onClose} className="w-full py-2 bg-muted hover:bg-border rounded-xl text-sm font-semibold">
            Fermer
          </button>
        </div>
      </div>
      {pendingDelete && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/45 p-4">
          <div className="w-full max-w-sm rounded-2xl border border-red-200 bg-white p-5 shadow-2xl animate-slide-in">
            <div className="mx-auto mb-3 flex h-11 w-11 items-center justify-center rounded-full bg-red-50 text-red-600">
              <Trash2 size={20} />
            </div>
            <h3 className="text-center text-base font-bold">Supprimer ce panier ?</h3>
            <p className="mt-1 text-center text-xs text-text-secondary">
              « {pendingDelete.label} » sera supprimé définitivement. Oui ou non ?
            </p>
            <div className="mt-5 grid grid-cols-2 gap-2">
              <button
                type="button"
                disabled={deleting}
                onClick={() => { cancelHold(); setPendingDelete(null) }}
                className="rounded-xl border border-border bg-muted py-3 text-sm font-bold hover:bg-border disabled:opacity-50"
              >
                Non, garder
              </button>
              <button
                type="button"
                disabled={deleting}
                onPointerDown={startHoldDelete}
                onPointerUp={cancelHold}
                onPointerCancel={cancelHold}
                onPointerLeave={cancelHold}
                onKeyDown={event => {
                  if ((event.key === 'Enter' || event.key === ' ') && !event.repeat) startHoldDelete()
                }}
                onKeyUp={event => {
                  if (event.key === 'Enter' || event.key === ' ') cancelHold()
                }}
                className="relative overflow-hidden rounded-xl border border-red-600 bg-red-600 py-3 text-sm font-bold text-white disabled:opacity-60"
              >
                <span className="absolute inset-y-0 left-0 bg-red-800/45 transition-[width] duration-75" style={{ width: `${holdProgress}%` }} />
                <span className="relative">{deleting ? 'Suppression…' : holdProgress > 0 ? 'Continuez…' : 'Maintenir Oui'}</span>
              </button>
            </div>
            <p className="mt-3 text-center text-[10px] font-medium text-red-500">Maintenez le bouton rouge pendant 1,6 seconde.</p>
          </div>
        </div>
      )}
    </div>
  )
}

// ── Product Browse Modal ──────────────────────────────────────────────────────
function ProductBrowseModal({ onClose, onSelect }: { onClose: () => void; onSelect: (p: Produit) => void }) {
  const [allProducts, setAllProducts] = useState<Produit[]>([])
  const [categories, setCategories] = useState<{ id: string; nom: string }[]>([])
  const [search, setSearch] = useState('')
  const [filterType, setFilterType] = useState<'all' | 'F' | 'NF'>('all')
  const [filterCat, setFilterCat] = useState('all')
  const fuseInst = useRef<Fuse<Produit> | null>(null)
  const [results, setResults] = useState<Produit[]>([])

  useEffect(() => {
    Promise.all([api.produitsList({ actif: 1 }), api.categoriesList()]).then(([prods, cats]) => {
      const list = (prods as Produit[]) || []
      setAllProducts(list)
      setCategories((cats as { id: string; nom: string }[]) || [])
      fuseInst.current = new Fuse(list, { keys: ['nom', 'reference', 'code_barre'], threshold: 0.35, minMatchCharLength: 2, ignoreLocation: true })
      setResults(list)
    })
  }, [])

  useEffect(() => {
    let filtered = allProducts
    if (filterType !== 'all') filtered = filtered.filter(p => p.type === filterType)
    if (filterCat !== 'all') filtered = filtered.filter(p => p.categorie === filterCat || p.categorie_id === filterCat)
    if (search.trim().length >= 2 && fuseInst.current) {
      const hits = new Fuse(filtered, { keys: ['nom', 'reference', 'code_barre'], threshold: 0.35, minMatchCharLength: 2, ignoreLocation: true })
        .search(search.trim(), { limit: 60 }).map(r => r.item)
      setResults(hits)
    } else {
      setResults(filtered.slice(0, 100))
    }
  }, [search, filterType, filterCat, allProducts])

  return (
    <div className="fixed inset-0 bg-black/60 flex items-center justify-center z-50 p-4">
      <div className="bg-white rounded-2xl shadow-2xl w-full max-w-3xl max-h-[85vh] flex flex-col animate-slide-in">
        <div className="flex items-center justify-between px-5 py-3 border-b border-border">
          <h2 className="font-bold text-sm flex items-center gap-2"><ShoppingBag size={15} /> Parcourir Produits</h2>
          <button onClick={onClose}><XIcon size={18} className="text-text-muted" /></button>
        </div>
        {/* Filters */}
        <div className="flex items-center gap-2 px-4 py-2.5 border-b border-border flex-wrap">
          <div className="flex items-center gap-1.5 border border-border rounded-lg px-3 py-1.5 bg-muted flex-1 min-w-[180px]">
            <Search size={13} className="text-text-muted" />
            <input autoFocus value={search} onChange={e => setSearch(e.target.value)}
              className="flex-1 bg-transparent outline-none text-sm" placeholder="Rechercher nom, référence..." />
          </div>
          <div className="flex gap-1">
            {(['all', 'F', 'NF'] as const).map(t => (
              <button key={t} onClick={() => setFilterType(t)}
                className={cn('px-2.5 py-1.5 rounded-lg text-xs font-semibold border transition-colors',
                  filterType === t ? 'bg-accent-500 border-accent-500 text-text-primary' : 'bg-white border-border text-text-secondary hover:bg-muted')}>
                {t === 'all' ? 'Tous' : t}
              </button>
            ))}
          </div>
          <select value={filterCat} onChange={e => setFilterCat(e.target.value)}
            className="border border-border rounded-lg px-2 py-1.5 text-xs outline-none focus:border-accent-500 bg-white">
            <option value="all">Toutes catégories</option>
            {categories.map(c => <option key={c.id} value={c.nom}>{c.nom}</option>)}
          </select>
        </div>
        {/* Product list */}
        <div className="flex-1 overflow-y-auto">
          <table className="w-full text-xs">
            <thead className="bg-muted sticky top-0">
              <tr>
                <th className="text-left px-4 py-2 font-semibold text-text-secondary">Produit</th>
                <th className="text-center px-3 py-2 font-semibold text-text-secondary">Type</th>
                <th className="text-right px-3 py-2 font-semibold text-text-secondary">Prix</th>
                <th className="text-center px-3 py-2 font-semibold text-text-secondary">Stock</th>
                <th className="px-3 py-2"></th>
              </tr>
            </thead>
            <tbody>
              {results.map(p => {
                const rupture = p.type === 'F' && saleStock(p) <= 0
                return (
                  <tr key={p.id} className={cn('border-b border-border last:border-0', rupture ? 'opacity-50 bg-gray-50' : 'hover:bg-accent-50')}>
                    <td className="px-4 py-2.5">
                      <div className="flex items-center gap-2 font-medium text-text-primary">{p.nom}{p.produit_avec_avance===1&&<span className="rounded-full border border-violet-300 bg-violet-50 px-2 py-0.5 text-[9px] font-bold text-violet-700">Produit avec avance</span>}</div>
                      <div className="text-text-muted text-[10px]">{p.reference}</div>
                    </td>
                    <td className="px-3 py-2.5 text-center">
                      <span className={p.type === 'F' ? 'badge-F' : 'badge-NF'}>{p.type}</span>
                    </td>
                    <td className="px-3 py-2.5 text-right font-price font-semibold">{formatPrice(p.prix_vente)}</td>
                    <td className="px-3 py-2.5 text-center">
                      {rupture
                        ? <span className="px-1.5 py-0.5 bg-red-100 text-red-700 rounded text-[10px] font-bold">Rupture</span>
                        : <span className={cn('font-semibold', saleStock(p) <= p.stock_minimum ? 'text-warning' : 'text-text-primary')}>{saleStock(p)}{saleStock(p)!==p.stock_actuel&&<small className="ml-1 text-violet-600">({p.stock_actuel} phys.)</small>}</span>
                      }
                    </td>
                    <td className="px-3 py-2.5">
                      <button
                        onClick={() => !rupture && onSelect(p)}
                        disabled={rupture}
                        className="px-3 py-1 bg-accent-500 hover:bg-accent-600 disabled:bg-gray-200 disabled:text-gray-400 disabled:cursor-not-allowed text-text-primary font-semibold rounded-lg transition-colors"
                      >
                        + Ajouter
                      </button>
                    </td>
                  </tr>
                )
              })}
              {results.length === 0 && (
                <tr><td colSpan={5} className="text-center py-8 text-text-muted">Aucun produit trouvé</td></tr>
              )}
            </tbody>
          </table>
        </div>
        <div className="px-5 py-3 border-t border-border text-xs text-text-muted text-right">
          {results.length} produit(s) affiché(s)
        </div>
      </div>
    </div>
  )
}

// ── Credit Client Paiement Modal ─────────────────────────────────────────────
interface ClientMin { id: string; nom: string; telephone?: string; adresse?: string; solde_credit: number; organisation_id?: string }
interface OrganisationMin { id: string; nom: string }
interface CreditPaymentHistory { id: string; type: 'CREDIT' | 'PAIEMENT'; montant: number; note?: string; created_at: string }

function CreditClientPaiementModal({
  currentShift, onClose, onSuccess,
}: {
  currentShift: { id?: string; operateur_nom?: string } | null
  onClose: () => void
  onSuccess: (clientNom: string, montant: number) => void
}) {
  const [search, setSearch] = useState('')
  const [clients, setClients] = useState<ClientMin[]>([])
  const [selected, setSelected] = useState<ClientMin | null>(null)
  const [creditHistory, setCreditHistory] = useState<CreditPaymentHistory[]>([])
  const [organisations, setOrganisations] = useState<OrganisationMin[]>([])
  const [organisationId, setOrganisationId] = useState('all')
  const [showCreateClient, setShowCreateClient] = useState(false)
  const [montant, setMontant] = useState('')
  const [note, setNote] = useState('')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => { void loadData('Chargement organisations', () => api.organisationsList(), { silent: true }).then(r => r && setOrganisations(r as OrganisationMin[])) }, [])
  useEffect(() => {
    const timer = setTimeout(() => {
      const filters: Record<string, unknown> = {}
      if (search.trim()) filters.search = search.trim()
      if (organisationId !== 'all') filters.organisation_id = organisationId
      void loadData('Chargement clients', () => api.clientsList(filters), { silent: true }).then(r => r && setClients(r as ClientMin[]))
    }, search.length >= 2 ? 180 : 0)
    return () => clearTimeout(timer)
  }, [search, organisationId])

  const montantNum = parseFloat(montant.replace(',', '.')) || 0
  const activePlan = creditHistory
    .filter(row => row.type === 'CREDIT')
    .map(row => ({ row, plan: parseInstallmentPlan(row.note) }))
    .find((item): item is { row: CreditPaymentHistory; plan: NonNullable<ReturnType<typeof parseInstallmentPlan>> } => Boolean(item.plan))
  const planSchedule = activePlan ? upcomingInstallments(activePlan.plan) : []
  const planPaid = activePlan ? Math.min(activePlan.plan.total, creditHistory
    .filter(row => row.type === 'PAIEMENT' && row.created_at >= activePlan.row.created_at)
    .reduce((sum, row) => sum + row.montant, 0)) : 0
  const nextInstallment = activePlan ? planSchedule.find(due => due.amount > planPaid - planSchedule.slice(0, due.number - 1).reduce((sum, item) => sum + item.amount, 0)) : null

  useEffect(() => {
    if (!selected) { setCreditHistory([]); return }
    void loadData('Chargement échéancier', () => api.creditsList(selected.id), { silent: true })
      .then(rows => rows && setCreditHistory(rows as CreditPaymentHistory[]))
  }, [selected])

  const handleSave = async () => {
    if (!selected || montantNum <= 0) return
    setError('')
    await runAction('Encaissement crédit', async () => {
      const created = await api.creditsCreate({
        id: crypto.randomUUID(),
        client_id: selected.id,
        client_nom: selected.nom,
        shift_id: currentShift?.id ?? null,
        type: 'PAIEMENT',
        montant: montantNum,
        reference: null,
        note: note.trim() || null,
        operateur: currentShift?.operateur_nom ?? 'superadmin',
        created_at: new Date().toISOString(),
      }) as { before?: number; amount?: number; after?: number; organisation_nom?: string }
      await printCreditReceipt({
        numero: await reserveDocumentNumber('ventes', `CR-${new Date().toISOString().slice(0, 10).replaceAll('-', '')}-${Date.now().toString().slice(-5)}`),
        clientNom: selected.nom, telephone: selected.telephone, adresse: selected.adresse,
        operateur: currentShift?.operateur_nom, date: new Date().toISOString(), note,
        before: Number(created.before ?? selected.solde_credit), paid: Number(created.amount ?? montantNum),
        after: Number(created.after ?? Math.max(0, selected.solde_credit - montantNum)), organisation: created.organisation_nom,
      })
      onSuccess(selected.nom, montantNum)
    }, { setLoading, silent: true, onError: setError, successMessage: 'Paiement enregistré', feedback: 'cash' })
  }

  return (
    <>
    <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50">
      <div className="bg-white rounded-2xl shadow-2xl w-[420px] animate-slide-in">
        <div className="flex items-center justify-between px-6 py-4 border-b border-border">
          <h2 className="font-bold text-base flex items-center gap-2">
            <CreditCard size={15} className="text-green-600" /> Encaisser Crédit Client (F7)
          </h2>
          <button onClick={onClose}><XIcon size={18} className="text-text-muted" /></button>
        </div>
        <div className="p-5 space-y-4">
          {error && <div className="text-xs text-red-600 bg-red-50 border border-red-200 rounded-lg px-3 py-2">{error}</div>}
          {/* Client search */}
          {!selected ? (
            <div>
              <label className="block text-xs font-semibold text-text-secondary mb-1">Rechercher un client</label>
              <div className="flex items-center gap-2 border border-border rounded-xl px-3 py-2.5 focus-within:border-accent-500">
                <Search size={13} className="text-text-muted" />
                <input
                  value={search}
                  onChange={e => setSearch(e.target.value)}
                  autoFocus
                  className="flex-1 bg-transparent text-sm outline-none"
                  placeholder="Nom ou téléphone..."
                />
                <button type="button" onClick={() => setShowCreateClient(true)} title="Nouveau client" className="p-1 text-accent-700 hover:bg-accent-50 rounded-lg"><Plus size={16}/></button>
              </div>
              <select value={organisationId} onChange={e => setOrganisationId(e.target.value)} className="w-full mt-2 border border-border rounded-xl px-3 py-2 text-sm bg-white">
                <option value="all">Toutes les organisations</option>
                <option value="none">Clients particuliers</option>
                {organisations.map(o => <option key={o.id} value={o.id}>{o.nom}</option>)}
              </select>
              <div className="mt-2 space-y-1 max-h-48 overflow-y-auto">
                {clients.map(c => (
                  <button key={c.id} onClick={() => setSelected(c)}
                    className="w-full flex items-center justify-between px-3 py-2 rounded-xl hover:bg-accent-50 border border-transparent hover:border-accent-300 text-sm transition-colors">
                    <div className="flex items-center gap-2">
                      <div className="w-7 h-7 rounded-lg bg-orange-100 text-orange-700 font-bold text-xs flex items-center justify-center">
                        {c.nom.slice(0, 2).toUpperCase()}
                      </div>
                      <div className="text-left">
                        <div className="font-semibold">{c.nom}</div>
                        {c.telephone && <div className="text-xs text-text-muted">{c.telephone}</div>}
                      </div>
                    </div>
                    <div className="text-right">
                      <div className={cn('font-price font-bold text-xs', c.solde_credit > 0 ? 'text-red-600' : 'text-green-600')}>{formatPrice(c.solde_credit)}</div>
                      <div className="text-[10px] text-text-muted">{c.solde_credit > 0 ? 'Doit' : 'À jour'}</div>
                    </div>
                  </button>
                ))}
                {clients.length === 0 && (
                  <p className="text-xs text-text-muted text-center py-3">Aucun client trouvé</p>
                )}
              </div>
            </div>
          ) : (
            <>
              {/* Selected client */}
              <div className="flex items-center justify-between bg-orange-50 border border-orange-200 rounded-xl px-4 py-3">
                <div className="flex items-center gap-2">
                  <div className="w-8 h-8 rounded-xl bg-orange-100 text-orange-700 font-bold text-sm flex items-center justify-center">
                    {selected.nom.slice(0, 2).toUpperCase()}
                  </div>
                  <div>
                    <div className="font-bold text-sm">{selected.nom}</div>
                    <div className="text-xs text-orange-600">Solde dû : <span className="font-price font-bold">{formatPrice(selected.solde_credit)}</span></div>
                  </div>
                </div>
                <button onClick={() => { setSelected(null); setMontant('') }} className="text-text-muted hover:text-danger">
                  <XIcon size={14} />
                </button>
              </div>

              {activePlan && (
                <div className="rounded-xl border border-indigo-200 bg-indigo-50 px-3 py-2.5">
                  <div className="flex items-center justify-between gap-2"><span className="text-xs font-bold text-indigo-900">Mensualités · {activePlan.plan.months} mois</span><span className="font-price text-xs font-bold text-indigo-700">{formatPrice(activePlan.plan.monthlyAmount)} DT/mois</span></div>
                  <div className="mt-1 text-[11px] text-indigo-800">{formatPrice(planPaid)} payé sur {formatPrice(activePlan.plan.total)}{nextInstallment && <> · prochaine échéance <strong>{new Date(`${nextInstallment.date}T12:00:00`).toLocaleDateString('fr-FR')}</strong></>}</div>
                  <div className="mt-2 flex gap-1">{planSchedule.map(due => { const before = planSchedule.slice(0, due.number - 1).reduce((sum, item) => sum + item.amount, 0); return <span key={due.number} className={cn('h-1.5 min-w-3 flex-1 rounded-full', planPaid >= before + due.amount - 0.0001 ? 'bg-green-500' : 'bg-indigo-200')} /> })}</div>
                </div>
              )}

              {/* Amount */}
              <div>
                <label className="block text-xs font-semibold text-text-secondary mb-1">Montant encaissé (DT) *</label>
                <div className="relative">
                  <input
                    type="text"
                    inputMode="decimal"
                    value={montant}
                    onChange={e => setMontant(e.target.value.replace(/[^0-9.,]/g, ''))}
                    autoFocus
                    onKeyDown={e => e.key === 'Enter' && handleSave()}
                    className="w-full border border-border rounded-xl px-4 py-3 font-price text-2xl font-bold outline-none focus:border-green-500 text-center pr-14"
                    placeholder="0.000"
                  />
                  <span className="absolute right-4 top-1/2 -translate-y-1/2 text-text-muted font-semibold">DT</span>
                </div>
              </div>

              {/* Note */}
              <div>
                <label className="block text-xs font-semibold text-text-secondary mb-1">Note</label>
                <input
                  value={note}
                  onChange={e => setNote(e.target.value)}
                  className="w-full border border-border rounded-xl px-3 py-2.5 text-sm outline-none focus:border-accent-500"
                  placeholder="Facultatif..."
                />
              </div>

              {montantNum > 0 && (
                <div className="bg-green-50 border border-green-200 rounded-xl px-4 py-2.5 flex justify-between items-center">
                  <span className="text-sm text-green-800 font-semibold">Nouveau solde</span>
                  <span className="font-price font-bold text-green-700">
                    {formatPrice(Math.max(0, selected.solde_credit - montantNum))}
                  </span>
                </div>
              )}
            </>
          )}
        </div>
        <div className="flex gap-3 px-5 py-4 border-t border-border">
          <button type="button" onClick={onClose} className="flex-1 bg-muted hover:bg-border font-semibold py-2.5 rounded-xl text-sm transition-colors">Annuler</button>
          {selected && (
            <button
              type="button"
              onClick={handleSave}
              disabled={loading || montantNum <= 0 || montantNum > selected.solde_credit}
              className="flex-1 bg-green-500 hover:bg-green-600 disabled:bg-gray-200 disabled:text-gray-400 text-white font-bold py-2.5 rounded-xl text-sm transition-colors flex items-center justify-center gap-2"
            >
              {loading ? 'Enregistrement...' : <><DollarSign size={14} /> Encaisser {formatPrice(montantNum)}</>}
            </button>
          )}
        </div>
      </div>
    </div>
    {showCreateClient && <QuickClientCreateModal organisations={organisations} onClose={() => setShowCreateClient(false)} onCreated={c => { setClients(prev => [...prev, c].sort((a, b) => a.nom.localeCompare(b.nom))); setSelected(c); setShowCreateClient(false) }} />}
    </>
  )
}

interface ClientAdvanceRow {
  id: string
  numero: string
  client_id: string
  client_nom: string
  produit_description: string
  montant: number
  mode_paiement: string
  note?: string
  type_avance?: 'LIBRE' | 'PRODUIT'
  dossier_id?: string
  produit_id?: string
  numero_serie?: string
  prix_produit?: number
  inclure_facture?: number
  produits_json?: string
  facture_id?: string
  statut?: 'EN_COURS' | 'SOLDE' | 'CONVERTI'
  vente_id?: string
  created_at: string
}

interface AdvanceProductSelection {
  product: Produit
  quantity: number
  serial: string
  serialOptions: string[]
}

function ClientAdvanceModal({ currentShift, onClose, onSuccess, onCheckoutAdvance }: {
  currentShift: { id?: string; operateur_nom?: string } | null
  onClose: () => void
  onSuccess: (clientNom: string, montant: number, invoiceNumber?: string) => void
  onCheckoutAdvance: (client: ClientMin, items: AdvanceProductSelection[], dossierId: string) => void
}) {
  const [clients, setClients] = useState<ClientMin[]>([])
  const [selected, setSelected] = useState<ClientMin | null>(null)
  const [search, setSearch] = useState('')
  const [typeAvance, setTypeAvance] = useState<'LIBRE' | 'PRODUIT'>('LIBRE')
  const [description, setDescription] = useState('')
  const [productSearch, setProductSearch] = useState('')
  const [products, setProducts] = useState<Produit[]>([])
  const [selectedProducts, setSelectedProducts] = useState<AdvanceProductSelection[]>([])
  const [includeInvoice, setIncludeInvoice] = useState(false)
  const [dossierId, setDossierId] = useState('')
  const [paidDossierAmount, setPaidDossierAmount] = useState(0)
  const [montant, setMontant] = useState('')
  const [mode, setMode] = useState('ESPECES')
  const [reference, setReference] = useState('')
  const [note, setNote] = useState('')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [showCreateClient, setShowCreateClient] = useState(false)
  const [organisations, setOrganisations] = useState<OrganisationMin[]>([])
  const [historyClient, setHistoryClient] = useState<ClientMin | null>(null)
  const [historyRows, setHistoryRows] = useState<ClientAdvanceRow[]>([])
  const [historyLoading, setHistoryLoading] = useState(false)
  const [historyOpen, setHistoryOpen] = useState(false)
  const [globalHistoryRows, setGlobalHistoryRows] = useState<ClientAdvanceRow[]>([])
  const [globalHistoryLoading, setGlobalHistoryLoading] = useState(true)
  useEffect(() => { void loadData('Chargement organisations', () => api.organisationsList(), { silent: true }).then(r => r && setOrganisations(r as OrganisationMin[])) }, [])
  useEffect(() => { void loadData('Chargement historique avances', () => api.avancesClientsList(), { silent: true }).then(rows => { if (rows) setGlobalHistoryRows(rows as ClientAdvanceRow[]); setGlobalHistoryLoading(false) }) }, [])
  useEffect(() => { const timer = setTimeout(() => { void loadData('Recherche clients', () => api.clientsList(search.trim() ? { search: search.trim() } : {}), { silent: true }).then(r => r && setClients(r as ClientMin[])) }, search.length >= 2 ? 180 : 0); return () => clearTimeout(timer) }, [search])
  useEffect(() => {
    if (typeAvance !== 'PRODUIT' || productSearch.trim().length < 2) { setProducts([]); return }
    const timer = setTimeout(() => { void loadData('Recherche produit', () => api.produitsList({ search: productSearch.trim() }), { silent: true }).then(rows => rows && setProducts((rows as Produit[]).slice(0, 30))) }, 180)
    return () => clearTimeout(timer)
  }, [productSearch, typeAvance])
  const amount = parseFloat(montant.replace(',', '.')) || 0
  const productsTotal = selectedProducts.reduce((sum, item) => sum + item.product.prix_vente * item.quantity, 0)
  const targetPrice = productsTotal + (includeInvoice ? 1 : 0)

  const addAdvanceProduct = async (product: Produit) => {
    if (dossierId || selectedProducts.some(item => item.product.id === product.id)) return
    const serialOptions = productTracksSerial(product)
      ? (await api.serialNumbersGetByProduit(product.id) as Array<{ numero_serie: string; statut: string }>).filter(row => row.statut === 'EN_STOCK').map(row => row.numero_serie)
      : []
    setSelectedProducts(items => [...items, { product, quantity: 1, serial: serialOptions.length === 1 ? serialOptions[0] : '', serialOptions }])
    setProductSearch('')
    setProducts([])
  }

  const loadHistory = async (client: ClientMin, fullTimeline = false) => {
    if (fullTimeline) setHistoryClient(client)
    else {
      setSelected(client)
      setHistoryOpen(true)
    }
    setHistoryLoading(true)
    try { setHistoryRows(await api.avancesClientsList(client.id) as ClientAdvanceRow[]) }
    finally { setHistoryLoading(false) }
  }

  const groupedHistory = historyRows.reduce((map, row) => {
    const key = row.dossier_id || row.id
    const current = map.get(key)
    if (current) { current.rows.push(row); current.total += Number(row.montant || 0) }
    else map.set(key, { dossierId: key, root: row, rows: [row], total: Number(row.montant || 0) })
    return map
  }, new Map<string, { dossierId: string; root: ClientAdvanceRow; rows: ClientAdvanceRow[]; total: number }>())

  const continueDossier = async (group: { dossierId: string; root: ClientAdvanceRow; total?: number }) => {
    if (!historyClient || !group.root.produit_id) return
    let stored: Array<{ produit_id: string; quantite?: number; numero_serie?: string }> = []
    try { stored = JSON.parse(group.root.produits_json || '[]') } catch { stored = [] }
    if (!stored.length) stored = [{ produit_id: group.root.produit_id, quantite: 1, numero_serie: group.root.numero_serie }]
    const loaded = await Promise.all(stored.map(async item => ({ product: await api.produitsGet(item.produit_id) as Produit | null, item })))
    const selections = loaded.filter(entry => entry.product).map(entry => ({ product: entry.product!, quantity: Math.max(1, Number(entry.item.quantite) || 1), serial: entry.item.numero_serie || '', serialOptions: entry.item.numero_serie ? [entry.item.numero_serie] : [] }))
    if (!selections.length) { setError('Produits introuvables'); return }
    setSelected(historyClient)
    setTypeAvance('PRODUIT')
    setSelectedProducts(selections)
    setIncludeInvoice(Boolean(group.root.inclure_facture))
    setProductSearch('')
    setDossierId(group.dossierId)
    setPaidDossierAmount(Number(group.total || 0))
    setHistoryClient(null)
    setMontant('')
  }

  const checkoutDossier = async (group: { dossierId: string; root: ClientAdvanceRow }) => {
    if (!historyClient || !group.root.produit_id) return
    let stored: Array<{ produit_id: string; quantite?: number; numero_serie?: string; prix_unitaire?: number }> = []
    try { stored = JSON.parse(group.root.produits_json || '[]') } catch { stored = [] }
    if (!stored.length) stored = [{ produit_id: group.root.produit_id, quantite: 1, numero_serie: group.root.numero_serie, prix_unitaire: group.root.prix_produit }]
    const loaded = await Promise.all(stored.map(async item => ({ product: await api.produitsGet(item.produit_id) as Produit | null, item })))
    const items = loaded.filter(entry => entry.product).map(entry => ({ product: { ...entry.product!, prix_vente: Number(entry.item.prix_unitaire) || entry.product!.prix_vente }, quantity: Math.max(1, Number(entry.item.quantite) || 1), serial: entry.item.numero_serie || '', serialOptions: [] }))
    if (!items.length) { setError('Produits introuvables'); return }
    onCheckoutAdvance(historyClient, items, group.dossierId)
  }

  const save = async () => {
    if (!selected || amount <= 0 || (typeAvance === 'PRODUIT' && !selectedProducts.length)) return
    if (typeAvance === 'PRODUIT' && selectedProducts.some(item => productTracksSerial(item.product) && !item.serial)) { setError('Choisissez le numéro de série de chaque produit concerné'); return }
    setError('')
    await runAction('Avance client', async () => {
      const now = new Date().toISOString()
      const numero = await reserveDocumentNumber('avances_clients', `AVC-${now.slice(0, 10).replaceAll('-', '')}-${Date.now().toString().slice(-5)}`)
      const id = crypto.randomUUID()
      const productDescription = typeAvance === 'PRODUIT' ? selectedProducts.map(item => `${item.product.nom} ×${item.quantity}`).join(' + ') : (description.trim() || 'Avance libre')
      const productRows = selectedProducts.map(item => ({ produit_id: item.product.id, designation: item.product.nom, quantite: item.quantity, prix_unitaire: item.product.prix_vente, numero_serie: item.serial || null, type_produit: item.product.type, tva_taux: item.product.tva_taux || 0 }))
      const first = selectedProducts[0]
      const payload = { id, numero, client_id: selected.id, client_nom: selected.nom, client_tel: selected.telephone || null, client_adresse: selected.adresse || null, produit_description: productDescription, montant: amount, mode_paiement: mode, reference: reference.trim() || null, note: note.trim() || null, shift_id: currentShift?.id ?? null, operateur: currentShift?.operateur_nom ?? 'superadmin', type_avance: typeAvance, dossier_id: dossierId || id, produit_id: typeAvance === 'PRODUIT' ? first?.product.id : null, numero_serie: typeAvance === 'PRODUIT' ? first?.serial || null : null, prix_produit: typeAvance === 'PRODUIT' ? targetPrice : null, inclure_facture: typeAvance === 'PRODUIT' && includeInvoice ? 1 : 0, produits_json: typeAvance === 'PRODUIT' ? JSON.stringify(productRows) : null, created_at: now }
      const result = await api.avancesClientsCreate(payload) as { auto_invoice?: { facture_numero?: string } }
      setGlobalHistoryRows(rows => [{ ...payload, montant: amount } as ClientAdvanceRow, ...rows])
      await printAdvanceReceipt({ numero, clientNom: selected.nom, telephone: selected.telephone, adresse: selected.adresse, operateur: payload.operateur, date: now, note, produit: productDescription, montant: amount, modePaiement: mode, reference })
      onSuccess(selected.nom, amount, result.auto_invoice?.facture_numero)
    }, { setLoading, silent: true, onError: setError })
  }
  return <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4"><div className="bg-white rounded-2xl shadow-2xl w-full max-w-5xl max-h-[94vh] flex flex-col animate-slide-in">
    <div className="flex items-center justify-between px-6 py-4 border-b border-border"><h2 className="font-bold flex items-center gap-2"><DollarSign size={17} className="text-violet-600"/>Avance client</h2><button onClick={onClose}><XIcon size={18}/></button></div>
    <div className="grid flex-1 min-h-0 grid-cols-1 lg:grid-cols-[minmax(0,1fr)_340px]"><div className="p-5 space-y-3 overflow-y-auto">{error && <div className="text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg p-2">{error}</div>}
      {!selected ? <><div className="flex items-center justify-between"><label className="text-xs font-semibold">Client *</label><button type="button" onClick={()=>setShowCreateClient(true)} className="text-xs font-semibold text-accent-700 flex items-center gap-1"><Plus size={13}/>Nouveau client</button></div><input autoFocus value={search} onChange={e=>setSearch(e.target.value)} placeholder="Nom ou téléphone..." className="w-full border border-border rounded-xl px-3 py-2.5 outline-none focus:border-accent-500"/><div className="max-h-52 overflow-y-auto space-y-1">{clients.map(c=><div key={c.id} className="flex items-center gap-1 rounded-lg hover:bg-violet-50"><button onClick={()=>void loadHistory(c)} className="min-w-0 flex-1 text-left px-3 py-2"><b>{c.nom}</b><span className="ml-2 text-xs text-text-muted">{c.telephone}</span></button><button type="button" onClick={()=>void loadHistory(c,true)} title="Versements et progression" className="mr-2 flex items-center gap-1 rounded-lg border border-violet-200 bg-white px-2 py-2 text-[10px] font-bold text-violet-700 hover:bg-violet-100"><Plus size={13}/> Tranche</button></div>)}{clients.length===0&&<div className="text-xs text-text-muted text-center py-3">Aucun client trouvé</div>}</div></> : <div className="flex justify-between bg-violet-50 border border-violet-200 rounded-xl p-3"><div><b>{selected.nom}</b><div className="text-xs text-text-muted">{selected.telephone || 'Sans téléphone'}</div></div><div className="flex gap-1"><button title="Versements et progression" onClick={()=>void loadHistory(selected,true)} className="flex items-center gap-1 rounded-lg border border-violet-200 bg-white px-2 py-1.5 text-[10px] font-bold text-violet-700 hover:bg-violet-100"><Plus size={12}/> Tranche</button><button onClick={()=>{setSelected(null);setHistoryOpen(false)}}><XIcon size={15}/></button></div></div>}
      {selected && historyOpen && <section className="rounded-xl border border-violet-200 bg-violet-50/50 overflow-hidden"><div className="flex items-center justify-between border-b border-violet-100 px-3 py-2"><div className="flex items-center gap-2 text-xs font-bold text-violet-900"><History size={14}/>Historique des avances · {selected.nom}</div><button type="button" onClick={()=>setHistoryOpen(false)} className="text-xs font-semibold text-violet-700">Masquer</button></div><div className="max-h-44 overflow-y-auto p-2 space-y-2">{historyLoading?<div className="py-4 text-center text-xs text-text-muted">Chargement…</div>:historyRows.length===0?<div className="py-4 text-center text-xs text-text-muted">Aucune avance pour ce client</div>:historyRows.map(row=><div key={row.id} className="rounded-lg bg-white border border-violet-100 px-3 py-2 text-xs"><div className="flex justify-between gap-3"><span className="font-semibold">{row.client_nom || selected.nom} · {row.produit_description}</span><b className="font-price text-violet-800">+{formatPrice(row.montant)}</b></div><div className="mt-1 flex justify-between gap-2 text-[10px] text-text-muted"><span>{new Date(row.created_at).toLocaleString('fr-FR')} · {row.mode_paiement}</span><span className="truncate">{row.note || 'Sans note'}</span></div></div>)}</div></section>}
      {selected && <><div className="grid grid-cols-2 gap-2 rounded-xl bg-muted p-1"><button onClick={()=>{setTypeAvance('LIBRE');setDossierId('');setPaidDossierAmount(0);setSelectedProducts([]);setIncludeInvoice(false)}} className={cn('rounded-lg py-2 text-xs font-bold',typeAvance==='LIBRE'?'bg-white shadow text-violet-800':'text-text-muted')}>Avance libre</button><button onClick={()=>setTypeAvance('PRODUIT')} className={cn('rounded-lg py-2 text-xs font-bold',typeAvance==='PRODUIT'?'bg-violet-600 text-white shadow':'text-text-muted')}>Avance sur produit</button></div>
      {typeAvance==='LIBRE' ? <><label className="text-xs font-semibold">Objet / description (optionnel)</label><textarea value={description} onChange={e=>setDescription(e.target.value)} rows={2} className="w-full border border-border rounded-xl px-3 py-2 outline-none focus:border-accent-500" placeholder="Commande, réservation ou avance libre..."/></> : <div className="space-y-3">
        <div className="rounded-xl border border-violet-200 bg-violet-50 p-3">
          <div className="flex items-center justify-between gap-3"><div><b className="text-xs">Document à la fin du paiement</b><p className="text-[10px] text-text-muted">La facture reste en attente puis se crée automatiquement au solde, sans nouvel encaissement.</p></div><button type="button" disabled={!!dossierId} onClick={()=>setIncludeInvoice(value=>!value)} className={cn('shrink-0 rounded-full border px-3 py-1.5 text-xs font-bold',includeInvoice?'border-green-300 bg-green-100 text-green-800':'border-gray-300 bg-white text-gray-700')}>{includeInvoice?'Facture incluse':'Sans facture'}</button></div>
          {includeInvoice&&<div className="mt-2 text-[10px] font-semibold text-green-700">+ 1.000 DT de timbre fiscal inclus dans le montant à solder</div>}
        </div>
        {!dossierId&&<><label className="text-xs font-semibold">Produits liés *</label><input value={productSearch} onChange={e=>setProductSearch(e.target.value)} placeholder="Nom, référence, code-barres ou scanner..." className="w-full border border-violet-300 rounded-xl px-3 py-2.5 outline-none"/>{products.length>0&&<div className="max-h-40 overflow-y-auto rounded-xl border border-border">{products.filter(product=>!selectedProducts.some(item=>item.product.id===product.id)).map(product=><button key={product.id} type="button" onClick={()=>void addAdvanceProduct(product)} className="flex w-full items-center justify-between border-b border-border px-3 py-2 text-left last:border-0 hover:bg-violet-50"><span><b className="text-xs">{product.nom}</b><small className="block text-text-muted">{product.reference} · {product.code_barre || 'sans code'}</small></span><span className="font-price text-xs font-bold">{formatPrice(product.prix_vente)}</span></button>)}</div>}</>}
        <div className="space-y-2">{selectedProducts.map((item,index)=><div key={`${item.product.id}-${item.serial}`} className="rounded-xl border-2 border-violet-200 bg-white p-3"><div className="flex items-start justify-between gap-2"><div><b className="text-sm">{item.product.nom}</b><div className="text-[10px] text-text-muted">{item.product.reference} · {formatPrice(item.product.prix_vente)}</div></div>{!dossierId&&<button type="button" onClick={()=>setSelectedProducts(items=>items.filter((_,i)=>i!==index))} className="rounded-lg p-1 text-red-500 hover:bg-red-50"><XIcon size={15}/></button>}</div><div className="mt-2 flex items-center gap-2">{!productTracksSerial(item.product)&&<><span className="text-[10px] font-semibold">Qté</span><button type="button" disabled={!!dossierId||item.quantity<=1} onClick={()=>setSelectedProducts(items=>items.map((entry,i)=>i===index?{...entry,quantity:Math.max(1,entry.quantity-1)}:entry))} className="h-7 w-7 rounded border">−</button><b className="text-xs">{item.quantity}</b><button type="button" disabled={!!dossierId||item.quantity>=Math.max(1,item.product.stock_actuel)} onClick={()=>setSelectedProducts(items=>items.map((entry,i)=>i===index?{...entry,quantity:entry.quantity+1}:entry))} className="h-7 w-7 rounded border">+</button></>}{productTracksSerial(item.product)&&<select value={item.serial} disabled={!!dossierId} onChange={e=>setSelectedProducts(items=>items.map((entry,i)=>i===index?{...entry,serial:e.target.value}:entry))} className="w-full rounded-lg border border-violet-300 bg-white px-2 py-1.5 text-xs"><option value="">Choisir le S/N à réserver</option>{item.serialOptions.map(sn=><option key={sn} value={sn}>{sn}</option>)}</select>}<b className="ml-auto font-price text-xs">{formatPrice(item.product.prix_vente*item.quantity)}</b></div></div>)}</div>
        {selectedProducts.length>0&&<div className="rounded-xl bg-violet-100 px-3 py-3"><div className="flex justify-between text-xs"><span>Montant à solder {includeInvoice?'(timbre inclus)':''}</span><b className="font-price text-violet-900">{formatPrice(targetPrice)}</b></div><div className="mt-2 h-2 overflow-hidden rounded-full bg-white"><div className="h-full rounded-full bg-violet-600 transition-all" style={{width:`${Math.min(100, targetPrice > 0 ? ((paidDossierAmount + amount) / targetPrice) * 100 : 0)}%`}}/></div><div className="mt-1 flex justify-between text-[10px] text-violet-800"><span>Déjà payé {formatPrice(paidDossierAmount)}</span><span>Après ce versement : reste {formatPrice(Math.max(0,targetPrice-paidDossierAmount-amount))}</span></div></div>}
        {dossierId&&<div className="text-[10px] font-bold text-violet-700">Nouvelle tranche sur dossier existant — produits et choix de facture verrouillés</div>}
      </div>}
      <div className="grid grid-cols-2 gap-3"><div><label className="text-xs font-semibold">{typeAvance==='PRODUIT'?'Versement sur produit (DT) *':'Montant (DT) *'}</label><input value={montant} onChange={e=>setMontant(e.target.value.replace(/[^0-9.,]/g,''))} inputMode="decimal" className="w-full border border-violet-300 rounded-xl px-3 py-2.5 font-price font-bold outline-none focus:ring-2 focus:ring-violet-200" placeholder="0.000"/></div><div><label className="text-xs font-semibold">Mode</label><select value={mode} onChange={e=>setMode(e.target.value)} className="w-full border border-border rounded-xl px-3 py-2.5"><option value="ESPECES">Espèces</option><option value="CARTE">Carte</option><option value="CHEQUE">Chèque</option><option value="VIREMENT">Virement</option></select></div></div>
      <input value={reference} onChange={e=>setReference(e.target.value)} className="w-full border border-border rounded-xl px-3 py-2.5" placeholder="Référence de paiement (optionnel)"/><input value={note} onChange={e=>setNote(e.target.value)} className="w-full border border-border rounded-xl px-3 py-2.5" placeholder="Note (optionnel)"/></>}
    </div><aside className="hidden lg:flex min-h-0 flex-col border-l border-violet-100 bg-violet-50/40"><div className="flex items-center gap-2 border-b border-violet-100 px-4 py-4"><History size={16} className="text-violet-700"/><div><h3 className="text-sm font-bold text-violet-950">Historique global</h3><p className="text-[10px] text-violet-700">Toutes les avances clients</p></div><span className="ml-auto rounded-full bg-white px-2 py-1 text-[10px] font-bold text-violet-800">{globalHistoryRows.length}</span></div><div className="min-h-0 flex-1 space-y-2 overflow-y-auto p-3">{globalHistoryLoading?<div className="py-8 text-center text-xs text-text-muted">Chargement…</div>:globalHistoryRows.length===0?<div className="py-8 text-center text-xs text-text-muted">Aucune avance enregistrée</div>:globalHistoryRows.map(row=><div key={row.id} className="rounded-xl border border-violet-100 bg-white p-3 text-xs shadow-sm"><div className="flex justify-between gap-2"><b className="truncate">{row.client_nom}</b><b className="shrink-0 font-price text-violet-800">+{formatPrice(row.montant)}</b></div><p className="mt-1 truncate text-[11px] text-text-secondary">{row.produit_description}</p><div className="mt-2 flex justify-between gap-2 text-[10px] text-text-muted"><span>{new Date(row.created_at).toLocaleDateString('fr-FR')}</span><span>{row.mode_paiement}</span></div>{row.note&&<p className="mt-1 truncate rounded bg-violet-50 px-1.5 py-1 text-[10px] text-violet-900">{row.note}</p>}</div>)}</div></aside></div><div className="flex gap-3 px-5 py-4 border-t border-border"><button onClick={onClose} className="flex-1 bg-muted rounded-xl py-2.5 font-semibold">Annuler</button><button onClick={save} disabled={loading || !selected || amount<=0 || (typeAvance==='PRODUIT'&&(selectedProducts.length===0||selectedProducts.some(item=>productTracksSerial(item.product)&&!item.serial)))} className="flex-1 bg-violet-600 hover:bg-violet-700 disabled:bg-gray-200 text-white rounded-xl py-2.5 font-bold">{loading?'Enregistrement...':`Enregistrer ${formatPrice(amount)}`}</button></div>
    {showCreateClient && <QuickClientCreateModal organisations={organisations} onClose={()=>setShowCreateClient(false)} onCreated={c=>{setClients(prev=>[...prev,c].sort((a,b)=>a.nom.localeCompare(b.nom)));setSelected(c);setShowCreateClient(false)}}/>}
    {historyClient&&<div className="fixed inset-0 z-[70] flex items-center justify-center bg-black/55 p-4"><div className="flex max-h-[88vh] w-full max-w-2xl flex-col rounded-2xl bg-white shadow-2xl"><div className="flex items-center justify-between border-b border-border px-5 py-4"><div><h3 className="font-bold flex items-center gap-2"><History size={17} className="text-violet-600"/>Historique des avances</h3><p className="text-xs text-text-muted">{historyClient.nom} · timeline complète</p></div><button onClick={()=>setHistoryClient(null)}><XIcon size={18}/></button></div><div className="overflow-y-auto p-5">{historyLoading?<div className="py-8 text-center text-sm text-text-muted">Chargement...</div>:groupedHistory.size===0?<div className="py-8 text-center text-sm text-text-muted">Aucune avance</div>:<div className="relative ml-3 border-l-2 border-violet-200 pl-5 space-y-4">{Array.from(groupedHistory.values()).map(group=>{const active=group.root.type_avance==='PRODUIT'&&group.root.statut!=='CONVERTI';const price=Number(group.root.prix_produit||0);const progress=price>0?Math.min(100,(group.total/price)*100):0;const invoicePending=Boolean(group.root.inclure_facture)&&active;return <div key={group.dossierId} className="relative rounded-xl border border-border p-3"><span className="absolute -left-[29px] top-4 h-3 w-3 rounded-full bg-violet-500 ring-4 ring-violet-100"/><div className="flex justify-between gap-3"><div><span className={cn('rounded-full px-2 py-0.5 text-[10px] font-bold',group.root.type_avance==='PRODUIT'?'bg-violet-100 text-violet-800':'bg-gray-100 text-gray-700')}>{group.root.type_avance==='PRODUIT'?'SUR PRODUIT':'LIBRE'}</span>{invoicePending&&<span className="ml-1 rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-bold text-amber-800">FACTURE EN ATTENTE</span>}<h4 className="mt-1 text-sm font-bold">{group.root.produit_description}</h4>{group.root.numero_serie&&<p className="text-[10px] text-text-muted">S/N {group.root.numero_serie}</p>}</div><div className="text-right"><b className="font-price text-violet-700">{formatPrice(group.total)}</b><div className="text-[10px] text-text-muted">{group.rows.length} versement(s)</div></div></div>{group.root.type_avance==='PRODUIT'&&<><div className="mt-3 h-2 overflow-hidden rounded-full bg-violet-100"><div className="h-full rounded-full bg-violet-500" style={{width:`${progress}%`}}/></div><div className="mt-1 flex justify-between text-[10px]"><span>{Math.round(progress)}% payé</span><span>Reste {formatPrice(Math.max(0,price-group.total))}</span></div></>}<div className="mt-3 space-y-1">{[...group.rows].reverse().map(row=><div key={row.id} className="flex justify-between rounded-lg bg-muted px-2 py-1.5 text-[10px]"><span>{new Date(row.created_at).toLocaleString('fr-FR')} · {row.mode_paiement}</span><b className="font-price">+{formatPrice(row.montant)}</b></div>)}</div>{active&&<div className={cn('mt-3 grid gap-2',invoicePending?'grid-cols-1':'grid-cols-2')}><button onClick={()=>void continueDossier(group)} className="rounded-lg border border-violet-300 py-2 text-xs font-bold text-violet-800 hover:bg-violet-50">+ Nouvelle tranche</button>{!invoicePending&&<button onClick={()=>void checkoutDossier(group)} className="flex items-center justify-center gap-1 rounded-lg bg-green-600 py-2 text-xs font-bold text-white hover:bg-green-700"><PackageCheck size={13}/>Encaisser / vendre</button>}</div>}{group.root.statut==='CONVERTI'&&<div className="mt-2 rounded-lg bg-green-50 px-2 py-1.5 text-[10px] font-bold text-green-700">Facture créée · {group.root.facture_id || group.root.vente_id}</div>}</div>})}</div>}</div></div></div>}
  </div></div>
}

function QuickClientCreateModal({ organisations, onClose, onCreated }: { organisations: OrganisationMin[]; onClose: () => void; onCreated: (client: ClientMin) => void }) {
  const [form, setForm] = useState({ nom: '', telephone: '', adresse: '', organisation_id: '' })
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const create = async () => {
    if (!form.nom.trim()) { setError('Le nom est obligatoire'); return }
    await runAction('Création client', async () => {
      const client: ClientMin = { id: crypto.randomUUID(), nom: form.nom.trim(), telephone: form.telephone.trim() || undefined, adresse: form.adresse.trim() || undefined, organisation_id: form.organisation_id || undefined, solde_credit: 0 }
      await api.clientsCreate({ ...client, telephone: client.telephone ?? null, adresse: client.adresse ?? null, organisation_id: client.organisation_id ?? null, credit_limite: 500, actif: 1, created_at: new Date().toISOString() })
      onCreated(client)
    }, { setLoading, silent: true, onError: setError })
  }
  return <div className="fixed inset-0 z-[70] bg-black/50 flex items-center justify-center p-4"><div className="bg-white rounded-2xl shadow-2xl w-full max-w-md">
    <div className="flex justify-between px-5 py-4 border-b border-border"><h3 className="font-bold">Nouveau client</h3><button onClick={onClose}><XIcon size={17}/></button></div>
    <div className="p-5 space-y-3">{error&&<div className="text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg p-2">{error}</div>}<input autoFocus value={form.nom} onChange={e=>setForm(f=>({...f,nom:e.target.value}))} placeholder="Nom *" className="w-full border border-border rounded-xl px-3 py-2.5"/><input value={form.telephone} onChange={e=>setForm(f=>({...f,telephone:e.target.value}))} placeholder="Téléphone" className="w-full border border-border rounded-xl px-3 py-2.5"/><input value={form.adresse} onChange={e=>setForm(f=>({...f,adresse:e.target.value}))} placeholder="Adresse" className="w-full border border-border rounded-xl px-3 py-2.5"/><select value={form.organisation_id} onChange={e=>setForm(f=>({...f,organisation_id:e.target.value}))} className="w-full border border-border rounded-xl px-3 py-2.5 bg-white"><option value="">Client particulier</option>{organisations.map(o=><option key={o.id} value={o.id}>{o.nom}</option>)}</select></div>
    <div className="flex gap-3 px-5 py-4 border-t border-border"><button onClick={onClose} className="flex-1 bg-muted rounded-xl py-2.5 font-semibold">Annuler</button><button onClick={create} disabled={loading||!form.nom.trim()} className="flex-1 bg-accent-500 disabled:bg-gray-200 rounded-xl py-2.5 font-bold">{loading?'Création...':'Créer et sélectionner'}</button></div>
  </div></div>
}

// ── Inline Service Selector ──────────────────────────────────────────────────
function ServiceSelectorModal({ onSelect, onClose }: { onSelect: (s: ServicePOS) => void; onClose: () => void }) {
  const [services, setServices] = useState<ServicePOS[]>([])

  useEffect(() => {
    loadData('Chargement services', () => api.servicesPosList(), { silent: true }).then(s => {
      if (s) setServices(s as ServicePOS[])
    })
  }, [])

  const colors = [
    'bg-green-50 border-green-300 hover:bg-green-100',
    'bg-red-50 border-red-300 hover:bg-red-100',
    'bg-orange-50 border-orange-300 hover:bg-orange-100',
    'bg-violet-50 border-violet-300 hover:bg-violet-100',
  ]

  return (
    <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50">
      <div className="bg-white rounded-2xl shadow-2xl w-[420px] animate-slide-in">
        <div className="flex items-center justify-between px-6 py-4 border-b border-border">
          <h2 className="font-bold text-base flex items-center gap-2">
            <Zap size={16} className="text-accent-500" />
            Choisir un service
          </h2>
          <button onClick={onClose} className="text-text-muted hover:text-text-primary">✕</button>
        </div>
        <div className="p-6 grid gap-3">
          {services.map((svc, i) => (
            <button
              key={svc.id}
              onClick={() => onSelect(svc)}
              className={`flex items-center gap-4 p-4 rounded-xl border-2 font-semibold text-left transition-all ${colors[i % colors.length]}`}
            >
              <span className="text-2xl">{svc.id === 'svc-autre' ? '🧰' : '🏦'}</span>
              <div>
                <div className="font-bold text-text-primary">{svc.nom}</div>
                <div className="text-xs text-text-muted">
                  {svc.id === 'svc-autre' ? 'Prix libre + note avec suggestions' : `Code: ${svc.code_barre}`}
                </div>
              </div>
            </button>
          ))}
          {services.length === 0 && (
            <p className="text-center text-text-muted text-sm py-4">Chargement...</p>
          )}
        </div>
      </div>
    </div>
  )
}
