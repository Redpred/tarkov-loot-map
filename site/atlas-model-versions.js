import {loadFactoryGeometry} from './factory-geometry.js';
import {sha256} from './atlas-resource-cache.js';
import {readMapJson} from './atlas-resource-request.js';
import {overlaps} from './atlas-volume-bake.js';

const encode=value=>new TextEncoder().encode(JSON.stringify(value));
const native=(...args)=>window.tarkovDesktop.modelFile(...args);
const isDesktop=()=>!!window.tarkovDesktop?.modelFile;
const storageRoot=async()=>(await navigator.storage.getDirectory()).getDirectoryHandle('edited-models',{create:true});
async function folder(id,create=false){return (await storageRoot()).getDirectoryHandle(id,{create});}
async function read(id,name){
  if(isDesktop())return new Blob([await native('read',id,name)]);
  return (await (await folder(id)).getFileHandle(name)).getFile();
}
async function writeFile(dir,name,blob){
  const stream=await (await dir.getFileHandle(name,{create:true})).createWritable();
  try{await stream.write(blob);await stream.close();}catch(error){await stream.abort().catch(()=>{});throw error;}
}
async function write(id,name,blob){
  if(isDesktop())return native('write',id,name,new Uint8Array(await blob.arrayBuffer()));
  await writeFile(await folder(id),name,blob);
}

export async function exportModelVersion(version){
  if(isDesktop())return native('open',version.id);
  const parent=await window.showDirectoryPicker({mode:'readwrite'});
  // An exclusive new destination preserves previous exports and arbitrary user files.
  const dest=await parent.getDirectoryHandle(version.map+'-'+crypto.randomUUID(),{create:true});
  for await(const [name,file] of (await folder(version.id)).entries())await writeFile(dest,name,await file.getFile());
}

function bake(detail,buffer,rules,signal){
  signal?.throwIfAborted();
  return new Promise((resolve,reject)=>{
    const worker=new Worker(new URL('./atlas-volume-worker.js',import.meta.url),{type:'module'});
    function end(){worker.terminate();signal?.removeEventListener('abort',abort);}
    function abort(){end();reject(signal.reason);}
    signal?.addEventListener('abort',abort,{once:true});
    worker.onerror=e=>{end();reject(Error(e.message||'模型裁剪失败'));};
    worker.onmessage=e=>{end();if(e.data.error)reject(Error(e.data.error));else resolve(e.data);};
    worker.postMessage({detail:{meshes:detail.meshes,bounds:detail.bounds},buffer,rules},[buffer]);
  });
}

export async function clipDraft(unit,volumes,signal){
  const b=unit.detail.bounds;
  if(!volumes.length||b&&volumes.every(r=>r.clip&&!overlaps(r.box,[...b.min,...b.max])))return unit;
  return {...await bake(unit.detail,unit.buffer,volumes,signal),spatial:null};
}

export async function readVersionManifest(version){
  const bytes=await (await read(version.id,'manifest.json')).arrayBuffer();
  if(await sha256(bytes)!==version.manifestHash)throw Error('已保存的模型清单校验失败');
  return JSON.parse(new TextDecoder().decode(bytes));
}

export async function readVersionUnit(version,manifest,sector,signal){
  let detail=manifest;
  if(sector){
    const bytes=await (await read(version.id,sector.file)).arrayBuffer();
    if(await sha256(bytes)!==sector.manifestHash)throw Error('已保存的分区清单校验失败');
    detail=JSON.parse(new TextDecoder().decode(bytes));
  }
  const packed=await read(version.id,detail.binary);
  const buffer=await new Response(packed.stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
  signal?.throwIfAborted();
  if(buffer.byteLength!==detail.stats.bytes||await sha256(buffer)!==detail.sha256)throw Error('已保存的模型几何校验失败');
  return {detail,buffer,spatial:null};
}

export async function saveModelVersion({map,prepared,sourceVersion,rules,onProgress,signal}){
  const {renderManifest:source,geometryResult:resource,geometryRuntime}=prepared;
  const sectors=source.sectors||[null],id=crypto.randomUUID();
  let before=0,after=0,packedBytes=0;
  let manifest={...source};
  delete manifest.decorationFilter;
  const saved=[];
  if(isDesktop())await native('begin',id);else await folder(id,true);
  try{
    for(const [i,sector] of sectors.entries()){
      signal.throwIfAborted();
      const label='生成模型 '+(i+1)+' / '+sectors.length;
      onProgress(label);
      const detail=sector?await readMapJson(resource.base+sector.file,'分区模型清单读取',{signal,code:'SECTOR-MANIFEST'}):source;
      if(sector&&(detail.sha256!==sector.sha256||sector.decorationFilter&&await sha256(encode(detail))!==geometryRuntime?.geometry?.[sector.id]?.manifestSha256))throw Error('模型分区版本不匹配');
      const buffer=await loadFactoryGeometry(detail,()=>{},resource.endpoint+(sector?'/'+sector.id:''),signal);
      before+=buffer.byteLength;
      const clipped=await bake(detail,buffer,rules,signal);
      const stats=clipped.detail.stats;
      const packed=await new Response(new Blob([clipped.buffer]).stream().pipeThrough(new CompressionStream('gzip'))).blob();
      const name=sector?.id||'model',binary=name+'.bin.gz';
      const part={...clipped.detail,sha256:await sha256(clipped.buffer),binary,encoding:'gzip'};
      await write(id,binary,packed);
      packedBytes+=packed.size;after+=stats.bytes;
      if(sector){
        const file=name+'.json',bytes=encode(part);
        await write(id,file,new Blob([bytes]));
        saved.push({id:name,cell:sector.cell,bounds:part.bounds,stats,sha256:part.sha256,file,binary,manifestHash:await sha256(bytes),
          materialIds:[...new Set(part.meshes.map(m=>m.material))]});
      }else manifest={...manifest,...part};
    }
    if(source.sectors){
      manifest.sectors=saved;
      manifest.stats={...source.stats,bytes:after,sectorBytes:after};
      for(const field of ['exportedInstances','instancedTriangles','meshGroups'])manifest.stats[field]=saved.reduce((n,s)=>n+s.stats[field],0);
    }
    const version={id,map,sourceVersion,quality:resource.quality,scenery:resource.scenery,created:Date.now(),before,after,packedBytes};
    manifest.editedModel={...version,rules};
    const bytes=encode(manifest);
    version.manifestHash=await sha256(bytes);
    await write(id,'manifest.json',new Blob([bytes]));
    signal.throwIfAborted();
    if(isDesktop())await native('commit',id);
    return version;
  }catch(error){
    if(isDesktop())await native('abort',id).catch(()=>{});
    else await (await storageRoot()).removeEntry(id,{recursive:true}).catch(()=>{});
    throw error;
  }
}
