import type Database from 'better-sqlite3'

// Local snapshots stay outside the synced sales schema. Re-inserting a sale
// during sync or editing a ticket must not reprice its original products.
export function installProductCosts(db: Database.Database) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS sale_product_costs (
      vente_id TEXT NOT NULL, produit_id TEXT NOT NULL, cost REAL,
      PRIMARY KEY(vente_id, produit_id)
    );
    CREATE TRIGGER IF NOT EXISTS capture_product_cost AFTER INSERT ON lignes_vente
    WHEN NEW.produit_id IS NOT NULL AND NEW.vente_id IS NOT NULL
    BEGIN
      INSERT INTO sale_product_costs(vente_id, produit_id, cost)
      SELECT NEW.vente_id, id, ROUND(COALESCE(prix_achat_ttc,
        prix_achat * (1 + COALESCE(tva_achat_pct,0)/100.0)),3)
      FROM produits WHERE id=NEW.produit_id
      ON CONFLICT(vente_id,produit_id) DO NOTHING;
    END;
  `)
}

export function productMargins(db: Database.Database, shiftId: string) {
  // Allocate checkout discounts across all lines, including services, before
  // selecting products. Cumulative rounding keeps the last millime reconciled.
  return db.prepare(`
    WITH lines AS (
      SELECT v.id AS saleId, l.produit_id AS id, l.designation AS name, l.quantite AS qty,
        l.total_ligne AS amount, v.total_ttc AS paid, c.cost IS NULL AS estimated,
        COALESCE(c.cost, (
          SELECT ROUND(a.nouveau_prix_achat * (1 + COALESCE(a.tva_taux,0)/100.0),3)
          FROM lignes_facture_fournisseur a JOIN factures_fournisseurs f ON f.id=a.facture_id
          WHERE a.produit_id=l.produit_id AND a.nouveau_prix_achat>0
            AND f.statut_paiement NOT IN ('ANNULE','ANNULEE','BROUILLON')
            AND date(f.date_facture)<=date(v.created_at)
          ORDER BY date(f.date_facture) DESC, f.created_at DESC, a.rowid DESC LIMIT 1
        ), p.prix_achat_ttc, ROUND(p.prix_achat * (1 + COALESCE(p.tva_achat_pct,0)/100.0),3)) AS cost,
        SUM(l.total_ligne) OVER (PARTITION BY v.id) AS gross,
        SUM(l.total_ligne) OVER (PARTITION BY v.id ORDER BY l.rowid) AS running
      FROM ventes v JOIN lignes_vente l ON l.vente_id=v.id
      LEFT JOIN produits p ON p.id=l.produit_id
      LEFT JOIN sale_product_costs c ON c.vente_id=v.id AND c.produit_id=l.produit_id
      WHERE v.shift_id=? AND v.type='VENTE' AND COALESCE(v.type_vente,'TICKET')!='DEVIS'
        AND COALESCE(v.statut,'ACTIVE')!='ANNULEE'
    )
    SELECT saleId, id, name, qty, estimated, ROUND(cost*qty*1000) AS purchase,
      CASE WHEN gross>0 THEN ROUND(running*paid*1000/gross)-ROUND((running-amount)*paid*1000/gross)
        ELSE 0 END AS sale FROM lines WHERE id IS NOT NULL AND id!=''
  `).all(shiftId)
}

// Never let a margin lookup prevent shift closure or opening a saved report.
export function safeMargins(db: Database.Database, shiftId: string) {
  try { return productMargins(db, shiftId) }
  catch (error) {
    console.error('Bénéfice indisponible', error)
    return null
  }
}

export function withReportMargins(db: Database.Database, row: Record<string, unknown>) {
  let summary
  try { summary = JSON.parse(String(row.summary_json)) } catch { summary = {} }
  const lines = summary?.productMargins
  if (Array.isArray(lines) && lines.length && lines.every(l => l?.saleId && l.purchase != null)) return row
  const productMargins = safeMargins(db, String(row.shift_id))
  return { ...row, summary_json: JSON.stringify({ ...summary, productMargins }) }
}
