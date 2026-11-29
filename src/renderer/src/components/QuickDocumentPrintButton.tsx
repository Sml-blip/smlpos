import { useRef, useState } from 'react'
import { CheckCircle, Loader2, Printer, Zap } from 'lucide-react'
import { quickDocumentPrint, type QuickPrintResult } from '../lib/quickDocumentPrint'
import { showToast } from '../lib/toast'

export default function QuickDocumentPrintButton({ jobKey, prepareHtml, disabled, label = 'Impression rapide',
  settingsKey = 'impression_printer_a4', pageSize = 'A4', onBusyChange, onResult }: {
  jobKey: string; prepareHtml: () => Promise<string>; disabled?: boolean; label?: string
  settingsKey?: string; pageSize?: string
  onBusyChange?: (busy: boolean) => void; onResult?: (result: QuickPrintResult) => void
}) {
  const [printing, setPrinting] = useState(false)
  const [sent, setSent] = useState(false)
  const [uncertain, setUncertain] = useState(false)
  const busyRef = useRef(false)
  const print = async () => {
    if (busyRef.current || disabled || uncertain) return
    busyRef.current = true
    setPrinting(true)
    onBusyChange?.(true)
    try {
      const result = await quickDocumentPrint(window.api, jobKey, prepareHtml, settingsKey, pageSize)
      if (result.busy) return
      if (result.success) { setSent(true); showToast('success', 'Document envoyé à la file d’impression') }
      else if (result.uncertain) {
        setUncertain(true)
        showToast('error', 'Envoi non confirmé : vérifiez la file Windows avant de réimprimer depuis Aperçu / réglages.')
      } else showToast('error', result.error || 'Impression impossible')
      onResult?.(result)
    } finally {
      busyRef.current = false
      setPrinting(false)
      onBusyChange?.(false)
    }
  }
  return <button type="button" disabled={disabled || printing || uncertain} onClick={() => void print()} aria-busy={printing}
    title="Envoie un exemplaire à l’imprimante mémorisée sans autre fenêtre"
    data-idle={!disabled && !printing && !sent && !uncertain}
    className="quick-ticket-print flex items-center justify-center gap-2 rounded-xl border border-accent-400 bg-accent-500 px-4 py-2.5 text-sm font-bold text-text-primary transition-colors hover:bg-accent-600 disabled:opacity-50">
    <span className="quick-ticket-icon inline-flex" aria-hidden="true">{printing ? <Loader2 size={16} className="animate-spin motion-reduce:animate-none"/> : sent ? <CheckCircle size={16}/> : <Printer size={16}/>}</span>
    {printing ? 'Préparation / envoi…' : uncertain ? 'Vérifiez la file Windows' : sent ? 'Réimprimer' : label}
    {!printing && !sent && !uncertain && <Zap size={13} aria-hidden="true"/>}
  </button>
}
