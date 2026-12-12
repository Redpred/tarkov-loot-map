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
  return result;
}

export async function createFactoryFloorMap(reg, scene, renderer, invalidate, directory='images/factory-floors/') {
  const {xmin, xmax, zmin, zmax} = reg;
  const floors=reg.floors||factoryFloors;
  const image=(file,signal)=>readImage(directory+file,signal);
  const [layers,layout]=await Promise.all([
    Promise.all((reg.floors?floors.map(f=>f.id+'-height.png'):['support.png','ceiling.png']).map(f=>image(f))),
    fetch(directory+'tiles.json').then(r=>{if(!r.ok)throw Error('楼层图块目录读取失败');return r.json();})
  ]);
  const tiles=createFloorTiles(reg,layout,scene,invalidate,directory+'tiles/');
  const [support,ceiling]=layers;
  const w=reg.floors?support.width:support.width/2,h=reg.floors?support.height:support.height/2;
  const roofs=reg.floors?null:pixels(ceiling,w,h,0);
  const samples=reg.floors?null:pixels(support,w*2,h*2,0);
  const clearance=[];
  const heights=reg.floors?layers.map(layer=>{
    const canvas=document.createElement('canvas');canvas.width=w;canvas.height=h;
    const ctx=canvas.getContext('2d');ctx.drawImage(layer,0,0);
    const data=ctx.getImageData(0,0,w,h).data;
    const codes=new Uint16Array(w*h);
    const blue=new Uint8Array(w*h);
    for(let i=0;i<codes.length;i++){codes[i]=data[4*i]*256+data[4*i+1];blue[i]=data[4*i+2];}
    clearance.push(blue);
    return codes;
  }):null;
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
  let controller, coverage, loaded, enabled=false, revision=0, warmTimer;
  const overviews=new Map();

  function pixel(x, z) {
    const col = Math.floor((x-xmin)/(xmax-xmin)*w);
    const row = Math.floor((zmax-z)/(zmax-zmin)*h);
    return col>=0 && row>=0 && col<w && row<h ? row*w+col : -1;
  }
  function elevation(index, p) {
    if (p<0) return null;
    if(heights){const code=heights[index]?.[p];return code?reg.heightOrigin+(code-1)*.05:null;}
    const row = Math.floor(p/w) + Math.floor(index/2)*h;
    const n = samples[row*w*2 + (index%2)*w + p%w];
    return n ? n/10-8 : null;
  }
  function floorAt({x,y,z}) {
    const p=pixel(x,z);
    // Loot may sit on shelves. Choose the highest support below its feet,
    // allowing a small tolerance for source coordinates embedded in a slab.
    let candidate, best=-Infinity,nearest='first',distance=Infinity;
    for (let i=0;i<floors.length;i++) {
      const level=elevation(i,p);
      if(level===null)continue;
      if(Math.abs(y-level)<distance){nearest=floors[i].id;distance=Math.abs(y-level);}
      if(level<=y+.7 && level>best){candidate=floors[i].id;best=level;}
    }
    return candidate || nearest;
  }
  function clear() {
    revision++;clearTimeout(warmTimer);controller?.abort();controller=null;
    context.clear();tiles.clear();material.map=null;coverage=null;loaded=null;enabled=false;plane.visible=false;
    for(const entry of overviews.values())entry.texture?.dispose();
    overviews.clear();
  }
  function prepare(id,signal){
    if(overviews.has(id))return overviews.get(id).ready;
    const entry={};
    overviews.set(id,entry);
    entry.ready=image(id+'.webp',signal).then(image=>{
      signal.throwIfAborted();
      if(image.width*(zmax-zmin)!==image.height*(xmax-xmin))throw Error('楼层图比例不匹配');
      entry.coverage=pixels(image,w,h,3);
      const texture=new THREE.Texture(image);
      texture.name=id;texture.colorSpace=THREE.SRGBColorSpace;texture.needsUpdate=true;
      entry.texture=texture;renderer.initTexture(texture);
      return entry;
    }).catch(error=>{
      if(overviews.get(id)===entry)overviews.delete(id);
      entry.texture?.dispose();throw error;
    });
    return entry.ready;
  }
  function warmNext(signal){
    if(signal.aborted)return;
    const next=floors.find(f=>!overviews.has(f.id));
    if(next)warmTimer=setTimeout(()=>{void prepare(next.id,signal).then(()=>warmNext(signal),()=>{});},50);
  }
  async function show(id,visible){
    const ticket=++revision;
    controller??=new AbortController();
    const {signal}=controller;
    try{
      const cached=overviews.get(id);
      const entry=cached?.texture?cached:await prepare(id,signal);
      if(ticket!==revision||signal.aborted)return false;
      material.map=entry.texture;coverage=entry.coverage;loaded=id;
      enabled=visible();plane.visible=enabled;
      void context.select(id,entry.texture.image,prepare,signal).catch(error=>{
        if(!signal.aborted)console.warn('低层背景读取失败',error);
      });
      clearTimeout(warmTimer);warmNext(signal);invalidate();
      return true;
    }catch(error){if(ticket!==revision||signal.aborted)return false;throw error;}
  }
  function fieldTexture(image){
    const texture=new THREE.Texture(image);
    texture.magFilter=texture.minFilter=THREE.NearestFilter;
    texture.generateMipmaps=false;texture.needsUpdate=true;
    return texture;
  }
  const textures=reg.floors?layers.map(fieldTexture):null;
  const uniforms=reg.floors?{mapFloorField:{value:textures[0]},mapHeightOrigin:{value:reg.heightOrigin},mapClearanceUnit:{value:reg.clearanceUnit||0},
    floorOrigin:{value:new THREE.Vector2(xmin,zmin)},floorExtent:{value:new THREE.Vector2(xmax-xmin,zmax-zmin)},floorIndex:{value:-1},
    mapGroundIndex:{value:floors.findIndex(f=>f.id==='first')}}:{floorAtlas:{value:fieldTexture(support)},firstCeiling:{value:fieldTexture(ceiling)},floorOrigin:{value:new THREE.Vector2(xmin,zmin)},
    floorExtent:{value:new THREE.Vector2(xmax-xmin,zmax-zmin)},floorIndex:{value:-1}};
  return {show, clear, floorAt, uniforms,maxDensity:layout.levels.at(-1).density,
    setModelFloor(id){
      const index=floors.findIndex(f=>f.id===id);
      uniforms.floorIndex.value=index;
      if(textures&&index>=0)uniforms.mapFloorField.value=textures[index];
    },visibleBounds:layout.visibleBounds,
    render(camera,physicalWidth){
      if(!loaded||!enabled)return;
      context.render(camera,physicalWidth);
      plane.visible=!tiles.update(camera,physicalWidth,loaded,material.map);
    },
    isWarm(id){return Boolean(overviews.get(id)?.texture);},
    get loaded(){return loaded;},
    releaseModelTextures(){if(textures){for(const t of textures)t.dispose();}else{uniforms.floorAtlas.value.dispose();uniforms.firstCeiling.value.dispose();}},
    get image(){return context.minimap||material.map?.image;},
    minimap(heading,width,height){
      const t=minimapTransform({minX:xmin,maxX:xmax,minZ:zmin,maxZ:zmax},heading,width,height,3);
      const origin=t.pixel(xmin,zmax),right=t.pixel(xmax,zmax),bottom=t.pixel(xmin,zmin);
      const {width:iw,height:ih}=material.map.image;
      return {...t,imageMatrix:[(right[0]-origin[0])/iw,(right[1]-origin[1])/iw,(bottom[0]-origin[0])/ih,(bottom[1]-origin[1])/ih,...origin],
        contains(x,y){const world=t.world(x,y);return pixel(world.x,world.z)>=0;}};
    },
    includesSurface(point,id){
      const i=floors.findIndex(f=>f.id===id);
      if(i<0)return true;
      const p=pixel(point.x,-point.z),ground=floors[i].id==='first';
      if(heights){
        const y=elevation(i,p),blue=clearance[i][p];
        const margin=reg.clearanceUnit?blue*reg.clearanceUnit:(ground&&!blue?4.2:2.65);
        return y!==null&&point.y>=y-1.05&&point.y<=y+margin;
      }
      const level=elevation(i,p);
      if(level===null&&!ground)return false;
      const foot=level??0;
      let top=foot+(i===0?1.45:ground?2.45:2.18);
      if(ground&&roofs[p]===255)top=100;
      else if(ground&&roofs[p]*.1-8>foot+1)top=Math.min(top,roofs[p]*.1-8-.32);
      return point.y>=foot-(ground?1.45:.65)&&point.y<=top;
    },
    setVisible(value){enabled=value;plane.visible=Boolean(loaded)&&value;if(!value){tiles.hide();context.hide();}},
    surface(x,z){
      const p=pixel(x,z);
      if(!loaded || p<0 || !coverage[p])return null;
      return elevation(floors.findIndex(f=>f.id===loaded),p) ?? 0;
    }
  };
}
