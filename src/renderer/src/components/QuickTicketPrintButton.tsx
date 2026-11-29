import { useRef, useState } from 'react'
import { CheckCircle, Loader2, Printer, Zap } from 'lucide-react'
import type { CartItem, Vente } from '../lib/types'
import { buildReceiptTicketHtml } from '../lib/ticketHtml'
import { quickTicketPrint } from '../lib/quickTicketPrint'
import { showToast } from '../lib/toast'

export default function QuickTicketPrintButton({ vente, items }: { vente: Vente; items: CartItem[] }) {
  const [printing, setPrinting] = useState(false)
  const [sent, setSent] = useState(false)
  const [uncertain, setUncertain] = useState(false)
  const busyRef = useRef(false)
  const print = async () => {
    if (busyRef.current || uncertain) return
    busyRef.current = true
    setPrinting(true)
    try {
      const result = await quickTicketPrint(window.api, vente.id, () => buildReceiptTicketHtml(vente, items))
      if (result.busy) return
      if (result.success) {
        setSent(true)
        showToast('success', 'Ticket envoyé à la file d’impression')
      } else if (result.uncertain) {
        setUncertain(true)
        showToast('error', 'Envoi non confirmé : vérifiez la file Windows avant de réimprimer depuis Aperçu / réglages.')
      } else showToast('error', result.error || 'Impossible d’imprimer le ticket')
    } finally {
      busyRef.current = false
      setPrinting(false)
    }
  }
  return <div className="w-full">
    <button type="button" onClick={() => void print()} disabled={printing || uncertain} aria-busy={printing}
      title="Envoie un exemplaire à l’imprimante ticket mémorisée, sans ouvrir de fenêtre"
      className="quick-ticket-print flex w-full items-center justify-center gap-2 rounded-xl border border-accent-400 bg-accent-500 px-3 py-3 text-sm font-bold text-text-primary transition-colors hover:bg-accent-600 disabled:opacity-60"
      data-idle={!printing && !sent && !uncertain}>
      <span className="quick-ticket-icon inline-flex" aria-hidden="true">{printing ? <Loader2 size={18} className="animate-spin motion-reduce:animate-none"/> : sent ? <CheckCircle size={18}/> : <Printer size={18}/>}</span>
      {printing ? 'Envoi du ticket…' : uncertain ? 'Vérifiez la file Windows' : sent ? 'Réimprimer le ticket' : 'Impression rapide ticket'}
      {!printing && !sent && !uncertain && <Zap size={14} aria-hidden="true"/>}
    </button>
    <span role="status" className="mt-1 block text-center text-[10px] text-text-muted">{sent ? 'Ticket envoyé à la file · aucun nouvel encaissement' : '1 clic · imprimante mémorisée · sans fenêtre'}</span>
  </div>
}
