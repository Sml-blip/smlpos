import type { cashMargins } from '../lib/cashMargins'

export default function CashMargins({ data }: { data: ReturnType<typeof cashMargins> }) {
  if (!data) return null
  return <details className="mb-3 rounded-xl border border-border bg-accent-50 p-3 text-xs">
    <summary className="cursor-pointer font-bold">{data.title}</summary>
    <p className="my-2 text-text-secondary">{data.note}</p>
    <div className="max-h-56 overflow-auto"><table className="w-full text-right tabular-nums">
      <thead className="sticky top-0 bg-muted"><tr>{data.headers.map(h => <th key={h} className="p-2 first:text-left">{h}</th>)}</tr></thead>
      <tbody>{data.rows.map((row,i) => <tr key={i} className="border-t border-border">{row.map((v,j) => <td key={j} className="p-2 first:text-left last:font-bold">{v}</td>)}</tr>)}</tbody>
    </table></div>
  </details>
}
