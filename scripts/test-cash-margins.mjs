import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import ts from 'typescript'
function load(file) {
  const exports = {}
  const js = ts.transpileModule(readFileSync(file,'utf8'), {compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText
  new Function('exports','require',js)(exports,()=>({formatPrice:n=>n.toFixed(3)+' DT',formatDate:String}))
  return exports
}
const {installProductCosts,productMargins,withReportMargins}=load('src/main/productMargins.ts')
const {cashMargins}=load('src/renderer/src/lib/cashMargins.ts')
const {buildBalanceReport}=load('src/renderer/src/lib/reportPdf.ts')
test('purchase snapshots, discounts, cancelled sales, service exclusion, morning + evening',()=>{
  const db=new DatabaseSync(':memory:')
  db.exec(`CREATE TABLE produits(id TEXT,prix_achat REAL,prix_achat_ttc REAL,tva_achat_pct REAL);
    CREATE TABLE ventes(id TEXT,shift_id TEXT,type TEXT,type_vente TEXT,statut TEXT,total_ttc REAL);
    CREATE TABLE lignes_facture_fournisseur(facture_id TEXT,produit_id TEXT,nouveau_prix_achat REAL,tva_taux REAL);
    CREATE TABLE factures_fournisseurs(id TEXT,date_facture TEXT,created_at TEXT,statut_paiement TEXT);
    CREATE TABLE lignes_vente(vente_id TEXT,produit_id TEXT,designation TEXT,quantite INTEGER,total_ligne REAL);
    INSERT INTO produits VALUES('p',10,NULL,19);
    INSERT INTO ventes VALUES('a','am','VENTE','TICKET','ACTIVE',36),('b','pm','VENTE','FACTURE','ACTIVE',20),('c','pm','VENTE','TICKET','ANNULEE',500);`)
  db.exec("ALTER TABLE ventes ADD COLUMN created_at TEXT DEFAULT '2026-12-20'")
  installProductCosts(db)
  db.exec(`INSERT INTO lignes_vente VALUES('a','p','<Cable>',2,30),('a',NULL,'Service',1,10);
    UPDATE produits SET prix_achat_ttc=13;
    INSERT INTO lignes_vente VALUES('b','p','<Cable>',1,20),('c','p','<Cable>',1,500);`)
  const am=productMargins(db,'am'),pm=productMargins(db,'pm')
  assert.equal(am.length,1);assert.equal(am[0].purchase,23800);assert.equal(am[0].sale,27000)
  const ops=['a','b'].map(id=>({id,type:'Vente'}))
  const m=cashMargins(JSON.stringify({productSessions:[am,pm]}),ops)
  assert.equal(m.display('a'),'3.200 DT')
  assert.equal(m.display('b'),'7.000 DT')
  assert.equal(m.total,'10.200 DT')
  const html=buildBalanceReport('Rapport','',[],[{saleId:'a',note:'<Cable>'},{saleId:'b'}],m)
  assert.equal(html.split('<table>').length,2)
  assert.match(html,/3.200 DT/)
  assert.match(html,/&lt;Cable&gt;/);assert.match(html,/10.200/)
  assert.match(cashMargins({productSessions:[am,null]},ops).title,/partiel/)
  assert.equal(cashMargins('{}',ops).total,'Indisponible')
  db.exec(`DELETE FROM sale_product_costs;
    INSERT INTO factures_fournisseurs VALUES('old','2026-12-19','2026-12-19','PAYE'),('new','2026-12-21','2026-12-21','PAYE');
    INSERT INTO lignes_facture_fournisseur VALUES('old','p',12,19),('new','p',25,19);`)
  const saved={summary_json:'{"productMargins":[{"purchase":null}]}',shift_id:'am'}
  const recovered=withReportMargins(db,saved)
  assert.equal(cashMargins(recovered.summary_json,ops).total,'≈ -1.560 DT')
  assert.equal(saved.summary_json,'{"productMargins":[{"purchase":null}]}')
  db.exec('DELETE FROM lignes_facture_fournisseur')
  assert.equal(productMargins(db,'am')[0].purchase,26000)
  db.exec('DELETE FROM produits')
  assert.equal(cashMargins({productMargins:productMargins(db,'am')},ops).display('a'),'Coût absent')
})
