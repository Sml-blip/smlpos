import { X, Printer } from 'lucide-react'
import { useState } from 'react'
import type { PrintJob } from '../lib/printManager'
import QuickDocumentPrintButton from './QuickDocumentPrintButton'

export default function QuickPrintJobModal({ job, onClose, onOptions }: {
  job: PrintJob; onClose: () => void; onOptions: () => void
}) {
  const [busy, setBusy] = useState(false)
  return <div className="fixed inset-0 z-[9999] flex items-center justify-center bg-black/50 p-4">
    <section role="dialog" aria-modal="true" aria-labelledby="quick-receipt-title" data-preview-allowed="true" className="w-full max-w-md rounded-2xl border border-border bg-white p-6 shadow-2xl">
      <div className="mb-4 flex items-center justify-between"><h2 id="quick-receipt-title" className="font-bold">Reçu prêt à imprimer</h2><button type="button" disabled={busy} onClick={onClose} aria-label="Fermer le reçu"><X size={18}/></button></div>
      <p className="mb-4 text-xs text-text-secondary">Impression directe sur l’imprimante A4 mémorisée. L’opération est déjà enregistrée : réimprimer ne crée aucun nouveau mouvement.</p>
      <div className="flex flex-col gap-3">
        <QuickDocumentPrintButton jobKey={`receipt-${job.html}`} prepareHtml={async () => job.html} settingsKey={job.settingsKey} pageSize={job.defaultPageSize} onBusyChange={setBusy}/>
        <button type="button" disabled={busy} onClick={onOptions} className="flex items-center justify-center gap-2 rounded-xl border border-border px-4 py-2.5 text-sm font-semibold"><Printer size={15}/>Aperçu / réglages</button>
        <button type="button" disabled={busy} onClick={onClose} className="py-1 text-sm text-text-secondary">Fermer</button>
      </div>
    </section>
  </div>
}
