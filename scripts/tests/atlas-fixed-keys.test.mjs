import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {ATLAS_MAPS} from '../../site/atlas-maps.js';
import {buildFixedKeyIndex,fixedKeyPercent} from '../../site/atlas-fixed-keys.js';
import {looseMarkerFamily} from '../../site/factory-marker-rules.js';

const items={a:{zh:'A',markerFamily:'key'},b:{zh:'B',markerFamily:'keycard'},c:{zh:'钥匙扣',markerFamily:'other'}};
const position=x=>({x,y:2,z:3});
const point=(x,sourceWeight,extra={})=>({
  kind:'loose',id:'p'+x,sourceId:'group',position:position(x),sourceWeight,candidates:[{tpl:'a',weight:500}],...extra
});
const index=(...points)=>buildFixedKeyIndex({items,points});

test('only dedicated eligible loose roots count, regardless of names, attachments or item weights',()=>{
  const result=index(point(1,.1,{candidates:[{tpl:'a',weight:2},{tpl:'b',weight:0}]}),
    point(2,1,{sourceId:'card',candidates:[{tpl:'b',weight:null}]}),
    point(3,.2,{candidates:[{tpl:'a',weight:2},{tpl:'b',weight:3}]}),
    point(4,.2,{candidates:[{tpl:'c',weight:1,included:[{tpl:'a'}]}]}),
    point(5,1,{kind:'container',forcedItems:[{tpl:'a'}]}),point(6,1,{kind:'poi',keyId:'a'}),
    point(7,1,{outsideClientEnvelope:true}),point(8,1,{active:false}),point(9,1,{position:null}));
  assert.deepEqual(result.entries.map(e=>[e.label,e.total]),[['B','100%'],['A','10%']]);
});

test('alternative locations add their frequencies, forced groups select one and other sources use a complement estimate',()=>{
  const [ordinary]=index(point(1,.1),point(2,.3)).entries;
  assert.equal(ordinary.total,'40%');
  const [multiple]=index(point(1,.1),point(2,.3),point(3,.5,{sourceId:'other'})).entries;
  assert.equal(multiple.total,'≈70%');
  for(const flag of ['forced','alwaysSpawn']){
    const [entry]=index(point(1,.1,{[flag]:true}),point(2,.3,{[flag]:true}),point(3,.5,{sourceId:'other'})).entries;
    assert.equal(entry.total,'100%');
    assert.deepEqual(entry.rows.map(r=>fixedKeyPercent(r.probability)),['25%','75%','50%']);
    assert.equal(entry.groups.length,2);
  }
  assert.equal(index(point(1,null)).entries[0].total,'未知');
  assert.equal(fixedKeyPercent(.999999),'>99.99%');
  assert.equal(fixedKeyPercent(.000001),'<0.01%');
});

test('group position declarations are deduplicated and unobserved positions never get invented chances',()=>{
  const groupPositions=[1,2,3,3,4].map(x=>({Position:position(x),Weight:x===4?0:1}));
  const first=point(1,.12,{groupPositions}),second=point(2,.05,{groupPositions});
  const result=index(first,second,first);
  assert.equal(result.entries[0].total,'17%');
  assert.equal(result.rows.length,3);
  assert.deepEqual(result.extraPoints.map(p=>p.position),[position(3)]);
  assert.equal(result.byPoint.get(result.extraPoints[0].id).row.probability,null);
  assert.deepEqual(result.rows.map(r=>r.key).sort(),index(second,first).rows.map(r=>r.key).sort());
});

test('all default maps cover their dedicated keys with unique leaves and valid groups',()=>{
  const read=file=>JSON.parse(fs.readFileSync(new URL('../../'+file,import.meta.url)));
  const pin=read('data/spt-source.json'),totals=[];
  for(const map of Object.values(ATLAS_MAPS)){
    const data=read('site/'+map.data),result=buildFixedKeyIndex(data);
    if(map.clientOnly){
      assert.equal(data.sources.spt,null);
      assert.equal(result.rows.length,0,'Scene references alone cannot establish a fixed spawn');
      continue;
    }
    assert.equal(data.sources.spt.commit,pin.commit);
    const expected=data.points.filter(p=>{
      if(p.kind!=='loose'||!p.position||p.outsideClientEnvelope||p.active===false)return false;
      const roots=new Set(p.candidates.filter(c=>c.weight==null||c.weight>0).map(c=>c.tpl));
      const [tpl]=roots;
      return roots.size===1&&(['key','keycard'].includes(looseMarkerFamily(tpl,data))||
        ['5a0448bc86f774736f14efa8','67bdf097600629c8f20322e5'].includes(tpl));
    });
    assert.deepEqual(new Set(result.rows.filter(r=>!r.point.unobserved).map(r=>r.point.id)),new Set(expected.map(p=>p.id)),map.id);
    assert.equal(new Set(result.rows.map(r=>r.key)).size,result.rows.length);
    for(const entry of result.entries){
      assert.ok(entry.probability>0&&entry.probability<=1,entry.label);
      for(const g of entry.groups){
        if(g.always)assert.equal(entry.probability,1);
        const sum=g.rows.reduce((s,r)=>s+(r.probability??0),0);
        assert.ok(Math.abs(sum-g.probability)<1e-8,entry.label);
      }
    }
    totals.push(...result.entries);
  }
  if(pin.commit.startsWith('22e6613')){
    assert.equal(totals.length,92);
    assert.equal(totals.filter(e=>e.probability===1).length,35);
    assert.equal(totals.flatMap(e=>e.rows).length,235);
  }
});
