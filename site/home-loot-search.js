import {icon} from './ui-icons.js';
import {replacePageUrl} from './atlas-page-session.js';
import {searchableItems,matchLoot,exactLoot,pointResults,compareMaps,formatChance} from './loot-search-data.js';

const $=id=>document.getElementById(id);
const el=(tag,cls,text)=>{
  const node=document.createElement(tag);
  if(cls)node.className=cls;
  if(text!=null)node.textContent=text;
  return node;
};
function action(text,onclick,cls=''){
  const button=el('button',cls,text);
  button.type='button';button.onclick=onclick;
  return button;
}
function picture(item){
  const box=el('span','loot-icon');
  box.innerHTML=icon('box');
  if(item.icon){
    const img=new Image();img.alt='';img.loading='lazy';img.src=item.icon;
    img.onerror=()=>{box.innerHTML=icon('box');};
    box.replaceChildren(img);
  }
  return box;
}
function itemTitle(item){
  const label=el('span','loot-name');
  label.append(el('strong','',item.name));
  if(item.en)label.append(el('small','',item.en));
  return label;
}
function moreRows(host,rows,render,initial,step){
  let shown=0;
  const more=action('更多',()=>append(step),'loot-more');
  function append(n){
    const next=rows.slice(shown,shown+n).map((row,i)=>render(row,shown+i));
    const moveFocus=document.activeElement===more;
    more.remove();host.append(...next);shown+=next.length;
    if(shown<rows.length){
      more.textContent='再显示 '+Math.min(step,rows.length-shown)+' 项';
      host.append(more);
    }
    if(moveFocus)next[0]?.focus({preventScroll:true});
  }
  append(initial);
}

// Only the catalogue, one item shard and the expanded maps are needed.
export function setupLootSearch(maps){
  const form=$('lootSearchForm'),input=$('lootSearch'),clear=$('clearLootSearch'),results=$('lootResults');
  const mapById=new Map(maps.map(map=>[map.id,map])),files=new Map();
  let catalog,timer,revision=0;
  function load(name){
    if(!files.has(name)){
      if(files.size>=12)files.delete(files.keys().next().value);
      const request=fetch('data/loot-search/'+name+'.json').then(r=>{
        if(!r.ok)throw Error(name);
        return r.json();
      }).catch(error=>{files.delete(name);throw error;});
      files.set(name,request);
    }
    return files.get(name);
  }
  function saveSelection(tpl,map){
    const url=new URL(location.href);
    for(const [key,value] of [['loot',tpl],['lootMap',map]]){
      if(value)url.searchParams.set(key,value);else url.searchParams.delete(key);
    }
    if(url.href!==location.href)replacePageUrl(url);
  }
  function searchMode(active){
    $('maps').hidden=active;form.closest('.directory-banner').classList.toggle('searching',active);
    $('directoryTitle').textContent=active?'物资搜索':'选择地图';
    clear.hidden=results.hidden=!active;
    if(!active)$('directoryStatus').textContent=maps.length+' 张地图';
    results.replaceChildren();
  }
  function reset(){
    revision++;clearTimeout(timer);input.value='';searchMode(false);saveSelection();
    input.focus({preventScroll:true});
  }
  function message(host,text,retry){
    const note=el('div','loot-message',text);note.setAttribute('role','status');
    if(retry)note.append(action('重试',retry));
    host.replaceChildren(note);
  }
  function mapRow(item,record,index,open){
    const map=mapById.get(record.id),box=el('details','loot-map'),head=el('summary');
    box.dataset.map=record.id;
    const name=el('span','loot-map-name');
    if(map.preview){
      const img=new Image();img.alt='';img.src=map.preview.file;img.loading='lazy';name.append(img);
    }
    name.append(el('strong','',map.name),el('small','',record.count.toLocaleString()+' 个点位'));
    const chance=record.logMiss!=null?'>99.99%':formatChance(record.probability);
    const percent=el('strong','loot-rate',chance);
    if(record.partial)percent.prepend(el('small','','已知点估算'));
    head.append(el('span','loot-rank',String(index+1).padStart(2,'0')),name,percent);
    head.insertAdjacentHTML('beforeend',icon('chevron'));
    const points=el('div','loot-points');
    box.append(head,points);
    function row(p,i){
      const link=el('a','loot-point'),url=new URL(map.href,location.href);
      url.searchParams.set('loot',item.tpl);url.searchParams.set('lootPoint',p.id);
      link.href=url.href;
      const label=el('span','loot-place');
      label.append(el('b','',p.name),el('small','',[p.floor,p.area].filter(Boolean).join(' · ')));
      const locate=el('span','loot-locate','定位');locate.insertAdjacentHTML('afterbegin',icon('focus'));
      link.append(el('span','loot-no',String(i+1).padStart(2,'0')),label,el('b','loot-odds',formatChance(p.probability)),locate);
      link.setAttribute('aria-label',map.name+'点位 '+(i+1)+'，'+label.textContent+'，刷新率 '+formatChance(p.probability)+'，定位');
      return link;
    }
    async function expand(){
      message(points,'正在加载点位…');
      try{
        const data=await load(map.id);
        if(!box.isConnected)return;
        const rows=pointResults(data,record.hits);
        if(rows.length!==record.count)throw Error('Index mismatch');
        const header=el('div','loot-point-head');
        header.append(el('span','','点位与楼层'),el('span','','单点刷新率'));
        points.replaceChildren(header);
        moreRows(points,rows,row,5,30);
      }catch{files.delete(map.id);message(points,'点位读取失败',expand);}
    }
    box.ontoggle=()=>{
      if(!box.isConnected||!box.open)return;
      if(!points.hasChildNodes())expand();
    };
    box.open=open;
    return box;
  }
  function options(matches){
    const choices=el('div','loot-choices');
    const heading=el('p','loot-count',matches.length.toLocaleString()+' 件匹配物资');
    heading.setAttribute('role','status');
    results.replaceChildren(heading,choices);
    moreRows(choices,matches,item=>{
      const button=action('',()=>choose(item),'loot-choice');
      button.append(picture(item),itemTitle(item));button.insertAdjacentHTML('beforeend',icon('arrow'));
      return button;
    },24,40);
  }
  async function choose(item,expanded,typing=false){
    clearTimeout(timer);
    const current=++revision;
    if(!typing){input.value=item.name;input.blur();}
    saveSelection(item.tpl,expanded);
    const body=el('div','loot-ranking'),top=el('div','loot-selected');
    top.append(picture(item),itemTitle(item));
    const hint=el('details','loot-help');
    const info=el('summary','','概率说明');info.insertAdjacentHTML('beforeend',icon('help'));
    hint.append(info,el('p','','单局刷新率估算一局中至少出现一次该物资的概率。概率相同时，点位多的地图排在前面。互斥位置合并计算，其余点位按独立事件估算。未知点位不参与计算，实际对局可能有差异。'));
    const count=el('span','loot-count');
    top.append(count,hint);
    results.replaceChildren(top,body);
    message(body,'正在比较地图…');
    try{
      const records=(await load('items-'+item.shard))[item.tpl];
      if(current!==revision)return;
      const ranking=records.filter(r=>mapById.has(r.id)).sort(compareMaps);
      if(expanded&&!ranking.some(r=>r.id===expanded))expanded=null;
      count.textContent=ranking.length+' 张地图';
      const header=el('div','loot-rank-head');
      header.append(el('span','','地图排名'),el('span','','单局刷新率 ↓'));
      body.replaceChildren(header,...ranking.map((r,i)=>mapRow(item,r,i,expanded?r.id===expanded:i===0)));
      $('directoryStatus').textContent=item.name+'，'+count.textContent;
    }catch{
      if(current===revision)message(body,'物资数据读取失败',()=>choose(item,expanded));
    }
  }
  async function search(submit=false,initial=null){
    clearTimeout(timer);
    const current=++revision,query=input.value.trim();
    if(!query&&!initial){reset();return;}
    searchMode(true);
    try{
      if(!catalog){
        message(results,'正在读取物资目录…');
        catalog=searchableItems((await load('catalog')).items);
      }
      if(current!==revision)return;
      if(initial){
        const item=catalog.find(i=>i.tpl===initial);
        if(item){await choose(item,new URL(location.href).searchParams.get('lootMap'));return;}
        reset();return;
      }
      const matches=matchLoot(catalog,query);
      if(!matches.length)message(results,'没有匹配的物资');
      else if(matches.length===1||(exactLoot(matches[0],query)&&!exactLoot(matches[1],query))){
        await choose(matches[0],null,!submit);
      }else{options(matches);if(submit)input.blur();}
    }catch{if(current===revision)message(results,'物资目录读取失败',()=>search(submit,initial));}
  }
  input.oninput=event=>{
    revision++;clearTimeout(timer);saveSelection();
    if(!input.value.trim()){searchMode(false);return;}
    if(!event.isComposing)timer=setTimeout(()=>search(),130);
  };
  form.onsubmit=e=>{e.preventDefault();search(true);};
  clear.onclick=reset;
  document.addEventListener('pointerdown',e=>{
    const hint=results.querySelector('.loot-help[open]');
    if(hint&&!hint.contains(e.target))hint.open=false;
  });
  // Capture before the retained map intercepts navigation in the document.
  window.addEventListener('click',e=>{
    const link=e.target.closest('.loot-point');
    if(link){
      const url=new URL(link.href);
      saveSelection(url.searchParams.get('loot'),link.closest('.loot-map').dataset.map);
    }
  },true);
  document.addEventListener('keydown',e=>{
    if(e.isComposing||e.ctrlKey||e.altKey||e.metaKey||document.querySelector('dialog[open]'))return;
    if(e.key==='Escape'&&results.querySelector('.loot-help[open]')){
      e.preventDefault();results.querySelector('.loot-help[open]').open=false;
    }else if(e.key==='/'&&!e.target.closest('input,select,textarea,[contenteditable]')){
      e.preventDefault();input.focus();input.select();
    }else if(e.key==='Escape'&&!results.hidden){e.preventDefault();reset();}
    else if(['ArrowDown','ArrowUp'].includes(e.key)&&(e.target===input||e.target.closest('.loot-choice'))){
      const choices=[...results.querySelectorAll('.loot-choice')];
      if(!choices.length)return;
      e.preventDefault();
      const next=choices.indexOf(e.target)+(e.key==='ArrowDown'?1:-1);
      (choices[next]||input).focus();
    }
  });
  const initial=new URL(location.href).searchParams.get('loot');
  if(initial)search(true,initial);
  else if(input.value.trim())search();
}

