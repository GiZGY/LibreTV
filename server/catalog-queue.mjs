import {createHmac,timingSafeEqual} from 'node:crypto';
import {catalogDatabase} from './catalog-index.mjs';
import {advanceCatalogSlice} from './catalog-slice.mjs';
import {tmdbSyncRequest} from './catalog-sync.mjs';

export const catalogTopic='catalog-delta-v2';
const same=(a,b)=>typeof a==='string'&&Buffer.byteLength(a)===Buffer.byteLength(b)&&timingSafeEqual(Buffer.from(a),Buffer.from(b));
const failure=(status,retryAfterMs)=>Object.assign(Error('目录任务未完成'),{status,retryAfterMs});

// Injectable QueueClient adapter. Importing it neither exposes a route nor
// creates a schedule. Both entry points are closed without production opt-in.
export function catalogDelivery({queue,env=process.env,now=Date.now,query,request,progress=()=>{},
  report=event=>console.error(JSON.stringify(event))}){
  const secret=env.CRON_SECRET;
  const enabled=env.CATALOG_INTERVAL_ENABLED==='1'&&env.CATALOG_INDEX_ENABLED==='1'&&
    env.VERCEL_ENV==='production'&&typeof secret==='string'&&secret.length>=32;
  const key=(day,part)=>`${catalogTopic}:${day}:${part}`;
  const sign=(day,part)=>createHmac('sha256',secret).update(key(day,part)).digest('hex');
  function verified(message){
    const {day,part,proof}=message||{};
    return enabled&&typeof day==='string'&&/^\d{4}-\d\d-\d\d$/.test(day)&&
      Number.isSafeInteger(part)&&part>=0&&part<512&&same(proof,sign(day,part));
  }
  async function send(day,part){
    // The same delivery always produces the same successor, even after a
    // committed checkpoint or a lost acknowledgement.
    try{
      await queue.send(catalogTopic,{day,part,proof:sign(day,part)},{idempotencyKey:key(day,part),retentionSeconds:86400});
    }catch{throw failure(503);}
  }
  async function start(req,res){
    res.setHeader('Cache-Control','private, no-store');
    if(req.method!=='GET')return res.status(405).end();
    if(!enabled||!same(req.headers?.authorization,'Bearer '+secret))return res.status(401).end();
    try{
      const day=new Date(now()).toISOString().slice(0,10);
      await send(day,0);
      progress({event:'catalog-enqueued',day,scheduled:req.headers['user-agent']==='vercel-cron/1.0'});
      return res.status(202).end();
    }catch{report({event:'catalog-enqueue-failed',status:503});return res.status(503).end();}
  }
  async function consume(message,meta){
    if(meta?.topicName!==catalogTopic||!verified(message))throw failure(403);
    const {day,part}=message;
    try{
      const result=await advanceCatalogSlice({day,now,query:query??catalogDatabase(env,{intervals:true}),
        request:request??tmdbSyncRequest({token:env.TMDB_READ_ACCESS_TOKEN})});
      if(result.next){
        if(part===511)throw failure(409);
        await send(day,part+1);
      }
      const {status,revision,through,requests,entries}=result;
      progress({event:'catalog-slice',day,part,status,revision,through,requests,entries});
    }catch(error){
      // Database and network messages may contain credentials or signed URLs.
      throw failure(Number.isInteger(error?.status)?error.status:503,error?.retryAfterMs);
    }
  }
  function retry(error,{deliveryCount}){
    const {status,retryAfterMs}=error;
    const delay=Math.max(Math.min(900,15*2**deliveryCount),Math.ceil((retryAfterMs||0)/1000));
    if(deliveryCount<6&&[429,502,503,504].includes(status)&&delay<86400){
      progress({event:'catalog-retry',status,deliveryCount,delay});
      return {afterSeconds:delay};
    }
    report({event:'catalog-delivery-stopped',status,deliveryCount});
    return {acknowledge:true};
  }
  const callback=queue.handleNodeCallback(consume,{visibilityTimeoutSeconds:360,retry});
  async function worker(req,res){
    res.setHeader('Cache-Control','private, no-store');
    if(req.method!=='POST')return res.status(405).end();
    const headers=req.headers||{};
    if(!enabled||headers['ce-type']!=='com.vercel.queue.v2beta'||headers['ce-vqsqueuename']!==catalogTopic||
       !headers['ce-vqsmessageid']||!headers['ce-vqsconsumergroup'])return res.status(403).end();
    // Reject unsigned inline messages before the SDK can acknowledge a lease.
    // For a notification without a payload, the SDK retrieves it from the queue.
    if(headers['ce-vqsreceipthandle']&&!verified(req.body))return res.status(403).end();
    return callback(req,res);
  }
  return {start,worker};
}
