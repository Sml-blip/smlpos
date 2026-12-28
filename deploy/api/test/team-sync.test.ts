import { test } from 'node:test'
import assert from 'node:assert/strict'
import { generateKeyPairSync } from 'node:crypto'
import { hash } from '@node-rs/argon2'
import { createApp } from '../src/app.ts'
import { createPool, migrate } from '../src/db.ts'
import { digest, newId } from '../src/domain.ts'

const dbUrl = process.env.TEST_DATABASE_URL
test('team sync: /users management, permissions, shared shift lock, and explicit prod push gate', { skip: !dbUrl }, async () => {
  const schema = `team_${newId().replaceAll('-', '')}`
  const admin = createPool(dbUrl!)
  await admin.query(`CREATE SCHEMA ${schema}`)
  const uri = new URL(dbUrl!)
  uri.searchParams.set('options', `-csearch_path=${schema}`)
  const pool = createPool(uri.toString())
  try {
    await migrate(pool)
    const ownerId = newId()
    const password = 'synthetic-owner-password'
    await pool.query(
      'INSERT INTO app_users(id,username,display_name,password_hash,role) VALUES($1,$2,$3,$4,$5)',
      [ownerId, 'hamdi', 'Hamdi', await hash(password), 'admin']
    )
    const key = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs8', format: 'pem' }).toString()
    const seedPcId = newId()
    const seedPcSecret = seedPcId.replaceAll('-', '').repeat(2)
    const baseConfig = {
      pc3Id: seedPcId,
      pc3Hash: digest(seedPcSecret),
      privateKey: key,
      issuer: 'https://fixture.invalid',
      keyId: 'fixture',
      minimumVersion: '1.10.0',
      liveWrites: false,
      sync2Enabled: true,
      sync2Push: true,
      syncUrl: 'https://sync.fixture.invalid',
    }
    const app = createApp(pool, { ...baseConfig, allowProdWrites: true })
    const req = (path: string, method: string, body?: unknown, token?: string) =>
      app.request(path, {
        method,
        headers: { 'Content-Type': 'application/json', 'X-Client-Version': '1.10.0', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        body: body === undefined ? undefined : JSON.stringify(body),
      })

    // Seed PC logs in and receives isSeedPc=true + permissions
    const loginRes = await req('/auth/login', 'POST', {
      username: 'hamdi', password, deviceId: seedPcId, deviceSecret: seedPcSecret, deviceName: 'Seed PC', platform: 'windows',
    })
    assert.equal(loginRes.status, 200)
    const loginData = await loginRes.json() as { accessToken: string; isSeedPc: boolean; displayName: string; permissions: Record<string, boolean> }
    assert.equal(loginData.isSeedPc, true)
    assert.equal(loginData.displayName, 'Hamdi')
    assert.equal(loginData.permissions.users, true)
    const seedToken = loginData.accessToken

    // Production push flag enables /sync2/push while seeding stays strictly locked
    const health = await (await req('/health', 'GET')).json() as Record<string, unknown>
    assert.equal(health.seedStagingEnabled, false)
    assert.equal(health.sync2PushEnabled, true)

    // Create a cashier user via /users
    const createRes = await req('/users', 'POST', {
      username: 'amira',
      displayName: 'Amira',
      password: 'amira-temp-password',
      role: 'cashier',
    }, seedToken)
    assert.equal(createRes.status, 201)
    const { user: amira } = await createRes.json() as { user: { id: string; permissions: Record<string, boolean> } }
    assert.equal(amira.permissions.sell, true)
    assert.equal(amira.permissions.users, false)

    // Create a single-use 6-char invite code for Amira & claim it
    const inviteRes = await req('/invites', 'POST', { userId: amira.id }, seedToken)
    assert.equal(inviteRes.status, 201)
    const invite = await inviteRes.json() as { code: string; username: string; displayName: string }
    assert.match(invite.code, /^[A-Z0-9]{6}$/)
    assert.equal(invite.username, 'amira')
    const claims = await Promise.all(Array.from({length: 6}, () =>
      req('/invites/claim', 'POST', { code: invite.code })))
    assert.deepEqual(claims.map(r => r.status).sort(), [200,404,404,404,404,404])
    const claimRes = claims.find(r => r.status === 200)!
    assert.equal(claimRes.status, 200)
    const claimed = await claimRes.json() as { username: string; displayName: string }
    assert.equal(claimed.username, 'amira')
    assert.equal(claimed.displayName, 'Amira')
    // Single-use: second claim fails
    assert.equal((await req('/invites/claim', 'POST', { code: invite.code })).status, 404)

    // Test deny flow on a pending device request
    const deniedId = newId()
    const deniedSecret = deniedId.replaceAll('-', '').repeat(2)
    assert.equal((await req('/auth/login', 'POST', {
      username: 'amira', password: 'amira-temp-password', deviceId: deniedId, deviceSecret: deniedSecret, deviceName: 'Temp Phone', platform: 'android',
    })).status, 403)
    const pendingList = await (await req('/devices/pending', 'GET', undefined, seedToken)).json() as { requests: Array<{ device_id: string; match_code: string; code: string }> }
    const deniedRow = pendingList.requests.find(r => r.device_id === deniedId)
    assert.ok(deniedRow)
    assert.match(deniedRow.match_code, /^\d{4}$/)
    assert.equal(deniedRow.code, digest(deniedSecret).slice(0, 16))
    assert.equal((await req(`/devices/${deniedId}/deny`, 'POST', {}, seedToken)).status, 200)
    const afterDeny = await (await req('/devices/pending', 'GET', undefined, seedToken)).json() as { requests: Array<{ device_id: string }> }
    assert.equal(afterDeny.requests.some(r => r.device_id === deniedId), false)

    // Approve 2nd PC for Amira
    const pc2Id = newId()
    const pc2Secret = pc2Id.replaceAll('-', '').repeat(2)
    const pendingRes = await req('/auth/login', 'POST', {
      username: 'amira', password: 'amira-temp-password', deviceId: pc2Id, deviceSecret: pc2Secret, deviceName: '2nd PC', platform: 'windows',
    })
    assert.equal(pendingRes.status, 403)
    const approveRes = await req(`/devices/${pc2Id}/approve`, 'POST', { code: digest(pc2Secret).slice(0, 16) }, seedToken)
    assert.equal(approveRes.status, 200)

    const pc2Login = await (await req('/auth/login', 'POST', {
      username: 'amira', password: 'amira-temp-password', deviceId: pc2Id, deviceSecret: pc2Secret, deviceName: '2nd PC', platform: 'windows',
    })).json() as { accessToken: string; refreshToken: string; isSeedPc: boolean; displayName: string }
    assert.equal(pc2Login.isSeedPc, false)
    assert.equal(pc2Login.displayName, 'Amira')

    // Non-Seed PC user cannot manage users
    assert.equal((await req('/users', 'GET', undefined, pc2Login.accessToken)).status, 403)

    // Grant inventory permission to Amira
    const patchRes = await req(`/users/${amira.id}`, 'PATCH', { permissions: { inventory: true } }, seedToken)
    assert.equal(patchRes.status, 200)
    const patched = await patchRes.json() as { user: { permissions: Record<string, boolean> } }
    assert.equal(patched.user.permissions.inventory, true)

    // Protect Seed PC admin from disabling self
    assert.equal((await req(`/users/${ownerId}`, 'PATCH', { active: false }, seedToken)).status, 409)

    // Activate seed directly in DB for shift uniqueness test
    await pool.query("INSERT INTO sync2_seeds(id,device_id,manifest,manifest_hash,status,snapshot_seq) VALUES($1,$2,'{}'::jsonb,$3,'active',0)", [newId(), seedPcId, 'a'.repeat(64)])

    // Seed PC opens shared MATIN shift
    const shift1 = newId()
    const push1 = await (await req('/sync2/push', 'POST', {
      ops: [{ opId: newId(), table: 'shifts', rowId: shift1, op: 'INSERT', payload: { id: shift1, operateur_nom: 'Hamdi', fond_de_caisse: 100000, started_at: new Date().toISOString(), session_type: 'MATIN' } }],
    }, seedToken)).json() as { results: Array<{ status: string }> }
    assert.equal(push1.results[0].status, 'applied')

    // 2nd PC cannot open a conflicting active shift
    const shift2 = newId()
    const push2 = await (await req('/sync2/push', 'POST', {
      ops: [{ opId: newId(), table: 'shifts', rowId: shift2, op: 'INSERT', payload: { id: shift2, operateur_nom: 'Amira', fond_de_caisse: 50000, started_at: new Date().toISOString(), session_type: 'MATIN' } }],
    }, pc2Login.accessToken)).json() as { results: Array<{ status: string; code?: string }> }
    assert.equal(push2.results[0].status, 'rejected')
    assert.equal(push2.results[0].code, 'SHIFT_ALREADY_OPEN')

    // 2nd PC posts a sale attached to the shared shift with Amira's name
    const saleId = newId()
    const salePush = await (await req('/sync2/push', 'POST', {
      ops: [{ opId: newId(), table: 'ventes', rowId: saleId, op: 'INSERT', payload: { id: saleId, numero: 'VTE-TEAM-001', shift_id: shift1, operateur_nom: 'Amira', total_ttc: 25000 } }],
    }, pc2Login.accessToken)).json() as { results: Array<{ status: string }> }
    assert.equal(salePush.results[0].status, 'applied')

    // Disable Amira -> refresh fails immediately and device is revoked
    assert.equal((await req(`/users/${amira.id}`, 'PATCH', { active: false }, seedToken)).status, 200)
    assert.equal((await req('/auth/refresh', 'POST', { refreshToken: pc2Login.refreshToken })).status, 401)
    assert.equal((await req('/sync2/pull?since=0', 'GET', undefined, pc2Login.accessToken)).status, 403)
  } finally {
    await pool.end()
    await admin.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`)
    await admin.end()
  }
})
