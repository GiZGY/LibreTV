(() => {
  if (!window.OPENSTREAM_LIVE) return;
  const data = LiveData;
  const catalogProvider='tmdb';
  const shelfPositions=new Map();
  function restoreShelves(){
    for(const [selector,key] of [['#home-recommendations > .poster-grid','genre:'+homeGenre],['#live-tv > .poster-grid','tv']]){
      const shelf=document.querySelector(selector);if(!shelf)continue;
      shelf.dataset.shelfKey=key;shelf.scrollLeft=shelfPositions.get(key)||0;
    }
  }
  document.addEventListener('scroll',event=>{const shelf=event.target;if(shelf.dataset?.shelfKey)shelfPositions.set(shelf.dataset.shelfKey,shelf.scrollLeft);},true);
  const homeGenreTasks=new Map();
  let homeRouteSignal;
  async function loadHomeGenre(genre){
    const key=new Date().toISOString().slice(0,10)+':'+genre;
    if(!homeGenreTasks.has(key)){
      const signal=homeRouteSignal;
      const task=data.homeShelf('电影',genre,signal)
        .then(result=>({items:signal?.aborted?[]:registerCatalog(result.items)}))
        .finally(()=>{if(homeGenreTasks.get(key)===task)homeGenreTasks.delete(key);});
      homeGenreTasks.set(key,task);
    }
    return homeGenreTasks.get(key);
  }
  function prefetchHomeGenres(signal){
    const connection=navigator.connection;
    if(connection?.saveData||/^(slow-2g|2g)$/.test(connection?.effectiveType||''))return;
    let timer;
    const cancel=()=>clearTimeout(timer);
    const intend=event=>{
      cancel();
      const genre=event.target.closest?.('[data-live-home-genre]')?.dataset.liveHomeGenre;
      if(!genre||genre==='全部'||genre===homeGenre||event.pointerType==='touch')return;
      timer=setTimeout(async()=>{
        if(signal.aborted||document.hidden||genre===homeGenre||!['','#home'].includes(location.hash))return;
        try{await loadHomeGenre(genre);}catch{/* A click can retry a failed prefetch. */}
      },180);
    };
    const tabs=document.querySelector('#main .filter-tabs');
    for(const name of ['pointerover','focusin'])tabs?.addEventListener(name,intend,{signal});
    for(const name of ['pointerout','focusout','click'])tabs?.addEventListener(name,cancel,{signal});
    signal.addEventListener('abort',cancel,{once:true});
  }
  const discoveryLastSuccess=new Map();
  let lastDiscoveryView=null;
  const detailTasks = new Map();
  const candidateSearches = new Map();
  let authenticated = false, generation = 0, request = null;
  let activePlayback = null;
  let continuePlayback = false;
  let homeFilterController = null;
  let homeItems = [];
  const discoveryPageSize=40;
  const savedDiscovery=load('discovery',null);
  if(savedDiscovery){Object.assign(filters,savedDiscovery.filters);discoverPage=Math.max(1,Number(savedDiscovery.page)||1);}
  const savedFilms = load('filmRecords', []);
  films.splice(0, films.length, ...(Array.isArray(savedFilms) ? savedFilms.filter(f => f && /^[a-z0-9][a-z0-9_-]{0,79}$/i.test(f.id)) : []));
  // Missing cached metadata must not delete the underlying collection or history.
  const status = (message, retry = true) => `<div class="empty" role="status"><p>${esc(message)}</p>${retry?'<button class="secondary" data-live-retry>重试</button>':''}</div>`;
  function persist() {
    const currentId=location.hash.split('/')[1];
    const required=new Set([...favorites,...history]),saved=films.filter(f=>required.has(f.id)),cached=films.filter(f=>!required.has(f.id)&&f.id===currentId).slice(-300);
    const keep=[...new Map([...saved,...cached].map(f=>[f.id,f])).values()];
    save('filmRecords', keep.map(({lines, ...film}) => film));
  }
  const savedPosterTasks=new Map(),warmedPosters=new Map();
  const posterTTL=30*60*1000;
  async function resolveSavedPoster(f,signal,failed=false){
    const missing=!data.safeURL(f.cover)&&(!f.art||/assets\/(placeholder|poster-unavailable)\.svg$/.test(f.art));
    if(!missing&&!failed)return;
    const pending=savedPosterTasks.get(f.id);
    if(pending&&!pending.signal.aborted)return pending.promise;
    const stamp=load('posterRefresh',{})[f.id];
    if(Date.now()-(stamp?.at||Number(stamp)||0)<(stamp?.kind==='error'?30000:posterTTL))return;
    const task={signal};
    task.promise=(async()=>{
      let kind='missing';
      try{
        const match=f.catalogProvider==='tmdb'&&f.catalogId?{id:f.catalogId}:await data.lookupTMDB(f,signal);
        const item=match?(match.cover?match:await data.detailTMDB(match.id,signal)):null;
        if(signal.aborted)return;
        if(item&&data.safeURL(item.cover)){kind='found';f.cover=data.safeURL(item.cover);f.art=data.image(f.cover);f.catalogProvider='tmdb';f.catalogId=match.id;persist();}
      }catch(error){if(signal.aborted)return;if(error.status!==404)kind='error';}
      if(!signal.aborted){const latest=load('posterRefresh',{});latest[f.id]={at:Date.now(),kind};save('posterRefresh',latest);}
    })().finally(()=>{if(savedPosterTasks.get(f.id)===task)savedPosterTasks.delete(f.id);});
    savedPosterTasks.set(f.id,task);return task.promise;
  }
  function hydrateSavedPosters(signal){
    const hosts=[...document.querySelectorAll('.watchlist-item,.history-item')];
    let queue=Promise.resolve();
    const observer=new IntersectionObserver(entries=>{
      for(const entry of entries){if(!entry.isIntersecting)continue;observer.unobserve(entry.target);
        queue=queue.then(async()=>{
          if(signal.aborted||!entry.target.isConnected)return;
          const node=entry.target,id=node.dataset.watchlistId||node.querySelector('[data-action="resume-history"]')?.dataset.id,f=films.find(f=>f.id===id);
          if(!f)return;
          const images=[...node.querySelectorAll('img')],before=img(f);
          await resolveSavedPoster(f,signal,images.some(image=>image.dataset.fallback==='true'));
          if(signal.aborted||!node.isConnected||before===img(f))return;
          const template=document.createElement('template');template.innerHTML='<img '+posterAttributes(f,node.classList.contains('history-item')?'80px':undefined)+'>';
          for(const image of images){image.removeAttribute('srcset');image.removeAttribute('sizes');delete image.dataset.fallback;for(const {name,value} of template.content.firstElementChild.attributes)image.setAttribute(name,value);}
        });
      }
    },{rootMargin:'200px'});
    for(const host of hosts)observer.observe(host);
    window.addEventListener('online',()=>{
      const stamps=load('posterRefresh',{});
      let changed=false;
      for(const host of hosts){
        const id=host.dataset.watchlistId||host.querySelector('[data-action="resume-history"]')?.dataset.id;
        if(stamps[id]?.kind!=='error'||!host.isConnected)continue;
        delete stamps[id];changed=true;observer.observe(host);
      }
      if(changed)save('posterRefresh',stamps);
    },{once:true,signal});
    const onError=event=>{const host=event.target.closest?.('.watchlist-item,.history-item');if(host)observer.observe(host);};
    document.addEventListener('error',onError,true);
    signal.addEventListener('abort',()=>{observer.disconnect();document.removeEventListener('error',onError,true);},{once:true});
  }
  async function warmSavedPoster(f,sizes,signal){
    if(!data.safeURL(img(f)))return;
    const key=img(f)+'|'+sizes+'|'+innerWidth+'|'+devicePixelRatio;
    if(Date.now()-(warmedPosters.get(key)||0)<posterTTL)return;
    // Use the same responsive candidate as the destination; do not fetch a second full-size cover.
    const template=document.createElement('template');template.innerHTML='<img '+posterAttributes(f,sizes)+'>';
    const image=new Image();image.decoding='async';image.fetchPriority='low';image.referrerPolicy='no-referrer';
    const loaded=await new Promise(resolve=>{
      const finish=event=>{clearTimeout(timer);signal.removeEventListener('abort',abort);image.onload=image.onerror=null;resolve(event?.type==='load');};
      const abort=()=>{finish();image.removeAttribute('srcset');image.removeAttribute('src');};
      const timer=setTimeout(abort,8000);
      image.onload=image.onerror=finish;signal.addEventListener('abort',abort,{once:true});
      if(signal.aborted){abort();return;}
      if(template.content.firstElementChild.hasAttribute('sizes'))image.sizes=template.content.firstElementChild.getAttribute('sizes');
      if(template.content.firstElementChild.hasAttribute('srcset'))image.srcset=template.content.firstElementChild.getAttribute('srcset');
      image.src=template.content.firstElementChild.getAttribute('src');
    });
    if(loaded&&!signal.aborted){warmedPosters.set(key,Date.now());while(warmedPosters.size>48)warmedPosters.delete(warmedPosters.keys().next().value);}
  }
  function prewarmSavedPosters(signal){
    const connection=navigator.connection;
    if(connection?.saveData||/^(slow-2g|2g)$/.test(connection?.effectiveType||''))return;
    const run=async()=>{
      const recent=history.filter(id=>historyMetadata[id]).sort((a,b)=>Date.parse(historyMetadata[b].watchedAt||0)-Date.parse(historyMetadata[a].watchedAt||0)).slice(0,6);
      const first=[];
      if(favorites.size)for(const f of films){
        if(favorites.has(f.id)&&data.allowed(f))first.push(f.id);
        if(first.length===8)break;
      }
      const jobs=new Map();for(const id of [...recent,...first]){const sizes=[];if(recent.includes(id))sizes.push('80px');if(first.includes(id))sizes.push('(max-width:700px) 44vw, 220px');jobs.set(id,sizes);}
      for(const [id,sizes]of jobs){
        if(signal.aborted||document.hidden||!['','#home'].includes(location.hash))return;
        const f=films.find(f=>f.id===id);if(!f||!data.allowed(f))continue;
        // On home, don't send the title of an unidentified private record as a search.
        if(f.catalogProvider==='tmdb'&&f.catalogId)await resolveSavedPoster(f,signal);
        for(const size of sizes){if(signal.aborted||document.hidden)return;await warmSavedPoster(f,size,signal);}
      }
    };
    const idle=!!window.requestIdleCallback,handle=idle?requestIdleCallback(()=>void run(),{timeout:2000}):setTimeout(()=>void run(),250);
    signal.addEventListener('abort',()=>{if(idle)cancelIdleCallback(handle);else clearTimeout(handle);},{once:true});
  }
  function identity(value) {
    let hash = 2166136261;
    for (const c of value) hash = Math.imul(hash ^ c.charCodeAt(0), 16777619);
    return 'film-' + (hash >>> 0).toString(36);
  }
  const catalogIdentity=/^(movie|tv):[1-9]\d{0,9}$/;
  function publicKey(f){
    if(f.catalogProvider==='tmdb'&&catalogIdentity.test(f.catalogId)&&identity('tmdb:'+f.catalogId)===f.id)return f.catalogId;
    // A source result may describe a particular season or cut. Never replace it by the parent series.
    const title=f.linkTitle||f.name;
    if(!/^film-[a-z0-9]+$/.test(f.id)||!title||title.length>120||/[<>\u0000-\u001f]|:\/\/|https?:/i.test(title))return '';
    if(typeof title!=='string'||typeof title.isWellFormed==='function'&&!title.isWellFormed())return '';
    return 'work/'+encodeURIComponent(title)+'/'+(String(f.year||'').match(/^\d{4}$/)?.[0]||'-');
  }
  function detailLink(f){
    const key=publicKey(f);
    return '#detail/'+f.id+(key?'/'+key:'');
  }
  window.LiveDetails={link:detailLink,portable:f=>!!publicKey(f)};
  async function restoreDetail(id,key,signal){
    if(!/^film-[a-z0-9]+$/.test(id)||key.length>1500)return;
    if(catalogIdentity.test(key)){
      if(id!==identity('tmdb:'+key))return;
      const item=await data.detailTMDB(key,signal);
      if(signal.aborted||item.id!==key||item.provider!=='tmdb'||!data.allowed(item))return;
      const film=register(item,true);
      film.type=key.startsWith('tv:')?'电视剧':item.genres?.includes('纪录片')?'纪录片':'电影';
      return film;
    }
    const work=/^work\/([^/]+)\/(-|\d{4})$/.exec(key);
    if(!work)return;
    let title;
    try{title=decodeURIComponent(work[1]);}catch{return;}
    if(publicKey({id,name:title,year:work[2]})!==key)return;
    const {results}=await searchFilms(title,signal);
    if(signal.aborted)return;
    const matches=results.filter(item=>data.text(item.vod_name)===title&&(work[2]==='-'||String(item.vod_year)===work[2])&&identity(OpenStreamResultAggregator.getResultKey(item))===id);
    if(matches.length===1)return register(matches[0],false,id);
  }
  function registerCatalog(items,prepare){
    const byId=items.length>1?indexFilms():null;
    return items.map(item=>{
      const film=register(item,true,null,byId);
      prepare?.(film);
      return film;
    });
  }
  function register(item, douban = false, stableId = null, byId = null) {
    const name = data.text(item.vod_name || item.title);
    let id = douban ? identity((item.provider||'douban')+':' + item.id) : identity(OpenStreamResultAggregator.getResultKey?.(item) || name + '|' + item.vod_year + '|' + item.type_name);
    if(!douban&&OpenStreamResultAggregator.getVersion?.(item)){const legacyId=identity(OpenStreamResultAggregator.getLegacyResultKey(item)),legacy=films.find(f=>f.id===legacyId);if(legacy&&legacy.name===name&&OpenStreamResultAggregator.getVersion({vod_name:legacy.name})===OpenStreamResultAggregator.getVersion(item))id=legacyId;}
    if(item.work_key&&!films.some(f=>f.id===id)){
      // Keep a saved card's history when its former language group joins the work.
      const saved=films.find(f=>(favorites.has(f.id)||history.includes(f.id))&&f.name===name&&String(f.year)===String(item.vod_year)&&f.candidates?.some(c=>item.source_lines?.some(l=>l.source_code===c.source_code&&String(l.vod_id)===String(c.vod_id))));
      if(saved)id=saved.id;
    }
    if(stableId)id=stableId;
    const old=byId?byId.get(id):films.find(f=>f.id===id),cover=data.safeURL(item.cover||item.vod_pic);
    const film = Object.assign(old || {}, {
      id, name, certification:item.certification||old?.certification, ratingSource:item.rating_source||old?.ratingSource||'', catalogProvider:item.provider||old?.catalogProvider||'', catalogId:douban?String(item.id):old?.catalogId, en: item.original_title||old?.en||'',
      ...FilmMetadata.merge(item,old), scoreConflict:!!item.score_conflict, rating: String(item.rate || (old?.ratingSource==='TMDB'?old.rating:'') || (item.score_conflict?'':item.vod_douban_score) || ''),
      type: /剧|连续/.test(item.type_name)?'电视剧':/动漫/.test(item.type_name)?'动漫':/综艺/.test(item.type_name)?'综艺':'电影',
      director: data.text(item.vod_director) || old?.director || '暂无资料', cast: data.text(item.vod_actor) || old?.cast || '暂无资料',
      description: data.text(item.vod_content) || old?.description || '暂无简介', length: data.text(item.vod_remarks) || old?.length || '',
      cover: cover||old?.cover,
      art: cover?data.image(cover):old?.art||data.image(old?.cover), seasons: 1, episodes: old?.episodes || 1,
      candidates: item.source_lines || old?.candidates || (item.source_code?[item]:[]), douban
    });
    if(!douban)film.linkTitle=name;
    if(item.vod_sub)film.aliases=data.text(item.vod_sub).slice(0,400);
    if(!old){films.push(film);byId?.set(id,film);}
    return film;
  }
  function migrateHistory() {
    if(load('legacyHistoryMigrated',false))return;
    try{
      const previous=JSON.parse(localStorage.getItem('viewingHistory')||'[]');
      if(!Array.isArray(previous))return;
      for(const record of previous.slice(0,200)){
        if(!record?.title)continue;
        const source=API_SITES[record.sourceCode];
        if(source?.adult)continue;
        const f=register({vod_name:record.title,vod_id:record.vod_id,source_code:source?record.sourceCode:undefined,source_name:record.sourceName});
        f.episodes=Math.max(1,Array.isArray(record.episodes)?record.episodes.length:1);
        const timestamp=Number(record.timestamp);
        if(!historyMetadata[f.id])historyMetadata[f.id]={watchedAt:new Date(Number.isFinite(timestamp)&&timestamp>0?timestamp:Date.now()).toISOString(),position:Math.max(0,Number(record.playbackPosition)||0),duration:Math.max(0,Number(record.duration)||0),episode:Math.max(1,(Number(record.episodeIndex)||0)+1),season:1,source:record.sourceCode};
        if(!history.includes(f.id))history.push(f.id);
      }
      save('history',history);save('historyMetadataV2',historyMetadata);persist();
      save('legacyHistoryMigrated',true);
    }catch{}
  }
  function shell(page) {
    document.querySelectorAll('[data-nav]').forEach(el=>el.classList.toggle('active',el.dataset.nav===page));
    document.title='OpenStream';
  }
  function showSources() {
    const sources=data.sources();
    document.querySelector('#source-count').textContent=sources.length+' 个';
    document.querySelector('.settings-sources ul').innerHTML=sources.map(key=>`<li><span>${esc(API_SITES[key].name)}</span><small>自动优选</small></li>`).join('');
  }
  for(const button of document.querySelectorAll('[data-action="settings"]'))button.addEventListener('click',showSources);
  function recoverLegacyAvailability() {
    if(load('availabilityRecoveryV1',false))return;
    // Older clients could persist failed access as a negative search result.
    save('missingSources',{});
    save('sourceRetryDays',{});
    save('availabilityRecoveryV1',true);
  }
  async function authorize() {
    await window.HumanAccess?.ensure();
    const session = await data.json('/api/auth/status');
    authenticated = session.authenticated;
    if (authenticated) { ProxyAuth.setSession(session); recoverLegacyAvailability(); return true; }
    $('#main').innerHTML = session.configured
      ? '<section class="empty"><h1>欢迎回来</h1><form id="live-login"><label for="instance-password">访问密码</label><input id="instance-password" name="password" type="password" autocomplete="current-password" required><button class="primary" type="submit">进入</button><p role="alert" id="login-error"></p></form></section>'
      : status('当前站点暂未完成访问配置，请联系管理员。');
    return false;
  }
  const preference=$('#local-recommendations');
  if(preference){
    preference.checked=load('localRecommendations',false);
    preference.addEventListener('change',()=>save('localRecommendations',preference.checked));
  }
  function localRanking(items){
    if(!preference?.checked||!history.length)return items;
    const weights=new Map(),byId=new Map(films.map(f=>[f.id,f]));
    for(const id of history.slice(0,20)){
      const r=historyMetadata[id],film=byId.get(id);
      if(!r||!film||!(r.position>=60||r.completed))continue;
      for(const genre of Array.isArray(film.genres)?film.genres:[])weights.set(genre,Math.min(3,1+(weights.get(genre)||0)));
    }
    if(!weights.size)return items;
    // Boost only within a small daily band, never remove a title from the pool.
    const score=f=>(Array.isArray(f.genres)?f.genres:[]).reduce((sum,genre)=>sum+(weights.get(genre)||0),0);
    return items.map((film,i)=>({film,i,score:score(film)}))
      .sort((a,b)=>Math.floor(a.i/6)-Math.floor(b.i/6)||b.score-a.score||a.i-b.i).map(x=>x.film);
  }
  const featuredFilms=()=>homeItems.filter(f=>Number(f.rating)>=7).slice(0,8);
  const homeRecommendations=()=>{const ids=new Set(featuredFilms().map(f=>f.id));return homeItems.filter(f=>Number(f.rating)>=6.5&&!ids.has(f.id)).slice(0,20);};
  async function fetchHome(signal, token) {
    homeItems=[];homeGenreTasks.clear();homeRouteSignal=signal;
    const current=()=>token===generation&&!signal.aborted;
    $('#main').innerHTML=`<div id="hero-slot"></div><div class="section-head"><h2>推荐影片</h2><a class="text-button" href="#discover">发现更多 ${icon('arrow')}</a></div><div class="filter-tabs" hidden>${['全部','科幻','悬疑','剧情','历史'].map(genre=>`<button class="chip ${homeGenre===genre?'selected':''}" data-live-home-genre="${genre}" aria-pressed="${homeGenre===genre}">${genre}</button>`).join('')}</div><div id="home-recommendations">${status('正在加载影片…',false)}</div><div class="section-head"><h2>热门剧集</h2></div><div id="live-tv">${status('正在加载剧集…',false)}</div>`;
    const movies=async()=>{
      try{
        const {items:list}=await data.homeShelf('电影','全部',signal);
        if(!current())return;
        homeItems=localRanking(registerCatalog(list));
        const featured=featuredFilms(),rest=homeRecommendations();
        $('#hero-slot').innerHTML=heroMarkup(featured);
        setupHeroRibbon();
        $('#main .filter-tabs').hidden=false;
        prefetchHomeGenres(signal);
        if(homeGenre==='全部')$('#home-recommendations').innerHTML=grid(rest);
        else await updateHomeGenre(homeGenre);
        if(current())restoreShelves();
      }catch(error){if(current())$('#home-recommendations').innerHTML=status(error.message);}
    };
    const series=async()=>{
      try{
        const {items:tv}=await data.homeShelf('电视剧','全部',signal);
        if(!current())return;
        $('#live-tv').innerHTML=grid(localRanking(registerCatalog(tv,f=>{f.type='电视剧';})));
        restoreShelves();
      }catch(error){if(current())$('#live-tv').innerHTML=status(error.message);}
    };
    let warmed=false;
    const warm=()=>{if(current()&&!warmed){warmed=true;prewarmSavedPosters(signal);}};
    const fallback=setTimeout(warm,2000);
    signal.addEventListener('abort',()=>clearTimeout(fallback),{once:true});
    await Promise.all([movies(),series()]);
    clearTimeout(fallback);warm();
  }
  async function updateHomeGenre(genre) {
    const priorGenre=homeGenre,oldShelf=document.querySelector('#home-recommendations > .poster-grid');
    if(oldShelf?.dataset.shelfKey)shelfPositions.set(oldShelf.dataset.shelfKey,oldShelf.scrollLeft);
    homeGenre=genre;homeFilterController?.abort();homeFilterController=new AbortController();
    const {signal}=homeFilterController,container=$('#home-recommendations');
    document.querySelectorAll('[data-live-home-genre]').forEach(button=>{const selected=button.dataset.liveHomeGenre===genre;button.classList.toggle('selected',selected);button.setAttribute('aria-pressed',String(selected));});
    if(genre==='全部'){container.removeAttribute('aria-busy');container.innerHTML=grid(homeRecommendations());restoreShelves();return;}
    try{
      container.setAttribute('aria-busy','true');
      const entry=await loadHomeGenre(genre);
      if(signal.aborted||!container.isConnected)return;
      const featured=new Set(featuredFilms().map(f=>f.id));
      container.innerHTML=grid(entry.items.filter(f=>Number(f.rating)>=6.5&&!featured.has(f.id)).slice(0,20));
    }catch(error){if(!signal.aborted&&container.isConnected){homeGenre=priorGenre;document.querySelectorAll('[data-live-home-genre]').forEach(button=>{const selected=button.dataset.liveHomeGenre===homeGenre;button.classList.toggle('selected',selected);button.setAttribute('aria-pressed',String(selected));});toast('暂时无法加载，已保留原内容');}}
    finally{if(!signal.aborted&&container.isConnected){container.removeAttribute('aria-busy');restoreShelves();}}
  }
  let episodesReady=filters.sort==='最近更新';
  const isTvFilter=()=>!['电影','纪录片'].includes(filters.type);
  function sortControls(){
    const sorts=['精选','最新上映','评分最高'];
    if(episodesReady&&isTvFilter())sorts.splice(2,0,'最近更新');
    return chips(sorts,filters.sort,'sort','',{'精选':'热门优先','评分最高':'高分佳作'});
  }
  function discoveryControls() {
    const currentYear=new Date().getFullYear();
    const years=['全部',...Array.from({length:Math.max(0,currentYear-1990+1)},(_,i)=>String(currentYear-i))];
    return `<div class="discovery-heading"><h1>探索影片</h1><button class="text-button" data-action="reset">重置筛选</button></div><div class="discovery-filters">${filterStrip('分类','type',['电影','电视剧','动漫','综艺','纪录片'])}${filterStrip('题材','genre',!['电影','纪录片'].includes(filters.type)?['全部','剧情','喜剧','悬疑','犯罪','动画','家庭']:['全部','剧情','爱情','喜剧','动作','科幻','悬疑','惊悚','犯罪','冒险','动画','战争','历史','奇幻','家庭'])}${filterStrip('地区','region',['全部','中国大陆','中国香港','中国台湾','美国','英国','法国','德国','日本','韩国','印度','泰国'])}${filterStrip('年份','year',years)}</div><div class="results-head"><span id="discovery-count"></span><div class="sort-options">${sortControls()}</div></div><div id="discovery-cards">${status('正在寻找影片…',false)}</div><div class="pagination"><button data-live-page="-1" ${discoverPage===1?'disabled':''}>上一页</button><span>第 ${discoverPage} 页</span><button data-live-page="1" disabled>下一页</button></div>`;
  }
  function showDiscoveryControls(){
    $('#main').innerHTML=discoveryControls();
    // Move the strip, not the viewport or keyboard focus, when restoring a saved choice.
    const strips=document.querySelectorAll('[data-strip]');
    for(const strip of strips){
      const active=strip.querySelector('[aria-pressed="true"]');if(!active)continue;
      strip.scrollLeft=filterScroll[strip.dataset.strip]||0;
      const item=active.getBoundingClientRect(),bounds=strip.getBoundingClientRect();
      if(item.left<bounds.left)strip.scrollLeft+=item.left-bounds.left;
      else if(item.right>bounds.right)strip.scrollLeft+=item.right-bounds.right;
    }
    observeFilterStrips(strips);
  }
  async function fetchDiscovery(signal,token) {
    if(filters.sort==='最近更新'&&!isTvFilter())filters.sort='精选';
    if(!['电影','纪录片'].includes(filters.type)&&!['全部','剧情','喜剧','悬疑','犯罪','动画','家庭'].includes(filters.genre))filters.genre='全部';
    save('discovery',{filters,page:discoverPage});
    const condition=JSON.stringify([catalogProvider,filters]),page=discoverPage;
    // An older page is useful during pagination, never as the result of different filters.
    const retained=lastDiscoveryView?.condition===condition?lastDiscoveryView:null;
    showDiscoveryControls();
    if(retained){$('#discovery-cards').innerHTML=retained.markup;$('#discovery-cards').setAttribute('aria-busy','true');$('#discovery-count').textContent='正在更新影片…';}
    document.querySelectorAll('[data-live-page]').forEach(button=>button.disabled=true);
    try{
      const result=await data.discoverTMDB({...filters,page,signal,pageSize:discoveryPageSize});
      if(token!==generation||signal.aborted)return;
      if(episodesReady!==(result.coverage?.episodesReady===true)){
        episodesReady=result.coverage?.episodesReady===true;
        if(isTvFilter())$('.sort-options').innerHTML=sortControls();
      }
      if(!result.rawCount&&page>1){const previous=discoveryLastSuccess.get(condition);discoverPage=previous&&previous<page?previous:1;await fetchDiscovery(signal,token);return;}
      if(result.rawCount)discoveryLastSuccess.set(condition,page);
      const discovered=registerCatalog(result.items,film=>{
        film.type=filters.type;
        if(!film.year&&filters.year!=='全部')film.year=filters.year;
        if(!film.genre&&filters.genre!=='全部'){film.genre=filters.genre;film.genres=[filters.genre];}
      });
      $('#discovery-cards').removeAttribute('aria-busy');document.querySelector('[data-live-page="-1"]').disabled=page===1;
      const markup=discovered.length?grid(discovered):status(result.rawCount?'本页影片已被内容过滤，可继续浏览下一页。':'没有找到符合条件的影片，试试其他年份或题材。',false);
      if(!retained||retained.markup!==markup){
        const host=$('#discovery-cards'),y=window.scrollY;
        // WebKit may clamp scroll when a populated list is transiently empty.
        if(retained)host.style.minHeight=host.offsetHeight+'px';
        host.innerHTML=markup;host.style.minHeight='';
        if(retained&&window.scrollY!==y)window.scrollTo(0,y);
      }
      $('#discovery-count').textContent=(result.indexed?'共 '+result.total+' 部影片':'本页 '+discovered.length+' 部影片')+(result.stale?' · 已显示上次更新的内容':'');
      lastDiscoveryView={condition,page,markup,count:discovered.length,hasNext:result.hasNext,totalPages:result.totalPages};
      const end=result.totalPages;
      const pagination=document.querySelector('.pagination');
      pagination.querySelector('span').textContent=end?'第 '+page+' / '+end+' 页':'第 '+page+' 页';
      document.querySelector('[data-live-page="1"]').disabled=!result.hasNext||(end&&page>=end);
    }catch(error){
      if(token!==generation||signal.aborted)return;
      if(filters.sort==='最近更新'&&[400,409].includes(error.status)){
        episodesReady=false;filters.sort='精选';discoverPage=1;return fetchDiscovery(signal,token);
      }
      if(error.status===404&&page>1){discoverPage=1;return fetchDiscovery(signal,token);}
      const previous=retained;
      if(previous){
        discoverPage=previous.page;
        save('discovery',{filters,page:discoverPage});
        $('#discovery-cards').removeAttribute('aria-busy');
        $('#discovery-count').textContent='本页 '+previous.count+' 部影片 · 暂未加载新页，已保留当前内容';
        document.querySelector('.pagination span').textContent=previous.totalPages?'第 '+previous.page+' / '+previous.totalPages+' 页':'第 '+previous.page+' 页';
        document.querySelector('[data-live-page="-1"]').disabled=previous.page===1;
        document.querySelector('[data-live-page="1"]').disabled=!previous.hasNext;
        toast(error.message);
      }else{$('#discovery-count').textContent='';$('#discovery-cards').innerHTML=status(error.message||'影片暂时未加载');}
    }
  }
  async function searchFilms(query,signal,onUpdate) {
    await window.HumanAccess?.ensure();
    if(signal?.aborted)throw signal.reason;
    window.OpenStreamSourceHealth?.recoverSearchFailures(data.sources());
    const statuses=[],matches=data.titleMatcher(query);
    const accepted=items=>items.filter(data.allowed).filter(matches);
    const result=await OpenStreamStreamingSearch.runStreamingSearch({sources:data.sources(),query,filters:{},signal,
      onSourceDone: result=>statuses.push(result.status),
      onUpdate: payload=>onUpdate?.(accepted(payload.results)),
      onDone: payload=>onUpdate?.(accepted(payload.results))});
    return {...result,results:accepted(result.results),statuses};
  }
  const recentSearchViews=new Map(),searchConditions=new Map();
  async function fetchSearch(query,signal,token) {
    $('#main').innerHTML=`<div class="page-title"><h1>搜索结果</h1><p id="search-progress">正在搜索“${esc(query)}”…</p></div><div class="search-result-filters"><label>类型<select data-search-filter="type"><option value="all">全部类型</option><option>电影</option><option>电视剧</option><option>动漫</option><option>综艺</option></select></label><label>年份<select data-search-filter="year"><option value="all">全部年份</option></select></label><label>季<select data-search-filter="season"><option value="all">全部季</option></select></label></div><div id="live-results" class="poster-grid"></div><p id="search-empty" class="search-empty" hidden>没有符合筛选条件的影片</p>`;
    const host=$('#live-results'),itemsById=new Map(),nodes=new Map(),filters={type:'all',year:'all',season:'all',...searchConditions.get(query)};
    await window.OpenStreamFeatures?.ensure('titles').catch(()=>{});
    if(signal.aborted||token!==generation)return;
    const watchCertificate=window.OpenStreamSearchCertificates.watch(host,signal);
    const applyFilters=()=>{let visible=0;for(const[id,f]of itemsById){const show=(filters.type==='all'||f.type===filters.type)&&(filters.year==='all'||String(f.year)===filters.year)&&(filters.season==='all'||String(f.searchSeason||'unknown')===filters.season);nodes.get(id).hidden=!show;if(show)visible++;}$('#search-empty').hidden=visible>0||!itemsById.size;};
    const updateOptions=()=>{for(const[key,values]of [['year',[...new Set([...itemsById.values()].map(f=>f.year).filter(Boolean))].sort((a,b)=>Number(b)-Number(a))],['season',[...new Set([...itemsById.values()].map(f=>f.searchSeason||'unknown'))].sort((a,b)=>Number(a)-Number(b))]]){const select=document.querySelector(`[data-search-filter="${key}"]`);for(const value of values)if(![...select.options].some(option=>option.value===String(value))){const option=document.createElement('option');option.value=value;option.textContent=key==='season'?(value==='unknown'?'季号未标注':'第 '+value+' 季'):value;select.append(option);}select.value=filters[key];}};
    let rankedTitle=query;
    const addFilms=(items,raw=true)=>{
      const specificity=item=>Number(!!item.vod_year)+Number(!!item.vod_director)+Number(!!OpenStreamResultAggregator.getSeason?.(item));
      const ordered=items.slice().sort((a,b)=>Number((b.vod_name||b.name)===query)-Number((a.vod_name||a.name)===query)||specificity(b)-specificity(a)),visible=new Set(),claimed=new Set();
      for(const item of ordered){
        let stableId=null;const sources=raw?(item.source_lines||[item]).map(line=>line.source_code+':'+line.vod_id):[],year=String(item.vod_year||''),season=raw?OpenStreamResultAggregator.getSeason?.(item)||'':'',version=raw?item.work_key||OpenStreamResultAggregator.getVersion?.(item)||'':'';
        if(raw){const matches=[...itemsById.values()].filter(f=>!claimed.has(f.id)&&f.searchSources?.some(key=>sources.includes(key))&&(!year||!f.year||String(f.year)===year)&&(!season||!f.searchSeason||f.searchSeason===season)&&f.searchVersion===version);if(matches.length===1)stableId=matches[0].id;}
        const f=raw?register(item,false,stableId):item;claimed.add(f.id);visible.add(f.id);if(raw){f.searchSources=sources;f.searchSeason=season;f.searchVersion=version;f.searchVersionLabel=OpenStreamResultAggregator.getVersionLabel?.(item)||'';f.sourceCount=item.source_count||item.source_lines?.length||1;}if(!f.certification)f.certification=window.OpenStreamSearchCertificates.peek(f);itemsById.set(f.id,f);
        let node=nodes.get(f.id);if(!node){const template=document.createElement('template');template.innerHTML=card(f);node=template.content.firstElementChild;if(!node){itemsById.delete(f.id);visible.delete(f.id);continue;}node.dataset.film=f.id;const badge=document.createElement('p');badge.className='search-version-note';badge.textContent=[f.searchSeason?'第 '+f.searchSeason+' 季':'',f.searchVersionLabel||'',f.sourceCount+' 个来源'].filter(Boolean).join(' · ');node.querySelector('a').append(badge);nodes.set(f.id,node);host.append(node);}else{const meta=node.querySelector('.poster-meta'),html=posterMeta(f);if(node._posterMeta!==html){meta.innerHTML=html;node._posterMeta=html;}const badge=node.querySelector('.search-version-note');if(badge)badge.textContent=[f.searchSeason?'第 '+f.searchSeason+' 季':'',f.searchVersionLabel||'',f.sourceCount+' 个来源'].filter(Boolean).join(' · ');}
        node.querySelector('a[href^="#detail/"]')?.setAttribute('href',detailLink(f));
        // A later source can supply the real cover while this card stays mounted.
        if(node._posterArt==='assets/poster-unavailable.svg'&&node._posterArt!==img(f)){
          const template=document.createElement('template');template.innerHTML='<img '+posterAttributes(f)+'>';
          for(const image of node.querySelectorAll('.poster-art img'))for(const {name,value} of template.content.firstElementChild.attributes)image.setAttribute(name,value);
        }
        node._posterArt=img(f);watchCertificate(node,f);}
      // Keep the focused link mounted even when an exact title arrives after partial matches.
      const focused=document.activeElement?.closest('[data-film]'),rank=data.compareTitles(rankedTitle);
      let next=null;
      for(const id of [...visible].sort((a,b)=>rank(itemsById.get(a),itemsById.get(b))).reverse()){
        const node=nodes.get(id);if(!node)continue;
        if(node!==focused&&node.nextElementSibling!==next)host.insertBefore(node,next);
        next=node;
      }
      for(const[id,node]of nodes)if(!visible.has(id)){if(node.contains(document.activeElement)){node.setAttribute('aria-busy','true');node.addEventListener('focusout',()=>{if(!node.contains(document.activeElement)&&!itemsById.has(id)){node.remove();nodes.delete(id);}},{once:true});}else{node.remove();nodes.delete(id);}itemsById.delete(id);}
      updateOptions();applyFilters();
    };
    document.querySelectorAll('[data-search-filter]').forEach(select=>select.addEventListener('change',()=>{filters[select.dataset.searchFilter]=select.value;searchConditions.set(query,{...filters});if(searchConditions.size>8)searchConditions.delete(searchConditions.keys().next().value);applyFilters();}));
    const typeSelect=document.querySelector('[data-search-filter="type"]');typeSelect.value=filters.type;
    const cacheKey=JSON.stringify([query,data.sources()]),cached=recentSearchViews.get(cacheKey);
    if(cached&&Date.now()-cached.time<300000){
      const byId=indexFilms();
      rankedTitle=cached.title;addFilms(cached.ids.map(id=>byId.get(id)).filter(Boolean),false);
      $('#search-progress').textContent='“'+query+'” · '+cached.ids.length+' 部影片';return;
    }
    const resolved=await data.resolveSearchTitle(query,films,signal);
    if(signal.aborted||token!==generation)return;
    rankedTitle=resolved;
    const result=await searchFilms(resolved,signal,items=>{if(token!==generation)return;addFilms(items);$('#search-progress').textContent=`“${query}” · ${itemsById.size} 部影片，正在补充线路…`;});
    if(token!==generation)return;
    const accepted=result.results.filter(data.allowed);addFilms(accepted);const count=itemsById.size;
    if(count){recentSearchViews.set(cacheKey,{time:Date.now(),title:resolved,ids:[...itemsById.keys()]});if(recentSearchViews.size>8)recentSearchViews.delete(recentSearchViews.keys().next().value);}
    const partial=result.statuses.some(value=>!['ready','success','no_result','skipped'].includes(value));
    $('#search-progress').textContent=`“${query}” · ${count} 部影片${partial?' · 部分来源暂未响应':''}`;
    if(!count){host.classList.remove('poster-grid');host.innerHTML=status(result.statuses.length&&result.statuses.every(value=>['ready','success','no_result','skipped'].includes(value))?'暂未找到影片。可以换个片名，或稍后重试。':'当前来源暂时无法响应，请稍后重试。');}
  }
  async function resolveFilm(f,signal,force=false) {
    if(f.lines?.length){
      const selected=f.lines[f.lineIndex||0];f.lines=f.lines.filter(line=>!window.OpenStreamContent?.trailerEpisode(line.flag)&&line.episodes?.some(ep=>!window.OpenStreamContent?.trailerEpisode(ep.name)));
      f.lineIndex=Math.max(0,f.lines.indexOf(selected));if(f.lines.length)return f;
    }
    if(f.catalogProvider==='tmdb'&&!/[\u3400-\u9fff]/.test(f.name)){
      try{const item=await data.detailTMDB(f.catalogId,signal);if(/[\u3400-\u9fff]/.test(item.title)){f.name=item.title;persist();}}catch(error){if(signal.aborted)throw error;}
    }
    const missingKey=JSON.stringify([f.catalogId||f.id,f.name,f.year,data.sources()]);
    const missing=load('missingSources',{});
    if(force){delete missing[missingKey];save('missingSources',missing);delete f.candidates;f.candidatesComplete=false;}
    if(Number(missing[missingKey])>Date.now())throw Object.assign(new Error('暂无片源'),{code:'no_result'});
    const existing=detailTasks.get(f.id);
    if(existing&&!existing.signal.aborted)return existing.task;
    const task=(async()=>{
      let candidates=f.candidates,searchCompletion;
      if(!candidates?.length){
        const normalize=s=>data.text(s).replace(/[\s·:：]/g,'');
        candidates=await new Promise((resolve,reject)=>{
          const accept=items=>{
            const match=items.filter(data.allowed).find(item=>normalize(item.vod_name)===normalize(f.name)&&(!f.year||!item.vod_year||String(item.vod_year)===String(f.year)));
            if(match?.source_lines?.length){f.candidates=match.source_lines;resolve(f.candidates);}
          };
          searchCompletion=searchFilms(f.name,signal,accept).then(result=>{
            accept(result.results);if(!signal.aborted)f.candidatesComplete=true;
            if(!f.candidates?.length&&!signal.aborted&&result.statuses.length&&result.statuses.every(status=>['ready','success','no_result'].includes(status))){
              const records=Object.entries(load('missingSources',{})).filter(([,until])=>Number(until)>Date.now()).slice(-199);
              save('missingSources',Object.fromEntries([...records,[missingKey,Date.now()+3600000]]));
              reject(Object.assign(new Error('暂无片源'),{code:'no_result'}));
            }else resolve(f.candidates||[]);
          },error=>{reject(error);return null;});
          candidateSearches.set(f.id,{signal,task:searchCompletion});
          void searchCompletion.finally(()=>{if(candidateSearches.get(f.id)?.task===searchCompletion)candidateSearches.delete(f.id);}).catch(()=>{});
        });
      }
      if(!candidates?.length)throw new Error('暂未找到此影片的播放来源，请稍后重试');
      const preferred=historyMetadata[f.id]?.source;
      const ordered=candidates.slice().sort((a,b)=>Number(b.source_code===preferred)-Number(a.source_code===preferred));
      let result;
      try{result=await data.firstDetail(ordered.slice(0,6),signal);}
      catch(error){
        if(!searchCompletion||signal.aborted)throw error;
        await searchCompletion;
        const tried=new Set(ordered.map(item=>item.source_code+':'+item.vod_id));
        const more=(f.candidates||[]).filter(item=>!tried.has(item.source_code+':'+item.vod_id));
        if(!more.length)throw error;
        result=await data.firstDetail(more.slice(0,6),signal);
      }
      f.lines=result.lines;f.linesCheckedAt=Date.now();f.lineIndex=0;
      if(f.catalogProvider!=='tmdb'){
        f.description=data.text(result.item.vod_content)||f.description;
        Object.assign(f,FilmMetadata.merge(result.item,f));
        f.director=data.text(result.item.vod_director)||f.director;f.cast=data.text(result.item.vod_actor)||f.cast;
      }
      f.episodes=Math.max(...f.lines.map(line=>line.episodes.length));window.OpenStreamEpisodes?.sync(f);f.length=data.text(result.item.vod_remarks);
      globalThis.OpenStreamLibrary?.availability.record(f.id,'sources');persist();return f;
    })();
    detailTasks.set(f.id,{task,signal});
    try{return await task;}finally{if(detailTasks.get(f.id)?.task===task)detailTasks.delete(f.id);}
  }
  function refreshEpisodePicker(f){
    if(location.hash.split('/').slice(0,2).join('/')!=='#detail/'+f.id)return;
    const old=document.querySelector('.detail-section'),markup=episodePicker(f);if(old){if(markup)old.replaceWith(document.createRange().createContextualFragment(markup));else old.remove();}else if(markup)document.querySelector('.detail-layout')?.insertAdjacentHTML('afterend',markup);
  }
  function refreshDetailText(f){
    const root=document.querySelector('.detail-content');if(!root)return;
    root.querySelector('h1').textContent=f.name;
    root.querySelector('.film-certification')?.remove();
    root.querySelector('.score').insertAdjacentHTML('afterend',certificationMarkup(f));
    root.querySelector('.synopsis').textContent=f.description;
    const credits=root.querySelector('.credits');credits.replaceChildren(document.createTextNode('导演　'+f.director),document.createElement('br'),document.createTextNode('主演　'+f.cast));
    root.querySelector('[data-detail-year]').textContent=f.year||'年份未收录';
    root.querySelector('[data-detail-genre]').textContent=f.genre||f.type;
    const score=root.querySelector('.score');score.className='score '+scoreClass(f.rating);score.title=f.ratingSource||'评分';score.textContent=(f.ratingSource==='TMDB'?'TMDB ':'')+'★ '+(f.rating||'暂无');
    root.querySelector('.meta > span:last-child').textContent=f.length||'';
  }
  async function hydrateDetail(f,signal,token){
    try{
      if(f.catalogProvider!=='tmdb'){
        const match=await data.lookupTMDB(f,signal);
        if(signal.aborted||token!==generation)return;if(!match){void updateRelated(f,signal,token);return;}
        // Preserve saved favourite/history identity when upgrading legacy metadata.
        f.catalogProvider='tmdb';f.catalogId=match.id;
      }
      const item=await data.detailTMDB(f.catalogId,signal);
      if(signal.aborted||token!==generation)return;
      if(f.catalogId===item.id&&Number.isInteger(item.finalEpisodes)){
        f.finalEpisodes=item.finalEpisodes;f.seriesCheckedAt=Date.now();
      }
      Object.assign(f,FilmMetadata.merge(item,f),{name:item.title||f.name,certification:item.certification,description:data.text(item.vod_content)||'暂无简介',director:data.text(item.vod_director)||'暂无资料',cast:data.text(item.vod_actor)||'暂无资料',rating:item.rate,ratingSource:'TMDB',length:item.vod_remarks||f.length});
      window.OpenStreamSearchCertificates.remember(f,item.certification);persist();refreshDetailText(f);void updateRelated(f,signal,token);
    }catch(error){
      if(signal.aborted||token!==generation)return;
      void updateRelated(f,signal,token);const note=document.createElement('p');note.className='related-empty';note.textContent='完整资料暂时无法加载，可稍后重试。';document.querySelector('.detail-content .credits')?.after(note);
    }
  }
  function sourceRetryDay(){const date=new Date();return [date.getFullYear(),date.getMonth()+1,date.getDate()].join('-');}
  function sourceRetryKey(f){return f.catalogId||f.id||f.name;}
  function sourceRetryUsed(f){return load('sourceRetryDays',{})[sourceRetryKey(f)]===sourceRetryDay();}
  function consumeSourceRetry(f){
    if(sourceRetryUsed(f))return false;
    const day=sourceRetryDay(),records=Object.fromEntries(Object.entries(load('sourceRetryDays',{})).filter(([,value])=>value===day));
    records[sourceRetryKey(f)]=day;save('sourceRetryDays',records);return true;
  }
  async function checkAvailability(f,signal,token,force=false){
    const button=document.querySelector('.detail-content .actions .primary');if(!button)return;
    const href=button.getAttribute('href'),label=button.innerHTML;
    button.removeAttribute('href');button.setAttribute('aria-disabled','true');button.textContent='正在查找来源…';
    const note=document.createElement('p');note.className='availability-note';note.setAttribute('role','status');button.closest('.actions').after(note);
    const controller=new AbortController();let timer;
    try{
      await window.HumanAccess?.ensure();
      if(signal.aborted||token!==generation)return;
      timer=setTimeout(()=>controller.abort(),20000);
      await resolveFilm(f,AbortSignal.any([signal,controller.signal]),force);
      if(signal.aborted||token!==generation)return;
      button.setAttribute('href',href);button.removeAttribute('aria-disabled');button.innerHTML=label;
      const availability=window.OpenStreamLibrary?.availability;availability?.record(f.id,'sources');
      const evidence=availability?.view(f.id);
      const count=document.createElement('span');count.dataset.lineCount='true';count.textContent=`已找到 ${f.lines.length} 条播放线路`;note.append(count);
      if(evidence&&!evidence.stale&&['played','failed'].includes(evidence.state)){note.append(' · '+evidence.label);note.title=evidence.detail;}
      if(newEpisode(f)){
        const link=document.createElement('a');link.className='text-button';link.href='#player/'+f.id;link.dataset.newEpisode=newEpisode(f);link.dataset.id=f.id;link.textContent='有新集 · '+episodeDescription(f,{episode:newEpisode(f)});note.append(' ',link);
      }
      if(historyMetadata[f.id])button.innerHTML=icon('play')+historyLabel(f.id);
      if(f.catalogProvider!=='tmdb')refreshDetailText(f);
    }catch(error){
      if(signal.aborted||token!==generation)return;
      const missing=error.code==='no_result';window.OpenStreamLibrary?.availability.record(f.id,missing?'no_result':'query_failed');
      button.textContent=missing?'暂无片源':'查询未完成';
      button.title=error.code==='no_result'?'未找到匹配片源':'本次查询未成功，可稍后再试';
      note.textContent='';
      const retry=document.createElement('button');retry.className='text-button';retry.disabled=missing&&sourceRetryUsed(f);retry.textContent=retry.disabled?'今日已重查':'重新查找';retry.title=retry.disabled?'明天可再次检查':'每部影片每天可重新查找一次';note.append(' ',retry);
      const alternatives=document.createElement('button');alternatives.className='text-button';alternatives.textContent='看看其他影片';alternatives.dataset.browseRelated='true';note.append(' ',alternatives);
      retry.addEventListener('click',()=>{
        if(signal.aborted||token!==generation||(missing&&!consumeSourceRetry(f))){retry.disabled=true;retry.textContent='今日已重查';return;}
        retry.disabled=true;note.remove();button.setAttribute('href',href);button.innerHTML=label;
        void checkAvailability(f,signal,token,true);
      },{once:true});
    }finally{clearTimeout(timer);}
  }
  async function updateRelated(film,signal,token) {
    const host=document.querySelector('#related-films');
    if(!host)return;
    try {
      if(film.douban&&film.catalogProvider!=='tmdb'&&(!film.year||!film.genre)){
        const metadata=await data.subjectMetadata(film.catalogId,signal);
        if(metadata){Object.assign(film,FilmMetadata.merge(metadata,film));persist();}
        if(token!==generation||signal.aborted)return;
        const year=document.querySelector('[data-detail-year]'),genre=document.querySelector('[data-detail-genre]');
        if(year)year.textContent=film.year||'年份未收录';
        if(genre)genre.textContent=film.genre||film.type;
      }
      let related;
      if(film.catalogProvider==='tmdb'&&film.catalogId){
        const items=await data.relatedTMDB(film.catalogId,signal);
        const seen=new Set([film.name]);
        related=registerCatalog(items).filter(f=>{if(seen.has(f.name))return false;seen.add(f.name);return f.id!==film.id;}).slice(0,8);
      }else related=FilmMetadata.related(film,films);
      if(token!==generation||signal.aborted||!host.isConnected)return;
      host.innerHTML=related.length?grid(related):'<p class="related-empty">暂时没有相关影片，<a href="#discover">去探索更多</a></p>';
    }catch(error){if(token===generation&&!signal.aborted&&host.isConnected)host.innerHTML='<p class="related-empty">相关推荐暂不可用，<a href="#discover">去探索更多</a></p>';}
  }
  document.addEventListener('playback-health',event=>{
    const {filmId,lineKey,health}=event.detail||{};
    const film=films.find(f=>f.id===filmId),line=film?.lines?.find(l=>l.key===lineKey);
    if(!line||!['fast','fair','slow'].includes(health))return;
    if(!event.detail.estimated&&activePlayback?.filmId===filmId&&activePlayback.lineKey===lineKey&&health==='slow')activePlayback.steadyMs=0;
    line.health=health;line.estimated=!!event.detail.estimated;
    if(location.hash!=='#player/'+filmId)return;
    const list=document.querySelector('.watch-source-list');
    if(list&&!list.matches(':hover, :focus-within, .is-dragging'))for(const {i} of rankedLines(film)){const button=list.querySelector(`[data-live-line="${i}"]`);if(button)list.append(button);}
    document.querySelectorAll('[data-live-line]').forEach(button=>{
      const item=film.lines[Number(button.dataset.liveLine)],dot=button.querySelector('.source-dot');
      if(dot&&item===line){dot.dataset.health=health;dot.title=(line.estimated?'连接响应预估：':'实际播放：')+{fast:'流畅',fair:'一般',slow:'缓慢'}[health];}
    });
  });
  document.addEventListener('playback-line-failed',event=>{
    if(event.detail?.media&&event.detail.media===activePlayback)rememberLine(activePlayback,true);
  });
  const lineProbeCache=new Map();
  let probeQueue=Promise.resolve();
  function probeLines(f,signal){
    if(navigator.connection?.saveData)return;
    for(const line of f.lines.slice(0,10)){
      const index=window.OpenStreamEpisodes?OpenStreamEpisodes.indexFor(f,line,episodeFor(f)):['电影','纪录片'].includes(f.type)?0:episodeFor(f).episode-1;
      const episode=line.episodes[index];
      if(!episode)continue;
      const key=line.key+'|'+episode.url;
      const cached=lineProbeCache.get(key);
      if(cached&&cached.expires>Date.now()){if(cached.health&&!line.health){line.health=cached.health;line.estimated=true;}continue;}
      lineProbeCache.set(key,{expires:Date.now()+60000});
      probeQueue=probeQueue.catch(()=>{}).then(async()=>{
        if(signal.aborted||document.hidden){lineProbeCache.delete(key);return;}
        if(line.health)return;
        const controller=new AbortController();
        const combined=AbortSignal.any([signal,controller.signal,AbortSignal.timeout(3500)]);
        try{
          const url=await data.resolveEpisode(line,index,combined);
          const started=performance.now();
          // Headers-only sample: never download another movie alongside playback.
          const response=await fetch(url,{method:'GET',signal:combined,credentials:'omit',cache:'no-store'});
          await response.body?.cancel();
          if(!response.ok)return;
          const elapsed=performance.now()-started;
          const health=elapsed<800?'fast':elapsed<2000?'fair':'slow';
          lineProbeCache.set(key,{health,expires:Date.now()+300000});
          if(!line.health&&!signal.aborted){
            line.estimated=true;
            document.dispatchEvent(new CustomEvent('playback-health',{detail:{filmId:f.id,lineKey:line.key,health,estimated:true}}));
          }
        }catch{}finally{controller.abort();}
      });
    }
  }
  function rankedLines(f) {
    const rank={fast:0,fair:1,unknown:2,slow:3},now=Date.now();
    const recent=f.id?load('stableLines',{}):{};
    const score=line=>{
      const live=rank[line.health]??2;
      if(!f.id||!line.key||!line.estimated&&line.health==='slow')return live;
      const entry=recent[lineIdentity(f,line)];
      const recentAt=(at,ttl)=>Number.isFinite(at)&&at<=now&&now-at<ttl;
      if(entry?.failed&&recentAt(entry.at,1800000))return 4;
      // A burned-in ad breaks a tie at the next automatic choice. It is not a
      // playback failure and must never displace a manually selected line.
      if(recentAt(entry?.overlayAt,86400000))return live+.5;
      return entry?.failed===false&&recentAt(entry.at,86400000)?-1:live;
    };
    return (f.lines||[]).map((line,i)=>({line,i,score:score(line)})).sort((a,b)=>a.score-b.score);
  }
  function lineIdentity(f,line){
    return identity([f.id,window.OpenStreamEpisodes?.cut(line)||'标准版',line.sourceKey,line.key].join('|'));
  }
  function rememberLine(media,failed,overlay=false){
    const f=films.find(f=>f.id===media.filmId),line=f?.lines?.find(l=>l.key===media.lineKey);
    if(!line||!overlay&&media.markedStable&&!failed)return;
    const recent=load('stableLines',{}),key=lineIdentity(f,line),at=Date.now();
    if(!recent||typeof recent!=='object'||Array.isArray(recent))return;
    const previous=recent[key];
    if(overlay){
      if(previous?.overlayAt<=at&&at-previous.overlayAt<300000)return;
      recent[key]={...previous,overlayAt:at};
    }else{
      if(!failed)media.markedStable=true;
      if(previous?.failed===failed&&at-previous.at<300000)return;
      recent[key]={at,failed,overlayAt:previous?.overlayAt};
    }
    const seen=v=>Math.max(v?.at||0,v?.overlayAt||0);
    save('stableLines',Object.fromEntries(Object.entries(recent).filter(([,v])=>seen(v)>at-86400000).sort((a,b)=>seen(b[1])-seen(a[1])).slice(0,80)));
  }
  function routeButtons(f) {
    return `<details class="watch-routes" aria-label="播放线路"><summary class="routes-heading"><span>播放线路 <small>${f.lines.length} 条</small></span><span class="route-current" title="${esc(f.lines[f.lineIndex||0]?.name||'')}">当前 ${esc(f.lines[f.lineIndex||0]?.name||'暂无片源')}</span><span class="route-switch">切换源</span></summary><div class="watch-source-list" aria-label="选择播放线路">${rankedLines(f).map(({line,i})=>`<button class="source-button ${i===(f.lineIndex||0)?'active':''}" data-live-line="${i}" aria-pressed="${i===(f.lineIndex||0)}" ${typeof window!=='undefined'&&window.OpenStreamEpisodes&&OpenStreamEpisodes.indexFor(f,line,episodeFor(f))<0?'disabled title="这条线路没有当前集"':''}><span class="source-dot" data-health="${line.health||'unknown'}" title="${line.estimated?'连接响应预估：':''}${({fast:'流畅',fair:'一般',slow:'缓慢',unknown:'尚未检测'})[line.health||'unknown']}"></span><span>${esc(line.name)}</span></button>`).join('')}</div><p id="route-status" role="status"></p></details>`;
  }
  async function addOtherLines(f,signal,token) {
    probeLines(f,signal);
    const pending=candidateSearches.get(f.id);
    if(pending&&!pending.signal.aborted){try{await pending.task;}catch{}}
    else if(f.douban&&!f.candidatesComplete){
      try{
        const result=await searchFilms(f.name,signal);
        const normalize=value=>data.text(value).replace(/[\s·:：]/g,'');
        const match=result.results.filter(data.allowed).find(item=>normalize(item.vod_name)===normalize(f.name)&&(!f.year||!item.vod_year||String(item.vod_year)===String(f.year)));
        if(match?.source_lines?.length)f.candidates=match.source_lines;
        if(!signal.aborted)f.candidatesComplete=true;
      }catch{}
    }
    if(signal.aborted)return;
    const loaded=new Set(f.lines.map(line=>line.sourceKey));
    const candidates=(f.candidates||[]).filter(line=>{
      if(loaded.has(line.source_code))return false;
      loaded.add(line.source_code);
      return true;
    }).slice(0,20);
    let index=0;
    await Promise.allSettled(Array.from({length:Math.min(2,candidates.length)},async()=>{
      while(index<candidates.length&&!signal.aborted){
        const candidate=candidates[index++];
        try{const result=await data.detail(candidate,signal);for(const line of result.lines)if(!f.lines.some(old=>old.key===line.key))f.lines.push(line);
          if(token===generation&&!signal.aborted){window.OpenStreamEpisodes?.sync(f,episodeFor(f),activePlayback?.filmId===f.id?activePlayback.episodeKey:null);if(activePlayback?.filmId===f.id)activePlayback.episode=episodeFor(f).episode;refreshEpisodePicker(f);const count=document.querySelector('.availability-note [data-line-count]');if(count)count.textContent=`已找到 ${f.lines.length} 条播放线路`;if(location.hash.startsWith('#player/'))document.querySelector('.watch-routes')?.replaceWith(document.createRange().createContextualFragment(routeButtons(f)));probeLines(f,signal);}
        }catch{} }
    }));
  }
  let lineTransfer=null,preparedLine=null,recoveryTask=null,playbackBusy=false,playbackTrigger='open',failedSelection=null,pendingContinuation=null;
  const automaticSwitches=new Map(),playEvidence=new WeakMap();
  async function playback(f,signal,metric) {
    const line=f.lines[f.lineIndex||0],state=episodeFor(f),ordinal=['电影','纪录片'].includes(f.type)?1:state.episode;
    const index=window.OpenStreamEpisodes?OpenStreamEpisodes.indexFor(f,line,state):ordinal-1;
    const episode=line?.episodes[index];if(!episode)return null;
    const transfer=lineTransfer?.filmId===f.id&&lineTransfer.episode===ordinal?lineTransfer:null;
    const autoplay=continuePlayback,trigger=playbackTrigger,key=window.OpenStreamEpisodes?.selection(f,state)?.key;
    metric?.segment('address');const addressStarted=performance.now(),prepared=preparedLine?.filmId===f.id&&preparedLine.lineKey===line.key&&preparedLine.episodeKey===key&&Date.now()-preparedLine.at<15000?preparedLine:null,url=prepared?.url||await data.resolveEpisode(line,index,signal);
    metric?.segment('render');
    if(signal.aborted)throw signal.reason;
    const saved=historyMetadata[f.id],savedKey=saved?.episodeKey||window.OpenStreamEpisodes?.legacyKey(f,saved),same=savedKey?key===savedKey:saved?.episode===ordinal;
    const value={filmId:f.id,lineKey:line.key,url,preResolved:!!prepared?.plan,addressMs:performance.now()-addressStarted,episode:ordinal,season:state.season||1,episodeKey:key,source:line.sourceKey,label:episode.name,cut:window.OpenStreamEpisodes?.cut(line)||'标准版',resume:transfer?.position??(same&&!watchedComplete(saved)?saved?.position:0),resumeDuration:transfer?.duration||saved?.duration||0,resumeRatio:transfer?.ratio??null,switched:!!transfer,autoplay,trigger};
    cancelNext();continuePlayback=false;playbackTrigger='open';lineTransfer=null;preparedLine=null;return value;
  }
  render = async function () {
    const token=++generation;request?.abort();homeFilterController?.abort();request=new AbortController();const {signal}=request;
    const [page='home',encoded='']=(location.hash.slice(1)||'home').split('/');
    const metric=page==='player'?window.OpenStreamPlayback?.takeIntent({transition:activePlayback?.filmId===encoded?'episode':'open',trigger:playbackTrigger}):null;
    signal.addEventListener('abort',()=>metric?.cancel('aborted'),{once:true});shell(page);if(page!=='player')window.LivePlayback?.unload();
    try{
      const accessStarted=performance.now(),needsAccess=!authenticated;metric?.segment('access');
      if(needsAccess&&!(await authorize())){metric?.error('access_required');return;}
      const accessMs=needsAccess?performance.now()-accessStarted:0;metric?.segment('render');
      if(token!==generation)return;
      if(page==='home'){activePlayback=null;window.OpenStreamLibrary?.notifyResume();try{await fetchHome(signal,token);}catch(error){if(!signal.aborted&&token===generation)$('#main').innerHTML=status(error.message);}}
      else if(page==='discover'){activePlayback=null;await fetchDiscovery(signal,token);}
      else if(page==='search'){activePlayback=null;await fetchSearch(decodeURIComponent(encoded),signal,token);}
      else if(page==='detail'||page==='player'){
        const key=location.hash.split('/').slice(2).join('/');
        let film=films.find(f=>f.id===encoded);
        if(page==='detail'&&key){
          if(film&&publicKey(film)!==key)film=null;
          else if(!film){
            $('#main').innerHTML=status('正在加载影片…',false);
            film=await restoreDetail(encoded,key,signal);
            if(signal.aborted||token!==generation)return;
          }
        }
        if(!film||window.OpenStreamContent?.trailerItem(film)){
          metric?.error('record_missing');
          $('#main').innerHTML='<div class="empty" role="status"><p>未找到这部影片</p><button class="secondary" data-find-again>重新搜索</button></div>';return;
        }
        if(page==='detail'){
          if(isSeries(film)&&Date.now()-(film.linesCheckedAt||0)>1800000){delete film.lines;delete film.candidates;film.candidatesComplete=false;}
          activePlayback=null;$('#main').innerHTML=detail(film);void hydrateDetail(film,signal,token);void checkAvailability(film,signal,token).then(()=>{if(!signal.aborted&&token===generation&&film.lines?.length)void addOtherLines(film,signal,token);});return;
        }
        window.LivePlayback?.loading(film);
        const resolveStarted=performance.now();
        const retainedPlayer=activePlayback?.filmId===film.id&&document.querySelector('#watch-player');
        if(!retainedPlayer)$('#main').innerHTML=status('正在获取播放线路…',false);
        metric?.segment('source');await Promise.all([resolveFilm(film,signal),window.OpenStreamFeatures?.ensure('player')]);if(token!==generation)return;metric?.segment('render');
        const sourceMs=performance.now()-resolveStarted,continuation=window.LivePlayback?.applyContinuation(film);if(continuation?.finished){metric?.cancel('cancelled');return;}
        const restoredEpisode=!episodeState[film.id]&&historyMetadata[film.id];
        if(restoredEpisode)episodeState[film.id]={season:restoredEpisode.season||1,episode:Math.max(1,Math.min(film.episodes,restoredEpisode.episode||1))};
        window.OpenStreamEpisodes?.sync(film,episodeFor(film),restoredEpisode?.episodeKey||window.OpenStreamEpisodes?.legacyKey(film,restoredEpisode));
        if(restoredEpisode&&!restoredEpisode.episodeKey&&window.OpenStreamEpisodes){const key=OpenStreamEpisodes.legacyKey(film,restoredEpisode);if(key){Object.assign(restoredEpisode,{episodeKey:key,episode:episodeFor(film).episode,season:episodeFor(film).season});save('historyMetadataV2',historyMetadata);}}
        const hasTarget=line=>window.OpenStreamEpisodes?OpenStreamEpisodes.indexFor(film,line,episodeFor(film))>=0:!!line?.episodes?.[['电影','纪录片'].includes(film.type)?0:episodeFor(film).episode-1];
        if(!hasTarget(film.lines[film.lineIndex||0])||!film.manualLine&&!activePlayback){const prior=film.lines[film.lineIndex||0],cut=prior&&window.OpenStreamEpisodes?.cut(prior);
          const available=rankedLines(film).find(({line})=>hasTarget(line)&&(!cut||OpenStreamEpisodes.cut(line)===cut));if(available)film.lineIndex=available.i;}
        metric?.expect(window.OpenStreamEpisodes?.selection(film,episodeFor(film))?.key);
        const nextPlayback=await playback(film,signal,metric);if(token!==generation)return;activePlayback=nextPlayback;
        if(nextPlayback)metric?.bindMedia(nextPlayback,nextPlayback.episodeKey,()=>activePlayback===nextPlayback);else metric?.error('episode_missing');if(activePlayback)Object.assign(activePlayback,{resolveMs:performance.now()-resolveStarted,sourceMs,accessMs});window.LivePlayback?.ready(continuation);
        if(retainedPlayer?.isConnected){
          const fragment=document.createRange().createContextualFragment(player(film));
          document.querySelector('.watch-side-column').replaceWith(fragment.querySelector('.watch-side-column'));
        }else $('#main').innerHTML=player(film);
        document.dispatchEvent(new Event('playback-ready'));
        document.querySelector('.watch-routes').replaceWith(document.createRange().createContextualFragment(routeButtons(film)));
        if(!activePlayback)$('#route-status').textContent='这条线路没有当前集，请选择其他线路。';
        void addOtherLines(film,signal,token);
      } else {
        activePlayback=null;
        if(page==='library'||page==='history'){
          $('#main').innerHTML=page==='library'?OpenStreamLibrary.libraryMarkup():historyPage();
          if(page==='library')OpenStreamLibrary.observeUpdates(window.LiveLibrary?.checkUpdates,signal);
          hydrateSavedPosters(signal);
        }else if(page==='about')$('#main').innerHTML='<article class="article"><div class="page-title"><h1>关于 OpenStream</h1></div><p>搜索影片、发现好故事，选择适合自己的播放线路。</p><h2>隐私</h2><p>收藏、观看历史和偏好默认保存在当前浏览器。开启设备同步后，必要的收藏与观看进度会保存到同步服务，只有已配对的设备可读取。可以随时解除配对或删除同步数据，本机记录仍会保留。搜索与播放会向相关内容来源发起请求。</p><h2>影片资料</h2><p>TMDB: This product uses the TMDB API but is not endorsed or certified by TMDB.</p><h2>内容与版权</h2><p>影片资料和播放内容由第三方来源提供，版权归各自权利方所有。</p></article>';
        else $('#main').innerHTML=missingPage();
      }
    }catch(error){if(token===generation&&!signal.aborted){
      metric?.error(error.code==='no_result'?'source_no_result':'resolve_failed');
      if(page==='player')window.LivePlayback?.loadFailed();
      if(page==='player'&&activePlayback?.filmId===encoded&&document.querySelector('#watch-player')){
        const film=films.find(f=>f.id===encoded);episodeFor(film).episode=activePlayback.episode;
        document.dispatchEvent(new Event('playback-error'));toast(error.message||'暂时无法加载，请重试');
      }else $('#main').innerHTML=status(error.message||'暂时无法加载，请重试');
    }}
  };
  searchAll = function () {
    const query=commandInput.value.trim();if(!query)return;
    recentQueries=[query,...recentQueries.filter(item=>item!==query)].slice(0,6);save('recentQueries',recentQueries);
    command.close();const hash='#search/'+encodeURIComponent(query);if(location.hash===hash)render();else location.hash=hash;
  };
  registerSuggestion=item=>item.sourceItem?register(item.sourceItem):register(item,true);
  document.addEventListener('submit',async event=>{
    if(event.target.id!=='live-login')return;event.preventDefault();const button=event.target.querySelector('button');button.disabled=true;
    try{
      const response=await fetch('/api/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({password:new FormData(event.target).get('password')})});
      const session=await response.json();if(!session.authenticated)throw new Error(response.status===429?'尝试次数过多，请稍后再试':'密码不正确，请重试');
      event.target.reset();authenticated=true;ProxyAuth.setSession(session);render();
    }catch(error){$('#login-error').textContent=error.message;}finally{button.disabled=false;}
  });
  document.addEventListener('click',async event=>{
    if(event.target.closest('[data-browse-related]')){document.querySelector('#related-films')?.scrollIntoView({behavior:document.body.classList.contains('reduce-motion')||matchMedia('(prefers-reduced-motion: reduce)').matches?'instant':'smooth',block:'start'});return;}
    if(event.target.closest('[data-find-again]')){openCommand();return;}
    if(event.target.closest('[data-copy-detail]')){
      const f=films.find(f=>f.id===location.hash.split('/')[1]);
      if(f&&publicKey(f)){
        const url=location.origin+location.pathname+detailLink(f);
        try{await navigator.clipboard.writeText(url);toast('已复制影片链接');}
        catch{window.prompt('复制影片链接',url);}
      }
      return;
    }
    const newEp=event.target.closest('[data-new-episode]');
    if(newEp){const f=films.find(f=>f.id===newEp.dataset.id);if(f)LivePlayback.queueContinuation(f.id,'target',Number(newEp.dataset.newEpisode));}
    const genre=event.target.closest('[data-live-home-genre]');if(genre){if(homeGenre!==genre.dataset.liveHomeGenre)void updateHomeGenre(genre.dataset.liveHomeGenre);return;}
    const retry=event.target.closest('[data-live-retry]');if(retry){render();return;}
    const page=event.target.closest('[data-live-page]');if(page&&!page.disabled){discoverPage+=Number(page.dataset.livePage);render();return;}
    const line=event.target.closest('[data-live-line]');if(line){window.LivePlayback?.selectLine(activePlayback,Number(line.dataset.liveLine));return;}
  });
  document.addEventListener('click',async event=>{
    if(!event.target.closest('[data-action="clear-cookies"]'))return;
    event.preventDefault();event.stopImmediatePropagation();
    if(!confirm('清除当前站点 Cookie？收藏与观看历史会保留。'))return;
    await fetch('/api/auth/logout',{method:'POST'});
    for(const name of document.cookie.split(';').map(value=>value.split('=')[0].trim()).filter(Boolean))document.cookie=name+'=; Max-Age=0; path=/; SameSite=Lax';
    authenticated=false;ProxyAuth.clearAuthCache();toast('已清除 Cookie');render();
  },true);
  document.addEventListener('error',event=>{
    const image=event.target;if(!(image instanceof HTMLImageElement)||image.dataset.fallback==='true')return;
    image.dataset.fallback='true';image.removeAttribute('srcset');image.removeAttribute('sizes');
    if(!image.src.endsWith('/assets/placeholder.svg'))image.src='assets/placeholder.svg';
  },true);
  window.addEventListener('session-expired',()=>{authenticated=false;});
  function rememberLinePosition(f,video){
    const r=historyMetadata[f.id];const duration=Number(video?.duration)||r?.duration,position=Number(video?.currentTime)||r?.position||0;
    lineTransfer={filmId:f.id,episode:activePlayback?.episode||1,position,duration,ratio:duration>0?Math.min(.999,Math.max(0,position/duration)):null};
  }
  const failedPlaybackLines=new Map();
  const overlayNotifiedPlayback=new WeakSet();
  let nextPlan=null;
  const navigatorOffline=()=>window.navigator?.onLine===false;
  function cancelNext(media){
    if(!nextPlan||media&&nextPlan.media!==media)return;
    nextPlan.controller.abort();
    if(preparedLine?.plan===nextPlan)preparedLine=null;
    nextPlan=null;
  }
  window.LivePlayback={
    rankedLines,
    current:()=>activePlayback,
    cancelNext,
    async prepareNext(media,film){
      const mapping=window.OpenStreamEpisodes,sleep=window.OpenStreamPlayerTools?.sleep;
      if(!media||media!==activePlayback||playbackBusy||!mapping||!load('autoplay',true)||document.hidden||sleep?.blocked()||sleep?.applies(media))return cancelNext(media);
      if(nextPlan?.media===media)return;
      const line=film.lines?.[film.lineIndex||0];
      if(!line||line.key!==media.lineKey||!window.OpenStreamSourceAdapter?.isBridgeSource(line.sourceKey))return;
      const target=mapping.nextOrdinal(film,media),item=target&&mapping.selection(film,{episode:target});
      if(!item||item.kind!=='episode')return;
      const index=mapping.indexFor(film,line,item.key);
      if(index<0||!line.episodes[index]||window.OpenStreamContent?.trailerEpisode(line.episodes[index].name))return;
      cancelNext();
      const controller=new AbortController(),plan={media,controller};nextPlan=plan;
      const signal=AbortSignal.any([controller.signal,request.signal,AbortSignal.timeout(5000)]);
      try{
        const url=await data.resolveEpisode(line,index,signal);
        if(nextPlan===plan&&media===activePlayback&&!signal.aborted&&!sleep?.blocked()&&!sleep?.applies(media)&&load('autoplay',true)){
          preparedLine={filmId:film.id,lineKey:line.key,episodeKey:item.key,at:Date.now(),plan,url};
        }
      }catch{/* Ordinary foreground resolution is still available. */}
    },
    overlay(media){
      if(!media||media!==activePlayback||overlayNotifiedPlayback.has(media))return false;
      overlayNotifiedPlayback.add(media);
      rememberLine(media,false,true);
      return true;
    },
    isBusy:()=>playbackBusy,
    claimAdvance:media=>!playbackBusy&&media===activePlayback,
    loading(film){const state=typeof episodeState==='undefined'?null:episodeState[film.id];playbackBusy=true;failedSelection={filmId:film.id,episode:state?.episode||historyMetadata[film.id]?.episode||1,lineIndex:film.lineIndex||0};document.dispatchEvent(new CustomEvent('playback-loading',{detail:{filmId:film.id}}));},
    ready(continuation){playbackBusy=false;failedSelection=null;if(continuation&&pendingContinuation===continuation)pendingContinuation=null;},
    loadFailed(){playbackBusy=false;},
    unload(){cancelNext();window.LivePlayback.cancelRecovery(activePlayback);playbackBusy=false;continuePlayback=false;playbackTrigger='open';failedSelection=null;pendingContinuation=null;preparedLine=null;},
    queueContinuation(filmId,mode='resume',target=null){
      if(!films.some(f=>f.id===filmId)||!['resume','next','target'].includes(mode))return false;
      window.OpenStreamPlayback?.intent({transition:'open',trigger:'manual',expectedKey:mode==='resume'?historyMetadata[filmId]?.episodeKey||null:null});
      pendingContinuation={filmId,mode,target,record:{...historyMetadata[filmId]}};return true;
    },
    applyContinuation(film){
      const intent=pendingContinuation;if(!intent||intent.filmId!==film.id)return null;
      const mapping=window.OpenStreamEpisodes,list=mapping?.catalog(film),record=intent.record,key=record.episodeKey||mapping?.legacyKey(film,record);
      let ordinal=key&&list?list.findIndex(item=>item.key===key)+1:Math.max(1,record.episode||1);
      if(!ordinal||(list&&ordinal>list.length))throw Error('暂未找到记录中的这一集，请返回选集');const previousOrdinal=ordinal;
      if(intent.mode==='next')ordinal=mapping?mapping.nextOrdinal(film,{episode:ordinal,episodeKey:key}):ordinal<film.episodes?ordinal+1:null;
      else if(intent.mode==='target')ordinal=Number.isInteger(intent.target)&&intent.target>0?intent.target:null;
      if(!ordinal||(list&&(!list[ordinal-1]||intent.mode!=='resume'&&list[ordinal-1].kind==='special'))){const previous=episodeFor(film);previous.episode=previousOrdinal;previous.season=list?.[previousOrdinal-1]?.season||record.season||1;pendingContinuation=null;playbackBusy=false;continuePlayback=false;location.hash='detail/'+film.id;toast('正片已看完，可以在选集中查看其他内容');return{finished:true};}
      const state=episodeFor(film);state.episode=ordinal;state.season=list?.[ordinal-1]?.season||record.season||1;
      mapping?.sync(film,state,list?.[ordinal-1]?.key);continuePlayback=true;playbackTrigger='manual';return intent;
    },
    continue(trigger='autoplay',startedAt=null){playbackTrigger=['manual','autoplay','outro','recovery'].includes(trigger)?trigger:'autoplay';const film=films.find(f=>f.id===activePlayback?.filmId);window.OpenStreamPlayback?.intent({transition:'episode',trigger:playbackTrigger,startedAt,expectedKey:film?window.OpenStreamEpisodes?.selection(film,episodeFor(film))?.key:null});continuePlayback=true;},
    selectEpisode(media,episode){
      if(playbackBusy||!media||media!==activePlayback)return false;
      const f=films.find(f=>f.id===media.filmId);if(!f||!Number.isInteger(episode)||episode<1||episode>f.episodes)return false;
      window.OpenStreamPlayback?.intent({transition:'episode',trigger:'manual',expectedKey:window.OpenStreamEpisodes?.catalog(f)?.[episode-1]?.key});
      const video=document.querySelector('#watch-player video');if(video)LivePlayback.progress(video.currentTime,video.duration,f.id);
      window.OpenStreamPlayerTools?.sleep.beforeAdvance(media,true);
      const state=episodeFor(f);state.episode=episode;state.season=window.OpenStreamEpisodes?.selection(f,state)?.season||1;
      continuePlayback=true;playbackTrigger='manual';render();return true;
    },
    selectLine(media,index){
      if(playbackBusy||(media&&media!==activePlayback))return false;
      const f=films.find(f=>f.id===(media?.filmId||location.hash.split('/')[1])),line=f?.lines?.[index];
      if(!f||!line||(f.lineIndex||0)===index)return false;
      if(window.OpenStreamEpisodes&&OpenStreamEpisodes.indexFor(f,line,episodeFor(f))<0){toast('这条线路没有当前集，请选择其他线路');return false;}
      window.OpenStreamPlayback?.intent({transition:'line',trigger:'manual',expectedKey:media?.episodeKey});
      const video=document.querySelector('#watch-player video');if(video){LivePlayback.progress(video.currentTime,video.duration,f.id);rememberLinePosition(f,video);continuePlayback=!video.paused||!media?.url||!!failedPlaybackLines.get(f.id+':'+episodeFor(f).episode)?.has(media.lineKey);}
      document.querySelectorAll('[data-live-line]').forEach(button=>button.disabled=true);
      const key=f.id+':'+episodeFor(f).episode;failedPlaybackLines.delete(key);automaticSwitches.delete(key);
      f.manualLine=true;f.lineIndex=index;playbackTrigger='manual';render();return true;
    },
    retry(media,restoreAt){
      if(playbackBusy||(media&&media!==activePlayback))return false;
      const f=films.find(f=>f.id===(media?.filmId||location.hash.split('/')[1]));if(!f)return false;
      const target=failedSelection?.filmId===f.id?failedSelection:null;
      if(target){episodeFor(f).episode=target.episode;f.lineIndex=target.lineIndex;}else{const video=document.querySelector('#watch-player video');if(video)rememberLinePosition(f,video);}
      if(Number.isFinite(restoreAt)&&restoreAt>=0)lineTransfer={filmId:f.id,episode:media.episode,position:restoreAt,duration:0,ratio:null};
      window.OpenStreamPlayback?.intent({transition:'recovery',trigger:'recovery',expectedKey:window.OpenStreamEpisodes?.selection(f,episodeFor(f))?.key});
      const key=f.id+':'+episodeFor(f).episode;failedPlaybackLines.delete(key);automaticSwitches.delete(key);
      if(window.OpenStreamPlayerTools?.sleep.blocked())OpenStreamPlayerTools.sleep.cancel();continuePlayback=true;playbackTrigger='recovery';failedSelection=null;render();return true;
    },
    progress(position,duration,filmId){
      if(!activePlayback||activePlayback.filmId!==filmId||!Number.isFinite(duration)||duration<=0)return;
      const stamp=performance.now(),previous=playEvidence.get(activePlayback),video=document.querySelector('#watch-player video');
      if(!video?.paused&&!video?.seeking&&previous&&stamp-previous.time>=500&&position>previous.position+.2&&(position-previous.position)/((stamp-previous.time)/1000)<4.5){
        window.OpenStreamLibrary?.availability.record(filmId,'played');
        const elapsed=stamp-previous.time,ratio=(position-previous.position)*1000/elapsed/(video?.playbackRate||1);
        activePlayback.steadyMs=!document.hidden&&elapsed<8000&&ratio>.8&&ratio<1.2?(activePlayback.steadyMs||0)+elapsed:0;
        if(activePlayback.steadyMs>=8000)rememberLine(activePlayback,false);
      }else activePlayback.steadyMs=0;
      playEvidence.set(activePlayback,{time:stamp,position});
      const id=activePlayback.filmId,watching=history[0]===id?history:[id,...history.filter(value=>value!==id)].slice(0,200);
      const season=activePlayback.season||1,completedEpisodes=new Set(historyMetadata[id]?.completedEpisodes||[]);
      if(position/duration>=.99)completedEpisodes.add(activePlayback.episodeKey||'s'+season+':e'+activePlayback.episode);
      const record={watchedAt:new Date().toISOString(),position:Math.floor(position),duration:Math.floor(duration),season,episode:activePlayback.episode,episodeKey:activePlayback.episodeKey,source:activePlayback.source,totalEpisodes:films.find(f=>f.id===id)?.episodes||1,completed:position/duration>=.99,completedEpisodes:[...completedEpisodes].slice(-1000)};
      if(window.OpenStreamLocalData){
        try{window.OpenStreamLocalData.saveLibrary({watching,progress:{...historyMetadata,[id]:record},changedId:id});activePlayback.writeFailed=false;}
        catch{if(!activePlayback.writeFailed)toast('进度未保存，请检查浏览器存储空间');activePlayback.writeFailed=true;}
      }else{
        history=watching;historyMetadata[id]=record;save('history',history);save('historyMetadataV2',historyMetadata);persist();
      }
    },
    cancelRecovery(media){
      if(!recoveryTask||recoveryTask.media!==media)return;
      recoveryTask.controller.abort();failedPlaybackLines.get(media.filmId+':'+media.episode)?.delete(media.lineKey);recoveryTask=null;
    },
    failed(media){
      if(playbackBusy||!media||media!==activePlayback||window.OpenStreamPlayerTools?.sleep.blocked())return;
      if(navigatorOffline())return;
      if(recoveryTask?.media===media)return recoveryTask.promise;
      if(media.preResolved){media.preResolved=false;return window.LivePlayback.retry(media);}
      const f=films.find(f=>f.id===media.filmId);if(!f)return;
      const key=f.id+':'+media.episode,failed=failedPlaybackLines.get(key)||new Set();
      if(failed.has(media.lineKey))return;
      failed.add(media.lineKey);failedPlaybackLines.set(key,failed);
      const attempts=automaticSwitches.get(key)||0,controller=new AbortController(),token=generation;
      const signal=request?AbortSignal.any([request.signal,controller.signal]):controller.signal,task={media,controller,promise:null};recoveryTask=task;
      const current=()=>media===activePlayback&&token===generation&&!signal.aborted&&!document.hidden&&!navigatorOffline()&&!window.OpenStreamPlayerTools?.sleep.blocked();
      task.promise=(async()=>{
       const video=document.querySelector('#watch-player video');let proof={stamp:performance.now(),position:Number(video?.currentTime)||0},healthyMs=0;
       const restored=()=>{const stamp=performance.now(),position=Number(video.currentTime)||0,elapsed=stamp-proof.stamp,delta=position-proof.position,expected=elapsed/1000*(Number(video.playbackRate)||1);if(elapsed<=0)return;healthyMs=!video.paused&&!video.seeking&&elapsed<2500&&delta>=expected*.65&&delta<=expected*2+1?healthyMs+elapsed:0;proof={stamp,position};if(healthyMs>=8000&&current()){window.LivePlayback.cancelRecovery(media);document.dispatchEvent(new CustomEvent('playback-restored',{detail:{filmId:f.id}}));}};
       video?.addEventListener('timeupdate',restored);
       try{
        const position=Number(video?.currentTime)||0,duration=Number(video?.duration)||0,ratio=duration>0?position/duration:null,rate=Number(video?.playbackRate)||load('playbackRate',1),cut=window.OpenStreamEpisodes?.cut(f.lines[f.lineIndex||0]);
        let next=null,checked=0;const addresses=new Set([media.url]);
        // Only recovery candidates are decoded; normal playback never starts a second stream.
        const candidates=rankedLines(f).filter(({line})=>!failed.has(line.key)&&(!cut||OpenStreamEpisodes.cut(line)===cut)).sort((a,b)=>Number(/(?:^|\W)TC(?:\W|$)|抢先|枪版/i.test([a.line.name,a.line.version,a.line.episodes?.[0]?.name].join(' ')))-Number(/(?:^|\W)TC(?:\W|$)|抢先|枪版/i.test([b.line.name,b.line.version,b.line.episodes?.[0]?.name].join(' '))));
        for(const candidate of attempts<3?candidates:[]){
         if(!current()||checked>=3)break;
         const {line}=candidate,index=window.OpenStreamEpisodes?OpenStreamEpisodes.indexFor(f,line,media.episodeKey||episodeFor(f)):media.episode-1;
         if(index<0||!line.episodes?.[index]||window.OpenStreamContent?.trailerEpisode(line.episodes[index].name)||/花絮/.test(line.episodes[index].name||''))continue;
         const deadline=AbortSignal.any([signal,AbortSignal.timeout(5000)]);checked++;
         try{
          const url=await data.resolveEpisode(line,index,deadline);if(!current())return false;
          if(addresses.has(url)){failed.add(line.key);continue;}addresses.add(url);
          const result=await window.OpenStreamPlayerProbe?.verify(url,{signal:deadline,position,ratio,rate});
          if(!current())return false;
          if(result?.playable){next={...candidate,url};break;}failed.add(line.key);
         }catch{if(!current())return false;failed.add(line.key);}
        }
        if(!current())return false;
        document.dispatchEvent(new CustomEvent('playback-line-failed',{detail:{media}}));
        if(!next){window.OpenStreamLibrary?.availability.record(f.id,'failed');document.querySelector('#watch-player video')?.pause();document.dispatchEvent(new CustomEvent('playback-failed',{detail:{filmId:f.id}}));toast('播放暂时失败，请重试或换一条线路');return false;}
        if(automaticSwitches.size>=100)automaticSwitches.delete(automaticSwitches.keys().next().value);automaticSwitches.set(key,attempts+1);
        if(video)LivePlayback.progress(video.currentTime,video.duration,f.id);
        window.OpenStreamPlayback?.intent({transition:'line',trigger:'recovery',expectedKey:media.episodeKey});
        rememberLinePosition(f,video);preparedLine={filmId:f.id,lineKey:next.line.key,episodeKey:media.episodeKey,url:next.url,at:Date.now()};continuePlayback=true;playbackTrigger='recovery';f.lineIndex=next.i;
        toast('正在切换线路…');render();return true;
       }finally{video?.removeEventListener('timeupdate',restored);if(recoveryTask===task)recoveryTask=null;}
      })();return task.promise;
    }
  };
  document.addEventListener('click',event=>{
    if(event.defaultPrevented||event.metaKey||event.ctrlKey||event.shiftKey||event.altKey||event.button>0)return;
    const link=event.target.closest('[data-playback-intent],[data-action="resume-history"],[data-new-episode],.detail-section [data-action="episode"]');if(!link||(location.hash.startsWith('#player/')&&link.dataset.action==='episode'))return;
    const film=films.find(f=>f.id===link.dataset.id);if(!film)return;
    const mode=link.dataset.playbackIntent|| (link.hasAttribute('data-new-episode')||link.dataset.action==='episode'?'target':'resume');
    if(!LivePlayback.queueContinuation(film.id,mode,Number(link.dataset.newEpisode||link.dataset.value)))return;
    event.preventDefault();event.stopImmediatePropagation();const hash='#player/'+film.id;if(location.hash===hash)render();else location.hash=hash;
  },true);
  document.addEventListener('click',event=>{
    if(!location.hash.startsWith('#player/'))return;
    const next=event.target.closest('.player-next-episode');if(next){if(playbackBusy||event.detail>1){event.preventDefault();event.stopImmediatePropagation();}return;}
    const button=event.target.closest('[data-action="episode"],[data-action="season"]');if(!button)return;
    event.preventDefault();event.stopImmediatePropagation();if(!playbackBusy){const film=films.find(f=>f.id===activePlayback?.filmId),target=button.dataset.action==='season'&&film?seasonEpisode(film,Number(button.dataset.value)):Number(button.dataset.value);LivePlayback.selectEpisode(activePlayback,target);}
  },true);
  const saveVisibleProgress=()=>{
    const video=document.querySelector('#watch-player video');
    if(video&&activePlayback)LivePlayback.progress(video.currentTime,video.duration,activePlayback.filmId);
  };
  window.addEventListener('pagehide',saveVisibleProgress);
  document.addEventListener('visibilitychange',()=>{if(document.hidden)saveVisibleProgress();});
  window.LiveLibrary={async checkUpdates(f){
    const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),12000),copy={...f};delete copy.lines;delete copy.candidates;copy.candidatesComplete=false;
    try{
      await resolveFilm(copy,controller.signal,true);
      if(controller.signal.aborted||!favorites.has(f.id)||!films.includes(f))return;
      f.episodes=copy.episodes;f.linesCheckedAt=copy.linesCheckedAt;
      persist();return f.episodes;
    }finally{clearTimeout(timer);}
  }};
  migrateHistory();
  if(window.OpenStreamFeatures)window.OpenStreamFeatures.ready.then(()=>render());else render();
})();
