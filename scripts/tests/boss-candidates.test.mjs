import assert from 'node:assert/strict';
import test from 'node:test';
import {clientBossLayer} from '../../site/boss-data.js';

const map={mapId:'end_of_line',eftBuild:49581,roleIds:[],points:[]};
const sources={atlas:{map:map.mapId,eftBuild:map.eftBuild},clientOnly:true,spt:null};
const shared={id:'poi:scav_ai:id1',sourceId:'id1',zone:'BotZoneUpperLabs',
  positionSource:'atlas-client',position:{x:33.12,y:9.5,z:32.07},kind:'poi',
  poiTypes:['scav_ai'],spawnCategories:['bot','boss'],icon:'map-spawn_scav'};

test('unassigned boss markers reuse the shared spawn without changing the Scav POI',()=>{
  const data={sources,points:[shared,{...shared,id:'ai',spawnCategories:['bot']},
    {...shared,id:'inactive',outsideClientEnvelope:true},{...shared,id:'player',poiTypes:['spawn_pmc']}]};
  const layer=clientBossLayer(data,map);
  assert.equal(layer.key,'boss:end_of_line-candidates');
  assert.deepEqual([...layer.originals],[shared.id]);
  assert.equal(layer.points.length,1);
  const [candidate]=layer.points;
  assert.equal(candidate.position,shared.position);
  assert.equal(candidate.originalLabel,shared.zone);
  assert.equal(candidate.icon,'map-spawn_boss');
  assert.equal(candidate.label,'BOSS 候选出生点 01');
  assert(!candidate.bossRefs&&!candidate.role&&!Object.hasOwn(candidate,'probability'));
  assert.equal(shared.icon,'map-spawn_scav');
  assert.deepEqual(shared.poiTypes,['scav_ai']);
});

test('unassigned group disappears when server-backed boss data takes over',()=>{
  const data={points:[shared],sources};
  for(const layer of [null,{...map,mapId:'customs'},{...map,eftBuild:48982},
      {...map,roleIds:['bosskilla']},{...map,points:[{id:'assigned'}]}]){
    assert.equal(clientBossLayer(data,layer).points.length,0);
  }
  assert.equal(clientBossLayer({...data,sources:{...sources,clientOnly:false}},map).points.length,0);
  assert.equal(clientBossLayer({...data,sources:{...sources,spt:{commit:'next'}}},map).points.length,0);
});
