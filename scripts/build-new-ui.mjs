import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { transform } from 'esbuild';
import {titleForms} from './title-forms.mjs';
import {currentRuleBundle,validateRuleBundle} from '../services/ad-observer/rule-gate.mjs';
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const output=path.join(root,'public');
const core=['config.js','content-kind.js','proxy-auth.js','source-catalog.js','search.js','source-health.js','source-adapter.js','result-aggregator.js','streaming-search.js','ad-rules.js','ad-guard.js','native-ad-timelines.js','native-ad-evidence.js','native-ad-guard.js','native-ad-verifier.js','native-ad-transport.js','native-ad-session.js'];
const ui=['styles.css','library-tools.css','player-tools.css','device-sync.css','app.js','local-data.js','library-tools.js','watchlist.js','backup-ui.js','live-mode.js','human-access.js','film-metadata.js','live-data.js','search-certifications.js','episode-identity.js','playback-session.js','live-ui.js','device-sync.js','player-tools.js','player-preview.js','features.js'];
await fs.rm(output,{recursive:true,force:true});
await fs.mkdir(path.join(output,'core'),{recursive:true});
let sourceBytes=0,outputBytes=0;
async function emit(source,destination){
 let input=await fs.readFile(path.join(root,source),'utf8');
 if(source==='js/ad-rules.js'){
  // Keep archival replay fixtures out of the production player.
  const {rules,overlayRules}=await currentRuleBundle();
  await validateRuleBundle(rules,overlayRules);
  const expiring=rules.filter(rule=>Date.parse(rule.expiresAt)<=Date.now()+7*86400000).length;
  console.log('Reviewed ad fingerprints:',rules.length,'skip,',overlayRules.length,'overlay only');
  if(!rules.length)console.warn('No active ad skipping rules; review fingerprints before release.');
  else if(expiring)console.warn('Ad fingerprints expiring within seven days:',expiring);
  input='window.OpenStreamAdRules='+JSON.stringify(rules)+';window.OpenStreamOverlayRules='+JSON.stringify(overlayRules)+';';
 }
 // Classic scripts share globals: preserve identifiers and script boundaries.
 const {code}=await transform(input,{loader:source.endsWith('.css')?'css':'js',minifyWhitespace:true,minifySyntax:false,minifyIdentifiers:false,legalComments:'inline',charset:'utf8'});
 sourceBytes+=Buffer.byteLength(input);outputBytes+=Buffer.byteLength(code);
 await fs.writeFile(path.join(output,destination),code);
}
for(const name of ui)await emit('web/'+name,name);
for(const name of core)await emit('js/'+(name==='content-kind.js'?'content-kind.cjs':name),'core/'+name);
// The JPEGs in web/assets are fixtures for the standalone demo, not live covers.
await fs.mkdir(path.join(output,'assets'));
for(const name of ['placeholder.svg','poster-unavailable.svg']){
 await fs.copyFile(path.join(root,'web/assets',name),path.join(output,'assets',name));
}
await fs.cp(path.join(root,'web/libs'),path.join(output,'libs'),{recursive:true});
await fs.copyFile(path.join(root,'libs/hls.min.js'),path.join(output,'libs/hls.min.js'));
await fs.writeFile(path.join(output,'title-forms.js'),await titleForms());
ui.push('title-forms.js');
const asset=new Map();
for(const name of [...ui,...core.map(n=>'core/'+n)]){
 const file=path.join(output,name),hash=crypto.createHash('sha256').update(await fs.readFile(file)).digest('hex').slice(0,16);
 const uri='static/'+hash+'/'+name,dest=path.join(output,uri);
 await fs.mkdir(path.dirname(dest),{recursive:true});
 await fs.rename(file,dest);asset.set(name,uri+'?v='+hash);
}
await fs.rmdir(path.join(output,'core'));
const media=core.filter(n=>/^(native-)?ad-/.test(n));
const scripts=['core/config.js','live-mode.js','human-access.js',...core.slice(1).filter(n=>!media.includes(n)).map(n=>'core/'+n),'app.js','local-data.js','library-tools.js','watchlist.js','film-metadata.js','live-data.js','search-certifications.js','episode-identity.js','playback-session.js','features.js','live-ui.js'];
const groups={titles:['title-forms.js'],player:['player-tools.css',...media.map(n=>'core/'+n),'player-tools.js','player-preview.js'],sync:['device-sync.css','device-sync.js'],backup:['backup-ui.js']};
const manifest=Object.entries(groups).map(([key,list])=>'<meta name="feature-v1-'+key+'" content="'+list.map(name=>asset.get(name)).join(' ')+'">').join('');
let html=await fs.readFile(path.join(root,'web/index.html'),'utf8');
html=html.replace(/<script defer src="(?:demo|app|player-preview|playback-session)\.js"><\/script>/g,'').replace(/styles\.css\?[^" ]+/g,asset.get('styles.css'));
html=html.replace('</head>','<link rel="stylesheet" href="'+asset.get('library-tools.css')+'">'+manifest+'</head>');
html=html.replace('</head>','<link rel="preconnect" href="https://image.tmdb.org"><link rel="preconnect" href="https://challenges.cloudflare.com">'+scripts.map(src=>'<script defer src="'+asset.get(src)+'"></script>').join('')+'</head>');
const version=crypto.createHash('sha256').update(html).digest('hex').slice(0,16);
html=html.replace('</head>','<meta name="openstream-build" content="'+version+'"></head>');
await fs.writeFile(path.join(output,'index.html'),html);
await fs.copyFile(path.join(root,'VERSION.txt'),path.join(output,'VERSION.txt'));
await fs.copyFile(path.join(root,'robots.txt'),path.join(output,'robots.txt'));
console.log('New UI production build:',version);
console.log(`JS/CSS: ${sourceBytes} -> ${outputBytes} bytes (${Math.round((1-outputBytes/sourceBytes)*100)}% smaller)`);
