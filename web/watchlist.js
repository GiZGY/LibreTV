(() => {
 const REFRESH=30*60*1000;
 const categories={watching:'在追',planned:'想看',completed:'已看完'};
 let libraryCategory='all',refreshing=false;
 const updateQueue=new Map();
 function finalSeries(f){
  return f.finalEpisodes>0&&f.episodes===f.finalEpisodes&&f.seriesCheckedAt>0&&Date.now()-f.seriesCheckedAt<30*86400000;
 }
 function lastEpisode(f,record){
  if(!watchedComplete(record))return false;
  if(!f.lines?.length||!window.OpenStreamEpisodes)return (record.episode||1)>=(f.episodes||1);
  const key=OpenStreamEpisodes.display(f,record).key;
  return OpenStreamEpisodes.catalog(f).some(item=>item.key===key)&&OpenStreamEpisodes.nextOrdinal(f,{episodeKey:key})===null;
 }
 function category(f,choices=load('watchlist',{})){
  const saved=choices[f.id]?.status;if(categories[saved])return saved;
  const record=historyMetadata[f.id];
  if(!record)return 'planned';
  if(isSeries(f)||f.type==='电视剧')return finalSeries(f)&&lastEpisode(f,record)?'completed':'watching';
  return watchedComplete(record)?'completed':'watching';
 }
 function setCategory(id,status){if(!favorites.has(id)||!categories[status])return;const records=load('watchlist',{});records[id]={status,updatedAt:new Date().toISOString()};save('watchlist',records);render();}
 function progressMarkup(f){
  const record=historyMetadata[f.id];
  if(!record)return '';
  const episode=isSeries(f)?(window.OpenStreamEpisodes?OpenStreamEpisodes.display(f,record).label:'第 '+(record.episode||1)+' 集'):'';
  const position=Number(record.position)||0;
  const completed=watchedComplete(record),update=updatedEpisodeLink(f);
  const label=!completed?'看到 '+playbackTime(position):!isSeries(f)||finalSeries(f)&&lastEpisode(f,record)?'已看完':lastEpisode(f,record)?'已追平':'本集已看完';
  return `<div class="watchlist-progress">${episode?`<span class="watchlist-episode">${esc(episode)}<span class="watchlist-divider"> · </span></span>`:''}<span class="watchlist-position"><span>${esc(label)}</span><a class="text-button watchlist-resume" href="#player/${f.id}" data-action="resume-history" data-id="${f.id}">${completed?'重看':'继续'}</a></span></div>${update?`<div class="watchlist-actions">${update}</div>`:''}`;
 }
 function watchlistCard(f){return card(f).replace('class="poster-card"',`class="poster-card watchlist-item" data-watchlist-id="${f.id}"`).replace(/<\/article>$/,`<div class="watchlist-detail">${progressMarkup(f)}</div></article>`);}
 function eligible(f,choices){
  return favorites.has(f.id)&&(isSeries(f)||f.type==='电视剧')&&!finalSeries(f)&&category(f,choices)!=='completed';
 }
 function freshness(f,records){
  const item=records[f.id];
  return item?.checkedAt&&Date.now()-item.checkedAt<REFRESH?item.state:'unknown';
 }
 function emptyUpdates(all,choices,records){
  const pending=all.filter(f=>historyMetadata[f.id]&&eligible(f,choices));
  if(pending.some(f=>freshness(f,records)==='unknown'))return '还有剧集待检查';
  if(pending.some(f=>freshness(f,records)==='failed'))return '部分剧集暂时无法检查';
  return '暂无更新';
 }
 function libraryMarkup(){
  const all=films.filter(f=>favorites.has(f.id)&&(!window.OPENSTREAM_LIVE||!window.LiveData||LiveData.allowed(f)));
  const choices=load('watchlist',{}),updates=new Set(all.filter(f=>newEpisode(f)).map(f=>f.id));
  const matches=(f,key)=>key==='all'||(key==='updates'?updates.has(f.id):category(f,choices)===key);
  const list=all.filter(f=>matches(f,libraryCategory)).sort((a,b)=>Number(updates.has(b.id))-Number(updates.has(a.id)));
  return `<div class="library-head"><div class="page-title"><h1>我的收藏</h1></div></div><div class="watchlist-filters" role="group" aria-label="收藏分类">${[['all','全部'],['updates','只看有更新'],...Object.entries(categories)].map(([key,label])=>`<button class="chip ${libraryCategory===key?'selected':''}" data-library-category="${key}" aria-pressed="${libraryCategory===key}">${label} <small>${all.filter(f=>matches(f,key)).length}</small></button>`).join('')}</div>${list.length?`<div class="poster-grid watchlist-grid">${list.map(watchlistCard).join('')}</div>`:`<div class="empty"><h2>${all.length?libraryCategory==='updates'?emptyUpdates(all,choices,load('watchlistRefresh',{})):'此分类还没有影片':'还没有收藏'}</h2><a class="primary" href="#discover">探索影片</a></div>`}`;
 }
 function patchProgress(f){
  const target=document.querySelector(`[data-watchlist-id="${f.id}"] .watchlist-detail`),markup=progressMarkup(f);
  if(!target||target.innerHTML===markup)return;
  const template=document.createElement('template');template.innerHTML=markup;
  for(const name of ['.watchlist-progress','.watchlist-actions']){
   const old=target.querySelector(name),next=template.content.querySelector(name);
   if(!next)old?.remove();
   else if(!old)target.append(next);
   else if(!old.isEqualNode(next))old.replaceWith(next);
  }
 }
 async function refreshWatchlist(check,ids=null){
  if(typeof check!=='function')return;
  const choices=load('watchlist',{});
  for(const f of films)if((!ids||ids.has(f.id))&&eligible(f,choices))updateQueue.set(f.id,{f,check});
  if(refreshing)return;refreshing=true;
  const records=load('watchlistRefresh',{});
  try{while(updateQueue.size){
   const [id,job]=updateQueue.entries().next().value;updateQueue.delete(id);const {f,check}=job;
   if(!favorites.has(id))continue;
   if(freshness(f,records)!=='unknown')continue;
   // Route entry triggers one serialized pass; leaving stops work before the next title.
   if(location.hash!=='#library')break;
   try{const result=await check(f);records[f.id]={checkedAt:Date.now(),verifiedAt:Date.now(),episodes:Math.max(1,Number(result)||f.episodes||1),state:'ready'};}catch{records[f.id]={...records[f.id],checkedAt:Date.now(),state:'failed'};}
   if(!favorites.has(id)||!films.includes(f))continue;
   save('watchlistRefresh',records);
   if(location.hash==='#library'){
    if(libraryCategory==='updates'){
     const card=document.querySelector('[data-watchlist-id="'+id+'"]');
     if(!!newEpisode(f)!==!!card){
      if(newEpisode(f)){
       const grid=document.querySelector('.watchlist-grid');
       if(!grid){void render();continue;}
       const template=document.createElement('template');template.innerHTML=watchlistCard(f);
       const addition=template.content.querySelector('[data-watchlist-id="'+id+'"]');
       if(addition)grid.append(addition);
      }else if(card){
       card.remove();
       if(!document.querySelector('[data-watchlist-id]')){void render();continue;}
      }
     }
     const heading=document.querySelector('#main .empty h2');
     if(heading)heading.textContent=emptyUpdates(films,choices,records);
    }
    patchProgress(f);
    const count=document.querySelector('[data-library-category="updates"] small');
    if(count)count.textContent=films.filter(item=>favorites.has(item.id)&&newEpisode(item)).length;
   }
  }}finally{refreshing=false;if(location.hash!=='#library')updateQueue.clear();}
 }
 function observeUpdates(check,signal){
  const observer=new IntersectionObserver(entries=>{const ids=new Set();for(const entry of entries)if(entry.isIntersecting){observer.unobserve(entry.target);ids.add(entry.target.dataset.watchlistId);}if(ids.size)void refreshWatchlist(check,ids);},{rootMargin:'200px'});
  document.querySelectorAll('[data-watchlist-id]').forEach(node=>observer.observe(node));
  signal.addEventListener('abort',()=>{observer.disconnect();updateQueue.clear();},{once:true});
  if(libraryCategory==='updates'){
   // A filtered-out card cannot intersect. Check only the most recent screen of
   // unresolved series on an explicit visit, never sweep the whole collection.
   const records=load('watchlistRefresh',{}),choices=load('watchlist',{}),byId=new Map(films.map(f=>[f.id,f]));
   const ids=history.filter(id=>{
    const f=byId.get(id);return f&&eligible(f,choices)&&freshness(f,records)==='unknown';
   }).slice(0,8);
   if(ids.length)void refreshWatchlist(check,new Set(ids));
  }
 }
 document.addEventListener('click',async event=>{
  const categoryButton=event.target.closest('[data-library-category]');if(categoryButton){libraryCategory=categoryButton.dataset.libraryCategory;await render();document.querySelector(`[data-library-category="${libraryCategory}"]`)?.focus({preventScroll:true});}
 });
 Object.assign(window.OpenStreamLibrary,{category,setCategory,libraryMarkup,refreshWatchlist,observeUpdates});
})();
