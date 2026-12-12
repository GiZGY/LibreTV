import pinyin from 'tiny-pinyin';
import {catalogItemAllowed} from './filtered-catalog.mjs';

// One bounded pool per cache window, not a full catalogue scan per keystroke.
const hotTitles=`WITH r AS (
 SELECT id,COALESCE((cursor->>'root')::bigint,id) AS root FROM catalog_revisions
 WHERE status='ready' AND available ORDER BY id DESC LIMIT 1
), hot AS (
 SELECT e.payload FROM catalog_entries e,r
 WHERE e.revision BETWEEN r.root AND r.id AND (e.ended IS NULL OR e.ended>r.id)
 AND e.votes>=10
 ORDER BY e.popularity DESC,e.votes DESC,e.media,e.tmdb_id LIMIT 3000
)
SELECT payload->>'title' AS title,payload->>'original_title' AS original FROM hot`;
const key='hot-title-initials-v1',ttl=6*3600;
function index(rows){
 const names=new Map(),literal=new Set(),letters=new Map();
 for(const {title,original} of rows){
  if(!title||!catalogItemAllowed({title}))continue;
  for(const text of [title,original])if(text&&/^[a-z]{3,12}$/i.test(text))literal.add(text.toLowerCase());
  for(const part of new Set([title,...title.split(/[·:：]/)])){
   const name=part.normalize('NFKC').replace(/[\p{P}\p{Z}\s]+/gu,'');
   if(!/^[\u4e00-\u9fff]{3,12}$/.test(name))continue;
   const term=[...name].map(c=>{
    if(!letters.has(c))letters.set(c,pinyin.convertToPinyin(c,'',true)[0]);
    return letters.get(c);
   }).join('');
   if(!/^[a-z]+$/.test(term))continue;
   for(const code of name.endsWith('传')?[term,term.slice(0,-1)+'z']:[term]){
    if(!names.has(code))names.set(code,name);
    else if(names.get(code)!==name)names.set(code,null);
   }
  }
 }
 return Object.fromEntries([...names].filter(([code,name])=>name&&!literal.has(code)));
}
export function createInitialsReader({query,sharedCache,now=Date.now}){
 let cached,pending;
 async function load(){
  try{const hit=await sharedCache?.get(key);if(hit?.until>now()&&hit.names)return hit;}catch{}
  const value={until:now()+ttl*1000,names:index(await query(hotTitles,[]))};
  try{await sharedCache?.set(key,value,{ttl});}catch{}
  return value;
 }
 return async({title})=>{
  if(typeof title!=='string'||!/^[a-z]{3,12}$/.test(title))throw Object.assign(Error('请输入有效的首字母'),{status:400});
  if(!cached||cached.until<=now()){
   pending??=load().finally(()=>{pending=null;});
   cached=await pending;
  }
  const name=Object.hasOwn(cached.names,title)&&cached.names[title];
  return {items:name?[{title:name}]:[]};
 };
}
