import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {runtimeInputs,RUNTIME_VERSION} from '../../site/atlas-runtime.js';

const stamp=stat=>`${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`;
export function createRuntimeResourceIndex(root,readManifest) {
  const hashes=new Map();
  async function fingerprint(relative) {
    const file=path.join(root,relative),before=stamp(await fs.promises.stat(file)),cached=hashes.get(file);
    if(cached?.stamp===before)return cached.value;
    const value=(async()=>{
      const hash=createHash('sha256');for await(const chunk of fs.createReadStream(file))hash.update(chunk);
      if(stamp(await fs.promises.stat(file))!==before)throw new Error('Source changed');
      return hash.digest('hex');
    })();
    hashes.delete(file);hashes.set(file,{stamp:before,value});
    if(hashes.size>256)hashes.delete(hashes.keys().next().value);
    try{return await value;}catch(error){hashes.delete(file);throw error;}
  }
  async function fastMap(map,original) {
    const catalog=await readManifest(path.join(root,'data/fast/manifest.json'));
    const entry=catalog.maps?.[map.id];
    if(catalog.version!==1||entry?.source!==original.sha256)return null;
    const {file,sha256,bytes,inputs}=entry;
    if(!/^[a-f0-9]{64}$/.test(sha256)||file!=='data/fast/'+sha256+'.json'||!Number.isSafeInteger(bytes)||bytes<1)return null;
    const directory=map.id==='factory'?'images/factory-floors/':'images/map-floors/'+map.id+'/';
    const fields=Object.keys(inputs).filter(key=>!Object.hasOwn(original.inputs,key));
    if(!fields.includes(directory+'registration.json')||!fields.every(key=>key.startsWith(directory)&&/^(registration\.json|support\.png|[a-z0-9]+-height\.png)$/.test(key.slice(directory.length))))return null;
    const valid=await Promise.all(fields.map(async key=>await fingerprint(key)===inputs[key]));
    if(!valid.every(Boolean)||(await fs.promises.stat(path.join(root,file))).size!==bytes)return null;
    return {file,sha256,bytes};
  }
  return async map=>{
    const result={version:RUNTIME_VERSION,mapId:map.id,map:null,geometry:{}};
    try {
      const catalog=await readManifest(path.join(root,'data/runtime/manifest.json'));
      if(catalog.version!==RUNTIME_VERSION)return result;
      result.geometry=catalog.geometry?.[map.id]||{};
      const entry=catalog.maps?.[map.id];if(!entry)return result;
      const inputs=runtimeInputs(map);
      if(inputs.length!==Object.keys(entry.inputs||{}).length)return result;
      // Hash changed files once, not per visitor. Concurrent cold requests share
      // the same promise; unchanged files require only stat calls afterwards.
      const valid=await Promise.all(inputs.map(async input=>await fingerprint(input)===entry.inputs[input]));
      if(!valid.every(Boolean))return result;
      const {file,sha256,bytes}=entry;result.map={file,sha256,bytes};
      const fast=await fastMap(map,entry);
      if(fast)result.fast=fast;
    }catch{/* Missing, stale or partially published derivatives use the legacy loader. */}
    return result;
  };
}
