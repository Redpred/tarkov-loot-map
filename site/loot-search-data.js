import {FIGURINE_GROUP_BY_TEMPLATE} from './atlas-figurines.js';

export const shardCount=64;
const aliases={'57347ca924597744596b4e71':['GPU'],'59faff1d86f7746c51718c9c':['BTC']};
const normalize=s=>String(s??'').normalize('NFKC').toLowerCase().replace(/[\s·.\-_/]+/gu,'');
export function searchableItems(items){
  return items.map(item=>{
    const group=FIGURINE_GROUP_BY_TEMPLATE.get(item.tpl);
    const fields=[item.name,item.en,item.short,item.tpl,...(aliases[item.tpl]||[]),...(group?['玩偶','手办',group.label]:[])].map(normalize).filter(Boolean);
    return {...item,fields};
  });
}
export const exactLoot=(item,query)=>item.fields.includes(normalize(query));
export function matchLoot(items,input){
  const words=input.trim().split(/\s+/).map(normalize).filter(Boolean),needle=normalize(input);
  if(!words.length)return [];
  const score=item=>item.fields.includes(needle)?0:item.fields.some(s=>s.startsWith(needle))?1:2;
  return items.filter(item=>words.every(word=>item.fields.some(field=>field.includes(word))))
    .sort((a,b)=>score(a)-score(b)||a.name.length-b.name.length||a.name.localeCompare(b.name,'zh-CN'));
}
export function formatChance(n){
  if(!Number.isFinite(n))return '未知';
  if(n>=1)return '100%';
  if(n>.9999)return '>99.99%';
  if(n>0&&n<.000001)return '<0.0001%';
  return Number((n*100).toFixed(n<.001?4:2))+'%';
}
export function compareMaps(a,b){
  const difference=(b.probability??-1)-(a.probability??-1);
  // Retain the order of very common items even when 1 - P(miss) rounds to 1.
  const tail=a.probability===1&&b.probability===1?(a.logMiss??-Infinity)-(b.logMiss??-Infinity):0;
  return difference||tail||b.count-a.count||a.id.localeCompare(b.id);
}
// The members of one model share a conditional item probability. Each physical
// point has its own chance of being drawn, before the contents are generated.
export function pointResults(groups,hits){
  const rows=[];
  for(let i=0;i<hits.length;i+=2){
    const chance=hits[i+1];
    for(const point of groups[hits[i]]){
      const probability=chance==null||point.spawn==null?null:Math.min(1,point.spawn*chance);
      if(probability!==0)rows.push({...point,probability});
    }
  }
  return rows.sort((a,b)=>(b.probability??-1)-(a.probability??-1)||a.id.localeCompare(b.id));
}
// Positions in one selection are alternatives, not independent draws. No joint
// raid samples exist across separate selections, so the result is an estimate.
export function mapChance(rows){
  const exclusive=new Map();
  let logMiss=0,known=0,incomplete=false;
  for(const {probability:p,group} of rows){
    if(p==null){incomplete=true;continue;}
    known++;
    if(group!=null)exclusive.set(group,(exclusive.get(group)||0)+p);
    else logMiss+=Math.log1p(-p);
  }
  for(const p of exclusive.values())logMiss+=Math.log1p(-Math.min(1,p));
  const probability=known?-Math.expm1(logMiss):null;
  return {probability,logMiss:probability>.9999&&Number.isFinite(logMiss)?logMiss:undefined,
    partial:known>0&&incomplete&&Number.isFinite(logMiss),count:rows.length};
}

