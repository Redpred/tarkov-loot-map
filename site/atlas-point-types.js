import {FAMILIES,CONTAINERS,looseMarkerFamily} from './factory-marker-rules.js';
import {createTaskPointIndex,taskPointKeys,taskObjectiveKey,selectTaskObjectives} from './atlas-task-point-index.js';
import {createTaskPointTree} from './atlas-task-point-tree.js';
import {FIGURINE_GROUPS,FIGURINE_GROUP_BY_TEMPLATE} from './atlas-figurines.js';
import {buildFixedKeyIndex,fixedKeyPercent} from './atlas-fixed-keys.js';
import {icon} from './ui-icons.js';
const LOOSE_FAMILIES=FAMILIES,looseFamily=looseMarkerFamily;
const figurineKey=group=>'loose:figurine-'+group.id;
// Grid sizes from the local SPT container templates distinguish otherwise
// identically named weapon boxes without exposing opaque template suffixes.
const CONTAINER_SIZES={'5909d7cf86f77470ee57d75a':'4×4','5909d76c86f77471e53d2adf':'6×3','5909d5ef86f77467974efbd8':'5×2','5909d89086f77472591234a0':'5×5'};

export const POI_TYPES={
  quest_visit:['探索 / 到达','map-quest_objective'],quest_place:['放置 / 藏匿','map-quest_objective'],quest_beacon:['安装标记器','map-quest_objective'],
  quest_item:['任务物品','map-quest_item'],quest_interact:['调查 / 交互','map-quest_objective'],quest_zone:['指定区域目标','map-quest_objective'],quest_flare:['发射信号弹','map-quest_objective'],quest_extract:['任务撤离点','map-quest_objective'],
  extract_pmc:['PMC 撤离点','map-extract_pmc'],extract_scav:['Scav 撤离点','map-extract_scav'],extract_shared:['共同撤离点','map-extract_shared'],
  extract_secret:['秘密撤离点','map-extract_shared'],transit:['地图转移点','map-extract_transit'],locked_door:['上锁的门 / 钥匙','map-lock'],
  spawn_pmc:['PMC 玩家出生候选点','map-spawn_pmc'],spawn_scav:['Scav 玩家出生候选点','map-spawn_scav'],scav_ai:['Scav AI 生成候选点','map-spawn_scav'],
  boss:['BOSS 候选区域','map-spawn_boss'],sniper:['狙击 Scav 候选点','map-spawn_sniper_scav'],
  machinegun:['固定机枪','map-stationarygun'],grenade_launcher:['固定榴弹发射器','map-stationarygun'],stationary:['其他固定武器','map-stationarygun'],
  mine:['地雷 / 定向雷','map-hazard'],sniper_zone:['边界狙击危险区','map-hazard'],
  un_zone:['UN 管制区（PvP S）','map-un-zone'],un_post:['UN 检查站','map-un-post'],
};

export function pointTypeKeys(point,data,mapId=data.map){
  if(point.kind==='poi')return point.quest?taskPointKeys(point):point.poiTypes.map(k=>'poi:'+k);
  if(point.kind==='container')return ['container:'+point.containerTpl];
  const keys=new Set();
  for(const {tpl,weight} of point.candidates||[]){
    if(weight!=null&&!(weight>0))continue;
    const figurine=FIGURINE_GROUP_BY_TEMPLATE.get(tpl);
    if(figurine&&(!figurine.mapId||figurine.mapId===mapId))keys.add(figurineKey(figurine));
    else {
      const family=looseFamily(tpl,data);
      keys.add('loose:'+(family==='figurine'?'other':family));
    }
  }
  // Mixed is a marker appearance, not an item family. A point belongs to
  // every category present in its full eligible root pool.
  return keys.size?[...keys]:['loose:other'];
}

export function buildPointTypes(data,mapId=data.map,fixedKeys=buildFixedKeyIndex(data)){
  const hasLooseLoot=data.points.some(point=>point.kind==='loose');
  const figurines=FIGURINE_GROUPS.filter(group=>hasLooseLoot&&(!group.mapId||group.mapId===mapId)).map(figure=>({
    key:figurineKey(figure),group:'loose',label:figure.label,count:0,figurine:true,
  }));
  const types=new Map(figurines.map(row=>[row.key,row])),members=new Map(),taskIndex=createTaskPointIndex(data);
  for(const p of data.points){
    const keys=pointTypeKeys(p,data,mapId);members.set(p.id,keys);
    for(const key of keys){
      if(!types.has(key)){
        const [group,id]=key.split(':');
        if(group==='quest'){
          const row=taskIndex.byKey.get(key);if(row)types.set(key,{...row,group,label:row.label,count:0});
          else continue;
        }else{
        const containerName=data.items[id]?.zh;
        const label=group==='container'?(CONTAINERS[id]?.[1]||(containerName&&containerName!==id?containerName:`未识别容器 · ${id.slice(-6)}`)):['poi','quest'].includes(group)?POI_TYPES[id]?.[0]:(LOOSE_FAMILIES[id]||LOOSE_FAMILIES.other)[0];
        types.set(key,{key,group,label:CONTAINER_SIZES[id]?`${label}（${CONTAINER_SIZES[id]}）`:label||id,count:0});
        }
      }
      if(p.position&&!p.outsideClientEnvelope&&types.has(key))types.get(key).count++;
    }
  }
  const labels=new Map();for(const t of types.values())if(t.group==='container')labels.set(t.label,(labels.get(t.label)||0)+1);
  for(const t of types.values())if(t.group==='container'&&labels.get(t.label)>1)t.label+=` · ${t.key.slice(-4)}`;
  return {types:[...types.values()],members,taskIndex,figurines,fixedKeys};
}

export const matchesPointTypes=(keys,selected)=>keys.some(key=>selected.has(key));

// Share the same leaves between the broad loot families and the fixed-key
// tree. Clearing one position after selecting all must hide that position.
function fixedKeyChoices(types,members,fixedKeys,selected){
  const families=new Map();
  for(const row of fixedKeys.rows){
    const [family]=members.get(row.point.id)||[];
    if(family){
      if(!families.has(family))families.set(family,[]);
      families.get(family).push(row);
    }
    members.set(row.point.id,[row.key]);
  }
  for(const type of types){
    const choices=families.get(type.key);
    if(!choices)continue;
    if(type.count>choices.length)choices.push({group:'loose',key:'pool:'+type.key});
    // Restore the old single-checkbox preference on first load.
    if(selected.has(type.key))for(const choice of choices)selected.add(choice.key);
  }
  for(const keys of members.values()){
    for(let i=0;i<keys.length;i++)if(families.has(keys[i]))keys[i]='pool:'+keys[i];
  }
  return families;
}

export function createPointTypesUI(data,host,onChange,{foldout,auxHost=host,selection,mapId=data.map,fixedKeys=buildFixedKeyIndex(data),locate,floorName}={}){
  const {types,members,taskIndex,figurines}=buildPointTypes(data,mapId,fixedKeys),selected=selection?.keys||new Set();
  const families=fixedKeyChoices(types,members,fixedKeys,selected);
  const leaves=[...types.flatMap(t=>families.get(t.key)||[t]),...fixedKeys.rows.filter(r=>r.point.unobserved)];
  function selectType(key,value){
    for(const row of families.get(key)||[{key}])value?selected.add(row.key):selected.delete(row.key);
  }
  const notify=()=>{selection?.changed();onChange();};
  const checks=new Map(),parents=new Map();let taskTree,taskContent,taskToggle;
  function groupSection(group,label,rows){
    const section=document.createElement('div');section.className='type-group';
    const heading=document.createElement('div');heading.className='type-group-heading';
    const parent=document.createElement('input');parent.type='checkbox';parent.dataset.typeGroup=group;parent.setAttribute('aria-label',label+'全选');
    const toggle=document.createElement('button');toggle.type='button';toggle.className='type-group-toggle';toggle.textContent=label;toggle.dataset.toggleGroup=group;
    const content=document.createElement('div');content.className='type-group-options';content.id='typeGroup-'+group;content.hidden=true;
    toggle.setAttribute('aria-controls',content.id);toggle.setAttribute('aria-expanded','false');
    heading.append(parent,toggle);section.append(heading,content);parents.set(group,{parent,rows});
    if(foldout)foldout(toggle,content,group);else toggle.onclick=()=>{content.hidden=!content.hidden;toggle.setAttribute('aria-expanded',String(!content.hidden));};
    parent.onchange=()=>{for(const row of rows)parent.checked?selected.add(row.key):selected.delete(row.key);sync();notify();};
    return {section,content,toggle,parent};
  }
  function bindOption(input,row){
    input.type='checkbox';input.dataset.pointType=row.key;checks.set(row.key,input);
    input.onchange=()=>{selectType(row.key,input.checked);sync();notify();};
  }
  function addOptions(content,rows){
    for(const row of rows){
      const label=document.createElement('label');label.className='check type-option';label.title=`全图 ${row.count} 个点位；多类别点位可能重复计数`;
      const input=document.createElement('input');bindOption(input,row);
      const name=document.createElement('b');name.textContent=row.label;
      const count=document.createElement('span');count.textContent=row.count;
      label.append(input,name,count);content.append(label);
    }
  }
  function addFixedKeys(host){
    const {entries,rows}=fixedKeys;
    const tree=groupSection('fixed-keys','固定钥匙',rows);
    tree.section.classList.add('fixed-keys');
    tree.parent.disabled=!rows.length;
    host.append(tree.section);
    const make=(tag,cls,text)=>{
      const el=document.createElement(tag);el.className=cls;
      if(text!=null)el.textContent=text;
      return el;
    };
    if(!rows.length){tree.toggle.disabled=true;tree.toggle.after(make('span','fixed-key-rate','0'));return;}
    function addPoint(host,entry,row,single){
      const {point}=row;
      const line=make('div','fixed-key-line'),check=make('input','');
      bindOption(check,row);
      const button=make('button','fixed-key-locate');button.type='button';
      const floor=floorName?.(point.position);
      const name=single?entry.label:[`点位 ${row.number}`,floor].filter(Boolean).join(' · ');
      const label=single?name:entry.label+' '+name;
      check.setAttribute('aria-label',label);
      button.setAttribute('aria-label','定位'+label);
      button.innerHTML=icon('focus');button.append(make('span','fixed-key-copy',name));
      button.onclick=()=>{selected.add(row.key);sync();notify();locate?.(point);};
      const chance=point.unobserved?'—':single?entry.total:fixedKeyPercent(row.probability);
      line.append(check,button,make('span','fixed-key-rate',chance));host.append(line);
    }
    for(const entry of entries){
      const {tpl,label,groups,rows,total}=entry;
      if(rows.length===1){addPoint(tree.content,entry,rows[0],true);continue;}
      const branch=groupSection('fixed-key-'+tpl,label,rows);
      branch.section.classList.add('fixed-key-branch');
      branch.toggle.replaceChildren(make('span','fixed-key-copy',label),make('small','fixed-key-count',rows.length));
      branch.toggle.after(make('span','fixed-key-rate',total));
      groups.forEach((group,i)=>{
        if(groups.length>1){
          branch.content.append(make('div','fixed-key-source',`第 ${i+1} 组 · ${fixedKeyPercent(group.probability)}`));
        }
        for(const row of group.rows)addPoint(branch.content,entry,row,false);
      });
      tree.content.append(branch.section);
    }
  }
  for(const [group,label] of [['container','可搜刮容器'],['loose','散落物资'],['quest','任务点位'],['poi','特殊点位']]){
    const rows=types.filter(t=>t.group===group).sort((a,b)=>a.label.localeCompare(b.label,'zh-CN'));
    if(!rows.length)continue;
    const {section,content,toggle}=groupSection(group,label,group==='loose'?leaves.filter(t=>t.group==='loose'):rows);
    if(group==='quest'){
      taskContent=content;taskToggle=toggle;
      taskTree=createTaskPointTree({host:content,index:taskIndex,selected,onChange:()=>{sync();notify();}});
    }else{
      if(group==='loose'){
        const toys=groupSection('figurine','玩偶',figurines);
        toys.section.classList.add('figurine-group');
        addOptions(toys.content,figurines);
        content.append(toys.section);
        addFixedKeys(content);
      }
      addOptions(content,rows.filter(row=>!row.figurine));
    }
    (['quest','poi'].includes(group)?auxHost:host).append(section);
  }
  function syncParent(parent,rows){
    const n=rows.filter(t=>selected.has(t.key)).length;
    parent.checked=n>0&&n===rows.length;parent.indeterminate=n>0&&n<rows.length;
  }
  function sync(){
    for(const [key,input] of checks){
      if(!families.has(key)){input.checked=selected.has(key);continue;}
      syncParent(input,families.get(key));
      // Item search also exposes the original, whole-family checkbox.
      if(input.checked)selected.add(key);else selected.delete(key);
    }
    for(const {parent,rows} of parents.values())syncParent(parent,rows);
    taskTree?.sync();
  }
  sync();selection?.subscribe(sync);
  function all(value,groups=['container','loose','quest','poi']){for(const t of leaves)if(groups.includes(t.group))value?selected.add(t.key):selected.delete(t.key);sync();}
  return {selected,types,keys:leaves.map(t=>t.key),fixedKeys,
    matches:p=>matchesPointTypes(members.get(p.id)||[],selected),
    reset(){selected.clear();sync();notify();},
    quests(){all(true,['quest']);},
    taskIndex,
    taskReferences(point){const refs=point.questObjectives||[],active=refs.filter(ref=>selected.has(taskObjectiveKey(ref)));return active.length?active:refs;},
    selectTask(id,{exclusive=false}={}){if(exclusive)all(false,['quest']);const task=taskIndex.byTask.get(id);if(task)selectTaskObjectives(task.objectives,selected,true);else if(!id)all(true,['quest']);sync();notify();if(taskContent){taskContent.hidden=false;taskToggle.setAttribute('aria-expanded','true');taskTree.reveal(id);}},
    search:query=>taskIndex.search(query),
    renderSearch(host,entries){return createTaskPointTree({host,index:taskIndex,selected,entries,search:true,onChange:()=>{sync();notify();}});},
    setType(key,value){selectType(key,value);sync();notify();},
    quick(category){selected.clear();const wanted=new Set(Object.entries(data.items).filter(([,i])=>i.category===category)
      .flatMap(([tpl])=>pointTypeKeys({kind:'loose',candidates:[{tpl}]},data,mapId)));
      for(const t of types)if(wanted.has(t.key))selectType(t.key,true);sync();},
    all
  };
}
