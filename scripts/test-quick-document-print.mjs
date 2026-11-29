import { readFileSync } from 'node:fs'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import ts from 'typescript'
const source = readFileSync(new URL('../src/renderer/src/lib/quickDocumentPrint.ts', import.meta.url), 'utf8')
const { outputText } = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } })
const { quickDocumentPrint } = await import(`data:text/javascript;base64,${Buffer.from(outputText).toString('base64')}`)
function fixture() {
  const calls = []
  return { calls, api: {
    settingsGetAll: async () => ({ impression_printer_a4: 'Office A4' }),
    getPrinters: async () => [{ name: 'Office A4' }, { name: 'Other' }],
    printContent: async (...args) => { calls.push(args); return { success: true } },
  } }
}
test('invoice, BL and quote each print one complete document to saved A4 device without dialog', async () => {
  for (const type of ['FACTURE_VENTE', 'BON_LIVRAISON', 'DEVIS']) {
    const { api, calls } = fixture()
    let saved = false
    const result = await quickDocumentPrint(api, type, async () => { saved = true; return `<html>${type} SAVED-NUMBER full-lines</html>` })
    assert.equal(result.success, true)
    assert.equal(saved, true)
    assert.equal(calls.length, 1)
    assert.ok(calls[0][0].includes('SAVED-NUMBER full-lines'))
    assert.equal(calls[0][1], 'Office A4')
    assert.deepEqual(calls[0][2], { pageSize: 'A4', silent: true, printBackground: true, color: true, copies: 1, timeoutMs: 90000 })
  }
})
test('missing saved printer does not create a document or print on default device', async () => {
  const { api, calls } = fixture()
  api.settingsGetAll = async () => ({})
  const result = await quickDocumentPrint(api, 'missing', async () => { throw Error('must not prepare') })
  assert.equal(result.success, false)
  assert.equal(result.uncertain, undefined)
  assert.equal(calls.length, 0)
})
test('repair label and thermal receipt preserve their dedicated printer and paper size', async () => {
  for (const [key, size] of [['impression_printer_label', '40x20mm'], ['impression_printer_ticket', '80mm']]) {
    const { api, calls } = fixture()
    api.settingsGetAll = async () => ({ [key]: 'Repair printer', impression_printer_a4: 'Office A4' })
    api.getPrinters = async () => [{ name: 'Office A4' }, { name: 'Repair printer' }]
    assert.equal((await quickDocumentPrint(api, size, async () => '<html>repair</html>', key, size)).success, true)
    assert.equal(calls[0][1], 'Repair printer')
    assert.equal(calls[0][2].pageSize, size)
  }
})
test('save failure or empty document never submits a print job', async () => {
  const { api, calls } = fixture()
  for (const prepare of [async () => '', async () => { throw Error('save failed') }]) {
    const result = await quickDocumentPrint(api, 'fail', prepare)
    assert.equal(result.success, false)
    assert.equal(result.uncertain, undefined)
  }
  assert.equal(calls.length, 0)
})
test('second simultaneous click cannot create or print a duplicate document', async () => {
  const { api, calls } = fixture()
  let prepares = 0
  const first = quickDocumentPrint(api, 'one', async () => { prepares++; return 'full-document' })
  assert.equal((await quickDocumentPrint(api, 'one', async () => { prepares++; return 'duplicate' })).busy, true)
  await first
  assert.equal(prepares, 1)
  assert.equal(calls.length, 1)
})
test('uncertain IPC result is not retried or silently replaced with a popup', async () => {
  const { api } = fixture()
  let count = 0
  api.printContent = async () => { count++; throw Error('reply lost') }
  const result = await quickDocumentPrint(api, 'unknown', async () => 'document')
  assert.equal(result.uncertain, true)
  assert.equal(count, 1)
})
