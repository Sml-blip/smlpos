import { useEffect, useRef, useState } from 'react'
import { Download, FileSpreadsheet, FileText, Info, Upload, X, Check, ArrowRight, CheckCircle2, Loader2, Package, RotateCcw, ShieldCheck, Search } from 'lucide-react'
import { inventoryPdf, inventoryWorkbook, readInventoryCorrection, type CorrectionRow } from '../lib/inventoryExport'
import { formatPrice } from '../lib/utils'

type Session = { id: string; created_at: string }
export default function InventoryExportModal({ onClose, onUpdated }: { onClose: () => void; onUpdated: () => void }) {
  const [tab, setTab] = useState<'quick' | 'correction'>('quick')
  const [filter, setFilter] = useState('ALL')
  const [format, setFormat] = useState('xlsx')
  const [sessions, setSessions] = useState<Session[]>([])
  const [loadingSessions, setLoadingSessions] = useState(true)
  const [stats, setStats] = useState<{ count: number; units: number; total: number } | null>(null)
  const [preview, setPreview] = useState<{ id: string; rows: CorrectionRow[] } | null>(null)
  const [applied, setApplied] = useState<CorrectionRow[]>([])
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')
  const [cancelId, setCancelId] = useState<string | null>(null)
  const [dragging, setDragging] = useState(false)
  const [search, setSearch] = useState('')
  const lock = useRef(false), input = useRef<HTMLInputElement>(null), dialogRef = useRef<HTMLElement>(null)
  const session = sessions[0]
  const displayRows = preview?.rows ?? applied
  const visibleRows = displayRows.filter(r => r.nom.toLocaleLowerCase().includes(search.toLocaleLowerCase()))
  const step = preview || applied.length ? 3 : session ? 2 : 1
  const added = displayRows.reduce((sum, r) => sum + Math.max(0, r.delta), 0)
  const removed = displayRows.reduce((sum, r) => sum + Math.max(0, -r.delta), 0)
  const run = async (action: () => Promise<void>) => {
    if (lock.current) return
    lock.current = true; setBusy(true); setError(''); setMessage('')
    try { await action() } catch (e) { setError(e instanceof Error ? e.message : String(e)) }
    finally { lock.current = false; setBusy(false) }
  }
  const refresh = async () => setSessions(await window.api.inventory.list())
  useEffect(() => {
    let live = true
    window.api.inventory.list().then(rows => {
      if (!live) return
      setSessions(rows)
      if (rows.length) setTab('correction')
    }).catch(e => { if (live) setError(String(e)) }).finally(() => { if (live) setLoadingSessions(false) })
    return () => { live = false }
  }, [])
  useEffect(() => {
    let live = true
    setStats(null)
    window.api.inventory.export(filter).then(rows => {
      if (live) setStats({ count: rows.length, units: rows.reduce((n, p) => n + p.stock_actuel, 0), total: rows.reduce((n, p) => n + (p.prix_achat ?? 0) * p.stock_actuel, 0) })
    }).catch(e => { if (live) setError(String(e)) })
    return () => { live = false }
  }, [filter])
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null
    dialogRef.current?.focus()
    return () => previous?.focus()
  }, [])
  const saveExcel = async (rows: Parameters<typeof inventoryWorkbook>[0], id?: string) => {
    if (!window.api.exportsSaveExcel) throw new Error('Export Excel indisponible. Relancez l’application.')
    const types = new Set(rows.map(p => p.type))
    const label = types.size === 1 ? rows[0]?.type : 'F-NF'
    return window.api.exportsSaveExcel(inventoryWorkbook(rows, id), `${id ? 'correction' : 'inventaire'}-${label}-${new Date().toISOString().slice(0, 10)}.xlsx`)
  }
  const exportFile = (paper = false) => run(async () => {
    setPreview(null); setApplied([]); setSearch('')
    if (tab === 'correction' && !paper) {
      const created = await window.api.inventory.create(filter)
      try {
        const result = await saveExcel(created.rows, created.id)
        if (!result?.success) {
          await window.api.inventory.cancel(created.id)
          if (!result?.canceled) throw new Error(result?.error || 'Export non enregistré')
        } else setMessage('Fichier enregistré. Complétez la colonne jaune, puis déposez votre Excel ici.')
      } finally { await refresh() }
    } else {
      const rows = await window.api.inventory.export(filter)
      if (!rows.length) throw new Error('Aucun produit avec stock pour ce filtre.')
      const result = paper || format === 'pdf'
        ? await window.api.reportsSavePdf(inventoryPdf(rows, paper), paper ? 'feuille-de-comptage.pdf' : 'inventaire.pdf')
        : await saveExcel(rows)
      if (result?.success) setMessage(`${rows.length} produits exportés. Votre stock n’a pas été modifié.`)
      else if (!result?.canceled) throw new Error(result?.error || 'Export impossible')
    }
  })
  const importFile = (file?: File) => run(async () => {
    if (!file) return
    if (!/\.xlsx$/i.test(file.name)) throw new Error('Choisissez le fichier Excel .xlsx exporté par SMLPOS.')
    if (file.size > 20 * 1024 * 1024) throw new Error('Fichier limité à 20 Mo.')
    const parsed = readInventoryCorrection(await file.arrayBuffer())
    const rows = await window.api.inventory.preview(parsed.id, parsed.changes)
    setPreview({ id: parsed.id, rows }); setApplied([]); setSearch(''); setCancelId(null)
  })
  const confirm = () => run(async () => {
    if (!preview) return
    const result = await window.api.inventory.apply(preview.id, preview.rows)
    setApplied(result); setPreview(null); onUpdated()
    setMessage('Corrections enregistrées. Les ventes et retours intermédiaires ont été conservés.')
    await refresh()
  })
  const switchTab = (next: typeof tab) => { setTab(next); setError(''); setMessage(''); setCancelId(null) }
  const primaryLabel = tab === 'quick' ? `Exporter en ${format === 'xlsx' ? 'Excel' : 'PDF'}` : applied.length && !preview ? 'Terminer' : preview ? `Appliquer ${preview.rows.length} correction${preview.rows.length > 1 ? 's' : ''}` : session ? 'Choisir mon Excel corrigé' : 'Télécharger l’Excel de correction'
  const primary = () => {
    if (tab === 'quick') void exportFile()
    else if (applied.length && !preview) onClose()
    else if (preview) void confirm()
    else if (session) input.current?.click()
    else void exportFile()
  }
  return <div className="fixed inset-0 z-[100] bg-black/50 backdrop-blur-sm flex items-center justify-center p-3 sm:p-6" onClick={() => !busy && onClose()}>
    <section ref={dialogRef} tabIndex={-1} role="dialog" aria-modal="true" aria-labelledby="inventory-export-title" aria-busy={busy} className="bg-surface text-text-primary rounded-3xl border border-border shadow-2xl w-full max-w-5xl max-h-[92vh] flex flex-col overflow-hidden outline-none" onClick={e => e.stopPropagation()} onKeyDown={e => {
      if (e.key === 'Escape' && !busy) { e.stopPropagation(); onClose() }
      if (e.key === 'Tab') {
        const elements = Array.from(dialogRef.current?.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled):not(.hidden), summary, [tabindex="0"]') || [])
        const first = elements[0], last = elements[elements.length - 1]
        if (e.shiftKey && (document.activeElement === first || document.activeElement === dialogRef.current)) { e.preventDefault(); last?.focus() }
        else if (!e.shiftKey && (document.activeElement === last || document.activeElement === dialogRef.current)) { e.preventDefault(); first?.focus() }
      }
    }}>
      <header className="px-5 sm:px-7 py-5 border-b border-border flex items-center justify-between gap-3">
        <div className="flex items-center gap-3"><span className="p-3 rounded-2xl bg-accent-50"><Package size={22}/></span><div><h2 id="inventory-export-title" className="text-xl font-bold">Export & inventaire</h2><p className="text-sm text-text-muted mt-1">Consulter votre stock ou corriger un écart, en toute clarté.</p></div></div>
        <button aria-label="Fermer" disabled={busy} onClick={onClose} className="p-2 hover:bg-muted disabled:opacity-50 rounded-full"><X size={20}/></button>
      </header>
      <div className="px-5 sm:px-7 pt-5 grid grid-cols-2 gap-3" aria-label="Choisir une opération">
        {([['quick', Download, 'Export rapide', 'Un fichier à consulter ou à imprimer'], ['correction', RotateCcw, 'Corriger l’inventaire', 'Un comptage guidé avec validation']] as const).map(([id, Icon, title, subtitle]) => <button key={id} disabled={busy} aria-pressed={tab === id} onClick={() => switchTab(id)} className={`text-left rounded-2xl border-2 p-3 sm:p-4 transition-colors ${tab === id ? 'border-accent-500 bg-accent-50' : 'border-border hover:bg-muted'}`}><span className="flex items-center gap-2 font-bold text-sm"><Icon size={18}/>{title}{id === 'correction' && sessions.length > 0 && <span className="ml-auto text-xs rounded-full bg-amber-100 text-amber-900 px-2 py-0.5">En cours</span>}</span><span className="hidden sm:block text-xs text-text-secondary mt-2">{subtitle}</span></button>)}
      </div>
      <div className="px-5 sm:px-7 py-5 overflow-auto min-h-0 space-y-4">
        {tab === 'correction' && <ol className="grid grid-cols-3 gap-2" aria-label="Étapes de correction">{['Préparer le fichier', 'Importer les écarts', 'Vérifier et valider'].map((label, i) => <li key={label} aria-current={step === i + 1 ? 'step' : undefined} className={`flex items-center gap-2 rounded-xl p-2.5 text-xs sm:text-sm ${step === i + 1 ? 'bg-accent-50 font-semibold' : 'text-text-muted'}`}><span className={`rounded-full w-6 h-6 shrink-0 flex items-center justify-center ${step > i + 1 ? 'bg-green-100 text-green-800' : 'border border-border'}`}>{step > i + 1 ? <Check size={14}/> : i + 1}</span>{label}</li>)}</ol>}
        {error && <div role="alert" className="rounded-2xl bg-red-50 text-red-800 border border-red-200 p-4 text-sm"><p className="font-semibold">L’opération n’a pas abouti</p><p className="mt-1">{error}</p></div>}
        {message && <p role="status" className="rounded-2xl bg-green-50 text-green-900 border border-green-200 p-3 text-sm flex gap-2"><CheckCircle2 size={18} className="shrink-0"/>{message}</p>}
        {tab === 'correction' && displayRows.length > 0 ? <div className="space-y-4">
          <div className="flex items-center justify-between flex-wrap gap-3"><div><h3 className="font-bold text-lg">{preview ? 'Vérifiez avant de confirmer' : 'Votre inventaire est corrigé'}</h3><p className="text-sm text-text-muted mt-1">{displayRows.length} produits concernés : <span className="text-green-700 font-semibold">+{added}</span> / <span className="text-red-600 font-semibold">−{removed}</span> unités.</p></div>{preview && <button disabled={busy} className="rounded-full border border-border bg-muted hover:bg-accent-50 px-4 py-2 text-sm font-semibold disabled:opacity-50 flex items-center gap-2 text-xs" onClick={() => run(async () => { const rows = await window.api.inventory.preview(preview.id, preview.rows); setPreview({ id: preview.id, rows }) })}><RotateCcw size={14}/>Actualiser les stocks</button>}</div>
          <label className="flex items-center gap-2 border border-border rounded-xl px-3 py-2"><Search size={16} className="text-text-muted"/><input aria-label="Rechercher dans les corrections" className="bg-transparent outline-none text-sm w-full" value={search} onChange={e => setSearch(e.target.value)} placeholder="Rechercher un produit dans les corrections…"/></label>
          <div className="overflow-auto max-h-72 rounded-2xl border border-border"><table className="w-full text-sm"><thead className="sticky top-0 bg-muted"><tr>{['Produit', 'Stock exporté', 'Opérations depuis', 'Stock actuel', 'Votre écart', 'Stock final'].map(t => <th key={t} className="text-left px-3 py-3 whitespace-nowrap">{t}</th>)}</tr></thead><tbody>{visibleRows.map(r => <tr key={r.id} className="border-t border-border"><td className="p-3 font-semibold">{r.nom}</td><td className="p-3 tabular-nums text-text-muted">{r.baseline}</td><td className="p-3 tabular-nums">{r.movements > 0 ? '+' : ''}{r.movements}</td><td className="p-3 tabular-nums">{r.before}</td><td className={`p-3 tabular-nums font-semibold ${r.delta > 0 ? 'text-green-700' : 'text-red-600'}`}>{r.delta > 0 ? '+' : ''}{r.delta}</td><td className="p-3 tabular-nums font-bold bg-accent-50">{r.after}</td></tr>)}</tbody></table>{!visibleRows.length && <p className="p-6 text-center text-text-muted">Aucun produit trouvé.</p>}</div>
          <p className="text-xs text-text-muted flex gap-2"><ShieldCheck size={16} className="shrink-0"/>{preview ? 'Rien n’est modifié avant votre confirmation. Si une vente change le stock, actualisez cet aperçu.' : 'Session terminée. Ce fichier ne pourra pas être appliqué une deuxième fois.'}</p>
          {preview && <button disabled={busy} className="text-sm underline text-text-muted" onClick={() => { setPreview(null); setSearch('') }}>Choisir un autre fichier</button>}
        </div> : tab === 'correction' && session ? <div className="space-y-4">
          <div className="rounded-2xl border border-amber-300 bg-amber-50 text-amber-950 p-4 flex gap-3"><FileSpreadsheet size={24} className="shrink-0"/><div><h3 className="font-bold">Reprenez votre comptage en cours</h3><p className="text-sm mt-1">Ouvert le {new Date(session.created_at).toLocaleString('fr-TN')}. Votre session est conservée même après fermeture de SMLPOS.</p><button disabled={busy} className="text-sm underline font-semibold mt-2" onClick={() => run(async () => { const data = await window.api.inventory.get(session.id); const result = await saveExcel(data.rows, session.id); if (result?.error) throw new Error(result.error) })}>Retélécharger le fichier de départ</button></div></div>
          <button disabled={busy} className={`w-full rounded-2xl border-2 border-dashed p-7 text-center transition-colors ${dragging ? 'border-accent-500 bg-accent-50' : 'border-border hover:bg-muted'}`} onClick={() => input.current?.click()} onDragOver={e => { e.preventDefault(); if (!busy) setDragging(true) }} onDragLeave={() => setDragging(false)} onDrop={e => { e.preventDefault(); setDragging(false); if (!busy) void importFile(e.dataTransfer.files[0]) }}><Upload size={28} className="mx-auto mb-3"/><span className="block font-bold">Déposez votre Excel corrigé ici</span><span className="block text-sm text-text-muted mt-2">ou cliquez pour choisir le fichier .xlsx</span></button>
          <div className="rounded-2xl bg-muted p-4 text-sm"><p className="font-semibold">Dans la colonne jaune « ECART (+/−) »</p><p className="mt-1 text-text-secondary"><strong>+2</strong> pour 2 unités en plus, <strong>−1</strong> pour 1 unité manquante. Laissez vide s’il n’y a aucun écart.</p><p className="mt-2 text-xs text-text-muted">Ne remplacez pas STOCK REEL et ne triez pas seulement certaines colonnes. Les ventes et retours intervenus restent pris en compte.</p></div>
          {cancelId === session.id ? <div className="flex gap-3 items-center flex-wrap rounded-xl border border-red-200 p-3 text-sm"><p>Abandonner ce comptage ? Le stock restera inchangé.</p><button disabled={busy} className="rounded-full border border-border bg-muted hover:bg-accent-50 px-4 py-2 text-sm font-semibold disabled:opacity-50 flex items-center gap-2" onClick={() => setCancelId(null)}>Garder la session</button><button disabled={busy} className="text-red-600 font-semibold" onClick={() => run(async () => { await window.api.inventory.cancel(session.id); setCancelId(null); await refresh() })}>Oui, abandonner</button></div> : <button disabled={busy} className="text-xs text-text-muted underline" onClick={() => setCancelId(session.id)}>Abandonner cette session et recommencer</button>}
        </div> : <div className="grid md:grid-cols-[1fr_280px] gap-5">
          <div className="space-y-5"><fieldset><legend className="text-sm font-bold mb-3">1. Quels produits ?</legend><div className="grid grid-cols-3 gap-2">{[['ALL', 'Tous', 'F + NF'], ['F', 'F uniquement', 'Produits F'], ['NF', 'NF uniquement', 'Produits NF']].map(([id, title, subtitle]) => <button key={id} disabled={busy || loadingSessions} aria-pressed={filter === id} onClick={() => setFilter(id)} className={`rounded-2xl border-2 px-2 py-3 text-sm transition-colors ${filter === id ? 'border-accent-500 bg-accent-50' : 'border-border hover:bg-muted'}`}><span className="block font-semibold">{title}</span><span className="block text-xs text-text-muted mt-1">{subtitle}</span></button>)}</div></fieldset>
          {tab === 'quick' ? <fieldset><legend className="text-sm font-bold mb-3">2. Quel format ?</legend><div className="grid grid-cols-2 gap-3">{([['xlsx', 'Excel', 'Pour travailler les données', FileSpreadsheet], ['pdf', 'PDF', 'Pour consulter ou imprimer', FileText]] as const).map(([id, title, subtitle, Icon]) => <button key={id} disabled={busy} aria-pressed={format === id} onClick={() => setFormat(id)} className={`text-left rounded-2xl border-2 p-4 transition-colors ${format === id ? 'border-accent-500 bg-accent-50' : 'border-border hover:bg-muted'}`}><Icon size={24} className="mb-3"/><span className="block font-bold">{title}</span><span className="block text-xs text-text-muted mt-1">{subtitle}</span></button>)}</div></fieldset> : <div className="rounded-2xl bg-muted p-4"><div className="flex items-center gap-2 font-bold text-sm"><FileSpreadsheet size={18}/>Excel guidé pour corriger le stock</div><p className="text-sm text-text-secondary mt-2">Téléchargez le fichier, remplissez les écarts +/−, puis revenez ici pour vérifier les changements.</p><button disabled={busy || !stats?.count} className="text-sm underline mt-3 flex items-center gap-2" onClick={() => exportFile(true)}><FileText size={15}/>Je préfère une feuille PDF pour compter sur papier</button><p className="text-xs text-text-muted mt-2">Le PDF ne s’importe pas. La correction automatique passe par Excel.</p></div>}</div>
          <aside className="rounded-2xl bg-muted border border-border p-5 flex flex-col justify-between"><div><p className="text-xs uppercase tracking-wider text-text-muted font-bold">Contenu du fichier</p><p className="text-4xl font-bold mt-3 tabular-nums">{stats ? stats.count : '…'}</p><p className="text-sm text-text-secondary">produits avec stock</p><div className="border-t border-border mt-5 pt-4 space-y-3 text-sm"><p className="flex justify-between gap-2"><span>Unités en stock</span><strong>{stats?.units ?? '…'}</strong></p><p className="flex justify-between gap-2"><span>Valeur achat HT</span><strong>{stats ? formatPrice(stats.total) : '…'}</strong></p></div></div><p className="text-xs text-text-muted mt-5 flex gap-2"><ShieldCheck size={16} className="shrink-0"/>Stocks à zéro exclus. Exporter ne modifie aucune quantité.</p></aside>
        </div>}
        <details className="text-xs text-text-muted rounded-xl border border-border px-4 py-3"><summary className="cursor-pointer font-semibold flex items-center gap-2"><Info size={15}/>Conseils et protections</summary><div className="mt-3 space-y-2 leading-relaxed"><p>Prix d’achat HT, TVA d’achat et total HT = prix d’achat × stock. Tous les produits du filtre sont inclus, pas seulement la page affichée.</p><p>Pour le comptage, saisissez l’écart par rapport au stock exporté. Si des produits bougent pendant le comptage, tenez-en compte. Les corrections sont ajoutées au stock courant.</p><p>Produits avec numéros de série ou réservés par une avance : utilisez leur gestion dédiée. Les stocks négatifs et les doubles validations sont bloqués.</p></div></details>
      </div>
      <input ref={input} type="file" accept=".xlsx" className="hidden" onChange={e => { const file = e.target.files?.[0]; e.target.value = ''; void importFile(file) }}/>
      <footer className="px-5 sm:px-7 py-4 border-t border-border bg-surface flex items-center justify-between gap-3 shrink-0"><span className="hidden sm:flex items-center gap-2 text-xs text-text-muted"><ShieldCheck size={16}/>{preview ? 'Validation manuelle obligatoire' : 'Vos opérations restent conservées'}</span><div className="flex gap-2 ml-auto"><button disabled={busy} onClick={onClose} className="rounded-full border border-border bg-muted hover:bg-accent-50 px-4 py-2 text-sm font-semibold disabled:opacity-50 flex items-center gap-2">Fermer</button><button disabled={busy || loadingSessions || (tab === 'quick' || (!session && !preview && !applied.length) ? !stats?.count : false)} onClick={primary} className="rounded-full bg-accent-500 hover:bg-accent-600 text-black font-semibold px-5 py-3 disabled:opacity-50 transition-colors flex items-center gap-2">{busy ? <Loader2 size={17} className="animate-spin"/> : preview || applied.length ? <Check size={17}/> : <ArrowRight size={17}/>}<span>{busy ? 'Traitement en cours…' : primaryLabel}</span></button></div></footer>
    </section>
  </div>
}
