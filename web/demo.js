// Standalone web/index.html only. The live entry supplies the real catalogue and router.
window.OpenStreamDemo=(()=>{
const films=[
{id:'interstellar',name:'星际穿越',en:'Interstellar',year:2014,genre:'科幻',rating:'9.4',length:'169 分钟',director:'克里斯托弗·诺兰',cast:'马修·麦康纳 / 安妮·海瑟薇',description:'当人类的未来不再属于地球，一群探索者穿越虫洞，寻找新的家园。在时间与宇宙的尽头，爱是唯一能够跨越维度的力量。'},
{id:'dune',name:'沙丘2',en:'Dune: Part Two',year:2024,genre:'科幻',rating:'8.2',length:'166 分钟',director:'丹尼斯·维伦纽瓦',cast:'提莫西·查拉梅 / 赞达亚',description:'保罗来到弗雷曼人的世界，在命运、爱情和权力之间，选择属于自己的道路。沙漠深处，一场改变宇宙的风暴正在酝酿。'},
{id:'inception',name:'盗梦空间',en:'Inception',year:2010,genre:'悬疑',rating:'9.4',length:'148 分钟',director:'克里斯托弗·诺兰',cast:'莱昂纳多·迪卡普里奥 / 约瑟夫·高登-莱维特',description:'梦境可以被进入，记忆可以被改变。一位盗梦者接受了一项危险任务：不是偷取一个想法，而是在潜意识深处种下它。'},
{id:'blade',name:'银翼杀手2049',en:'Blade Runner 2049',year:2017,genre:'科幻',rating:'8.4',length:'164 分钟',director:'丹尼斯·维伦纽瓦',cast:'瑞恩·高斯林 / 哈里森·福特',description:'一段埋藏多年的秘密，让银翼杀手踏上寻找答案的旅途。在霓虹与尘埃之间，何以为人的问题再次浮现。'},
{id:'oppenheimer',name:'奥本海默',en:'Oppenheimer',year:2023,genre:'传记',rating:'8.8',length:'180 分钟',director:'克里斯托弗·诺兰',cast:'基里安·墨菲 / 艾米莉·布朗特',description:'一位物理学家的选择，改变了世界的轨迹。从科学的突破到内心的审判，追寻那个时代留下的回响。'},
{id:'shawshank',name:'肖申克的救赎',en:'The Shawshank Redemption',year:1994,genre:'剧情',rating:'9.7',length:'142 分钟',director:'弗兰克·德拉邦特',cast:'蒂姆·罗宾斯 / 摩根·弗里曼',description:'在高墙之内，安迪与瑞德建立起跨越岁月的友谊。自由也许遥远，但希望始终有自己的方向。'}
];
for(const f of films)f.art='assets/'+f.id+'.jpg';
const sampleShows = [
 ['city','长街来信','电视剧','剧情',2024,12,'7.8','#536c76'],
 ['north','北岸疑云','电视剧','悬疑',2023,8,'8.3','#5b637e'],
 ['summer','夏日慢行','电视剧','爱情',2025,16,'8.0','#b38168'],
 ['island','浮岛旅行记','动漫','奇幻',2024,12,'8.6','#6a8c8a'],
 ['orbit','轨道少年','动漫','科幻',2025,10,'8.1','#7771a6'],
 ['kitchen','周末厨房','综艺','美食',2024,10,'8.2','#b6854f'],
 ['walk','一起去远方','综艺','旅行',2025,8,'8.5','#638870'],
 ['rain','雨夜来客','电影','悬疑',2024,1,'7.9','#62697e'],
 ['return','归途','电影','剧情',2023,1,'8.1','#947b69'],
 ['moon','月面来信','电影','科幻',2025,1,'8.0','#626e83'],
 ['garden','花园日记','电影','爱情',2024,1,'7.6','#ad8b89']
];
for(const [id,name,type,yearGenre,year,count,rating,color] of sampleShows){
 const svg=`<svg xmlns="http://www.w3.org/2000/svg" width="500" height="750"><defs><linearGradient id="g" x2="1" y2="1"><stop stop-color="${color}"/><stop offset="1" stop-color="#18212e"/></linearGradient></defs><rect width="500" height="750" fill="url(#g)"/><circle cx="390" cy="170" r="170" fill="white" opacity=".12"/><path d="M0 560L320 290 500 440V750H0" fill="white" opacity=".08"/><text x="42" y="510" fill="white" font-size="42" font-family="sans-serif">${name}</text><text x="44" y="557" fill="white" opacity=".6" font-size="20">${type} · ${year}</text></svg>`;
 films.push({id,name,en:'',type,genre:yearGenre,year,episodes:count,seasons:count>1?2:1,rating,length:count>1?'每集 45 分钟':'112 分钟',director:'林远',cast:'陈予 / 许宁',description:'一段相遇，改变了原本平静的生活。随着故事展开，每个人都需要面对自己的选择。',art:'data:image/svg+xml;charset=utf-8,'+encodeURIComponent(svg)});
}
const historyExamples={
 interstellar:{watchedAt:new Date(Date.now()-45*60000).toISOString(),position:2906,duration:10140},
 city:{watchedAt:new Date(Date.now()-3*3600000).toISOString(),position:1132,duration:2700,season:1,episode:5},
 kitchen:{watchedAt:new Date(Date.now()-26*3600000).toISOString(),position:3870,duration:5400,season:1,episode:3},
 island:{watchedAt:new Date(Date.now()-3*86400000).toISOString(),position:1420,duration:1440,season:2,episode:8},
 dune:{watchedAt:new Date(Date.now()-8*86400000).toISOString(),position:9960,duration:9960}
};
function seedHistory(){
 if(load('historyExamplesV2',false))return;
 history=[...new Set([...history,...Object.keys(historyExamples)])];
 save('history',history);save('historyMetadataV2',historyMetadata);save('historyExamplesV2',true);
}
function home(){return `<div id="hero-slot">${heroMarkup(films.filter(f=>(f.type||'电影')==='电影'&&Number(f.rating)>=7))}</div><div class="section-head"><h2>推荐影片</h2><a class="text-button" href="#discover">发现更多 ${icon('arrow')}</a></div><div class="filter-tabs">${chips(['全部','科幻','悬疑','剧情','传记'],homeGenre,'home')}</div><div id="home-recommendations" class="poster-grid">${films.filter(f=>(f.type||'电影')==='电影').map(f=>card(f).replace('<article class="poster-card"',`<article data-home-genre="${esc(f.genre)}" ${homeGenre!=='全部'&&f.genre!==homeGenre?'hidden':''} class="poster-card"`)).join('')}</div><div class="section-head"><h2>剧集与动漫</h2></div>${grid(films.filter(f=>['电视剧','动漫'].includes(f.type)))}<div class="section-head"><h2>综艺</h2></div>${grid(films.filter(f=>f.type==='综艺'))}`;}
function discover(){
  let list=films.filter(f=>(filters.genre==='全部'||f.genre===filters.genre)&&(filters.year==='全部'||String(f.year)===filters.year)&&(f.type||'电影')===filters.type);
  if(filters.sort==='评分最高')list.sort((a,b)=>b.rating-a.rating);
  if(filters.sort==='最新上映')list.sort((a,b)=>b.year-a.year);
  const years=['全部',...Array.from({length:new Date().getFullYear()-1990+1},(_,i)=>String(new Date().getFullYear()-i))];
  const pages=Math.max(1,Math.ceil(list.length/6));discoverPage=Math.min(discoverPage,pages);
  const active=filters.genre!=='全部'||filters.year!=='全部'||filters.type!=='电影'||filters.sort!=='精选';
  return `<div class="discovery-heading"><h1>探索影片</h1><button class="text-button" data-action="reset" ${active?'':'disabled'}>重置筛选</button></div><div class="discovery-filters">${filterStrip('分类','type',['电影','电视剧','动漫','综艺','纪录片'])}${filterStrip('题材','genre',['全部','科幻','悬疑','剧情','传记','喜剧','爱情','动作','冒险','惊悚','犯罪','动画','战争','历史','奇幻','家庭','美食','旅行'])}${filterStrip('年份','year',years)}</div><div class="results-head discovery-results"><span>${list.length} 部影片</span><div class="sort-options" role="group" aria-label="排序">${chips(['精选','最新上映','评分最高'],filters.sort,'sort')}</div></div>${grid(list.slice((discoverPage-1)*6,discoverPage*6))}<div class="pagination"><button data-action="page" data-value="-1" ${discoverPage===1?'disabled':''}>上一页</button><span>第 ${discoverPage} / ${pages} 页</span><button data-action="page" data-value="1" ${discoverPage===pages?'disabled':''}>下一页</button></div>`;
}

function library(){let list=films.filter(f=>favorites.has(f.id));return `<div class="page-title"><h1>我的收藏</h1></div><div class="results-head"><span>${list.length} 部影片</span></div>${list.length?grid(list):'<div class="empty"><h2>还没有收藏</h2><a class="primary" href="#discover">探索影片</a></div>'}` }
function render(){let [page='home',id='']=(location.hash.slice(1)||'home').split('/');let f=films.find(x=>x.id===id);document.querySelectorAll('[data-nav]').forEach(a=>a.classList.toggle('active',a.dataset.nav===page));$('#crumb').textContent=({home:'发现 / 为你推荐',discover:'发现 / 全部影片',library:'我的空间 / 收藏',history:'我的空间 / 观看历史',detail:'发现 / 影片详情',player:'正在观看',search:'发现 / 搜索',about:'关于 OpenStream'})[page]||'发现';if(page==='home')$('#main').innerHTML=home();else if(page==='discover')$('#main').innerHTML=discover();else if(page==='library')$('#main').innerHTML=library();else if(page==='history')$('#main').innerHTML=historyPage();else if(['detail','player'].includes(page)&&f)$('#main').innerHTML=page==='detail'?detail(f):player(f);else if(page==='search'){let q;try{q=decodeURIComponent(id)}catch{q=''}$('#search').value=q;let list=films.filter(f=>(f.name+f.en+f.director).toLowerCase().includes(q.toLowerCase()));$('#main').innerHTML=`<div class="page-title"><h1>搜索结果</h1><p>“${esc(q)}” · 找到 ${list.length} 部影片</p></div>${grid(list)}`}else if(page==='about')$('#main').innerHTML='<article class="article"><div class="page-title"><h1>关于 OpenStream</h1></div><p>OpenStream 提供影片搜索、分类浏览与播放功能。</p><h2>隐私</h2><p>收藏和偏好仅保存在当前浏览器，不向服务器发送。</p><h2>内容与版权</h2><p>电影海报和剧照用于本地界面展示，版权归各自权利方所有。影片资料与图片来源：TMDB。OpenStream 不属于 TMDB 官方产品。</p></article>';else $('#main').innerHTML=missingPage();document.title=(f?f.name+' · ':'')+'OpenStream';setupHeroRibbon();if(page==='discover')observeFilterStrips();}
return {films,historyExamples,seedHistory,render,favorites:['interstellar','blade'],history:['interstellar','dune']};
})();
