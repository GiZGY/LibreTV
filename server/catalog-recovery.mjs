import {createHash} from 'node:crypto';
import {createSyncStore,CATALOG_START_YEAR} from './catalog-sync.mjs';
const fail=(status,message)=>Object.assign(new Error(message),{status});
const MB=1024*1024;
// Only a detached rebuild waits out a longer network interruption. Do not
// turn invalid data, authorization failures, or a full database into retries.
export function stageRetryDelay(error,attempt,remainingMs){
  const delays=[5000,15000,60000,120000,300000,600000,1200000,1800000];
  if(!Number.isInteger(attempt)||attempt<0||attempt>=delays.length||
    !(error.status===504||error.status===429||error.transient===true))return null;
  const delay=Math.max(delays[attempt],error.status===429?60000:0,error.retryAfterMs||0);
  return delay<remainingMs?delay:null;
}
export function assertRecoverySpace(used,estimate){
  if(!Number.isFinite(used)||!Number.isFinite(estimate)||used<=0||estimate<=0||
    used+estimate*1.30+10*MB>350*MB)throw fail(507,'新旧目录并存的空间不足');
}
async function manifest(q,id){
  return q(`SELECT media,year,count(*)::int n,
    md5(string_agg(md5(((to_jsonb(e)-'revision')-'ended')::text),'' ORDER BY tmdb_id)) signature,
    min(release_date)::text first,max(release_date)::text last
    FROM catalog_entries e WHERE revision=$1::bigint GROUP BY media,year ORDER BY media,year`,[id]);
}
export async function verifyStage(q,today=new Date().toISOString().slice(0,10)){
  const [source]=await q("SELECT id::text,coverage,cursor,version FROM catalog_revisions ORDER BY catalog_revisions.id DESC LIMIT 1");
  if(!source||source.coverage.from!==CATALOG_START_YEAR||source.coverage.to!==Number(source.coverage.through?.slice(0,4))||
    !source.cursor.complete||source.cursor.queue?.length!==0||source.cursor.items?.length!==0||
    source.cursor.mode||source.coverage.through>today||Date.parse(today)-Date.parse(source.coverage.through)>12*86400000)
    throw fail(409,'隔离目录未完成或已超过增量恢复窗口');
  const groups=await manifest(q,source.id);
  for(const media of ['movie','tv'])for(let year=CATALOG_START_YEAR;year<=source.coverage.to;year++)
    if(!groups.some(g=>g.media===media&&g.year===year&&g.n>0))throw fail(409,'目录年份或类型不完整');
  if(groups.some(g=>g.last>source.coverage.through||g.first<CATALOG_START_YEAR+'-01-01'))throw fail(409,'目录日期越界');
  const fingerprint=createHash('sha256').update(JSON.stringify([source.coverage,groups])).digest('hex');
  return {source,groups,fingerprint,count:groups.reduce((n,g)=>n+g.n,0)};
}
export async function importStage({sourceQuery:q,targetQuery:dest,initialize,verified}){
  const {source,groups,fingerprint,count}=verified;
  const [space]=await dest('SELECT pg_database_size(current_database())::float8 AS used');
  const [estimate]=await q("SELECT pg_total_relation_size('catalog_entries')::float8 bytes");
  // A resume only needs space for the remaining rows. Never use the legacy
  // tables to infer that progress; the shadow schema may not exist yet.
  const [exists]=await dest("SELECT to_regclass('catalog_v2.catalog_revisions') IS NOT NULL AS yes");
  let previous;
  if(exists.yes){
    [previous]=await dest("SELECT id::text,status,version,cursor,coverage FROM catalog_revisions ORDER BY catalog_revisions.id DESC LIMIT 1");
    if(previous&&(previous.cursor.fingerprint!==fingerprint||previous.cursor.mode!=='import'))throw fail(409,'目标目录已被其他导入占用');
    if(previous?.status==='ready'){
      if(JSON.stringify(await manifest(dest,previous.id))!==JSON.stringify(groups))throw fail(409,'已发布副本校验失败');
      return {id:previous.id,count};
    }
  }
  const remaining=1-Math.min(1,Number(previous?.cursor.copied||0)/count);
  assertRecoverySpace(Number(space.used),Math.max(1,Number(estimate.bytes)*remaining));
  await initialize();
  let state=previous;
  if(!state){
    const cursor={mode:'import',fingerprint,afterMedia:'',afterId:0,copied:0,queue:[],items:[],complete:false};
    [state]=await dest(`INSERT INTO catalog_revisions(coverage,cursor) VALUES($1::jsonb,$2::jsonb)
      ON CONFLICT(status) WHERE status='draft' DO NOTHING RETURNING id::text,status,version,cursor,coverage`,[JSON.stringify(source.coverage),JSON.stringify(cursor)]);
    if(!state)throw fail(409,'目标目录已变化');
  }
  const store=createSyncStore(dest);
  while(!state.cursor.complete){
    await store.capacity();
    const rows=await q(`SELECT media,tmdb_id::float8 AS tmdb_id,year,release_date::text,genres,countries,score,votes,popularity,payload
      FROM catalog_entries WHERE revision=$1::bigint AND (media,tmdb_id)>($2,$3::bigint) ORDER BY media,tmdb_id LIMIT 500`,[source.id,state.cursor.afterMedia,state.cursor.afterId]);
    const last=rows.at(-1),cursor={...state.cursor,afterMedia:last?.media??state.cursor.afterMedia,afterId:last?.tmdb_id??state.cursor.afterId,copied:state.cursor.copied+rows.length,complete:!rows.length};
    state=await store.checkpoint(state,cursor,rows);
  }
  if(state.cursor.copied!==count||JSON.stringify(await manifest(dest,state.id))!==JSON.stringify(groups))throw fail(409,'目标目录逐年校验失败');
  await store.publish(state);return {id:state.id,count};
}
