import * as THREE from 'three';

const cacheBudget=144*1024*1024;
const concurrency=2;


// Every visible rectangle gets exactly one texture. While a detail tile decodes,
// the same quad samples its registered parent or overview without double drawing edges.
export function createFloorTiles(reg,layout,scene,invalidate,tileRoot='images/factory-floors/tiles/',options={}){
  const width=reg.xmax-reg.xmin,height=reg.zmax-reg.zmin,gutter=layout.gutter;
  const availability=new Map();
  for(const [floor,byDensity] of Object.entries(layout.tiles))
    for(const level of layout.levels)availability.set(floor+'/'+level.density,new Set(byDensity[level.density]));
  const group=new THREE.Group();
  group.name=options.name||'Factory 2D tiles';scene.add(group);
  const cells=new Map(),cache=new Map(),pending=new Map(),failures=new Map();
  let demand=new Map(),pinned=new Set(),bytes=0,signature='',revision=0;
  function tile(floor,level,col,row,parentLevel=null){
    const coord=col+'-'+row,prefix=floor+'/'+level.density;
    const exists=availability.get(prefix)?.has(coord);
    if(!exists&&(!parentLevel||!availability.get(floor+'/'+parentLevel.density)?.has(Math.floor(col*level.span/parentLevel.span)+'-'+Math.floor(row*level.span/parentLevel.span))))return null;
    const x=col*level.span,y=row*level.span;
    return {key:prefix+'/'+coord,exists,x,y,w:Math.min(level.span,width-x),h:Math.min(level.span,height-y),density:level.density};
  }
  function disposeEntry(entry){
    entry.texture.dispose();entry.bitmap.close();bytes-=entry.bytes;
  }
  function evict(){
    for(const [key,entry] of cache){
      if(bytes<=(options.budget||cacheBudget))break;
      if(!pinned.has(key)){disposeEntry(entry);cache.delete(key);}
    }
  }
  function cached(info){
    if(!info)return null;
    const entry=cache.get(info.key);
    if(entry){cache.delete(info.key);cache.set(info.key,entry);}
    return entry;
  }
  function pump(){
    for(const info of demand.values()){
      if(pending.size>=concurrency)break;
      if(cache.has(info.key)||pending.has(info.key)||failures.has(info.key))continue;
      const controller=new AbortController();
      pending.set(info.key,controller);
      void load(info,controller);
    }
  }
  async function load(info,controller){
    let bitmap;
    try{
      if(options.readTile) bitmap=await options.readTile(info,controller.signal);
      else {
        const res=await fetch(tileRoot+info.key+'.webp',{signal:controller.signal});
        if(!res.ok)throw Error('HTTP '+res.status);
        bitmap=await createImageBitmap(await res.blob(),{imageOrientation:'flipY',premultiplyAlpha:'none'});
      }
      controller.signal.throwIfAborted();
      if(bitmap.width!==info.w*info.density+2*gutter||bitmap.height!==info.h*info.density+2*gutter)
        throw Error('高清图块尺寸不符');
      const texture=new THREE.Texture(bitmap);
      texture.name=info.key;texture.flipY=false;texture.colorSpace=THREE.SRGBColorSpace;texture.needsUpdate=true;
      const size=Math.ceil(bitmap.width*bitmap.height*4*4/3);
      cache.set(info.key,{texture,bitmap,bytes:size});bytes+=size;bitmap=null;
      revision++;evict();invalidate();
    }catch(error){
      if(!controller.signal.aborted){
        console.warn('高清图块读取失败',info.key,error);
        const retry=setTimeout(()=>{failures.delete(info.key);if(demand.has(info.key))pump();},15000);
        failures.set(info.key,retry);
      }
    }finally{
      bitmap?.close();
      if(pending.get(info.key)===controller)pending.delete(info.key);
      pump();
    }
  }
  function removeCell(key,mesh){
    mesh.removeFromParent();mesh.geometry.dispose();mesh.material.dispose();cells.delete(key);
  }
  function stop(){
    demand=new Map();pinned=new Set();
    for(const ctl of pending.values())ctl.abort();
    for(const [key,mesh] of cells)removeCell(key,mesh);
    signature='';group.visible=false;
  }
  function clear(){
    stop();
    for(const e of cache.values())disposeEntry(e);
    cache.clear();for(const timer of failures.values())clearTimeout(timer);failures.clear();
  }
  function drawCell(rect,entryInfo,texture){
    let mesh=cells.get(rect.key);
    if(!mesh){
      const geo=new THREE.PlaneGeometry(rect.w,rect.h);geo.rotateX(-Math.PI/2);
      mesh=new THREE.Mesh(geo,new THREE.MeshBasicMaterial({transparent:true,depthWrite:false,opacity:options.opacity??1,map:texture}));
      mesh.position.set(reg.xmin+rect.x+rect.w/2,reg.bounds.min[1]-1,-reg.zmax+rect.y+rect.h/2);
      mesh.renderOrder=options.order??-100;group.add(mesh);cells.set(rect.key,mesh);
    }
    if(mesh.userData.source===texture.uuid)return;
    const src=entryInfo||{x:0,y:0,w:width,h:height,density:1};
    const pad=entryInfo?gutter/src.density:0;
    const u=(x)=>(x-src.x+pad)/(src.w+2*pad);
    const v=(y)=>1-(y-src.y+pad)/(src.h+2*pad);
    const uv=mesh.geometry.attributes.uv,left=u(rect.x),right=u(rect.x+rect.w),top=v(rect.y),bottom=v(rect.y+rect.h);
    uv.setXY(0,left,top);uv.setXY(1,right,top);uv.setXY(2,left,bottom);uv.setXY(3,right,bottom);uv.needsUpdate=true;
    mesh.material.map=texture;mesh.userData.source=texture.uuid;
  }
  const corners=Array.from({length:4},()=>new THREE.Vector3());
  function update(camera,physicalWidth,floor,overview){
    const px=physicalWidth*camera.zoom/(camera.right-camera.left);
    if(!overview||px<=(layout.overviewDensity||12)*1.2){
      if(group.visible)stop();
      return false;
    }
    const level=layout.levels.find(l=>px<=l.density*1.25)||layout.levels.at(-1);
    const parentLevel=layout.levels[layout.levels.indexOf(level)-1];
    camera.updateMatrixWorld();
    for(let i=0;i<4;i++)corners[i].set(i%2?1:-1,i<2?1:-1,0).unproject(camera);
    const xs=corners.map(p=>(p.x-reg.xmin)/level.span),ys=corners.map(p=>(reg.zmax+p.z)/level.span);
    const left=Math.max(0,Math.floor(Math.min(...xs))),right=Math.min(Math.ceil(width/level.span)-1,Math.floor(Math.max(...xs)));
    const top=Math.max(0,Math.floor(Math.min(...ys))),bottom=Math.min(Math.ceil(height/level.span)-1,Math.floor(Math.max(...ys)));
    const next=[floor,level.density,left,right,top,bottom,revision].join(':');
    if(signature===next)return true;
    signature=next;group.visible=true;
    const rects=[];
    for(let row=top;row<=bottom;row++)for(let col=left;col<=right;col++){
      const r=tile(floor,level,col,row,level===layout.levels.at(-1)?parentLevel:null);
      if(r){r.priority=Math.hypot(col-(left+right)/2,row-(top+bottom)/2);rects.push(r);}
    }
    rects.sort((a,b)=>a.priority-b.priority);
    const needed=new Set(rects.map(r=>r.key));
    for(const [key,mesh] of cells)if(!needed.has(key))removeCell(key,mesh);
    const parents=new Map();
    demand=new Map();pinned=new Set();
    for(const r of rects){
      const parent=parentLevel?tile(floor,parentLevel,Math.floor(r.x/parentLevel.span),Math.floor(r.y/parentLevel.span)):null;
      parents.set(r.key,parent);
      if(parent&&!cache.has(r.key)){demand.set(parent.key,parent);pinned.add(parent.key);}
    }
    for(const r of rects){
      if(r.exists){demand.set(r.key,r);pinned.add(r.key);}
      const parent=parents.get(r.key),detail=cached(r),fallback=!detail&&cached(parent);
      drawCell(r,detail?r:fallback?parent:null,detail?.texture||fallback?.texture||overview);
    }
    for(const [key,ctl] of pending)if(!demand.has(key))ctl.abort();
    evict();pump();return true;
  }
  return {update,clear,hide:stop};
}
