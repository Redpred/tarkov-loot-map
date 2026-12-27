import fs from 'node:fs';
import path from 'node:path';
import {requestedMaps} from './lib/atlas-build-maps.mjs';
import {buildAtlasPois} from './lib/atlas-pois.mjs';
import {SPT_DB,SPT_SOURCE,hasMapLoot} from './lib/spt-source.mjs';
const root=path.resolve(import.meta.dirname,'..'),db=SPT_DB;
const read=file=>JSON.parse(fs.readFileSync(file,'utf8').replace(/^\uFEFF/,''));
const locales={ch:read(path.join(db,'locales/global/ch.json')),en:read(path.join(db,'locales/global/en.json'))};
const areasPath=path.join(root,'data/atlas/un-areas.json');
const areas=fs.existsSync(areasPath)?read(areasPath):{};
for(const map of requestedMaps()){
  const atlas=read(path.join(root,`work/tarkmap/out/${map.atlas}/gamedata.json`)),base=hasMapLoot(map)?read(path.join(db,`locations/${map.spt}/base.json`)):{};
  const data=buildAtlasPois(atlas,base,locales,SPT_SOURCE);
  if(map.clientOnly){
    data.sources={atlas:read(path.join(root,'site',map.data)).sources.atlas};
    const labels={eol_water_exit:'水路撤离',eol_povod_secret:'秘密撤离点',secret_note_povod:'秘密撤离点（纸条）',tr_customs_reserve:'地图转移点'};
    for(const point of data.points)if(Object.hasOwn(labels,point.sourceId)){
      point.originalLabel=point.sourceId;
      point.label=labels[point.sourceId];
    }
    for(const point of data.points.filter(p=>p.keyId&&data.items[p.keyId]?.zh===p.keyId)){
      const floor=map.heightBands.find(b=>b.min<=point.position.y&&point.position.y<b.max);
      const name=(floor?.name||map.name)+' · 钥匙待核实';
      data.items[point.keyId]={tpl:point.keyId,zh:name};
      point.label='上锁的门 · '+name;
    }
  }
  if(areas[map.id]){
    data.sources.untar=areas[map.id].source;
    data.points.push(...areas[map.id].points);
  }
  fs.writeFileSync(path.join(root,`site/data/${map.id}-pois.json`),JSON.stringify(data));
  console.log(map.id,data.points.length,'special points',data.skipped);
}
