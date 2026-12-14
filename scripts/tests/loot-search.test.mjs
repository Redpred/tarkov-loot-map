import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {ATLAS_MAPS} from '../../site/atlas-maps.js';
import {buildFixedKeyIndex} from '../../site/atlas-fixed-keys.js';
import {candidatesFor} from '../../site/factory-data.js';
import {compareMaps,exactLoot,formatChance,mapChance,matchLoot,pointResults,searchableItems,shardCount} from '../../site/loot-search-data.js';
import {containerContents} from '../lib/point-value-model.mjs';

const close=(a,b,tol=1e-9)=>assert.ok(Math.abs(a-b)<=tol,`${a} differs from ${b}`);
const item=tpl=>({tpl,width:1,height:1,weight:1,coefficients:[[tpl,20]]});
const contents=options=>containerContents({items:['a','b','c'].map(item),counts:[{count:2,relativeProbability:1}],
  width:2,height:1,samples:256,presence:true,...options}).chances;

test('item presence ignores stack size, repeated draws, and draws that cannot fit',()=>{
  close(contents().get('a'),5/9);
  close(contents({width:1}).get('a'),1/3);
  close(contents({width:1,forced:[item('a')]}).get('a'),1);
  close(contents({width:1,forced:[item('a')]}).get('b'),0);
  close(contents({counts:[{count:0,relativeProbability:3},{count:1,relativeProbability:1}]}).get('b'),1/12);
  close(contents({items:[item('a')],allowDuplicates:false}).get('a'),1);
  close(contents({items:[{...item('a'),money:true}],allowDuplicates:false}).get('a'),1);
});

test('a point must be selected and then generate the requested item',()=>{
  const rows=pointResults([[{id:'p',spawn:.6},{id:'q',spawn:0},{id:'r',spawn:null}],[{id:'s',spawn:.3}]], [0,.2,1,1]);
  assert.deepEqual(rows.map(p=>[p.id,p.probability]),[['s',.3],['p',.12],['r',null]]);
  assert.equal(mapChance(rows).partial,true);
  assert.equal(mapChance(rows.slice(2)).probability,null);
});

test('exclusive positions share one draw and unrelated sources use the complement product',()=>{
  const result=mapChance([{group:0,probability:.3},{group:0,probability:.5},{probability:.25}]);
  close(result.probability,.85);
  assert.equal(result.count,3);
  close(mapChance([{probability:1e-18}]).probability,1e-18,1e-30);
  assert.equal(mapChance([{probability:1},{probability:null}]).partial,false);
});

test('rank by probability first, then point count, keeping unknowns last',()=>{
  const rank=[['a',.8,1],['b',.5,30],['c',.8,3],['d',null,60],['e',1,1],['f',1,80,-48]]
    .map(([id,probability,count,logMiss])=>({id,probability,count,logMiss})).sort(compareMaps);
  assert.equal(rank.map(x=>x.id).join(''),'efcabd');
  assert.deepEqual([null,0,1e-8,.000008,.14281,.999999,1].map(formatChance),
    ['未知','0%','<0.0001%','0.0008%','14.28%','>99.99%','100%']);
});

test('the generated index matches each map, item pool, point, and displayed total',()=>{
  const read=file=>JSON.parse(fs.readFileSync(new URL('../../site/'+file,import.meta.url)));
  const index=name=>read('data/loot-search/'+name+'.json');
  const catalog=searchableItems(index('catalog').items);
  const gpu=matchLoot(catalog,'显卡')[0];
  assert(gpu&&exactLoot(gpu,'ＧＰＵ'));
  assert.equal(matchLoot(catalog,'Graphics card')[0],gpu);
  assert(matchLoot(catalog,'手办').filter(i=>exactLoot(i,'手办')).length>1);
  const remaining=new Map(catalog.map(i=>[i.tpl,i.shard])),groups={},targets={};
  assert.equal(remaining.size,catalog.length);
  for(const id of Object.keys(ATLAS_MAPS)){
    groups[id]=index(id);
    targets[id]=groups[id].map(()=>new Set());
  }
  for(let shard=0;shard<shardCount;shard++){
    for(const [tpl,maps] of Object.entries(index('items-'+shard))){
      assert.equal(remaining.get(tpl),shard);
      remaining.delete(tpl);
      assert(maps.length&&new Set(maps.map(m=>m.id)).size===maps.length);
      for(const m of maps){
        const rows=pointResults(groups[m.id],m.hits),summary=mapChance(rows);
        assert.equal(summary.count,m.count);
        assert.equal(new Set(rows.map(p=>p.id)).size,rows.length);
        if(m.probability==null)assert.equal(summary.probability,null);
        else close(summary.probability,m.probability,1e-7);
        for(let i=0;i<m.hits.length;i+=2)targets[m.id][m.hits[i]].add(tpl);
      }
    }
  }
  assert.equal(remaining.size,0);
  for(const {id,data} of Object.values(ATLAS_MAPS)){
    const raw=read(data);
    const points=new Map([...raw.points,...buildFixedKeyIndex(raw).extraPoints].map(p=>[p.id,p]));
    for(const [i,group] of groups[id].entries())for(const row of group){
      const p=points.get(row.id);
      assert(p?.position&&row.floor&&!p.outsideClientEnvelope);
      const candidates=new Set(candidatesFor(p,raw).flatMap(c=>[c.tpl,...(c.included||[]).map(i=>i.tpl)]));
      for(const tpl of targets[id][i])assert(candidates.has(tpl));
    }
  }
});
