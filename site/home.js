import {setupLootSearch} from './home-loot-search.js';
import {installPageBridge,readPagePreferences,savePagePreferences} from './atlas-page-session.js';
import {icon} from './ui-icons.js';
import {createMapCacheReader,formatCacheBytes} from './atlas-map-cache.js';
import {updateHomeCache} from './atlas-map-cache-ui.js';
import {createViewSettingsUI} from './atlas-view-settings.js';
import {readHomeViewSettings,saveHomeViewSettings} from './atlas-view-preferences.js';
import {managedResources} from './atlas-managed-resources.js';
import {localResources} from './atlas-local-resources.js';

installPageBridge();
const $=id=>document.getElementById(id);
const esc=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
let refreshHomeCache=()=>{};
const settings=readHomeViewSettings();
const viewUI=createViewSettingsUI({home:true,settings,onChange:key=>{
  $('homeSettingsNotice').textContent=saveHomeViewSettings(settings,key)?'已保存 · 进入地图时生效':'当前浏览器无法保存设置，请允许网站存储后重试。';
},onSceneryApplied(){
  $('homeSettingsNotice').textContent='已保存 · 进入地图时生效';refreshHomeCache();
}});
$('openHomeSettings').onclick=()=>viewUI.open();

const containers=map=>(map.stats?.containers||0)+(map.stats?.clientOnlyContainers||0);
function mapCard(map,index){
  const tag=map.ready?'a':'div',id=esc(map.id),name=esc(map.name);
  const preview=map.preview?`${map.preview.file}?v=${map.preview.sha256}`:'';
  const stat=(glyph,value,unit)=>`<span>${icon(glyph)}${unit} <b>${value.toLocaleString()}</b></span>`;
  return `<article class="map-card${map.ready?'':' pending'}" data-map-id="${id}" style="--i:${index}">
    <${tag} ${map.ready?`href="${esc(map.href)}"`:''} class="map-card-link" aria-label="${name}${map.ready?'':'（准备中）'}" aria-describedby="stats-${id} cache-${id}">
      <div class="card-visual">${preview?`<img src="${esc(preview)}" alt="${name}全景俯视图" width="1440" height="960" loading="${index<4?'eager':'lazy'}" decoding="async">`:''}</div>
      <div class="card-title"><h2>${name}</h2><span lang="en">${esc(map.en)}</span></div>
      <div class="card-stats" id="stats-${id}">${stat('scatter',map.stats?.loose||0,'散落')}${stat('box',containers(map),'容器')}${stat('tasks',map.quests||0,'任务')}</div>
      ${map.ready?icon('arrowUp'):'<span class="card-status">准备中</span>'}
    </${tag}>
    <div class="cache-control">
      <button class="card-storage" type="button" aria-label="${name}资源状态" aria-controls="cache-${id}" aria-expanded="false">${icon('disk')}</button>
      <div class="card-cache" id="cache-${id}" data-cache-map="${id}" hidden><span class="card-cache-status">读取缓存中…</span><span class="card-cache-size"></span><small class="card-cache-detail"></small></div>
    </div>
  </article>`;
}

function setupDirectory(maps){
  const grid=$('maps'),sort=$('mapSort'),viewKey='atlas-directory-v1';
  const views=document.querySelectorAll('.directory-views button');
  const cards=new Map([...grid.children].map(card=>[card.dataset.mapId,card]));
  const metric={loose:m=>m.stats?.loose||0,containers,quests:m=>m.quests||0};
  let expanded;
  function orderCards(){
    const by=metric[sort.value];
    const ordered=by?[...maps].sort((a,b)=>by(b)-by(a)):maps;
    grid.replaceChildren(...ordered.map(map=>cards.get(map.id)));
  }
  function setView(value){
    const view=value==='list'?'list':'grid';
    grid.dataset.view=view;
    for(const button of views)button.setAttribute('aria-pressed',String(button.dataset.view===view));
  }
  function restoreView(){setView(readPagePreferences(viewKey).view);}
  restoreView();
  sort.onchange=orderCards;
  for(const button of views)button.onclick=()=>{
    const view=button.dataset.view;
    setView(view);
    if(!savePagePreferences(viewKey,{view}))$('directoryStatus').textContent='浏览器未允许保存偏好';
  };
  window.addEventListener('pageshow',e=>{if(e.persisted){restoreView();orderCards();}});
  window.addEventListener('storage',e=>{if(e.key===viewKey||e.key===null)restoreView();});

  function positionCache(){
    if(!expanded)return;
    const popup=$(expanded.getAttribute('aria-controls'));
    const box=expanded.parentElement.getBoundingClientRect();
    const bottom=document.querySelector('.site-footer')?.getBoundingClientRect().top||innerHeight;
    const flip=box.bottom+popup.offsetHeight+10>bottom&&box.top>popup.offsetHeight+10;
    popup.classList.toggle('above',flip);
    const left=Math.min(box.left,document.documentElement.clientWidth-popup.offsetWidth-12);
    popup.style.left=Math.round(Math.max(left,12)-box.left)+'px';
  }
  const cacheObserver=new ResizeObserver(positionCache);
  window.addEventListener('resize',positionCache);
  function toggleCache(button){
    if(expanded){
      cacheObserver.disconnect();
      $(expanded.getAttribute('aria-controls')).hidden=true;
      expanded.setAttribute('aria-expanded','false');
    }
    expanded=button===expanded?null:button;
    if(expanded){
      $(expanded.getAttribute('aria-controls')).hidden=false;
      expanded.setAttribute('aria-expanded','true');
      cacheObserver.observe($(expanded.getAttribute('aria-controls')));
      positionCache();
      refreshHomeCache();
    }
  }
  grid.addEventListener('click',event=>{
    const button=event.target.closest('.card-storage');
    if(button)toggleCache(button);
  });
  for(const type of ['pointerdown','focusin'])document.addEventListener(type,e=>{
    if(expanded&&!expanded.parentElement.contains(e.target))toggleCache();
  });
  document.addEventListener('keydown',e=>{
    if(e.isComposing||e.ctrlKey||e.metaKey||e.altKey||document.querySelector('dialog[open]'))return;
    if(e.key==='Escape'&&expanded){expanded.focus();toggleCache();}
  });
}

try{
  const response=await fetch('data/atlas-catalog.json');
  if(!response.ok)throw new Error('地图加载失败，请刷新重试。');
  const {maps}=await response.json();
  if(!Array.isArray(maps)||!maps.length)throw new Error('暂无可用地图，请稍后重试。');
  $('maps').innerHTML=maps.map(mapCard).join('');
  setupDirectory(maps);
  setupLootSearch(maps);
  const reader=createMapCacheReader();let refreshing=false,lastLocalScan=0,localMapInfo=[];
  const refresh=async()=>{if(refreshing||document.hidden)return;refreshing=true;try{
    updateHomeCache(await reader.read(),document);
    const info=await managedResources.stats();
    if(info.mode==='managed'){
      if(Date.now()-lastLocalScan>30000){localMapInfo=(await managedResources.stats({scan:true})).maps;lastLocalScan=Date.now();}
      for(const row of document.querySelectorAll('[data-cache-map]')){const map=localMapInfo.find(map=>map.mapId===row.dataset.cacheMap);
        row.querySelector('.card-cache-status').textContent=info.needsPermission?'本地目录需要授权':map?.bytes?'本地目录已有资源':'本地资源待下载';
        row.querySelector('.card-cache-size').textContent=map?.bytes?`已存 ${formatCacheBytes(map.bytes)}`:'';
        row.querySelector('.card-cache-detail').textContent='进入地图时校验并补充缺失资源';
      }
    }else if(info.mode==='client'){
      for(const row of document.querySelectorAll('[data-cache-map]')){row.querySelector('.card-cache-status').textContent='客户端本地资源';row.querySelector('.card-cache-size').textContent='';row.querySelector('.card-cache-detail').textContent='优先读取本地，缺失时下载';}
    }else if(info.mode==='manual'){
      const local=await localResources.stats();
      for(const row of document.querySelectorAll('[data-cache-map]')){const packs=local.packs.filter(pack=>pack.mapId===row.dataset.cacheMap);if(!packs.length)continue;
        row.querySelector('.card-cache-status').textContent=local.connected?'已关联只读资源包':'资源包需要重新授权';
        row.querySelector('.card-cache-size').textContent='';row.querySelector('.card-cache-detail').textContent='进入地图时核对版本与完整性';
      }
    }
  }finally{refreshing=false;}};
  refreshHomeCache=()=>{lastLocalScan=0;reader.invalidate();void refresh();};
  // Scanning the whole managed directory is only useful while a status
  // popover is open. The settings dialog maintains its own inventory.
  const statusOpen=()=>$('maps').querySelector('.card-storage[aria-expanded="true"]');
  let timer;
  const resume=()=>{
    clearInterval(timer);
    if(statusOpen())refreshHomeCache();
    timer=setInterval(()=>{if(statusOpen())void refresh();},5000);
  };
  resume();
  window.addEventListener('pagehide',()=>clearInterval(timer));
  window.addEventListener('pageshow',resume);
  window.addEventListener('storage',event=>{if(event.key==='atlas-managed-directory-epoch'||event.key==='atlas-local-directory-epoch')refreshHomeCache();});
  document.addEventListener('visibilitychange',()=>{if(!document.hidden&&statusOpen()){reader.invalidate();void refresh();}});
  document.getElementById('viewSettings').addEventListener('close',refreshHomeCache);
}catch(error){
  $('error').hidden=false;
  $('error').textContent=error instanceof TypeError?'地图加载失败，请检查网络后刷新。':error.message;
}finally{
  $('loading').hidden=true;
  $('maps').setAttribute('aria-busy','false');
}
