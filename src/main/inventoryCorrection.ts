import { randomUUID } from 'crypto'

// Sessions are local and durable. Corrections are deltas, never replacement snapshots.
export function inventoryService(db: any) {
  db.exec(`CREATE TABLE IF NOT EXISTS inventory_correction_sessions (
    id TEXT PRIMARY KEY, created_at TEXT NOT NULL, status TEXT NOT NULL,
    snapshot_json TEXT NOT NULL, result_json TEXT
  )`)
  const products = (filter: string) => {
    if (!['ALL', 'F', 'NF'].includes(filter)) throw new Error('Filtre invalide')
    return db.prepare(`SELECT * FROM produits WHERE actif = 1 AND stock_actuel != 0
      AND (? = 'ALL' OR type = ?) ORDER BY nom, id`).all(filter, filter)
  }
  const session = (id: string) => {
    const row = db.prepare('SELECT * FROM inventory_correction_sessions WHERE id = ?').get(id)
    if (!row || row.status !== 'OPEN') throw new Error('Session inconnue ou déjà terminée')
    return row
  }
  const preview = (id: string, changes: { id: string; delta: number; reference?: string }[]) => {
    const saved = JSON.parse(session(id).snapshot_json)
    if (!Array.isArray(changes) || !changes.length || changes.length > saved.length) throw new Error('Aucune correction valide')
    const originals = new Map(saved.map((p: any) => [p.id, p]))
    const seen = new Set<string>()
    return changes.map(change => {
      if (!change || seen.has(change.id) || !Number.isSafeInteger(change.delta) || !change.delta) throw new Error('Écart invalide ou produit répété')
      seen.add(change.id)
      const original = originals.get(change.id) as any
      const current = db.prepare('SELECT * FROM produits WHERE id = ? AND actif = 1').get(change.id)
      if (!original || !current) throw new Error('Produit absent de la session ou supprimé')
      if (change.reference !== undefined && change.reference !== original.reference) throw new Error(`${current.nom} : référence et identifiant ne correspondent plus. Ne triez pas seulement une partie des colonnes.`)
      const serial = db.prepare('SELECT COUNT(*) AS n FROM serial_numbers WHERE produit_id = ?').get(change.id)
      if (serial.n || current.has_serial_number) throw new Error(`${current.nom} : utilisez la gestion S/N pour corriger ce stock`)
      const reserved = db.prepare("SELECT COUNT(*) AS n FROM avances_clients WHERE statut IN ('EN_COURS','SOLDE') AND type_avance = 'PRODUIT' AND (produit_id = ? OR produits_json LIKE ?)").get(change.id, `%${change.id}%`)
      if (reserved.n) throw new Error(`${current.nom} : produit réservé par une avance, vérifiez le dossier avant correction`)
      const after = current.stock_actuel + change.delta
      if (!Number.isSafeInteger(after) || after < 0) throw new Error(`${current.nom} : stock final négatif ou invalide`)
      return { id: current.id, nom: current.nom, baseline: original.stock_actuel, before: current.stock_actuel,
        movements: current.stock_actuel - original.stock_actuel, delta: change.delta, after }
    })
  }
  return {
    products,
    create(filter: string) {
      return db.transaction(() => {
        if (db.prepare("SELECT id FROM inventory_correction_sessions WHERE status = 'OPEN' LIMIT 1").get()) throw new Error('Une session est déjà ouverte. Importez son fichier, retéléchargez-le ou annulez-la avant de commencer un nouveau comptage.')
        const rows = products(filter)
        if (!rows.length) throw new Error('Aucun produit avec stock pour ce filtre')
        const id = randomUUID(), created_at = new Date().toISOString()
        db.prepare('INSERT INTO inventory_correction_sessions (id,created_at,status,snapshot_json) VALUES (?,?,?,?)')
          .run(id, created_at, 'OPEN', JSON.stringify(rows))
        return { id, created_at, rows }
      })()
    },
    list() { return db.prepare("SELECT id, created_at FROM inventory_correction_sessions WHERE status = 'OPEN' ORDER BY created_at DESC").all() },
    get(id: string) { const row = session(id); return { id, created_at: row.created_at, rows: JSON.parse(row.snapshot_json) } },
    cancel(id: string) { session(id); db.prepare("UPDATE inventory_correction_sessions SET status = 'CANCELLED' WHERE id = ?").run(id) },
    preview,
    apply(id: string, changes: { id: string; delta: number; before: number }[]) {
      return db.transaction(() => {
        const rows = preview(id, changes)
        for (const row of rows) {
          if (changes.find(c => c.id === row.id)?.before !== row.before) throw new Error('Le stock a changé depuis la prévisualisation. Réimportez le fichier pour actualiser les valeurs.')
        }
        for (const row of rows) db.prepare("UPDATE produits SET stock_actuel = ?, updated_at = datetime('now') WHERE id = ?").run(row.after, row.id)
        db.prepare("UPDATE inventory_correction_sessions SET status = 'APPLIED', result_json = ? WHERE id = ?").run(JSON.stringify(rows), id)
        return rows
      })()
    }
  }
}
