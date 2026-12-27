import {looseMarkerFamily} from './factory-marker-rules.js';

// These quest templates are catalogued as "other". Name matching would also
// include souvenirs and RFID equipment.
const questKeys=new Set(['5a0448bc86f774736f14efa8','67bdf097600629c8f20322e5']);
const xyz=({x,y,z})=>[x,y,z].join(',');
const valid=p=>p&&[p.x,p.y,p.z].every(Number.isFinite);
const forced=p=>p.forced||p.alwaysSpawn;
const rate=n=>Number.isFinite(n)&&n>=0&&n<=1;

export function fixedKeyPercent(n){
  if(!rate(n))return '未知';
  if(n>0&&n<.0001)return '<0.01%';
  if(n<1&&n>.9999)return '>99.99%';
  return Number((n*100).toFixed(2))+'%';
}

function dedicatedKey(point,data){
  const roots=new Set();
  for(const c of point.candidates||[]){
    if(c.weight==null||c.weight>0)roots.add(c.tpl);
    if(roots.size>1)return;
  }
  const [tpl]=roots;
  if(tpl&&(questKeys.has(tpl)||['key','keycard'].includes(looseMarkerFamily(tpl,data))))return tpl;
}

// Loose-loot records carry observed position frequencies. Alternatives of one
// source share a draw. Only a forced draw normalizes to one. Never sum the
// itemDistribution weights or count a repeated GroupPositions list as samples.
function spawnGroup(points,envelope){
  const first=points[0],always=Boolean(forced(first));
  const weights=points.map(p=>p.sourceWeight);
  const sum=weights.reduce((a,b)=>a+b,0);
  const known=weights.every(rate);
  const probability=always?1:known&&sum<=1+1e-10?Math.min(1,sum):null;
  const rows=points.map(point=>{
    let chance=rate(point.sourceWeight)?point.sourceWeight:null;
    if(always)chance=points.length===1?1:known&&sum>0?point.sourceWeight/sum:null;
    return {point,probability:chance};
  });
  const seen=new Set(points.map(p=>xyz(p.position)));
  for(const {Position:position,Weight:weight} of points.flatMap(p=>p.groupPositions||[])){
    if((weight!=null&&!(weight>0))||!valid(position)||seen.has(xyz(position)))continue;
    if(envelope&&['x','z'].some(a=>position[a]<envelope[a]?.min||position[a]>envelope[a]?.max))continue;
    seen.add(xyz(position));
    // A declared alternative without a separate observed row can be located,
    // but must not inherit the measured row's probability or valuation.
    const point={kind:'loose',id:'key-candidate:'+first.sourceId+':'+xyz(position),position,
      sourceId:first.sourceId,candidates:first.candidates,positionSource:first.positionSource,unobserved:true};
    rows.push({point,probability:null});
  }
  return {rows,probability,always};
}

export function buildFixedKeyIndex(data){
  const byTemplate=new Map(),byPoint=new Map(),extraPoints=[];
  for(const p of data.points){
    if(p.kind!=='loose'||p.positionSource==='atlas-client-only'||!valid(p.position)||p.outsideClientEnvelope||p.active===false)continue;
    const tpl=dedicatedKey(p,data);
    if(!tpl)continue;
    if(!byTemplate.has(tpl))byTemplate.set(tpl,new Map());
    const sources=byTemplate.get(tpl),source=p.sourceId||p.id;
    if(!sources.has(source))sources.set(source,new Map());
    const positions=sources.get(source);
    if(!positions.has(xyz(p.position)))positions.set(xyz(p.position),p);
  }
  const entries=[];
  for(const [tpl,sources] of byTemplate){
    const groups=[...sources.values()].map(positions=>spawnGroup([...positions.values()],data.coordinateAudit?.envelope));
    groups.sort((a,b)=>Number(b.always)-Number(a.always)||(b.probability??-1)-(a.probability??-1));
    // Joint raid samples aren't available across separate sources. The
    // complement product is explicitly marked as an independence estimate.
    const certain=groups.some(g=>g.probability===1);
    const probability=groups.length===1?groups[0].probability:certain?1:groups.some(g=>g.probability==null)?null:
      1-groups.reduce((miss,g)=>miss*(1-g.probability),1);
    const approximate=!certain&&groups.length>1&&probability!=null;
    const item=data.items[tpl],label=(item?.zh||item?.en||tpl).trim();
    const rows=groups.flatMap(group=>group.rows);
    const entry={tpl,label,groups,rows,probability,approximate,total:(approximate?'≈':'')+fixedKeyPercent(probability)};
    entries.push(entry);
    rows.forEach((row,i)=>{
      const {point}=row;
      row.group='loose';
      row.key='fixed-key:'+tpl+':'+xyz(point.position);
      row.number=i+1;
      if(point.unobserved)extraPoints.push(point);
      byPoint.set(point.id,{entry,row});
    });
  }
  entries.sort((a,b)=>(b.probability??-1)-(a.probability??-1)||a.label.localeCompare(b.label,'zh-CN',{numeric:true}));
  return {entries,byPoint,extraPoints,rows:entries.flatMap(e=>e.rows)};
}
