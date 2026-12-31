import { useEffect, useState } from 'react'
import { Trophy, ExternalLink, RotateCcw } from 'lucide-react'
import type { Vente } from '../lib/types'

export type GameState = {
  enabled:boolean; accepting:boolean; locked:boolean; deadline:number; count:number
  recent: {id:string;name:string;hint:string}[]
}

const message = (err:unknown) => String(err).split('Error: ').pop() || 'Jeu indisponible'

export function useGame() {
  const [game,setGame] = useState<GameState>()
  useEffect(()=>{
    let active=true
    const refresh=()=>window.api.gameState?.().then(s=>{if(active)setGame(s)}).catch(()=>{})
    refresh()
    const timer=setInterval(refresh,5000)
    return ()=>{active=false;clearInterval(timer)}
  },[])
  return {game,setGame}
}

export function GameSettings(){
  const {game,setGame}=useGame()
  const [pin,setPin]=useState('')
  const [info,setInfo]=useState('')
  const [busy,setBusy]=useState(false)
  const [confirmReset,setConfirmReset]=useState(false)
  async function handle(action:'admin'|'toggle'|'reset'){
    if(!game || busy)return
    setBusy(true)
    setInfo('')
    try{
      if(action==='reset'){
        setGame(await window.api.gameReset(pin))
        setConfirmReset(false)
        setInfo('Compétition réinitialisée · participants conservés. Rouvrez la page locale.')
      } else if(action==='admin'){
        const origin=await window.api.gameAdmin(pin)
        setInfo('Page ouverte · '+origin+' · accès privé pendant 12 h')
      } else {
        setConfirmReset(false)
        setGame(await window.api.gameToggle(!game.enabled))
      }
    }catch(err){setInfo(message(err))}
    finally{setBusy(false);setPin('')}
  }
  return <section className="rounded-3xl bg-amber-100 text-amber-950 p-5 space-y-3">
    <div className="flex items-center gap-3">
      <Trophy aria-hidden="true"/><h3 className="flex-1 font-bold">Mode Jeu · Nouvel An</h3>
      <button type="button" role="switch" aria-checked={!!game?.enabled} aria-label="Mode Jeu" disabled={!game||busy}
        onClick={()=>void handle('toggle')} className={'rounded-full px-5 py-2 font-bold '+(game?.enabled?'bg-amber-950 text-white':'bg-white')}>
        {game?.enabled?'Activé':'Désactivé'}
      </button>
    </div>
    <p className="text-xs">Activation immédiate sur ce PC. Après chaque vente, proposez une inscription facultative. Un numéro = une chance. Désactiver conserve les inscriptions.</p>
    {game?.enabled && <>
      <p className="text-sm font-bold">{game.count} participant(s) · {game.locked?'Tirage enregistré':'Clôture le '+new Date(game.deadline).toLocaleDateString('fr-FR')}</p>
      {confirmReset && <p role="alert" className="rounded-xl bg-white p-3 text-sm text-red-900">
        Recommencer la compétition avec les mêmes participants ? Le podium sera retiré. Les inscriptions, ventes et anciens résultats resteront enregistrés.
      </p>}
      <form className="flex flex-wrap gap-2" onSubmit={e=>{e.preventDefault();void handle(confirmReset?'reset':'admin')}}>
        <input aria-label="PIN trésorerie" type="password" required autoComplete="off" placeholder="PIN trésorerie" className="rounded-full bg-white px-4 py-2 text-sm" value={pin} onChange={e=>setPin(e.target.value)}/>
        {confirmReset ? <>
          <button disabled={busy} className="rounded-full bg-red-700 text-white font-bold px-4 py-2 text-sm">Oui, réinitialiser</button>
          <button type="button" disabled={busy} onClick={()=>{setConfirmReset(false);setPin('');setInfo('')}} className="rounded-full bg-white px-4 py-2 text-sm">Annuler</button>
        </> : <>
          <button disabled={busy} className="flex items-center gap-2 bg-amber-950 text-white font-bold rounded-full px-4 py-2 text-sm"><ExternalLink size={16}/> Ouvrir le tirage local</button>
          <button type="button" disabled={busy} onClick={()=>{setInfo('');setConfirmReset(true)}} className="flex items-center gap-2 rounded-full border border-red-400 px-4 py-2 text-sm font-bold text-red-800"><RotateCcw size={16}/> Réinitialiser le jeu</button>
        </>}
      </form>
    </>}
    <p role="status" className="text-xs">{info}</p>
  </section>
}

export function GameCard({game}:{game:GameState}){
  const [now,setNow]=useState(Date.now)
  useEffect(()=>{
    const timer=setInterval(()=>setNow(Date.now()),1000)
    return ()=>clearInterval(timer)
  },[])
  const secs=Math.max(0,Math.floor((game.deadline-now)/1000))
  const clock=[Math.floor(secs/3600)%24,Math.floor(secs/60)%60,secs%60].map(n=>String(n).padStart(2,'0')).join(':')
  return <section className="bg-amber-100 text-amber-950 border border-yellow-300 rounded-3xl px-5 py-3">
    <div className="flex items-center gap-3 flex-wrap">
      <Trophy size={22}/><div className="flex-1"><div className="text-xs font-bold uppercase">Jeu du 1er janvier {new Date(game.deadline).getFullYear()}</div>
        <strong className="text-lg">{game.count} participant{game.count===1?'':'s'}</strong></div>
      <strong className="tabular-nums bg-white rounded-full px-4 py-2">{game.locked?'Podium enregistré':secs?Math.floor(secs/86400)+' j · '+clock:'Inscriptions closes'}</strong>
    </div>
    {game.recent.length>0 && <p className="text-xs truncate mt-1">Derniers inscrits · {game.recent.map(p=>p.name.split(' ')[0]).join(' · ')}</p>}
  </section>
}

export type GameTransaction = Pick<Vente,'id'|'numero'|'client_nom'|'client_tel'> & { sourceType?: 'VENTE'|'REPARATION' }
export function GameInvite({sale,close}:{sale:GameTransaction;close:(updated?:GameState)=>void}){
  const [name,setName]=useState(sale.client_nom || '')
  const [phone,setPhone]=useState(sale.client_tel || '')
  const [error,setError]=useState('')
  const [busy,setBusy]=useState(false)
  async function submit(){
    if(busy)return
    setBusy(true)
    try{close(await window.api.gameJoin(sale.id,name,phone,sale.sourceType))}
    catch(err){setError(message(err));setBusy(false)}
  }
  return <div className="fixed inset-0 z-[200] bg-black/45 grid place-items-center p-4"
    onKeyDown={e=>{e.stopPropagation();if(e.key==='Escape'&&!busy)close()}}>
    <style>{'@media(prefers-reduced-motion:no-preference){@keyframes prizeIn{from{opacity:0;transform:translateY(24px) scale(.85) rotate(-3deg)}}.prize-in{animation:prizeIn .45s cubic-bezier(.2,1.5,.5,1)}}'}</style>
    <form role="dialog" aria-modal="true" aria-labelledby="game-title" onSubmit={e=>{e.preventDefault();void submit()}}
      className="prize-in w-full max-w-md max-h-full overflow-auto bg-yellow-100 text-amber-950 rounded-[32px] p-7 space-y-4 shadow-2xl">
      <div className="flex gap-3 items-center text-sm font-bold"><Trophy size={30}/> Transaction enregistrée · {sale.numero}</div>
      <h2 id="game-title" className="text-3xl font-black">Une chance de gagner ?</h2>
      <p className="text-sm">Avec l’accord du client uniquement. Nom et aperçu des achats visibles au tirage. Téléphone privé pour le contact. Une chance par numéro.</p>
      <input required autoFocus maxLength={80} aria-label="Nom du participant" placeholder="Prénom ou nom" className="w-full rounded-2xl bg-white px-4 py-3" value={name} onChange={e=>setName(e.target.value)}/>
      <input required type="tel" maxLength={28} aria-label="Téléphone" placeholder="Téléphone · 2X XXX XXX" className="w-full rounded-2xl bg-white px-4 py-3" value={phone} onChange={e=>setPhone(e.target.value)}/>
      {error && <p role="alert" className="text-red-800 text-sm">{error}</p>}
      <div className="flex gap-2">
        <button type="button" disabled={busy} onClick={()=>close()} className="rounded-full bg-white px-5 py-3 font-bold">Passer</button>
        <button disabled={busy} className="flex-1 rounded-full bg-amber-950 text-white py-3 font-bold">{busy?'Inscription…':'Participer ★'}</button>
      </div>
    </form>
  </div>
}
