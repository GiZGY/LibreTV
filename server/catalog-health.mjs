import {draftIndexQuery} from './catalog-index.mjs';
import {CATALOG_START_YEAR} from './catalog-sync.mjs';

const day=86400000;
const validDate=value=>/^\d{4}-\d\d-\d\d$/.test(value)&&Number.isFinite(Date.parse(value))&&new Date(value).toISOString().slice(0,10)===value;
function check(ok,status=409){
  if(!ok)throw Object.assign(Error('待发布目录未通过完整性检查'),{status});
}

export async function verifyDelta(query,{cursor,coverage,id},bytes){
  check(Number.isFinite(bytes)&&bytes>0&&bytes<350*1024*1024,507);
  check(cursor.mode==='delta'&&cursor.complete===true&&cursor.queue?.length===0&&cursor.items?.length===0);
  check(cursor.root&&cursor.base&&coverage.from===CATALOG_START_YEAR&&validDate(coverage.through)&&coverage.through===cursor.through);
  const throughYear=Number(coverage.through.slice(0,4));
  check(coverage.to>=throughYear);
  const [base]=await query(`SELECT id::text,coverage->>'through' AS through,coalesce(cursor->>'root',id::text) AS root
    FROM catalog_revisions WHERE status='ready' AND available ORDER BY catalog_revisions.id DESC LIMIT 1`);
  check(base&&base.id===String(cursor.base)&&base.root===String(cursor.root)&&validDate(base.through)&&base.through<=coverage.through);
  const [stats]=await query(`SELECT count(*)::int AS total,count(DISTINCT (media,tmdb_id))::int AS titles,
    count(DISTINCT (media,year)) FILTER (WHERE year BETWEEN $3 AND $4)::int AS groups,
    bool_and(tmdb_id>0 AND year=extract(year FROM release_date) AND year>=$3 AND release_date<=$5::date) AS valid
    FROM catalog_entries WHERE revision BETWEEN $1::bigint AND $2::bigint AND (ended IS NULL OR ended>$2::bigint)`,
    [cursor.root,id,coverage.from,throughYear,coverage.through]);
  check(stats.valid&&stats.total>0&&stats.total===stats.titles&&stats.groups===2*(throughYear-coverage.from+1));
  for(const type of ['电影','电视剧']){
    const sample=async (page,year)=>{
      const sql=draftIndexQuery({type,revision:id,page,year});
      const [r]=await query(sql.text,sql.values);
      check(r&&r.revision===String(id)&&r.coverage.through===coverage.through&&Number(r.total)>0);
      check(r.items.length===Math.min(sql.size,Number(r.total)-(page-1)*sql.size)&&r.items.length>0);
      check(r.items.every(item=>item?.id&&item.title&&(!year||item.year===year)));
      return r;
    };
    const first=await sample(1),last=Math.ceil(Number(first.total)/40),seen=new Set(first.items.map(i=>i.id));
    for(const page of new Set([Math.ceil(last/2),last])){
      if(page===1)continue;
      const result=await sample(page);
      check(result.total===first.total);
      for(const item of result.items){check(!seen.has(item.id));seen.add(item.id);}
    }
    await sample(1,first.items[0].year);
  }
  return stats.total;
}

export function freshness({through,job,now=Date.now()}){
  if(!validDate(through)||Date.parse(through)+day>now)return 'invalid';
  if(now-(Date.parse(through)+day)>=2*day)return 'stale';
  if(!job)return 'ok';
  if(/^(stopped-error|budget-exhausted|interrupted)/.test(job.status))return 'failed';
  if(/^(running|retrying|complete-unpublished)/.test(job.status)&&
    (!Number.isFinite(Date.parse(job.updatedAt))||now-Date.parse(job.updatedAt)>=15*60000))return 'stalled';
  return 'ok';
}

// The independent observer emits a single incident and one recovery.
export function transition(previous,current){
  if(current==='ok')return previous&&previous!=='ok'?'recovered':null;
  return !previous||previous==='ok'?'alert':null;
}
