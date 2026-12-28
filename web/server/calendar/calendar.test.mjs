import test from 'node:test';import assert from 'node:assert/strict';import worker,{routeAllowed,originHeaders,mayRefresh,snapshotForRead,utcDay,calendarHealth,CalendarCache} from './calendar.mjs';import {LEAGUES,eventWindow} from './events-provider.mjs';
test('fixed GET and preflight only',()=>{for(const r of ['https://x/api/calendar?key=z','https://x/api/odds','https://x/'])assert.equal(routeAllowed(new Request(r)),false);assert.equal(routeAllowed(new Request('https://x/api/calendar',{method:'POST'})),false);assert.equal(routeAllowed(new Request('https://x/api/calendar')),true);});
test('CORS rejects foreign origins',()=>{assert.deepEqual(originHeaders('https://evil.test'),{});assert.equal(originHeaders('https://manuelalvarez.dev')['Access-Control-Allow-Origin'],'https://manuelalvarez.dev')});
test('cooldown and UTC bucket',()=>{assert.equal(mayRefresh({at:1},3600000),false);assert.equal(mayRefresh({at:1},3600001),true);assert.equal(utcDay(Date.UTC(2026,11,24)),'2026-12-24')});
test('cache removes elapsed matches and never extends old horizon',()=>{const now=Date.UTC(2026,11,24,12),prev=eventWindow(now-3600000),l=LEAGUES[0].id;const results=Object.fromEntries(LEAGUES.map(k=>[k.id,{state:'empty',events:[]} ]));results[l]={state:'available',events:[{time:now-1},{time:now+1}]};const result=snapshotForRead({...prev,checked:now-3600000,results},now);assert.equal(result.end,prev.end);assert.equal(result.start,now);assert.equal(result.results[l].events.length,1);assert.equal(result.checked,now-3600000)});

test('health observes cached status without exposing results or requesting provider',async()=>{
 const now=Date.now(),w=eventWindow(now),results=Object.fromEntries(LEAGUES.map(l=>[l.id,{state:'empty',events:[]}]));
 results[LEAGUES[0].id]={state:'available',events:[{home:'not for health'}]};
 results[LEAGUES[1].id]={state:'error',events:[]};
 const row={snapshot:JSON.stringify({...w,checked:now-1000,results})};
 const s=calendarHealth(row,true,now);assert.equal(s.status,'partial');assert.equal(s.cache.leagues.error,1);assert(!JSON.stringify(s).includes('not for health'));
 assert.equal(calendarHealth(row,false,now).status,'unconfigured');assert.equal(calendarHealth(null,true,now).status,'unverified');assert.equal(calendarHealth(row,true,now+3600000).status,'stale');
 const ops=[],ctx={storage:{sql:{exec(q){ops.push(q);if(!q.startsWith('CREATE')&&!q.startsWith('SELECT'))throw Error('health must be read only');return {toArray:()=>q.startsWith('SELECT')?[row]:[]}}}}};
 const cache=new CalendarCache(ctx,{ODDS_API_KEY:'mock-only'});
 let internalUrl;
 const env={CALENDAR:{idFromName(){return 'singleton'},get(){return{fetch:url=>{internalUrl=url;return cache.fetch(new Request(url));}}}}};
 let r=await worker.fetch(new Request('https://x/health',{headers:{Origin:'https://manuelalvarez.dev'}}),env);
 assert.equal(r.status,200);assert.equal(internalUrl,'https://calendar.internal/health');assert.equal((await r.json()).status,'partial');assert.equal(ops.filter(x=>x.startsWith('SELECT')).length,1);
 r=await worker.fetch(new Request('https://x/health?refresh=true'),env);assert.equal(r.status,404);
 r=await worker.fetch(new Request('https://x/health',{headers:{Origin:'https://unknown.test'}}),env);assert.equal(r.status,403);
 assert.equal(ops.filter(x=>x.startsWith('SELECT')).length,1);
});
