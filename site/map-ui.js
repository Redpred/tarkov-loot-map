import {icon} from './ui-icons.js';
import {mapInterfaceKey,readPagePreferences,savePagePreferences} from './atlas-page-session.js';
import {createFilterMode,checkboxState} from './atlas-point-selection.js';
import {COMPACT_LAYOUT_QUERY,bindVisualViewport,bindCompactHeader,toolbarPopupSpace} from './atlas-layout.js';
import {createFullscreenButton} from './atlas-fullscreen.js';
import {bindMapInteractionGuards} from './atlas-interaction.js';
import {createMapSkinUI} from './atlas-map-skin.js';

// Pure UI composition: the existing data filters and renderer keep their IDs.
export function installMapUI({map,layout,zoom,isFirstPerson,onSkinChange,onFilterMode=()=>{},modelEditing=false}){
  const $=id=>document.getElementById(id);
  document.body.classList.add('map-app');
  bindVisualViewport();
  bindMapInteractionGuards();
  const header=document.querySelector('body>header'),headerToggle=document.createElement('button');
  header.id='mapHeader';headerToggle.id='toggleMapHeader';headerToggle.type='button';
  headerToggle.setAttribute('aria-controls',header.id);
  headerToggle.innerHTML='<svg class="ui-icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="m5 15 7-7 7 7"/></svg>';
  document.body.append(headerToggle);bindCompactHeader({header,button:headerToggle});
  $('leaveFirstPerson').textContent='退出';$('leaveFirstPerson').setAttribute('aria-label','退出第一人称');
  const mapSelect=$('mapSwitch'),switchLabel=document.createElement('label');
  switchLabel.className='map-switch-label';switchLabel.htmlFor='mapSwitch';switchLabel.textContent='切换区域';mapSelect.before(switchLabel);

  const preferenceKey=mapInterfaceKey(map.id),saved=readPagePreferences(preferenceKey);
  const mode=createFilterMode(),search=$('search'),searchWrap=document.createElement('div');searchWrap.className='map-search-field';
  search.before(searchWrap);searchWrap.innerHTML=icon('search');searchWrap.append(search);searchWrap.insertAdjacentHTML('beforeend','<kbd aria-hidden="true">/</kbd>');
  search.placeholder='搜索物品、点位或任务';search.setAttribute('aria-keyshortcuts','/');
  const searchLabel=document.querySelector('label[for="search"]');searchLabel.textContent='查找物品、类型或任务，勾选后显示';
  $('clearSearch').textContent='清除搜索';$('clearSearch').title='清除查找文字，保留勾选';$('searchAmmo')?.remove();
  const filters=$('filterBody'),quick=document.querySelector('.quick');filters.querySelector('.eyebrow')?.remove();
  searchWrap.append($('clearSearch'));
  $('clearSearch').setAttribute('aria-label','清除搜索');
  $('clearSearch').innerHTML=icon('close');
  quick.className='point-shortcuts';
  quick.setAttribute('role','group');quick.setAttribute('aria-label','常用点位');
  const tabs=document.createElement('div');tabs.className='filter-tabs';tabs.setAttribute('role','tablist');tabs.setAttribute('aria-label','点位面板');
  tabs.innerHTML='<button id="filterTab" role="tab" aria-controls="filterPane">点位筛选</button><button id="valueTab" role="tab" aria-controls="valuePane">价值筛选</button><button id="listTab" role="tab" aria-controls="resultsSection">列表 <span id="listCount">—</span></button>';
  filters.prepend(tabs);
  $('listTab').setAttribute('aria-label','点位列表');
  const pane=document.createElement('div');pane.id='filterPane';pane.className='filter-pane';pane.setAttribute('role','tabpanel');pane.setAttribute('aria-labelledby','filterTab');
  const valuesPane=document.createElement('div');valuesPane.id='valuePane';valuesPane.className='filter-pane';valuesPane.setAttribute('role','tabpanel');valuesPane.setAttribute('aria-labelledby','valueTab');
  const values=document.createElement('details');values.id='valueFilterSection';values.className='filter-section';values.open=true;
  const status=document.createElement('div');status.id='valueFilterStatus';status.setAttribute('role','status');valuesPane.append(values,status);
  const resetValue=document.createElement('button');resetValue.id='clearValueFilters';resetValue.className='clear-filter-button';resetValue.textContent='重置条件';
  const clear=document.createElement('button');clear.id='clearPointFilters';clear.type='button';clear.className='clear-filter-button';clear.textContent='清除勾选';clear.title='取消所有点位和物品的勾选，保留目标物品列表';
  filters.append(pane,valuesPane);
  pane.append(searchLabel,searchWrap,quick,$('targetItemSection'),$('myTaskSection'),$('typeSection'));
  $('pointTypes').classList.add('point-type-tree');$('pointTypes').after($('poiCoverage'));
  $('targetItemSection').open=false;$('typeSection').open=true;$('myTaskSection').open=false;
  for(const section of [$('targetItemSection'),$('typeSection'),$('myTaskSection'),values])layout.rememberSection(section);
  $('typeSection').querySelector('summary').innerHTML='点位类型';
  $('selectAllTypes').textContent='全选类型';$('clearAllTypes').textContent='清除类型';
  const actions=document.querySelector('.type-actions');
  const fold=document.createElement('button');fold.type='button';fold.textContent='收起分组';
  fold.onclick=()=>{
    for(const toggle of $('pointTypes').querySelectorAll(':scope > .type-group > .type-group-heading button[aria-expanded="true"]'))toggle.click();
    pane.scrollTop=0;
  };
  actions.append(fold);
  function bindShortcuts(types,selection,onEnable){
    const controls=[];
    for(const [name,test] of [['撤离点',/^poi:extract_/],['出生点',/^poi:spawn_/],['UN 区',/^poi:un_(zone|post)$/],['玩偶',/^loose:figurine-/],['固定钥匙',/^fixed-key:/]]){
      const keys=types.keys.filter(key=>test.test(key));
      if(!keys.length)continue;
      const button=document.createElement('button');button.type='button';button.textContent=name;
      if(name==='UN 区')button.title='显示或隐藏 UN 管制区和检查站';
      button.onclick=()=>{
        const enable=!keys.every(key=>selection.keys.has(key));
        selection.setMany(keys,enable);
        if(enable)onEnable?.(keys);
      };
      quick.append(button);controls.push({keys,button});
    }
    function sync(){
      for(const {keys,button} of controls){
        const {checked,indeterminate}=checkboxState(keys,selection.keys);
        button.setAttribute('aria-pressed',indeterminate?'mixed':String(checked));
      }
      $('clearAllTypes').disabled=selection.keys.size===0;
    }
    selection.subscribe(sync);sync();
  }
  const results=$('resultsSection');results.open=true;results.setAttribute('role','tabpanel');results.setAttribute('aria-labelledby','listTab');
  filters.append(pane,valuesPane,results);
  const footer=document.createElement('div');footer.className='filter-actions';
  const showMap=document.createElement('button');showMap.id='viewMatches';showMap.type='button';
  showMap.disabled=true;showMap.textContent='查看地图';
  footer.append(clear,resetValue,showMap);filters.append(footer);
  const quickResults=document.createElement('button');quickResults.id='quickResults';quickResults.hidden=true;
  quickResults.innerHTML=icon('list')+'点位列表 <b>0</b>';
  quickResults.setAttribute('aria-controls','resultsSection');
  $('leftPanel').after(quickResults);
  quickResults.onclick=()=>{layout.openFilters();showTab('list');};
  $('leftPanelToggle').addEventListener('click',()=>{
    if(!filters.hidden){showTab(mode.mode);pane.scrollTop=0;}
  });
  const resultFloor=document.createElement('select');
  $('exportData').textContent='导出 JSON';
  resultFloor.id='resultFloor';resultFloor.setAttribute('aria-label','按楼层查看点位');
  results.querySelector('.results-title').prepend(resultFloor);
  const preview=document.createElement('div');preview.id='pointPreview';preview.hidden=true;
  preview.setAttribute('role','group');preview.setAttribute('aria-label','已选点位');
  preview.innerHTML='<strong aria-live="polite"></strong><button id="locatePoint">定位</button><button id="inspectPoint">详情</button><button id="dismissPoint" aria-label="取消选择">'+icon('close')+'</button>';
  $('mapSurface').after(preview);
  const back=document.createElement('button');back.id='backToFilters';back.type='button';
  back.innerHTML=icon('arrow')+'<span>返回筛选</span>';
  back.onclick=()=>{layout.openFilters();tabs.querySelector('[aria-selected=true]').focus({preventScroll:true});};
  $('rightPanelToggle').after(back);
  function showTab(name,remember=true){
    if(name==='filter')name='point';const old=mode.mode;mode.select(name);
    pane.hidden=name!=='point';valuesPane.hidden=name!=='value';results.hidden=name!=='list';
    for(const [id,value] of [['filterTab','point'],['valueTab','value'],['listTab','list']]){$(id).setAttribute('aria-selected',String(value===name));$(id).tabIndex=value===name?0:-1;}
    document.body.dataset.filterMode=mode.mode;
    clear.hidden=mode.mode!=='point';resetValue.hidden=mode.mode!=='value';
    back.querySelector('span').textContent=name==='list'?'返回列表':'返回筛选';
    const source=mode.mode==='value'?'价值筛选':'点位筛选';
    $('listTab').title=source+'结果';$('listTab').setAttribute('aria-label',source+'结果列表');
    if(remember)savePagePreferences(preferenceKey,{filterTab:mode.tab,filterMode:mode.mode});
    if(name!=='point')search.dispatchEvent(new Event('blur'));if(old!==mode.mode)onFilterMode(mode.mode);
  }
  $('filterTab').onclick=()=>showTab('point');$('valueTab').onclick=()=>showTab('value');$('listTab').onclick=()=>showTab('list');
  tabs.onkeydown=event=>{if(!['ArrowLeft','ArrowRight','Home','End'].includes(event.key))return;event.preventDefault();const names=['point','value','list'],ids=['filterTab','valueTab','listTab'],at=ids.indexOf(event.target.id),next=event.key==='Home'?0:event.key==='End'?2:(at+(event.key==='ArrowRight'?1:-1)+3)%3;showTab(names[next]);$(ids[next]).focus();};
  mode.select(saved.filterMode==='value'?'value':'point');
  showTab(saved.filterTab==='list'?'list':mode.mode,false);
  const regions=document.createElement('fieldset');regions.innerHTML='<legend>区域名称</legend>';regions.append(document.querySelector('.region-controls'));$('settings-markers').append(regions);
  const arrival=$('showRegionArrival').closest('label'),arrivalRow=document.createElement('div');
  arrivalRow.className='settings-inline';
  arrival.removeAttribute('title');
  arrival.before(arrivalRow);arrivalRow.append(arrival);
  arrivalRow.insertAdjacentHTML('beforeend','<button type="button" class="settings-info" data-settings-tip="regionArrivalHelp" aria-label="区域提示说明" aria-describedby="regionArrivalHelp">?</button><p id="regionArrivalHelp" hidden>靠近已命名的区域时会显示提示，触发范围以区域名称的位置为中心。</p>');
  const tools=document.querySelector('.map-tools'),mapPanel=tools.closest('.map-panel');
  tools.setAttribute('aria-label','地图视图工具');
  const heightDialog=document.createElement('dialog');heightDialog.id='heightDialog';heightDialog.className='height-dialog';heightDialog.setAttribute('aria-labelledby','heightTitle');
  heightDialog.innerHTML='<div class="height-dialog-head"><h2 id="heightTitle">楼层</h2><button id="closeHeight" type="button" aria-label="关闭">×</button></div>';
  $('heightSection').open=true;heightDialog.append($('heightSection'));tools.after(heightDialog);
  $('heightSection').querySelector('label[for="cutHeight"]').firstChild.textContent='全图剖切上限 ';
  const heightButton=document.createElement('button');heightButton.id='openHeight';heightButton.type='button';heightButton.innerHTML=icon('layers')+'<span id="heightButtonLabel">楼层</span>';heightButton.setAttribute('aria-controls','heightDialog');heightButton.setAttribute('aria-expanded','false');heightButton.setAttribute('aria-labelledby','heightButtonLabel');
  function closeHeight(){heightDialog.close();heightButton.setAttribute('aria-expanded','false');}
  function positionToolPopups(){
    const {inset,room}=toolbarPopupSpace(mapPanel.getBoundingClientRect(),header.getBoundingClientRect(),tools.getBoundingClientRect());
    // A mobile keyboard may temporarily hide the toolbar.
    if(!tools.getClientRects().length)return;
    const main=mapPanel.parentElement;
    main.style.setProperty('--map-tools-inset',inset+'px');
    main.style.setProperty('--map-tools-room',room+'px');
    if(heightDialog.open&&!heightButton.getClientRects().length)closeHeight();
  }
  const toolLayout=new ResizeObserver(positionToolPopups);
  for(const node of [tools,mapPanel,header,heightButton])toolLayout.observe(node);
  heightButton.onclick=()=>{
    if(heightDialog.open){closeHeight();return;}
    positionToolPopups();
    heightDialog.show();heightButton.setAttribute('aria-expanded','true');
    const active=heightDialog.querySelector('#floors:not([hidden]) .active, #cutControls:not([hidden]) #cutHeight');
    active?.focus({preventScroll:true});
    active?.scrollIntoView({block:'nearest',inline:'nearest'});
  };
  $('closeHeight').onclick=()=>{closeHeight();heightButton.focus();};heightDialog.addEventListener('keydown',event=>{if(event.key==='Escape'){event.preventDefault();event.stopPropagation();closeHeight();heightButton.focus();}});
  document.addEventListener('pointerdown',event=>{if(heightDialog.open&&!heightDialog.contains(event.target)&&!heightButton.contains(event.target))closeHeight();});

  const measureButton=document.createElement('button');measureButton.id='measureDistance';measureButton.type='button';tools.append(measureButton);
  if(modelEditing){
    const editButton=document.createElement('button');editButton.id='editModels';editButton.type='button';editButton.disabled=true;tools.append(editButton);
  }
  const toolInfo=[['topView','grid','2D','1'],['orbitView','cube','3D','2'],['flyView','fly','自由飞行',''],['resetView','reset','复位','R'],['toggleGeometry','layers','底图',''],['measureDistance','ruler','测距','']];
  if(modelEditing)toolInfo.push(['editModels','edit','模型编辑','']);
  for(const [id,glyph,label,key] of toolInfo){const button=$(id);button.innerHTML=icon(glyph)+`<span>${label}</span>`;button.title=label+(key?`（${key}）`:'');button.setAttribute('aria-label',label);if(key)button.setAttribute('aria-keyshortcuts',key);tools.append(button);}
  $('orbitView').title='3D 场景（2）';$('orbitView').setAttribute('aria-label','3D 场景');
  $('topView').title='2D 地图（1）';
  $('topView').setAttribute('aria-label','2D 地图');
  tools.append(heightButton);
  heightButton.insertAdjacentHTML('beforeend','<b id="currentFloor"></b>');
  const floorBar=document.createElement('div');
  floorBar.className='floor-bar';floorBar.id='floorBar';floorBar.hidden=true;
  floorBar.setAttribute('role','group');floorBar.setAttribute('aria-label','切换楼层');
  document.querySelector('.map-caption').after(floorBar);
  $('floors').addEventListener('click',e=>{if(e.target.dataset.floor)closeHeight();});
  const rotation=document.querySelector('.rotation-tools');
  for(const [label,factor,glyph] of [['缩小',1/1.3,'−'],['放大',1.3,'+']]){
    const button=document.createElement('button');button.type='button';button.textContent=glyph;
    button.className='zoom-control';button.title=label;button.setAttribute('aria-label',label);
    button.onclick=()=>zoom(factor);rotation.append(button);
  }
  tools.insertAdjacentHTML('beforeend',`<button id="focusMap" aria-label="专注地图" aria-pressed="false" title="收起所有面板（H）">${icon('focus')}<span>专注</span></button><button id="openMapHelp" aria-label="操作指南" title="操作指南（?）">${icon('help')}</button>`);
  $('openMapHelp').insertAdjacentHTML('beforeend','<span>操作指南</span>');
  const settings=$('viewSettings');
  const headerTools=document.createElement('div');headerTools.className='header-map-tools';
  const settingsButton=$('openViewSettings');settingsButton.title='地图设置';settingsButton.innerHTML=icon('gear')+'<span>设置</span>';settingsButton.setAttribute('aria-label','地图设置');
  headerTools.append(settingsButton,createMapSkinUI({settings,onChange:onSkinChange}).button);header.append(headerTools);
  tools.append(createFullscreenButton());
  const compact=window.matchMedia(COMPACT_LAYOUT_QUERY),narrowTools=window.matchMedia('(max-width:400px)'),extraTools=document.createElement('div');
  extraTools.id='extraMapTools';extraTools.setAttribute('aria-label','更多地图工具');
  const moreButton=document.createElement('button');moreButton.id='moreMapTools';moreButton.setAttribute('aria-label','更多工具');moreButton.setAttribute('aria-controls',extraTools.id);moreButton.setAttribute('aria-expanded','false');
  moreButton.innerHTML='<span class="more-dots" aria-hidden="true">•••</span><span>更多</span>';tools.append(extraTools,moreButton);
  function closeMore(){if(compact.matches)extraTools.hidden=true;moreButton.setAttribute('aria-expanded','false');}
  function arrangeTools(){
    closeMore();extraTools.hidden=compact.matches;moreButton.hidden=!compact.matches;
    const extraIds=['flyView','resetView','toggleGeometry'];
    if(modelEditing)extraIds.push('editModels');
    extraIds.push('focusMap','openMapHelp');
    for(const id of extraIds)extraTools.append($(id));
    if(compact.matches&&narrowTools.matches)extraTools.append($('fullscreenMap'));
    else tools.insertBefore($('fullscreenMap'),extraTools);
    if(!compact.matches){
      // The screenshot controls are installed after startup. Keep the same order on resize.
      const end=tools.querySelector('.screenshot-tools')||extraTools;
      for(const [id] of toolInfo)tools.insertBefore($(id),end);
      for(const id of ['openHeight','focusMap','fullscreenMap','openMapHelp'])tools.insertBefore($(id),end);
    }else tools.prepend(heightButton);
  }
  moreButton.onclick=()=>{
    if(!extraTools.hidden){closeMore();return;}
    if(heightDialog.open)closeHeight();
    positionToolPopups();
    extraTools.hidden=false;moreButton.setAttribute('aria-expanded','true');
  };
  extraTools.addEventListener('click',event=>{if(event.target.closest('button'))closeMore();});
  tools.addEventListener('click',event=>{if(event.target.closest('button')!==moreButton&&!extraTools.contains(event.target))closeMore();});
  document.addEventListener('pointerdown',event=>{if(!tools.contains(event.target))closeMore();});
  document.addEventListener('keydown',event=>{if(event.key==='Escape'&&compact.matches&&!extraTools.hidden){closeMore();moreButton.focus();}});
  compact.addEventListener('change',arrangeTools);narrowTools.addEventListener('change',arrangeTools);arrangeTools();
  function updateFocusButton(){
    const active=document.body.classList.contains('focus-map'),button=$('focusMap');
    button.setAttribute('aria-pressed',String(active));
    button.querySelector('span').textContent=active?'退出专注':'专注';
    button.setAttribute('aria-label',active?'退出专注':'专注地图');
    button.title=active?'恢复面板（H）':'收起所有面板（H）';
  }
  $('focusMap').onclick=()=>layout.focus();
  const bodyObserver=new MutationObserver(updateFocusButton);
  bodyObserver.observe(document.body,{attributes:true,attributeFilter:['class']});
  updateFocusButton();
  // Mirror visual toggle state for keyboard and screen-reader users.
  const activeObserver=new MutationObserver(()=>{for(const [id] of toolInfo)if(!['resetView','openViewSettings'].includes(id))$(id).setAttribute('aria-pressed',String($(id).classList.contains('active')));});
  for(const [id] of toolInfo)activeObserver.observe($(id),{attributes:true,attributeFilter:['class']});
  for(const [id] of toolInfo)if(!['resetView','openViewSettings'].includes(id))$(id).setAttribute('aria-pressed',String($(id).classList.contains('active')));
  const guide=document.createElement('dialog');guide.className='map-guide';guide.setAttribute('aria-labelledby','guideTitle');
  guide.innerHTML=`<div class="guide-head"><h2 id="guideTitle">操作指南</h2><button id="closeMapHelp" aria-label="关闭操作指南">${icon('close')}</button></div><div class="guide-section"><h3>观察地图</h3><p><span>平移 / 旋转 / 缩放</span><span>左键拖动 / 右键拖动 / 滚轮</span></p><p><span>2D / 3D</span><span><kbd>1</kbd> <kbd>2</kbd></span></p><p><span>复位视角</span><kbd>R</kbd></p><p><span>选中点位 / 定位</span><span>单击 / 双击点位</span></p><p><span>搜索物资</span><kbd>/</kbd></p><p><span>收起 / 恢复面板</span><kbd>H</kbd></p></div><div class="guide-section"><h3>第一人称探索</h3><p><span>移动 / 加速</span><span><kbd>W A S D</kbd> <kbd>Shift</kbd></span></p><p><span>上升</span><span><kbd>E</kbd> <kbd>空格</kbd></span></p><p><span>下降</span><span><kbd>Q</kbd> <kbd>左 Ctrl</kbd></span></p><p><span>转向 / 翻阅详情</span><span>左键拖动 / 滚轮</span></p></div><p class="guide-note">定位点位后，切换第一人称从目标位置进入；复位视角可取消定位。</p>`;
  document.body.append(guide);$('openMapHelp').onclick=()=>guide.showModal();$('closeMapHelp').onclick=()=>guide.close();
  guide.querySelector('.guide-section').insertAdjacentHTML('beforeend','<p><span>测距</span><span>左键标点，右键空白另起一条线，右键标点删除</span></p>');
  for(const section of guide.querySelectorAll('.guide-section'))section.classList.add('desktop-guide');
  guide.querySelector('.guide-head').insertAdjacentHTML('afterend','<div class="guide-section touch-guide"><h3>触屏操作</h3><p><span>平移地图</span><span>单指拖动</span></p><p><span>缩放 / 旋转</span><span>双指捏合 / 双指拖动</span></p><p><span>选中点位 / 定位</span><span>轻点 / 连续轻点两次</span></p><p><span>第一人称</span><span>方向键移动，拖动画面转向</span></p></div>');
  guide.addEventListener('click',event=>{if(event.target!==guide)return;const r=guide.getBoundingClientRect();if(event.clientX<r.left||event.clientX>r.right||event.clientY<r.top||event.clientY>r.bottom)guide.close();});
  document.addEventListener('keydown',event=>{
    if(event.defaultPrevented||event.isComposing||event.ctrlKey||event.metaKey||event.altKey||event.repeat||document.querySelector('dialog[open]')||document.pointerLockElement)return;
    const editing=event.target.closest('input,textarea,select,[contenteditable=true]');
    if(editing){if(event.key==='Escape'&&event.target===search){event.preventDefault();search.value='';search.dispatchEvent(new Event('input',{bubbles:true}));search.blur();}return;}
    if(event.key==='/'){event.preventDefault();layout.openFilters(true);showTab('filter');pane.scrollTop=0;search.focus();search.select();return;}
    if(event.key==='?'){event.preventDefault();guide.showModal();return;}
    if(event.code==='KeyH'){event.preventDefault();layout.focus();return;}
    if(isFirstPerson())return;
    const command={Digit1:'topView',Digit2:'orbitView',KeyR:'resetView'}[event.code];if(command){event.preventDefault();$(command).click();}
  });
  function updateResults({floors,floorId,counts,count,hasSelection}){
    const other=floors.find(f=>counts?.get(f.id));
    const any=count||other;
    clear.disabled=!hasSelection;
    $('listCount').textContent=count;
    $('exportData').disabled=!count;
    quickResults.querySelector('b').textContent=count||'其他层';
    quickResults.hidden=!any;
    resultFloor.hidden=!counts;
    if(counts){
      resultFloor.replaceChildren(...floors.map(f=>new Option(f.name+' · '+(counts.get(f.id)||0)+' 点',f.id,false,f.id===floorId)));
      for(const button of document.querySelectorAll('#floors button,#floorBar button')){
        const total=counts.get(button.dataset.floor)||0;
        const name=floors.find(f=>f.id===button.dataset.floor).name;
        button.title=any?name+' · '+total+' 个点位':name;
        button.setAttribute('aria-label',button.title);
        button.classList.toggle('has-matches',Boolean(total));
        if(total)button.dataset.count=total;else delete button.dataset.count;
      }
    }
    footer.hidden=!any&&!hasSelection&&mode.mode==='point';
    showMap.disabled=!any;
    showMap.dataset.floor=!count&&other?other.id:'';
    const scope=counts?'本层':'';
    if(count)showMap.textContent=count===1?'定位'+scope+'点位':'查看'+scope+' '+count+' 个点位';
    else showMap.textContent=other?'切到'+other.name+' · '+counts.get(other.id)+' 点':'暂无匹配点位';
  }
  return {bindShortcuts,showTab,updateResults,get mode(){return mode.mode;}};
}
