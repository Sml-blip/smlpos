import { useEffect, useRef, useState } from 'react';
import { Download, FileSpreadsheet, FileText, Info, Upload, X, Check } from 'lucide-react';
import { inventoryPdf, inventoryWorkbook, readInventoryCorrection, type CorrectionRow } from '../lib/inventoryExport';
export default function InventoryExportModal({ onClose, onUpdated }: {
    onClose: () => void;
    onUpdated: () => void;
}) {
    const [tab, setTab] = useState<'quick' | 'correction'>('quick');
    const [filter, setFilter] = useState('ALL');
    const [format, setFormat] = useState('xlsx');
    const [sessions, setSessions] = useState<{
        id: string;
        created_at: string;
    }[]>([]);
    const [preview, setPreview] = useState<{
        id: string;
        rows: CorrectionRow[];
    } | null>(null);
    const [applied, setApplied] = useState<CorrectionRow[]>([]);
    const displayRows = preview?.rows ?? applied;
    const [busy, setBusy] = useState(false), [message, setMessage] = useState(''), [error, setError] = useState('');
    const lock = useRef(false), input = useRef<HTMLInputElement>(null);
    const dialogRef = useRef<HTMLElement>(null);
    const run = async (action: () => Promise<void>) => {
        if (lock.current)
            return;
        lock.current = true;
        setBusy(true);
        setError('');
        setMessage('');
        try {
            await action();
        }
        catch (e) {
            setError(e instanceof Error ? e.message : String(e));
        }
        finally {
            lock.current = false;
            setBusy(false);
        }
    };
    const refresh = async () => setSessions(await window.api.inventory.list());
    useEffect(() => { refresh().catch(e => setError(String(e))); }, []);
    useEffect(() => {
        const previous = document.activeElement as HTMLElement | null;
        dialogRef.current?.focus();
        return () => previous?.focus();
    }, []);
    const saveExcel = async (rows: Parameters<typeof inventoryWorkbook>[0], id?: string) => {
        if (!window.api.exportsSaveExcel)
            throw new Error('Export Excel indisponible. Relancez l’application.');
        return window.api.exportsSaveExcel(inventoryWorkbook(rows, id), `${id ? 'correction' : 'inventaire'}-${filter}-${new Date().toISOString().slice(0, 10)}.xlsx`);
    };
    const exportFile = () => run(async () => {
        setPreview(null);
        setApplied([]);
        if (tab === 'correction' && format === 'xlsx') {
            const session = await window.api.inventory.create(filter);
            try {
                const result = await saveExcel(session.rows, session.id);
                if (!result?.success) {
                    await window.api.inventory.cancel(session.id);
                    if (!result?.canceled)
                        throw new Error(result?.error || 'Export non enregistré');
                }
                else
                    setMessage('Excel enregistré. La session reste disponible après redémarrage. Remplissez ECART (+/-), puis importez le fichier ici.');
            }
            finally {
                await refresh();
            }
        }
        else {
            const rows = await window.api.inventory.export(filter);
            if (!rows.length)
                throw new Error('Aucun produit avec stock pour ce filtre.');
            const result = format === 'xlsx' ? await saveExcel(rows) : await window.api.reportsSavePdf(inventoryPdf(rows, tab === 'correction'), 'inventaire.pdf');
            if (result?.success)
                setMessage(`${rows.length} produits exportés. Aucun stock modifié.`);
            else if (!result?.canceled)
                throw new Error(result?.error || 'Export impossible');
        }
    });
    const importFile = (file?: File) => run(async () => {
        if (!file)
            return;
        setPreview(null);
        setApplied([]);
        if (file.size > 20 * 1024 * 1024)
            throw new Error('Fichier limité à 20 Mo.');
        const parsed = readInventoryCorrection(await file.arrayBuffer());
        const rows = await window.api.inventory.preview(parsed.id, parsed.changes);
        setPreview({ id: parsed.id, rows });
        setMessage('Vérifiez le stock courant et le résultat. Aucun changement avant votre confirmation.');
    });
    return <div className="fixed inset-0 z-[100] bg-black/50 flex items-center justify-center p-4" onClick={() => !busy && onClose()}>
    <section ref={dialogRef} tabIndex={-1} role="dialog" aria-modal="true" aria-labelledby="inventory-export-title" className="bg-surface text-text-primary rounded-3xl border border-border shadow-2xl w-full max-w-5xl max-h-[92vh] flex flex-col" onClick={e => e.stopPropagation()} onKeyDown={e => {
            if (e.key === 'Escape' && !busy) {
                e.stopPropagation();
                onClose();
            }
            if (e.key === 'Tab') {
                const elements = Array.from(dialogRef.current?.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled):not(.hidden), [tabindex="0"]') || []);
                const first = elements[0], last = elements[elements.length - 1];
                if (e.shiftKey && (document.activeElement === first || document.activeElement === dialogRef.current)) {
                    e.preventDefault();
                    last?.focus();
                }
                else if (!e.shiftKey && (document.activeElement === last || document.activeElement === dialogRef.current)) {
                    e.preventDefault();
                    first?.focus();
                }
            }
        }}>
      <header className="p-5 border-b border-border flex items-center justify-between"><div><h2 id="inventory-export-title" className="text-lg font-bold flex gap-2 items-center"><Download size={20}/> Exporter l’inventaire</h2><p className="text-sm text-text-muted mt-1">Votre stock, prêt à consulter ou à vérifier.</p></div><button aria-label="Fermer" disabled={busy} onClick={onClose} className="btn-ghost"><X size={20}/></button></header>
      <div className="p-5 overflow-auto space-y-5">
        <div className="flex gap-2 bg-muted p-1 rounded-2xl" role="tablist" aria-label="Mode d’export">{[['quick', 'Export rapide'], ['correction', 'Corriger l’inventaire']].map(([id, label]) => <button key={id} role="tab" aria-selected={tab === id} disabled={busy} onClick={() => { setTab(id as typeof tab); setPreview(null); }} className={`flex-1 rounded-xl p-3 font-semibold border ${tab === id ? 'bg-accent-50 border-accent-500' : 'border-transparent'}`}>{label}</button>)}</div>
        <div className="grid sm:grid-cols-2 gap-4"><fieldset className="border border-border rounded-2xl p-4"><legend className="px-2 text-sm font-semibold">Produits à inclure</legend><div className="flex gap-2">{[['ALL', 'F + NF'], ['F', 'F seulement'], ['NF', 'NF seulement']].map(([id, label]) => <button key={id} disabled={busy} aria-pressed={filter === id} onClick={() => setFilter(id)} className={`rounded-xl border px-3 py-2 text-sm ${filter === id ? 'border-accent-500 bg-accent-50' : 'border-border'}`}>{label}</button>)}</div></fieldset>
        <fieldset className="border border-border rounded-2xl p-4"><legend className="px-2 text-sm font-semibold">Format</legend><div className="flex gap-2">{[['xlsx', 'Excel'], ['pdf', 'PDF']].map(([id, label]) => <button key={id} disabled={busy} aria-pressed={format === id} onClick={() => setFormat(id)} className={`flex items-center gap-2 rounded-xl border px-5 py-2 ${format === id ? 'border-accent-500 bg-accent-50' : 'border-border'}`}>{id === 'xlsx' ? <FileSpreadsheet size={18}/> : <FileText size={18}/>} {label}</button>)}</div></fieldset></div>
        <div className="rounded-2xl border border-blue-300 bg-blue-50 text-blue-950 p-4 flex gap-3 text-sm"><Info className="shrink-0" size={20}/><div><p className="font-semibold">{tab === 'quick' ? 'Exporter sans modifier le stock' : 'Comment corriger sans perdre les ventes ?'}</p><p className="mt-1">{tab === 'quick' ? 'Tous les produits actifs du filtre sont exportés, pas seulement la page affichée. Les stocks à zéro sont toujours exclus. Prix d’achat HT et TVA d’achat.' : 'Dans Excel, saisissez uniquement un écart entier (+2 ou -1) dans la colonne jaune. Ne saisissez pas un nouveau stock. L’écart est ajouté au stock courant : les ventes, retours et achats réalisés depuis l’export restent conservés.'}</p>{tab === 'correction' && <p className="mt-2">Comptez par rapport au stock de référence indiqué. Si des articles bougent pendant le comptage, tenez-en compte dans votre écart. Le PDF sert au comptage papier ; seul l’Excel de session est réimportable. Pour les produits S/N, utilisez la gestion des numéros de série.</p>}</div></div>
        <button disabled={busy} onClick={exportFile} className="btn-primary flex items-center gap-2"><Download size={18}/>{busy ? 'Traitement…' : tab === 'correction' && format === 'xlsx' ? 'Ouvrir une session et exporter Excel' : `Exporter ${format === 'pdf' ? 'PDF' : 'Excel'}`}</button>
        {tab === 'correction' && <div className="border border-border rounded-2xl p-4 space-y-3"><div className="flex justify-between items-center flex-wrap gap-3"><h3 className="font-semibold">Sessions de correction en attente ({sessions.length})</h3><button disabled={busy} className="btn-secondary flex gap-2 items-center" onClick={() => input.current?.click()}><Upload size={16}/>Importer l’Excel corrigé</button><input ref={input} type="file" accept=".xlsx" className="hidden" onChange={e => { const file = e.target.files?.[0]; e.target.value = ''; void importFile(file); }}/></div><p className="text-xs text-text-muted">Les sessions restent ouvertes jusqu’à validation ou annulation. Exporter ne modifie jamais le stock.</p>{sessions.map(s => <div key={s.id} className="border-t border-border py-2 flex justify-between items-center gap-2"><span className="text-sm">{new Date(s.created_at).toLocaleString('fr-TN')} <span className="text-text-muted">({s.id.slice(0, 8)})</span></span><div className="flex gap-3"><button disabled={busy} className="text-sm text-accent-600" onClick={() => run(async () => { const data = await window.api.inventory.get(s.id); const result = await saveExcel(data.rows, s.id); if (result?.error)
        throw new Error(result.error); })}>Retélécharger</button><button disabled={busy} className="text-sm text-red-600" onClick={() => run(async () => { if (!window.confirm('Annuler cette session ? Aucun stock ne sera modifié.'))
        return; await window.api.inventory.cancel(s.id); setPreview(null); await refresh(); })}>Annuler la session</button></div></div>)}</div>}
        {error && <p role="alert" className="rounded-xl bg-red-50 text-red-800 border border-red-200 p-3">{error}</p>}{message && <p role="status" className="rounded-xl bg-green-50 text-green-900 border border-green-200 p-3">{message}</p>}
        {displayRows.length > 0 && <div className="space-y-3">
          <h3 className="font-bold">{preview ? 'Prévisualisation avant validation' : 'Corrections appliquées'} — {displayRows.length} produits</h3>
          <div className="overflow-auto max-h-80 rounded-xl border border-border">
            <table className="w-full text-sm">
              <thead className="sticky top-0 bg-muted"><tr>{['Produit', 'Stock exporté', 'Mouvements depuis export', 'Stock avant', 'Écart saisi', 'Stock après'].map(t => <th key={t} className="text-left p-3">{t}</th>)}</tr></thead>
              <tbody>{displayRows.map(r => <tr key={r.id} className="border-t border-border"><td className="p-3">{r.nom}</td>{[r.baseline, r.movements, r.before, r.delta, r.after].map((v, i) => <td key={i} className={`p-3 tabular-nums ${i === 4 ? 'font-bold text-green-700' : ''}`}>{v}</td>)}</tr>)}</tbody>
            </table>
          </div>
          {preview && <div className="flex gap-3 flex-wrap">
            <button disabled={busy} className="btn-secondary" onClick={() => run(async () => {
              const rows = await window.api.inventory.preview(preview.id, preview.rows)
              setPreview({id:preview.id,rows})
            })}>Actualiser le stock courant</button>
            <button disabled={busy} className="btn-primary flex items-center gap-2" onClick={() => run(async () => {
              const result = await window.api.inventory.apply(preview.id, preview.rows)
              setApplied(result)
              setPreview(null)
              onUpdated()
              setMessage(`${result.length} produits corrigés. Session clôturée ; le même fichier ne peut pas être appliqué deux fois.`)
              await refresh()
            })}><Check size={18}/>Confirmer les corrections</button>
          </div>}
        </div>}
      </div><footer className="p-4 border-t border-border flex justify-end"><button disabled={busy} onClick={onClose} className="btn-secondary">Fermer</button></footer>
    </section>
  </div>;
}
