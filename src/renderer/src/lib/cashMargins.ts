import { formatPrice } from './utils'

type Line = { id: string; name: string; qty: number; purchase: number | null; sale: number }
export function cashMargins(input: unknown) {
  let summary
  try { summary = typeof input === 'string' ? JSON.parse(input) : input } catch { return null }
  const sessions: (Line[] | null)[] = summary?.productSessions ?? [summary?.productMargins]
  if (!sessions.some(Array.isArray)) return null
  const products = new Map<string, Line>()
  for (const lines of sessions) for (const line of lines ?? []) {
    const row = products.get(line.id)
    if (!row) products.set(line.id, { ...line })
    else {
      row.qty += line.qty
      row.sale += line.sale
      row.purchase = row.purchase == null || line.purchase == null ? null : row.purchase + line.purchase
    }
  }
  const money = (n: number) => formatPrice(n / 1000)
  let total = 0
  let partial = sessions.some(s => !Array.isArray(s))
  const rows = Array.from(products.values(), p => {
    if (p.purchase == null) partial = true
    else total += p.sale - p.purchase
    return [p.name, String(p.qty), p.purchase == null ? '—' : money(p.purchase), money(p.sale),
      p.purchase == null ? '—' : money(p.purchase - p.sale), p.purchase == null ? '—' : money(p.sale - p.purchase)]
  })
  const title = `Bénéfice produits TTC${partial ? ' (partiel)' : ''} : ${money(total)} · Achat − vente : ${money(-total)}`
  const note = 'Bénéfice = vente TTC après remises − achat TTC, hors charges.' +
    (partial ? ' Coûts ou sessions indisponibles exclus du total.' : '')
  return { title, note, headers: ['Produit', 'Qté', 'Achat TTC', 'Vente TTC', 'Achat − vente', 'Bénéfice'], rows }
}
