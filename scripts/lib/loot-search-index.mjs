import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import {floorLookup} from '../../site/atlas-floor-lookup.js';
import {buildFixedKeyIndex} from '../../site/atlas-fixed-keys.js';
import {mapChance,pointResults,compareMaps,shardCount} from '../../site/loot-search-data.js';

const read=file=>JSON.parse(fs.readFileSync(file,'utf8'));
async function describeLocation(site,id){
  const dir=path.join(site,'images',id==='factory'?'factory-floors':'map-floors/'+id);
  const reg=read(path.join(dir,'registration.json'));
  const floors=reg.floors||['地下1层','1层','2层','3层'].map((name,i)=>({id:['basement','first','second','third'][i],name}));
  const labels=read(path.join(site,'data',id+'-regions.json')).labels.filter(l=>l.position&&l.kind!=='road');
  let w,h,samples,heights;
  if(reg.floors){
    heights=[];
    for(const floor of floors){
      const {data,info}=await sharp(path.join(dir,floor.id+'-height.png')).raw().toBuffer({resolveWithObject:true});
      w=info.width;h=info.height;
      const codes=new Uint16Array(w*h);
      for(let i=0;i<codes.length;i++)codes[i]=data[i*info.channels]*256+data[i*info.channels+1];
      heights.push(codes);
    }
  }else{
    const {data,info}=await sharp(path.join(dir,'support.png')).extractChannel(0).raw().toBuffer({resolveWithObject:true});
    w=info.width/2;h=info.height/2;samples=data;
  }
  const {floorAt}=floorLookup(reg,floors,w,h,heights,samples);
  return pos=>{
    const floor=floors.find(f=>f.id===floorAt(pos))?.name.replaceAll(' ','');
    let nearest,distance=55;
    for(const label of labels){
      const d=Math.hypot(pos.x-label.position.x,pos.z-label.position.z);
      if(d<distance){nearest=label.name;distance=d;}
    }
    return {floor,area:nearest?nearest+'附近':undefined};
  };
}

export function createLootSearchBuilder(root,commit){
  const site=path.join(root,'site'),dir=path.join(site,'data/loot-search');
  const icons=['factory/manifest','items/manifest','items/spt-extras'].map(file=>read(path.join(site,'data/icons',file+'.json'))).reverse();
  const output=new Map(),items=new Map();
  async function addMap(map,data,snapshot,records,models){
    const locate=await describeLocation(site,map.id),fixed=buildFixedKeyIndex(data);
    const groups=[],modelIds=new Map(),byItem=new Map(),exclusive=new Map();
    // All members of a shared pool are stored only once, even when the
    // same container can supply hundreds of different templates.
    function addGroup(key,chances){
      if(modelIds.has(key))return groups[modelIds.get(key)];
      const index=groups.length;
      groups.push([]);modelIds.set(key,index);
      for(const [tpl,chance] of chances){
        if(chance===0)continue;
        if(!byItem.has(tpl))byItem.set(tpl,[]);
        byItem.get(tpl).push(index,chance);
      }
      return groups[index];
    }
    for(const point of [...data.points,...fixed.extraPoints]){
      const {id,kind,position}=point;
      if(!position||point.outsideClientEnvelope||point.active===false||!['loose','container'].includes(kind))continue;
      const key=fixed.byPoint.get(id);
      const spawn=key?key.row.probability:snapshot[id]?.probability;
      if(spawn===0)continue;
      const modelId=records[id]?.model;
      let group;
      if(key)group=addGroup('fixed:'+key.entry.tpl,[[key.entry.tpl,1]]);
      else{
        const chances=models[modelId]?.chances;
        if(chances)group=addGroup(modelId,chances);
        else{
          // The source has candidates but their odds could not be established.
          const pool=kind==='loose'?point.candidates:data.pools[point.pool]?.items;
          if(!pool?.length)continue;
          const ids=[...new Set(pool.filter(c=>c.weight!==0).map(c=>c.tpl))].sort();
          group=addGroup('unknown:'+JSON.stringify(ids),ids.map(tpl=>[tpl,null]));
        }
      }
      const status=kind==='container'?data.items[point.containerTpl]:null;
      const name=key?'固定钥匙':kind==='container'?status?.zh||status?.en||'容器':'散落物资';
      const selection=kind==='loose'&&(key||point.forced||point.alwaysSpawn?'source:'+point.sourceId:point.locationId);
      if(selection&&!exclusive.has(selection))exclusive.set(selection,exclusive.size);
      group.push({id,name,...locate(position),spawn:spawn??null,group:selection?exclusive.get(selection):undefined});
    }
    let hitsCount=0;
    for(const [tpl,hits] of byItem){
      const rows=pointResults(groups,hits);
      if(!rows.length)continue;
      if(!items.has(tpl)){
        const meta=data.items[tpl],set=icons.find(s=>s.items[tpl]),icon=set?.entries[set.items[tpl]];
        const name=meta?.zh||icon?.name||meta?.en||icon?.en||tpl;
        const en=meta?.en||icon?.en;
        items.set(tpl,{tpl,name,en:en===name?undefined:en,short:icon?.shortName,icon:icon?.file,maps:[]});
      }
      const summary=mapChance(rows);
      items.get(tpl).maps.push({id:map.id,...summary,hits});
      hitsCount+=rows.length;
    }
    output.set(map.id,groups);
    console.log(map.id,byItem.size,'items',hitsCount,'matches');
  }
  function write(){
    fs.mkdirSync(dir,{recursive:true});
    const emit=(name,data)=>fs.writeFileSync(path.join(dir,name+'.json'),JSON.stringify(data,(_,v)=>typeof v==='number'?Number(v.toPrecision(10)):v));
    const buckets=Array.from({length:shardCount},()=>({})),sizes=buckets.map(()=>0),catalog=[];
    // Balance frequently occurring items across shards. Only one is needed per lookup.
    for(const {maps,...item} of items.values()){
      const shard=sizes.indexOf(Math.min(...sizes));
      buckets[shard][item.tpl]=maps.sort(compareMaps);
      sizes[shard]+=maps.reduce((n,m)=>n+m.hits.length+10,0);
      catalog.push({...item,shard});
    }
    for(const [id,groups] of output)emit(id,groups);
    buckets.forEach((bucket,i)=>emit('items-'+i,bucket));
    emit('catalog',{commit,items:catalog});
    console.log('Loot search:',catalog.length,'items across',output.size,'maps');
  }
  return {addMap,write};
}

