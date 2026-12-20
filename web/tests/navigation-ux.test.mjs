import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
const app=fs.readFileSync(new URL('../app.js',import.meta.url),'utf8');
const live=fs.readFileSync(new URL('../live-ui.js',import.meta.url),'utf8');
test('history groups respect local calendar boundaries and unknown dates stay older',()=>{
 const context=vm.createContext({});
 vm.runInContext(app.slice(app.indexOf('function historyBucket('),app.indexOf('function historyRow(')),context);
 const now=new Date(2026,8,22,12);
 const bucket=(day)=>context.historyBucket({watchedAt:new Date(2026,8,day,10).toISOString()},now);
 assert.equal(bucket(22),'今天');assert.equal(bucket(21),'昨天');assert.equal(bucket(16),'近 7 天');assert.equal(bucket(15),'7 天以前');
 assert.equal(context.historyBucket({},now),'7 天以前');
});
test('history is progressively disclosed and route restoration waits for content',()=>{
 assert.match(app,/historyOlderOpen=false,historyOlderLimit=20/);
 assert.match(app,/rows.slice\(0,historyOlderLimit\)/);
 assert.match(app,/historyOlderLimit\+=20/);
 assert.match(app,/try\{await render\(\);\}finally/);
 assert.match(live,/if\(retained\).*aria-busy/);
 assert.match(live,/lastDiscoveryView\?\.condition===condition/);
 assert.match(live,/shelfPositions.set\(shelf.dataset.shelfKey,shelf.scrollLeft\)/);
 assert.match(live,/recentSearchViews.size>8/);
});

function historyFixture(n){
 let reads=0;
 const ids=Array.from({length:n},(_,i)=>'film-'+i);
 const context=vm.createContext({
  films:ids.map(id=>({get id(){reads++;return id;},name:id})),history:ids.slice(),
  historyMetadata:Object.fromEntries(ids.map((id,i)=>[id,{watchedAt:1000+i,position:i}])),
  historyOlderOpen:false,historyOlderLimit:20,historyBucket:()=>'今天',historyRow:({film})=>'['+film.name+']',
  window:{},location:{hash:'#history'},render(){},showUndo(){},toast(){},undoHistory:null,
  changeLibrary({watching,progress}){context.history=watching;context.historyMetadata=progress;return true;}
 });
 vm.runInContext(app.slice(app.indexOf('function indexFilms('),app.indexOf("document.addEventListener('toggle'"))+
  app.slice(app.indexOf('function removeHistory('),app.indexOf('function showUndo(')),context);
 return {context,ids,reads:()=>reads};
}
test('history joins, clear and undo scan the film list once per operation',()=>{
 for(const n of [20,200,400,500]){
  const {context:c,ids,reads}=historyFixture(n);
  const html=c.historyPage();
  assert.ok(html.includes(ids.slice().reverse().map(id=>'['+id+']').join('')));
  assert.equal(reads(),n);
  c.removeHistory();assert.equal(c.history.length,0);assert.equal(reads(),n*2);
  c.restoreHistory();assert.deepEqual([...c.history],ids);assert.equal(reads(),n*3);
 }
});
test('history keeps the first duplicate, observes list replacement and excludes missing and trailer records',()=>{
 const {context:c}=historyFixture(3);
 c.films.push({id:'film-1',name:'duplicate'});c.films.shift();
 c.window.OpenStreamContent={trailerRecord:r=>r.position===2};
 assert.match(c.historyPage(),/\[film-1\]/);
 assert.doesNotMatch(c.historyPage(),/duplicate|film-0|film-2/);
 c.films.splice(0,1,{id:'film-1',name:'updated'});
 assert.match(c.historyPage(),/\[updated\]/);
});
test('undo preserves newer synced rows, their ordering and progress even after a failed write',()=>{
 const {context:c,ids}=historyFixture(5);
 c.removeHistory();
 c.history=['new',ids[3],ids[1]];c.historyMetadata={[ids[1]]:{position:55}};
 c.films=c.films.slice(1);
 const store=c.changeLibrary;c.changeLibrary=()=>false;c.restoreHistory();
 assert.equal(c.films.length,4);assert.ok(c.undoHistory);
 c.changeLibrary=store;c.restoreHistory();
 assert.deepEqual([...c.history],['new',ids[2],ids[3],ids[0],ids[1],ids[4]]);
 assert.equal(c.historyMetadata[ids[1]].position,55);
 assert.equal(c.historyMetadata[ids[4]].position,4);
 assert.equal(c.films.length,5);
});
