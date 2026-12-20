import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
const source=fs.readFileSync(new URL('../live-ui.js',import.meta.url),'utf8');
test('home shelves stay at two rows and retain overflow titles',()=>{
 const css=fs.readFileSync(new URL('../styles.css',import.meta.url),'utf8');
 assert.match(css,/grid-template-rows:repeat\(2,auto\);grid-auto-flow:column/);
 assert.match(css,/overflow-x:auto/);
 assert.doesNotMatch(source,/homeGridColumns|scheduleHomeLayout/);
});
test('foreground and prefetch share one in-flight genre request',async()=>{
 let calls=0;
 const context=vm.createContext({AbortSignal,registerCatalog:items=>items,data:{homeShelf:async()=>{calls++;return {items:[{id:'one'}]}}}});
 vm.runInContext(source.slice(source.indexOf('  const homeGenreTasks='),source.indexOf('  function prefetchHomeGenres(')),context);
 await Promise.all([context.loadHomeGenre('科幻'),context.loadHomeGenre('科幻')]);
 assert.equal(calls,1);
});
test('a catalog batch scans existing IDs once and preserves object identity within and across shelves',()=>{
 const app=fs.readFileSync(new URL('../app.js',import.meta.url),'utf8');
 let reads=0;
 const films=Array.from({length:500},(_,i)=>({get id(){reads++;return 'saved-'+i;}}));
 const saved={id:'tmdb:movie:1',name:'旧片名',episodes:3};films.push(saved);
 const context=vm.createContext({films,identity:value=>value,data:{text:value=>value||'',safeURL:()=>'',image:()=>''},FilmMetadata:{merge:()=>({})}});
 vm.runInContext(app.slice(app.indexOf('function indexFilms('),app.indexOf('function historyPage('))+
  source.slice(source.indexOf('  function registerCatalog('),source.indexOf('  function migrateHistory(')),context);
 const items=Array.from({length:40},(_,i)=>({id:'movie:'+(i+1),provider:'tmdb',title:'样本'+i}));
 const result=context.registerCatalog([...items,items[2]]);
 assert.equal(reads,500);assert.equal(films.length,540);
 assert.equal(result[0],saved);assert.equal(saved.episodes,3);assert.equal(result[40],result[2]);
 const updated={...saved,name:'同步更新'};films[500]=updated;
 const again=context.registerCatalog(items,film=>{film.type='电视剧';});
 assert.equal(again[0],updated);assert.equal(again[2],result[2]);assert.equal(updated.type,'电视剧');
});
test('prefetch has save-data, slow-network and route cancellation guards',()=>{
 const fn=source.slice(source.indexOf('  function prefetchHomeGenres('),source.indexOf('  const discoveryLastSuccess'));
 assert.match(fn,/connection\?\.saveData/);assert.match(fn,/signal.aborted/);assert.match(fn,/await loadHomeGenre\(genre\)/);
});
test('all home genres use the same twenty-title shelf limit',()=>{
 assert.match(source,/rest=homeRecommendations\(\)/);
 assert.match(source,/grid\(homeRecommendations\(\)\)/);
 assert.match(source,/grid\(entry\.items\.filter\(f=>Number\(f\.rating\)>=6\.5&&!featured\.has\(f\.id\)\)\.slice\(0,20\)\)/);
 const css=fs.readFileSync(new URL('../styles.css',import.meta.url),'utf8');
 assert.match(css,/grid-auto-columns:clamp\(165px,12vw,220px\)/);
});
