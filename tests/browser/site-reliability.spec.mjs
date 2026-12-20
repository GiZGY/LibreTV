import {test,expect} from '@playwright/test';
import {fileURLToPath} from 'node:url';
const item={provider:'tmdb',id:'movie:127001',type_name:'电影',title:'蝙蝠侠：骑士陨落',year:'2026',rate:'8.5'};
async function setup(page){
 await page.route('**/api/catalog/tmdb?**',route=>{
  const q=new URL(route.request().url()).searchParams;
  if(q.get('kind')==='detail')return route.fulfill({json:{item}});
  const items=q.get('kind')==='discover'?[item]:[];
  return route.fulfill({json:{filtered:true,indexed:true,items,total:items.length,rawCount:items.length,totalPages:1,hasNext:false}});
 });
 await page.route('**/api/proxy**',route=>route.abort());
 await page.addInitScript(()=>{Object.defineProperty(navigator,'clipboard',{value:{writeText:async value=>{window.copied=value}}})});
}
test('explore card opens in a clean browser, refreshes, and shares only its public identity',async({page,browser,baseURL})=>{
 await setup(page);await page.goto('/#discover');
 const link=await page.locator('#discovery-cards article a').getAttribute('href',{timeout:4000});
 const other=await browser.newContext({baseURL});
 try{
  const tab=await other.newPage();await setup(tab);
  await tab.goto('/?private=do-not-copy'+link);
  const h=tab.locator('.detail-content h1');
  await expect(h).toHaveText(item.title,{timeout:2500});await tab.reload();await expect(h).toHaveText(item.title);
  await tab.getByRole('button',{name:'复制影片链接'}).click();
  expect(await tab.evaluate(()=>window.copied)).toBe(new URL(link,baseURL+'/').href);
 }finally{await other.close()}
});
test('legacy records missing locally offer a way to search, invalid identity never opens the wrong film',async({page})=>{
 await setup(page);await page.goto('/#detail/film-402625');
 await expect(page.getByRole('button',{name:'重新搜索',exact:true})).toBeVisible({timeout:2000});
 await page.getByRole('button',{name:'重新搜索',exact:true}).click();await expect(page.locator('#command-input')).toBeFocused();
});
test('partial favorite storage failure rolls back and never announces success',async({page})=>{
 await setup(page);await page.goto('/#discover');
 const button=page.locator('#discovery-cards .quick-favorite');await expect(button).toBeVisible();
 await page.evaluate(()=>{
  const original=Storage.prototype.setItem;
  Storage.prototype.setItem=function(k,v){if(k.endsWith('filmRecords'))throw new Error('quota');return original.call(this,k,v)};
 });
 await button.click();await expect(button).toHaveAttribute('aria-pressed','false',{timeout:2000});
 await expect(page.locator('#toast')).toContainText(/保存失败|未保存/);
 expect(await page.evaluate(()=>JSON.parse(localStorage.getItem('openstream_live_favorites')||'[]'))).toEqual([]);
 await page.reload();await expect(button).toHaveAttribute('aria-pressed','false');
});
for(const size of [20,200,400])test('paired progress saves read a bounded number of keys without a full snapshot: '+size,async({page})=>{
 await setup(page);
 await page.addInitScript(size=>{
  const p='openstream_live_',f=Array.from({length:size},(_,i)=>({id:'film-'+i,name:'剧集'+i,type:'电视剧',episodes:3}));
  localStorage.setItem(p+'filmRecords',JSON.stringify(f));
  localStorage.setItem(p+'favorites',JSON.stringify(f.map(o=>o.id)));
  localStorage.setItem(p+'history',JSON.stringify([f[0].id]));
  localStorage.setItem('openstream_device_sync_v1',JSON.stringify({credential:'a'.repeat(43),enabled:true,approved:true}));
 },size);
 await page.route('**/api/sync/device',route=>route.fulfill({json:{records:[]}}));
 await page.goto('/#discover');await expect(page.locator('#discovery-cards article')).toHaveCount(1);
 const counts=await page.evaluate(()=>{
  let snapshots=0,reads=0,writes=0;
  const get=Storage.prototype.getItem,set=Storage.prototype.setItem,snap=OpenStreamLocalData.snapshot;
  OpenStreamLocalData.snapshot=function(){snapshots++;return snap()};
  Storage.prototype.getItem=function(k){reads++;return get.call(this,k)};
  Storage.prototype.setItem=function(k,v){writes++;return set.call(this,k,v)};
  try{
   const id='film-0',p={position:36,duration:900,episode:2,season:1,watchedAt:new Date().toISOString()};
   OpenStreamLocalData.saveLibrary({progress:{[id]:p},changedId:id});
   return {reads,writes,snapshots,dirty:JSON.parse(get.call(localStorage,'openstream_device_sync_v1')).dirty['progress|'+id]?.value?.progress?.position};
  }finally{Storage.prototype.getItem=get;Storage.prototype.setItem=set;OpenStreamLocalData.snapshot=snap}
 });
 expect(counts.dirty).toBe(36);expect(counts.snapshots).toBe(0);expect(counts.reads).toBeLessThan(8);expect(counts.writes).toBeLessThanOrEqual(2);
});
test('a sync that changes history keeps currently visible discovery links working',async({page})=>{
 await setup(page);await page.goto('/#discover');
 const link=page.locator('#discovery-cards article a');await expect(link).toBeVisible();
 await page.evaluate(()=>{
  const snap=OpenStreamLocalData.snapshot();snap.data.films.push({id:'film-other',name:'另一部影片'});snap.data.favorites=['film-other'];
  OpenStreamLocalData.applyBackup(snap,{mode:'replace',fromSync:true});
 });
 await link.click();await expect(page.locator('.detail-content h1')).toHaveText(item.title);
});
test('a stalled movie shelf does not block television, and an error remains local to its shelf',async({page})=>{
 let unblock;
 const gate=new Promise(r=>unblock=r);
 await page.route('**/api/catalog/tmdb?**',async route=>{
  if(new URL(route.request().url()).searchParams.get('type')==='电影'){
   await gate;return route.fulfill({status:503,json:{}});
  }
  return route.fulfill({json:{items:[{...item,id:'tv:112',title:'剧集独立到达',type_name:'电视剧'}]}});
 });
 await page.goto('/#home');
 try{await expect(page.locator('#live-tv')).toContainText('剧集独立到达',{timeout:2000});}finally{unblock();}
 await expect(page.locator('#home-recommendations')).toContainText('重试');
 await expect(page.locator('#live-tv')).toContainText('剧集独立到达');
});
test('genre data is requested only after intent and shared with a click',async({page})=>{
 const genres=[];
 await page.route('**/api/catalog/tmdb?**',route=>{
  const p=new URL(route.request().url()).searchParams;
  if(p.get('kind')==='home'&&p.get('genre')!=='全部')genres.push(p.get('genre'));
  return route.fulfill({json:{items:[]}});
 });
 await page.goto('/#home');await expect(page.locator('[data-live-home-genre="剧情"]')).toBeVisible();
 await page.clock.install();await page.clock.fastForward(4500);expect(genres).toEqual([]);
 const tab=page.locator('[data-live-home-genre="悬疑"]');await tab.focus();await page.clock.fastForward(300);
 await expect.poll(()=>genres).toEqual(['悬疑']);await tab.click();
 await expect(tab).toHaveAttribute('aria-pressed','true');expect(genres).toEqual(['悬疑']);
});
test('standalone demo retains its own posters and history, never populates the live library',async({page})=>{
 const errors=[];page.on('pageerror',error=>errors.push(error.message));
 await page.route('**/__demo__/**',route=>{
  const file=new URL(route.request().url()).pathname.slice('/__demo__/'.length);
  if(!/^(?:assets\/)?[\w-]+\.(?:html|css|js|jpg|svg)$/.test(file))return route.abort();
  return route.fulfill({path:fileURLToPath(new URL('../../web/'+file,import.meta.url))});
 });
 await page.goto('/__demo__/index.html#home');
 const poster=page.locator('#home-recommendations [href="#detail/interstellar"] img:not(.poster-ambient)');
 await expect(poster).toBeVisible();
 await poster.evaluate(image=>image.decode());
 await page.evaluate(()=>location.hash='discover');
 await expect(page.locator('[data-strip=year]')).toBeVisible();
 await page.evaluate(()=>location.hash='history');
 await expect(page.locator('.history-item')).toHaveCount(5);
 await page.reload();
 await expect(page.locator('.history-item')).toHaveCount(5);
 await page.goto('/#history');
 await expect(page.locator('#main')).toContainText('还没有观看记录');
 expect(await page.evaluate(()=>typeof window.OpenStreamDemo)).toBe('undefined');
 expect(errors).toEqual([]);
});
test('unpaired homepage defers extras and an old tab recovers a missing backup chunk exactly once',async({page})=>{
 await setup(page);
 let old=0,loaded=0;
 const extras=[];
 page.on('request',request=>{if(/\/(?:player-(?:preview|tools)|device-sync|backup-ui|ad-guard)\./.test(request.url()))extras.push(request.url());});
 await page.route('**/static/*/backup-ui.js?*',async route=>{
  if(route.request().url().includes('/0000000000000000/')){old++;return route.fulfill({status:404,body:''});}
  loaded++;return route.continue();
 });
 await page.route('**/',async route=>{
  const response=await route.fetch();
  const body=(await response.text()).replace(/static\/[a-f0-9]{16}\/backup-ui.js\?v=[a-f0-9]{16}/,'static/0000000000000000/backup-ui.js?v=0000000000000000');
  return route.fulfill({response,body});
 });
 await page.goto('/#home');await expect(page.locator('#hero-slot')).toBeAttached();expect(extras).toEqual([]);
 await expect(page.locator('#source-count')).toBeEmpty();
 await page.getByRole('button',{name:'偏好设置',exact:true}).click();
 const sourceCount=await page.evaluate(()=>LiveData.sources().length);
 expect(sourceCount).toBeGreaterThan(0);
 await expect(page.locator('#source-count')).toHaveText(sourceCount+' 个');
 await expect(page.locator('.settings-sources li')).toHaveCount(sourceCount);
 await expect(page.locator('[data-backup-export]')).toBeVisible();
 await expect(page.locator('[data-device-sync]')).toBeVisible();
 expect([old,loaded]).toEqual([1,1]);
 await page.keyboard.press('Escape');await page.getByRole('button',{name:'偏好设置',exact:true}).click();
 await expect(page.locator('[data-backup-export]')).toHaveCount(1);
 expect([old,loaded]).toEqual([1,1]);
 expect(extras.some(url=>url.includes('player-'))).toBe(false);
});
test('local ranking is opt-in, keeps the same pool, and clearing history removes its influence',async({page})=>{
 await page.addInitScript(()=>{
  const p='openstream_live_';
  localStorage.setItem(p+'filmRecords',JSON.stringify([{id:'film-preferred',name:'看过的科幻片',type:'电影',genres:['科幻']}]));
  localStorage.setItem(p+'history',JSON.stringify(['film-preferred']));
  localStorage.setItem(p+'historyMetadataV2',JSON.stringify({'film-preferred':{position:200,duration:1800}}));
 });
 const queries=[];
 await page.route('**/api/catalog/tmdb?**',route=>{
  const q=new URL(route.request().url()).searchParams;queries.push(q.toString());
  const items=q.get('type')==='电影'?[{...item,title:'剧情样本',genres:['剧情']},{...item,id:'movie:2',title:'科幻样本',genres:['科幻']}]:[];
  return route.fulfill({json:{items}});
 });
 await page.goto('/#home');
 const hero=page.locator('#hero-slot');
 await expect(hero).toContainText('剧情样本');await expect(hero).toContainText('科幻样本');
 const original=await hero.textContent();
 await page.getByRole('button',{name:'偏好设置',exact:true}).click();
 await page.getByRole('checkbox',{name:'按本机观看记录推荐'}).check();await page.keyboard.press('Escape');
 async function visit(){
  await page.evaluate(()=>location.hash='about');await expect(hero).toHaveCount(0);
  await page.evaluate(()=>location.hash='home');await expect(hero).toContainText('剧情样本');
 }
 await visit();expect(await hero.textContent()).not.toEqual(original);
 await page.evaluate(()=>{history.length=0;});await visit();expect(await hero.textContent()).toEqual(original);
 expect(queries.every(q=>!decodeURIComponent(q).includes('科幻')&&!q.includes('film-preferred'))).toBe(true);
});
test('search suggestions and Enter agree on traditional titles and known pinyin initials',async({page})=>{
 await page.addInitScript(()=>localStorage.setItem('openstream_live_filmRecords',JSON.stringify([{id:'film-known',name:'甄嬛传',type:'电视剧',year:'2011'}])));
 await page.goto('/#home');
 await page.evaluate(()=>{
  OpenStreamStreamingSearch.runStreamingSearch=async({query,onSourceDone,onUpdate})=>{
   window.lastQuery=query;
   const results=[{vod_id:1,source_code:'qa',type_name:'电视剧',vod_name:'甄嬛传',vod_year:'2011'},{vod_id:2,source_code:'qa',type_name:'电视剧',vod_name:'如懿传',vod_year:'2018'}];
   onSourceDone({status:'ready'});onUpdate({results});return {results};
  };
 });
 for(const query of ['zhz','甄嬛傳']){
  await page.locator('#search').click();const input=page.locator('#command-input');await input.fill(query);
  await expect(page.getByRole('option',{name:/甄嬛传/}).first()).toBeVisible();
  await input.press('Enter');await expect(page.locator('#search-progress')).toContainText(query);
  await expect(page.locator('#live-results h3')).toHaveText(['甄嬛传']);
  expect(await page.evaluate(()=>window.lastQuery)).toEqual('甄嬛传');
 }
});
test('cold pinyin resolves a unique catalogue term once, without steering ambiguous or English searches',async({page})=>{
 const lookups=[];
 await page.route('**/api/catalog/tmdb?**',route=>{
  const params=new URL(route.request().url()).searchParams;
  if(params.get('kind')==='initials'){
   const key=params.get('title');lookups.push(key);
   if(key==='abc')return route.abort();
   const terms={zhz:['甄嬛传'],zzx:['蜘蛛侠','猪猪侠']};
   return route.fulfill({json:{items:(terms[key]||[]).map(title=>({title}))}});
  }
  const items=params.get('title')==='甄嬛传'?[{id:'tv:71',provider:'tmdb',title:'甄嬛传',year:'2011',type_name:'电视剧'}]:[];
  return route.fulfill({json:{items}});
 });
 await page.goto('/#home');
 await page.evaluate(()=>{
  window.received=[];
  OpenStreamStreamingSearch.runStreamingSearch=async({query,onSourceDone,onUpdate})=>{
   window.received.push(query);
   const results=query==='甄嬛传'?[{vod_id:71,source_code:'qa',type_name:'电视剧',vod_name:query,vod_year:'2011'}]:[];
   onSourceDone({status:'ready'});onUpdate({results});return {results};
  };
 });
 await page.locator('#search').click();const input=page.locator('#command-input');await input.fill('ZHZ');
 await expect(page.getByRole('option',{name:/甄嬛传/})).toBeVisible();
 await input.press('Enter');
 await expect(page.locator('#live-results h3')).toHaveText(['甄嬛传']);
 for(const q of ['zzx','Alien','abc']){
  await page.evaluate(q=>location.hash='search/'+q,q);
  await expect.poll(()=>page.evaluate(()=>window.received.at(-1))).toBe(q);
 }
 expect(lookups.filter(q=>q==='zhz')).toHaveLength(1);
 expect(lookups).toContain('zzx');
});

test('slow initials, title variants and re-opened suggestions keep one resolved query',async({page})=>{
 let pools=0;
 const requests=[];
 await page.route('**/api/catalog/tmdb?**',async route=>{
  const params=new URL(route.request().url()).searchParams;
  if(params.get('kind')==='initials'){
   pools++;await new Promise(done=>setTimeout(done,2650));
   return route.fulfill({json:{items:[{title:'甄嬛传'}]}});
  }
  if(params.get('kind')==='lookup')requests.push(params.get('title'));
  const items=params.get('title')==='甄嬛传'?[{id:'tv:71',provider:'tmdb',title:'甄嬛传',year:'2011',type_name:'电视剧'}]:[];
  return route.fulfill({json:{items}});
 });
 await page.goto('/#home');
 await page.evaluate(()=>{
  window.queries=[];
  OpenStreamSourceAdapter.search=async()=>({list:[{vod_name:'枕红妆',type_name:'国产剧',vod_year:'2026',vod_id:8,source_code:'qa'}]});
  OpenStreamStreamingSearch.runStreamingSearch=async({query,onSourceDone,onUpdate})=>{
   window.queries.push(query);
   const results=['后宫·甄嬛传','甄嬛传'].map((vod_name,i)=>({vod_id:71+i,source_code:'qa',type_name:'内地剧',vod_name,vod_year:'2011'}));
   onSourceDone({status:'ready'});onUpdate({results});return {results};
  };
 });
 const input=page.locator('#command-input');
 for(const q of ['zhz','ZHZ']){
  await page.locator('#search').click();await input.fill(q);
  await expect(page.getByRole('listbox',{name:'搜索建议'}).getByRole('option').first()).toHaveAccessibleName(/^甄嬛传/,{timeout:7500});
  await input.press('Enter');await expect(page.locator('#search-progress')).toContainText(q);
  await expect(page.locator('#live-results h3')).toHaveText(['甄嬛传','后宫·甄嬛传']);
 }
 expect(await page.evaluate(()=>window.queries)).toEqual(['甄嬛传','甄嬛传']);
 expect(pools).toBe(1);
 expect([...new Set(requests)]).toEqual(['甄嬛传']);
});

test('recent episode order appears only on covered television catalogues; movies retain their own sort',async({page})=>{
 const seen=[];
 await page.route('**/api/catalog/tmdb?**',route=>{
  const q=new URL(route.request().url()).searchParams;seen.push([q.get('type'),q.get('sort')]);
  return route.fulfill({json:{indexed:true,filtered:true,items:[item],total:1,totalPages:1,rawCount:1,coverage:{episodesReady:true}}});
 });
 await page.setViewportSize({width:320,height:844});await page.goto('/#discover');
 const option=page.locator('[data-value="最近更新"]');
 await expect(page.locator('#discovery-cards article')).toHaveCount(1);
 await expect(option).toHaveCount(0);await page.locator('[data-filter="type"][data-value="电视剧"]').click();
 await option.click();await expect(option).toHaveAttribute('aria-pressed','true');
 await expect.poll(()=>seen.at(-1)).toEqual(['电视剧','最近更新']);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
 await page.locator('[data-filter="type"][data-value="电影"]').click();
 await expect(option).toHaveCount(0);await expect(page.locator('[data-value="精选"]')).toHaveAttribute('aria-pressed','true');
});
