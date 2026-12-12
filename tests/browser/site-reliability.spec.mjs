import {test,expect} from '@playwright/test';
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
 await page.getByRole('button',{name:'偏好设置',exact:true}).click();
 await expect(page.locator('[data-backup-export]')).toBeVisible();
 await expect(page.locator('[data-device-sync]')).toBeVisible();
 expect([old,loaded]).toEqual([1,1]);
 await page.keyboard.press('Escape');await page.getByRole('button',{name:'偏好设置',exact:true}).click();
 await expect(page.locator('[data-backup-export]')).toHaveCount(1);
 expect([old,loaded]).toEqual([1,1]);
 expect(extras.some(url=>url.includes('player-'))).toBe(false);
});
