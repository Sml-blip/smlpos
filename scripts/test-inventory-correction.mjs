import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { createRequire } from 'node:module'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import ts from 'typescript'
const require = createRequire(import.meta.url)
function load(path) {
  const source = readFileSync(new URL(path, import.meta.url), 'utf8')
  const {outputText} = ts.transpileModule(source, {compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}})
  const module = {exports:{}}
  new Function('require','module','exports',outputText)(require,module,module.exports)
  return module.exports
}
const {inventoryService} = load('../src/main/inventoryCorrection.ts')
const {inventoryWorkbook,readInventoryCorrection,inventoryPdf} = load('../src/renderer/src/lib/inventoryExport.ts')
const XLSX = require('xlsx')
function fixture() {
  const db = new DatabaseSync(':memory:')
  db.exec(`CREATE TABLE produits(id TEXT PRIMARY KEY,nom TEXT,reference TEXT,code_barre TEXT,categorie TEXT,type TEXT,prix_achat REAL,tva_achat_pct REAL,stock_actuel INTEGER,has_serial_number INTEGER,actif INTEGER,updated_at TEXT);
  CREATE TABLE serial_numbers(produit_id TEXT);
  CREATE TABLE avances_clients(statut TEXT,type_avance TEXT,produit_id TEXT,produits_json TEXT);
  INSERT INTO produits VALUES('p','Produit','REF','001234','Divers','F',10,19,10,0,1,NULL),('n','NF','N',NULL,'Divers','NF',5,0,3,0,1,NULL),('z','Zero','Z',NULL,'Divers','F',1,0,0,0,1,NULL);`)
  db.transaction = fn => () => { db.exec('BEGIN'); try {const result=fn();db.exec('COMMIT');return result}catch(e){db.exec('ROLLBACK');throw e} }
  return {db, service:inventoryService(db)}
}
test('exports all nonzero active products with independent F/NF filters',()=>{
  const {service}=fixture()
  assert.deepEqual(service.products('F').map(p=>p.id),['p'])
  assert.deepEqual(service.products('NF').map(p=>p.id),['n'])
  assert.equal(service.products('ALL').length,2)
  assert.throws(()=>service.products('bad'))
})
test('signed corrections preserve intervening sales and returns and apply only once',()=>{
  const {db,service}=fixture(), session=service.create('F')
  db.exec("UPDATE produits SET stock_actuel=8 WHERE id='p'")
  const rows=service.preview(session.id,[{id:'p',delta:2}])
  assert.equal(rows[0].baseline,10);assert.equal(rows[0].movements,-2);assert.equal(rows[0].after,10)
  service.apply(session.id,rows)
  assert.equal(db.prepare("SELECT stock_actuel FROM produits WHERE id='p'").get().stock_actuel,10)
  assert.throws(()=>service.apply(session.id,rows))
  assert.equal(service.list().length,0)
})
test('stale preview rejects entire batch without partial changes',()=>{
  const {db,service}=fixture(),session=service.create('ALL')
  const rows=service.preview(session.id,[{id:'p',delta:1},{id:'n',delta:-1}])
  db.exec("UPDATE produits SET stock_actuel=9 WHERE id='p'")
  assert.throws(()=>service.apply(session.id,rows),/changé/)
  assert.equal(db.prepare("SELECT stock_actuel FROM produits WHERE id='n'").get().stock_actuel,3)
  assert.equal(service.list().length,1)
})
test('blocks invalid, duplicate, negative, serialized and reserved corrections',()=>{
  const {db,service}=fixture(),session=service.create('ALL')
  for(const changes of [[{id:'p',delta:-11}],[{id:'p',delta:1.5}],[{id:'unknown',delta:1}],[{id:'p',delta:1},{id:'p',delta:2}]])assert.throws(()=>service.preview(session.id,changes))
  db.exec("UPDATE produits SET has_serial_number=1 WHERE id='p'")
  assert.throws(()=>service.preview(session.id,[{id:'p',delta:1}]),/S\/N/)
  db.exec("INSERT INTO avances_clients VALUES('EN_COURS','PRODUIT','n',NULL)")
  assert.throws(()=>service.preview(session.id,[{id:'n',delta:-1}]),/réservé/)
  db.exec("UPDATE avances_clients SET statut='SOLDE'")
  assert.throws(()=>service.preview(session.id,[{id:'n',delta:-1}]),/réservé/)
  assert.throws(()=>service.preview(session.id,[{id:'n',delta:1,reference:'WRONG'}]),/référence/)
})
test('sessions survive recreation and prevent overlapping counts',()=>{
  const {db,service}=fixture(),session=service.create('F')
  assert.equal(inventoryService(db).get(session.id).rows[0].stock_actuel,10)
  assert.throws(()=>service.create('NF'),/déjà ouverte/)
  service.cancel(session.id)
  assert.equal(service.list().length,0)
  assert.throws(()=>service.preview(session.id,[{id:'p',delta:1}]))
})
test('Excel roundtrip keeps identifiers, leading zeros, formulas, styles and panes',()=>{
  const {service}=fixture(),session=service.create('F')
  const base64=inventoryWorkbook(session.rows,session.id)
  const book=XLSX.read(base64,{type:'base64',cellFormula:true})
  assert.equal(book.Sheets.Inventaire.A2.v,'001234')
  assert.equal(book.Sheets.Inventaire.I2.f,'E2*G2')
  assert.equal(book.Sheets.Inventaire.J2.v,'p')
  const zip=XLSX.CFB.read(base64,{type:'base64'})
  const xml=new TextDecoder().decode(XLSX.CFB.find(zip,'/xl/worksheets/sheet1.xml').content)
  assert.match(xml,/state="frozen"/);assert.match(xml,/s="1"/)
  book.Sheets.Inventaire.H2={t:'s',v:'-2'}
  const parsed=readInventoryCorrection(XLSX.write(book,{type:'array',bookType:'xlsx'}))
  assert.equal(parsed.id,session.id);assert.deepEqual(parsed.changes,[{id:'p',delta:-2,reference:'REF'}])
  book.Sheets.Inventaire.H2={t:'n',v:2,f:'1+1'}
  assert.throws(()=>readInventoryCorrection(XLSX.write(book,{type:'array',bookType:'xlsx'})),/formule/)
})
test('quick Excel and PDF follow the provided eight-column layout',()=>{
  const {service}=fixture(),rows=service.products('F')
  const book=XLSX.read(inventoryWorkbook(rows),{type:'base64'})
  assert.equal(book.Sheets.Inventaire.H1.v,'TOTAL HT');assert.equal(book.Sheets.Inventaire.H2.v,100)
  assert.equal(book.Sheets.Inventaire.F2.v,19)
  const html=inventoryPdf([{...rows[0],nom:'<script>alert(1)</script>'}],true)
  assert.match(html,/&lt;script&gt;/);assert.match(html,/ECART/);assert.match(html,/A4 landscape/)
})

test('browser CFB number-array content is converted to bytes before TextDecoder',()=>{
  const {service}=fixture(),session=service.create('F')
  const originalFind=XLSX.CFB.find
  XLSX.CFB.find=(zip,path)=>{
    const entry=originalFind(zip,path)
    return entry ? {...entry,content:Array.from(entry.content)} : entry
  }
  try {
    for(const id of [undefined,session.id]) {
      const book=XLSX.read(inventoryWorkbook(session.rows,id),{type:'base64'})
      assert.equal(book.Sheets.Inventaire.A2.v,'001234')
      assert.equal(book.Sheets.Inventaire[id?'I2':'H2'].v,100)
    }
  } finally { XLSX.CFB.find=originalFind }
})
