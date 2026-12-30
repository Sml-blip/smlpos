import { TEST_BUILD, UPLOAD_LOCKED } from '../buildFlags'
import { app, BrowserWindow, dialog, ipcMain, safeStorage } from 'electron'
import { writeFileSync } from 'fs'
import { join } from 'path'
import { getArchiveDir } from '../dataPaths'
import { getDb } from '../db'
import { SeedLedger } from './ledger'
import { SeedService, type SecretBox } from './service'
import type { SeedReport } from './dryRun'
import { liveIssues, liveStatus, retryPush } from './monitor'
import { LegacySyncGate, startLiveRuntime } from './runtime'
import { reserveNumber } from './numbering'
import { PrinterService } from '../printer/PrinterService'

type Result<T> = { ok: true; data: T } | { ok: false; error: string }

const secretBox: SecretBox = {
  seal(plain) {
    try {
      return safeStorage.isEncryptionAvailable() ? safeStorage.encryptString(plain).toString('base64') : null
    } catch { return null }
  },
  open(sealed) {
    try { return safeStorage.decryptString(Buffer.from(sealed, 'base64')) } catch { return null }
  },
}

let service: SeedService | null = null
export const legacySyncGate = new LegacySyncGate(getDb)

/** Created on first use: merely installing/launching the update creates no ledger and contacts no server. */
function getService(legacyQueue: () => { pending: number; failed: number }): SeedService {
  if (service) return service
  const ledger = new SeedLedger(join(app.getPath('userData'), 'seed-state.db'))
  service = new SeedService({
    fetchImpl: TEST_BUILD ? async () => { throw new Error("Recette hors ligne") } : undefined,
    liveDb: getDb,
    ledger,
    archiveDir: getArchiveDir(),
    secrets: secretBox,
    appVersion: app.getVersion(),
    platform: process.platform,
    legacyQueue,
    quiesceLegacy: () => legacySyncGate.quiesce(),
  })
  return service
}

async function wrap<T>(fn: () => Promise<T> | T): Promise<Result<T>> {
  try {
    return { ok: true, data: await fn() }
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) }
  }
}

export function registerSeedIpc(legacyQueue: () => { pending: number; failed: number }): void {
  const svc = () => getService(legacyQueue)
  ipcMain.handle('sync2:prepareReplica', (_e, phrase: string) => wrap(() => svc().prepareReplica(phrase)))
  ipcMain.handle('sync2:joinReplica', () => wrap(async () => {
    void svc().bootstrapReplica().catch(() => { /* pull errors are persisted below */ })
  }))
  ipcMain.handle('sync2:reserveNumber', (_e, table: string, proposed: string) => reserveNumber(getDb(), table, proposed))
  ipcMain.handle('sync2:legacyBegin', () => UPLOAD_LOCKED ? null : legacySyncGate.begin())
  ipcMain.handle('sync2:legacyEnd', (_e, token: string) => legacySyncGate.end(String(token)))
  let remotePrintBusy = false
  if (!UPLOAD_LOCKED) startLiveRuntime(getDb, {
    drain: () => svc().drainLiveChanges(),
    pull: async () => {
      const result=await svc().pullLiveChanges()
      if(result.applied>0)for(const window of BrowserWindow.getAllWindows())window.webContents.send('sync2:changed',result.applied)
      return result
    },
    pollPrintJobs: async () => {
      if (remotePrintBusy) return
      const st = await svc().status(false).catch(() => null)
      if (!st?.deviceId || st.server?.seed?.state !== 'seeded') return
      const isSeedPc = st.server.devices?.some(d => d.device_id === st.deviceId && d.is_seed_pc) === true
      if (!isSeedPc) return
      remotePrintBusy = true
      try {
        const res = await svc().pendingPrintJobs().catch(() => null)
        if (!res || !res.jobs.length) return
        const db = getDb()
        const getSetting = (k: string) => (db.prepare('SELECT value FROM app_settings WHERE key=?').get(k) as { value?: string } | undefined)?.value?.trim() || ''
        const thermalPrinter = getSetting('impression_printer_ticket')
        const a4Printer = getSetting('impression_printer_a4')
        const thermalWidth = getSetting('impression_largeur') === '80' ? 80000 : 58000
        for (const job of res.jobs) {
          try {
            const printerName = job.kind === 'thermal' ? (thermalPrinter || undefined) : (a4Printer || undefined)
            const pageSize = job.kind === 'thermal' ? { width: thermalWidth, height: 297000 } : 'A4'
            const printResult = await PrinterService.printHtmlInHiddenWindow(job.html, {
              silent: !!printerName,
              printerName,
              pageSize,
              printBackground: true,
              timeoutMs: 60_000,
            })
            if (printResult.success) {
              await svc().ackPrintJob(job.id, 'printed').catch(() => {})
            } else {
              await svc().ackPrintJob(job.id, 'failed', printResult.error || 'Impression refusée par le pilote Windows').catch(() => {})
            }
          } catch (err) {
            await svc().ackPrintJob(job.id, 'failed', err instanceof Error ? err.message : String(err)).catch(() => {})
          }
        }
      } finally {
        remotePrintBusy = false
      }
    },
  })
  ipcMain.handle('sync2:issues', () => wrap(() => liveIssues(getDb())))
  ipcMain.handle('sync2:retry', () => wrap(() => retryPush(getDb())))
  ipcMain.handle('sync2:export', () => wrap(async () => {
    const result = await dialog.showSaveDialog({ defaultPath: 'smlpos-sync-diagnostics.json', filters: [{ name: 'JSON', extensions: ['json'] }] })
    if (result.canceled || !result.filePath) return null
    // Export metadata only: no row payloads, credentials or customer records.
    writeFileSync(result.filePath, JSON.stringify({ status: liveStatus(getDb()), issues: liveIssues(getDb()) }, null, 2), 'utf8')
    return result.filePath
  }))

  ipcMain.handle('seed:pendingDevices', () => wrap(() => svc().pendingDevices()))
  ipcMain.handle('seed:approveDevice', (_e, id:string, code:string) => wrap(() => svc().approveDevice(id,code)))
  ipcMain.handle('seed:denyDevice', (_e, id:string) => wrap(() => svc().denyDevice(String(id))))
  ipcMain.handle('team:createInvite', (_e, userId:string) => wrap(() => svc().createInvite(String(userId))))
  ipcMain.handle('team:claimInvite', (_e, baseUrl:string, code:string) => wrap(() => svc().claimInvite(String(baseUrl), String(code))))
  ipcMain.handle('seed:revokeDevice', (_e, id:string) => wrap(() => svc().revokeDevice(String(id))))
  ipcMain.handle('team:listUsers', () => wrap(() => svc().listUsers()))
  ipcMain.handle('team:createUser', (_e, input: {username:string; displayName:string; password:string; role:'admin'|'manager'|'cashier'|'boss'; permissions?:Record<string,boolean>}) => wrap(() => svc().createUser(input)))
  ipcMain.handle('team:updateUser', (_e, id:string, input: {displayName?:string; role?:'admin'|'manager'|'cashier'|'boss'; permissions?:Record<string,boolean>; active?:boolean}) => wrap(() => svc().updateUser(String(id), input)))
  ipcMain.handle('team:resetUserPassword', (_e, id:string, password:string) => wrap(() => svc().resetUserPassword(String(id), String(password))))
  ipcMain.handle('team:setupUserTotp', (_e, id:string) => wrap(() => svc().setupUserTotp(String(id))))
  ipcMain.handle('team:queuePrintJob', (_e, kind:'thermal'|'a4', title:string, html:string) => wrap(() => svc().queuePrintJob(kind, String(title), String(html))))
  ipcMain.handle('seed:enrollmentIdentity', (_e, baseUrl: string) => wrap(() => svc().enrollmentIdentity(String(baseUrl))))
  ipcMain.handle('seed:status', (_e, force?: boolean) => wrap(() => svc().status(!!force)))
  ipcMain.handle('seed:register', (_e, baseUrl: string, username: string, password: string, name: string) =>
    wrap(() => svc().registerDevice(String(baseUrl), String(username), String(password), String(name))))
  ipcMain.handle('seed:backupAndCheck', () => wrap(() => svc().backupAndCheck()))
  ipcMain.handle('seed:recheck', () => wrap(() => svc().recheck()))
  ipcMain.handle('seed:approve', (_e, phrase: string) => wrap(() => svc().approve(String(phrase))))
  // Upload runs in the background; progress and errors are read through seed:status.
  ipcMain.handle('seed:run', () => wrap(async () => {
    const s = svc()
    if (!s.canRun()) throw new Error('Seed is not approved')
    s.run().catch(() => { /* state + message are persisted by run() */ })
  }))
  ipcMain.handle('seed:pause', () => wrap(() => svc().pause()))
  ipcMain.handle('seed:newPass', () => wrap(() => svc().resetForNewPass()))
  ipcMain.handle('seed:rejected', () => wrap(() => svc().rejected()))
  ipcMain.handle('seed:exportReport', () => wrap(async () => {
    const st = await svc().status()
    const report = st.seed.report as SeedReport | null
    if (!report) throw new Error('No report yet')
    const r = await dialog.showSaveDialog({
      defaultPath: `smlpos-seed-report-${report.createdAt.slice(0, 10)}.json`,
      filters: [{ name: 'JSON', extensions: ['json'] }],
    })
    if (r.canceled || !r.filePath) return null
    writeFileSync(r.filePath, JSON.stringify(report, null, 2), 'utf8')
    return r.filePath
  }))
}
