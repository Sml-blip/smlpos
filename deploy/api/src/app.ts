import { Hono } from 'hono'
import type { Context } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { SignJWT, jwtVerify } from 'jose'
import { createPrivateKey, createPublicKey, randomBytes } from 'node:crypto'
import { verify, hash } from '@node-rs/argon2'
import * as OTPAuth from 'otpauth'
import { z } from 'zod'
import { ApiError, canonical, digest, newId, requireVersion, uploadSchema, uuid7, validateOperation } from './domain.ts'
import type { Pool } from './db.ts'
import { registerSeedRoutes } from './seed.ts'
import { registerSync2Routes } from './sync2.ts'

export type Config = { pc3Id?:string; pc3Hash?:string; privateKey: string; issuer: string; keyId: string; minimumVersion: string; liveWrites: boolean; syncUrl: string; seedStaging?:boolean; sync2Enabled?:boolean; sync2Push?:boolean; allowProdWrites?:boolean; allowProdSeed?:boolean; stagingOnly?:boolean; autoApproveTeamDevices?:boolean; maxActiveDevices?:number; allowFirstAdminClaim?:boolean }
export const PERMISSION_KEYS = ['sell','shifts','refunds','inventory','purchases','treasury','users'] as const
export type PermissionKey = typeof PERMISSION_KEYS[number]
export type Permissions = Record<PermissionKey, boolean>
const DEFAULT_PERMISSIONS: Record<string, Permissions> = {
  admin:   { sell:true,  shifts:true,  refunds:true,  inventory:true,  purchases:true,  treasury:true,  users:true  },
  manager: { sell:true,  shifts:true,  refunds:true,  inventory:true,  purchases:true,  treasury:false, users:false },
  cashier: { sell:true,  shifts:false, refunds:false, inventory:false, purchases:false, treasury:false, users:false },
  boss:    { sell:false, shifts:false, refunds:false, inventory:false, purchases:false, treasury:false, users:false },
}
const permissionsSchema = z.object({
  sell: z.boolean().optional(),
  shifts: z.boolean().optional(),
  refunds: z.boolean().optional(),
  inventory: z.boolean().optional(),
  purchases: z.boolean().optional(),
  treasury: z.boolean().optional(),
  users: z.boolean().optional(),
}).strict()
function effectivePermissions(role: string, raw: unknown): Permissions {
  const base = { ...(DEFAULT_PERMISSIONS[role] ?? DEFAULT_PERMISSIONS.cashier) }
  if (raw && typeof raw === 'object') {
    for (const key of PERMISSION_KEYS) {
      const value = (raw as Record<string, unknown>)[key]
      if (typeof value === 'boolean') base[key] = value
    }
  }
  if (role === 'admin') base.users = true
  return base
}
const createUserSchema = z.object({
  username: z.string().trim().min(2).max(80).regex(/^[a-zA-Z0-9._@+-]+$/),
  displayName: z.string().trim().min(1).max(80),
  password: z.string().min(8).max(256),
  role: z.enum(['admin','manager','cashier','boss']),
  permissions: permissionsSchema.optional(),
}).strict()
const patchUserSchema = z.object({
  displayName: z.string().trim().min(1).max(80).optional(),
  role: z.enum(['admin','manager','cashier','boss']).optional(),
  permissions: permissionsSchema.optional(),
  active: z.boolean().optional(),
}).strict()
const printJobCreateSchema = z.object({
  kind: z.enum(['thermal','a4']),
  title: z.string().trim().min(1).max(120),
  html: z.string().min(1).max(524_288),
}).strict()
const printJobAckSchema = z.object({
  status: z.enum(['printed','failed']),
  error: z.string().max(400).optional(),
}).strict()
const resetPasswordSchema = z.object({ password: z.string().min(8).max(256) }).strict()
const inviteCreateSchema = z.object({ userId: uuid7.transform(id=>id.toLowerCase()) }).strict()
const inviteClaimSchema = z.object({ code: z.string().trim().toUpperCase().regex(/^[A-Z0-9]{6}$/) }).strict()
function matchCodeFromHash(credentialHash: string): string {
  return String(parseInt(credentialHash.slice(0, 8), 16) % 10000).padStart(4, '0')
}
function generateInviteCode(): string {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
  const bytes = randomBytes(6)
  return Array.from(bytes, b => alphabet[b % alphabet.length]).join('')
}
function makeTotp(username: string, secretBase32: string) {
  return new OTPAuth.TOTP({
    issuer: 'SMLPOS',
    label: username,
    algorithm: 'SHA1',
    digits: 6,
    period: 30,
    secret: OTPAuth.Secret.fromBase32(secretBase32),
  })
}
function verifyTotpStep(username: string, secretBase32: string, token: string, lastStep: number): number | null {
  const cleaned = token.replace(/\s+/g, '')
  if (!/^\d{6}$/.test(cleaned)) return null
  const totp = makeTotp(username, secretBase32)
  const delta = totp.validate({ token: cleaned, window: 1 })
  if (delta === null) return null
  const step = Math.floor(Date.now() / 30_000) + delta
  if (step <= lastStep) return null
  return step
}
type Identity = { userId: string; deviceId: string; role: string }
const loginSchema = z.object({ username: z.string().min(1).max(80), password: z.string().min(1).max(256), deviceId: uuid7.transform(id=>id.toLowerCase()), deviceSecret:z.string().regex(/^[a-f0-9]{64}$/), deviceName: z.string().trim().min(1).max(80), platform: z.enum(['windows','android','development']) }).strict()
const identifier = (value: string) => `"${value}"` // Only called after registry whitelist validation.

export function createApp(pool: Pool, config: Config) {
  const staticConfigured = !!config.pc3Id && uuid7.safeParse(config.pc3Id).success &&
    !!config.pc3Hash && /^[a-f0-9]{64}$/.test(config.pc3Hash)
  let pc3Id: string | null = staticConfigured ? config.pc3Id!.toLowerCase() : null
  let pc3Hash: string | null = staticConfigured ? config.pc3Hash! : null
  const allowClaim = config.allowFirstAdminClaim === true
  const isConfigured = () => !!pc3Id && !!pc3Hash
  async function loadClaimedPc3() {
    if (isConfigured() || !allowClaim) return
    const row = (await pool.query("SELECT id,credential_hash FROM devices WHERE approved_by=id AND revoked_at IS NULL AND credential_hash IS NOT NULL ORDER BY approved_at ASC LIMIT 1")).rows[0]
    if (row && uuid7.safeParse(row.id).success && /^[a-f0-9]{64}$/.test(String(row.credential_hash))) {
      pc3Id = String(row.id).toLowerCase()
      pc3Hash = String(row.credential_hash)
    }
  }
  // Explicit rehearsal only. Read support must never imply a right to upload.
  const rehearsal = config.stagingOnly===true && staticConfigured
  const prodWrites = (staticConfigured || allowClaim) && config.allowProdWrites===true
  const seedEnabled = (rehearsal && config.seedStaging===true) || (prodWrites && config.allowProdSeed===true)
  const pushEnabled = (rehearsal || prodWrites) && config.sync2Enabled===true && config.sync2Push===true
  const autoApprove = config.autoApproveTeamDevices===true
  const maxDevices = Number.isInteger(config.maxActiveDevices) && (config.maxActiveDevices ?? 0) >= 1 ? (config.maxActiveDevices as number) : 3
  const app = new Hono<{ Variables: { identity: Identity } }>()
  const privateKey = createPrivateKey(config.privateKey)
  const publicKey = createPublicKey(privateKey)
  const jwk = { ...publicKey.export({format:'jwk'}), kid:config.keyId, alg:'RS256', use:'sig' }
  const attempts = new Map<string,{ count:number; until:number }>()
  async function accessToken(userId:string, deviceId:string, role:string) {
    return new SignJWT({device_id:deviceId,role,enrollment:1}).setProtectedHeader({alg:'RS256',kid:config.keyId}).setSubject(userId).setIssuer(config.issuer).setAudience('powersync').setIssuedAt().setExpirationTime('10m').sign(privateKey)
  }
  app.use('*', bodyLimit({maxSize:2*1024*1024,onError:c=>c.json({code:'BODY_TOO_LARGE'},413)}))
  app.use('*', async(c,next)=>{ c.header('Cache-Control','no-store'); c.header('X-Content-Type-Options','nosniff'); await next() })
  app.use('*',async(c,next)=>{
    if(config.stagingOnly){
      const host=(c.req.header('host')??'').toLowerCase()
      if(!['localhost','localhost:3000','localhost:13001','localhost:23001','127.0.0.1','127.0.0.1:3000','127.0.0.1:13001','127.0.0.1:23001','[::1]','[::1]:3000','[::1]:13001','[::1]:23001'].includes(host))return c.json({code:'STAGING_LOCAL_ONLY'},404)
    }
    await next()
  })
  app.onError((error,c)=>{
    if(error instanceof z.ZodError) return c.json({code:'INVALID_PAYLOAD',message:'Données invalides'},422)
    if(error instanceof ApiError) return c.json({code:error.code,message:error.message},error.status as 400)
    console.error(JSON.stringify({event:'api_failure',type:error.constructor.name}))
    return c.json({code:'SERVER_ERROR',message:'Service temporairement indisponible'},500)
  })
  app.get('/health',async c=>{
    await pool.query('SELECT 1')
    await loadClaimedPc3()
    return c.json({ok:true,stage:'staging',schemaVersion:1,minClientVersion:config.minimumVersion,liveWritesEnabled:config.liveWrites,seedingEnabled:false,seedStagingEnabled:seedEnabled,sync2PushEnabled:pushEnabled,sync2Enabled:config.sync2Enabled===true,stagingOnly:config.stagingOnly===true,autoApproveTeamDevices:autoApprove,maxActiveDevices:maxDevices,seedPcClaimed:isConfigured(),allowFirstAdminClaim:allowClaim})
  })
  app.get('/.well-known/jwks.json',c=>c.json({keys:[jwk]}))
  app.post('/auth/login',async c=>{
    const version=c.req.header('X-Client-Version')??''; requireVersion(version,config.minimumVersion)
    const data=loginSchema.parse(await c.req.json())
    const ip=c.req.header('X-Real-IP')??'local'
    const bucket=digest(`${ip}:${data.username.toLowerCase()}`)
    const now=Date.now()
    for(const [k,v] of attempts) if(v.until<now) attempts.delete(k)
    if(attempts.size>3000) throw new ApiError(429,'RATE_LIMIT','Réessayez plus tard')
    const entry=attempts.get(bucket)??{count:0,until:now+15*60_000}
    if(entry.count>=8) throw new ApiError(429,'RATE_LIMIT','Réessayez plus tard')
    entry.count++; attempts.set(bucket,entry)
    const user=(await pool.query('SELECT id,username,password_hash,role,display_name,permissions_json,totp_secret,totp_enabled,totp_last_step FROM app_users WHERE lower(username)=lower($1) AND active=true',[data.username])).rows[0]
    let matchedTotpStep: number | null = null
    let authenticatedOk = false
    if(user) {
      if(user.totp_enabled && user.totp_secret && /^\s*\d{6}\s*$/.test(data.password)) {
        matchedTotpStep = verifyTotpStep(user.username, user.totp_secret, data.password, Number(user.totp_last_step ?? 0))
        authenticatedOk = matchedTotpStep !== null
      } else {
        authenticatedOk = await verify(user.password_hash, data.password)
      }
    }
    if(!user || !authenticatedOk) throw new ApiError(401,'INVALID_LOGIN','Identifiants ou code OTP incorrects')
    const client=await pool.connect(); let refresh=''
    try {
      await client.query('BEGIN'); await client.query('SELECT pg_advisory_xact_lock(7311043)')
      const actor=await client.query('SELECT role,totp_last_step FROM app_users WHERE id=$1 AND active AND password_hash=$2 FOR UPDATE',[user.id,user.password_hash])
      if(!actor.rowCount)throw new ApiError(401,'INVALID_LOGIN','Compte modifié')
      if(matchedTotpStep !== null) {
        if(matchedTotpStep <= Number(actor.rows[0].totp_last_step ?? 0)) throw new ApiError(401,'INVALID_LOGIN','Code OTP déjà utilisé, attendez le prochain code')
        await client.query('UPDATE app_users SET totp_last_step=$2 WHERE id=$1',[user.id,matchedTotpStep])
      }
      user.role=actor.rows[0].role
      const device=(await client.query('SELECT * FROM devices WHERE id=$1 FOR UPDATE',[data.deviceId])).rows[0]
      if(device && (device.user_id!==user.id || device.revoked_at)) throw new ApiError(403,'DEVICE_REVOKED','Appareil non autorisé')
      const secretHash=digest(data.deviceSecret)
      await loadClaimedPc3()
      let claimingPrimary=false
      let effPc3Id=pc3Id
      let effPc3Hash=pc3Hash
      if(!effPc3Id || !effPc3Hash) {
        if(allowClaim && user.role==='admin' && data.platform==='windows') {
          const existingCount=Number((await client.query('SELECT count(*) n FROM devices')).rows[0].n)
          if(existingCount===0) {
            effPc3Id=data.deviceId
            effPc3Hash=secretHash
            claimingPrimary=true
          }
        }
      }
      if(!effPc3Id || !effPc3Hash)
        throw new ApiError(503,'PC3_REQUIRED','Poste principal non configuré')
      const primary=data.deviceId===effPc3Id
      if(primary && (user.role!=='admin' || data.platform!=='windows' || secretHash!==effPc3Hash))
        throw new ApiError(403,'PC3_REQUIRED','Identité du poste principal invalide')
      if(device && (device.credential_hash!==secretHash || device.platform!==data.platform || !device.approved_at ||
          device.approved_by!==effPc3Id))
        throw new ApiError(403,'DEVICE_MISMATCH','Identité non approuvée')
      if(!device) {
        const count=Number((await client.query('SELECT count(*) n FROM devices WHERE revoked_at IS NULL')).rows[0].n)
        if(count>=maxDevices) throw new ApiError(409,'DEVICE_LIMIT',`Limite atteinte (${maxDevices} appareils actifs)`)
        if(!primary) {
          const owner=await client.query("SELECT 1 FROM devices d JOIN app_users u ON u.id=d.user_id WHERE d.id=$1 AND d.credential_hash=$2 AND d.approved_by=d.id AND d.approved_at IS NOT NULL AND d.revoked_at IS NULL AND u.active AND u.role='admin'",[effPc3Id,effPc3Hash])
          if(!owner.rowCount)throw new ApiError(403,'PC3_REQUIRED','Connectez le poste principal')
          if(autoApprove) {
            await client.query("INSERT INTO devices(id,user_id,name,platform,client_version,credential_hash,approved_by,approved_at) VALUES($1,$2,$3,$4,$5,$6,$7,now())",[data.deviceId,user.id,data.deviceName,data.platform,version,secretHash,effPc3Id])
          } else {
            await client.query("DELETE FROM device_requests WHERE requested_at<=now()-interval '15 minutes'")
            const queued=await client.query('SELECT count(*) n FROM device_requests WHERE user_id=$1 AND device_id<>$2',[user.id,data.deviceId])
            if(Number(queued.rows[0].n)>=5)throw new ApiError(429,'PENDING_LIMIT','Trop de demandes')
            const pending=await client.query(`INSERT INTO device_requests(device_id,user_id,credential_hash,name,platform,client_version)
              VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(device_id) DO UPDATE SET client_version=excluded.client_version
              WHERE device_requests.user_id=excluded.user_id AND device_requests.credential_hash=excluded.credential_hash
                AND device_requests.name=excluded.name AND device_requests.platform=excluded.platform RETURNING device_id`,
              [data.deviceId,user.id,secretHash,data.deviceName,data.platform,version])
            if(!pending.rowCount)throw new ApiError(403,'DEVICE_MISMATCH','Demande différente')
            await client.query('COMMIT')
            // Pending requests consume the login rate limit until approval.
            const matchCode = matchCodeFromHash(secretHash)
            return c.json({code:'DEVICE_PENDING',matchCode,message:'Validation sur PC 3 requise ('+matchCode+') : '+secretHash.slice(0,16)},403)
          }
        } else {
          await client.query("INSERT INTO devices(id,user_id,name,platform,client_version,credential_hash,approved_by,approved_at) VALUES($1,$2,$3,$4,$5,$6,$1,now())",[data.deviceId,user.id,data.deviceName,data.platform,version,secretHash])
        }
      } else await client.query('UPDATE devices SET last_seen_at=now(),client_version=$2,name=$3 WHERE id=$1',[data.deviceId,version,data.deviceName])
      await client.query('DELETE FROM refresh_sessions WHERE device_id=$1',[data.deviceId])
      refresh=randomBytes(48).toString('base64url')
      await client.query("INSERT INTO refresh_sessions(token_hash,user_id,device_id,expires_at) VALUES($1,$2,$3,now()+interval '30 days')",[digest(refresh),user.id,data.deviceId])
      await client.query('COMMIT')
      if(claimingPrimary) { pc3Id=effPc3Id; pc3Hash=effPc3Hash }
    } catch(error) {await client.query('ROLLBACK');throw error} finally{client.release()}
    attempts.delete(bucket)
    const isSeedPc = isConfigured() && data.deviceId===pc3Id
    return c.json({
      accessToken:await accessToken(user.id,data.deviceId,user.role),
      refreshToken:refresh,expiresIn:600,syncUrl:config.syncUrl,
      role:user.role,
      displayName:user.display_name ?? data.username,
      permissions:effectivePermissions(user.role,user.permissions_json),
      isSeedPc,
    })
  })
  app.post('/auth/track-login',async c=>{
    const schema=z.object({ username:z.string().trim().min(1).max(80), password:z.string().min(1).max(256) }).strict()
    const data=schema.parse(await c.req.json())
    const ip=c.req.header('X-Real-IP')??'local'
    const bucket=digest(`track:${ip}:${data.username.toLowerCase()}`)
    const now=Date.now()
    for(const [k,v] of attempts) if(v.until<now) attempts.delete(k)
    const entry=attempts.get(bucket)??{count:0,until:now+15*60_000}
    if(entry.count>=8) throw new ApiError(429,'RATE_LIMIT','Trop de tentatives. Réessayez plus tard.')
    entry.count++; attempts.set(bucket,entry)
    const user=(await pool.query(
      'SELECT id,username,password_hash,role,display_name,permissions_json,totp_secret,totp_enabled,totp_last_step FROM app_users WHERE lower(username)=lower($1) AND active=true',
      [data.username]
    )).rows[0]
    let matchedTotpStep: number | null = null
    let authenticatedOk = false
    if(user) {
      if(user.totp_enabled && user.totp_secret && /^\s*\d{6}\s*$/.test(data.password)) {
        matchedTotpStep = verifyTotpStep(user.username, user.totp_secret, data.password, Number(user.totp_last_step ?? 0))
        authenticatedOk = matchedTotpStep !== null
      } else {
        authenticatedOk = await verify(user.password_hash, data.password)
      }
    }
    if(!user || !authenticatedOk) throw new ApiError(401,'INVALID_LOGIN','Identifiants ou code OTP incorrects')
    const permissions = effectivePermissions(user.role, user.permissions_json)
    const allowed = user.role==='admin' || user.role==='manager' || user.role==='boss' || permissions.treasury === true
    if(!allowed) throw new ApiError(403,'TRACK_FORBIDDEN','Ce compte n’a pas accès au tableau de suivi (Paramètres → Équipe & Sync).')
    if(matchedTotpStep !== null) {
      await pool.query('UPDATE app_users SET totp_last_step=$2 WHERE id=$1 AND totp_last_step<$2',[user.id,matchedTotpStep])
    }
    attempts.delete(bucket)
    return c.json({
      ok:true,
      userId:user.id,
      username:user.username,
      displayName:user.display_name ?? user.username,
      role:user.role,
      permissions,
    })
  })
  app.post('/auth/refresh',async c=>{
    requireVersion(c.req.header('X-Client-Version')??'',config.minimumVersion)
    await loadClaimedPc3()
    if(!isConfigured())throw new ApiError(503,'PC3_REQUIRED','PC 3 requis')
    const input=z.object({refreshToken:z.string().min(32).max(256)}).strict().parse(await c.req.json())
    const client=await pool.connect();let session;const refresh=randomBytes(48).toString('base64url')
    try{
      await client.query('BEGIN')
      session=(await client.query(`SELECT s.user_id,s.device_id,u.role,u.username,u.display_name,u.permissions_json FROM refresh_sessions s JOIN app_users u ON u.id=s.user_id JOIN devices d ON d.id=s.device_id WHERE s.token_hash=$1 AND s.expires_at>now() AND u.active=true AND d.revoked_at IS NULL AND d.user_id=s.user_id AND d.approved_by=$2 AND d.approved_at IS NOT NULL AND d.credential_hash IS NOT NULL AND (d.id<>$2 OR d.credential_hash=$3) FOR UPDATE OF s`,[digest(input.refreshToken),pc3Id,pc3Hash])).rows[0]
      if(!session)throw new ApiError(401,'SESSION_EXPIRED','Reconnectez cet appareil')
      await client.query('DELETE FROM refresh_sessions WHERE token_hash=$1',[digest(input.refreshToken)])
      await client.query("INSERT INTO refresh_sessions(token_hash,user_id,device_id,expires_at) VALUES($1,$2,$3,now()+interval '30 days')",[digest(refresh),session.user_id,session.device_id])
      await client.query('COMMIT')
    }catch(error){await client.query('ROLLBACK');throw error}finally{client.release()}
    const isSeedPc = isConfigured() && String(session.device_id).toLowerCase()===pc3Id
    return c.json({
      accessToken:await accessToken(session.user_id,session.device_id,session.role),
      refreshToken:refresh,expiresIn:600,syncUrl:config.syncUrl,
      role:session.role,
      displayName:session.display_name ?? session.username,
      permissions:effectivePermissions(session.role,session.permissions_json),
      isSeedPc,
    })
  })
  app.use('/devices/*',async(c,next)=>{await authenticate(c);await next()})
  app.use('/devices',async(c,next)=>{await authenticate(c);await next()})
  app.use('/users/*',async(c,next)=>{await authenticate(c);await next()})
  app.use('/users',async(c,next)=>{await authenticate(c);await next()})
  app.use('/sync/*',async(c,next)=>{await authenticate(c);await next()})
  app.use('/seed/*',async(c,next)=>{await authenticate(c);await next()})
  app.use('/sync2/*',async(c,next)=>{await authenticate(c);await next()})
  app.use('/print-jobs',async(c,next)=>{await authenticate(c);await next()})
  app.use('/print-jobs/*',async(c,next)=>{await authenticate(c);await next()})
  async function authenticate(c: Context<{ Variables: { identity: Identity } }>) {
    requireVersion(c.req.header('X-Client-Version')??'',config.minimumVersion)
    await loadClaimedPc3()
    if(!isConfigured())throw new ApiError(503,'PC3_REQUIRED','PC 3 requis')
    let identity:Identity
    try {
      const {payload}=await jwtVerify((c.req.header('Authorization')??'').replace(/^Bearer /,''),publicKey,{algorithms:['RS256'],issuer:config.issuer,audience:'powersync'})
      if(payload.enrollment!==1)throw new Error('Legacy session')
      identity={userId:uuid7.parse(payload.sub),deviceId:uuid7.parse(payload.device_id),role:String(payload.role)}
    }catch{throw new ApiError(401,'AUTH_REQUIRED','Connexion requise')}
    const row=(await pool.query('SELECT d.id,u.role FROM devices d JOIN app_users u ON u.id=d.user_id WHERE d.id=$1 AND d.user_id=$2 AND d.revoked_at IS NULL AND u.active=true AND d.approved_by=$3 AND d.approved_at IS NOT NULL AND d.credential_hash IS NOT NULL AND (d.id<>$3 OR d.credential_hash=$4)',[identity.deviceId,identity.userId,pc3Id,pc3Hash])).rows[0]
    if(!row)throw new ApiError(403,'DEVICE_REVOKED','Appareil non autorisé')
    identity.role=row.role;c.set('identity',identity)
  }
  function isPc3(identity: Identity) {
    return isConfigured() && identity.role==='admin' && identity.deviceId===pc3Id
  }
  function requirePc3(identity: Identity) {
    if(!isPc3(identity))
      throw new ApiError(403,'PC3_REQUIRED','Validation par le poste principal requise')
  }
  app.get('/devices/pending',async c=>{
    requirePc3(c.get('identity'))
    const pending=await pool.query(`SELECT r.device_id,u.username,COALESCE(u.display_name,u.username) AS display_name,r.name,r.platform,r.requested_at,left(r.credential_hash,16) AS code FROM device_requests r
      JOIN app_users u ON u.id=r.user_id WHERE u.active AND r.requested_at>now()-interval '15 minutes' ORDER BY requested_at`)
    return c.json({requests:pending.rows.map(r=>({...r,match_code:matchCodeFromHash(String(r.code))}))})
  })
  app.post('/devices/:id/deny',async c=>{
    requirePc3(c.get('identity'))
    const id=uuid7.parse(c.req.param('id')).toLowerCase()
    await pool.query('DELETE FROM device_requests WHERE device_id=$1',[id])
    return c.json({ok:true})
  })
  app.use('/invites',async(c,next)=>{await authenticate(c);await next()})
  app.post('/invites',async c=>{
    const identity=c.get('identity')
    requirePc3(identity)
    const {userId}=inviteCreateSchema.parse(await c.req.json())
    const user=(await pool.query('SELECT id,username,COALESCE(display_name,username) AS display_name,role FROM app_users WHERE id=$1 AND active=true',[userId])).rows[0]
    if(!user)throw new ApiError(404,'USER_NOT_FOUND','Utilisateur introuvable ou désactivé')
    await pool.query("DELETE FROM device_invites WHERE expires_at<=now() OR used_at IS NOT NULL")
    let code=generateInviteCode()
    for(let i=0;i<5;i++){
      const taken=await pool.query('SELECT 1 FROM device_invites WHERE code=$1',[code])
      if(!taken.rowCount)break
      code=generateInviteCode()
    }
    const expiresAt=new Date(Date.now()+10*60_000).toISOString()
    await pool.query('INSERT INTO device_invites(code,user_id,created_by,expires_at) VALUES($1,$2,$3,$4)',[code,user.id,identity.userId,expiresAt])
    const qrPayload=JSON.stringify({v:1,url:config.issuer,code,username:user.username})
    return c.json({code,serverUrl:config.issuer,username:user.username,displayName:user.display_name,role:user.role,expiresAt,qrPayload},201)
  })
  app.post('/invites/claim',async c=>{
    requireVersion(c.req.header('X-Client-Version')??'',config.minimumVersion)
    const {code}=inviteClaimSchema.parse(await c.req.json())
    const ip=c.req.header('X-Real-IP')??'local'
    const bucket=digest(`invite:${ip}`)
    const now=Date.now()
    for(const [k,v] of attempts) if(v.until<now) attempts.delete(k)
    const entry=attempts.get(bucket)??{count:0,until:now+15*60_000}
    if(entry.count>=15)throw new ApiError(429,'RATE_LIMIT','Réessayez plus tard')
    entry.count++;attempts.set(bucket,entry)
    const row=(await pool.query(`UPDATE device_invites AS i SET used_at=now()
      FROM app_users AS u WHERE i.user_id=u.id AND i.code=$1 AND i.used_at IS NULL
      AND i.expires_at>now() AND u.active=true
      RETURNING u.username,COALESCE(u.display_name,u.username) AS display_name,u.role`,[code])).rows[0]
    if(!row)throw new ApiError(404,'INVITE_INVALID','Code d’invitation invalide ou expiré')
    return c.json({serverUrl:config.issuer,username:row.username,displayName:row.display_name,role:row.role})
  })
  app.post('/devices/:id/approve',async c=>{
    const identity=c.get('identity')
    requirePc3(identity)
    const id=uuid7.parse(c.req.param('id')).toLowerCase()
    const {code}=z.object({code:z.string().regex(/^[a-f0-9]{16}$/)}).strict().parse(await c.req.json())
    const client=await pool.connect()
    try {
      await client.query('BEGIN')
      await client.query('SELECT pg_advisory_xact_lock(7311043)')
      const pc=await client.query(`SELECT 1 FROM devices d JOIN app_users u ON u.id=d.user_id
        WHERE d.id=$1 AND d.user_id=$2 AND d.revoked_at IS NULL AND d.approved_by=d.id
        AND d.credential_hash=$3 AND u.active AND u.role='admin' FOR UPDATE OF d,u`,
        [identity.deviceId,identity.userId,pc3Hash])
      if(!pc.rowCount)throw new ApiError(403,'PC3_REQUIRED','Poste principal requis')
      const pending=(await client.query(`SELECT r.* FROM device_requests r JOIN app_users u ON u.id=r.user_id
        WHERE r.device_id=$1 AND r.requested_at>now()-interval '15 minutes' AND u.active FOR UPDATE OF r,u`,[id])).rows[0]
      if(!pending || pending.credential_hash.slice(0,16)!==code)
        throw new ApiError(409,'INVALID_REQUEST','Demande ou code invalide')
      const active=await client.query('SELECT id FROM devices WHERE revoked_at IS NULL')
      if(active.rows.length>=maxDevices)throw new ApiError(409,'DEVICE_LIMIT',`Limite atteinte (${maxDevices} appareils actifs)`)
      await client.query(`INSERT INTO devices(id,user_id,name,platform,client_version,credential_hash,approved_by,approved_at)
        VALUES($1,$2,$3,$4,$5,$6,$7,now())`,[id,pending.user_id,pending.name,pending.platform,pending.client_version,pending.credential_hash,identity.deviceId])
      await client.query('DELETE FROM device_requests WHERE device_id=$1',[id])
      await client.query('COMMIT')
      return c.json({ok:true})
    } catch(error) {await client.query('ROLLBACK');throw error} finally {client.release()}
  })
  app.get('/users',async c=>{
    requirePc3(c.get('identity'))
    const rows=(await pool.query(`SELECT id,username,COALESCE(display_name,username) AS display_name,role,permissions_json,active,totp_enabled,created_at,updated_at FROM app_users ORDER BY created_at`)).rows
    return c.json({
      users: rows.map(r=>({
        id:r.id,username:r.username,displayName:r.display_name,role:r.role,
        permissions:effectivePermissions(r.role,r.permissions_json),
        active:r.active,totpEnabled:Boolean(r.totp_enabled),createdAt:r.created_at,updatedAt:r.updated_at,
      })),
    })
  })
  app.post('/users',async c=>{
    requirePc3(c.get('identity'))
    const input=createUserSchema.parse(await c.req.json())
    const id=newId()
    const perms=effectivePermissions(input.role,input.permissions)
    const passwordHash=await hash(input.password)
    const existing=await pool.query('SELECT id FROM app_users WHERE lower(username)=lower($1)',[input.username])
    if(existing.rowCount)throw new ApiError(409,'USERNAME_TAKEN','Cet identifiant existe déjà')
    const row=(await pool.query(
      `INSERT INTO app_users(id,username,display_name,password_hash,role,permissions_json,active,updated_at)
       VALUES($1,$2,$3,$4,$5,$6::jsonb,true,now())
       RETURNING id,username,display_name,role,permissions_json,active,created_at,updated_at`,
      [id,input.username,input.displayName,passwordHash,input.role,JSON.stringify(perms)]
    )).rows[0]
    return c.json({
      user:{
        id:row.id,username:row.username,displayName:row.display_name,role:row.role,
        permissions:effectivePermissions(row.role,row.permissions_json),
        active:row.active,createdAt:row.created_at,updatedAt:row.updated_at,
      }
    },201)
  })
  app.patch('/users/:id',async c=>{
    const identity=c.get('identity')
    requirePc3(identity)
    const id=uuid7.parse(c.req.param('id')).toLowerCase()
    const input=patchUserSchema.parse(await c.req.json())
    const client=await pool.connect()
    try {
      await client.query('BEGIN')
      const current=(await client.query('SELECT * FROM app_users WHERE id=$1 FOR UPDATE',[id])).rows[0]
      if(!current)throw new ApiError(404,'USER_NOT_FOUND','Utilisateur introuvable')
      if(id===identity.userId && (input.active===false || (input.role && input.role!=='admin')))
        throw new ApiError(409,'SEED_ADMIN_PROTECTED','Impossible de désactiver ou rétrograder le compte admin actif du Seed PC')
      const nextRole=input.role ?? current.role
      const nextActive=input.active ?? current.active
      const nextDisplayName=input.displayName ?? current.display_name ?? current.username
      const nextPerms=effectivePermissions(nextRole,input.permissions ?? current.permissions_json)
      if((current.role==='admin' && current.active) && (nextRole!=='admin' || !nextActive)){
        const admins=Number((await client.query("SELECT count(*) n FROM app_users WHERE role='admin' AND active=true AND id<>$1",[id])).rows[0].n)
        if(admins<1)throw new ApiError(409,'LAST_ADMIN_PROTECTED','Au moins un administrateur actif doit rester')
      }
      const row=(await client.query(
        `UPDATE app_users SET display_name=$2,role=$3,permissions_json=$4::jsonb,active=$5,updated_at=now()
         WHERE id=$1 RETURNING id,username,display_name,role,permissions_json,active,created_at,updated_at`,
        [id,nextDisplayName,nextRole,JSON.stringify(nextPerms),nextActive]
      )).rows[0]
      if(!nextActive){
        await client.query('DELETE FROM refresh_sessions WHERE user_id=$1',[id])
        await client.query('UPDATE devices SET revoked_at=COALESCE(revoked_at,now()) WHERE user_id=$1 AND id<>$2',[id,pc3Id])
      }
      await client.query('COMMIT')
      return c.json({
        user:{
          id:row.id,username:row.username,displayName:row.display_name,role:row.role,
          permissions:effectivePermissions(row.role,row.permissions_json),
          active:row.active,createdAt:row.created_at,updatedAt:row.updated_at,
        }
      })
    } catch(error) {await client.query('ROLLBACK');throw error} finally {client.release()}
  })
  app.post('/users/:id/reset-password',async c=>{
    requirePc3(c.get('identity'))
    const id=uuid7.parse(c.req.param('id')).toLowerCase()
    const {password}=resetPasswordSchema.parse(await c.req.json())
    const passwordHash=await hash(password)
    const updated=await pool.query('UPDATE app_users SET password_hash=$2,updated_at=now() WHERE id=$1',[id,passwordHash])
    if(!updated.rowCount)throw new ApiError(404,'USER_NOT_FOUND','Utilisateur introuvable')
    await pool.query('DELETE FROM refresh_sessions WHERE user_id=$1',[id])
    return c.json({ok:true})
  })
  app.post('/users/:id/totp/setup',async c=>{
    requirePc3(c.get('identity'))
    const id=uuid7.parse(c.req.param('id')).toLowerCase()
    const user=(await pool.query('SELECT id,username,COALESCE(display_name,username) AS display_name FROM app_users WHERE id=$1 AND active=true',[id])).rows[0]
    if(!user)throw new ApiError(404,'USER_NOT_FOUND','Utilisateur introuvable')
    const secret = new OTPAuth.Secret({ size: 20 }).base32
    await pool.query('UPDATE app_users SET totp_secret=$2,totp_enabled=true,totp_last_step=0,updated_at=now() WHERE id=$1',[id,secret])
    const totp = makeTotp(user.username, secret)
    return c.json({ secret, otpauthUri: totp.toString(), username: user.username, displayName: user.display_name, issuer: 'SMLPOS' })
  })
  app.post('/print-jobs',async c=>{
    const identity=c.get('identity')
    if(identity.role==='boss')throw new ApiError(403,'READ_ONLY_BOSS','Accès Patron en lecture seule')
    const input=printJobCreateSchema.parse(await c.req.json())
    const id=newId()
    await pool.query("DELETE FROM print_jobs WHERE created_at<now()-interval '2 hours'")
    await pool.query(
      'INSERT INTO print_jobs(id,device_id,user_id,kind,title,html) VALUES($1,$2,$3,$4,$5,$6)',
      [id,identity.deviceId,identity.userId,input.kind,input.title,input.html]
    )
    return c.json({ok:true,id},201)
  })
  app.get('/print-jobs/pending',async c=>{
    requirePc3(c.get('identity'))
    const rows=(await pool.query(
      "SELECT id,kind,title,html,created_at FROM print_jobs WHERE status='pending' AND created_at>now()-interval '10 minutes' ORDER BY created_at ASC LIMIT 10"
    )).rows
    return c.json({jobs:rows})
  })
  app.post('/print-jobs/:id/ack',async c=>{
    requirePc3(c.get('identity'))
    const id=uuid7.parse(c.req.param('id')).toLowerCase()
    const input=printJobAckSchema.parse(await c.req.json())
    await pool.query(
      "UPDATE print_jobs SET status=$2,error=$3,printed_at=now() WHERE id=$1",
      [id,input.status,input.error??null]
    )
    return c.json({ok:true})
  })
  app.get('/devices',async c=>{
    const identity=c.get('identity')
    const rows=(await pool.query(`SELECT id,name,platform,client_version,importer,last_seen_at,revoked_at,(id=$3) AS is_seed_pc,(revoked_at IS NULL AND last_seen_at>now()-interval '90 seconds') AS online FROM devices WHERE $1 IN ('admin','manager') OR id=$2 ORDER BY created_at`,[identity.role,identity.deviceId,pc3Id])).rows
    return c.json({devices:rows,currentDeviceId:identity.deviceId,seedPcId:config.pc3Id?.toLowerCase()??null})
  })
  app.post('/devices/heartbeat',async c=>{
    const identity=c.get('identity');await pool.query('UPDATE devices SET last_seen_at=now(),client_version=$2 WHERE id=$1',[identity.deviceId,c.req.header('X-Client-Version')])
    return c.json({ok:true,serverTime:new Date().toISOString()})
  })
  app.post('/devices/:id/revoke',async c=>{
    const identity=c.get('identity')
    requirePc3(identity)
    const id=uuid7.parse(c.req.param('id')).toLowerCase()
    if(id===identity.deviceId)throw new ApiError(409,'PC3_PROTECTED','Rotation hors ligne requise')
    await pool.query('UPDATE devices SET revoked_at=COALESCE(revoked_at,now()) WHERE id=$1',[id])
    await pool.query('DELETE FROM refresh_sessions WHERE device_id=$1',[id])
    return c.json({ok:true})
  })
  app.get('/sync/status',async c=>{
    const identity=c.get('identity')
    const rejections=(await pool.query('SELECT id,transaction_id,code,message,created_at FROM sync_rejections WHERE device_id=$1 ORDER BY created_at DESC LIMIT 25',[identity.deviceId])).rows
    return c.json({stage:'staging',liveWritesEnabled:config.liveWrites,seedingEnabled:false,rejections,importState:'awaiting_verified_dry_run'})
  })
  app.post('/sync/upload',async c=>{
    if(!config.liveWrites)throw new ApiError(503,'MIGRATION_NOT_APPROVED','Synchronisation des données en attente de validation')
    const identity=c.get('identity');const upload=uploadSchema.parse(await c.req.json());const hash=digest(canonical(upload))
    const client=await pool.connect()
    try{
      await client.query('BEGIN')
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[`${identity.deviceId}:${upload.transactionId}`])
      const previous=(await client.query('SELECT payload_hash FROM upload_transactions WHERE device_id=$1 AND transaction_id=$2',[identity.deviceId,upload.transactionId])).rows[0]
      if(previous){
        if(previous.payload_hash!==hash)throw new ApiError(409,'IDEMPOTENCY_CONFLICT','Identifiant de transaction déjà utilisé')
        await client.query('COMMIT');return c.json({ok:true,replayed:true})
      }
      for(const op of upload.ops){
        const table=validateOperation(op,identity.role);const data={...op.data};const name=identifier(op.table)
        if(op.op==='DELETE'){
          await client.query(`UPDATE ${name} SET deleted_at=now(),updated_at=now(),updated_by=$2,device_id=$3 WHERE id=$1`,[op.id,identity.userId,identity.deviceId]);continue
        }
        const columns=Object.keys(data);const values=columns.map(k=>data[k]);const names=columns.map(identifier)
        if(op.op==='PATCH'){
          if(!columns.length)throw new ApiError(422,'EMPTY_PATCH','Modification vide')
          const result=await client.query(`UPDATE ${name} SET ${names.map((n,i)=>`${n}=$${i+1}`).join(',')},updated_at=now(),updated_by=$${values.length+1},device_id=$${values.length+2} WHERE id=$${values.length+3} AND deleted_at IS NULL`,[...values,identity.userId,identity.deviceId,op.id])
          if(!result.rowCount)throw new ApiError(422,'ROW_MISSING','Enregistrement introuvable')
        }else{
          const allNames=['id',...columns,'updated_by','device_id'];const allValues=[op.id,...values,identity.userId,identity.deviceId]
          const placeholders=allValues.map((_,i)=>`$${i+1}`).join(',')
          const conflict=table.lww?`DO UPDATE SET ${[...names.map(n=>`${n}=excluded.${n}`),'updated_at=now()','updated_by=excluded.updated_by','device_id=excluded.device_id'].join(',')} WHERE ${name}.deleted_at IS NULL`:'DO NOTHING'
          const inserted=await client.query(`INSERT INTO ${name}(${allNames.map(identifier).join(',')}) VALUES(${placeholders}) ON CONFLICT(id) ${conflict} RETURNING id`,allValues)
          if(!inserted.rowCount){
            const same=(await client.query(`SELECT to_jsonb(t) @> $2::jsonb AS same FROM ${name} t WHERE id=$1`,[op.id,JSON.stringify(data)])).rows[0]?.same
            if(!same)throw new ApiError(422,'IMMUTABLE_RECORD','Historique existant différent')
          }
        }
      }
      for(const op of upload.ops.filter(op=>op.table==='documents' && op.op==='PUT')){
        const sums=(await client.query('SELECT count(*)::integer n,COALESCE(sum(total_ttc),0)::text total FROM lignes_document WHERE document_id=$1',[op.id])).rows[0]
        if(!sums.n || BigInt(sums.total)!==BigInt(String(op.data?.total_ttc)))throw new ApiError(422,'INVOICE_TOTAL_MISMATCH','Les lignes et le total doivent correspondre')
      }
      await client.query('INSERT INTO upload_transactions(device_id,transaction_id,payload_hash) VALUES($1,$2,$3)',[identity.deviceId,upload.transactionId,hash])
      await client.query('COMMIT');return c.json({ok:true,replayed:false})
    }catch(error){
      await client.query('ROLLBACK')
      let failure=error
      if(!(error instanceof ApiError)){
        const pgCode=(error as {code?:string}).code??''
        failure=pgCode.startsWith('23')?new ApiError(422,'CONSTRAINT_REJECTED','Contrainte métier non respectée'):new ApiError(503,'RETRY_REQUIRED','Réessayez cette transaction')
      }
      if(failure instanceof ApiError && failure.status>=400 && failure.status<500)await pool.query('INSERT INTO sync_rejections(id,device_id,transaction_id,code,message) VALUES($1,$2,$3,$4,$5)',[newId(),identity.deviceId,upload.transactionId,failure.code,failure.message])
      throw failure
    }finally{client.release()}
  })
  registerSeedRoutes(app,pool,seedEnabled,requirePc3)
  registerSync2Routes(app,pool,config.sync2Enabled===true,seedEnabled,pushEnabled,isPc3)
  app.notFound(c=>c.json({code:'NOT_FOUND'},404))
  return app
}

