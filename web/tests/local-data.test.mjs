import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
const code=fs.readFileSync(new URL('../local-data.js',import.meta.url),'utf8');
function fixture(){const storage=new Map(),events=[],films=[{id:'film-a',name:'测试影片',year:2024,type:'电视剧',episodes:3,seasons:1,art:'https://image.tmdb.org/t/p/w500/a.jpg',lines:[{url:'https://secret/media?token=private'}],candidates:[{api_url:'secret'}]}];const c=vm.createContext({window:{OPENSTREAM_LIVE:true},TextEncoder,URL,Date,Map,Set,Error,Number,JSON,Object,CustomEvent:class{constructor(type,options){this.type=type;this.detail=options.detail;}},document:{dispatchEvent:event=>events.push(event)},location:{hash:'#home'},films,favorites:new Set(['film-a']),history:['film-a'],historyMetadata:{'film-a':{position:50,duration:100,episode:2,season:1,watchedAt:'2026-11-06T00:00:00Z',source:'secret_source',token:'private'}},localStorage:{getItem:key=>storage.get(key)??null,setItem:(key,value)=>storage.set(key,value),removeItem:key=>storage.delete(key)},load:(key,fallback)=>JSON.parse(storage.get('openstream_live_'+key)||'null')??fallback});vm.runInContext(code,c);for(const[key,value]of Object.entries({filmRecords:films,favorites:[...c.favorites],history:c.history,historyMetadataV2:c.historyMetadata}))storage.set('openstream_live_'+key,JSON.stringify(value));return{c,storage,events,api:c.window.OpenStreamLocalData};}
const plain=value=>JSON.parse(JSON.stringify(value));
test('batch membership validation is linear and still rejects a new missing record atomically',()=>{
 const {api,c,storage}=fixture();let reads=0;
 const watching=Array.from({length:500},(_,i)=>'film-new'+i);
 c.films.push(...watching.map(id=>({get id(){reads++;return id;},name:id})));
 api.saveLibrary({watching});
 assert.ok(reads<=watching.length*4);assert.equal(c.history.length,500);
 const saved=[...storage];
 assert.throws(()=>api.saveLibrary({watching:[...watching,'film-absent']}),/影片资料缺失/);
 assert.deepEqual([...storage],saved);assert.deepEqual(c.history,watching);
});
test('portable snapshot whitelists records and excludes credentials and media addresses',()=>{const{api}=fixture(),data=api.snapshot();assert.equal(data.version,1);assert.equal(data.data.progress['film-a'].position,50);assert.equal(data.data.films[0].art,'https://image.tmdb.org/t/p/w500/a.jpg');const text=JSON.stringify(data);assert.doesNotMatch(text,/private|token|secret|candidates|lines/);});
test('merge is idempotent, keeps later progress, and replacement has a recovery point',()=>{const{api,c}=fixture(),incoming=plain(api.snapshot());incoming.data.favorites.push('film-a');incoming.data.progress['film-a'].position=10;incoming.data.progress['film-a'].watchedAt='2026-11-05T00:00:00Z';api.applyBackup(incoming);api.applyBackup(incoming);assert.equal(c.favorites.size,1);assert.equal(c.historyMetadata['film-a'].position,50);api.applyBackup({...incoming,data:{films:[],favorites:[],history:[]}},{mode:'replace'});assert.equal(c.favorites.size,0);api.restore();assert.equal(c.favorites.size,1);assert.equal(c.historyMetadata['film-a'].position,50);});
test('invalid and oversized import leaves current records untouched',()=>{const{api,c,storage}=fixture();assert.throws(()=>api.applyBackup('{broken'),/损坏/);assert.throws(()=>api.applyBackup(' '.repeat(2*1024*1024+1)),/2 MB/);const value=plain(api.snapshot());value.data.watchlist={'__proto__':{status:'planned'},'bad/key':{status:'watching'}};assert.throws(()=>api.applyBackup(value),/标识/);assert.equal(storage.size,4);assert.equal(c.historyMetadata['film-a'].position,50);});
test('v0 migration and partial missing metadata keep only coherent records',()=>{const{api}=fixture();const data=api.validateBackup({version:0,filmRecords:[{id:'film-a',name:'中文电影'}],favorites:['film-a','missing'],history:['missing'],historyMetadataV2:{missing:{position:4,duration:10}}});assert.deepEqual(plain(data.data.favorites),['film-a']);assert.deepEqual(plain(data.data.history),[]);assert.deepEqual(plain(data.data.progress),{});});
test('fromSync replace follows server conflict result and does not emit a local change',()=>{const{api,events,c}=fixture();const value=plain(api.snapshot());value.data.progress['film-a'].position=12;value.data.progress['film-a'].watchedAt='2026-11-01T00:00:00Z';api.applyBackup(value,{mode:'replace',fromSync:true});assert.equal(c.historyMetadata['film-a'].position,12);assert.equal(events.filter(event=>event.type==='openstream:data-change').length,0);assert.equal(events[0].detail.fromSync,true);});
test('quota failure rolls back all touched storage and does not mutate memory',()=>{const{api,c,storage}=fixture();const value=plain(api.snapshot());value.data.favorites=[];const original=c.localStorage.setItem;let calls=0;c.localStorage.setItem=(key,value)=>{if(++calls===3)throw Error('quota');original(key,value);};assert.throws(()=>api.applyBackup(value),/保留原有数据/);assert.equal(c.favorites.size,1);assert.equal(storage.size,4);});

test('corrupted numeric and date fields reject the entire import without changing local data',()=>{for(const[key,bad]of [['position','bad'],['position',-2],['duration',null],['episode',0],['watchedAt','yesterday??']]){const{api,c,storage}=fixture(),value=plain(api.snapshot());value.data.progress['film-a'][key]=bad;assert.throws(()=>api.applyBackup(value),/不正确/);assert.equal(c.historyMetadata['film-a'].position,50);assert.equal(storage.size,4);}});

test('verified completed episodes merge as a bounded set without fabricating old history',()=>{const{api,c}=fixture();assert.equal(api.snapshot().data.progress['film-a'].completedEpisodes,undefined);let value=plain(api.snapshot());value.data.progress['film-a'].completedEpisodes=['s1:e1','s1:e1'];api.applyBackup(value);value=plain(api.snapshot());value.data.progress['film-a'].completedEpisodes=['s1:e2'];value.data.progress['film-a'].watchedAt='2026-11-01T00:00:00Z';api.applyBackup(value);assert.deepEqual(plain(c.historyMetadata['film-a'].completedEpisodes),['s1:e1','s1:e2']);assert.equal(c.historyMetadata['film-a'].position,50);});

test('more than 300 favorites survive storage reload and backup without clipping',()=>{const{api,c,storage}=fixture();const films=Array.from({length:350},(_,index)=>({id:'film-many'+index,name:'保留收藏 '+index,episodes:1,seasons:1}));c.films.splice(0,c.films.length,...films);c.favorites=new Set(films.map(f=>f.id));c.history=[];for(const key of Object.keys(c.historyMetadata))delete c.historyMetadata[key];const live=fs.readFileSync(new URL('../live-ui.js',import.meta.url),'utf8');c.location.hash='#home';c.save=(key,value)=>storage.set('openstream_live_'+key,JSON.stringify(value));vm.runInContext(live.slice(live.indexOf('  function persist()'),live.indexOf('  function identity(')),c);c.persist();const reloaded=JSON.parse(storage.get('openstream_live_filmRecords'));assert.equal(reloaded.length,350);c.films.splice(0,c.films.length,...reloaded);assert.equal(api.snapshot().data.favorites.length,350);assert.equal(api.snapshot().data.films.length,350);});
test('over 500 works and oversized snapshots fail explicitly without changing stored data',()=>{const{api,c,storage}=fixture();const films=Array.from({length:501},(_,index)=>({id:'film-max'+index,name:'收藏 '+index,episodes:1,seasons:1}));c.films.splice(0,c.films.length,...films);c.favorites=new Set(films.map(f=>f.id));c.history=[];assert.throws(()=>api.snapshot(),/500/);assert.equal(c.favorites.size,501);assert.equal(storage.size,4);c.films.splice(500);c.favorites.delete('film-max500');c.films.forEach(f=>{f.description='文'.repeat(1200);f.cast='人'.repeat(160);f.director='人'.repeat(160);f.genre='文'.repeat(160);});assert.throws(()=>api.snapshot(),/2 MB/);assert.equal(c.favorites.size,500);assert.equal(storage.size,4);});
test('merge beyond the portable record limit rejects instead of slicing existing films',()=>{const{api,c}=fixture();const value=plain(api.snapshot());value.data.films=Array.from({length:500},(_,index)=>({id:'film-new'+index,name:'新收藏 '+index}));value.data.favorites=value.data.films.map(f=>f.id);value.data.history=[];value.data.progress={};assert.throws(()=>api.applyBackup(value),/格式不正确|数量/);assert.equal(c.favorites.size,1);assert.equal(c.favorites.has('film-a'),true);});

test('portable legacy record ids accepted by backup also survive live startup hydration',()=>{const{api,c}=fixture(),value=plain(api.snapshot());value.data.films[0].id='legacy-title';value.data.favorites=['legacy-title'];value.data.history=['legacy-title'];value.data.progress={'legacy-title':value.data.progress['film-a']};api.applyBackup(value,{mode:'replace'});const live=fs.readFileSync(new URL('../live-ui.js',import.meta.url),'utf8'),hydration=live.slice(live.indexOf('  const savedFilms ='),live.indexOf('  const status ='));vm.runInContext(hydration,c);assert.equal(c.films[0].id,'legacy-title');assert.equal(api.snapshot().data.favorites[0],'legacy-title');});

test('explicit replacement can repair damaged or oversized local state and restore the original raw values',()=>{for(const damaged of ['oversized','missing']){const{api,c,storage}=fixture(),valid=plain(api.snapshot());if(damaged==='oversized'){const many=Array.from({length:501},(_,i)=>({id:'film-old'+i,name:'旧收藏 '+i}));c.films.splice(0,c.films.length,...many);c.favorites=new Set(many.map(f=>f.id));c.history=[];for(const key of Object.keys(c.historyMetadata))delete c.historyMetadata[key];}else c.films.splice(0);for(const[key,value]of Object.entries({filmRecords:c.films,favorites:[...c.favorites],history:c.history,historyMetadataV2:c.historyMetadata}))storage.set('openstream_live_'+key,JSON.stringify(value));const original=new Map(storage);assert.throws(()=>api.snapshot());api.applyBackup(valid,{mode:'replace'});assert.equal(api.snapshot().data.favorites.length,1);api.restore();for(const[key,value]of original)assert.equal(storage.get(key),value);assert.equal(c.favorites.size,damaged==='oversized'?501:1);assert.throws(()=>api.snapshot());}});
test('remote replacement does not overwrite damaged local state and recovery point failures abort import',()=>{const{api,c,storage}=fixture(),valid=plain(api.snapshot());c.films.splice(0);const before=new Map(storage);assert.throws(()=>api.applyBackup(valid,{mode:'replace',fromSync:true}),/缺少/);assert.deepEqual([...storage],[...before]);c.films.push(valid.data.films[0]);const original=c.localStorage.setItem;c.localStorage.setItem=(key,value)=>{if(key.endsWith('localDataRecovery'))throw Error('quota');original(key,value);};assert.throws(()=>api.applyBackup(valid,{mode:'replace'}),/保留原有数据/);assert.deepEqual([...storage],[...before]);});
test('local recovery refuses unrelated storage keys including device credentials',()=>{const{api,storage}=fixture();storage.set('openstream_live_localDataRecovery',JSON.stringify({format:'openstream-local-recovery',version:1,values:{openstream_device_sync_v1:'secret'}}));assert.throws(()=>api.restore(),/恢复点/);assert.equal(storage.has('openstream_device_sync_v1'),false);});

test('sync preserves local source poster and candidates across reload without exporting them',()=>{
 const {api,c,storage}=fixture();const f=c.films[0];f.cover=f.art='https://source.example/poster.jpg';f.candidates=[{source_code:'qa',vod_id:'1'}];
 const incoming=plain(api.snapshot());assert.equal(incoming.data.films[0].art,undefined);incoming.data.progress['film-a'].position=22;
 api.applyBackup(incoming,{mode:'replace',fromSync:true});
 const saved=JSON.parse(storage.get('openstream_live_filmRecords'))[0];assert.equal(saved.art,f.art);assert.equal(saved.candidates[0].vod_id,'1');assert.equal(saved.lines,undefined);assert.equal(api.snapshot().data.films[0].art,undefined);
});

test('sync merges personal records without invalidating unrelated visible cards or persisting browsing',()=>{
 for(const hash of ['#discover','#home','#search/example','#detail/film-a']){
  const {api,c,storage}=fixture();c.location.hash=hash;
  const card={id:'film-card',name:'尚未收藏',year:2026};c.films.push(card);
  const data=plain(api.snapshot());data.data.progress['film-a'].position=45;
  api.applyBackup(data,{mode:'replace',fromSync:true});
  assert.equal(c.films.find(f=>f.id===card.id),card,hash);
  assert.equal(c.historyMetadata['film-a'].position,45);
  assert.doesNotMatch(storage.get('openstream_live_filmRecords'),/film-card/);
 }
});

test('portable archive keeps the 500-record v1 boundary and round trips large libraries in ordered batches',()=>{
 for(const n of [499,500,501]){
  const {api,c}=fixture();
  for(let i=1;i<n;i++){const id='film-b'+i;c.films.push({id,name:'电影'+i});c.favorites.add(id)}
  const exported=api.archive(),bytes=JSON.stringify(exported);
  assert.equal(exported.version,n>500?2:1);
  assert.doesNotMatch(bytes,/private|token|secret|candidates|lines/);
  const dest=fixture();
  assert.equal(dest.api.previewArchive(bytes).counts.favorites,n);
  dest.api.applyArchive(bytes,{mode:'replace'});dest.api.applyArchive(bytes);
  assert.deepEqual([...dest.c.favorites],[...c.favorites]);assert.equal(dest.c.historyMetadata['film-a'].position,50);
 }
});
test('oversized archive splits by byte size; damaged or incomplete batches never partially import',()=>{
 const {api,c}=fixture();
 for(let i=0;i<499;i++){const id='film-max'+i;c.films.push({id,name:'电影'+i,description:'文'.repeat(1200),cast:'人'.repeat(160),director:'导'.repeat(160)});c.favorites.add(id)}
 const exported=plain(api.archive());assert.equal(exported.version,2);assert.ok(exported.parts.length>=2);
 const dest=fixture(),before=[...dest.storage];
 for(const mutate of [v=>v.parts.pop(),v=>v.parts.splice(1,1,v.parts[0]),v=>v.parts[1].data.films[0].id='bad/shape']){
  const broken=plain(exported);mutate(broken);assert.throws(()=>dest.api.applyArchive(broken,{mode:'replace'}));assert.deepEqual([...dest.storage],before);
 }
 dest.api.applyArchive(exported,{mode:'replace'});assert.equal(dest.c.favorites.size,500);
 dest.api.restore();assert.equal(dest.c.favorites.size,1);
});
