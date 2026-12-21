import { formatPrice } from './utils'

type Operation = { id: string; type: string }
export function cashMargins(input: unknown, operations: Operation[]) {
  let summary
  try { summary = typeof input === 'string' ? JSON.parse(input) : input } catch { summary = null }
  const sessions = Array.isArray(summary?.productSessions) ? summary.productSessions : [summary?.productMargins]
  const sales = new Set(operations.filter(op => op.type === 'Vente').map(op => op.id))
  const values = new Map<string, number>()
  const missing = new Set<string>()
  const estimates = new Set<string>()
  let partial = false
  for (const lines of sessions) {
    if (!Array.isArray(lines)) { partial = true; continue }
    for (const line of lines) {
      if (!line?.saleId) { partial = true; continue }
      if (!sales.has(line.saleId)) continue
      if (!Number.isSafeInteger(line.purchase) || !Number.isSafeInteger(line.sale)) {
        missing.add(line.saleId)
        continue
      }
      if (line.estimated) estimates.add(line.saleId)
      values.set(line.saleId, (values.get(line.saleId) ?? 0) + line.sale - line.purchase)
    }
  }
  const money = (n: number) => formatPrice(n / 1000)
  const total = [...values.values()].reduce((sum, n) => sum + n, 0)
  const incomplete = partial || missing.size > 0
  return {
    display(id: string) {
      const value = values.get(id)
      if (value == null) return missing.has(id) ? 'Coût absent' : '—'
      return (estimates.has(id) ? '≈ ' : '') + money(value) + (missing.has(id) ? '*' : '')
    },
    title: 'Bénéfice total produits TTC' + (incomplete ? ' (partiel)' : ''),
    total: values.size ? (estimates.size ? '≈ ' : '') + money(total) : 'Indisponible',
    note: 'Ventes produits TTC après remises − achats TTC. Hors services et réparations.' +
      (estimates.size ? ' ≈ Coût estimé à partir des achats ou de la fiche produit.' : '') +
      (incomplete ? ' * Données manquantes exclues du calcul.' : '')
  }
}
