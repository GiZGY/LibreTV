import {test,expect} from '@playwright/test';
import {expectMediaFrame} from './media-assertions.mjs';

const chip=(page,key,value)=>page.locator(`button[data-filter="${key}"][data-value="${value}"]`);
test('strip arrows track their own scroll and resize; player updates do not scan the page for filters',async({page})=>{
 await page.addInitScript(()=>{
  const p='openstream_live_';
  localStorage.setItem(p+'muted','true');localStorage.setItem(p+'volume','0');
  localStorage.setItem(p+'filmRecords',JSON.stringify([{id:'film-strip',name:'播放样本',type:'电影',episodes:1,year:2025,candidatesComplete:true,
   lines:[{key:'qa',sourceKey:'qa',name:'本地线路',episodes:[{name:'正片',url:'/media/sample.mp4'}]}]}]));
 });
 await page.setViewportSize({width:390,height:844});
 await page.goto('/#discover');
 const left=page.locator('[data-key=year][data-direction="-1"]'),right=page.locator('[data-key=year][data-direction="1"]');
 await expect(left).toBeDisabled();await expect(right).toBeEnabled();
 await page.locator('[data-strip=year]').evaluate(el=>el.scrollLeft=el.scrollWidth);
 await expect(left).toBeEnabled();await expect(right).toBeDisabled();
 await expect(page.locator('[data-key=type][data-direction="1"]')).toBeEnabled();
 await page.setViewportSize({width:1440,height:900});
 await expect(page.locator('[data-key=type][data-direction="1"]')).toBeDisabled();
 await page.evaluate(()=>location.hash='player/film-strip');await expectMediaFrame(page);
 const scans=await page.evaluate(async()=>{
  let reads=0;
  const select=document.querySelectorAll;
  document.querySelectorAll=function(selector){if(selector==='[data-strip]')reads++;return select.call(this,selector);};
  const label=document.createElement('span');document.querySelector('#watch-player').append(label);
  try{
   for(let i=0;i<6;i++){label.textContent=String(i);await new Promise(requestAnimationFrame);}
   return reads;
  }finally{delete document.querySelectorAll;label.remove();}
 });
 expect(scans).toBe(0);
});
test('discover keeps the requested filters on failure and retries them; late results cannot replace newer choices',async({page})=>{
 let first=true,release;const slow=new Promise(resolve=>{release=resolve});
 await page.route('**/api/catalog/tmdb?**',async route=>{
  const q=new URL(route.request().url()).searchParams;
  const genre=q.get('genre'),type=q.get('type');
  if(genre==='犯罪'&&first){first=false;return route.fulfill({status:503,json:{message:'稍后再试'}});}
  if(genre==='悬疑')await slow;
  const id=genre==='全部'?1:genre==='犯罪'?2:3;
  return route.fulfill({json:{indexed:true,filtered:true,rawCount:1,items:[{provider:'tmdb',id,title:type+genre,year:'2022'}],total:1,totalPages:1,hasNext:false}});
 });
 await page.goto('/#discover');
 const cards=page.locator('#discovery-cards');
 await expect(cards.getByRole('heading',{name:'电影全部'})).toBeVisible();
 await chip(page,'genre','犯罪').click();await expect(cards.getByRole('button',{name:'重试'})).toBeVisible();
 await expect(chip(page,'genre','犯罪')).toHaveAttribute('aria-pressed','true');
 await expect(cards.getByText('电影全部')).toHaveCount(0);
 await cards.getByRole('button',{name:'重试'}).click();await expect(cards.getByRole('heading',{name:'电影犯罪'})).toBeVisible();
 const pending=page.waitForRequest(r=>new URL(r.url()).searchParams.get('genre')==='悬疑');await chip(page,'genre','悬疑').click();await pending;
 await chip(page,'genre','剧情').click();await expect(cards.getByRole('heading',{name:'电影剧情'})).toBeVisible();
 const finished=page.waitForResponse(r=>new URL(r.url()).searchParams.get('genre')==='悬疑');release();await finished;
 await expect(cards.getByRole('heading',{name:'电影剧情'})).toBeVisible();await expect(chip(page,'genre','剧情')).toHaveAttribute('aria-pressed','true');
 await page.reload();await expect(cards.getByRole('heading',{name:'电影剧情'})).toBeVisible();
 await page.getByRole('button',{name:'重置筛选'}).click();await expect(cards.getByRole('heading',{name:'电影全部'})).toBeVisible();
});

test('later exact search titles go first without replacing the focused card, and its visible year updates',async({page})=>{
 await page.goto('/#discover');
 await page.evaluate(()=>{
  window.OpenStreamStreamingSearch.runStreamingSearch=async opts=>{
   const partial={vod_id:9,vod_name:'星河外传',source_code:'a',type_name:'电影'};
   opts.onUpdate({results:[partial]});
   await new Promise(resolve=>window.deliverNextSearchBatch=resolve);
   opts.onSourceDone({status:'ready'});
   return{results:[{...partial,vod_year:'2022'},{...partial,vod_id:10,vod_name:'星河',vod_year:'2020'}]};
  };location.hash='search/'+encodeURIComponent('星河');
 });
 const titles=page.locator('#live-results h3');
 await expect(titles).toHaveText(['星河外传']);
 const original=page.getByRole('link',{name:/星河外传/});await original.focus();
 await page.evaluate(()=>window.deliverNextSearchBatch());
 await expect(titles).toHaveText(['星河','星河外传']);await expect(original).toBeFocused();
 await expect(original.locator('.poster-meta')).toContainText('2022');
});

test('a selected year stays in view when returning to explore or refreshing a narrow screen',async({page})=>{
 await page.setViewportSize({width:390,height:844});
 await page.route('**/api/catalog/tmdb?**',r=>r.fulfill({json:{indexed:true,filtered:true,rawCount:1,items:[{provider:'tmdb',id:481,title:'年份测试',year:'1995'}],total:1,totalPages:1,hasNext:false}}));
 await page.goto('/#discover');
 const year=chip(page,'year','1995'), strip=page.locator('[data-strip=year]');
 await year.click();
 await expect(year).toHaveAttribute('aria-pressed','true');
 const inStrip=()=>strip.evaluate(s=>{const a=s.querySelector('[aria-pressed=true]').getBoundingClientRect(),b=s.getBoundingClientRect();return a.left>=b.left-2&&a.right<=b.right+2;});
 await expect.poll(inStrip).toBe(true);
 await page.locator('[data-nav=history]:visible').first().click();await expect(page.getByRole('heading',{name:'观看历史'})).toBeVisible();
 await page.locator('[data-nav=discover]:visible').first().click();await expect(year).toHaveAttribute('aria-pressed','true');await expect.poll(inStrip).toBe(true);
 await page.reload();await expect(year).toHaveAttribute('aria-pressed','true');await expect.poll(inStrip).toBe(true);
});

test('when the catalogue changes and the saved next page disappears, the first page restores the same filter',async({page})=>{
 let expired=false;const calls=[];
 await page.route('**/api/catalog/tmdb?**',async r=>{
  const q=new URL(r.request().url()).searchParams,n=Number(q.get('page')),rev=q.get('revision');
  if(q.get('type')==='电视剧')calls.push([n,rev]);
  if(n===2&&rev==='12'){expired=true;return r.fulfill({status:410,json:{}});}
  if(n===2&&expired)return r.fulfill({status:404,json:{}});
  return r.fulfill({json:{filtered:true,indexed:true,revision:expired?'13':'12',rawCount:1,total:expired?1:60,totalPages:expired?1:2,hasNext:!expired,items:[{id:10,provider:'tmdb',title:q.get('type')+(expired?'新目录':'旧目录'),year:'2022'}]}});
 });
 await page.goto('/#discover');await chip(page,'type','电视剧').click();
 const cards=page.locator('#discovery-cards');await expect(cards.getByRole('heading',{name:'电视剧旧目录'})).toBeVisible();
 await page.locator('[data-live-page="1"]').click();
 await expect(cards.getByRole('heading',{name:'电视剧新目录'})).toBeVisible();await expect(chip(page,'type','电视剧')).toHaveAttribute('aria-pressed','true');
 await expect(page.locator('.pagination span')).toHaveText('第 1 / 1 页');await expect(page.locator('[data-live-page="1"]')).toBeDisabled();
 expect(calls).toEqual([[1,null],[2,'12'],[2,null],[1,null]]);
});

test('delayed discovery completion never overrides a user scroll, but untouched back restores position',async({page})=>{
 await page.route('**/api/catalog/tmdb?**',async route=>{
  await route.fulfill({json:{indexed:true,filtered:true,rawCount:40,items:Array.from({length:40},(_,i)=>({provider:'tmdb',id:i+1,title:'滚动测试 '+i,year:'2024'})),total:40,totalPages:1,hasNext:false}});
 });
 await page.goto('/#discover');await expect(page.locator('#discovery-cards article')).toHaveCount(40);
 await page.mouse.move(800,500);await page.mouse.wheel(0,700);await expect.poll(()=>page.evaluate(()=>scrollY)).toBeGreaterThan(500);
 const remembered=await page.evaluate(()=>scrollY);
 await page.evaluate(()=>location.hash='history');await expect(page.getByRole('heading',{name:'观看历史'})).toBeVisible();
 await page.goBack();await expect(page.locator('#discovery-cards')).not.toHaveAttribute('aria-busy','true');
 await expect.poll(()=>page.evaluate(()=>scrollY)).toBe(remembered);
 await page.evaluate(()=>location.hash='history');await expect(page.getByRole('heading',{name:'观看历史'})).toBeVisible();
 await page.evaluate(()=>{const original=LiveData.discoverTMDB;LiveData.discoverTMDB=async(...args)=>{await new Promise(resolve=>window.releaseDiscovery=resolve);return original(...args);};});await page.goBack();await expect(page.locator('#discovery-cards')).toHaveAttribute('aria-busy','true');
 await page.evaluate(async()=>{await new Promise(requestAnimationFrame);await new Promise(requestAnimationFrame);});await page.mouse.move(800,500);await page.mouse.wheel(0,1100);await expect.poll(()=>page.evaluate(()=>scrollY)).toBeGreaterThan(900);
 const chosen=await page.evaluate(()=>scrollY);await page.evaluate(()=>window.releaseDiscovery());await expect(page.locator('#discovery-cards')).not.toHaveAttribute('aria-busy','true');
 await page.waitForTimeout(300);expect(await page.evaluate(()=>scrollY)).toBe(chosen);
});
