import {test,expect} from '@playwright/test';
import {readFileSync} from 'node:fs';
import {expectMediaFrame} from './media-assertions.mjs';
const {newUI:budget}=JSON.parse(readFileSync(new URL('../../performance-budgets.json',import.meta.url),'utf8'));

test('production entry: cold and warm home, static transfer, long tasks and decoded playback',async({page,browserName})=>{
 const errors=[];page.on('pageerror',error=>errors.push(error.message));
 await page.setViewportSize({width:1440,height:900});
 await page.addInitScript(()=>{
  const p='openstream_live_';
  localStorage.setItem(p+'muted','true');localStorage.setItem(p+'volume','0');
  localStorage.setItem(p+'filmRecords',JSON.stringify([{id:'film-benchmark',name:'播放样本',type:'电影',episodes:1,year:2025,candidatesComplete:true,lines:[{key:'benchmark',sourceKey:'qa',name:'本地线路',episodes:[{name:'正片',url:'/media/sample.mp4'}]}]}]));
  const fetchOriginal=window.fetch;
  window.fetch=async(input,options)=>{
   const url=new URL(input.url||input,location.href);
   if(url.pathname!=='/api/catalog/tmdb'||url.searchParams.get('kind')!=='home')return fetchOriginal(input,options);
   const type=url.searchParams.get('type'),media=type==='电视剧'?'tv':'movie';
   const items=Array.from({length:media==='tv'?20:40},(_,index)=>({id:media+':'+(1000+index),provider:'tmdb',title:type+'样本'+index,type_name:type,year:'2025',rate:'8'}));
   return new Response(JSON.stringify({items}),{headers:{'Content-Type':'application/json'}});
  };
  window.longTasks=null;
  if(PerformanceObserver.supportedEntryTypes?.includes('longtask')){
   window.longTasks=[];
   new PerformanceObserver(list=>window.longTasks.push(...list.getEntries().map(e=>Math.round(e.duration)))).observe({type:'longtask'});
  }
  const observer=new MutationObserver(()=>{
   if(document.querySelector('#hero-slot .film-ribbon-group')&&document.querySelector('#live-tv article')&&document.querySelector('#home-recommendations article')){
    observer.disconnect();requestAnimationFrame(()=>{window.homeAt=Math.round(performance.now());});
   }
  });observer.observe(document,{childList:true,subtree:true});
  document.addEventListener('loadeddata',event=>{
   if(event.target.matches?.('#watch-player video')&&event.target.videoWidth>0)window.frameMs=Math.round(performance.now()-window.startAt);
  },true);
 });
 const readings=[];
 for(const cold of [true,false]){
  if(cold)await page.goto('/#home');else await page.reload();
  await page.waitForFunction(()=>window.homeAt>0);
  const sample=await page.evaluate(()=>{
   const staticFiles=performance.getEntriesByType('resource').filter(e=>new URL(e.name).pathname.startsWith('/static/'));
   return {files:staticFiles.length,transfer:staticFiles.reduce((sum,e)=>sum+e.transferSize,0),home:window.homeAt,longTasks:window.longTasks?.length??null};
  });
  expect(sample.files).toBeGreaterThan(10);
  expect(sample.files).toBeLessThanOrEqual(budget.maxExternalScripts+budget.maxStylesheets);
  await page.evaluate(()=>{window.startAt=performance.now();location.hash='player/film-benchmark';});
  await expectMediaFrame(page);
  const frame=await page.evaluate(()=>window.frameMs);expect(frame).toBeGreaterThan(0);
  readings.push({...sample,frame});
  await page.evaluate(()=>location.hash='home');await expect(page.locator('#hero-slot')).toHaveCount(1);
 }
 if(browserName==='chromium')expect(readings[1].transfer).toBeLessThan(readings[0].transfer);
 expect(errors).toEqual([]);
 console.log('ENTRY_METRICS',JSON.stringify({browserName,readings}));
});
