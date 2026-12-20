import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import vm from 'node:vm';
const html=await fs.readFile('public/index.html','utf8');
assert.match(html,/live-mode\.js\?v=[a-f0-9]{16}/);
assert.match(html,/live-ui\.js\?v=[a-f0-9]{16}/);
assert.doesNotMatch(html,/compiled\/|js\/password\.js|tailwind/);
assert.doesNotMatch(html,/\bdemo\.js\b/);
assert.deepEqual((await fs.readdir('public/assets')).sort(),['placeholder.svg','poster-unavailable.svg']);
for(const m of html.matchAll(/(?:src|href)="([^"#?]+)(?:\?[^" ]*)?"/g)){
 if(!m[1].includes('://'))await fs.access('public/'+m[1]);
}
const assets=[...html.matchAll(/static\/([a-f0-9]{16})\/((?:core\/)?[a-z0-9-]+\.(?:css|js))\?v=\1/g)];
const paths=new Map(assets.map(([url,,name])=>[name,'public/'+url.split('?')[0]]));
assert.equal(paths.size,assets.length);
assert.doesNotMatch(await fs.readFile(paths.get('app.js'),'utf8'),/sampleShows|historyExamplesV2|\binterstellar\b/);
const player=await fs.readFile(paths.get('player-preview.js'),'utf8');
assert.doesNotMatch(player,/volume:0,muted:true|__qa\/native-status/);
const mainMount=player.indexOf('async function mount(');
assert.ok(mainMount>player.indexOf('function verifyMedia('));
// Only the hidden alternative probe is always muted; the main player keeps the user's sound preference.
assert.match(player.slice(0,mainMount),/video\.dataset\.playbackProbe/);
assert.match(player.slice(0,mainMount),/video\.muted=true;video\.defaultMuted=true;video\.volume=0/);
assert.doesNotMatch(player.slice(mainMount),/video\.defaultMuted=true/);
assert.match(player,/volume:previousSound\?\.volume\?\?load\(["']volume["'],(?:0)?\.8\),muted:previousSound\?\.muted\?\?load\(["']muted["'],false\),setting:true/);
for(const name of ['.env.local','.env.turnstile.local','package.json','server','tests','demo.js']){
 await assert.rejects(fs.access('public/'+name));
}
assert.ok(html.indexOf('live-mode.js')<html.indexOf('/app.js'));
await fs.access('public/libs/artplayer.min.js');
await fs.access('public/libs/hls.min.js');
const {createHash}=await import('node:crypto');
const {gzipSync}=await import('node:zlib');
const eager=[...html.matchAll(/<script defer src="([^"]+)"/g)].map(m=>m[1]);
let sourceBytes=0,outputBytes=0,startupBytes=0,gzipBytes=0;
for(const [url,hash,relative] of assets){
 const code=await fs.readFile(paths.get(relative),'utf8');
 assert.equal(createHash('sha256').update(code).digest('hex').slice(0,16),hash,relative);
 if(relative.endsWith('.css'))continue;
 new vm.Script(code,{filename:relative});
 if(eager.includes(url)){startupBytes+=Buffer.byteLength(code);gzipBytes+=gzipSync(code).length;}
 if(relative==='title-forms.js'){
  const ctx={window:{}};vm.runInNewContext(code,ctx);
  assert.equal(ctx.window.OpenStreamTitleForms.letters.length,0xa000-0x4e00);
  assert.ok(!eager.includes(url)&&Buffer.byteLength(code)<55000);
  continue;
 }
 const source=relative==='core/content-kind.js'?'js/content-kind.cjs':relative.startsWith('core/')?'js/'+relative.slice(5):'web/'+relative;
 sourceBytes+=(await fs.stat(source)).size;
 outputBytes+=Buffer.byteLength(code);
}
for(const name of ['player-preview.js','player-tools.js','backup-ui.js','device-sync.js','core/ad-guard.js','core/ad-rules.js']){
 assert.ok(paths.has(name)&&!eager.some(url=>url.includes('/'+name+'?')),name);
}
const adContext=vm.createContext({window:{}});
for(const file of ['core/ad-guard.js','core/ad-rules.js'])vm.runInContext(await fs.readFile(paths.get(file),'utf8'),adContext);
const {OpenStreamAdGuard:guard,OpenStreamAdRules:skip,OpenStreamOverlayRules:overlays}=adContext.window;
assert.ok(skip.length>0,'Production player has no active ad fingerprints');
assert.ok(skip.length+overlays.length<=32);
assert.ok([...skip,...overlays].every(rule=>guard.isActiveRule(rule)),'Expired or future rules in production');
assert.ok(eager.length<33&&startupBytes<396099,'Homepage startup budget exceeded');
console.log('Homepage scripts:',eager.length,'raw bytes:',startupBytes,'gzip estimate:',gzipBytes);
assert.ok(outputBytes<sourceBytes*.9,'Production scripts must save at least 10% without changing globals');
const config=JSON.parse(await fs.readFile('vercel.json','utf8'));
assert.ok(config.headers.some(rule=>rule.source==='/static/(.*)'&&rule.headers.some(header=>header.value==='public, max-age=31536000, immutable')));
await assert.rejects(fs.access('public/app.js'));
console.log('New UI production entry, assets and public-file boundaries passed');
