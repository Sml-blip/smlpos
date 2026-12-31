import {test} from 'node:test'
import assert from 'node:assert/strict'
import {DatabaseSync} from 'node:sqlite'
import {readFileSync} from 'node:fs'
import ts from 'typescript'
function load(file,imports={}) {
 const out={}
 const js=ts.transpileModule(readFileSync(file,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText
 new Function('exports','require',js)(out,key=>imports[key]??requireForTest(key))
 return out
}
function requireForTest(key){if(key==='node:crypto')return requireCrypto;throw Error(key)}
const requireCrypto=await import('node:crypto')
const tournament=load('src/main/gameTournament.ts')
const game=load('src/main/game.ts',{'./gameTournament':tournament})
test('132 players make 51 click-to-pick draws and ordered podium',()=>{
 const roster=Array.from({length:132},(_,i)=>({id:'p'+i,name:'Client '+i,hint:'Achat'}))
 let t=tournament.startTournament(roster)
 assert.equal(t.stages[0].pools.length,33)
 assert.equal(t.stages[0].pools.flatMap(p=>p.matches).length,33)
 for(let stage=0;stage<4;stage++){
  for(const m of t.stages[stage].pools.flatMap(p=>p.matches))t=tournament.pick(t,m.id)
  assert.throws(()=>tournament.pick(t,t.stages[stage].pools[0].matches[0].id),/déjà validé/)
  t=tournament.advance(t)
 }
 assert.equal(t.finished,true)
 assert.equal(tournament.matchCount(t),51)
 assert.equal(t.stages[1].pools.length,11)
 assert.equal(t.stages[2].pools.length,4)
 assert.equal(t.stages[3].pools.length,1)
 assert.equal(new Set(t.podium).size,3)
 assert.deepEqual(t.eligible,roster.map(p=>p.id))
})
test('reset keeps 132 registered participants and archives match state',()=>{
 const db=new DatabaseSync(':memory:')
 db.transaction=fn=>({immediate(...args){db.exec('BEGIN IMMEDIATE');try{const r=fn(...args);db.exec('COMMIT');return r}catch(e){db.exec('ROLLBACK');throw e}}})
 db.exec(`CREATE TABLE ventes(id TEXT,type TEXT DEFAULT 'VENTE',type_vente TEXT DEFAULT 'TICKET',statut TEXT DEFAULT 'ACTIVE');
 CREATE TABLE lignes_vente(vente_id TEXT,designation TEXT);
 CREATE TABLE reparations(id TEXT,total_final REAL,notes_technicien TEXT,type_appareil TEXT,description_panne TEXT);`)
 const g=game.createGame(db)
 g.toggle(true)
 const add=db.prepare("INSERT INTO ventes(id) VALUES(?)")
 for(let i=0;i<132;i++){const id='v'+i;add.run(id);g.join(id,'Client '+i,'+1555'+String(i).padStart(8,'0'))}
 assert.equal(g.state().count,132)
 const started=g.competition('start','')
 assert.equal(started.tournament.roster.length,132)
 assert.ok(!JSON.stringify(started.tournament).includes('+1555'))
 assert.equal(g.state().accepting,false)
 const oldId=started.tournament.id
 const first=started.tournament.stages[0].pools[0].matches[0].id
 const picked=g.competition('pick',oldId,first).tournament
 assert.ok(picked.stages[0].pools[0].matches[0].winner)
 assert.equal(game.createGame(db).state(true).tournament.stages[0].pools[0].matches[0].winner,
   picked.stages[0].pools[0].matches[0].winner)
 assert.equal(g.reset().count,132)
 assert.equal(g.state().accepting,true)
 assert.ok(db.prepare('SELECT state FROM game_tournaments WHERE id=?').get(oldId))
 assert.equal(g.competition('start','').tournament.roster.length,132)
})
