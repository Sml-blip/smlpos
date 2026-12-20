import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import ts from 'typescript'

const source = readFileSync('src/renderer/src/modules/documents/DocumentsTab.tsx', 'utf8')
const file = ts.createSourceFile('DocumentsTab.tsx', source, ts.ScriptTarget.Latest, true)
const controls = []
function visit(node) {
  if ((ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) &&
      ['input', 'button'].includes(node.tagName.getText())) controls.push(node)
  ts.forEachChild(node, visit)
}
visit(file)

test('preview allows document filters, viewing, calendar, closing, printing and PDF', () => {
  for (const action of ['setSubTab(', 'setSearch(', 'setDateFrom(', 'setDateTo(', 'moveMonth(',
    'onOpen(report)', 'setPreviewDoc(d)', '=> setPreviewDoc(null)', 'printDoc(', 'exportSingleDoc(',
    'saveBalanceReport(', 'printFullHtmlDocument(']) {
    const matches = controls.filter(node => node.getText().includes(action))
    assert.ok(matches.length, action)
    for (const node of matches) assert.match(node.getText(), /data-preview-allowed="true"/)
  }
  assert.match(source, /<iframe sandbox="".*srcDoc=/)
})

test('mutating document controls are not rendered in preview', () => {
  for (const action of ['createBlCopy(', 'startEdit(', 'marquerRecu(', 'setRevoquerDoc(d)', 'setCancelDoc(']) {
    const matches = controls.filter(node => node.getText().includes(action))
    assert.ok(matches.length, action)
    for (const node of matches) {
      assert.doesNotMatch(node.getText(), /data-preview-allowed/)
      let parent = node.parent
      while (parent && !ts.isJsxExpression(parent)) parent = parent.parent
      assert.match(parent.getText(), /^\{!previewMode &&/)
    }
  }
})
