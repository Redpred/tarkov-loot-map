import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createHash} from 'node:crypto';
import {brotliCompressSync, gzipSync} from 'node:zlib';
import fs from 'node:fs/promises';
import path from 'node:path';
import {compactCandidates, encodeHeightRuns} from '../lib/compact-map.mjs';
import {restoreCandidates, decodeFloorFields, decodeHeightRuns} from '../../site/atlas-compact.js';
import {floorLookup} from '../../site/atlas-floor-lookup.js';
import {createSiteServer} from '../lib/site-server.mjs';
import {prefersBrotli} from '../lib/http-resource-cache.mjs';

test('candidate dictionary preserves order, nested contents and repetitions',()=>{
  const a={tpl:'a',weight:1,included:[{tpl:'b'}]}, b={...a,weight:0};
  const loot={points:[{candidates:[a,b,a]},{candidates:[structuredClone(a)]},{candidates:[]},{}]};
  const original=structuredClone(loot), dict=compactCandidates(loot);
  assert.equal(dict.length,2);
  restoreCandidates(loot,dict);
  assert.deepEqual(loot,original);
  assert.equal(loot.points[0].candidates[0],loot.points[1].candidates[0]);
  assert.throws(()=>restoreCandidates({points:[{candidates:[2]}]},dict));
});

test('height runs preserve large flat areas, negative deltas, holes and extremes',async()=>{
  const rgb=Buffer.alloc(70000*3);
  for(const [i,code] of [[0,65535],[1,42],[69998,60000],[69999,1]])rgb.writeUInt16BE(code,i*3);
  const packed=encodeHeightRuns(rgb,3,false);
  const lookup=await decodeHeightRuns(packed,70000);
  for(let i=0;i<70000;i++)assert.equal(lookup(i),rgb.readUInt16BE(i*3));
  await assert.rejects(decodeHeightRuns(packed,69999));
  await assert.rejects(decodeHeightRuns('not-a-stream',70000));
});

test('packed factory quadrants and multi-floor height codes agree with the original lookup',async()=>{
  const reg={xmin:0,xmax:2,zmin:0,zmax:1,heightOrigin:-2};
  const floors=['b','first','second','third'].map(id=>({id}));
  const samples=Uint8Array.from([20,30,80,90,100,110,130,140]);
  const fields=await decodeFloorFields({width:4,height:2,layers:[encodeHeightRuns(samples,1,true)]});
  assert.deepEqual([fields.w,fields.h],[2,1]);
  const raw=floors.map((_,i)=>[i*20+1,i?0:10]);
  const layers=raw.map(values=>encodeHeightRuns(values.flatMap(n=>[0,n,0]),3,false));
  const multi=await decodeFloorFields({width:2,height:1,layers},floors);
  for(const [a,b] of [[[null,samples],[null,fields.samples]],[[raw],[multi.heights]]]){
    const old=floorLookup(reg,floors,2,1,...a), next=floorLookup(reg,floors,2,1,...b);
    for(const x of [-1,0,.75,1,1.99,2])for(let y=-8;y<12;y+=.25){
      const pos={x,y,z:.5};
      assert.equal(next.floorAt(pos),old.floorAt(pos));
    }
  }
});

test('precompressed assets negotiate encoding, support HEAD and 304, and stale pages use source',async t=>{
  assert(!prefersBrotli('gzip, br;q=0'));
  assert(!prefersBrotli('br;q=0.2,gzip'));
  assert(prefersBrotli('br,gzip'));
  const work=path.resolve(import.meta.dirname,'../../work');
  await fs.mkdir(work,{recursive:true});
  const root=await fs.mkdtemp(path.join(work,'compact-test-'));
  const fast=path.join(root,'data/fast');
  await fs.mkdir(fast,{recursive:true});
  const hash=body=>createHash('sha256').update(body).digest('hex');
  const entry={inputs:{'index.html':hash('source'),'home.js':hash('current')}};
  for(const [name,ext] of [['file','html'],['script','js'],['style','css']]){
    const text='packed '+ext;
    entry[name]='data/fast/'+hash(text)+'.'+ext;
    for(const [suffix,body] of [['',text],['.br',brotliCompressSync(text)],['.gz',gzipSync(text)]])
      await fs.writeFile(path.join(root,entry[name]+suffix),body);
  }
  await fs.writeFile(path.join(root,'home.js'),'current');
  await fs.writeFile(path.join(root,'index.html'),'source');
  const save=async()=>fs.writeFile(path.join(fast,'pages.json'),JSON.stringify({version:1,pages:{'index.html':entry}}));
  await save();
  const server=createSiteServer(root);
  server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(async()=>{
    await new Promise(resolve=>server.close(resolve));
    assert.equal(path.dirname(root),work);
    assert.match(path.basename(root),/^compact-test-/);
    await fs.rm(root,{recursive:true,force:true});
  });
  const url='http://127.0.0.1:'+server.address().port+'/';
  const html=await fetch(url,{headers:{'accept-encoding':'br,gzip'}});
  assert.equal(html.headers.get('content-encoding'),'br');
  assert.equal(html.headers.get('cache-control'),'no-cache');
  assert.equal(await html.text(),'packed html');
  const js=await fetch(url+entry.script,{method:'HEAD',headers:{'accept-encoding':'gzip'}});
  assert.equal(js.headers.get('content-encoding'),'gzip');
  assert.match(js.headers.get('cache-control'),/immutable/);
  assert.equal((await js.arrayBuffer()).byteLength,0);
  const unchanged=await fetch(url+entry.script,{headers:{'if-none-match':js.headers.get('etag')}});
  assert.equal(unchanged.status,304);
  await fs.writeFile(path.join(root,'home.js'),'edited');
  await save();
  assert.equal(await (await fetch(url)).text(),'source');
});
