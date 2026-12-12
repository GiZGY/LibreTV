import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {PGlite} from '@electric-sql/pglite';
import {createSyncStore,indexEntry} from '../server/catalog-sync.mjs';
import {createIntervalStore} from '../server/catalog-intervals.mjs';
import {createIndexReader} from '../server/catalog-index.mjs';
import {freshness,transition,verifyDelta} from '../server/catalog-health.mjs';

test('only the complete UTC watermark counts, even if a process is still active',()=>{
  const now=Date.parse('2026-12-14T00:00:00Z');
  const status=(job,through='2026-12-13')=>freshness({now,through,job});
  assert.equal(status(null),'ok');
  assert.equal(status({status:'running',updatedAt:new Date(now).toISOString()},'2026-12-11'),'stale');
  assert.equal(status({status:'running',updatedAt:new Date(now-900000).toISOString()}),'stalled');
  assert.equal(status({status:'budget-exhausted'}),'failed');
  assert.equal(status({status:'stopped-error-429'}),'failed');
  assert.equal(status(null,'2026-12-14'),'invalid');
  assert.equal(status(null,'2026-02-29'),'invalid');
  let previous;
  const events=['ok','failed','failed','stalled','stale','unreachable','ok','ok','stale'].map(s=>{
    const event=transition(previous,s);previous=s;return event;
  });
  assert.deepEqual(events.filter(Boolean),['alert','recovered','alert']);
});

test('two isolated daily runs, interrupted draft, validation, duplicate launch, retained previous pin',async()=>{
  const db=new PGlite(),q=async(sql,p)=>(await db.query(sql,p)).rows;
  try{
    for(const name of ['catalog-schema.sql','catalog-intervals.sql'])await db.exec(await readFile(new URL('../server/'+name,import.meta.url),'utf8'));
    const store=createIntervalStore(q),full=createSyncStore(q);
    const ready=async revision=>createIndexReader({query:q,intervals:true})({revision});
    const entries=['movie','tv'].flatMap(media=>Array.from({length:126},(_,i)=>{
      const date=(1990+i%37)+'-01-01';
      return indexEntry({id:i+1,title:'样本影片'+i,name:'样本剧集'+i,release_date:date,first_air_date:date,vote_count:200,vote_average:8,genre_ids:[18]},media);
    }));
    const complete=c=>({...c,queue:[],items:[],complete:true});
    const base=await full.begin({from:1990,to:2026,today:'2026-12-10'});
    await full.publish(await full.checkpoint(base,complete(base.cursor),entries));
    for(const today of ['2026-12-12','2026-12-13']){
      const previous=await ready();
      let draft=await store.beginRefresh(today);
      await assert.rejects(verifyDelta(q,draft,1024),{status:409});
      await assert.rejects(ready(draft.id),{status:410});
      draft=await store.checkpoint(draft,draft.cursor,[]);
      assert.deepEqual(await store.beginRefresh(today),draft);
      draft=await store.checkpoint(draft,complete(draft.cursor),[]);
      await assert.rejects(verifyDelta(q,draft,350*1024*1024),{status:507});
      const gone=entries.filter(e=>e.media==='movie'&&e.year===2002);
      draft=await store.checkpoint(draft,draft.cursor,[],gone);
      await assert.rejects(verifyDelta(q,draft,1024),{status:409});
      assert.equal((await ready()).revision,previous.revision);
      draft=await store.checkpoint(draft,draft.cursor,gone);
      assert.equal(await verifyDelta(q,draft,await store.capacity()),252);
      await store.publishRefresh(draft);
      assert.equal((await ready()).coverage.through,draft.cursor.through);
      assert.equal((await ready(previous.revision)).total,126);
      assert.equal(await store.beginRefresh(today),null);
    }
  }finally{await db.close();}
});
