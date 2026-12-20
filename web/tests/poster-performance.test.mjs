import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
const app=fs.readFileSync(new URL('../app.js',import.meta.url),'utf8');
const source=app.slice(app.indexOf('const img='),app.indexOf('function scoreClass'));
const ctx=vm.createContext({window:{},esc:value=>String(value).replaceAll('"','&quot;')});
vm.runInContext(fs.readFileSync(new URL('../../js/result-aggregator.js',import.meta.url),'utf8'),ctx);
vm.runInContext(source,ctx);
const render=(art,sizes)=>ctx.posterAttributes({art},sizes);
test('grids and ribbon copies share poster work without bypassing filtering or duplicating focus',()=>{
 let checks=0,posters=0;
 const LiveData={allowed(f){checks++;return !f.hidden;}};
 const context=vm.createContext({window:{OPENSTREAM_LIVE:true,LiveData},LiveData,esc:String,icon:()=>'',favorites:new Set(),
  posterAttributes(){posters++;return 'src="cover"';}});
 vm.runInContext(app.slice(app.indexOf('function scoreClass('),app.indexOf('let heroRibbonObserver')),context);
 const grid=vm.runInContext('grid',context),list=Array.from({length:40},(_,id)=>({id,name:'影片'+id}));
 const cards=grid(list);
 assert.equal((cards.match(/<article /g)||[]).length,40);
 assert.equal((cards.match(/src="cover"/g)||[]).length,80);
 assert.deepEqual([checks,posters],[40,40]);
 checks=posters=0;
 const ribbon=context.heroMarkup(list.slice(0,8));
 assert.deepEqual([checks,posters],[8,8]);
 assert.equal((ribbon.match(/<article /g)||[]).length,16);
 assert.equal((ribbon.match(/tabindex="-1"/g)||[]).length,16);
 const hidden={id:'hidden',name:'过滤样本',hidden:true};
 assert.match(grid([hidden]),/class="empty"/);
 assert.doesNotMatch(context.heroMarkup([hidden]),/过滤样本/);
 assert.equal(posters,8);
});
test('TMDB posters expose responsive widths with original fallback',()=>{
 const html=render('https://image.tmdb.org/t/p/w500/abc.jpg');
 assert.match(html,/src="https:\/\/image.tmdb.org\/t\/p\/w500\/abc.jpg"/);
 for(const width of [185,342,500,780])assert.ok(html.includes(`/w${width}/abc.jpg ${width}w`));
 assert.match(html,/sizes="\(max-width:700px\) 44vw, 220px"/);
 assert.match(html,/decoding="async"/);
});
test('history and featured posters have distinct display size hints',()=>{
 assert.match(render('https://image.tmdb.org/t/p/w500/a.jpg','80px'),/sizes="80px"/);
 assert.match(app,/posterAttributes\(f,featured\?/);
 assert.match(app,/loading="\$\{featured\?'eager':'lazy'\}"/);
 assert.doesNotMatch(app,/\.map\(card\)/);
});
test('external, local and malformed URLs are never rewritten as TMDB images',()=>{
 for(const url of ['assets/a.jpg','https://other.example/a.jpg','https://image.tmdb.org.evil.test/t/p/w500/a.jpg','https://image.tmdb.org/t/p/w500/a.jpg?x=1'])assert.doesNotMatch(render(url),/srcset=/);
 assert.doesNotMatch(render('x" onerror="bad'),/src="x"/);
});

test('known successful missing-image responses render a neutral poster even in cached cards',()=>{
 const url='https://p.bfvp26.com/upload/vod/20230619-1/9007664f78954ad2b459626a21ded7b2.png';
 assert.match(render(url+'?v=2'),/src="assets\/poster-unavailable.svg"/);
 assert.ok(render(url.replace('d7b2','d7b3')).includes('p.bfvp26.com'));
});

test('saved public cover is re-resolved rather than reusing an expired proxy URL',()=>{
 const previous=ctx.window.LiveData;ctx.window.LiveData={image:url=>'fresh:'+url};
 assert.match(ctx.posterAttributes({cover:'https://img1.doubanio.com/view/photo/a.jpg',art:'/proxy/stale'}),/src="fresh:https/);
 ctx.window.LiveData=previous;ctx.window.OPENSTREAM_LIVE=true;
 assert.match(ctx.posterAttributes({id:'film-no-cover'}),/src="assets\/placeholder.svg"/);ctx.window.OPENSTREAM_LIVE=false;
});
