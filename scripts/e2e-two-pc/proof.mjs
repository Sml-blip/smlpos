import { createRequire } from 'node:module'
import { generateKeyPairSync, randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync, realpathSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, basename, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawn } from 'node:child_process'
import { build } from 'esbuild'
import { createPool, migrate } from '../../deploy/api/src/db.ts'
import { createApp } from '../../deploy/api/src/app.ts'
import { digest, newId } from '../../deploy/api/src/domain.ts'

export async function desktopProof(databaseUrl, { seed } = {}) {
  const root=resolve(dirname(fileURLToPath(import.meta.url)),'../..')
  const requireApi=createRequire(join(root,'deploy/api/package.json'))
  const {serve}=requireApi('@hono/node-server'),{hash}=requireApi('@node-rs/argon2')
  const admin=createPool(databaseUrl),schema='test_'+newId().replaceAll('-','')
  const tempRoot=realpathSync(tmpdir()),temporary=mkdtempSync(join(tempRoot,'smlpos-http-proof-'))
  let pool,server
  try {
    await admin.query(`CREATE SCHEMA ${schema}`)
    const url=new URL(databaseUrl);url.searchParams.set('options',`-csearch_path=${schema}`)
    pool=createPool(url.toString());await migrate(pool)
    const password=randomUUID()
    await pool.query('INSERT INTO app_users(id,username,password_hash,role) VALUES($1,$2,$3,$4)',[newId(),'desktop-proof',await hash(password),'admin'])
    const privateKey=generateKeyPairSync('rsa',{modulusLength:2048}).privateKey.export({type:'pkcs8',format:'pem'}).toString()
    const pc3Id=newId(),pc3Secret=randomUUID().replaceAll('-','')+randomUUID().replaceAll('-','')
    const app=createApp(pool,{pc3Id,pc3Hash:digest(pc3Secret),privateKey,keyId:'fixture',issuer:'https://fixture.invalid',minimumVersion:'1.9.1039',liveWrites:false,sync2Enabled:true,stagingOnly:true,seedStaging:true,sync2Push:true,syncUrl:'https://fixture.invalid'})
    // Ephemeral port, same loopback-only staging Host guard as the SSH rehearsal.
    server=serve({fetch:req=>{
      const headers=new Headers(req.headers)
      headers.set('host','127.0.0.1:23001')
      return app.fetch(new Request(req,{headers}))
    },hostname:'127.0.0.1',port:0})
    if(!server.listening)await new Promise((resolve,reject)=>{server.once('listening',resolve);server.once('error',reject)})
    const address=server.address()
    const bundle=join(temporary,'desktop-proof.cjs')
    await build({entryPoints:[join(root,'scripts/e2e-two-pc/desktop-proof.ts')],outfile:bundle,bundle:true,platform:'node',format:'cjs',target:'node20',external:['better-sqlite3'],alias:{electron:join(root,'scripts/seed-test/electron-stub.mjs')},logLevel:'error'})
    const runtime=process.env.SMLPOS_SEED_TEST_RUNTIME||join(root,'node_modules/electron/dist',process.platform==='win32'?'electron.exe':'electron')
    const crash=process.env.SMLPOS_KILL_PROOF==='1'
    const phases=crash?['push','pull','recover']:['normal']
    for(const phase of phases){
    const code=await new Promise((resolve,reject)=>{
      let killed=false
      const child=spawn(runtime,[bundle],{cwd:root,windowsHide:true,stdio:['ignore','inherit','inherit','ipc'],env:{...process.env,SMLPOS_CRASH_PHASE:phase,ELECTRON_RUN_AS_NODE:'1',NODE_PATH:join(root,'node_modules'),USERPROFILE:join(temporary,'profile'),APPDATA:join(temporary,'roaming'),LOCALAPPDATA:join(temporary,'local'),SMLSEED_TMP:temporary,SMLPOS_PROOF_URL:`http://127.0.0.1:${address.port}`,SMLPOS_PROOF_PASSWORD:password,SMLPOS_PROOF_PC3:pc3Id,SMLPOS_PROOF_SECRET:pc3Secret,...(seed?{SMLPOS_WORKLOAD_SEED:String(seed)}:{})}})
      child.on('message',message=>{
        const expected={push:'push-committed-before-ack',pull:'pull-applied-before-cursor'}[phase]
        if(!expected || message?.point!==expected || killed){child.kill();reject(Error('Invalid crash checkpoint'));return}
        killed=child.kill('SIGKILL')
        console.log('KILL',message.point,'pid',child.pid,'requested',killed)
      })
      const timer=setTimeout(()=>{child.kill();reject(new Error('Desktop proof exceeded 120 seconds'))},120000)
      child.once('error',error=>{clearTimeout(timer);reject(error)})
      child.once('exit',(code,signal)=>{
        clearTimeout(timer)
        if(phase==='push'||phase==='pull'){
          if(!killed || (signal!=='SIGKILL' && !(process.platform==='win32' && code===1)))return reject(Error('Missing forced termination '+phase+' '+code+' '+signal))
          console.log('EXIT',phase,code,signal)
          resolve(0)
        }else resolve(code)
      })
    })
    if(code!==0)throw new Error(`Desktop HTTP proof failed (exit ${code})`)
    }
    if(crash){
      const records=await pool.query("SELECT table_name, count(*) n, count(distinct payload->>'numero') numbers, sum((payload->>'total_ttc')::bigint) amount FROM sync2_records WHERE NOT deleted AND table_name IN ('ventes','lignes_vente') GROUP BY table_name ORDER BY table_name")
      const sales=records.rows.find(r=>r.table_name==='ventes'),lines=records.rows.find(r=>r.table_name==='lignes_vente')
      if(Number(sales?.n)!==3 || Number(sales?.numbers)!==3 || Number(sales?.amount)!==37035 || Number(lines?.n)!==3) throw Error('Incorrect server sale counts or totals')
      console.log('PASS server after process kills',JSON.stringify(records.rows))
      return
    }
    if(seed){

      const drawers=await pool.query(`SELECT s.row_id,
        (s.payload->>'fond_de_caisse')::bigint +
        (SELECT sum((payload->>'montant_encaisse_initial')::bigint) FROM sync2_records WHERE table_name='ventes' AND NOT deleted AND payload->>'shift_id'=s.row_id AND payload->>'mode_paiement'='ESPECES') -
        (SELECT sum((payload->>'montant')::bigint) FROM sync2_records WHERE table_name='sorties_caisse' AND NOT deleted AND payload->>'shift_id'=s.row_id) AS balance,
        s.payload->>'solde_declare' AS declared FROM sync2_records s WHERE s.table_name='shifts' AND NOT s.deleted AND s.payload->>'ended_at' IS NOT NULL AND s.row_id IN ('lab-shift-0','lab-shift-1') ORDER BY s.row_id`)
      if(drawers.rows.length!==2 || drawers.rows.some((r,i)=>Number(r.balance)!==[110345,67890][i] || Number(r.declared)!==Number(r.balance)))throw Error('Server drawer mismatch '+JSON.stringify(drawers.rows))
      console.log('PASS PostgreSQL closed drawers',JSON.stringify(drawers.rows))
      const deviceStocks=JSON.parse(readFileSync(join(temporary,'stock-check.json'),'utf8'))
      const serverStocks=(await pool.query("SELECT row_id AS id, (payload->>'stock_actuel')::numeric AS stock_actuel FROM sync2_records WHERE table_name='produits' AND NOT deleted ORDER BY row_id")).rows
      const normalize=rows=>rows.map(row=>({id:row.id,stock_actuel:row.stock_actuel===null?null:Number(row.stock_actuel)}))
      if(JSON.stringify(normalize(deviceStocks))!==JSON.stringify(normalize(serverStocks)))throw new Error(`Server and client product stock differ for seed ${seed}`)
      console.log(`PASS server/client stock reconciliation seed=${seed} products=${serverStocks.length}`)
    }
    console.log('PASS: two independent desktop databases converge through HTTP + PostgreSQL.')
  } finally {
    if(server){server.closeAllConnections?.();await new Promise(resolve=>server.close(resolve))}
    if(pool)await pool.end()
    await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);await admin.end()
    if(dirname(realpathSync(temporary))!==tempRoot||!basename(temporary).startsWith('smlpos-http-proof-'))throw new Error('Unsafe proof cleanup path')
    rmSync(temporary,{recursive:true,force:true})
  }
}
