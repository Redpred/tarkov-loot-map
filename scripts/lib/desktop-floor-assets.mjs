import fs from 'node:fs/promises';
import path from 'node:path';
import {ATLAS_MAPS} from '../../site/atlas-maps.js';

export async function desktopFloorAssets(root) {
  const files=[];
  for (const map of Object.values(ATLAS_MAPS).filter(map=>map.streamed)) {
    const base='site/images/map-floors/'+map.id+'/';
    const read=name=>fs.readFile(path.join(root,base,name),'utf8').then(JSON.parse);
    const [registration,layout]=await Promise.all([read('registration.json'),read('tiles.json')]);
    files.push(base+'registration.json',base+'tiles.json');
    for (const {id} of registration.floors) {
      files.push(base+id+'.webp',base+id+'-height.png');
      for (const {density} of layout.levels) {
        for (const cell of layout.tiles[id][density]) files.push(base+'tiles/'+id+'/'+density+'/'+cell+'.webp');
      }
    }
  }
  return files;
}
