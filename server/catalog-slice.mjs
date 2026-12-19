import {randomUUID} from 'node:crypto';
import {verifyDelta} from './catalog-health.mjs';
import {createIntervalStore} from './catalog-intervals.mjs';
import {refreshBatch} from './catalog-refresh.mjs';

const utcDay=ms=>new Date(ms).toISOString().slice(0,10);
const validDay=day=>typeof day==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(day)&&Number.isFinite(Date.parse(day))&&utcDay(Date.parse(day))===day;
const fail=(status,message)=>Object.assign(Error(message),{status});

// One invocation, not a scheduler. Messages carry a fixed UTC day, never the
// mutable cursor, credentials or a caller-supplied upstream address.
export async function advanceCatalogSlice({query,request,day,now=Date.now}){
  const started=now();
  if(!validDay(day)||Date.parse(day)>started)
    throw fail(400,'增量日期无效');
  const target=utcDay(Date.parse(day)-86400000);
  const [latest]=await query(`SELECT id::text,coverage->>'through' AS through,cursor->>'mode' AS mode
    FROM catalog_revisions WHERE status='ready' AND available ORDER BY catalog_revisions.id DESC LIMIT 1`);
  if(!latest)throw fail(503,'完整目录尚未发布');
  if(!validDay(latest.through)||latest.through>utcDay(started))throw fail(409,'目录更新日期无效');
  if(latest.through>target||(latest.through===target&&latest.mode==='delta'))
    return {status:'current',revision:latest.id,through:latest.through};

  const store=createIntervalStore(query);
  const draft=await store.beginRefresh(day);
  if(!draft||draft.cursor.through>target)return {status:'superseded'};
  const owner=randomUUID();
  let state=await store.claimSlice(draft,owner);
  let published=false,version;
  try{
    if(state.cursor.complete){
      // Verification has its own invocation: it runs several independent
      // database queries, each with its own timeout, before the atomic switch.
      const entries=await verifyDelta(query,state,await store.capacity());
      await store.publishRefresh(state);
      published=true;
      await store.prune();
      const through=state.cursor.through;
      return {status:'published',revision:state.id,through,entries,...(through<target?{next:{day}}:{})};
    }
    // Leave room within a 300 s function for the last four requests, their
    // checkpoint, lease release and a durable hand-off before acknowledging.
    const deadline=started+165000;
    for(let i=0;i<4&&!state.cursor.complete;i++){
      const remaining=deadline-now();
      if(remaining<=0)break;
      state=await refreshBatch({store,state,request,now,maxRequests:200,maxMs:Math.min(45000,remaining)});
    }
  }finally{
    if(!published)version=await store.releaseSlice(draft.id,owner);
  }
  if(!Number.isInteger(version))throw fail(409,'目录执行权已变更');
  return {status:'pending',revision:state.id,through:latest.through,requests:state.cursor.requests,next:{day}};
}
