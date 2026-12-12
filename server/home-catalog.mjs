import {createHash} from 'node:crypto';
import {catalogItemAllowed} from './filtered-catalog.mjs';

const dayMs=86400000;
const fail=(status,message)=>Object.assign(new Error(message),{status});
const options=new Set(['全部','剧情','科幻','悬疑','历史']);

// The same date and candidate pool produce the same shelf across visitors.
// Keep the most popular titles near the front without fixing the entire ribbon.
function ranked(items,day){
  const unique=[...new Map(items.filter(item=>item.cover&&Number(item.rate)>=6.5&&catalogItemAllowed(item)).map(item=>[item.id,item])).values()];
  return unique.map((item,index)=>({item,band:Math.floor(index/16),rank:createHash('sha256').update(day+':'+item.id).digest('hex')}))
    .sort((a,b)=>a.band-b.band||a.rank.localeCompare(b.rank)).map(({item})=>item);
}
export function createHomeCatalog({readPage,readIndex,sharedCache=null,now=Date.now}){
  const shelves=new Map(),pending=new Map();
  return async ({type='电影',genre='全部'})=>{
    if(!['电影','电视剧'].includes(type)||!options.has(genre)||(type==='电视剧'&&genre!=='全部'))throw fail(400,'推荐分类无效');
    const t=now(),day=new Date(t).toISOString().slice(0,10),key='home-v1:'+type+':'+genre;
    const usable=hit=>hit&&hit.until>t;
    const local=shelves.get(key);
    if(usable(local))return local.value;
    if(pending.has(key))return pending.get(key);
    const task=(async()=>{
      let last=local;
      try{const remote=await sharedCache?.get(key);if(usable(remote)){shelves.set(key,remote);return remote.value;}if(remote&&(!last||remote.at>last.at))last=remote;}catch{}
      const params={type,genre,minRating:6.5};
      try{
        const featured=type==='电影'&&genre==='全部';
        // Keep one upstream slot free for television even on a cold homepage.
        const popular=async()=>{
          const one=await readPage({...params,sort:'精选',page:1});
          const two=await readPage({...params,sort:'精选',page:2});
          return [one,two];
        };
        const [[one,two],recent]=await Promise.all([
          popular(),featured?readPage({...params,sort:'最新上映',minRating:7,page:1}):{items:[]}
        ]);
        const hot=ranked([...one.items,...two.items],day);
        const fresh=ranked(recent.items,day).filter(item=>Number(item.rate)>=7);
        // Interleave, rather than appending new releases behind twenty popular films.
        const items=[],ids=new Set(),take=item=>{if(item&&!ids.has(item.id)){ids.add(item.id);items.push(item);}};
        for(let i=0;i<hot.length||i<fresh.length;i++){take(hot[i]);if(i%2===0)take(fresh[i/2]);}
        for(const item of fresh)take(item);
        if(!items.length)throw fail(503,'推荐暂时不可用');
        const value={items:items.slice(0,type==='电视剧'?20:40),day};
        const until=(Math.floor(t/dayMs)+1)*dayMs,record={at:t,until,value};
        shelves.set(key,record);
        try{await sharedCache?.set(key,record,{ttl:7*86400});}catch{}
        return value;
      }catch(error){
        // Never write stale shelves as today's edition. Retry on a later entry.
        let items=last?.at>t-7*dayMs?last.value.items:null;
        if(!items&&readIndex)items=(await readIndex({...params,sort:'精选',page:1,pageSize:40})).items;
        if(!items?.length)throw error;
        const value={items:items.slice(0,type==='电视剧'?20:40),stale:true,day:last?.value?.day??null};
        shelves.set(key,{at:last?.at??0,until:t+60000,value});return value;
      }
    })().finally(()=>pending.delete(key));
    pending.set(key,task);return task;
  };
}
