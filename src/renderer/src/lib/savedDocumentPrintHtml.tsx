import { createElement, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { flushSync } from 'react-dom'
import InvoicePrintTemplate, { type InvoiceCompanySettings } from '../components/InvoicePrintTemplate'
import { applyTotalsToDoc, normalizeInvoiceLine } from './invoiceLineCalc'
import { wrapPrintHtml } from './printHtml'
import type { Document, LigneDocument } from './types'

export function renderFullPrintHtml(content: ReactNode): string {
  const host = document.createElement('div')
  const root = createRoot(host)
  try {
    flushSync(() => root.render(content))
    return wrapPrintHtml(host.innerHTML, 'A4')
  } finally { root.unmount() }
}

/** Always print the persisted document, including its saved number and edits. */
export async function savedDocumentPrintHtml(id: string): Promise<string> {
  const api = window.api
  const doc = await api.documentsGet?.(id) as Document | null
  if (!doc) throw new Error('Document enregistré introuvable')
  if (['ANNULE', 'REVOQUE', 'BROUILLON'].includes(doc.statut)) throw new Error('Document annulé ou non confirmé')
  let snapshot: InvoiceCompanySettings | null = null
  try { snapshot = doc.layout_snapshot ? JSON.parse(doc.layout_snapshot) : null } catch { /* use live settings */ }
  const [rows, settings] = await Promise.all([
    api.documentsGetLignes(id) as Promise<LigneDocument[]>,
    snapshot ? Promise.resolve(snapshot) : api.settingsGetAll(),
  ])
  if (!rows?.length) throw new Error('Aucune ligne dans le document enregistré')
  const lines = rows.map(line => normalizeInvoiceLine({ ...line, reference: line.reference ?? null, numero_serie: line.numero_serie ?? null }))
  return renderFullPrintHtml(createElement(InvoicePrintTemplate, { doc: applyTotalsToDoc(doc, lines), lignes: lines, settings }))
}
