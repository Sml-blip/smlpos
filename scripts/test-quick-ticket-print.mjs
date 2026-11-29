import { readFileSync } from 'node:fs'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import ts from 'typescript'

const source = readFileSync(new URL('../src/renderer/src/lib/quickTicketPrint.ts', import.meta.url), 'utf8')
const { outputText } = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } })
const { quickTicketPrint } = await import(`data:text/javascript;base64,${Buffer.from(outputText).toString('base64')}`)
function fixture(settings = { impression_printer_ticket: 'Thermal', impression_largeur: '80' }) {
  const calls = []
  return { calls, api: {
    settingsGetAll: async () => settings,
    getPrinters: async () => [{ name: 'Thermal' }, { name: 'Office A4' }],
    printContent: async (...args) => { calls.push(args); return { success: true } },
  } }
}
test('one click submits full ticket silently to remembered thermal printer without popups', async () => {
  const { api, calls } = fixture()
  assert.equal((await quickTicketPrint(api, 'sale-1', () => '<html>FULL TICKET</html>')).success, true)
  assert.equal(calls.length, 1)
  assert.equal(calls[0][0], '<html>FULL TICKET</html>')
  assert.equal(calls[0][1], 'Thermal')
  assert.deepEqual(calls[0][2], { pageSize: '80mm', silent: true, printBackground: true, color: false, copies: 1, timeoutMs: 90000 })
})
test('missing or unavailable saved printer never falls back to another device', async () => {
  for (const printer of ['', 'Missing']) {
    const { api, calls } = fixture({ impression_printer_ticket: printer })
    assert.equal((await quickTicketPrint(api, 'missing', () => 'ticket')).success, false)
    assert.equal(calls.length, 0)
  }
})
test('58mm setting is respected', async () => {
  const { api, calls } = fixture({ impression_printer_ticket: 'Thermal', impression_largeur: '58' })
  await quickTicketPrint(api, '58', () => 'ticket')
  assert.equal(calls[0][2].pageSize, '58mm')
})
test('concurrent clicks on the same sale submit at most one job', async () => {
  const { api, calls } = fixture()
  const first = quickTicketPrint(api, 'same-sale', () => 'ticket')
  const second = await quickTicketPrint(api, 'same-sale', () => 'ticket')
  await first
  assert.equal(second.busy, true)
  assert.equal(calls.length, 1)
})
test('lost IPC reply is uncertain and never automatically retried', async () => {
  const { api } = fixture()
  let submissions = 0
  api.printContent = async () => { submissions++; throw new Error('reply lost') }
  const result = await quickTicketPrint(api, 'uncertain', () => 'ticket')
  assert.equal(result.uncertain, true)
  assert.equal(submissions, 1)
})
test('settings failure and blank content never submit a job', async () => {
  const { api, calls } = fixture()
  assert.equal((await quickTicketPrint(api, 'blank', () => ' ')).success, false)
  api.settingsGetAll = async () => { throw new Error('settings unavailable') }
  const result = await quickTicketPrint(api, 'settings', () => 'ticket')
  assert.equal(result.success, false)
  assert.equal(result.uncertain, undefined)
  assert.equal(calls.length, 0)
})
