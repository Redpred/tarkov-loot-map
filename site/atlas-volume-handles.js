import * as THREE from 'three';

// The map uses an orthographic orbit camera. Project one metre along each
// axis to convert a handle's screen displacement back to Unity metres.
export function createVolumeHandles({viewport,camera,getBox,setBox}){
  const layer=document.createElement('div');layer.className='volume-handles';viewport.append(layer);
  const handles=[],world=new THREE.Vector3();
  let drag=null;
  function project(p){
    const q=world.set(p[0],p[1],-p[2]).project(camera());
    return {x:(1+q.x)*viewport.clientWidth/2,y:(1-q.y)*viewport.clientHeight/2,z:q.z};
  }
  function position(box,k){
    const p=[0,1,2].map(i=>(box[i]+box[i+3])/2);
    if(k<6)p[k%3]=box[k];
    return p;
  }
  function draw(){
    const b=getBox();layer.hidden=!b;if(!b)return;
    camera().updateMatrixWorld();
    for(const [k,handle] of handles.entries()){
      const p=project(position(b,k));
      handle.hidden=Math.abs(p.z)>1;
      handle.style.left=p.x+'px';handle.style.top=p.y+'px';
    }
  }
  for(let k=0;k<7;k++){
    const axis=k%3,label=k===6?'移动':'XYZ'[axis]+(k<3?'−':'+');
    const h=document.createElement('button');h.type='button';h.textContent=label;h.dataset.handle=k;
    h.title=k===6?'拖动平移选框':'拖动调整 '+label+' 面';h.setAttribute('aria-label',h.title);
    handles.push(h);layer.append(h);
    h.onpointerdown=e=>{
      if(e.button!==0||drag)return;
      const box=getBox();if(!box)return;
      e.preventDefault();h.setPointerCapture(e.pointerId);
      const p=position(box,k),a=project(p);p[axis]+=1;const b=project(p);
      const cam=camera(),scale=(cam.top-cam.bottom)/cam.zoom/viewport.clientHeight;
      let dx=b.x-a.x,dy=b.y-a.y;
      if(dx*dx+dy*dy<.09/(scale*scale)){dx=0;dy=-1/scale;}
      drag={id:e.pointerId,box:box.slice(),x:e.clientX,y:e.clientY,dx,dy,scale};
    };
    h.onpointermove=e=>{
      if(drag?.id!==e.pointerId||!h.hasPointerCapture(e.pointerId))return;
      const next=drag.box.slice(),x=e.clientX-drag.x,y=e.clientY-drag.y;
      if(k===6){
        const d=new THREE.Vector3(x*drag.scale,-y*drag.scale,0).applyQuaternion(camera().quaternion);
        for(const [i,n] of [d.x,d.y,-d.z].entries()){next[i]+=n;next[i+3]+=n;}
      }else{
        const delta=(x*drag.dx+y*drag.dy)/(drag.dx**2+drag.dy**2);
        next[k]=k<3?Math.min(next[k]+delta,next[k+3]-.01):Math.max(next[k]+delta,next[k-3]+.01);
      }
      setBox(next);
    };
    h.onlostpointercapture=()=>{drag=null;};
    h.onpointerup=h.onpointercancel=e=>{if(h.hasPointerCapture(e.pointerId))h.releasePointerCapture(e.pointerId);drag=null;};
  }
  return draw;
}
