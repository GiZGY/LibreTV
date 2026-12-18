import {readFile,writeFile,mkdir,open,unlink,rename} from 'node:fs/promises';
import dotenv from 'dotenv';
import {catalogDatabase,intervalIdFloor} from '../server/catalog-index.mjs';
import {createSyncStore,syncBatch,tmdbSyncRequest,CATALOG_START_YEAR} from '../server/catalog-sync.mjs';
import {verifyDelta} from '../server/catalog-health.mjs';
import {createIntervalStore} from '../server/catalog-intervals.mjs';
import {advanceCatalogSlice} from '../server/catalog-slice.mjs';
import {verifyStage,importStage,stageRetryDelay} from '../server/catalog-recovery.mjs';
import {createRefreshStore,refreshBatch} from '../server/catalog-refresh.mjs';
dotenv.config({path:'.env.local',quiet:true});
dotenv.config({path:'.env.catalog.local',quiet:true});
const [command,...args]=process.argv.slice(2);
const value=key=>args.find(arg=>arg.startsWith(key+'='))?.slice(key.length+1);
async function makeRequest(staged){
  let fetchImpl=globalThis.fetch;
  const proxy=process.env.HTTPS_PROXY||process.env.https_proxy;
  if(proxy){const {ProxyAgent,fetch}=await import('undici');const dispatcher=new ProxyAgent(proxy);fetchImpl=(url,options)=>fetch(url,{...options,dispatcher});}
  return tmdbSyncRequest({token:process.env.TMDB_READ_ACCESS_TOKEN,fetchImpl,timeoutMs:staged?15000:10000,stagingFast:staged});
}
let recordFailure,stageDB,stageLock;
try{
  const staged=['stage','verify-stage','import-stage'].includes(command);
  const slice=command==='refresh-slice';
  const intervals=command==='refresh-next'||slice,refresh=command==='refresh'||intervals;
  let query;
  if(staged){
    // Recovery never connects to Neon. Use a fresh private, resumable local draft.
    const {PGlite}=await import('@electric-sql/pglite');
    await mkdir('.catalog-stage.local',{recursive:true,mode:0o700});
    if(value('from')||value('to'))throw Error('Recovery must cover the entire catalogue');
    stageLock=await open('.catalog-stage-lock.local','wx',0o600);
    await stageLock.writeFile(String(process.pid));
    stageDB=new PGlite('.catalog-stage.local');
    await stageDB.exec(await readFile(new URL('../server/catalog-schema.sql',import.meta.url),'utf8'));
    query=async(sql,values)=>(await stageDB.query(sql,values)).rows;
  }else query=catalogDatabase(process.env,{intervals});
  const store=intervals?createIntervalStore(query):refresh?createRefreshStore(query):createSyncStore(query);
  if(command==='verify-stage'||command==='import-stage'){
    const verified=await verifyStage(query);
    console.log(JSON.stringify({coverage:verified.source.coverage,groups:verified.groups.length,entries:verified.count,fingerprint:verified.fingerprint}));
    if(command==='import-stage'){
      const dest=catalogDatabase(process.env,{intervals:true});
      const initialize=async()=>{
        await dest('CREATE SCHEMA IF NOT EXISTS catalog_v2');
        const [row]=await dest('SELECT current_schema() AS name');if(row.name!=='catalog_v2')throw Error('Invalid target schema');
        for(const name of ['catalog-schema.sql','catalog-intervals.sql']){
          const schema=await readFile(new URL('../server/'+name,import.meta.url),'utf8');
          for(const sql of schema.split(';').map(s=>s.trim()).filter(Boolean))await dest(sql);
        }
        await dest(`SELECT setval('catalog_revisions_id_seq',$1::bigint,false) FROM catalog_revisions_id_seq
          WHERE last_value<$1::bigint AND NOT EXISTS (SELECT 1 FROM catalog_revisions)`,[intervalIdFloor]);
      };
      console.log(JSON.stringify(await importStage({sourceQuery:query,targetQuery:dest,initialize,verified})));
    }
  }else if(command==='migrate'){
    const schema=await readFile(new URL('../server/catalog-schema.sql',import.meta.url),'utf8');
    for(const statement of schema.split(';').map(sql=>sql.trim()).filter(Boolean))await query(statement);
    console.log('Catalog schema ready.');
  }else if(command==='status'){
    console.log(JSON.stringify(await query(`SELECT r.id::text,r.status,r.coverage,r.published_at,
      r.cursor->'pages' AS scanned_pages,r.cursor->'complete' AS complete,
      (SELECT count(*)::int FROM catalog_entries e WHERE e.revision=r.id) AS entries
      FROM catalog_revisions r ORDER BY r.id DESC LIMIT 5`),null,2));
  }else if(slice){
    if(args.length!==1||!value('day'))throw Object.assign(Error('Specify day=YYYY-MM-DD'),{status:400});
    const result=await advanceCatalogSlice({query,request:await makeRequest(false),day:value('day')});
    console.log(JSON.stringify(result));
    if(result.next)process.exitCode=2;
  }else if(command==='sync'||staged||refresh){
    const options={};for(const key of ['from','to'])if(value(key))options[key]=Number(value(key));
    if(refresh&&!intervals)await store.prune();
    let state=refresh?await store.beginRefresh():await store.begin(options);
    const statusPath=refresh?(process.env.CATALOG_STATUS_PATH||'.catalog-refresh-status.local'):staged?'.catalog-stage-status.local':'.catalog-sync-status.local';
    if(!state){
      if(intervals)await unlink(statusPath).catch(e=>{if(e.code!=='ENOENT')throw e;});
      console.log('Catalog is up to date.');process.exit(0);
    }
    const request=await makeRequest(staged);
    const batches=Number(value('batches')||1),minutes=Number(value('minutes')||90),started=Date.now();
    if(!Number.isInteger(batches)||batches<1||batches>10000||!Number.isFinite(minutes)||minutes<1||minutes>(staged?1080:360))throw Error('Invalid bounded import budget');
    const saveStatus=async (status,extra={})=>{
      const tmp=statusPath+'.'+process.pid+'.local';
      await writeFile(tmp,JSON.stringify({pid:process.pid,startedAt:new Date(started).toISOString(),updatedAt:new Date().toISOString(),revision:state.id,pages:state.cursor.pages,requests:state.cursor.requests,remainingWindows:state.cursor.queue.length,complete:state.cursor.complete,status,...extra},null,2)+'\n',{mode:0o600});
      await rename(tmp,statusPath);
    };
    recordFailure=saveStatus;
    await saveStatus('running');
    let retries=0,stopping=false;
    if(staged)process.once('SIGTERM',()=>{stopping=true;});
    for(let i=0;i<batches&&!stopping&&!state.cursor.complete&&Date.now()-started<minutes*60000;i++){
      try{
      state=await (refresh?refreshBatch:syncBatch)({store,state,request,maxRequests:Number(value('requests')||40)});
      retries=0;
      }catch(error){
        if(staged){
          if(error.checkpoint)state=await store.load(state.id);
          const until=started+minutes*60000;
          const delay=stageRetryDelay(error,retries,until-Date.now());
          if(delay===null)throw error;
          retries++;
          await saveStatus('retrying-'+error.status,{retry:retries,retryAt:new Date(Date.now()+delay).toISOString()});
          await new Promise(resolve=>setTimeout(resolve,delay));
          continue;
        }
        if((!error.status||[429,502,504].includes(error.status))&&retries<3){
          await saveStatus('retrying-'+(error.status||'database'));
          const delay=error.status===429?60000:5000*2**retries;retries++;
          if(Date.now()-started+delay>=minutes*60000){await saveStatus('budget-exhausted');break;}
          await new Promise(resolve=>setTimeout(resolve,delay));
          // Loading the saved checkpoint can also fail during a short DB outage.
          for(let attempt=0;;attempt++){
            try{state=await store.load(state.id);break;}catch(loadError){
              if(loadError.status===409||attempt>=2)throw loadError;
              await new Promise(resolve=>setTimeout(resolve,2000*(attempt+1)));
            }
          }
          continue;
        }
        await saveStatus('stopped-error-'+(error.status||'database'));throw error;
      }
      await saveStatus('running');
      console.log(JSON.stringify({revision:state.id,pages:state.cursor.pages,requests:state.batchRequests,stored:state.batchEntries,remainingWindows:state.cursor.queue.length,complete:state.cursor.complete}));
    }
    await saveStatus(state.cursor.complete?'complete-unpublished':stopping?'interrupted':'budget-exhausted');
    if(staged&&state.cursor.complete){
      const proof=await verifyStage(query);
      const [size]=await query("SELECT pg_total_relation_size('catalog_entries')::float8 AS bytes");
      await saveStatus('verified-unpublished',{entries:proof.count,groups:proof.groups.length,fingerprint:proof.fingerprint,entriesBytes:size.bytes});
    }else if(refresh&&state.cursor.complete){
      if(intervals)await verifyDelta(query,state,await store.capacity());
      await store.publishRefresh(state);if(intervals)await store.prune();await saveStatus('published');console.log('Refreshed catalog published.');
    }else if(refresh||staged&&!state.cursor.complete){process.exitCode=2;}
  }else if(command==='narrow'){
    const id=value('revision');if(!/^[1-9]\d*$/.test(id||''))throw Error('Specify revision=<id>');
    const state=await store.narrow(await store.load(id),Number(value('from')||CATALOG_START_YEAR));
    console.log(JSON.stringify({revision:state.id,coverage:state.coverage,remainingWindows:state.cursor.queue.length}));
  }else if(command==='publish'){
    const id=value('revision');if(!/^[1-9]\d*$/.test(id||''))throw Error('Specify revision=<id>');
    const [state]=await query("SELECT id::text,version,cursor,coverage FROM catalog_revisions WHERE id=$1::bigint AND status='draft'",[id]);
    if(!state)throw Error('Draft not found');
    if(state.coverage.from!==CATALOG_START_YEAR||state.coverage.to<new Date().getUTCFullYear())throw Object.assign(Error('Incomplete year coverage'),{status:409});
    console.log(JSON.stringify(await store.publish(state)));
  }else throw Error('Usage: catalog-index.mjs migrate|status|stage|verify-stage|import-stage|refresh-next|refresh-slice day=YYYY-MM-DD|sync [from=1990 batches=1 requests=40]|narrow revision=<id> from=1990|publish revision=<id>');
}catch(error){
  try{await recordFailure?.('stopped-error-'+(error.status||'database'));}catch{}
  // Database errors can contain connection details: never print raw exceptions.
  console.error(error.status?`Catalog operation stopped (${error.status}). Progress is retained.`:'Catalog operation failed. Check configuration and database connectivity.');
  process.exitCode=1;
}finally{
  if(stageDB)await stageDB.close();
  if(stageLock){await stageLock.close();await unlink('.catalog-stage-lock.local');}
}
