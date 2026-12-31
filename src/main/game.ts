import type Database from 'better-sqlite3'
import { randomBytes, randomUUID } from 'node:crypto'
import { startTournament, pick as pickMatch, advance as advanceStage, type Tournament } from './gameTournament'

type Entry = { id: string; name: string; phone: string; hint: string }
type Draw = { id: string; at: number; count: number; eligible: string[]; ranking: Entry[] }
type Config = { enabled: number; deadline: number; current_id: string | null }

export function normalizePhone(raw: string) {
  const compact = raw.replace(/[\s().-]/g, '')
  if (!/^\+?\d+$/.test(compact)) return ''
  const digits = compact.replace(/^(?:\+216|00216|216(?=\d{8}$))/, '')
  if (/^[2-57-9]\d{7}$/.test(digits)) return '+216' + digits
  if (digits.startsWith('+216') || digits.startsWith('00216')) return ''
  return /^\+[1-9]\d{7,14}$/.test(digits) ? digits : ''
}

export function eligible(rows: Entry[]) {
  const seen = new Set<string>()
  return rows.filter(row => {
    const phone = normalizePhone(row.phone)
    if (!phone || !row.name.trim() || seen.has(phone)) return false
    seen.add(phone)
    return true
  })
}

export function createGame(db: Database.Database) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS game_config (
      id INTEGER PRIMARY KEY CHECK(id=1), enabled INTEGER NOT NULL, deadline INTEGER NOT NULL, current_id TEXT
    );
    INSERT OR IGNORE INTO game_config(id,enabled,deadline,current_id) VALUES(1,0,0,NULL);
    CREATE TABLE IF NOT EXISTS game_entries (
      id TEXT PRIMARY KEY, deadline INTEGER NOT NULL, sale TEXT UNIQUE NOT NULL,
      name TEXT NOT NULL, phone TEXT NOT NULL, hint TEXT NOT NULL, deleted INTEGER DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS game_season ON game_entries(deadline,deleted);
    CREATE TABLE IF NOT EXISTS game_draws (id TEXT PRIMARY KEY, deadline INTEGER, result TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS game_tournaments (id TEXT PRIMARY KEY, deadline INTEGER NOT NULL, state TEXT NOT NULL);
  `)
  try { db.exec('ALTER TABLE game_config ADD COLUMN tournament_id TEXT') } catch { /* already added */ }
  try { db.exec("ALTER TABLE game_entries ADD COLUMN source_type TEXT NOT NULL DEFAULT 'VENTE'") } catch { /* already added */ }
  const config = () => db.prepare('SELECT * FROM game_config WHERE id=1').get() as Config
  const currentTournament = (): Tournament | null => {
    const id = (config() as Config & {tournament_id?:string|null}).tournament_id
    const row = id && db.prepare('SELECT state FROM game_tournaments WHERE id=?').get(id) as {state:string}|undefined
    return row ? JSON.parse(row.state) as Tournament : null
  }
  const drawById = (id: string | null): Draw | null => {
    if (!id) return null
    const row = db.prepare('SELECT result FROM game_draws WHERE id=?').get(id) as {result:string}
    return JSON.parse(row.result)
  }
  const active = "v.type='VENTE' AND COALESCE(v.type_vente,'TICKET')!='DEVIS' AND COALESCE(v.statut,'ACTIVE')!='ANNULEE'"
  function pool(deadline: number) {
    return eligible(db.prepare(`SELECT g.id,g.name,g.phone,g.hint FROM game_entries g
      LEFT JOIN ventes v ON g.source_type='VENTE' AND v.id=g.sale
      LEFT JOIN reparations r ON g.source_type='REPARATION' AND r.id=g.sale
      WHERE g.deleted=0 AND g.deadline=? AND (
        (g.source_type='VENTE' AND ${active}) OR
        (g.source_type='REPARATION' AND r.total_final>0 AND r.notes_technicien LIKE '%[SMLPOS_PAYMENT]%"paid":true%')
      )
      ORDER BY g.rowid DESC`).all(deadline) as Entry[])
  }
  function state(admin = false) {
    const c = config()
    const tournament = currentTournament()
    const draw = drawById(c.current_id)
    const entries = !c.enabled ? [] : tournament?.roster ?? draw?.ranking ?? pool(c.deadline)
    const publicEntry = ({id,name,hint}: Entry) => ({id,name,hint})
    return {
      enabled: !!c.enabled, deadline:c.deadline, count:entries.length, locked:!!draw || !!tournament,
      accepting: !!c.enabled && !draw && !tournament && Date.now()<c.deadline,
      recent: draw ? [] : entries.slice(0,3).map(publicEntry),
      participants: admin && !draw && !tournament ? entries.map(publicEntry) : [],
      tournament: admin ? tournament : null,
      result: admin && draw ? {id:draw.id, at:draw.at, count:draw.count, podium:draw.ranking.slice(0,3).map(publicEntry)} : null
    }
  }
  function toggle(enabled: boolean) {
    const deadline = new Date(new Date().getFullYear()+1,0,1).getTime()
    db.prepare('UPDATE game_config SET enabled=?,deadline=CASE WHEN deadline=0 THEN ? ELSE deadline END WHERE id=1').run(+enabled,deadline)
    return state()
  }
  function join(sale: string, name: string, raw: string, sourceType = 'VENTE') {
    const c = config()
    if (!c.enabled || c.current_id || currentTournament() || Date.now()>=c.deadline) throw Error('Inscriptions fermées')
    const phone = normalizePhone(raw)
    name = name.trim().replace(/\s+/g,' ')
    if (!phone || !name || name.length>80) throw Error('Vérifiez le nom et le téléphone (8 chiffres ou indicatif +).')
    let hint = ''
    if (sourceType === 'VENTE') {
      if (!db.prepare(`SELECT 1 FROM ventes v WHERE v.id=? AND ${active}`).get(sale)) throw Error('Vente non admissible')
      const items = db.prepare('SELECT designation FROM lignes_vente WHERE vente_id=? ORDER BY rowid LIMIT 2').all(sale) as {designation:string}[]
      hint = items.map(i=>i.designation).join(' · ').slice(0,90)
    } else if (sourceType === 'REPARATION') {
      const row = db.prepare(`SELECT type_appareil,description_panne FROM reparations
        WHERE id=? AND total_final>0 AND notes_technicien LIKE '%[SMLPOS_PAYMENT]%"paid":true%'`)
        .get(sale) as {type_appareil:string|null;description_panne:string|null}|undefined
      if (!row) throw Error('Réparation non payée')
      hint = ['Réparation',row.type_appareil,row.description_panne].filter(Boolean).join(' · ').slice(0,90)
    } else throw Error('Type de transaction non admissible')
    db.prepare('INSERT OR IGNORE INTO game_entries(id,deadline,sale,name,phone,hint,source_type) VALUES(?,?,?,?,?,?,?)')
      .run(randomUUID(),c.deadline,sale,name,phone,hint,sourceType)
    return state()
  }

  const change = db.transaction((action: string, expected: string, entryId: string) => {
    const c = config()
    if (!c.enabled || (c.current_id ?? '') !== expected) throw Error('État modifié, actualisez la page.')
    if (action === 'remove' && !c.current_id && entryId) {
      db.prepare(`UPDATE game_entries SET deleted=1 WHERE deadline=? AND phone=(
        SELECT phone FROM game_entries WHERE id=? AND deadline=?)`).run(c.deadline,entryId,c.deadline)
      return
    }
    if (action === 'season' && c.current_id && Date.now()>=c.deadline) {
      db.prepare('UPDATE game_config SET current_id=NULL, deadline=? WHERE id=1')
        .run(new Date(new Date().getFullYear()+1,0,1).getTime())
      return
    }
    if (action !== (c.current_id ? 'redraw' : 'draw')) throw Error('Action invalide')
    const frozen = pool(c.deadline)
    if (!frozen.length) throw Error('Aucun participant admissible')
    const keys = new Set<string>()
    const ranking = frozen.map(entry => {
      let key: string
      do { key = randomBytes(32).toString('hex') } while (keys.has(key))
      keys.add(key)
      return {key,entry}
    }).sort((a,b)=>a.key<b.key ? -1 : 1).map(item=>item.entry)
    const result: Draw = {id:randomUUID(), at:Date.now(), count:frozen.length, eligible:frozen.map(p=>p.id), ranking}
    db.prepare('INSERT INTO game_draws VALUES(?,?,?)').run(result.id,c.deadline,JSON.stringify(result))
    db.prepare('UPDATE game_config SET current_id=? WHERE id=1').run(result.id)
  })
  function contact(id:string) {
    const t = currentTournament()
    if (t && t.podium.includes(id)) {
      const row = db.prepare('SELECT phone FROM game_entries WHERE id=?').get(id) as {phone:string}|undefined
      return row?.phone ?? null
    }
    const c=config()
    if (!c.enabled || !c.current_id) return null
    return drawById(c.current_id)?.ranking.slice(0,3).find(p=>p.id===id)?.phone ?? null
  }
  const reset = db.transaction(() => {
    const c = config()
    if (!c.enabled) throw Error('Activez le jeu')
    // Preserve registrations and all saved match histories.
    db.prepare('UPDATE game_config SET current_id=NULL, tournament_id=NULL WHERE id=1').run()
    return state()
  })
  const competition = db.transaction((action:string, expected:string, matchId?:string, winner?:string) => {
    const c = config()
    if (!c.enabled) throw Error('Mode Jeu désactivé')
    const current = currentTournament()
    if ((current?.id ?? '') !== expected) throw Error('État modifié, actualisez la page')
    let next: Tournament
    if (action === 'start') {
      if (current) throw Error('Compétition déjà commencée')
      next = startTournament(pool(c.deadline).map(({id,name,hint}) => ({id,name,hint})))
      db.prepare('INSERT INTO game_tournaments(id,deadline,state) VALUES(?,?,?)')
        .run(next.id,c.deadline,JSON.stringify(next))
      db.prepare('UPDATE game_config SET tournament_id=?,current_id=NULL WHERE id=1').run(next.id)
    } else {
      if (!current) throw Error('Commencez la compétition')
      next = action === 'pick' ? pickMatch(current,matchId ?? '')
        : action === 'advance' ? advanceStage(current) : (() => { throw Error('Action invalide') })()
      db.prepare('UPDATE game_tournaments SET state=? WHERE id=?').run(JSON.stringify(next),next.id)
    }
    return state(true)
  })
  return {state, toggle, join, change:change.immediate, config, contact, reset:reset.immediate, competition:competition.immediate}
}
