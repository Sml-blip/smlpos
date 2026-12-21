import type { cashMargins } from '../lib/cashMargins'
import { formatPrice } from '../lib/utils'

type Operation = {
  id: string; date: string; type: string; operator: string; direction: string; amount: number; note: string
}

export default function CashOperations({ data, operations }: {
  data: ReturnType<typeof cashMargins>; operations: Operation[]
}) {
  return <table className="w-full text-xs">
    <thead className="sticky top-0 bg-muted">
      <tr>{['Date', 'Opération', 'Utilisateur', 'Entrée', 'Sortie', 'Note', 'Bénéfice'].map(label =>
        <th key={label} scope="col" className="p-2 text-left">{label}</th>)}</tr>
    </thead>
    <tbody>
      {operations.map(op => <tr key={op.id} className="border-b border-border">
        <td className="p-2 whitespace-nowrap">{new Date(op.date).toLocaleString('fr-FR', {day:'2-digit',month:'2-digit',hour:'2-digit',minute:'2-digit'})}</td>
        <td className="p-2 font-semibold">{op.type}</td><td className="p-2">{op.operator}</td>
        <td className="p-2 text-right text-green-700">{op.direction === 'ENTREE' ? formatPrice(op.amount) : '—'}</td>
        <td className="p-2 text-right text-red-700">{op.direction === 'SORTIE' ? formatPrice(op.amount) : '—'}</td>
        <td className="p-2 text-text-muted">{op.note}</td>
        <td className="p-2 text-right font-price whitespace-nowrap">{op.type === 'Vente' ? data.display(op.id) : '—'}</td>
      </tr>)}
      {!operations.length && <tr><td colSpan={7} className="p-5 text-center">Aucune opération</td></tr>}
    </tbody>
    <tfoot>
      <tr className="bg-muted font-bold"><th colSpan={6} scope="row" className="p-3 text-left">{data.title}</th>
        <td className="p-3 text-right whitespace-nowrap">{data.total}</td></tr>
      <tr><td colSpan={7} className="p-2 text-text-muted">{data.note}</td></tr>
    </tfoot>
  </table>
}
