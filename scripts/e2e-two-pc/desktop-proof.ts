import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { writeFileSync } from 'node:fs'
import Database from 'better-sqlite3'
import { connectDatabase, initDatabase, closeDatabase } from '../../src/main/db'
import { SeedService } from '../../src/main/seed/service'
import { SeedLedger } from '../../src/main/seed/ledger'
import { captureState, ensureDeviceId, setCaptureState } from '../../src/main/seed/gate'
import { liveIssues } from '../../src/main/seed/monitor'
import { generateWorkload } from './workload.mjs'

async function main(){
 const baseUrl=process.env.SMLPOS_PROOF_URL!,password=process.env.SMLPOS_PROOF_PASSWORD!,root=process.env.SMLSEED_TMP!
 assert.equal(new URL(baseUrl).hostname,'127.0.0.1')
 const phase=process.env.SMLPOS_CRASH_PHASE
 const resumed=phase==='pull' || phase==='recover'
 function stopAt(point:string):never {
  assert.ok(process.send)
  process.send!({point})
  // Block the Electron event loop until the parent forcibly terminates the process.
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,60_000)
  throw Error('Parent failed to kill child')
 }
 const source=connectDatabase()
 if(!resumed)initDatabase()
 const replicaPath=join(root,'replica.db');if(!resumed)await source.backup(replicaPath)
 let replica=new Database(replicaPath);replica.pragma('foreign_keys=ON');replica.pragma('recursive_triggers=ON')
 if(process.env.SMLPOS_PROOF_PC3)assert.equal(ensureDeviceId(source,process.env.SMLPOS_PROOF_PC3),process.env.SMLPOS_PROOF_PC3)
 const ledgers:SeedLedger[]=[]
 const service=(db:()=>Database.Database,name:string,fetchImpl:typeof fetch=fetch)=>{
  const ledger=new SeedLedger(join(root,name+'.ledger.db'));ledgers.push(ledger)
  if(name==='source' && process.env.SMLPOS_PROOF_PC3){
   const id=process.env.SMLPOS_PROOF_PC3
   ledger.set('device_id',id)
   ledger.set('device_key_'+createHash('sha256').update(baseUrl+':'+id).digest('hex'),process.env.SMLPOS_PROOF_SECRET!)
  }
  return new SeedService({liveDb:db,ledger,archiveDir:join(root,name+'-backups'),secrets:{seal:s=>s,open:s=>s},appVersion:'1.9.1039',platform:'win32',legacyQueue:()=>({pending:0,failed:0}),fetchImpl,sleep:async()=>{}})
 }
 let killArmed=false, lostAck=false,interruptReplica=false,duplicateNext=false,seedAbort=true,pullAborts=0,reordered=0
 let delayedReplay: {input: Parameters<typeof fetch>[0]; init?: Parameters<typeof fetch>[1]} | null=null
 let sourceToken=''
 const sourceFetch:typeof fetch=async(input,init)=>{
  const controller=new AbortController()
  if(init?.signal){if(init.signal.aborted)controller.abort();else init.signal.addEventListener('abort',()=>controller.abort(),{once:true})}
  const response=await fetch(input,{...init,signal:controller.signal})
  if(phase==='push' && killArmed && new URL(String(input)).pathname==='/sync2/push' && response.ok){
   const committed=await response.clone().json()
   assert.ok(committed.results.length>0 && committed.results.every((r:any)=>r.status==='applied'))
   stopAt('push-committed-before-ack')
  }
  if(response.ok && new URL(String(input)).pathname==='/auth/login')sourceToken=(await response.clone().json()).accessToken
  if(seedAbort && new URL(String(input)).pathname==='/sync2/seed/batch' && response.ok){
   seedAbort=false;controller.abort();return response
  }
  if(delayedReplay&&new URL(String(input)).pathname==='/sync2/push'){
   const previous=delayedReplay;delayedReplay=null
   const replay=await fetch(previous.input,previous.init);assert.equal(replay.status,200,'delayed push replay failed');reordered++
  }
  if(duplicateNext&&new URL(String(input)).pathname==='/sync2/push'){
   duplicateNext=false
   delayedReplay={input,init}
  }
  if(lostAck&&new URL(String(input)).pathname==='/sync2/push'){lostAck=false;controller.abort();return response}
  return response
 }
 const replicaFetch:typeof fetch=async(input,init)=>{
  const url=new URL(String(input))
  const controller=new AbortController()
  if(init?.signal){if(init.signal.aborted)controller.abort();else init.signal.addEventListener('abort',()=>controller.abort(),{once:true})}
  const response=await fetch(input,{...init,signal:controller.signal})
  if(interruptReplica&&url.pathname==='/sync2/pull'&&Number(url.searchParams.get('since'))>0){
   const chunk=await response.body!.getReader().read();const bytes=chunk.value??new Uint8Array();let first=true;pullAborts++
   return new Response(new ReadableStream({pull(stream){if(first){first=false;stream.enqueue(bytes.slice(0,Math.max(1,Math.floor(bytes.length/2))))}else{controller.abort();stream.error(new TypeError('Synthetic mid-page connection abort'))}}}),{status:response.status,headers:response.headers})
  }
  return response
 }
 const a=service(()=>source,'source',sourceFetch);let b=service(()=>replica,'replica',replicaFetch)
 const count=(db:Database.Database,table:string)=>(db.prepare(`SELECT count(*) n FROM "${table}"`).get() as {n:number}).n
 const balance=(db:Database.Database)=>(db.prepare("SELECT solde_credit n FROM clients WHERE id='proof-client'").get() as {n:number}).n
 const stock=(db:Database.Database)=>(db.prepare("SELECT stock_actuel n FROM produits WHERE id='proof-product'").get() as {n:number}).n
 const clean=(db:Database.Database)=>assert.deepEqual(liveIssues(db),[])
 async function drain(svc:SeedService,db:Database.Database){
  for(let i=0;i<30;i++){const result=await svc.drainLiveChanges();assert.equal(result.error,undefined);assert.equal(result.rejected,0,JSON.stringify(liveIssues(db)));if((await svc.status()).live.pending===0)return}
  throw new Error('Outbox did not drain')
 }
 async function pull(svc:SeedService,db:Database.Database){
  for(let i=0;i<30;i++){const result=await svc.pullLiveChanges();assert.equal(result.rejected,0,JSON.stringify(liveIssues(db)));if(!result.hasMore)return}
  throw new Error('Pull did not finish')
 }
 try{
  if(!resumed){
  source.exec("INSERT INTO clients(id,nom,solde_credit,solde_fidelite) VALUES('proof-client','Synthetic customer',20,0); INSERT INTO produits(id,nom,reference,stock_actuel,prix_vente) VALUES('proof-product','Synthetic product','SYNTHETIC-PROOF',100,12.345); INSERT INTO ventes(id,numero,client_id,total_ttc) VALUES('proof-seeded-sale','SYNTHETIC-OLD','proof-client',12.345); INSERT INTO lignes_vente(id,vente_id,produit_id,designation,quantite,prix_unitaire,total_ligne) VALUES('proof-seeded-line','proof-seeded-sale','proof-product','Synthetic',1,12.345,12.345)")
  await a.registerDevice(baseUrl,'desktop-proof',password,'Synthetic source')
  const report=await a.backupAndCheck();assert.equal(report.status,'passed',JSON.stringify(report.blockers))
  source.exec("UPDATE produits SET stock_actuel=stock_actuel+4 WHERE id='proof-product'; UPDATE clients SET solde_credit=solde_credit+1.25 WHERE id='proof-client'")
  await assert.rejects(a.approve('WRONG'));console.log('PASS wrong approval phrase refused')
  await a.approve('SEED');await a.run();assert.equal((await a.status()).seed.state,'done')
  assert.equal(seedAbort,false);console.log('PASS: connection aborted after server seed batch; retry completed')
  await pull(a,source);assert.equal(stock(source),104);assert.equal(balance(source),21.25)
  lostAck=true;await drain(a,source);await pull(a,source);assert.equal(lostAck,false)
  assert.equal(stock(source),104);assert.equal(balance(source),21.25)
  console.log('PASS: post-snapshot writes survive activation and a lost HTTP acknowledgement')
  console.log('PASS: real-schema source backup, seed batches, verify and activation over HTTP')
  let code=''
  await assert.rejects(b.registerDevice(baseUrl,'desktop-proof',password,'Synthetic replica'),(error:any)=>{
   code=error.message.match(/[a-f0-9]{16}$/)?.[0]??''
   return error.code==='DEVICE_PENDING' && code.length===16
  })
  const pendingId=ledgers[1].get('device_id')
  const approval=await fetch(baseUrl+'/devices/'+pendingId+'/approve',{method:'POST',headers:{'X-Client-Version':'1.9.1039','Content-Type':'application/json',Authorization:'Bearer '+sourceToken},body:JSON.stringify({code})})
  assert.equal(approval.status,200)
  console.log('PASS explicit synthetic PC 3 approval before replica login')
  await b.registerDevice(baseUrl,'desktop-proof',password,'Synthetic replica')
  const identity=captureState(replica,'device_id')
  await b.prepareReplica('JOIN');interruptReplica=true
  await assert.rejects(b.bootstrapReplica(),/Synthetic mid-page connection abort/)
  assert.ok(pullAborts>=1);console.log('PASS: connection aborted mid-pull page; join resumes')
  assert.notEqual(captureState(replica,'bootstrap_complete'),'1')
  assert.equal((replica.prepare("SELECT value FROM app_settings WHERE key='first_touch_pending'").get() as {value:string}).value,'1')
  // Model closing the app mid-download: discard both database and service
  // objects, reopen the persisted files, then resume the same device join.
  ledgers.pop()!.close();replica.close();replica=new Database(replicaPath);replica.pragma('foreign_keys=ON');replica.pragma('recursive_triggers=ON')
  b=service(()=>replica,'replica',replicaFetch)
  await b.registerDevice(baseUrl,'desktop-proof',password,'Synthetic replica')
  interruptReplica=false;await b.bootstrapReplica()
  assert.equal(captureState(replica,'bootstrap_complete'),'1');clean(replica)
  assert.equal((replica.prepare("SELECT value FROM app_settings WHERE key='first_touch_pending'").get() as {value:string}).value,'0')
  console.log('PASS: interrupted download resumes and POS login unlocks only after verification')
  assert.equal(count(replica,'ventes'),count(source,'ventes'));assert.equal(count(replica,'lignes_vente'),count(source,'lignes_vente'))
  assert.equal(stock(replica),104);assert.equal(balance(replica),21.25)
  replica.close();replica=new Database(replicaPath);replica.pragma('foreign_keys=ON');replica.pragma('recursive_triggers=ON')
  assert.equal(captureState(replica,'device_id'),identity)
  b=service(()=>replica,'replica')
  await b.registerDevice(baseUrl,'desktop-proof',password,'Synthetic replica')
  console.log('PASS: fresh replica joins, verifies counts/money, and retains identity after reopen')
  await pull(a,source);clean(source)
  for(const [index,db] of [source,replica].entries())db.transaction(()=>{
   db.prepare("INSERT INTO ventes(id,numero,client_id,total_ttc) VALUES(?,?,?,?)").run('proof-sale-'+index,'SYNTHETIC-PC-'+index,'proof-client',12.345)
   db.prepare("INSERT INTO lignes_vente(id,vente_id,produit_id,designation,quantite,prix_unitaire,total_ligne) VALUES(?,?,?,?,?,?,?)").run('proof-line-'+index,'proof-sale-'+index,'proof-product','Synthetic',1,12.345,12.345)
   db.exec("UPDATE produits SET stock_actuel=stock_actuel-1 WHERE id='proof-product'; UPDATE clients SET solde_credit=solde_credit+12.345 WHERE id='proof-client'")
  })()
  if(phase==='push'){
   killArmed=true
   writeFileSync(join(root,'cursor-before.txt'),String(captureState(replica,'pull_cursor')))
   await drain(a,source)
   throw Error('Push checkpoint was never reached')
  }
  }
  if(resumed){
   const storedCursor=require('node:fs').readFileSync(join(root,'cursor-before.txt'),'utf8')
   assert.match(storedCursor,/^[0-9]+$/)
   const before=Number(storedCursor)
   assert.ok(Number.isSafeInteger(before))
   assert.equal(Number(captureState(replica,'pull_cursor')),before)
   assert.equal(captureState(replica,'apply_mute'),'0')
   assert.equal(stock(replica),103)
   assert.equal(count(replica,'ventes'),2)
   assert.equal(count(replica,'lignes_vente'),2)
   assert.equal(replica.pragma('integrity_check',{simple:true}),'ok')
   assert.equal(source.pragma('integrity_check',{simple:true}),'ok')
   if(phase==='pull'){
    const pending=(source.prepare('SELECT count(*) n FROM outbox WHERE sent_at IS NULL').get() as any).n
    assert.ok(pending>0)
    const retry=await a.drainLiveChanges()
    assert.equal(retry.duplicates,pending)
    assert.equal(retry.applied,0)
    console.log('PASS killed push: original operations retried as duplicates only',pending)
    await drain(a,source);await drain(b,replica)
    replica.function('kill_before_cursor',()=>stopAt('pull-applied-before-cursor'))
    replica.exec("CREATE TEMP TRIGGER kill_pull BEFORE UPDATE ON sync_state WHEN NEW.k='pull_cursor' AND NEW.v<>OLD.v AND EXISTS(SELECT 1 FROM ventes WHERE id='proof-sale-0') BEGIN SELECT kill_before_cursor(); END")
    await pull(b,replica)
    throw Error('Pull checkpoint was never reached')
   }
   console.log('PASS killed pull: previous cursor, local offline ticket and integrity preserved')
  }
  await Promise.all([drain(a,source),drain(b,replica)])
  await pull(a,source);await pull(b,replica)
  for(const db of [source,replica]){clean(db);assert.equal(stock(db),102);assert.equal(balance(db),45.94);assert.equal(count(db,'ventes'),3);assert.equal(count(db,'lignes_vente'),3)}
  await pull(a,source);await pull(b,replica)
  assert.equal(stock(source),102);assert.equal(balance(replica),45.94)
  console.log('PASS: offline sales + lines + stock + balances converge in both directions without replay duplication')
  if(phase==='recover'){
   for(const db of [source,replica]){
    assert.equal((db.prepare('SELECT count(*) n FROM outbox WHERE sent_at IS NULL').get() as any).n,0)
    assert.equal((db.prepare('SELECT count(DISTINCT numero) n FROM ventes').get() as any).n,3)
    assert.equal((db.prepare('SELECT sum(round(total_ttc*1000)) n FROM ventes').get() as any).n,37035)
    assert.equal((db.prepare('SELECT count(*) n FROM pull_rejects').get() as any).n,0)
    assert.deepEqual(db.pragma('foreign_key_check'),[])
   }
   console.log('PASS both reopened clients: 3 sales, 3 lines, 37035 millimes, stock 102, balance 45.94, pending 0, rejects 0')
   return
  }
  const price=(db:Database.Database)=>(db.prepare("SELECT round(prix_vente*1000) n FROM produits WHERE id='proof-product'").get() as {n:number}).n
  source.prepare('UPDATE produits SET prix_vente=? WHERE id=?').run(10.001,'proof-product')
  await drain(a,source);await pull(b,replica);assert.equal(price(replica),10001)
  replica.prepare('UPDATE produits SET prix_vente=? WHERE id=?').run(20.002,'proof-product')
  await drain(b,replica);await pull(a,source);assert.equal(price(source),20002)
  source.prepare('UPDATE produits SET prix_vente=? WHERE id=?').run(30.003,'proof-product')
  await drain(a,source);await pull(b,replica);assert.equal(price(replica),30003)
  console.log('PASS: explicit A→B→A price edits converge in millimes')
  if (process.env.SMLPOS_WORKLOAD_SEED) {
   const seed=Number(process.env.SMLPOS_WORKLOAD_SEED)
   const workload=generateWorkload(seed,200)
   let pending=0,restarts=0
   const flush=async(reverse:boolean)=>{
    if(reverse){await drain(b,replica);await drain(a,source)}else{await drain(a,source);await drain(b,replica)}
    await pull(a,source);await pull(b,replica);pending=0
   }

   // Both terminals open, sell, pay out and close before either reconnects.
   const expectedCash=[110345,67890]
   for(const [i,db] of [source,replica].entries()){
    const id='lab-shift-'+i
    const opening=[100,50][i],cash=[12.345,20.001][i],expense=[2,2.111][i]
    db.prepare("INSERT INTO shifts(id,operateur_nom,fond_de_caisse,started_at) VALUES(?,?,?,?)").run(id,'Lab',opening,'2026-01-01 08:00:00')
    db.prepare("INSERT INTO ventes(id,numero,shift_id,total_ttc,mode_paiement,montant_encaisse_initial) VALUES(?,?,?,?,?,?)").run('lab-ticket-'+i,'LAB-CASH-'+i,id,cash,'ESPECES',cash)
    db.prepare("INSERT INTO sorties_caisse(id,shift_id,montant,note) VALUES(?,?,?,?)").run('lab-exit-'+i,id,expense,'Lab')
    db.prepare("UPDATE shifts SET ended_at=?,solde_declare=? WHERE id=?").run('2026-01-01 18:00:00',expectedCash[i]/1000,id)
   }
   await flush(true)
   for(const db of [source,replica]){
    for(const [i,amount] of expectedCash.entries()){
     const row=db.prepare(`SELECT round(fond_de_caisse*1000) +
       (SELECT sum(round(montant_encaisse_initial*1000)) FROM ventes WHERE shift_id=s.id AND mode_paiement='ESPECES') -
       (SELECT sum(round(montant*1000)) FROM sorties_caisse WHERE shift_id=s.id) AS balance,
       round(solde_declare*1000) AS declared FROM shifts s WHERE id=? AND ended_at IS NOT NULL`).get('lab-shift-'+i)
     assert.deepEqual(row,{balance:amount,declared:amount})
    }
   }
   console.log('PASS both SQLite drawers closed offline and reconciled in millimes',expectedCash)
   for(const item of workload){
    if(item.duplicate)duplicateNext=true
    const db=item.device==='A'?source:replica
    const id=`work-${seed}-${item.index}`
    db.transaction(()=>{
     if(item.kind==='sale'){
      const amount=item.value/1000
      db.prepare('INSERT INTO ventes(id,numero,client_id,total_ttc) VALUES(?,?,?,?)').run(id,`NUM-${seed}-${item.index}`,'proof-client',amount)
      db.prepare('INSERT INTO lignes_vente(id,vente_id,produit_id,designation,quantite,prix_unitaire,total_ligne) VALUES(?,?,?,?,?,?,?)').run(id+'-line',id,'proof-product','Synthetic',1,amount,amount)
      db.prepare('UPDATE produits SET stock_actuel=stock_actuel-1 WHERE id=?').run('proof-product')
     }else if(item.kind==='return'){
      db.prepare('INSERT INTO retours(id,produit_id,designation,quantite,prix_unitaire,type_retour,montant_rembourse) VALUES(?,?,?,?,?,?,?)').run(id,'proof-product','Synthetic',1,item.value/1000,'SANS_PROBLEME',item.value/1000)
      db.prepare('UPDATE produits SET stock_actuel=stock_actuel+1 WHERE id=?').run('proof-product')
     }else if(item.kind==='price'){
      db.prepare('UPDATE produits SET prix_vente=? WHERE id=?').run(item.value/1000,'proof-product')
     }else if(item.kind==='stock'){
      db.prepare('UPDATE produits SET stock_actuel=stock_actuel+? WHERE id=?').run(item.value%7-3,'proof-product')
     }else{
      db.prepare('INSERT INTO categories(id,nom) VALUES(?,?)').run(id,id)
      db.prepare('DELETE FROM categories WHERE id=?').run(id)
     }
    })()
    pending++
    // Offline windows accumulate writes locally. Alternating drain order changes
    // cross-device request order while preserving each device's outbox order.
    if(pending>=8 || (!item.offline && item.kind==='price')) await flush(item.reorder)
    if(item.restart && item.device==='B'){
     ledgers.pop()!.close();replica.close();replica=new Database(replicaPath)
     replica.pragma('foreign_keys=ON');replica.pragma('recursive_triggers=ON')
     b=service(()=>replica,'replica');await b.registerDevice(baseUrl,'desktop-proof',password,'Synthetic replica')
     restarts++
    }
   }
   await flush(false)
   if(delayedReplay){const previous=delayedReplay;delayedReplay=null;assert.equal((await fetch(previous.input,previous.init)).status,200);reordered++}
   assert.ok(reordered>0,'workload did not replay any requests out of order')
   const snapshot=(db:Database.Database)=>({
    sales:count(db,'ventes'), lines:count(db,'lignes_vente'), returns:count(db,'retours'),
    categories:count(db,'categories'), stock:stock(db),
    price:(db.prepare("SELECT round(prix_vente*1000) n FROM produits WHERE id='proof-product'").get() as {n:number}).n,
    millimes:(db.prepare('SELECT coalesce(sum(round(total_ttc*1000)),0) n FROM ventes').get() as {n:number}).n,
    duplicateNumbers:(db.prepare('SELECT count(*) n FROM (SELECT numero FROM ventes GROUP BY numero HAVING count(*)>1)').get() as {n:number}).n,
    pending:(db.prepare('SELECT count(*) n FROM outbox WHERE sent_at IS NULL').get() as {n:number}).n,
    pullRejects:(db.prepare('SELECT count(*) n FROM pull_rejects').get() as {n:number}).n,
   })
   const first=snapshot(source),second=snapshot(replica)
   assert.deepEqual(second,first);assert.equal(first.duplicateNumbers,0);assert.equal(first.pending,0);assert.equal(first.pullRejects,0)
   const allStock=(db:Database.Database)=>db.prepare('SELECT id,stock_actuel FROM produits ORDER BY id').all()
   const stockA=allStock(source),stockB=allStock(replica);assert.deepEqual(stockB,stockA)
   writeFileSync(join(root,'stock-check.json'),JSON.stringify(stockA))
   console.log(`PASS random seed=${seed} operations=${workload.length} sqlite_reopens=${restarts} reordered_replays=${reordered} products=${stockA.length} result=${JSON.stringify(first)}`)
  }
 }finally{for(const ledger of ledgers)ledger.close();replica.close();closeDatabase()}
}
main().catch(error=>{console.error(error);process.exitCode=1})
