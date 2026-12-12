import {readFile,writeFile,rename} from 'node:fs/promises';
import {catalogDatabase} from '../server/catalog-index.mjs';
import {freshness,transition} from '../server/catalog-health.mjs';

async function optionalJson(path){
  try{return JSON.parse(await readFile(path,'utf8'));}
  catch(error){if(error.code!=='ENOENT')throw error;}
}
const statePath=process.env.CATALOG_HEALTH_PATH||'.catalog-health.local';
let status='unreachable',through,revision;
try{
  const query=catalogDatabase(process.env,{intervals:true});
  const [ready]=await query("SELECT id::text,coverage->>'through' AS through FROM catalog_revisions WHERE status='ready' AND available ORDER BY catalog_revisions.id DESC LIMIT 1");
  through=ready?.through;revision=ready?.id;
  const job=await optionalJson(process.env.CATALOG_STATUS_PATH||'.catalog-refresh-status.local');
  status=freshness({through,job});
}catch{/* Never echo database or filesystem errors. */}
try{
  const previous=await optionalJson(statePath);
  const event=transition(previous?.status,status);
  if(previous?.status!==status||previous?.revision!==revision){
    const temp=statePath+'.'+process.pid+'.local';
    await writeFile(temp,JSON.stringify({status,revision}),{mode:0o600,flag:'wx'});
    await rename(temp,statePath);
  }
  if(event)console.log(JSON.stringify({event,status,revision,through}));
  if(status!=='ok')process.exitCode=1;
}catch{console.error('Catalog observer state unavailable.');process.exitCode=2;}
