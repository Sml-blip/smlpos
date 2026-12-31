import { randomInt, randomBytes, randomUUID } from 'node:crypto'

export type Player = { id:string; name:string; hint:string }
export type Pick = { id:string; winner:string|null }
export type Pool = { players:string[]; matches:Pick[] }
export type Stage = { label:string; pools:Pool[] }
export type Tournament = {
  id:string; at:number; eligible:string[]; roster:Player[];
  stages:Stage[]; active:number; finished:boolean; podium:string[];
}
const shuffled=<T>(items:T[])=>items.map(value=>({value,key:randomBytes(32).toString('hex')}))
  .sort((a,b)=>a.key.localeCompare(b.key)).map(x=>x.value)
function stage(players:string[],size:number,label:string,final=false):Stage{
 const pools:Pool[]=[]
 for(let i=0;i<players.length;i+=size)
   pools.push({players:players.slice(i,i+size),matches:Array.from({length:final?3:1},()=>({id:randomUUID(),winner:null}))})
 return {label,pools}
}
export function startTournament(roster:Player[]):Tournament{
 if(roster.length!==132||new Set(roster.map(p=>p.id)).size!==132)
  throw Error('Il faut exactement 132 participants uniques.')
 return {id:randomUUID(),at:Date.now(),eligible:roster.map(p=>p.id),
  roster:structuredClone(roster),stages:[stage(shuffled(roster.map(p=>p.id)),4,'Étape 1 · 33 poules de 4')],
  active:0,finished:false,podium:[]}
}
export function pick(t:Tournament,matchId:string):Tournament{
 if(t.finished)throw Error('Compétition terminée')
 const next=structuredClone(t)
 const pool=next.stages[next.active].pools.find(p=>p.matches.some(m=>m.id===matchId))
 const index=pool?.matches.findIndex(m=>m.id===matchId)??-1
 if(!pool||index<0||pool.matches[index].winner)throw Error('Choix déjà validé ou introuvable')
 if(pool.matches.slice(0,index).some(m=>!m.winner))throw Error('Validez le choix précédent')
 const previous=new Set(pool.matches.map(m=>m.winner).filter(Boolean))
 const candidates=pool.players.filter(id=>!previous.has(id))
 pool.matches[index].winner=candidates[randomInt(candidates.length)]
 return next
}
export function advance(t:Tournament):Tournament{
 if(t.finished)throw Error('Compétition terminée')
 const next=structuredClone(t),current=next.stages[next.active]
 if(current.pools.some(p=>p.matches.some(m=>!m.winner)))throw Error('Terminez tous les choix')
 if(next.active===3){
  next.podium=current.pools[0].matches.map(m=>m.winner!)
  next.finished=true
  return next
 }
 let players=current.pools.map(p=>p.matches[0].winner!)
 if(next.active===1){
  const eliminated=current.pools.flatMap(p=>p.players.filter(id=>id!==p.matches[0].winner))
  players.push(eliminated[randomInt(eliminated.length)])
 }
 const sizes=[3,3,4],labels=['Étape 2 · 11 poules de 3',
  'Étape 3 · 4 poules de 3 (1 repêché)','Finale · 4 joueurs, 3 gagnants']
 next.active++
 next.stages.push(stage(players,sizes[t.active],labels[t.active],t.active===2))
 return next
}
export function matchCount(t:Tournament){
 return t.stages.reduce((n,s)=>n+s.pools.reduce((v,p)=>v+p.matches.length,0),0)
}
