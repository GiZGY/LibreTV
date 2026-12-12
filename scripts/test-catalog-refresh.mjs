import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {PGlite} from '@electric-sql/pglite';
import {createSyncStore,indexEntry} from '../server/catalog-sync.mjs';
import {createRefreshStore,refreshCursor,refreshBatch} from '../server/catalog-refresh.mjs';
import {createIndexReader} from '../server/catalog-index.mjs';
const movie=(id,extra={})=>({id,title:'测试影片'+id,release_date:'2026-01-01',genres:[{id:878}],origin_country:['CN'],vote_average:7,vote_count:100,...extra});

test('bounded change interval, rollover and never skip a missing interval',()=>{
  const base={id:'1',coverage:{from:1990,to:2026,through:'2026-12-31'}};
  const c=refreshCursor(base,'2027-01-02');assert.equal(c.from,'2026-12-31');assert.equal(c.through,'2027-01-01');
  assert.equal(refreshCursor(base,'2026-12-31'),null);
  const daily=refreshCursor({...base,cursor:{mode:'delta'}},'2027-01-02');assert.equal(daily.from,'2027-01-01');
  assert.throws(()=>refreshCursor(base,'2027-02-01'),{status:409});
});

test('refresh capacity guard stops before creating a new revision',async()=>{
  const calls=[];
  const query=async sql=>{
    calls.push(sql);
    if(sql.includes("WHERE status='draft'"))return [];
    if(sql.includes("WHERE status='ready'"))return [{id:'1',coverage:{from:1990,to:2026,through:'2026-09-23'}}];
    if(sql.includes('mod(tmdb_id'))return [];
    if(sql.includes('pg_database_size'))return [{used:340*1024*1024,entries:100*1024*1024,total_rows:1000,base_rows:1000}];
    throw Error('Unexpected write');
  };
  await assert.rejects(createRefreshStore(query).beginRefresh('2026-09-25'),{status:507});
  assert.equal(calls.some(sql=>sql.includes('INSERT')),false);
});

test('two stored snapshots can safely create the next bounded daily revision',async()=>{
  const query=async(sql,values=[])=>{
    if(sql.includes('WITH draft AS'))return [{id:'12',version:12,cursor:JSON.parse(values[1]),coverage:JSON.parse(values[0])}];
    if(sql.includes("WHERE status='draft'"))return [];
    if(sql.includes("WHERE status='ready'"))return [{id:'11',coverage:{from:1990,to:2026,through:'2026-09-24'}}];
    if(sql.includes('mod(tmdb_id'))return [];
    if(sql.includes('pg_database_size'))return [{used:221.5*1024*1024,entries:221.5*1024*1024,total_rows:300000,base_rows:150000}];
    throw Error('Unexpected query');
  };
  const draft=await createRefreshStore(query).beginRefresh('2026-09-25');
  assert.equal(draft.id,'12');
  assert.equal(draft.cursor.mode,'delta');
});

test('real PostgreSQL refresh is atomic, rechecks exclusions, preserves pins and prunes safely',async()=>{
  const db=new PGlite();const q=async(sql,v)=>(await db.query(sql,v)).rows;
  try{
    await db.exec(await readFile(new URL('../server/catalog-schema.sql',import.meta.url),'utf8'));
    const full=createSyncStore(q),store=createRefreshStore(q);
    let base=await full.begin({from:1990,to:2026,today:'2026-09-23'});
    await assert.rejects(store.beginRefresh('2026-09-25'),{status:409});
    base=await full.checkpoint(base,{...base.cursor,queue:[],items:[],complete:true},[1,2,3].map(id=>indexEntry({...movie(id),genre_ids:[878]},'movie')));
    await full.publish(base);
    let state=await store.beginRefresh('2026-09-25');
    assert.equal((await store.beginRefresh('2026-09-25')).id,state.id);
    await assert.rejects(full.begin(),{status:409});
    await assert.rejects(store.publishRefresh(state),{status:409});
    let failed=false;
    const request=async url=>{
      if(url.pathname.endsWith('/changes')||url.pathname.includes('/discover/'))return {total_pages:1,results:url.pathname.includes('movie')?[{id:1},{id:2},{id:3},{id:4},{id:5}]:[]};
      const id=Number(url.pathname.split('/').at(-1));
      if(id===2&&!failed){failed=true;throw Object.assign(Error('transient'),{status:504});}
      if(id===3)throw Object.assign(Error('deleted'),{status:404});
      return movie(id,id===1?{title:'更新片名',vote_average:8}:id===2?{vote_average:4}:id===5?{title:'Foreign',translations:{translations:[{iso_639_1:'zh',iso_3166_1:'CN',data:{title:'新增中文片名'}}]}}:{});
    };
    await assert.rejects(refreshBatch({store,state,request,maxRequests:20}),{status:504});
    state=await store.load(state.id);
    assert.equal((await createIndexReader({query:q})({})).total,3);
    for(let i=0;i<20&&!state.cursor.complete;i++)state=await refreshBatch({store,state,request,maxRequests:20});
    assert.equal(state.cursor.complete,true);await store.publishRefresh(state);
    const current=await createIndexReader({query:q})({});
    assert.deepEqual(current.items.map(x=>x.id).sort(),['movie:1','movie:4','movie:5']);
    assert.equal((await createIndexReader({query:q})({revision:base.id})).total,3);
    assert.equal(await store.beginRefresh('2026-09-24'),null);
    await assert.rejects(store.publishRefresh(state),{status:409});
    // Retain two recent generations for active readers and rollback.
    for(let i=0;i<4;i++){
      const [r]=await q(`INSERT INTO catalog_revisions(status,coverage,cursor,published_at) VALUES('ready',$1::jsonb,'{}',now()-interval '4 days') RETURNING id::text`,[JSON.stringify(base.coverage)]);
      await q('INSERT INTO catalog_entries SELECT $1::bigint,media,tmdb_id,year,release_date,genres,countries,score,votes,popularity,payload FROM catalog_entries WHERE revision=$2::bigint',[r.id,base.id]);
    }
    const removed=await store.prune();assert.equal(removed.length,2);
    assert.equal((await q('SELECT count(*)::int n FROM catalog_entries WHERE revision=$1',[removed[0].id]))[0].n,0);
    assert.equal((await q('SELECT count(*)::int n FROM catalog_revisions'))[0].n,4);
  }finally{await db.close();}
});

test('isolated interval catalogue: immutable pins, CAS, delete, reinsert, no-op and bounded pruning',async()=>{
  const {createIntervalStore}=await import('../server/catalog-intervals.mjs');
  const db=new PGlite();const q=async(sql,p)=>(await db.query(sql,p)).rows;
  try{
    for(const name of ['catalog-schema.sql','catalog-intervals.sql'])await db.exec(await readFile(new URL('../server/'+name,import.meta.url),'utf8'));
    const store=createIntervalStore(q),full=createSyncStore(q),entry=(id,extra)=>indexEntry({...movie(id),genre_ids:[878],...extra},'movie');
    const live=async revision=>(await createIndexReader({query:q,intervals:true})(revision?{revision}:{})).items.map(i=>i.title).sort();
    let base=await full.begin({from:1990,to:2026,today:'2026-09-23'});
    const complete=c=>({...c,queue:[],items:[],complete:true});
    base=await full.checkpoint(base,complete(base.cursor),[entry(1),entry(2),entry(3)]);await full.publish(base);
    const s=await store.beginRefresh('2026-09-25');
    assert.equal((await q('select count(*)::int n from catalog_entries'))[0].n,3);
    await assert.rejects(store.publishRefresh(s),{status:409});
    let n=await store.checkpoint(s,s.cursor,[entry(1,{title:'更新片名'}),entry(2),entry(4)],[{media:'movie',tmdb_id:3}]);
    await assert.rejects(store.checkpoint(s,s.cursor,[entry(999)]),{status:409});
    n=await store.checkpoint(n,complete(n.cursor),[entry(1,{title:'更新片名'}),entry(3,{title:'回归影片'})],[{media:'movie',tmdb_id:4}]);
    assert.deepEqual(await live(),['测试影片1','测试影片2','测试影片3']);
    await store.publishRefresh(n);assert.deepEqual(await live(),['更新片名','测试影片2','回归影片'].sort());
    assert.equal((await q('select count(*)::int n from catalog_entries'))[0].n,5);
    let last=await store.beginRefresh('2026-09-26');
    last=await store.checkpoint(last,complete(last.cursor),[],[]);await store.publishRefresh(last);
    await q("update catalog_revisions set published_at=now()-interval '3 days'");await store.prune();
    await assert.rejects(live(base.id),{status:410});assert.deepEqual(await live(n.id),await live(last.id));
    assert.equal((await q('select count(*)::int n from catalog_entries'))[0].n,3);
  }finally{await db.close();}
});
test('latest episode sort uses aired regular episodes, not rebuilds, score edits, premieres or specials',async()=>{
 const {createIntervalStore}=await import('../server/catalog-intervals.mjs');
 const {latestEpisodeDate}=await import('../server/catalog-refresh.mjs');
 const db=new PGlite(),q=async(sql,p)=>(await db.query(sql,p)).rows;
 try{
  for(const name of ['catalog-schema.sql','catalog-intervals.sql'])await db.exec(await readFile(new URL('../server/'+name,import.meta.url),'utf8'));
  const store=createIntervalStore(q),full=createSyncStore(q);
  const entry=(id,date,season=1)=>{
   const raw={id,name:'样本剧集'+id,genre_ids:[18],vote_count:100,vote_average:7,first_air_date:'2005-04-01',
    last_episode_to_air:{season_number:season,episode_number:2,air_date:date}};
   const item=indexEntry(raw,'tv'),air=latestEpisodeDate(raw,'2026-12-10');
   if(air)item.payload.lastEpisodeDate=air;
   return item;
  };
  const entries=Array.from({length:24},(_,i)=>entry(i+1,i===23?'2026-12-10':'2026-12-08'));
  entries.push(entry(25,'2026-12-11'),entry(26,'2026-12-10',0),entry(27,'2026-02-30'),entry(28,null));
  const complete=c=>({...c,queue:[],items:[],complete:true});
  let base=await full.begin({from:1990,to:2026,today:'2026-12-10'});
  await full.publish(await full.checkpoint(base,complete(base.cursor),entries));
  const read=createIndexReader({query:q,intervals:true}),params={type:'电视剧',pageSize:20,sort:'最近更新'};
  await assert.rejects(read(params),{status:409});await assert.rejects(read({...params,type:'电影'}),{status:400});
  for(let n=0;n<30;n++){
   const today=new Date(Date.parse('2026-12-12')+86400000*n).toISOString().slice(0,10);
   const draft=await store.beginRefresh(today);
   assert.equal(draft.coverage.episodesReady,n===29);
   await store.publishRefresh(await store.checkpoint(draft,complete(draft.cursor),[]));
  }
  const first=await read(params);assert.equal(first.total,24);assert.equal(first.items[0].id,'tv:24');
  const second=await read({...params,page:2,revision:first.revision});
  assert.deepEqual(second.items.map(i=>i.id),['tv:20','tv:21','tv:22','tv:23']);
 }finally{await db.close();}
});
