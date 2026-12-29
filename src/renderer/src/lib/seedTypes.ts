/** Renderer-side mirror of the main-process seed panel types (src/main/seed). */
export type SeedResult<T> = { ok: true; data: T } | { ok: false; error: string }

export interface SeedIssue { table: string; code: string; column?: string; count: number; samples: string[] }

export interface SeedTableReport {
  name: string
  rows: number
  seedable: number
  skipped: number
  moneyColumns: string[]
  moneySumsMillimes: Record<string, number>
}

export interface SeedReportView {
  status: 'passed' | 'blocked'
  createdAt: string
  backupPath: string
  backupSha256: string
  schemaVersion: string | null
  tables: SeedTableReport[]
  blockers: SeedIssue[]
  warnings: SeedIssue[]
  notes: string[]
  excludedTables: string[]
  excludedSettingKeys: string[]
  digest: string
}

export interface SeedServerDevice {
  device_id: string
  name: string
  platform: string
  role?: string
  app_version?: string
  last_seen_at: string | null
  online?: boolean
  is_seed_pc?: boolean
  revoked_at?: string | null
}

export type TeamRole = 'admin' | 'manager' | 'cashier' | 'boss'
export type TeamPermissionKey = 'sell' | 'shifts' | 'refunds' | 'inventory' | 'purchases' | 'treasury' | 'users'
export interface TeamUser {
  id: string
  username: string
  displayName: string
  role: TeamRole
  permissions: Record<TeamPermissionKey, boolean>
  active: boolean
  createdAt: string
  updatedAt: string
}

export type SeedStateName =
  | 'idle' | 'backup_ok' | 'checked' | 'blocked' | 'approved' | 'running'
  | 'paused' | 'finalizing' | 'done' | 'needs_review' | 'failed'

export interface SeedPanelStatus {
  live: {
    prepared: boolean; enabled: boolean; joining: boolean; bootstrapState: 'idle' | 'downloading' | 'verifying' | 'complete' | 'review' | 'error'; bootstrapRows: number; bootstrapPages: number
    bootstrapVerification: { serverSeq: number; tables: number; rows: number; moneyFields: number } | null
    backend: 'legacy' | 'vps'; pending: number; rejected: number; pullRejected: number
    cursor: number; serverSeq: number | null; lag: number | null; lastPush: string | null; lastPull: string | null
    pushError: string | null; pullError: string | null; retryAt: number
  }
  connection: 'unconfigured' | 'unregistered' | 'online' | 'offline' | 'auth_failed'
  connectionError: string | null
  baseUrl: string | null
  deviceId: string | null
  deviceName: string | null
  sessionPersisted: boolean
  server: { server_time: string; devices: SeedServerDevice[]; seed: { state: string } } | null
  seed: {
    state: SeedStateName
    message: string | null
    report: SeedReportView | null
    backup: { path: string; bytes: number; sha256: string; ok: boolean; problems: string[] } | null
    progress: { table: string | null; tableIndex: number; tableCount: number; sent: number; total: number; startedAt: string | null }
    ackedRows: number
    totalRows: number
    rejectedCount: number
    canApprove: boolean
    canRun: boolean
  }
  legacyQueue: { pending: number; failed: number }
}

export interface SeedRejectedOp { op_id: string; table_name: string; pk: string; code: string; message: string; at: string }

export interface PendingDeviceRequest {
  device_id: string
  username: string
  display_name?: string
  name: string
  platform: string
  code?: string
  match_code?: string
  requested_at?: string
}

export interface DeviceInvite {
  code: string
  serverUrl: string
  username: string
  displayName: string
  role: string
  expiresAt: string
  qrPayload: string
}

export interface SeedApi {
  sync2PrepareReplica: (phrase: string) => Promise<SeedResult<void>>
  sync2JoinReplica: () => Promise<SeedResult<void>>
  sync2Issues: () => Promise<SeedResult<{ source: 'push' | 'pull'; seq: number; table: string; pk: string; reason: string; at: string }[]>>
  sync2Retry: () => Promise<SeedResult<void>>
  sync2Export: () => Promise<SeedResult<string | null>>
  seedStatus: (force?: boolean) => Promise<SeedResult<SeedPanelStatus>>
  seedPendingDevices: () => Promise<SeedResult<{requests: PendingDeviceRequest[]}>>
  seedApproveDevice: (id:string, code:string) => Promise<SeedResult<{ok:boolean}>>
  seedDenyDevice: (id:string) => Promise<SeedResult<{ok:boolean}>>
  teamCreateInvite: (userId:string) => Promise<SeedResult<DeviceInvite>>
  teamClaimInvite: (baseUrl:string, code:string) => Promise<SeedResult<{serverUrl:string; username:string; displayName:string; role:string}>>
  seedRevokeDevice: (id:string) => Promise<SeedResult<{ok:boolean}>>
  teamListUsers: () => Promise<SeedResult<{users: TeamUser[]}>>
  teamCreateUser: (input: {username:string; displayName:string; password:string; role:TeamRole; permissions?:Partial<Record<TeamPermissionKey, boolean>>}) => Promise<SeedResult<{user: TeamUser}>>
  teamUpdateUser: (id:string, input: {displayName?:string; role?:TeamRole; permissions?:Partial<Record<TeamPermissionKey, boolean>>; active?:boolean}) => Promise<SeedResult<{user: TeamUser}>>
  teamResetUserPassword: (id:string, password:string) => Promise<SeedResult<{ok:boolean}>>
  teamSetupUserTotp: (id:string) => Promise<SeedResult<{secret:string;otpauthUri:string;username:string;displayName:string;issuer:string}>>
  teamQueuePrintJob: (kind:'thermal'|'a4', title:string, html:string) => Promise<SeedResult<{ok:boolean;id:string}>>
  seedEnrollmentIdentity: (baseUrl: string) => Promise<SeedResult<{ baseUrl: string; deviceId: string; secretSha256: string }>>
  seedRegister: (baseUrl: string, username: string, password: string, name: string) => Promise<SeedResult<void>>
  seedBackupAndCheck: () => Promise<SeedResult<SeedReportView>>
  seedRecheck: () => Promise<SeedResult<SeedReportView>>
  seedApprove: (phrase: string) => Promise<SeedResult<void>>
  seedRun: () => Promise<SeedResult<void>>
  seedPause: () => Promise<SeedResult<void>>
  seedNewPass: () => Promise<SeedResult<void>>
  seedRejected: () => Promise<SeedResult<SeedRejectedOp[]>>
  seedExportReport: () => Promise<SeedResult<string | null>>
}
