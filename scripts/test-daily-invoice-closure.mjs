import {readFileSync} from 'node:fs'
import {DatabaseSync} from 'node:sqlite'
import {randomUUID} from 'node:crypto'
import {test} from 'node:test'
import assert from 'node:assert/strict'
import ts from 'typescript'

// Exercise the actual main-process invoice function and closure IPC callback.
const source=readFileSync(new URL('../src/main/index.ts',import.meta.url),'utf8')
const ast=ts.createSourceFile('index.ts',source,ts.ScriptTarget.Latest,true)
let invoiceNode,closeNode
function visit(node){
  if(ts.isFunctionDeclaration(node)&&node.name?.text==='createDailyFactureF')invoiceNode=node
  if(ts.isCallExpression(node)&&node.arguments[0]?.text==='shifts:close')closeNode=node.arguments[1]
  ts.forEachChild(node,visit)
}
visit(ast)
assert.ok(invoiceNode);assert.ok(closeNode)
const compile=text=>ts.transpileModule(text,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText
function fixture(session='SOIR'){
  const db=new DatabaseSync(':memory:')
  db.exec(`CREATE TABLE shifts(id TEXT PRIMARY KEY,session_type TEXT,started_at TEXT,ended_at TEXT,operateur_nom TEXT,fond_de_caisse REAL,solde_theorique REAL,notes_cloture TEXT);
    CREATE TABLE rapports_caisse(id TEXT PRIMARY KEY,numero TEXT,shift_id TEXT UNIQUE,date_journal TEXT,session_type TEXT,operateur TEXT,started_at TEXT,ended_at TEXT,fond_de_caisse REAL,total_entrees REAL,total_sorties REAL,solde_theorique REAL,solde_reel REAL,ecart REAL,notes TEXT,summary_json TEXT,operations_json TEXT,created_at TEXT);
    CREATE TABLE produits(id TEXT PRIMARY KEY,tva_taux REAL,stock_actuel INTEGER);
    CREATE TABLE ventes(id TEXT PRIMARY KEY,type TEXT,type_vente TEXT,a_facture INTEGER,created_at TEXT,statut TEXT,total_ttc REAL);
    CREATE TABLE lignes_vente(vente_id TEXT,produit_id TEXT,designation TEXT,quantite REAL,prix_unitaire REAL,remise_pct REAL,total_ligne REAL,type_produit TEXT);
    CREATE TABLE factures_clients(vente_id TEXT);
    CREATE TABLE app_settings(key TEXT PRIMARY KEY,value TEXT,updated_at TEXT);
    CREATE TABLE documents(id TEXT PRIMARY KEY,numero TEXT UNIQUE,type_document TEXT,statut TEXT,shift_id TEXT,vente_id TEXT,fournisseur_id TEXT,client_id TEXT,client_nom TEXT,client_tel TEXT,client_adresse TEXT,client_matricule TEXT,total_ht REAL,total_tva REAL,total_ttc REAL,statut_paiement TEXT,montant_paye REAL,date_echeance TEXT,layout_snapshot TEXT,contenu_json TEXT,ht_7 REAL,tva_7 REAL,ht_19 REAL,tva_19 REAL,created_at TEXT,updated_at TEXT);
    CREATE TABLE lignes_document(id TEXT PRIMARY KEY,document_id TEXT,produit_id TEXT,designation TEXT,quantite REAL,prix_unitaire REAL,remise_pct REAL,tva_taux REAL,total_ht REAL,total_tva REAL,total_ttc REAL,type_produit TEXT);
    INSERT INTO produits VALUES('p',19,5);
    INSERT INTO ventes VALUES('f','VENTE','TICKET',0,'2026-12-15T10:00:00','ACTIVE',119),('nf','VENTE','TICKET',0,'2026-12-15T11:00:00','ACTIVE',40),('manual','VENTE','FACTURE',1,'2026-12-15T12:00:00','ACTIVE',99),('cancel','VENTE','TICKET',0,'2026-12-15T13:00:00','ANNULEE',50);
    INSERT INTO lignes_vente VALUES('f','p','Eligible',1,119,0,119,'F'),('nf','p','NF',1,40,0,40,'NF'),('manual','p','Manuelle',1,99,0,99,'F'),('cancel','p','Annulee',1,50,0,50,'F');`)
  db.prepare('INSERT INTO shifts VALUES(?,?,?,?,?,?,?,?)').run('shift',session,'2026-12-15T17:00:00',null,'Agent',100,null,null)
  let depth=0
  db.transaction=fn=>()=>{
    const savepoint=`test_${depth++}`;db.exec(`SAVEPOINT ${savepoint}`)
    try{const value=fn();db.exec(`RELEASE ${savepoint}`);depth--;return value}
    catch(e){db.exec(`ROLLBACK TO ${savepoint}; RELEASE ${savepoint}`);depth--;throw e}
  }
  const money3=n=>Math.round((Number(n)||0)*1000)/1000
  const events=[];const log=e=>events.push(e);const sync=()=>{}
  const invoice=new Function('db','money3','randomUUID','addActivityLog','enqueueSync',compile(invoiceNode.getText(ast))+'; return createDailyFactureF')(db,money3,randomUUID,log,sync)
  const close=new Function('db','money3','randomUUID','addActivityLog','enqueueSync','createDailyFactureF',compile('const close = '+closeNode.getText(ast))+'; return close')(db,money3,randomUUID,log,sync,invoice)
  const payload={ended_at:'2026-12-15T23:00:00Z',solde_theorique:219,rapport:{session_type:session,total_entrees:119,total_sorties:0,solde_reel:119,operations:[],summary:{}}}
  return {db,close,payload,events}
}
test('evening closure automatically confirms one eligible daily invoice without changing cash or stock',()=>{
  const {db,close,payload}=fixture()
  const result=close(null,'shift',payload)
  assert.equal(result.success,true);assert.equal(result.dailyInvoice.success,true)
  const doc=db.prepare("SELECT * FROM documents WHERE type_document='FACTURE_JOURNALIERE_F'").get()
  assert.equal(doc.statut,'ACTIF');assert.equal(doc.client_nom,'Client Passager')
  assert.equal(doc.total_ttc,119);assert.equal(doc.total_ht,100);assert.equal(doc.total_tva,19)
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM lignes_document').get().n,1)
  assert.equal(db.prepare('SELECT stock_actuel FROM produits').get().stock_actuel,5)
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM ventes').get().n,4)
  assert.equal(result.report.total_entrees,119)
})
test('morning closure creates report but no daily invoice',()=>{
  const {db,close,payload}=fixture('MATIN');const result=close(null,'shift',payload)
  assert.equal(result.dailyInvoice,null);assert.equal(db.prepare('SELECT COUNT(*) AS n FROM documents').get().n,0)
  assert.equal(result.report.session_type,'MATIN')
})
test('closure retry reuses daily invoice instead of duplicating it',()=>{
  const {db,close,payload}=fixture();const first=close(null,'shift',payload);const second=close(null,'shift',payload)
  assert.equal(first.dailyInvoice.documentId,second.dailyInvoice.documentId)
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM documents').get().n,1)
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM rapports_caisse').get().n,1)
})
test('no eligible F sales skips invoice and still closes the day',()=>{
  const {db,close,payload}=fixture();db.exec("DELETE FROM lignes_vente WHERE vente_id='f'")
  const result=close(null,'shift',payload)
  assert.equal(result.dailyInvoice.skipped,true);assert.equal(result.success,true)
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM documents').get().n,0)
})
test('ticket sales already converted manually or covered by legacy invoices are excluded',()=>{
  const {db,close,payload}=fixture()
  db.exec("INSERT INTO documents(id,numero,type_document,statut,vente_id) VALUES('manual-doc','MANUAL','FACTURE_VENTE','ACTIF','f')")
  assert.equal(close(null,'shift',payload).dailyInvoice.skipped,true)
  db.exec("DELETE FROM documents; INSERT INTO factures_clients VALUES('f')")
  assert.equal(close(null,'shift',payload).dailyInvoice.skipped,true)
})
test('late closure invoices the shift business day, not the next calendar day',()=>{
  const {close,payload}=fixture();payload.ended_at='2026-12-16T01:00:00Z'
  assert.equal(close(null,'shift',payload).dailyInvoice.localDate,'2026-12-15')
})
test('invoice write failure rolls back closure and report atomically',()=>{
  const {db,close,payload}=fixture()
  db.exec("CREATE TRIGGER refuse_daily BEFORE INSERT ON documents BEGIN SELECT RAISE(ABORT,'test failure'); END")
  assert.throws(()=>close(null,'shift',payload),/facture journalière impossible/)
  assert.equal(db.prepare('SELECT ended_at FROM shifts').get().ended_at,null)
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM rapports_caisse').get().n,0)
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM documents').get().n,0)
})
