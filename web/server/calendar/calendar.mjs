import {eventWindow,loadAgenda,LEAGUES} from './events-provider.mjs';
const HOUR=3600000, DAY_MAX=24;
const headers={'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'};
const response=(body,status=200,extra={})=>new Response(JSON.stringify(body),{status,headers:{...headers,...extra}});
export function routeAllowed(request){const u=new URL(request.url);return u.pathname==='/api/calendar'&&!u.search&&['GET','OPTIONS'].includes(request.method)}
export function originHeaders(origin){const valid=['https://manuelalvarez.dev','https://manu-alvarez.github.io'];return valid.includes(origin)?{'Access-Control-Allow-Origin':origin,'Vary':'Origin'}:{}}
export const mayRefresh=(previous,now)=>!previous||now-previous.at>=HOUR;
export const utcDay=now=>new Date(now).toISOString().slice(0,10);
export function snapshotForRead(snapshot,now){const current=eventWindow(now);return {...snapshot,start:current.start,end:Math.min(snapshot.end,current.end),results:Object.fromEntries(LEAGUES.map(l=>{const r=snapshot.results[l.id];const events=r.events.filter(e=>e.time>=current.start&&e.time<current.end);return [l.id,{...r,events,state:r.state==='error'?'error':events.length?'available':'empty'}]}))}}
// Observation only: this never refreshes the agenda, reserves a call or exposes events/credentials.
export function calendarHealth(row,configured,now=Date.now()){
 let snapshot=null;
 try{if(row?.snapshot)snapshot=JSON.parse(row.snapshot)}catch{}
 const checked=Number.isFinite(snapshot?.checked)&&snapshot.checked<=now?snapshot.checked:null;
 const ageMs=checked===null?null:now-checked;
 const stateCounts={available:0,empty:0,error:0};
 for(const league of LEAGUES){const state=snapshot?.results?.[league.id]?.state;stateCounts[Object.hasOwn(stateCounts,state)?state:'error']++}
 const fresh=checked!==null&&ageMs<HOUR&&Number.isFinite(snapshot?.end)&&snapshot.end>now;
 const observed=checked!==null&&stateCounts.available+stateCounts.empty>0;
 const status=!configured?'unconfigured':checked===null?'unverified':!observed?'error':!fresh?'stale':stateCounts.error?'partial':'cached';
 return {service:'combipro-calendar',status,configured,cache:{lastChecked:checked,ageMs,fresh,leagues:checked===null?null:stateCounts},provider:'observed-cache-only'};
}
export class CalendarCache {
 constructor(ctx,env){this.ctx=ctx;this.env=env;this.pending=null;this.sql=ctx.storage.sql;this.sql.exec('CREATE TABLE IF NOT EXISTS cache (id INTEGER PRIMARY KEY, attempt INTEGER NOT NULL, day TEXT NOT NULL, calls INTEGER NOT NULL, snapshot TEXT)');}
 read(){return this.sql.exec('SELECT attempt,day,calls,snapshot FROM cache WHERE id=1').toArray()[0]}
 async fetch(request){
  if(request&&new URL(request.url).pathname==='/health'&&request.method==='GET')return response(calendarHealth(this.read(),!!this.env.ODDS_API_KEY));
  const now=Date.now(); let row=this.read();
  if(this.pending){await this.pending;row=this.read();return row?.snapshot?response(snapshotForRead(JSON.parse(row.snapshot),Date.now())):response({error:'Calendario temporalmente no disponible.'},503);}
  if(row&&!mayRefresh({at:row.attempt},now)) return row.snapshot?response(snapshotForRead(JSON.parse(row.snapshot),now)):response({error:'Calendario temporalmente no disponible. Inténtalo más tarde.'},503);
  const day=utcDay(now),calls=row?.day===day?row.calls:0;
  if(calls>=DAY_MAX)return row?.snapshot?response(snapshotForRead(JSON.parse(row.snapshot),now)):response({error:'Actualización diaria aplazada.'},503);
  if(!this.env.ODDS_API_KEY)return response({error:'Calendario no configurado.'},503);
  // Reserve before upstream calls. On interruption, no automatic retry until cooldown expires.
  this.sql.exec('INSERT INTO cache(id,attempt,day,calls,snapshot) VALUES(1,?,?,?,?) ON CONFLICT(id) DO UPDATE SET attempt=excluded.attempt,day=excluded.day,calls=excluded.calls',now,day,calls+1,row?.snapshot??null);
  this.pending=this.refresh(now).finally(()=>{this.pending=null});return this.pending;
 }
 async refresh(now){const w=eventWindow(now),controller=new AbortController(),timer=setTimeout(()=>controller.abort(),12000);try{
  const results=await loadAgenda(this.env.ODDS_API_KEY,w,controller.signal); const snapshot={start:w.start,end:w.end,checked:Date.now(),results};
  this.sql.exec('UPDATE cache SET snapshot=? WHERE id=1',JSON.stringify(snapshot));return response(snapshot);
 }catch{return response({error:'No se pudo actualizar el calendario.'},503)}finally{clearTimeout(timer)}}
}
export default {async fetch(request,env){
 const u=new URL(request.url),health=u.pathname==='/health'&&!u.search&&['GET','OPTIONS'].includes(request.method);
 if(!health&&!routeAllowed(request))return response({error:'Ruta no disponible.'},404);
 const origin=request.headers.get('Origin'),cors=originHeaders(origin);if(origin&&!cors['Access-Control-Allow-Origin'])return response({error:'Origen no autorizado.'},403);
 if(request.method==='OPTIONS')return new Response(null,{status:204,headers:{...cors,'Access-Control-Allow-Methods':'GET, OPTIONS','Access-Control-Max-Age':'3600','Vary':'Origin'}});
 try{const r=await env.CALENDAR.get(env.CALENDAR.idFromName('shared-schedule-v1')).fetch(health?'https://calendar.internal/health':'https://calendar.internal/');return new Response(r.body,{status:r.status,headers:{...headers,...cors}})}catch{return response({error:'Calendario temporalmente no disponible.'},503,cors)}
}};
