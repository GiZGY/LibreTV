import {test,expect} from '@playwright/test';
const prefix='openstream_live_';
async function seed(page){await page.addInitScript(()=>{if(localStorage.getItem('seeded-library'))return;localStorage.setItem('seeded-library','1');const p='openstream_live_',film=(id,name,type='电视剧',episodes=5)=>({id,name,type,episodes,seasons:1,year:'2024',genre:'剧情',rating:'8',catalogProvider:'',candidatesComplete:true});localStorage.setItem(p+'filmRecords',JSON.stringify([film('film-library1','继续观看测试长片名用于检查窄屏信息布局'),film('film-library2','已经看完的电影','电影',1)]));localStorage.setItem(p+'favorites',JSON.stringify(['film-library1','film-library2']));localStorage.setItem(p+'history',JSON.stringify(['film-library1','film-library2']));localStorage.setItem(p+'historyMetadataV2',JSON.stringify({'film-library1':{position:20,duration:120,episode:2,season:1,totalEpisodes:4,watchedAt:new Date().toISOString()},'film-library2':{position:120,duration:120,episode:1,completed:true,watchedAt:new Date(Date.now()-86400000).toISOString()}}));localStorage.setItem(p+'autoplay','false');localStorage.setItem(p+'availabilityRecoveryV1','true');localStorage.setItem('openstream_live_muted','true');localStorage.setItem('openstream_live_volume','0');});}
test('home shows one minimal resume notice and closing preserves all history across navigation and reload',async({page})=>{await seed(page);await page.goto('/#home');await expect(page.locator('.continue-notice')).toHaveCount(1);await expect(page.locator('.continue-notice')).toContainText('第 2 集');await expect(page.locator('.continue-notice img,.continue-notice [role="progressbar"]')).toHaveCount(0);await expect(page.locator('.continue-notice')).not.toContainText('0:20 / 2:00');const before=await page.evaluate(()=>({history:localStorage.getItem('openstream_live_history'),progress:localStorage.getItem('openstream_live_historyMetadataV2'),favorites:localStorage.getItem('openstream_live_favorites')}));await page.getByRole('button',{name:'关闭继续观看提醒',exact:true}).click();await expect(page.locator('.continue-notice')).toHaveCount(0);await page.evaluate(()=>location.hash='history');await expect(page.locator('.history-item')).toHaveCount(2);await page.evaluate(()=>location.hash='home');await expect(page.locator('.continue-notice')).toHaveCount(0);await page.reload();await expect(page.locator('.continue-notice')).toHaveCount(0);expect(await page.evaluate(()=>({history:localStorage.getItem('openstream_live_history'),progress:localStorage.getItem('openstream_live_historyMetadataV2'),favorites:localStorage.getItem('openstream_live_favorites')}))).toEqual(before);});
test('entering favorites auto-checks once, reuses thirty-minute results and never replaces poster nodes',async({page})=>{
 await seed(page);await page.goto('/#history');
 await page.evaluate(()=>{window.__updateCalls=0;window.LiveLibrary.checkUpdates=async f=>{window.__updateCalls++;await new Promise(resolve=>window.finishFavoriteCheck=resolve);f.episodes=6;return 6;};location.hash='library';});
 await expect(page.locator('.watchlist-item')).toHaveCount(2);await expect(page.locator('[data-refresh-watchlist],.watchlist-detail select,.watchlist-detail .playability-note')).toHaveCount(0);
 await expect.poll(()=>page.evaluate(()=>window.__updateCalls)).toBe(1);
 await page.evaluate(()=>{window.originalFavoritePoster=document.querySelector('.watchlist-item img');window.finishFavoriteCheck();});
 await expect(page.locator('.watchlist-item').first().getByRole('link',{name:'有更新',exact:true})).toBeVisible();
 expect(await page.evaluate(()=>window.originalFavoritePoster===document.querySelector('.watchlist-item img'))).toBe(true);
 await page.locator('[data-library-category="watching"]').click();await expect(page.locator('.watchlist-item')).toHaveCount(1);
 await page.evaluate(()=>location.hash='history');await expect(page.locator('.history-item')).toHaveCount(2);await page.evaluate(()=>location.hash='library');await expect(page.locator('.watchlist-item')).toHaveCount(1);
 expect(await page.evaluate(()=>window.__updateCalls)).toBe(1);expect(await page.evaluate(()=>JSON.parse(localStorage.getItem('openstream_live_historyMetadataV2'))['film-library1'].position)).toBe(20);
 await page.clock.install();await page.clock.fastForward(30*60*1000+1000);expect(await page.evaluate(()=>window.__updateCalls)).toBe(1);
 await page.evaluate(()=>location.hash='history');await expect(page.locator('.history-item')).toHaveCount(2);await page.evaluate(()=>location.hash='library');await expect.poll(()=>page.evaluate(()=>window.__updateCalls)).toBe(2);await page.evaluate(()=>window.finishFavoriteCheck());
});
test('backup export import preview replacement and recovery are coherent',async({page})=>{await seed(page);await page.goto('/#home');await page.getByRole('button',{name:'偏好设置',exact:true}).click();const download=page.waitForEvent('download');await page.locator('[data-backup-export]').click();expect((await download).suggestedFilename()).toMatch(/^OpenStream-backup-/);const backup=await page.evaluate(()=>window.OpenStreamLocalData.snapshot());expect(JSON.stringify(backup)).not.toMatch(/cookie|token|candidates|lines/);backup.data.favorites=['film-library1'];await page.locator('[data-backup-file]').setInputFiles({name:'backup.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(backup))});await expect(page.locator('#backup-preview')).toBeVisible();await expect(page.locator('[data-backup-impact]')).toContainText('1 部收藏');await page.getByRole('radio',{name:'替换本机记录',exact:true}).check();await page.locator('[data-backup-confirm]').click();expect(await page.evaluate(()=>JSON.parse(localStorage.getItem('openstream_live_favorites')))).toHaveLength(1);page.once('dialog',dialog=>dialog.accept());await page.locator('[data-backup-restore]').click();expect(await page.evaluate(()=>JSON.parse(localStorage.getItem('openstream_live_favorites')))).toHaveLength(2);await page.locator('[data-backup-file]').setInputFiles({name:'broken.json',mimeType:'application/json',buffer:Buffer.from('{broken')});await expect(page.locator('[data-backup-status]')).toContainText('已损坏');expect(await page.evaluate(()=>JSON.parse(localStorage.getItem('openstream_live_favorites')))).toHaveLength(2);});
test('streaming results preserve a focused card and filters stay local',async({page})=>{await seed(page);await page.goto('/#home');await page.evaluate(()=>{window.__searchCalls=0;const result=(source,name,year='2024')=>({vod_id:1,source_code:source,vod_name:name,vod_year:year,type_name:'电视剧',vod_douban_score:'8'});const first=[result('a','测试作品第一季')],later=[...first,result('b','测试作品第二季'),result('c','测试作品第一季','2020')];window.OpenStreamStreamingSearch.runStreamingSearch=async options=>{window.__searchCalls++;options.onUpdate({results:OpenStreamResultAggregator.aggregateResults(first)});await new Promise(resolve=>setTimeout(resolve,1200));const results=OpenStreamResultAggregator.aggregateResults(later);options.onUpdate({results});options.onSourceDone({status:'ready'});return{results};};location.hash='search/'+encodeURIComponent('测试作品');});const first=page.locator('#live-results .poster-card').first();await expect(first).toBeVisible();await first.locator('a').focus();const firstId=await first.getAttribute('data-film');await expect(page.locator('#live-results .poster-card')).toHaveCount(3);expect(await page.evaluate(()=>document.activeElement.closest('.poster-card')?.dataset.film)).toBe(firstId);await page.locator('[data-search-filter="season"]').selectOption('2');await expect(page.locator('#live-results .poster-card:visible')).toHaveCount(1);expect(await page.evaluate(()=>window.__searchCalls)).toBe(1);await page.evaluate(()=>location.hash='home');await expect(page.locator('.continue-notice')).toHaveCount(1);await page.evaluate(()=>location.hash='search/'+encodeURIComponent('测试作品'));await expect(page.locator('[data-search-filter="season"]')).toHaveValue('2');await expect(page.locator('#live-results .poster-card:visible')).toHaveCount(1);expect(await page.evaluate(()=>window.__searchCalls)).toBe(1);});
test('narrow dark reduced-motion layout keeps controls at touch size and no horizontal overflow',async({page})=>{await seed(page);await page.setViewportSize({width:390,height:844});await page.emulateMedia({reducedMotion:'reduce'});await page.goto('/#home');await page.evaluate(()=>{document.documentElement.dataset.theme='dark';document.body.classList.add('reduce-motion');});await expect(page.locator('.continue-notice')).toBeVisible();expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);const targets=await page.locator('.continue-notice-actions a,.continue-notice-close').evaluateAll(nodes=>nodes.map(n=>({w:n.getBoundingClientRect().width,h:n.getBoundingClientRect().height})));for(const box of targets){expect(box.w).toBeGreaterThanOrEqual(44);expect(box.h).toBeGreaterThanOrEqual(44);}await page.getByRole('button',{name:'偏好设置',exact:true}).click();await expect(page.locator('[data-backup-import]')).toBeVisible();expect(await page.locator('[data-backup-import]').evaluate(n=>n.getBoundingClientRect().height)).toBeGreaterThanOrEqual(44);});
test('late metadata enrichment keeps the original result identity rather than a duplicate poster',async({page})=>{await seed(page);await page.goto('/#home');await page.evaluate(()=>{const first={vod_id:1,source_code:'a',vod_name:'逐步补充资料测试第一季',type_name:'电视剧'},second={...first,source_code:'b',vod_year:'2024',vod_director:'导演甲'};window.OpenStreamStreamingSearch.runStreamingSearch=async options=>{options.onUpdate({results:OpenStreamResultAggregator.aggregateResults([first])});await new Promise(resolve=>setTimeout(resolve,900));const results=OpenStreamResultAggregator.aggregateResults([first,second]);options.onUpdate({results});options.onSourceDone({status:'ready'});return{results};};location.hash='search/'+encodeURIComponent('逐步补充资料测试');});const first=page.locator('#live-results .poster-card').first();await expect(first).toBeVisible();const original=await first.getAttribute('data-film');await first.locator('a').focus();await expect(page.locator('#search-progress')).not.toContainText('补充线路');await expect(page.locator('#live-results .poster-card')).toHaveCount(1);expect(await first.getAttribute('data-film')).toBe(original);expect(await page.evaluate(()=>document.activeElement.closest('.poster-card')?.dataset.film)).toBe(original);await page.locator('[data-search-filter="year"]').selectOption('2024');await expect(first).toBeVisible();});
test('more than 300 favorites retain metadata after persist reload and backup',async({page})=>{await page.addInitScript(()=>{if(localStorage.getItem('capacity-fixture'))return;const films=Array.from({length:350},(_,i)=>({id:'film-cap'+i,name:'保留收藏 '+i,type:'电影',episodes:1,seasons:1}));localStorage.setItem('openstream_live_filmRecords',JSON.stringify(films));localStorage.setItem('openstream_live_favorites',JSON.stringify(films.map(f=>f.id)));localStorage.setItem('capacity-fixture','true');});await page.goto('/#home');await expect(page.locator('#hero-slot')).toBeVisible();await page.evaluate(()=>location.hash='detail/film-cap0');const favorite=page.locator('.detail-content [data-action=favorite]');await expect(favorite).toBeVisible();await favorite.click();await favorite.click();await expect.poll(()=>page.evaluate(()=>JSON.parse(localStorage.getItem('openstream_live_filmRecords')).length)).toBe(350);await page.evaluate(()=>location.hash='home');await expect(page.locator('#hero-slot')).toBeVisible();await page.reload();await expect.poll(()=>page.evaluate(()=>OpenStreamLocalData.snapshot().data.favorites.length)).toBe(350);expect(await page.evaluate(()=>OpenStreamLocalData.snapshot().data.films.length)).toBe(350);});

test('resume notice selects the latest valid work and retains long-standing progress',async({page})=>{await seed(page);await page.goto('/#home');await page.evaluate(()=>{historyMetadata['film-library2']={position:15,duration:120,episode:1,watchedAt:new Date().toISOString()};historyMetadata['film-library1'].watchedAt='2020-01-01T00:00:00Z';save('historyMetadataV2',historyMetadata);render();});await expect(page.locator('.continue-notice')).toHaveCount(1);await expect(page.locator('.continue-notice')).toContainText('已经看完的电影');await page.evaluate(()=>{historyMetadata['film-library2'].completed=true;save('historyMetadataV2',historyMetadata);render();});await expect(page.locator('.continue-notice')).toContainText('继续观看测试');await expect(page.locator('.continue-notice')).toContainText('第 2 集');});

test('home resume uses the bottom notification area for thirty seconds without resetting on rerender',async({page})=>{
 await seed(page);await page.clock.install();await page.goto('/#home');
 const notice=page.locator('#notification-dock .continue-notice');await expect(notice).toBeVisible();
 await expect(page.locator('#main .continue-notice')).toHaveCount(0);
 expect(await notice.evaluate(n=>innerHeight-n.getBoundingClientRect().bottom)).toBeLessThan(120);
 const progress=await page.evaluate(()=>localStorage.getItem('openstream_live_historyMetadataV2'));
 await page.clock.fastForward(20000);await page.evaluate(()=>OpenStreamLibrary.notifyResume());
 await page.clock.fastForward(9000);await expect(notice).toBeVisible();
 await page.evaluate(()=>toast('已保存'));await page.clock.fastForward(1100);
 await expect(notice).toHaveCount(0);await expect(page.locator('#toast.visible')).toHaveText('已保存');
 await page.reload();await expect(notice).toHaveCount(0);
 expect(await page.evaluate(()=>localStorage.getItem('openstream_live_historyMetadataV2'))).toBe(progress);
});

test('unrelated source hits never appear while results stream, after completion or from cache',async({page})=>{
 await seed(page);await page.goto('/#home');await page.evaluate(()=>{
   const make=(vod_name,i)=>({vod_id:i+1,source_code:'qa',vod_name,type_name:'电视剧',vod_year:'2011',vod_content:'甄嬛传'});
   const results=['北京地铁','甄嬛传','如懿传','后宫·甄嬛传'].map(make);
   window.OpenStreamStreamingSearch.runStreamingSearch=async opts=>{opts.onUpdate({results});
     await new Promise(resolve=>window.finishTitleSearch=resolve);opts.onSourceDone({status:'ready'});return{results};};
   location.hash='search/'+encodeURIComponent('甄嬛传');
 });
 const titles=page.locator('#live-results h3');await expect(titles).toHaveText(['甄嬛传','后宫·甄嬛传']);
 await page.evaluate(()=>window.finishTitleSearch());await expect(page.locator('#search-progress')).toHaveText('“甄嬛传” · 2 部影片');
 await page.evaluate(()=>location.hash='history');await expect(page.locator('#search-progress')).toHaveCount(0);await page.goBack();
 await expect(titles).toHaveText(['甄嬛传','后宫·甄嬛传']);
});

for(const [width,touch] of [[1440,false],[320,true]]) test('search cards reserve separate space for bookmark, score and certification at '+width+'px',async({browser,baseURL})=>{
 const ctx=await browser.newContext({baseURL,viewport:{width,height:900},hasTouch:touch,isMobile:touch});try{
 const page=await ctx.newPage();await page.goto('/#home');
 await page.evaluate(()=>{const results=[
   {vod_name:'金刚狼3：殊死一战',vod_lang:'英语/西班牙语',vod_id:3,vod_year:'2017',vod_class:'剧情 / 动作 / 科幻 / 惊悚',vod_douban_score:'8.3',rating_source:'TMDB',certification:{country:'US',label:'R'}},
   {vod_name:'金刚狼测试影片很长的片名',vod_id:4,vod_douban_score:'8.1',rating_source:'TMDB',certification:{country:'US',label:'NC-17'}},
   {vod_name:'金刚狼短片',vod_id:5}].map(f=>({type_name:'电影',source_code:'qa',...f}));
   window.OpenStreamStreamingSearch.runStreamingSearch=async opts=>{opts.onUpdate({results});opts.onSourceDone({status:'ready'});return{results};};
   location.hash='search/'+encodeURIComponent('金刚狼');
 });
 const cards=page.locator('#live-results .poster-card');await expect(cards).toHaveCount(3);
 const original=cards.filter({hasText:'殊死一战'});await expect(original.locator('.search-version-note')).toHaveText('英语/西班牙语 · 1 个来源');await expect(original.locator('.poster-score')).toContainText('8.3');await expect(original.locator('.film-certification')).toHaveText('R');
 for(const card of await cards.all()){
   const result=await card.evaluate(c=>{
     const box=s=>c.querySelector(s)?.getBoundingClientRect(),fav=box('.quick-favorite'),title=box('h3'),meta=box('.poster-meta'),bounds=c.getBoundingClientRect(),labels=[...c.querySelectorAll('.poster-meta > span')].map(e=>e.getBoundingClientRect());
     const note=box('.search-version-note');return {separate:fav.bottom<=meta.top+.5&&title.right<=fav.left+.5&&note.top>=meta.bottom-.5&&note.right<=bounds.right+.5,fit:labels.every((r,i)=>r.right<=bounds.right+.5&&(!i||r.left>=labels[i-1].right-.5)),touchWidth:fav.width,touchHeight:fav.height};});
   expect(result.separate).toBe(true);expect(result.fit).toBe(true);
   for(const el of await card.locator('h3,.poster-meta>span:first-child,.search-version-note').all())expect(await el.evaluate(e=>e.scrollWidth-e.clientWidth)).toBeLessThanOrEqual(1);
   if(touch){expect(result.touchWidth).toBeGreaterThanOrEqual(44);expect(result.touchHeight).toBeGreaterThanOrEqual(44);}
 }
 const fav=original.getByRole('button',{name:/收藏/});await fav.click();await expect(fav).toHaveAttribute('aria-pressed','true');await expect(page).toHaveURL(/#search\//);await fav.click();await expect(fav).toHaveAttribute('aria-pressed','false');
 await original.getByRole('link').click();await expect(page.locator('.detail-content h1')).toHaveText('金刚狼3：殊死一战');
 }finally{await ctx.close();}
});

test('a cold search loads the verified certificate before all sources finish, caches it, and keeps real titles ending in 预告',async({page})=>{
 let details=0;
 await page.route('**/api/catalog/tmdb?kind=lookup*',route=>route.fulfill({json:{items:[{id:'movie:77',title:'死亡预告',year:'2024',type_name:'电影'}]}}));
 await page.route('**/api/catalog/tmdb?kind=detail*',route=>{details++;return route.fulfill({json:{item:{id:'movie:77',title:'死亡预告',year:'2024',certification:{country:'US',label:'R'}}}});});
 await page.goto('/#home');
 const search=async()=>page.evaluate(()=>{
   window.OpenStreamStreamingSearch.runStreamingSearch=async opts=>{const results=['死亡预告','预告犯','死亡预告【预告片】'].map((vod_name,i)=>({vod_name,vod_id:i+1,type_name:'电影',vod_year:'2024',source_code:'qa'}));opts.onUpdate({results});await new Promise(r=>window.finishSourceTest=r);opts.onSourceDone({status:'ready'});return {results};};
   location.hash='search/'+encodeURIComponent('预告');
 });
 await search();const card=page.locator('#live-results article').filter({hasText:'死亡预告'});await expect(card.locator('.film-certification')).toHaveText('R');
 await expect(page.locator('#live-results h3')).toHaveCount(2);await expect(page.locator('#live-results')).not.toContainText('预告片');await expect(page.locator('#live-results article').filter({hasText:'预告犯'}).locator('.film-certification')).toHaveCount(0);
 await expect(page.locator('#search-progress')).toContainText('正在补充');await page.evaluate(()=>window.finishSourceTest());await page.goto('/#home');await page.reload();await search();await expect(card.locator('.film-certification')).toHaveText('R');expect(details).toBe(1);await page.evaluate(()=>window.finishSourceTest());
});

test('exact titles lead, then each group orders newest first throughout streaming, filtering and cached navigation',async({page})=>{
 await page.goto('/#home');await page.evaluate(()=>{
   const hits=[['蜘蛛侠：未知',''],['蜘蛛侠','2002'],['蜘蛛侠：旧作','2017'],['蜘蛛侠：新作','2026'],['蜘蛛侠','2021']].map(([vod_name,vod_year],i)=>({vod_id:i+1,vod_name,vod_year,type_name:'电影',source_code:'qa'}));
   OpenStreamStreamingSearch.runStreamingSearch=async o=>{o.onUpdate({results:hits.slice(0,3)});await new Promise(resolve=>window.finishYearTest=resolve);o.onUpdate({results:hits});o.onSourceDone({status:'ready'});return {results:hits};};
   location.hash='search/'+encodeURIComponent('蜘蛛侠');
 });
 const names=page.locator('#live-results .poster-card:visible h3');await expect(names).toHaveText(['蜘蛛侠','蜘蛛侠：旧作','蜘蛛侠：未知']);
 await page.locator('#live-results .poster-card:visible a').first().focus();await page.evaluate(()=>window.finishYearTest());
 const sorted=['蜘蛛侠','蜘蛛侠','蜘蛛侠：新作','蜘蛛侠：旧作','蜘蛛侠：未知'];await expect(names).toHaveText(sorted);
 await expect(page.locator('#live-results .poster-meta').first()).toContainText('2021');await expect(page.locator('#live-results a:focus')).toContainText('2002');
 await page.locator('[data-search-filter=year]').selectOption('2017');await expect(names).toHaveText(['蜘蛛侠：旧作']);await page.locator('[data-search-filter=year]').selectOption('all');
 await page.evaluate(()=>location.hash='history');await expect(page.locator('#live-results')).toHaveCount(0);await page.goBack();await expect(names).toHaveText(sorted);await expect(page.locator('#live-results .poster-meta').first()).toContainText('2021');
});

test('failed responsive posters fall back once in history without retaining a broken srcset',async({page})=>{
 await seed(page);await page.addInitScript(()=>{const key='openstream_live_filmRecords',f=JSON.parse(localStorage.getItem(key));f[0].art=f[0].cover='https://image.tmdb.org/t/p/w500/failure-fixture.jpg';localStorage.setItem(key,JSON.stringify(f));});
 await page.route('https://image.tmdb.org/**',r=>r.abort());await page.goto('/#history');
 const poster=page.locator('.history-item img').first();await expect(poster).toHaveAttribute('src',/placeholder.svg/);
 expect(await poster.evaluate(n=>n.hasAttribute('srcset'))).toBe(false);
 await expect.poll(()=>poster.evaluate(n=>n.complete&&n.naturalWidth>0)).toBe(true);
});

test('history update stays left of the primary resume action',async({page})=>{
 await seed(page);await page.goto('/#history');const row=page.locator('.history-item').first();
 const update=row.getByRole('link',{name:'有更新',exact:true}),resume=row.getByRole('link',{name:'继续观看',exact:true});await expect(update).toBeVisible();
 expect((await update.boundingBox()).x).toBeLessThan((await resume.boundingBox()).x);
});

test('missing saved posters hydrate once from exact catalogue identity without changing history or remounting cards',async({page})=>{
 await seed(page);let details=0;
 await page.route('**/api/catalog/tmdb?kind=lookup*',route=>{const title=new URL(route.request().url()).searchParams.get('title');return route.fulfill({json:{items:[{id:'tv:222',title,year:'2024',type_name:'电视剧'}]}});});
 await page.route('**/api/catalog/tmdb?kind=detail*',route=>{details++;return route.fulfill({json:{item:{id:'tv:222',title:'继续观看测试长片名用于检查窄屏信息布局',year:'2024',type_name:'电视剧',cover:'https://image.tmdb.org/t/p/w500/recovered.svg'}}});});
 await page.route('https://image.tmdb.org/**/recovered.svg',route=>route.fulfill({contentType:'image/svg+xml',body:'<svg xmlns="http://www.w3.org/2000/svg" width="500" height="750"><rect width="500" height="750" fill="#874a26"/></svg>'}));
 await page.goto('/#history');const first=page.locator('.history-item').first();
 await expect(first.locator('img')).toHaveAttribute('src',/recovered.svg/);await expect.poll(()=>first.locator('img').evaluate(n=>n.complete&&n.naturalWidth>0)).toBe(true);
 const progress=await page.evaluate(()=>localStorage.getItem('openstream_live_historyMetadataV2'));
 await page.evaluate(()=>{window.historyPoster=document.querySelector('.history-item img');window.LiveLibrary.checkUpdates=async f=>f.episodes;});
 await page.clock.install();await page.clock.fastForward(60000);expect(await page.evaluate(()=>window.historyPoster===document.querySelector('.history-item img'))).toBe(true);
 const calls=details;await page.evaluate(()=>location.hash='library');await expect(page.locator('.watchlist-item').first().locator('.poster-art img').last()).toHaveAttribute('src',/recovered.svg/);
 expect(details).toBe(calls);expect(await page.evaluate(()=>localStorage.getItem('openstream_live_historyMetadataV2'))).toBe(progress);
});

for(const width of [1440,390])test('favorites share compact card geometry and history actions do not overlap at '+width,async({page})=>{
 await seed(page);await page.setViewportSize({width,height:900});await page.goto('/#history');
 await page.evaluate(()=>{for(const f of films){f.art='assets/poster-unavailable.svg';f.genre='剧情 / 科幻 / 动作 / 冒险';f.certification={country:'US',label:'R'};}LiveLibrary.checkUpdates=async f=>f.episodes;location.hash='library';});
 const cards=page.locator('.watchlist-grid>.poster-card');await expect(cards).toHaveCount(2);
 for(const c of await cards.all()){const fit=await c.evaluate(n=>{const rect=s=>n.querySelector(s).getBoundingClientRect(),meta=rect('.poster-meta'),fav=rect('.quick-favorite'),title=rect('h3'),progress=rect('.watchlist-detail');return meta.top>=fav.bottom-.5&&title.right<=fav.left+.5&&progress.top>=meta.bottom-.5&&n.scrollWidth<=n.clientWidth+1;});expect(fit).toBe(true);}
 await page.screenshot({path:test.info().outputPath('favorites-'+width+'.png'),fullPage:true});
 await page.evaluate(()=>location.hash='history');const row=page.locator('.history-item').first();
 await expect(row.getByRole('link',{name:'有更新',exact:true})).toBeVisible();
 const actions=await row.locator('a,button').evaluateAll(nodes=>nodes.map(n=>{const r=n.getBoundingClientRect();return {left:r.left,right:r.right,top:r.top,bottom:r.bottom};}));
 for(let i=0;i<actions.length;i++)for(let j=i+1;j<actions.length;j++){const a=actions[i],b=actions[j];expect(a.right<=b.left+.5||b.right<=a.left+.5||a.bottom<=b.top+.5||b.bottom<=a.top+.5).toBe(true);}
 expect(await row.locator('.history-copy').evaluate(n=>n.clientWidth)).toBeGreaterThan(150);expect(await row.evaluate(n=>n.getBoundingClientRect().height)).toBeLessThan(260);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
 await page.screenshot({path:test.info().outputPath('history-'+width+'.png'),fullPage:true});
});

test('paired idle pages do not poll; foreground and navigation trigger one coalesced sync',async({page})=>{
 let pulls=0;await page.addInitScript(()=>localStorage.setItem('openstream_device_sync_v1',JSON.stringify({credential:'a'.repeat(43),enabled:true,approved:true})));
 await page.route('**/api/sync/device',route=>{const data=route.request().postDataJSON();if(data?.action==='pull'){pulls++;return route.fulfill({json:{records:[]}});}return route.fulfill({json:{enabled:true}});});
 await page.clock.install();await page.goto('/#history');await page.clock.fastForward(2000);await expect.poll(()=>pulls).toBe(1);
 await page.clock.fastForward(5*60*1000);expect(pulls).toBe(1);
 await page.evaluate(()=>{save('posterRefresh',{test:Date.now()});save('discovery',{page:1});save('filmRecords',[]);});await page.clock.fastForward(10000);expect(pulls).toBe(1);
 await page.evaluate(()=>{window.dispatchEvent(new Event('focus'));window.dispatchEvent(new Event('focus'));document.dispatchEvent(new Event('visibilitychange'));});await page.clock.fastForward(600);await expect.poll(()=>pulls).toBe(2);
 await page.evaluate(()=>location.hash='library');await page.clock.fastForward(600);await expect.poll(()=>pulls).toBe(3);
 await page.clock.fastForward(5*60*1000);expect(pulls).toBe(3);
});

test('large favorites check only visible titles and serialize requests instead of scanning every saved show',async({page})=>{
 await page.addInitScript(()=>{const p='openstream_live_',f=Array.from({length:100},(_,i)=>({id:'film-lazy'+i,name:'按需追更 '+i,type:'电视剧',episodes:10,art:'assets/placeholder.svg'}));localStorage.setItem(p+'filmRecords',JSON.stringify(f));localStorage.setItem(p+'favorites',JSON.stringify(f.map(f=>f.id)));});
 await page.goto('/#history');await page.evaluate(()=>{window.checkedShows=[];window.checkingShows=0;window.peakShowChecks=0;LiveLibrary.checkUpdates=async f=>{window.checkedShows.push(f.id);window.peakShowChecks=Math.max(window.peakShowChecks,++window.checkingShows);await new Promise(r=>setTimeout(r,10));window.checkingShows--;return 10;};location.hash='library';});
 await expect(page.locator('.watchlist-item')).toHaveCount(100);await expect.poll(()=>page.evaluate(()=>window.checkedShows.length)).toBeGreaterThan(0);await expect.poll(()=>page.evaluate(()=>window.checkingShows)).toBe(0);
 const initial=await page.evaluate(()=>window.checkedShows.length);expect(initial).toBeLessThan(20);
 await page.locator('.watchlist-item').last().scrollIntoViewIfNeeded();await expect.poll(()=>page.evaluate(()=>window.checkedShows.includes('film-lazy99'))).toBe(true);
 expect(await page.evaluate(()=>window.checkedShows.length)).toBeLessThan(40);expect(await page.evaluate(()=>window.peakShowChecks)).toBe(1);
});

async function preloadFixture(page,count=30){
 await page.addInitScript(count=>{
  const p='openstream_live_',records=Array.from({length:count},(_,i)=>({id:'film-preload'+i,name:'预加载影片'+i,type:'电视剧',episodes:10,year:'2024',catalogProvider:'tmdb',catalogId:'tv:'+(9000+i),candidatesComplete:true}));
  localStorage.setItem(p+'filmRecords',JSON.stringify(records));localStorage.setItem(p+'favorites',JSON.stringify(records.map(f=>f.id)));localStorage.setItem(p+'history',JSON.stringify(records.map(f=>f.id)));localStorage.setItem(p+'historyMetadataV2',JSON.stringify(Object.fromEntries(records.map((f,i)=>[f.id,{position:2620,duration:3000,episode:3,season:1,totalEpisodes:9,watchedAt:new Date(Date.now()-(count-i)*60000).toISOString()}]))));localStorage.setItem(p+'muted','true');localStorage.setItem(p+'volume','0');
 },count);
 let details=0,images=0,active=0,peak=0;
 await page.route('**/api/catalog/tmdb?kind=detail*',async route=>{details++;peak=Math.max(peak,++active);const id=new URL(route.request().url()).searchParams.get('id');await new Promise(r=>setTimeout(r,15));active--;await route.fulfill({json:{item:{id,title:'预加载影片',year:'2024',type_name:'电视剧',cover:'https://image.tmdb.org/t/p/w500/prewarm-'+id.replace(':','-')+'.svg'}}});});
 await page.route('https://image.tmdb.org/**/prewarm-*.svg',route=>{images++;return route.fulfill({contentType:'image/svg+xml',body:'<svg xmlns="http://www.w3.org/2000/svg" width="500" height="750"><rect width="500" height="750" fill="#386c78"/></svg>'});});
 return ()=>({details,images,peak});
}
test('home idly preloads only the first saved screens, serially, without rewriting progress or polling',async({page})=>{
 const stats=await preloadFixture(page);let finishTV;
 await page.route('**/api/catalog/tmdb?**',async(route,request)=>{const u=new URL(request.url());if(u.searchParams.get('kind')!=='home')return route.fallback();if(u.searchParams.get('type')==='电视剧')await new Promise(r=>finishTV=r);return route.fulfill({json:{items:[],total:0}});});
 await page.goto('/#home');await expect.poll(()=>!!finishTV).toBe(true);expect(stats().details).toBe(0);const original=await page.evaluate(()=>localStorage.getItem('openstream_live_historyMetadataV2'));finishTV();await expect.poll(()=>stats().images).toBe(14);expect(stats()).toEqual({details:14,images:14,peak:1});
 const ids=await page.evaluate(()=>JSON.parse(localStorage.getItem('openstream_live_filmRecords')).filter(f=>f.cover).map(f=>f.id));expect(ids.sort()).toEqual([...Array.from({length:8},(_,i)=>'film-preload'+i),...Array.from({length:6},(_,i)=>'film-preload'+(24+i))].sort());expect(await page.evaluate(()=>localStorage.getItem('openstream_live_historyMetadataV2'))).toBe(original);await page.clock.install();await page.clock.fastForward(5*60000);expect(stats()).toEqual({details:14,images:14,peak:1});
});
test('prewarmed covers survive route changes and continue sits beside time, with updates on a separate row',async({page,browserName})=>{
 const stats=await preloadFixture(page,2);await page.setViewportSize({width:390,height:844});await page.goto('/#home');await expect.poll(()=>stats().images).toBe(browserName==='webkit'?4:2);await page.waitForLoadState('networkidle');expect(stats().details).toBe(2);await page.evaluate(()=>{LiveLibrary.checkUpdates=async f=>f.episodes;location.hash='library';});
 const first=page.locator('.watchlist-item').first();await expect(first.locator('.watchlist-position')).toContainText('看到 43:40');await expect(first.locator('.watchlist-position a')).toHaveText('继续');await expect(first.locator('.watchlist-actions')).toHaveText('有更新');await expect.poll(()=>first.locator('.poster-art img').last().evaluate(i=>i.complete&&i.naturalWidth>0)).toBe(true);
 const b=await first.evaluate(c=>{const box=s=>{const r=c.querySelector(s).getBoundingClientRect();return {x:r.x,right:r.right,top:r.top,bottom:r.bottom};};return {time:box('.watchlist-position>span'),resume:box('.watchlist-resume'),update:box('.watchlist-actions'),right:c.getBoundingClientRect().right};});expect(b.resume.x).toBeGreaterThanOrEqual(b.time.right);expect(b.resume.top).toBeLessThan(b.time.bottom);expect(b.update.top).toBeGreaterThanOrEqual(b.resume.bottom);expect(b.resume.right).toBeLessThanOrEqual(b.right);
 await page.screenshot({path:test.info().outputPath('inline-continue-390.png'),fullPage:true});await page.setViewportSize({width:1440,height:900});await page.screenshot({path:test.info().outputPath('inline-continue-1440.png'),fullPage:true});await page.evaluate(()=>location.hash='history');await expect.poll(()=>page.locator('.history-item img').first().evaluate(i=>i.complete&&i.naturalWidth>0)).toBe(true);expect(stats().details).toBe(2);await page.setViewportSize({width:390,height:844});await expect.poll(()=>page.locator('.history-item img').evaluateAll(images=>images.every(i=>i.complete&&i.naturalWidth>0))).toBe(true);await page.waitForLoadState('networkidle');const before=stats().images;await page.evaluate(()=>location.hash='home');await expect(page.locator('#hero-slot')).toBeAttached();await page.clock.install();await page.clock.fastForward(10000);expect(stats().details).toBe(2);expect(stats().images).toBe(before);
});
test('home preload cancels queued work on departure and defers entirely on data-saving connections',async({page})=>{
 const stats=await preloadFixture(page);let release;await page.route('**/api/catalog/tmdb?kind=detail*',async route=>{await new Promise(r=>release=r);await route.fallback();});await page.goto('/#home');await expect.poll(()=>!!release).toBe(true);await page.evaluate(()=>location.hash='about');await expect(page.getByRole('heading',{name:'关于 OpenStream'})).toBeVisible();release();await page.clock.install();await page.clock.fastForward(10000);expect(stats().images).toBe(0);expect(stats().details).toBeLessThanOrEqual(1);await page.evaluate(()=>Object.defineProperty(navigator,'connection',{configurable:true,value:{saveData:true,effectiveType:'4g'}}));const before=stats().details;await page.evaluate(()=>location.hash='home');await expect(page.locator('#hero-slot')).toBeAttached();await page.clock.fastForward(10000);expect(stats().details).toBe(before);expect(stats().images).toBe(0);
});
test('inline continue remains reachable in narrow touch, tablet dark and reduced-motion layouts',async({browser})=>{
 const ctx=await browser.newContext({viewport:{width:320,height:844},hasTouch:true,isMobile:true});const page=await ctx.newPage();
 try{
  await preloadFixture(page,2);await page.goto('/#about');await page.evaluate(()=>{LiveLibrary.checkUpdates=async f=>f.episodes;location.hash='library';});
  for(const width of [320,768,1440]){
   await page.setViewportSize({width,height:900});await page.emulateMedia({reducedMotion:'reduce'});await page.evaluate(()=>document.documentElement.dataset.theme='dark');
   const resume=page.locator('.watchlist-resume').first();await expect(resume).toHaveText('继续');await resume.scrollIntoViewIfNeeded();await expect(resume).toBeVisible();const size=await resume.boundingBox();expect(size.width).toBeGreaterThanOrEqual(44);expect(size.height).toBeGreaterThanOrEqual(44);
   expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
   await resume.focus();await expect(resume).toBeFocused();expect(await resume.evaluate(a=>a.tabIndex)).toBe(0);await expect(resume).toHaveAttribute('href','#player/film-preload0');
   const card=page.locator('.watchlist-item').first();expect(await card.evaluate(c=>c.scrollWidth<=c.clientWidth+1)).toBe(true);
  }
 }finally{await ctx.close();}
});
test('failed home metadata preloads back off during immediate navigation and keep history intact',async({page})=>{
 await preloadFixture(page,2);let failed=0;await page.route('**/api/catalog/tmdb?kind=detail*',route=>{failed++;return route.fulfill({status:503,json:{error:'unavailable'}});});
 await page.goto('/#home');await expect.poll(()=>failed).toBe(2);await expect.poll(()=>page.evaluate(()=>Object.keys(JSON.parse(localStorage.getItem('openstream_live_posterRefresh')||'{}')).length)).toBe(2);
 await page.evaluate(()=>location.hash='history');await expect(page.locator('.history-item')).toHaveCount(2);await page.clock.install();await page.clock.fastForward(10000);expect(failed).toBe(2);expect(await page.evaluate(()=>JSON.parse(localStorage.getItem('openstream_live_history')).length)).toBe(2);
});
test('an offline poster retries once on reconnect without replacing the card or polling',async({page})=>{
 const stats=await preloadFixture(page,1);let failures=0;
 await page.route('**/api/catalog/tmdb?kind=detail*',route=>{
  if(!failures++)return route.fulfill({status:503,json:{}});
  return route.fallback();
 });
 await page.goto('/#history');
 await expect.poll(()=>page.evaluate(()=>!!localStorage.getItem('openstream_live_posterRefresh'))).toBe(true);
 await page.evaluate(()=>{window.firstCard=document.querySelector('.history-item');window.dispatchEvent(new Event('online'));});
 await expect.poll(()=>stats().details,{timeout:2500}).toBe(1);
 await expect.poll(()=>page.locator('.history-item img').first().evaluate(i=>i.complete&&i.naturalWidth>0&&i.src.includes('prewarm-'))).toBe(true);
 expect(await page.evaluate(()=>{window.dispatchEvent(new Event('online'));return window.firstCard===document.querySelector('.history-item');})).toBe(true);
 expect(failures).toBe(2);
});
test('updates lead on entry; a caught-up series stays under watching until its finale is confirmed',async({page})=>{
 await seed(page);await page.goto('/#about');
 await page.evaluate(()=>{
  LiveLibrary.checkUpdates=async f=>f.episodes;
  films.reverse();location.hash='library';
 });
 const cards=page.locator('.watchlist-item');
 await expect(cards.first()).toHaveAttribute('data-watchlist-id','film-library1');
 await page.locator('[data-library-category=updates]').click();await expect(cards).toHaveCount(1);
 await page.evaluate(()=>{
  const p=historyMetadata['film-library1'];Object.assign(p,{position:120,episode:5,totalEpisodes:5,completed:true});
 });
 await page.locator('[data-library-category=watching]').click();await expect(cards).toHaveCount(1);
 await expect(cards.first().locator('.watchlist-position')).toContainText('已追平');
 await page.evaluate(()=>Object.assign(films.find(f=>f.id==='film-library1'),{finalEpisodes:5,seriesCheckedAt:Date.now()}));
 await page.locator('[data-library-category=completed]').click();await expect(cards).toHaveCount(2);
 await page.locator('[data-library-category=updates]').click();await expect(cards).toHaveCount(0);
});
test('filtering while the first episode check is in flight never mistakes unknown for no update',async({page})=>{
 await seed(page);await page.goto('/#about');
 await page.evaluate(()=>{
  const f=films.find(f=>f.id==='film-library1');f.episodes=4;
  window.checkCount=0;
  LiveLibrary.checkUpdates=async f=>{window.checkCount++;await new Promise(resolve=>window.releaseUpdate=resolve);f.episodes=6;return 6;};
  location.hash='library';
 });
 await expect.poll(()=>page.evaluate(()=>window.checkCount)).toBe(1);
 await page.locator('[data-library-category=updates]').click();
 await expect(page.locator('#main .empty h2')).toHaveText('还有剧集待检查');
 await page.evaluate(()=>window.releaseUpdate());
 await expect(page.locator('.watchlist-item')).toHaveCount(1);
 await expect(page.locator('.watchlist-actions')).toHaveText('有更新');
 expect(await page.evaluate(()=>window.checkCount)).toBe(1);
});
