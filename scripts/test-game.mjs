import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { createRequire } from 'node:module'
import {readFileSync} from 'node:fs'
import ts from 'typescript'
const req=createRequire(import.meta.url)
const page=readFileSync('src/main/gamePage.html','utf8')
function load(name,imports={}){
 const js=ts.transpileModule(readFileSync('src/main/'+name+'.ts','utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText
 const out={}
 new Function('exports','require',js)(out,key=>imports[key]??req(key))
 return out
}
const game=load('game',{'./gameTournament':load('gameTournament')})
function fixture(){
 const db=new DatabaseSync(':memory:')
 db.transaction=fn=>({immediate(...args){
   db.exec('BEGIN IMMEDIATE')
   try{const result=fn(...args);db.exec('COMMIT');return result}catch(e){db.exec('ROLLBACK');throw e}
 }})
 db.exec(`CREATE TABLE ventes(id TEXT PRIMARY KEY, type TEXT DEFAULT 'VENTE',type_vente TEXT DEFAULT 'TICKET',statut TEXT DEFAULT 'ACTIVE');
 CREATE TABLE lignes_vente(vente_id TEXT,designation TEXT);
 CREATE TABLE reparations(id TEXT PRIMARY KEY,total_final REAL,notes_technicien TEXT,type_appareil TEXT,description_panne TEXT);
 CREATE TABLE app_settings(key TEXT,value TEXT);
 INSERT INTO app_settings VALUES('caisse_interne_pin','test');
 INSERT INTO ventes(id) VALUES ('1'),('2'),('3'),('4'),('5'),('6');
 INSERT INTO lignes_vente VALUES('1','Cable');
 UPDATE ventes SET type_vente='DEVIS' WHERE id='6'`)
 return db
}
test('eligibility, stale windows, durable full ranking, explicit redraw',()=>{
 const db=fixture(),g=game.createGame(db)
 assert.equal(g.state().enabled,false)
 g.toggle(true)
 assert.throws(()=>g.change('draw','',''))
 assert.throws(()=>g.join('6','A','22123456'))
 assert.throws(()=>g.join('1','A','xx'))
 g.join('1','A','22 123 456')
 assert.equal(g.state().recent[0].hint,'Cable')
 g.join('2','A','+216 22123456')
 g.join('3','B','00216 50123456')
 g.join('4','C','98123456')
 g.join('5','D','41123456')
 assert.equal(g.state().count,4)
 g.change('draw','','')
 const d=g.state(true).result
 assert.equal(d.podium.length,3)
 assert.ok(!JSON.stringify(d).includes('22123456'))
 assert.throws(()=>g.join('1','A','22123456'))
 assert.throws(()=>g.change('draw','',''))
 g.toggle(false);g.toggle(true)
 assert.deepEqual(game.createGame(db).state(true).result,d)
 const saved=JSON.parse(db.prepare('SELECT result FROM game_draws').get().result)
 assert.equal(saved.ranking.length,4)
 assert.deepEqual(saved.ranking.map(p=>p.id).sort(),saved.eligible.sort())
 assert.deepEqual(saved.ranking.slice(0,3).map(p=>p.id),d.podium.map(p=>p.id))
 g.change('redraw',d.id,'')
 assert.throws(()=>g.change('redraw',d.id,''))
 assert.equal(db.prepare('SELECT COUNT(*) n FROM game_draws').get().n,2)
})
test('withdrawal, cancellation and small podium',()=>{
 const db=fixture(),g=game.createGame(db)
 g.toggle(true)
 g.join('1','A','22123456')
 g.join('2','B','22123457')
 g.join('3','C','22123458')
 g.change('remove','',g.state().recent[0].id)
 db.exec("UPDATE ventes SET statut='ANNULEE' WHERE id='1'")
 g.change('draw','','')
 assert.deepEqual(g.state(true).result.podium.map(p=>p.name),['B'])
})
test('paid repair enters draw once; unpaid repair is excluded',()=>{
 const db=fixture(),g=game.createGame(db)
 g.toggle(true)
 db.exec(`INSERT INTO reparations VALUES
 ('r1',90,'[SMLPOS_PAYMENT]{"paid":true}','PC','Écran'),
 ('r2',90,'[SMLPOS_PAYMENT]{"paid":false}','Téléphone','Écran')`)
 assert.equal(g.join('r1','Client','22444555','REPARATION').count,1)
 assert.match(g.state().recent[0].hint,/Réparation · PC/)
 assert.throws(()=>g.join('r2','Autre','22555666','REPARATION'),/non payée/)
 assert.equal(g.join('r1','Client','22444555','REPARATION').count,1)
 g.change('draw','','')
 assert.equal(g.state(true).result.podium.length,1)
 db.exec("UPDATE reparations SET notes_technicien='[SMLPOS_PAYMENT]{\"paid\":false}' WHERE id='r1'")
 assert.equal(g.state().count,1) // frozen draw stays unchanged
})
test('reset reopens registration, preserves sales and draw history across restart',()=>{
 const db=fixture(),g=game.createGame(db)
 g.toggle(true)
 g.join('1','A','22123456')
 g.change('draw','','')
 const saved=db.prepare('SELECT result FROM game_draws').get().result
 const sales=db.prepare('SELECT * FROM ventes').all()
 assert.equal(g.reset().count,1)
 const next=game.createGame(db)
 assert.equal(next.state().accepting,true)
 assert.equal(next.state(true).result,null)
 assert.equal(next.join('2','A','22123456').count,1)
 assert.equal(db.prepare('SELECT result FROM game_draws').get().result,saved)
 assert.deepEqual(db.prepare('SELECT * FROM ventes').all(),sales)
 assert.equal(next.reset().count,1)
})
test('authenticated loopback server and browser page',async()=>{
 new Function(page.split('<script>')[1].split('</script>')[0])
 const handlers={}
 let stop,url
 load('gameServer',{'./game':game,'./gamePage.html?raw':{default:page},electron:{
  ipcMain:{handle:(k,h)=>handlers[k]=h},app:{on:(_,h)=>stop=h},shell:{openExternal:u=>url=new URL(u)}
 }}).setupGame(fixture())
 try{
  handlers['game:toggle']({},true)
  await assert.rejects(handlers['game:admin']({},'wrong'))
  await handlers['game:admin']({},'test')
  assert.equal(url.hostname,'127.0.0.1')
  assert.equal((await fetch(url.origin+'/state')).status,403)
  const headers={Authorization:'Bearer '+url.hash.slice(1),Origin:url.origin}
  const firstUrl=url.href
  await handlers['game:admin']({},'test')
  assert.equal(url.href,firstUrl)
  assert.equal((await fetch(url.origin+'/state',{headers})).status,200)
  handlers['game:join']({},'1','A','22123456')
  const draw=await fetch(url.origin+'/action?action=draw',{method:'POST',headers})
  assert.equal((await draw.json()).result.count,1)
  assert.equal((await fetch(url.origin+'/action?action=draw',{method:'POST',headers})).status,409)
  assert.throws(()=>handlers['game:reset']({},'wrong'),/PIN incorrect/)
  assert.equal(handlers['game:state']().locked,true)
  assert.equal(handlers['game:reset']({},'test').accepting,true)
  await assert.rejects(fetch(url.origin+'/state',{headers}))
 }finally{stop()}
})
