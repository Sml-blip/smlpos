import { test } from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import Database from 'better-sqlite3'
import { SeedService } from '../service'
import { SeedLedger } from '../ledger'
import { TEAM_LOCKED, TEST_BUILD } from '../../buildFlags'
import { CANONICAL_APP_FOLDER, getLegacyUserDataDirs, getCanonicalUserDataPath } from '../../dataPaths'

test(TEAM_LOCKED ? 'team RC: block business data before transport and permit invitation claim' : 'locked RC: fresh start and interrupted upload refuse all transport including loopback', async () => {
  if (TEAM_LOCKED) {
    assert.equal(CANONICAL_APP_FOLDER,'SMLPOS-Team-RC-1039')
    assert.deepEqual(getLegacyUserDataDirs(),[getCanonicalUserDataPath()])
    const { ServerAdapter } = await import('../serverAdapter')
    let calls = 0
    const client = new ServerAdapter({
      baseUrl:'https://api.pos.sml.boutique', appVersion:'1.9.1039',
      loadSession:()=>null, saveSession:()=>{},
      fetchImpl:async()=>{ calls++; return Response.json({username:'fixture'}) }
    })
    for (const path of ['/sync2/seed/start','/sync2/seed/batch','/sync2/seed/activate','/sync2/push','/upload']) {
      await assert.rejects(client['raw']('POST',path,{}),/verrouill/)
    }
    assert.equal(calls,0)
    assert.equal((await client.claimInvite('ABC123')).username,'fixture')
    assert.equal(calls,1)
    return
  }
  assert.equal(TEST_BUILD,true)
  assert.equal(CANONICAL_APP_FOLDER,'SMLPOS-Recette-1039')
  assert.deepEqual(getLegacyUserDataDirs(),[getCanonicalUserDataPath()])
  const temp = process.env.SMLSEED_TMP!
  assert.ok(temp && temp.includes('smlpos-seed-tests-'))
  const path=join(temp,'locked.ledger.db')
  let calls=0
  const db=new Database(join(temp,'synthetic-locked.db'))
  try {
    for(const state of ['idle','running','finalizing'] as const){
      const ledger=new SeedLedger(path)
      try {
        ledger.set('state',state)
        ledger.set('base_url','http://127.0.0.1:23001')
        const svc=new SeedService({
          liveDb:()=>db,ledger,archiveDir:join(temp,'locked'),
          secrets:{seal:()=>null,open:()=>null},appVersion:'1.9.1039',platform:'win32',
          legacyQueue:()=>({pending:0,failed:0}),
          fetchImpl:async()=>{calls++;throw Error('unexpected connection')}
        })
        for(const action of [
          ()=>svc.registerDevice('http://127.0.0.1:23001','synthetic','fixture','PC'),
          ()=>svc.approve('SEED'),()=>svc.run(),()=>svc.drainLiveChanges(),
          ()=>svc.pullLiveChanges(),()=>svc.prepareReplica('JOIN'),()=>svc.bootstrapReplica()
        ])await assert.rejects(action,/verrouill/)
        assert.equal(calls,0)
        assert.equal(ledger.state(),state==='idle'?'idle':'paused')
      } finally { ledger.close() }
    }
  } finally {db.close()}
})
