import {decodeFloorFields} from './atlas-compact.js';
import {floorLookup} from './atlas-floor-lookup.js';
import * as THREE from 'three';
import {createFloorContext} from './floor-context.js';
import {createFloorTiles} from './factory-floor-tiles.js';
import {minimapTransform} from './atlas-minimap.js';

export const factoryFloors = [
  {id:'basement', name:'地下1层'}, {id:'first', name:'1层'},
  {id:'second', name:'2层'}, {id:'third', name:'3层'}
];


async function readImage(file, signal) {
  const response = await fetch(file, {signal});
  if (!response.ok) throw Error('楼层图读取失败');
  const url = URL.createObjectURL(await response.blob());
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    signal?.throwIfAborted();
    return image;
  } finally { URL.revokeObjectURL(url); }
}

function pixels(image, width, height, channel) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d', {willReadFrequently:true});
  context.drawImage(image, 0, 0, width, height);
  const rgba = context.getImageData(0, 0, width, height).data;
  const result = new Uint8Array(width * height);
  for (let i=0; i<result.length; i++) result[i] = rgba[i*4+channel];
  canvas.width=canvas.height=0;
  return result;
}

export async function createFactoryFloorMap(reg, scene, renderer, invalidate, directory='images/factory-floors/',{fields,initialFloor}={}) {
  const {xmin, xmax, zmin, zmax} = reg;
  const floors=reg.floors||factoryFloors;
  const image=(file,signal)=>readImage(directory+file,signal);
  // The continuous 3D cut no longer samples the floor images. Only the
  // exact support codes are needed for 2D point filtering and picking.
  async function readSupports(){
    fields=await fields;
    if(fields){
      try{return await decodeFloorFields(fields,reg.floors);}
      catch(error){console.warn('楼层索引不可用，改读原始高度图',error);}
    }
    if(!reg.floors){
      const support=await image('support.png');
      return {w:support.width/2,h:support.height/2,samples:pixels(support,support.width,support.height,0)};
    }
    const heights=await Promise.all(floors.map(async floor=>{
      const layer=await image(floor.id+'-height.png');
      const canvas=document.createElement('canvas');
      const w=canvas.width=layer.width,h=canvas.height=layer.height;
      const ctx=canvas.getContext('2d',{willReadFrequently:true});
      ctx.drawImage(layer,0,0);
      const rgba=ctx.getImageData(0,0,w,h).data;
      canvas.width=canvas.height=0;
      const codes=new Uint16Array(w*h);
      for(let i=0;i<codes.length;i++)codes[i]=rgba[i*4]*256+rgba[i*4+1];
      return {w,h,codes};
    }));
    return {w:heights[0].w,h:heights[0].h,heights:heights.map(layer=>layer.codes)};
  }
  let controller=initialFloor?new AbortController():null;
  const firstImage=initialFloor?image(initialFloor+'.webp',controller.signal):null;
  firstImage?.catch(()=>{});
  const [{w,h,samples,heights},layout]=await Promise.all([
    readSupports(),
    fetch(directory+'tiles.json').then(r=>{if(!r.ok)throw Error('楼层图块目录读取失败');return r.json();})
  ]);
  const tiles=createFloorTiles(reg,layout,scene,invalidate,directory+'tiles/');
  const geometry = new THREE.PlaneGeometry(xmax-xmin, zmax-zmin);
  geometry.rotateX(-Math.PI/2);
  const material = new THREE.MeshBasicMaterial({transparent:true, depthWrite:false});
  const plane = new THREE.Mesh(geometry, material);
  plane.position.set((xmin+xmax)/2, reg.bounds.min[1]-1, -(zmin+zmax)/2);
  plane.name='Factory 2D overview';
  plane.renderOrder = -100;
  plane.visible = false;
  scene.add(plane);
  const context=createFloorContext(reg,layout,floors,plane,scene,directory,invalidate);
  let coverage, loaded, enabled=false, revision=0;
  const overviews=new Map();

  const {pixel,elevation,floorAt}=floorLookup(reg,floors,w,h,heights,samples);
  function clear() {
    revision++;controller?.abort();controller=null;
    context.clear();tiles.clear();material.map=null;coverage=null;loaded=null;enabled=false;plane.visible=false;
    for(const entry of overviews.values())entry.texture?.dispose();
    overviews.clear();
  }
  function prepare(id,signal,pendingImage){
    if(overviews.has(id))return overviews.get(id).ready;
    const entry={};
    overviews.set(id,entry);
    entry.ready=(pendingImage||image(id+'.webp',signal)).then(image=>{
      signal.throwIfAborted();
      if(image.width*(zmax-zmin)!==image.height*(xmax-xmin))throw Error('楼层图比例不匹配');
      const texture=new THREE.Texture(image);
      texture.name=id;texture.colorSpace=THREE.SRGBColorSpace;texture.needsUpdate=true;
      entry.texture=texture;
      return entry;
    }).catch(error=>{
      if(overviews.get(id)===entry)overviews.delete(id);
      entry.texture?.dispose();throw error;
    });
    return entry.ready;
  }
  // Keep the active overview and at most one recently used floor. Lower
  // floor compositing only needs decoded images, never extra GPU uploads.
  function trim(){
    let previous;
    for(const [key,entry] of [...overviews].reverse()){
      if(!entry.texture||key===loaded)continue;
      if(!previous){previous=entry;continue;}
      entry.texture.dispose();overviews.delete(key);
    }
  }
  if(initialFloor){
    void prepare(initialFloor,controller.signal,firstImage).catch(()=>{});
  }
  async function show(id,visible){
    const ticket=++revision;
    controller??=new AbortController();
    const {signal}=controller;
    try{
      const [entry,layers]=await Promise.all([
        prepare(id,signal),
        context.readLayers(id,prepare,signal).catch(error=>{
          if(!signal.aborted&&ticket===revision)console.warn('低层背景读取失败',error);
          return [];
        })
      ]);
      if(ticket!==revision||signal.aborted)return false;
      // Commit the overview, lower floors and minimap together, after the last await.
      entry.coverage??=pixels(entry.texture.image,w,h,3);
      context.select(id,entry.texture.image,layers);
      overviews.delete(id);overviews.set(id,entry);
      material.map=entry.texture;coverage=entry.coverage;loaded=id;
      enabled=visible();plane.visible=enabled;
      trim();
      invalidate();
      return true;
    }catch(error){if(ticket!==revision||signal.aborted)return false;throw error;}
  }
  return {show,clear,floorAt,maxDensity:layout.levels.at(-1).density,visibleBounds:layout.visibleBounds,
    render(camera,physicalWidth){
      if(!loaded||!enabled)return;
      context.render(camera,physicalWidth);
      plane.visible=!tiles.update(camera,physicalWidth,loaded,material.map);
    },
    isWarm(id){return Boolean(overviews.get(id)?.texture);},
    get loaded(){return loaded;},
    get image(){return context.minimap||material.map?.image;},
    minimap(heading,width,height){
      const t=minimapTransform({minX:xmin,maxX:xmax,minZ:zmin,maxZ:zmax},heading,width,height,3);
      const origin=t.pixel(xmin,zmax),right=t.pixel(xmax,zmax),bottom=t.pixel(xmin,zmin);
      const {width:iw,height:ih}=material.map.image;
      return {...t,imageMatrix:[(right[0]-origin[0])/iw,(right[1]-origin[1])/iw,(bottom[0]-origin[0])/ih,(bottom[1]-origin[1])/ih,...origin],
        contains(x,y){const world=t.world(x,y);return pixel(world.x,world.z)>=0;}};
    },
    setVisible(value){enabled=value;plane.visible=Boolean(loaded)&&value;if(!value){tiles.hide();context.hide();}},
    surface(x,z){
      const p=pixel(x,z);
      if(!loaded || p<0 || !coverage[p])return null;
      return elevation(floors.findIndex(f=>f.id===loaded),p) ?? 0;
    }
  };
}
