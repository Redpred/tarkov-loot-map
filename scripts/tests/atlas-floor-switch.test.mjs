import test from 'node:test';
import assert from 'node:assert/strict';
import {Scene} from 'three';
import {createFactoryFloorMap} from '../../site/factory-floor-map.js';

test('2D floor switch publishes the requested image and lower floors together',async t=>{
  const scene=new Scene(),floors=['b1','first','l2','l3'].map(id=>({id}));
  const reg={xmin:0,xmax:2,zmin:0,zmax:2,bounds:{min:[0,0,0]},floors};
  const layout={levels:[{span:2,density:1}],tiles:Object.fromEntries(floors.map(({id})=>[id,{1:[]}]))};
  const layer=Promise.withResolvers(),pending=Promise.withResolvers();
  let block=true;
  const mock=(key,value)=>{
    const previous=Object.getOwnPropertyDescriptor(globalThis,key);
    Object.defineProperty(globalThis,key,{configurable:true,value});
    t.after(()=>{if(previous)Object.defineProperty(globalThis,key,previous);else delete globalThis[key];});
  };
  mock('document',{createElement:()=>({getContext:()=>({drawImage(){},getImageData:()=>({data:new Uint8Array(16)})})})});
  mock('Image',class {width=2;height=2;async decode(){}});
  mock('fetch',async url=>{
    if(url.endsWith('tiles.json'))return Response.json(layout);
    if(block&&url.endsWith('/l2.webp')){pending.resolve();await layer.promise;}
    return new Response(new Uint8Array(1));
  });
  const view=await createFactoryFloorMap(reg,scene,null,()=>{});
  t.after(()=>view.clear());
  const show=id=>view.show(id,()=>true);
  const frame=()=>['Factory 2D overview','Lower floor overview'].map(name=>scene.getObjectByName(name).material.map?.name);
  await show('first');
  const switching=show('l3');
  await pending.promise;
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(view.loaded,'first');
  assert.deepEqual(frame(),['first',undefined]);
  block=false;layer.resolve();
  assert.equal(await switching,true);
  assert.deepEqual(frame(),['l3','first+l2']);
  const stale=show('l2'),latest=show('b1');
  assert.deepEqual(await Promise.all([stale,latest]),[false,true]);
  assert.deepEqual(frame(),['b1',undefined]);
  const cancelled=show('l3');
  view.clear();
  assert.equal(await cancelled,false);
  assert.deepEqual(frame(),[undefined,undefined]);
});
