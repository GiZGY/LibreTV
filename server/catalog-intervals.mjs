// Used only inside the isolated v2 catalogue schema. Each row is visible in
// [revision, ended), so a pending change cannot affect a published page pin.
import {createSyncStore} from './catalog-sync.mjs';
import {refreshCursor} from './catalog-refresh.mjs';
const fail=(status,message)=>Object.assign(new Error(message),{status});
const live='e.revision >= $1::bigint AND e.revision <= $2::bigint AND (e.ended IS NULL OR e.ended > $2::bigint)';
const fields='year,release_date,genres,countries,score,votes,popularity,payload';
const columnTypes='media text,tmdb_id bigint,year integer,release_date date,genres integer[],countries text[],score real,votes integer,popularity real,payload jsonb';
const tuple=p=>fields.split(',').map(f=>p+'.'+f).join(',');
export function createIntervalStore(query){
  const full=createSyncStore(query);
  return {...full,
    async beginRefresh(today=new Date().toISOString().slice(0,10)){
      const [draft]=await query(`SELECT id::text,version,cursor,coverage,
        (cursor#>>'{lease,until}')::timestamptz>now() AS busy FROM catalog_revisions WHERE status='draft'`);
      if(draft){
        if(!draft.cursor.root||draft.cursor.mode!=='delta')throw fail(409,'完整目录尚未发布');
        if(draft.busy)throw Object.assign(fail(429,'目录任务正在执行'),{retryAfterMs:60000});
        delete draft.busy;
        delete draft.cursor.lease;
        return draft;
      }
      const [base]=await query("SELECT id::text,coverage,cursor FROM catalog_revisions WHERE status='ready' AND available ORDER BY catalog_revisions.id DESC LIMIT 1");
      if(!base)throw fail(503,'完整目录尚未发布');
      const cursor=refreshCursor(base,today);if(!cursor)return null;
      await full.capacity();cursor.root=base.cursor.root||base.id;
      const shard=Math.floor(Date.parse(today)/86400000)%30;
      cursor.items=await query(`SELECT e.media,e.tmdb_id::float8 AS id FROM catalog_entries e WHERE ${live} AND mod(e.tmdb_id,30)=$3 ORDER BY e.media,e.tmdb_id`,[cursor.root,base.id,shard]);
      // No second sweep: only advertise episode sorting after every daily shard
      // has completed at least once with the enriched TV detail payload.
      const episodeShards=(base.coverage.episodeShards||0)|(1<<shard);
      const coverage={...base.coverage,to:Number(today.slice(0,4)),through:cursor.through,episodeShards,episodesReady:episodeShards===0x3fffffff};
      const rows=await query(`INSERT INTO catalog_revisions(coverage,cursor)
        SELECT $1::jsonb,$2::jsonb WHERE $3::bigint=(SELECT max(id) FROM catalog_revisions WHERE status='ready' AND available)
        ON CONFLICT(status) WHERE status='draft' DO NOTHING RETURNING id::text,version,cursor,coverage`,[JSON.stringify(coverage),JSON.stringify(cursor),base.id]);
      if(!rows.length)throw fail(409,'目录已变化');return rows[0];
    },
    async claimSlice(state,owner){
      // Neon HTTP uses independent transactions. Fence every checkpoint with the
      // draft version, and leave a bounded lease if a function is terminated.
      const [claimed]=await query(`UPDATE catalog_revisions SET version=version+1,
        cursor=jsonb_set(cursor,'{lease}',jsonb_build_object('owner',$3::text,'until',now()+interval '330 seconds'))
        WHERE id=$1::bigint AND status='draft' AND version=$2 AND cursor->>'mode'='delta' AND cursor ? 'root'
        AND (NOT cursor ? 'lease' OR (cursor#>>'{lease,until}')::timestamptz<=now())
        RETURNING id::text,version,cursor,coverage`,[state.id,state.version,owner]);
      if(!claimed)throw Object.assign(fail(429,'目录任务已被接手'),{retryAfterMs:60000});
      return claimed;
    },
    async releaseSlice(id,owner){
      // A failed batch can still have committed its successful prefix.
      const [released]=await query(`UPDATE catalog_revisions SET cursor=cursor-'lease',version=version+1
        WHERE id=$1::bigint AND status='draft' AND cursor#>>'{lease,owner}'=$2 RETURNING version`,[id,owner]);
      return released?.version;
    },
    async checkpoint(state,cursor,entries,removed=[]){
      if(!cursor.root)return full.checkpoint(state,cursor,entries,removed);
      const rows=await query(`WITH owner AS (
        UPDATE catalog_revisions SET cursor=$3::jsonb,version=version+1 WHERE id=$1::bigint AND version=$2 AND status='draft' AND cursor->>'root'=$6 RETURNING id,version
      ), inputs AS (SELECT x.* FROM jsonb_to_recordset($4::jsonb) AS x(${columnTypes})),
      gone AS (SELECT * FROM jsonb_to_recordset($5::jsonb) AS x(media text,tmdb_id bigint)),
      changed AS MATERIALIZED (
        SELECT x.* FROM owner,inputs x WHERE NOT EXISTS(SELECT 1 FROM catalog_entries e
        WHERE (e.media,e.tmdb_id)=(x.media,x.tmdb_id) AND e.revision BETWEEN $6::bigint AND owner.id AND e.ended IS NULL
        AND (${tuple('e')}) IS NOT DISTINCT FROM (${tuple('x')}))
      ), closed AS (
        UPDATE catalog_entries e SET ended=o.id FROM owner o
        WHERE e.revision >= $6::bigint AND e.revision<o.id AND e.ended IS NULL
        AND (e.media,e.tmdb_id) IN (SELECT media,tmdb_id FROM changed UNION ALL SELECT media,tmdb_id FROM gone)
      ), erased AS (
        DELETE FROM catalog_entries e USING owner o,gone g WHERE e.revision=o.id AND (e.media,e.tmdb_id)=(g.media,g.tmdb_id)
      ), written AS (
        INSERT INTO catalog_entries(revision,media,tmdb_id,${fields}) SELECT o.id,x.media,x.tmdb_id,${tuple('x')} FROM owner o,changed x
        ON CONFLICT(revision,media,tmdb_id) DO UPDATE SET (${fields})=(${tuple('excluded')})
      ) SELECT version FROM owner`,[state.id,state.version,JSON.stringify(cursor),JSON.stringify(entries),JSON.stringify(removed),String(cursor.root)]);
      if(!rows.length)throw fail(409,'另一个同步任务已推进目录');return {...state,version:rows[0].version,cursor};
    },
    async publishRefresh(state){
      if(!state.cursor.root||state.cursor.mode!=='delta'||state.cursor.through!==state.coverage.through)throw fail(409,'目录范围无效');
      const rows=await query(`UPDATE catalog_revisions r SET status='ready',published_at=now(),cursor=cursor-'lease'
        WHERE r.id=$2::bigint AND r.version=$3 AND status='draft' AND cursor->>'complete'='true'
        AND cursor->>'root'=$1::text AND cursor->>'through'=coverage->>'through'
        AND jsonb_array_length(cursor->'queue')=0 AND jsonb_array_length(cursor->'items')=0
        AND EXISTS (SELECT 1 FROM catalog_entries e WHERE ${live})
        RETURNING r.id::text`,[String(state.cursor.root),state.id,state.version]);
      if(!rows.length)throw fail(409,'目录尚未完整');return rows[0];
    },
    async prune(){
      // Retain metadata referenced by physical rows. A retired pin returns 410.
      // A draft is never collected, and its base remains visible throughout.
      await query(`UPDATE catalog_revisions SET available=false WHERE status='ready' AND available
        AND published_at<now()-interval '2 hours'
        AND id NOT IN(SELECT id FROM catalog_revisions WHERE status='ready' AND available ORDER BY id DESC LIMIT 2)
        AND id NOT IN(SELECT (cursor->>'base')::bigint FROM catalog_revisions WHERE status='draft' AND cursor ? 'base')`);
      return query(`DELETE FROM catalog_entries e WHERE e.ended IS NOT NULL AND e.ended <=
        (SELECT min(id) FROM catalog_revisions WHERE available AND status='ready')`);
    }
  };
}
