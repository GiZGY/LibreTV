import test from 'node:test';
import assert from 'node:assert/strict';
import {createHomeCatalog} from '../server/home-catalog.mjs';
const catalogue=(start,count=20)=>Array.from({length:count},(_,i)=>({id:'movie:'+(start+i),title:'电影'+(start+i),cover:'https://image.tmdb.org/t/p/w500/p.jpg',rate:'7.5'}));
test('one daily shelf, new releases among heroes, no overlap, changed next day, stable across instances',async()=>{
  let now=Date.parse('2026-12-10T23:59:55Z'),calls=0;
  const saved=new Map(),sharedCache={get:key=>saved.get(key),set:(key,val)=>saved.set(key,val)};
  const options={now:()=>now,sharedCache,readPage:async q=>{calls++;return {items:q.sort==='最新上映'?[...catalogue(100),...catalogue(0,3)]:catalogue((q.page-1)*20)};}};
  const home=createHomeCatalog(options);
  const [one,two]=await Promise.all([home({}),home({})]);assert.deepEqual(one,two);assert.equal(calls,3);
  assert.equal(new Set(one.items.map(x=>x.id)).size,40);
  assert.ok(one.items.slice(0,8).some(x=>Number(x.id.split(':')[1])>=100));
  assert.deepEqual(await createHomeCatalog(options)({}),one);assert.equal(calls,3);
  now+=10000;const next=await home({});assert.equal(calls,6);assert.notDeepEqual(next.items.slice(0,8),one.items.slice(0,8));
});
test('stale or indexed recovery never becomes a fresh daily edition; upstream eligible again after cooldown',async()=>{
  let now=Date.parse('2026-12-10T06:00Z'),up=false,db=0;
  const home=createHomeCatalog({now:()=>now,readPage:async()=>{if(!up)throw Error('offline');return {items:catalogue(0)};},readIndex:async()=>{db++;return {items:catalogue(200)};}});
  assert.equal((await home({})).stale,true);assert.equal((await home({})).day,null);assert.equal(db,1);
  now+=61000;up=true;assert.equal((await home({})).day,'2026-12-10');now+=86400000;up=false;const saved=await home({});assert.equal(saved.stale,true);assert.equal(saved.day,'2026-12-10');assert.equal(db,1);
  await assert.rejects(home({genre:'非法'}),{status:400});await assert.rejects(home({type:'动漫'}),{status:400});
});
test('only eligible titles reach the shelf and a total outage is not an empty success',async()=>{
  const ineligible=['预告片','Foreign','电影解说'].map((title,i)=>({...catalogue(i,1)[0],title}));
  const invalid=[...ineligible,{...catalogue(4,1)[0],rate:'5.5'},{...catalogue(5,1)[0],cover:''}];
  const read=items=>createHomeCatalog({readPage:async()=>({items})});
  assert.deepEqual((await read([...catalogue(100,1),...invalid])({})).items,catalogue(100,1));
  await assert.rejects(read(invalid)({}),{status:503});
});
test('parallel cold shelves share three available upstream slots',async()=>{
 let running=0,peak=0,calls=0;
 const home=createHomeCatalog({readPage:async()=>{
   peak=Math.max(peak,++running);calls++;
   await new Promise(resolve=>setImmediate(resolve));running--;return {items:catalogue(0)};
 }});
 const result=await Promise.all([home({}),home({type:'电视剧'})]);
 assert.equal(calls,5);assert.equal(peak,3);assert.ok(result.every(s=>s.items.length));
});
