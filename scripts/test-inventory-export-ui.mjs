import { build } from 'esbuild'
import { readFileSync, writeFileSync, readdirSync, mkdtempSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'

// Isolated Chromium UI test: no application database or real printing is used.
const require = createRequire(import.meta.url)
const root = resolve('.'), dir = mkdtempSync(join(tmpdir(), 'sml-inventory-ui-'))
const result = await build({ stdin: { contents: `
import React from 'react'; import {createRoot} from 'react-dom/client';
import Modal from './src/renderer/src/components/InventoryExportModal';
import * as XLSX from 'xlsx';
const rows=[{id:'p',nom:'Clavier mécanique',reference:'REF',code_barre:'001234',categorie:'Accessoires',type:'F',prix_achat:10,tva_achat_pct:19,stock_actuel:10},{id:'n',nom:'Câble USB Type-C',reference:'NF-1',type:'NF',prix_achat:5,tva_achat_pct:0,stock_actuel:3}];
const state=window.__test={saved:null,session:null,applies:0,pdfs:0,creates:0,updated:0};
window.api={inventory:{export:async f=>rows.filter(p=>f==='ALL'||p.type===f),list:async()=>state.session?[{id:'session',created_at:'2026-12-07T12:00:00Z'}]:[],create:async f=>{state.creates++;state.session={id:'session',rows:rows.filter(p=>f==='ALL'||p.type===f)};return state.session},get:async()=>state.session,cancel:async()=>{state.session=null},preview:async(id,changes)=>changes.map(c=>({...c,nom:rows.find(p=>p.id===c.id).nom,baseline:10,before:8,movements:-2,after:8+c.delta})),apply:async(id,changes)=>{state.applies++;state.session=null;return changes}},exportsSaveExcel:async b=>{state.saved=b;return {success:true}},reportsSavePdf:async()=>{state.pdfs++;return {success:true}}};
window.__import=()=>{const b=XLSX.read(state.saved,{type:'base64'});b.Sheets.Inventaire.H2={t:'n',v:2};const bytes=XLSX.write(b,{type:'array',bookType:'xlsx'});const input=document.querySelector('input[type=file]');const dt=new DataTransfer();dt.items.add(new File([bytes],'correction.xlsx'));input.files=dt.files;input.dispatchEvent(new Event('change',{bubbles:true}));};
const app=createRoot(document.getElementById('root'));app.render(React.createElement(Modal,{onClose:()=>{},onUpdated:()=>{state.updated++}}));
window.__ready=true;
`, resolveDir: root, loader: 'tsx' }, bundle: true, write: false, format: 'iife', platform: 'browser', jsx: 'automatic', define: { 'process.env.NODE_ENV': '"production"' } })
const assets = join(root, 'out/renderer/assets')
const css = readFileSync(join(assets, readdirSync(assets).find(x => /^index-.*\.css$/.test(x))), 'utf8')
writeFileSync(join(dir, 'index.html'), `<!doctype html><html><head><meta charset="utf-8"><style>${css}</style></head><body><div id="root"></div><script>${result.outputFiles[0].text.replaceAll('</script', '<\\/script')}</script></body></html>`)
writeFileSync(join(dir, 'test.cjs'), `
const {app,BrowserWindow}=require('electron');
const fs=require('fs');const assert=require('assert/strict');
app.setPath('userData',${JSON.stringify(join(dir,'profile'))});
app.whenReady().then(async()=>{
const win=new BrowserWindow({show:false,width:1200,height:900,webPreferences:{sandbox:true,backgroundThrottling:false}});
const js=s=>win.webContents.executeJavaScript(s);
async function waitFor(s){for(let i=0;i<100;i++){if(await js(s))return;await new Promise(r=>setTimeout(r,50))}throw new Error('Timeout '+s)}
async function click(label){await js('(()=>{const b=[...document.querySelectorAll("button")].find(b=>b.textContent.includes('+JSON.stringify(label)+'));if(!b||b.disabled)throw new Error("Missing/disabled button");b.click()})()');await new Promise(r=>setTimeout(r,100))}
async function shot(name){await new Promise(r=>setTimeout(r,500));await js('new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))');fs.writeFileSync(${JSON.stringify(dir)}+'/'+name+'.png',(await win.webContents.capturePage()).toPNG())}
try{
await win.loadFile(${JSON.stringify(join(dir,'index.html'))});await waitFor('window.__ready && document.body.innerText.includes("2")');
await shot('01-quick');
await click('F uniquement');await click('Exporter en Excel');assert.ok(await js('!!window.__test.saved'));assert.equal(await js('document.querySelectorAll("[role=alert]").length'),0);
await click('PDF');await click('Exporter en PDF');assert.equal(await js('window.__test.pdfs'),1);
await click('Corriger l’inventaire');await click('Télécharger l’Excel de correction');await waitFor('document.body.innerText.includes("Reprenez votre comptage")');
assert.equal(await js('window.__test.creates'),1);await shot('02-resume');
await js('window.__import()');await waitFor('document.body.innerText.includes("Vérifiez avant de confirmer")');assert.equal(await js('window.__test.applies'),0);await shot('03-preview');
await click('Appliquer 1 correction');await waitFor('document.body.innerText.includes("Votre inventaire est corrigé")');assert.equal(await js('window.__test.applies'),1);assert.equal(await js('window.__test.updated'),1);await shot('04-done');
await click('Export rapide');win.setSize(800,600);await new Promise(r=>setTimeout(r,200));assert.equal(await js('document.querySelector("footer").getBoundingClientRect().bottom <= innerHeight'),true);await shot('05-compact');
console.log('PASS: Excel, PDF, session, import, preview, apply and compact footer. Screenshots: '+${JSON.stringify(dir)});win.destroy();app.exit(0);
}catch(e){console.error(e);await shot('failure');win.destroy();app.exit(1)}
});
`)
const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE
const child = spawnSync(require('electron'), [join(dir, 'test.cjs')], { env, stdio: 'inherit', timeout: 90000 })
process.exitCode = child.status ?? 1
