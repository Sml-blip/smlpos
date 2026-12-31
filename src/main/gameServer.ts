import { ipcMain, shell, app } from 'electron'
import { createServer, type Server } from 'node:http'
import { randomBytes } from 'node:crypto'
import type Database from 'better-sqlite3'
import { createGame } from './game'
import page from './gamePage.html?raw'

export function setupGame(db: Database.Database) {
  let store: ReturnType<typeof createGame> | undefined
  const game = () => store ??= createGame(db)
  let server: Server | undefined
  let activeUrl = ''
  let activeUntil = 0
  let attempts = 0, retryAt = 0
  const stop = () => {
    server?.close(); server?.closeAllConnections(); server = undefined
    activeUrl = ''; activeUntil = 0
  }
  app.on('before-quit',stop)
  ipcMain.handle('game:state', () => game().state())
  ipcMain.handle('game:toggle', (_, enabled:boolean) => {
    if (typeof enabled !== 'boolean') throw Error('Mode invalide')
    if (!enabled) stop()
    return game().toggle(enabled)
  })
  ipcMain.handle('game:join', (_, sale:string, name:string, phone:string, sourceType?:string) => game().join(sale,name,phone,sourceType))
  function verifyAdmin(pin:string) {
    if (!game().config().enabled) throw Error('Activez le jeu')
    if (Date.now()<retryAt) throw Error('Patientez une minute')
    const saved = db.prepare("SELECT value FROM app_settings WHERE key='caisse_interne_pin'").get() as {value:string}|undefined
    if (!saved?.value) throw Error('Configurez le PIN de trésorerie dans Sécurité')
    if (pin!==saved.value) {
      if (++attempts>=5) { retryAt=Date.now()+60000; attempts=0 }
      throw Error('PIN incorrect')
    }
    attempts=0
  }
  ipcMain.handle('game:reset', (_, pin:string) => {
    verifyAdmin(pin)
    const fresh = game().reset()
    stop()
    return fresh
  })
  ipcMain.handle('game:admin', async (_, pin:string) => {
    verifyAdmin(pin)
    if (server?.listening && activeUrl && Date.now() < activeUntil) {
      await shell.openExternal(activeUrl)
      return new URL(activeUrl).origin
    }
    stop()
    let origin = ''
    const secret = randomBytes(32).toString('hex')
    const expires = Date.now()+12*3600000
    const local = createServer((req,res)=>{
      res.setHeader('Cache-Control','no-store')
      res.setHeader('Referrer-Policy','no-referrer')
      res.setHeader('Content-Security-Policy',"default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'")
      if (local!==server || Date.now()>expires || 'http://'+req.headers.host!==origin) return res.writeHead(403).end()
      if (req.method==='GET' && req.url==='/') return res.writeHead(200,{'Content-Type':'text/html; charset=utf-8'}).end(page)
      if (req.headers.authorization!=='Bearer '+secret || (req.method==='POST' && req.headers.origin!==origin)) return res.writeHead(403).end()
      res.setHeader('Content-Type','application/json')
      try {
        const path = new URL(req.url || '/',origin)
        if (req.method==='POST' && path.pathname==='/contact') {
          return res.end(JSON.stringify({phone:game().contact(path.searchParams.get('entry')||'')}))
        }
        if (req.method==='POST' && path.pathname==='/action') {
          const action = path.searchParams.get('action')||''
          if (action === 'reset') game().reset()
          else if (['start','pick','advance'].includes(action))
            game().competition(action,path.searchParams.get('expected')||'',
              path.searchParams.get('match')||'',path.searchParams.get('winner')||'')
          else game().change(action,path.searchParams.get('expected')||'',path.searchParams.get('entry')||'')
        } else if (req.method!=='GET' || req.url!=='/state') return res.writeHead(404).end()
        res.end(JSON.stringify(game().state(true)))
      } catch (e) {
        res.writeHead(409).end(JSON.stringify({error:e instanceof Error ? e.message : 'Erreur du jeu'}))
      }
    })
    server=local
    await new Promise<void>((resolve,reject)=>{
      local.once('error',reject)
      local.listen(0,'127.0.0.1',resolve)
    })
    const address=local.address()
    if (!address || typeof address==='string') throw Error('Serveur local indisponible')
    origin='http://127.0.0.1:'+address.port
    activeUrl=origin+'/#'+secret
    activeUntil=expires
    await shell.openExternal(activeUrl)
    return origin
  })
}
