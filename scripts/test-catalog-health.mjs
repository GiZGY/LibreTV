import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {randomBytes} from 'node:crypto';
import {PGlite} from '@electric-sql/pglite';
import {QueueClient} from '@vercel/queue';
import {createSyncStore,indexEntry} from '../server/catalog-sync.mjs';
import {createIntervalStore} from '../server/catalog-intervals.mjs';
import {createIndexReader} from '../server/catalog-index.mjs';
import {freshness,transition,verifyDelta} from '../server/catalog-health.mjs';
import {advanceCatalogSlice} from '../server/catalog-slice.mjs';
import {catalogDelivery,catalogTopic} from '../server/catalog-queue.mjs';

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

async function withCatalog(run){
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
    await run({store,q,ready,entries,complete});
  }finally{await db.close();}
}

test('two isolated daily runs, interrupted draft, validation, duplicate launch, retained previous pin',()=>
  withCatalog(async({store,q,ready,entries,complete})=>{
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
  }));

test('bounded slices fence concurrent writers, resume, validate and publish only once',()=>
  withCatalog(async({store,q,ready})=>{
    const day='2026-12-12',nextDay='2026-12-13',before=await ready();
    let time=Date.parse(nextDay+'T08:00:00Z'),calls=0,interrupt=true;
    const request=async url=>{
      calls++;time+=2500;
      const id=Number(url.pathname.split('/').pop());
      if(id)return {id,name:'剧集'+id,title:'影片'+id,release_date:'2026-01-01',vote_average:8,vote_count:200};
      if(interrupt){interrupt=false;throw Object.assign(Error('slow down'),{status:429,retryAfterMs:5000});}
      return {results:[],total_pages:0};
    };
    const run=msg=>advanceCatalogSlice({query:q,request,now:()=>time,...msg});
    for(const invalid of ['2026-12-14','2026-02-30','12/12/2026',null,{},[]])
      await assert.rejects(run({day:invalid}),{status:400});
    for(const through of ['2026-12-18','2026-02-31',null])
      await assert.rejects(advanceCatalogSlice({day,query:async()=>[{through}],now:()=>time}),{status:409});

    const draft=await store.beginRefresh(day);
    const abandoned=await store.claimSlice(draft,'interrupted');
    await assert.rejects(run({day}),{status:429});
    await assert.rejects(store.claimSlice(draft,'duplicate'),{status:429});
    assert.equal(calls,0);
    await q(`UPDATE catalog_revisions SET cursor=jsonb_set(cursor,'{lease,until}',to_jsonb(now()-interval '1 second')) WHERE status='draft'`);
    await assert.rejects(run({day}),{status:429,retryAfterMs:5000});
    assert.equal((await ready()).revision,before.revision);
    assert.equal(await store.releaseSlice(draft.id,'interrupted'),undefined);
    await assert.rejects(store.checkpoint(abandoned,abandoned.cursor,[]),{status:409});
    const resumed=await store.beginRefresh(day);
    assert.equal(resumed.cursor.items.length,0);
    assert.equal(resumed.cursor.lease,undefined);
    const verify=await run({day:nextDay});
    assert.equal(verify.status,'pending');
    assert.equal(verify.through,before.coverage.through);
    assert.deepEqual(verify.next,{day:nextDay});
    await assert.rejects(ready(verify.revision),{status:410});
    const published=await run(verify.next);
    assert.equal(published.status,'published');
    assert.equal(published.through,'2026-12-11');
    assert.equal(published.entries,252);
    assert.equal((await ready(before.revision)).total,126);
    const pending=await run(published.next);
    assert.notEqual(pending.revision,verify.revision);
    const second=await run(pending.next);
    assert.equal(second.through,'2026-12-12');
    assert.equal(second.next,undefined);
    const count=calls;
    for(const date of [day,nextDay])assert.equal((await run({day:date})).status,'current');
    assert.equal(calls,count);
    assert.deepEqual(await q("SELECT id FROM catalog_revisions WHERE status='draft' OR cursor ? 'lease'"),[]);
  }));

test('queue adapter: auth, duplicate day, lost hand-off, redelivery and UTC rollover',()=>
  withCatalog(async({q,ready})=>{
    const previous=await ready(),messages=new Map(),events=[];
    let retry,consume,calls=0,time=Date.parse('2026-12-12T23:59:58Z'),offline=false;
    const queue={
      handleNodeCallback(fn,options){consume=fn;retry=options.retry;assert.equal(options.visibilityTimeoutSeconds,360);return fn;},
      async send(topicName,body,options){
        if(offline)throw Error('private delivery failure');
        assert.deepEqual(Object.keys(body).sort(),['day','part','proof']);
        assert.equal(options.retentionSeconds,86400);
        messages.set(options.idempotencyKey,[body,{topicName}]);
      }
    };
    const request=async url=>{
      time+=2000;calls++;
      const id=Number(url.pathname.split('/').pop());
      return id?{id,release_date:'2026-01-01',title:'测试',name:'测试',vote_count:100,vote_average:8}:{results:[],total_pages:0};
    };
    const env={VERCEL_ENV:'production',CATALOG_INTERVAL_ENABLED:'1',CATALOG_INDEX_ENABLED:'1',CRON_SECRET:'x'.repeat(32)};
    const connect=env=>catalogDelivery({queue,env,now:()=>time,query:q,request,report:event=>events.push(event)});
    const invoke=async (delivery,authorization,method='GET')=>{
      let code;
      const res={setHeader(k,v){assert.equal(k,'Cache-Control');assert.match(v,/no-store/);},status(n){code=n;return this;},end(){}};
      await delivery.start({method,headers:{authorization}},res);
      return code;
    };
    const auth='Bearer '+env.CRON_SECRET;
    for(const override of [{VERCEL_ENV:'preview'},{CRON_SECRET:''},{CATALOG_INTERVAL_ENABLED:'0'},{CATALOG_INDEX_ENABLED:'0'}])
      assert.equal(await invoke(connect({...env,...override}),auth),401);
    const delivery=connect(env);
    assert.equal(await invoke(delivery,auth,'POST'),405);
    for(const wrong of [undefined,'Bearer undefined',auth+'x',[auth]])assert.equal(await invoke(delivery,wrong),401);
    assert.equal(messages.size,0);
    offline=true;assert.equal(await invoke(delivery,auth),503);offline=false;
    for(let i=0;i<2;i++)assert.equal(await invoke(delivery,auth),202);
    assert.equal(messages.size,1);
    const [[body,meta]]=[...messages.values()];
    assert.equal(body.day,'2026-12-12');
    for(const change of [{proof:'x'.repeat(64)},{day:'2026-12-11'},{part:1},{part:NaN}])
      await assert.rejects(consume({...body,...change},meta),{status:403});
    await assert.rejects(consume(body,{topicName:'other'}),{status:403});
    assert.equal(calls,0);
    offline=true;
    await assert.rejects(consume(body,meta),e=>e.status===503&&!e.message.includes('private'));
    assert.equal((await ready()).revision,previous.revision);
    const prefix=calls;
    assert.ok(prefix>0);
    offline=false;
    await consume(body,meta);
    assert.equal((await ready()).coverage.through,'2026-12-11');
    await consume(body,meta);
    assert.equal(calls,prefix);

    assert.equal(await invoke(delivery,auth),202);
    const [today,todayMeta]=[...messages.values()].at(-1);
    assert.equal(today.day,'2026-12-13');
    await consume(today,todayMeta);
    assert.equal(messages.size,3);
    const next=[...messages.values()].at(-1);
    assert.equal(next[0].day,today.day);assert.equal(next[0].part,1);
    await consume(...next);
    await consume(...next);
    assert.equal((await ready()).coverage.through,'2026-12-12');
    assert.deepEqual(retry({status:429,retryAfterMs:66200},{deliveryCount:1}),{afterSeconds:67});
    assert.deepEqual(retry({status:503},{deliveryCount:2}),{afterSeconds:60});
    for(const [status,deliveryCount] of [[507,1],[409,1],[502,6],[401,1]])
      assert.deepEqual(retry({status,message:'private'},{deliveryCount}),{acknowledge:true});
    assert.equal(events.filter(e=>e.event==='catalog-enqueue-failed').length,1);
    assert.equal(events.filter(e=>e.event==='catalog-delivery-stopped').length,4);
    assert.ok(!JSON.stringify(events).includes('private'));
    assert.ok(!JSON.stringify([...messages]).includes(env.CRON_SECRET));
  }));

test('Vercel Node delivery: protected entry points, signed handoff before ACK, no secrets in progress',t=>
  withCatalog(async({q,ready})=>{
    const config=JSON.parse(await readFile(new URL('../vercel.json',import.meta.url),'utf8'));
    const schedules=config.crons.filter(job=>job.path.startsWith('/api/catalog/'));
    assert.deepEqual(schedules,[{path:'/api/catalog/refresh',schedule:'15 1 * * *'}]);
    assert.equal(config.functions['api/catalog/refresh.mjs'].maxDuration,30);
    const worker=config.functions['api/catalog/refresh-worker.mjs'];
    assert.equal(worker.maxDuration,300);
    assert.equal(worker.experimentalTriggers.length,1);
    assert.equal(worker.experimentalTriggers[0].type,'queue/v2beta');
    assert.equal(worker.experimentalTriggers[0].topic,catalogTopic);
    assert.equal(worker.experimentalTriggers[0].maxConcurrency,1);
    const env={VERCEL_ENV:'production',CATALOG_INTERVAL_ENABLED:'1',CATALOG_INDEX_ENABLED:'1',CRON_SECRET:randomBytes(32).toString('hex')};
    const queue=new QueueClient({region:'iad1',token:randomBytes(24).toString('hex'),deploymentId:null,
      resolveBaseUrl:()=>new URL('http://127.0.0.1:2')});
    const events=[],pending=[],logs=[];
    t.mock.method(globalThis,'fetch',async (url,init)=>{
      assert.equal(new URL(url).origin,'http://127.0.0.1:2');
      if(init.method==='POST'){
        const body=JSON.parse(Buffer.from(init.body).toString('utf8'));
        assert.equal(init.headers.get('Vqs-Idempotency-Key'),[catalogTopic,body.day,body.part].join(':'));
        assert.equal(init.headers.get('Vqs-Retention-Seconds'),'86400');
        pending.push(body);
        events.push('send-'+body.part);
        return Response.json({messageId:'test-'+body.part});
      }
      assert.equal(init.method,'DELETE');
      events.push('ack');
      return new Response(null,{status:204});
    });
    const record=event=>logs.push(event);
    const delivery=catalogDelivery({env,queue,query:q,now:()=>Date.parse('2026-12-12T01:15:00Z'),
      request:async url=>{
        const id=Number(url.pathname.split('/').pop());
        return id?{id,release_date:'2026-01-01',title:'样本',name:'样本',vote_count:100,vote_average:8}:{results:[],total_pages:0};
      },progress:record,report:record});
    const invoke=async(route,method,headers,body)=>{
      let status;
      await route({method,headers,body},{setHeader(k,v){assert.match(v,/no-store/);},status(code){status=code;return this;},end(){},json(){}});
      return status;
    };
    assert.equal(await invoke(delivery.start,'GET',{}),401);
    assert.equal(await invoke(delivery.worker,'GET',{}),405);
    assert.equal(await invoke(delivery.worker,'POST',{}),403);
    assert.equal(await invoke(delivery.start,'GET',{authorization:'Bearer '+env.CRON_SECRET,'user-agent':'vercel-cron/1.0'}),202);
    const headers={'ce-type':'com.vercel.queue.v2beta','ce-vqsqueuename':catalogTopic,'ce-vqsconsumergroup':'tests',
      'ce-vqsmessageid':'test-0','ce-vqsreceipthandle':'fixture','ce-vqsdeliverycount':'1','content-type':'application/json'};
    const first=pending[0];
    assert.equal(await invoke(delivery.worker,'POST',headers,{...first,part:1}),403);
    assert.equal(await invoke(delivery.worker,'POST',{...headers,'ce-vqsqueuename':'other'},first),403);
    assert.deepEqual(events,['send-0']);
    for(let n=0;n<2;n++){
      const body=pending.shift();
      assert.equal(body.part,n);
      assert.equal(await invoke(delivery.worker,'POST',{...headers,'ce-vqsmessageid':'test-'+n},body),200);
    }
    assert.deepEqual(events,['send-0','send-1','ack','ack']);
    assert.equal(logs[0].scheduled,true);
    assert.equal(logs.at(-1).status,'published');
    assert.ok(!JSON.stringify(logs).includes(env.CRON_SECRET)&&!JSON.stringify(logs).includes(first.proof));
    assert.equal((await ready()).coverage.through,'2026-12-11');
  }));

test('a slow upstream yields at a checkpoint, without advancing the ready watermark',()=>
  withCatalog(async({q,ready,store})=>{
    const day='2026-12-12',previous=await ready();
    let time=Date.parse(day),calls=0;
    const request=async url=>{
      calls++;time+=8000;
      const id=Number(url.pathname.split('/').pop());
      return id?{id,release_date:'2026-01-01',title:'样本',name:'样本',vote_count:100,vote_average:8}:
        {results:Array.from({length:100},(_,i)=>({id:1000+i})),total_pages:2};
    };
    const slice=await advanceCatalogSlice({query:q,request,day,now:()=>time});
    assert.equal(slice.status,'pending');
    assert.ok(calls>0&&calls<30);
    const draft=await store.beginRefresh(day);
    assert.equal(draft.cursor.requests,calls);
    assert.equal(draft.cursor.complete,false);
    assert.equal((await ready()).revision,previous.revision);
  }));
