import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import ts from 'typescript'
function load(file) {
  const exports = {}
  const js = ts.transpileModule(readFileSync(file,'utf8'), {compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText
  new Function('exports','require',js)(exports,()=>({formatPrice:n=>n.toFixed(3),formatDate:String}))
  return exports
}
const {installProductCosts,productMargins}=load('src/main/productMargins.ts')
const {cashMargins}=load('src/renderer/src/lib/cashMargins.ts')
const {buildBalanceReport}=load('src/renderer/src/lib/reportPdf.ts')
test('purchase snapshots, discounts, cancelled sales, service exclusion, morning + evening',()=>{
  const db=new DatabaseSync(':memory:')
  db.exec(`CREATE TABLE produits(id TEXT,prix_achat REAL,prix_achat_ttc REAL,tva_achat_pct REAL);
    CREATE TABLE ventes(id TEXT,shift_id TEXT,type TEXT,type_vente TEXT,statut TEXT,total_ttc REAL);
    CREATE TABLE lignes_vente(vente_id TEXT,produit_id TEXT,designation TEXT,quantite INTEGER,total_ligne REAL);
    INSERT INTO produits VALUES('p',10,NULL,19);
    INSERT INTO ventes VALUES('a','am','VENTE','TICKET','ACTIVE',36),('b','pm','VENTE','FACTURE','ACTIVE',20),('c','pm','VENTE','TICKET','ANNULEE',500);`)
  installProductCosts(db)
  db.exec(`INSERT INTO lignes_vente VALUES('a','p','<Cable>',2,30),('a',NULL,'Service',1,10);
    UPDATE produits SET prix_achat_ttc=13;
    INSERT INTO lignes_vente VALUES('b','p','<Cable>',1,20),('c','p','<Cable>',1,500);`)
  const am=productMargins(db,'am'),pm=productMargins(db,'pm')
  assert.equal(am.length,1);assert.equal(am[0].purchase,23800);assert.equal(am[0].sale,27000)
  const m=cashMargins(JSON.stringify({productSessions:[am,pm]}))
  assert.deepEqual(m.rows[0],['<Cable>','3','36.800','47.000','-10.200','10.200'])
  assert.match(m.title,/10.200/)
  const html=buildBalanceReport('Rapport','',[],[],m)
  assert.match(html,/&lt;Cable&gt;/);assert.match(html,/10.200/)
  assert.match(cashMargins({productSessions:[am,null]}).title,/partiel/)
  assert.equal(cashMargins('{}'),null)
})
