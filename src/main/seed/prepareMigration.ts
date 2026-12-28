import type Database from 'better-sqlite3'
import { readFileSync, writeFileSync } from 'node:fs'
import { createVerifiedBackup, hashFile } from './snapshot'

// Startup has no active cashier yet. Refuse a moving database, even if the
// online copy itself passes integrity_check.
export async function prepareMigration(db: Database.Database, folder: string) {
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' LIMIT 1").get()) return
  const version = db.pragma('data_version', { simple: true })
  const backup = await createVerifiedBackup(db, folder)
  if (!backup.ok || Object.values(backup.tables).some(t => t.live !== t.backup))
    throw new Error('Sauvegarde non vérifiée : intégrité ou comptage incorrect.')
  const manifest = backup.path + '.json'
  const content = JSON.stringify({ ...backup, createdAt: new Date().toISOString() }, null, 2)
  writeFileSync(manifest, content, { flag: 'wx', flush: true })
  if (readFileSync(manifest, 'utf8') !== content || await hashFile(backup.path) !== backup.sha256 ||
      db.pragma('data_version', { simple: true }) !== version)
    throw new Error('Données modifiées pendant la vérification de la sauvegarde.')
  return manifest
}
