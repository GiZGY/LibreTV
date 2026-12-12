import { readFileSync } from 'node:fs';
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { webcrypto } from 'node:crypto';
const context={window:{},crypto:webcrypto,URL,AbortSignal,API_SITES:{good:{name:'Good',api:'https://example.com/api'},adult:{adult:true}},OpenStreamSourceAdapter:{isLoginRequiredUrl:url=>url.includes('pan.quark.cn'),isLoginRequiredSource:()=>false}};
vm.runInNewContext(readFileSync(new URL('../live-data.js',import.meta.url),'utf8'),context);
const data=context.window.LiveData;
test('TMDB consumers share a request and cancellation does not cancel other consumers',async()=>{
 let calls=0,release;
 const ctx={...context,URLSearchParams,window:{},fetch:async()=>{calls++;await new Promise(resolve=>release=resolve);return{ok:true,status:200,json:async()=>({filtered:true,items:[],total:0})};}};
 vm.runInNewContext(readFileSync(new URL('../live-data.js',import.meta.url),'utf8'),ctx);
 const controller=new AbortController();
 const params={type:'电影',genre:'全部',year:'2024',sort:'精选',page:1};
 const first=ctx.window.LiveData.discoverTMDB({...params,signal:controller.signal});
 const second=ctx.window.LiveData.discoverTMDB(params);
 await new Promise(resolve=>setImmediate(resolve));
 const rejected=assert.rejects(first);controller.abort();release();await rejected;await second;
 await ctx.window.LiveData.discoverTMDB(params);assert.equal(calls,1);
});
test('catalogue timeout starts only after human verification finishes',async()=>{
 let verified,requests=0,budgets=0;
 const gate=new Promise(resolve=>verified=resolve);
 const ctx={...context,URLSearchParams,window:{HumanAccess:{ensure:()=>gate}},AbortSignal:{timeout(ms){budgets++;return AbortSignal.timeout(ms);}},fetch:async()=>{requests++;return{ok:true,status:200,json:async()=>({filtered:true,items:[],total:0})};}};
 vm.runInNewContext(readFileSync(new URL('../live-data.js',import.meta.url),'utf8'),ctx);
 const result=ctx.window.LiveData.discoverTMDB({type:'电影',page:1});
 await new Promise(resolve=>setImmediate(resolve));
 assert.equal(requests,0);assert.equal(budgets,0);
 verified();await result;
 assert.equal(requests,1);assert.equal(budgets,1);
});
test('CMS detail retains independent flags and episode labels',()=>{
 const lines=data.parseLines({vod_id:10,vod_play_from:'HD$$$SD',vod_play_url:'第一集$https://media.example/a.m3u8#第二集$https://media.example/b.m3u8$$$正片$https://media.example/a.mp4'},'good');
 assert.equal(lines.length,2);assert.equal(lines[0].episodes.length,2);assert.equal(lines[0].episodes[1].name,'第二集');assert.equal(lines[1].flag,'SD');
});
test('rejects executable URLs and login-only netdisk episodes',()=>{
 assert.equal(data.safeURL('javascript:alert(1)'),'');
 assert.equal(data.parseLines({vod_play_url:'广告$javascript:alert(1)#网盘$https://pan.quark.cn/s/test'},'good').length,0);
 assert.equal(data.allowed({type_name:'伦理片'}),false);
 assert.equal(data.sources().includes('adult'),false);
});
test('missing episode cannot silently play first episode',async()=>{
 await assert.rejects(data.resolveEpisode({episodes:[{url:'https://example.com/1.mp4'}],sourceKey:'good'},4),/没有当前集/);
});
test('rejects internal media targets and credential-bearing URLs',()=>{
 for(const url of ['http://127.0.0.1/a.mp4','http://192.168.1.1/a.mp4','http://10.1.2.3/a.mp4','http://172.16.0.1/a.mp4','http://[::1]/a.mp4','https://u:p@example.com/a.mp4'])assert.equal(data.safeURL(url),'');
});
test('global discovery policy requires a Chinese title, keeps unrated and excludes rated below five',()=>{
 for(const score of ['',null,undefined,'暂无评分','0','5','6.5'])assert.equal(data.allowed({title:'测试影片',rate:score}),true,String(score));
 for(const score of ['4.9','1','3.2'])assert.equal(data.allowed({title:'测试影片',rate:score}),false);
 for(const title of ['English Film','ภาพยนตร์','日本の映画','한국 영화'])assert.equal(data.allowed({title,rate:'8'}),false);
 assert.equal(data.allowed({title:'星际穿越 Interstellar',rate:'8'}),true);
 assert.equal(data.allowed({name:'旧收藏',rating:'4.5'}),false);
});

test('a retired discovery revision is reacquired once without changing filters or reusing the stale unpinned page',async()=>{
 const seen=[];let revision='12',unavailable=false;
 const ctx={...context,URLSearchParams,window:{},fetch:async url=>{
  const q=new URL(url,'http://localhost').searchParams;seen.push(q);
  if(unavailable||q.get('revision')==='12'&&revision==='13')return{ok:false,status:410};
  return{ok:true,status:200,json:async()=>({indexed:true,filtered:true,revision,items:[],rawCount:0})};
 }};
 vm.runInNewContext(readFileSync(new URL('../live-data.js',import.meta.url),'utf8'),ctx);
 const read=page=>ctx.window.LiveData.discoverTMDB({type:'电视剧',year:'2022',genre:'悬疑',region:'中国大陆',sort:'精选',page});
 assert.equal((await read(1)).revision,'12');revision='13';
 assert.equal((await read(1)).revision,'13');
 assert.deepEqual(seen.map(q=>q.get('revision')),[null,'12',null]);assert.notEqual(seen[2].get('snapshot'),seen[0].get('snapshot'));
 assert.equal((await read(2)).revision,'13');assert.equal(seen.at(-1).get('revision'),'13');
 assert.ok(seen.every(q=>q.get('year')==='2022'&&q.get('region')==='中国大陆'));
 unavailable=true;await assert.rejects(read(3));assert.equal(seen.length,6);
});

test('search requires a title or an explicit alias, not scattered characters, people or synopsis',()=>{
 const matches=data.titleMatcher('甄嬛传');
 for(const vod_name of ['甄嬛传','后宫·甄嬛传','《甄 嬛 传》国语版'])assert.ok(matches({vod_name}));
 for(const vod_name of ['如懿传','北京地铁','了不起的甄高贵','几度夕阳红'])assert.ok(!matches({vod_name,vod_content:'甄嬛传',vod_actor:'甄嬛传'}));
 assert.ok(matches({vod_name:'其他译名',vod_sub:'别名一 / 甄嬛传'}));
 assert.ok(data.titleMatcher('ＦＯＯ　Bar')({original_title:'Foo: Bar'}));
 assert.ok(!data.titleMatcher('！')({vod_name:'任意'}));
});
test('titles use common exact, alias, substring, then complete initials tiers with newest first inside a tier',async()=>{
 const {titleForms}=await import('../../scripts/title-forms.mjs');
 const ctx={...context,window:{}};
 vm.runInNewContext(await titleForms(),ctx);
 vm.runInNewContext(readFileSync(new URL('../live-data.js',import.meta.url),'utf8'),ctx);
 const api=ctx.window.LiveData;
 assert.ok(api.titleMatcher('zhz')({title:'甄嬛传'}));
 assert.ok(api.titleMatcher('ZHZ')({title:'後宮·甄嬛傳'}));
 assert.ok(api.titleMatcher('蜘蛛俠')({vod_name:'蜘蛛侠：纵横宇宙'}));
 assert.ok(api.titleMatcher('zzx')({title:'蜘蛛侠'}));
 assert.ok(!api.titleMatcher('zh')({title:'甄嬛传'}));
 assert.ok(!api.titleMatcher('zhz')({title:'如懿传',vod_content:'甄嬛传'}));
 assert.ok(api.titleMatcher('Spider-Man')({title:'蜘蛛侠',original_title:'Spider Man'}));
 assert.equal(api.sourceTitle('甄嬛傳',[]),'甄嬛传');
 assert.equal(api.sourceTitle('zhz',[{name:'甄嬛传'}]),'甄嬛传');
 assert.equal(api.sourceTitle('zhz',[{name:'後宮·甄嬛傳'},{name:'甄嬛传'}]),'甄嬛传');
 assert.equal(api.sourceTitle('zzx',[{name:'蜘蛛侠：纵横宇宙'},{name:'猪猪侠'}]),'zzx');
 assert.equal(api.sourceTitle('zhz',[{name:'甄嬛传'},{name:'镇魂咒'}]),'zhz');
 const films=[{name:'蜘蛛侠2',year:2026},{name:'蜘蛛侠',year:2002},{name:'蜘蛛俠',year:2017}];
 assert.deepEqual(films.sort(api.compareTitles('蜘蛛侠')).map(i=>i.year),[2017,2002,2026]);
});
