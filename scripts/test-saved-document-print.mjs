import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import ts from 'typescript'
const source = readFileSync(new URL('../src/renderer/src/lib/savedDocumentPrintHtml.tsx', import.meta.url), 'utf8')
const { outputText } = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } })
function fixture({ status = 'ACTIF', snapshot = '{"company_name":"Saved company"}', lines = [{ id: 'line', designation: 'Saved product', numero_serie: 'SAVED-SN' }] } = {}) {
  const calls = []; let rendered
  const exports = {}
  const api = {
    documentsGet: async id => { calls.push(['document', id]); return { id, numero: 'SAVED-NUMBER', type_document: 'FACTURE_VENTE', statut: status, layout_snapshot: snapshot, total_ttc: 119 } },
    documentsGetLignes: async id => { calls.push(['lines', id]); return lines },
    settingsGetAll: async () => { calls.push(['live-settings']); return { company_name: 'Live company' } },
  }
  runInNewContext(outputText, { exports, window: { api }, document: { createElement: () => ({ innerHTML: '' }) }, require: name => {
    if (name === 'react') return { createElement: (_, props) => props }
    if (name === 'react-dom/client') return { createRoot: host => ({ render: props => { rendered = props; host.innerHTML = 'FULL-INVOICE' }, unmount() {} }) }
    if (name === 'react-dom') return { flushSync: fn => fn() }
    if (name.endsWith('InvoicePrintTemplate')) return { default: {} }
    if (name.endsWith('invoiceLineCalc')) return { normalizeInvoiceLine: line => line, applyTotalsToDoc: doc => doc }
    if (name.endsWith('printHtml')) return { wrapPrintHtml: html => `<html>${html}</html>` }
    throw Error(name)
  } })
  return { print: exports.savedDocumentPrintHtml, calls, rendered: () => rendered }
}
test('prints persisted document number, saved lines and SN using its layout snapshot', async () => {
  const app = fixture()
  assert.equal(await app.print('saved-id'), '<html>FULL-INVOICE</html>')
  assert.equal(app.rendered().doc.numero, 'SAVED-NUMBER')
  assert.equal(app.rendered().lignes[0].numero_serie, 'SAVED-SN')
  assert.equal(app.rendered().settings.company_name, 'Saved company')
  assert.ok(!app.calls.some(([kind]) => kind === 'live-settings'))
})
test('corrupt old layout snapshot falls back to live settings without failing the document', async () => {
  const app = fixture({ snapshot: '{broken' })
  await app.print('id')
  assert.equal(app.rendered().settings.company_name, 'Live company')
})
test('cancelled or empty documents are rejected before printing', async () => {
  for (const options of [{ status: 'ANNULE' }, { status: 'REVOQUE' }, { lines: [] }]) {
    const app = fixture(options)
    await assert.rejects(() => app.print('id'))
    assert.equal(app.rendered(), undefined)
  }
})
