// Only SELECT is issued against Neon. Copies, dumps and restores run in a
// disposable PostgreSQL container with no external network or host ports.
import {spawnSync} from 'node:child_process';
import {createHash,randomUUID} from 'node:crypto';
import {createReadStream} from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import {catalogDatabase,indexQuery} from '../server/catalog-index.mjs';
import dotenv from 'dotenv';
const target=process.argv[2],image='postgres:18-alpine@sha256:4239b4eefbca93fc6c8acc998198c6fdccfdf74d1c05f4aebf882998bdc01411';
if(!target||!path.isAbsolute(target))throw Error('Specify an absolute archive path');
const ids=process.argv.slice(3);if(ids.length!==2||ids.some(id=>!/^\d{1,15}$/.test(id))||Number(ids[0])>=Number(ids[1]))throw Error('Specify two consecutive published revisions in order');
dotenv.config({path:process.env.CATALOG_CONFIG_FILE||'.env.catalog.local',quiet:true});
const read=catalogDatabase(),box='openstream-catalog-proof-'+randomUUID().slice(0,10),partial=target+'.partial-'+process.pid;
let created=false,pending=false;
function docker(argv,input,fd){
 const r=spawnSync('docker',argv,{input,encoding:fd==null?'utf8':undefined,maxBuffer:32*1024*1024,stdio:fd==null?'pipe':['pipe',fd,'pipe']});
 if(r.status!==0)throw Error('Isolated database command failed: '+argv.slice(0,1));
 return r.stdout;
}
const exec=(name,cmd,input)=>docker(['exec','-i',box,'psql','-X','-qAt','-v','ON_ERROR_STOP=1','-U','postgres','-d',name,'-c',cmd],input);
const script=(name,input)=>docker(['exec','-i',box,'psql','-X','-qAt','-v','ON_ERROR_STOP=1','-U','postgres','-d',name],input);
const local=(name,sql)=>JSON.parse(exec(name,"SELECT coalesce(json_agg(x),'[]') FROM ("+sql+") x"));
const csv=val=>'"'+val.replaceAll('"','""')+'"';
const fields='media,tmdb_id,year,release_date,genres,countries,score,votes,popularity,payload';
async function transfer(table,rows,upsert=false){
 if(!rows.length)return;
 if(!['catalog_entries','catalog_revisions'].includes(table))throw Error('Invalid table');
 const update=upsert?' ON CONFLICT(revision,media,tmdb_id) DO UPDATE SET (year,release_date,genres,countries,score,votes,popularity,payload)=(excluded.year,excluded.release_date,excluded.genres,excluded.countries,excluded.score,excluded.votes,excluded.popularity,excluded.payload)':'';
 script('capture',`BEGIN; CREATE TEMP TABLE incoming(data jsonb) ON COMMIT DROP;
COPY incoming FROM STDIN WITH (FORMAT csv);
${rows.map(x=>csv(x.line)).join('\n')}
\\.
INSERT INTO ${table} SELECT x.* FROM incoming i CROSS JOIN LATERAL jsonb_populate_record(null::${table},i.data) x${update}; COMMIT;
`);
}
const signatures=`SELECT revision::text,media,year,count(*)::int n,md5(string_agg(md5(to_jsonb(e)::text),'' ORDER BY tmdb_id)) hash FROM catalog_entries e GROUP BY revision,media,year ORDER BY revision,media,year`;
const revisions='SELECT md5(to_jsonb(r)::text) AS hash FROM catalog_revisions r ORDER BY id';
const seq='SELECT last_value::text,is_called FROM catalog_revisions_id_seq';
const layout=`SELECT indexname,indexdef FROM pg_indexes WHERE schemaname='public' AND tablename IN ('catalog_entries','catalog_revisions') ORDER BY indexname`;
const columns=`SELECT table_name,column_name,data_type,udt_name,is_nullable,column_default FROM information_schema.columns WHERE table_schema='public' AND table_name IN ('catalog_entries','catalog_revisions') ORDER BY table_name,ordinal_position`;
const constraints=`SELECT conname,pg_get_constraintdef(oid) AS definition FROM pg_constraint WHERE conrelid IN ('catalog_entries'::regclass,'catalog_revisions'::regclass) AND contype IN ('p','c','f','u') ORDER BY conname`;
const equal=(a,b,label)=>{if(JSON.stringify(a)!==JSON.stringify(b))throw Error('Verification mismatch: '+label);};
const quoteLiteral=value=>"'"+String(value).replaceAll("'","''")+"'";
async function accept(){
 const sig=await read(signatures);
 equal(local('restored',signatures),sig,'rows and fields by revision/media/year');
 for(const [label,sql] of [['revision metadata',revisions],['sequence',seq],['column contract',columns],['index contract',layout],['constraints',constraints]]){
   equal(local('restored',sql),await read(sql),label);
 }
 let comparisons=0;
 for(const id of ids){
   const checks=[{type:'电影',sort:'精选',minRating:6.5},{type:'电视剧'},{type:'纪录片',year:'2005'},{type:'电影',year:'2006',region:'美国',genre:'科幻'}];
   for(const filter of checks){
     let total=1;
     for(const place of ['first','middle','last']){
       const page=place==='first'?1:place==='middle'?Math.max(1,Math.ceil(total/80)):Math.max(1,Math.ceil(total/40));
       const compiled=indexQuery({...filter,page,pageSize:40,revision:id});
       const {text,values}=compiled;
       // Quote only validated internally generated fixture arguments, including arrays.
       const bind=v=>Array.isArray(v)?'ARRAY['+v.map(x=>Number(x)).join(',')+']':quoteLiteral(v);
       const sql=text.replace(/\$(\d+)/g,(_,n)=>bind(values[Number(n)-1]));
       const project=r=>({revision:r.revision,total:Number(r.total),ids:r.items.map(x=>x.id)});
       const [online]=await read(text,values),[restored]=local('restored',sql);
       equal(project(restored),project(online),'pinned page');total=Number(online.total);comparisons++;
     }
   }
 }
 const hash=createHash('sha256');for await(const part of createReadStream(pending?partial:target))hash.update(part);
 return {entries:sig.reduce((n,r)=>n+r.n,0),byRevision:ids.map(id=>({id,entries:sig.filter(r=>r.revision===id).reduce((n,r)=>n+r.n,0)})),groups:sig.length,pageComparisons:comparisons,sha256:hash.digest('hex')};
}
try{
 const ready=await read('SELECT id::text,status FROM catalog_revisions ORDER BY id');
 equal(ready,ids.map(id=>({id,status:'ready'})),'pinned source state');
 await fs.mkdir(path.dirname(target),{recursive:true,mode:0o700});
 docker(['run','--rm','-d','--network','none','--log-driver=none','--name',box,'-e','POSTGRES_HOST_AUTH_METHOD=trust',image]);created=true;
 let connected=false;
 // The image's bootstrap server also accepts Unix sockets, then shuts down. Only the final server listens on loopback.
 for(let i=0;i<40;i++){try{docker(['exec',box,'pg_isready','-q','-h','127.0.0.1','-U','postgres']);connected=true;break;}catch{}await new Promise(r=>setTimeout(r,300));}
 if(!connected)throw Error('Isolated PostgreSQL did not start');
 const exists=await fs.stat(target).then(()=>true,e=>{if(e.code==='ENOENT')return false;throw e;});
 if(!exists){
   exec('postgres','CREATE DATABASE capture');
   script('capture',await fs.readFile(new URL('../server/catalog-schema.sql',import.meta.url),'utf8'));
   await transfer('catalog_revisions',await read('SELECT to_jsonb(r)::text AS line FROM catalog_revisions r ORDER BY id'));
   const sequence=(await read(seq))[0];if(!/^\d+$/.test(sequence.last_value))throw Error('Invalid sequence');
   exec('capture',`SELECT setval('catalog_revisions_id_seq',${sequence.last_value},${sequence.is_called?'true':'false'})`);
   for(const id of ids){
     const next=id===ids[1];
     if(next)exec('capture',`INSERT INTO catalog_entries SELECT ${id},${fields} FROM catalog_entries WHERE revision=${ids[0]}`);
     for(const media of ['movie','tv']){
       let last=0,transferred=0;
       while(true){
         const delta=next?`AND NOT EXISTS (SELECT 1 FROM catalog_entries a WHERE a.revision=$4::bigint AND (a.media,a.tmdb_id)=(b.media,b.tmdb_id)
           AND (to_jsonb(a)-'revision')=(to_jsonb(b)-'revision'))`:'';
         const rows=await read(`SELECT b.tmdb_id::float8 AS id,to_jsonb(b)::text AS line FROM catalog_entries b WHERE b.revision=$1::bigint AND b.media=$2 AND b.tmdb_id>$3::bigint ${delta} ORDER BY b.tmdb_id LIMIT 1500`,next?[id,media,last,ids[0]]:[id,media,last]);
         await transfer('catalog_entries',rows,next);transferred+=rows.length;if(rows.length<1500)break;last=rows.at(-1).id;
       }
       console.log(JSON.stringify({id,media,transferred}));
     }
     if(next){
       const deleted=await read(`SELECT a.media,a.tmdb_id::text AS id FROM catalog_entries a WHERE a.revision=$1 AND NOT EXISTS (SELECT 1 FROM catalog_entries b WHERE b.revision=$2 AND (b.media,b.tmdb_id)=(a.media,a.tmdb_id))`,ids);
       for(const m of ['movie','tv']){const keys=deleted.filter(x=>x.media===m).map(x=>x.id);if(keys.some(k=>!/^\d+$/.test(k)))throw Error('Invalid ID');if(keys.length)exec('capture',`DELETE FROM catalog_entries WHERE revision=${id} AND media='${m}' AND tmdb_id IN (${keys.join(',')})`);}
     }
   }
   const file=await fs.open(partial,'wx',0o600);pending=true;
   try{docker(['exec',box,'pg_dump','-U','postgres','-Fc','--no-owner','--no-acl','-d','capture'],undefined,file.fd);await file.sync();}finally{await file.close();}
 }
 exec('postgres','CREATE DATABASE restored');
 const restoreStart=Date.now(),file=await fs.open(pending?partial:target,'r');
 try{const r=spawnSync('docker',['exec','-i',box,'pg_restore','--exit-on-error','--single-transaction','--no-owner','--no-acl','-U','postgres','-d','restored'],{stdio:[file.fd,'pipe','pipe']});if(r.status!==0)throw Error('Fresh database restore failed');}finally{await file.close();}
 const restoreMs=Date.now()-restoreStart;
 const [{entries_bytes}]=local('restored',"SELECT pg_total_relation_size('catalog_entries')::float8 AS entries_bytes");
 const result=await accept();
 if(pending){await fs.link(partial,target);await fs.unlink(partial);pending=false;}
 console.log(JSON.stringify({...result,restoreMs,restoredEntriesBytes:entries_bytes,archive:target,bytes:(await fs.stat(target)).size}));
}catch(e){console.error(/^Verification mismatch:|^Isolated database|^Fresh database/.test(e.message)?e.message:'Catalogue backup or comparison failed; no production writes.');process.exitCode=1;}
finally{if(pending)await fs.unlink(partial).catch(()=>{});if(created)docker(['rm','-f','-v',box]);}
