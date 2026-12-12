(() => {
  // The manifest and the fallback must describe the same set of classic scripts.
  const manifest=doc=>new Map([...doc.querySelectorAll('meta[name^="feature-v1-"]')].map(m=>[m.name.slice(11),m.content.split(' ')]));
  const initial=manifest(document),loaded=new Map(),tasks=new Map();
  const filename=path=>/^static\/([a-f0-9]{16})\/((?:core\/)?[a-z0-9-]+\.(?:js|css))\?v=\1$/.exec(path)?.[2];
  function resource(path){
    const name=filename(path);
    if(!name)return Promise.reject(Error('资源地址无效'));
    if(loaded.has(name))return loaded.get(name);
    const promise=new Promise((resolve,reject)=>{
      const style=name.endsWith('.css');
      const node=document.createElement(style?'link':'script');
      if(style){node.rel='stylesheet';node.href=path;}
      else{node.async=false;node.src=path;}
      node.onload=resolve;
      node.onerror=()=>{node.remove();loaded.delete(name);reject(Error('资源暂时无法加载'));};
      document.head.append(node);
    });
    loaded.set(name,promise);
    return promise;
  }
  async function start(group){
    const paths=initial.get(group);
    if(!paths?.length)throw Error('页面已更新，请刷新');
    if(group==='player'&&!window.Artplayer&&!document.querySelector('link[data-player-engine]')){
      const preload=document.createElement('link');
      preload.rel='preload';preload.as='script';preload.href='libs/artplayer.min.js?v=5.4.0';
      preload.dataset.playerEngine='';document.head.append(preload);
    }
    const result=await Promise.allSettled(paths.map(resource));
    if(result.every(r=>r.status==='fulfilled'))return;
    // A previous deployment's HTML can outlive its immutable assets. Retry only
    // missing files, once, from a compatible manifest at this origin.
    const response=await fetch('/index.html',{cache:'no-store',redirect:'error',signal:AbortSignal.timeout(8000)});
    if(!response.ok)throw Error('页面已更新，请刷新');
    const fresh=manifest(new DOMParser().parseFromString(await response.text(),'text/html')).get(group);
    if(fresh?.length!==paths.length||fresh.some((path,i)=>!filename(path)||filename(path)!==filename(paths[i])))throw Error('页面已更新，请刷新');
    await Promise.all(fresh.map(resource));
  }
  function ensure(group){
    if(!tasks.has(group))tasks.set(group,start(group).catch(()=>{
      tasks.delete(group);throw Error('暂时无法加载，请重试');
    }));
    return tasks.get(group);
  }
  const notify=()=>toast('暂时无法加载，请重试');
  function settings(){
    void Promise.all([ensure('backup'),ensure('sync')]).catch(notify);
  }
  document.addEventListener('click',event=>{
    if(event.target.closest('[data-action="settings"]'))settings();
  },true);
  const invited=()=>location.hash.startsWith('#sync-pair/');
  window.addEventListener('hashchange',()=>{if(invited())void ensure('sync').catch(notify);});
  let paired=false;
  try{paired=!!localStorage.getItem('openstream_device_sync_v1')||!!sessionStorage.getItem('openstream_sync_recovery_pending');}catch{}
  const ready=paired||invited()?ensure('sync').catch(notify):Promise.resolve();
  window.OpenStreamFeatures={ensure,ready};
})();
