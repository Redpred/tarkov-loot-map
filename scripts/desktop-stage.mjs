import fs from 'node:fs/promises';
import path from 'node:path';
import {gunzipSync} from 'node:zlib';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {runtimePackages, stageRuntimePackages} from './lib/desktop-runtime-dependencies.mjs';
import {shardCount} from '../site/loot-search-data.js';
import {ATLAS_MAPS} from '../site/atlas-maps.js';
import {verifyProjectAssets} from './lib/project-assets.mjs';
import {compactDesktopFloorLayout, desktopFloorAssets, desktopFloorRoot} from './lib/desktop-floor-assets.mjs';
const compactFloors = process.env.TARKOV_DESKTOP_FLOORS === 'compact';
const root = path.resolve(import.meta.dirname, '..'), stage = path.join(root, 'work/desktop-stage/app');
const lock = JSON.parse(await fs.readFile(path.join(root,'desktop/resources.lock.json'),'utf8'));
const release = JSON.parse(await fs.readFile(path.join(root,'desktop/resource-release.json'),'utf8'));
if (release.resourceLockId !== createHash('sha256').update(JSON.stringify(lock)).digest('hex')) throw Error('Resource Release does not match the desktop resource lock');
// Only this generated staging directory may be replaced. Never walk work/ or .local/.
if (path.relative(root, stage) !== path.join('work', 'desktop-stage', 'app')) throw Error('Unsafe staging path');
await fs.rm(stage, {recursive: true, force: true});
await fs.mkdir(stage, {recursive: true});
const tracked = execFileSync('git', ['ls-files', '-z', '--', 'site'], {cwd: root}).toString().split('\0').filter(Boolean);
const deleted = new Set(execFileSync('git', ['ls-files', '-z', '--deleted', '--', 'site'], {cwd: root}).toString().split('\0').filter(Boolean));
const exclude = /^(?:site\/(?:loot|encyclopedia)\.html|site\/vendor\/ocr\/|site\/data\/(?:encyclopedia|loot-scanner)\/)/;
const files = tracked.filter(f => !deleted.has(f) && !exclude.test(f));
// Runtime assets are intentionally untracked; build only the locked allowlist.
const assetLock = JSON.parse(await fs.readFile(path.join(root, 'resources/project-assets.lock.json'), 'utf8'));
await verifyProjectAssets(root, assetLock, 'runtime');
files.push(...assetLock.files.filter(entry => entry.group === 'runtime' && !exclude.test(entry.path)).map(entry => entry.path));
for (const name of ['main.mjs', 'policy.mjs', 'resources.mjs', 'local-resources.mjs', 'release-resources.mjs', 'release-pack-cache.mjs', 'screenshot-access.mjs', 'updates.mjs', 'update-release.mjs', 'preload.cjs', 'resources.lock.json', 'resource-release.json']) files.push('desktop/' + name);
for (const name of ['map-cache-plan.mjs', 'market-prices.mjs']) files.push('scripts/lib/' + name);
for (const name of ['desktop-shell.js', 'desktop-shell.css', 'desktop-updates.js', 'atlas-screenshot-directory.js', 'filing-footer.js', 'images/police-filing.png']) if (!files.includes('site/' + name)) files.push('site/' + name);
files.push('THIRD_PARTY_NOTICES.txt', 'data/spt/5.0.0-1ee2b75/LICENSE.txt', 'data/tasks/20261013-901f569/raw/spt/LICENSE');
files.push('LICENSE', 'NOTICE', 'desktop/runtime-NOTICES.txt');
files.push('site/task-asset-url.js', 'site/task-access-data.js', 'site/atlas-map-entry.js', 'site/atlas-resource-request.js', 'site/atlas-map-diagnostics.js', 'site/atlas-measurement.js', 'site/atlas-fixed-keys.js', 'site/skyline.webp');
files.push('site/atlas-compact.js');
const compactPath='site/data/fast/manifest.json';
const compact=await fs.readFile(path.join(root,compactPath),'utf8').then(JSON.parse).catch(error=>{
  if(error.code!=='ENOENT')throw error;
});
if(compact){
  files.push(compactPath);
  for(const id of Object.keys(ATLAS_MAPS)){
    const info=compact.maps[id];
    if(compact.version!==1||!/^[a-f0-9]{64}$/.test(info.sha256)||info.file!=='data/fast/'+info.sha256+'.json')throw Error('Invalid compact map: '+id);
    for(const [name,hash] of Object.entries({...info.inputs,[info.file]:info.sha256})){
      if(!/^(data|images)\/[a-z0-9_./-]+$/i.test(name)||name.includes('..')||
        createHash('sha256').update(await fs.readFile(path.join(root,'site',name))).digest('hex')!==hash)throw Error('Rebuild compact maps: '+name);
    }
    const packed=await fs.readFile(path.join(root,'site',info.file+'.gz'));
    if(createHash('sha256').update(gunzipSync(packed)).digest('hex')!==info.sha256)throw Error('Corrupt compact map: '+id);
    files.push('site/'+info.file+'.gz');
  }
}
files.push('site/atlas-floor-lookup.js','site/home-loot-search.js','site/loot-search-data.js');
for(const name of ['catalog',...Object.keys(ATLAS_MAPS),...Array.from({length:shardCount},(_,i)=>'items-'+i)]){
  files.push('site/data/loot-search/'+name+'.json');
}
const floors=JSON.parse(await fs.readFile(path.join(root,'site/images/factory-floors/tiles.json'),'utf8'));
files.push('site/atlas-model-editor.js','site/atlas-model-cuts.js','site/atlas-volume-handles.js','site/atlas-volume-bake.js','site/atlas-volume-worker.js','site/atlas-model-versions.js','desktop/model-versions.mjs');
for(const [floor,levels] of Object.entries(floors.tiles))
  for(const [density,cells] of Object.entries(levels))
    for(const cell of cells)files.push(`site/images/factory-floors/tiles/${floor}/${density}/${cell}.webp`);
files.push('site/floor-context.js','site/factory-floor-map.js','site/factory-floor-tiles.js','site/factory-floor-shader.js','site/images/factory-floors/tiles.json',
  ...['registration.json','support.png','ceiling.png','basement.webp','first.webp','second.webp','third.webp'].map(name=>'site/images/factory-floors/'+name));
const inventory = [];
const floorAssets = await desktopFloorAssets(root);
const compactLayouts = new Map();
if (compactFloors) {
  for (const file of floorAssets.filter(file => file.endsWith('/tiles.json'))) {
    const compact = compactDesktopFloorLayout(await fs.readFile(path.join(root, file)));
    if (compact) compactLayouts.set(file.slice(0, -'tiles.json'.length), compact);
  }
}
files.push(...floorAssets.filter(file => {
  if (!compactFloors || !file.startsWith(desktopFloorRoot)) return true;
  const [map, directory, , density] = file.slice(desktopFloorRoot.length).split('/');
  return directory !== 'tiles' || Number(density) !== compactLayouts.get(desktopFloorRoot + map + '/')?.density;
}));
for (const relative of [...new Set(files)].sort()) {
  const source = path.join(root, relative), target = path.join(stage, relative), stat = await fs.lstat(source);
  if (!stat.isFile() || stat.isSymbolicLink()) throw Error(`Not a regular file: ${relative}`);
  const compact = relative.endsWith('/tiles.json') && compactLayouts.get(relative.slice(0, -'tiles.json'.length));
  const data = compact ? Buffer.from(JSON.stringify(compact.layout)) : await fs.readFile(source);
  await fs.mkdir(path.dirname(target), {recursive: true}); await fs.writeFile(target, data);
  inventory.push({path: relative, bytes: data.length, sha256: createHash('sha256').update(data).digest('hex')});
}
const {devDependencies, scripts, ...pkg} = JSON.parse(await fs.readFile(path.join(root, 'desktop/package.json'), 'utf8'));
pkg.main = 'desktop/main.mjs';
await fs.writeFile(path.join(stage, 'package.json'), JSON.stringify(pkg, null, 2) + '\n');
const runtimeDependencies = await runtimePackages(path.join(root, 'desktop'));
await stageRuntimePackages(path.join(root, 'desktop'), stage, runtimeDependencies);
await fs.writeFile(path.join(stage, 'build-inventory.json'), JSON.stringify({version: pkg.version, files: inventory, runtimeDependencies}, null, 2) + '\n');
console.log(`Staged ${inventory.length} files and ${runtimeDependencies.length} runtime packages. No build dependencies or private work files.`);
