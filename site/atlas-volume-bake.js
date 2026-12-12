// Clip indexed triangles in Unity world space, interpolate attributes in mesh space.
import {indexCuts,matchesInstance,validCut} from './atlas-model-cuts.js';

export function overlaps(box,b,offset=0){
  for(let a=0;a<3;a++)if(b[offset+a]>box[a+3]||b[offset+a+3]<box[a])return false;
  return true;
}

function transform(p,m){
  return [0,4,8].map(o=>p[0]*m[o]+p[1]*m[o+1]+p[2]*m[o+2]+m[o+3]);
}

function nondegenerate(a,b,c){
  const x=b[0]-a[0],y=b[1]-a[1],z=b[2]-a[2],u=c[0]-a[0],v=c[1]-a[1],w=c[2]-a[2];
  return Math.hypot(y*w-z*v,z*u-x*w,x*v-y*u)>1e-12;
}

function hasArea(poly){
  for(let i=1;i+1<poly.length;i++)if(nondegenerate(poly[0].world,poly[i].world,poly[i+1].world))return true;
  return false;
}

function interpolate(a,b,t){
  const mix=(x,y)=>x.map((v,i)=>v+(y[i]-v)*t);
  return {id:-1,world:mix(a.world,b.world),attrs:mix(a.attrs,b.attrs)};
}

// Peel off the outside half of each plane. Only commit the split when a
// nonzero piece of the original face actually lies inside all six planes.
function subtract(poly,box){
  if(poly.every(v=>v.world.every((n,a)=>n>=box[a]&&n<=box[a+3])))return [];
  // A collapsed particle/billboard triangle has no rendered surface. Keeping
  // it as an untouched crossing face would retain vertices inside the cut.
  if(!hasArea(poly))return [];
  let rest=poly;const outside=[];
  for(let side=0;side<6;side++){
    const a=side%3,sign=side<3?1:-1,inside=[],away=[];
    let prev=rest.at(-1),dp=(prev.world[a]-box[side])*sign;
    for(const cur of rest){
      const dc=(cur.world[a]-box[side])*sign;
      if(dp*dc<0){
        const edge=interpolate(prev,cur,dp/(dp-dc));
        edge.world[a]=box[side];inside.push(edge);away.push(edge);
      }
      if(dc>=0)inside.push(cur);
      if(dc<=0)away.push(cur);
      prev=cur;dp=dc;
    }
    if(!hasArea(inside))return [poly];
    if(away.some(v=>(v.world[a]-box[side])*sign<0)&&hasArea(away))outside.push(away);
    rest=inside;
  }
  return outside;
}

function clipInstance(data,matrix,volumes){
  const positions=[],uvs=[],paint=[],indices=[],original=new Map(),edges=new Map();
  const min=[Infinity,Infinity,Infinity],max=[-Infinity,-Infinity,-Infinity];
  const points=Array.from({length:data.pos.length/3},(_,id)=>{
    const p=Array.from(data.pos.subarray(3*id,3*id+3));
    const attrs=p.concat(Array.from(data.uv.subarray(2*id,2*id+2)));
    if(data.paint)attrs.push(...data.paint.subarray(4*id,4*id+4));
    return {id,attrs,world:transform(p,matrix)};
  });
  function vertex(v){
    const attrs=v.attrs,table=v.id>=0?original:edges;
    const key=v.id>=0?v.id:attrs.map(Math.fround).join(',');
    if(table.has(key))return table.get(key);
    const index=positions.length/3;table.set(key,index);
    positions.push(attrs[0],attrs[1],attrs[2]);uvs.push(attrs[3],attrs[4]);
    if(data.paint)for(let i=5;i<9;i++)paint.push(Math.round(attrs[i]));
    for(let a=0;a<3;a++){min[a]=Math.min(min[a],v.world[a]);max[a]=Math.max(max[a],v.world[a]);}
    return index;
  }
  let changed=false;
  for(let i=0;i<data.index.length;i+=3){
    const face=[points[data.index[i]],points[data.index[i+1]],points[data.index[i+2]]];
    let pieces=[face];
    for(const box of volumes){
      if(!pieces.length)break;
      if([0,1,2].some(a=>face.every(p=>p.world[a]<box[a])||face.every(p=>p.world[a]>box[a+3])))continue;
      pieces=pieces.flatMap(p=>subtract(p,box));
    }
    if(pieces.length!==1||pieces[0]!==face)changed=true;
    for(const p of pieces)for(let k=1;k+1<p.length;k++){
      if(p!==face&&!nondegenerate(p[0].world,p[k].world,p[k+1].world))continue;
      indices.push(vertex(p[0]),vertex(p[k]),vertex(p[k+1]));
    }
  }
  if(!changed)return null;
  const Index=positions.length/3<=65536?Uint16Array:Uint32Array;
  return {pos:Float32Array.from(positions),uv:Float32Array.from(uvs),paint:data.paint?Uint8Array.from(paint):null,
    index:Index.from(indices),bounds:min.concat(max)};
}

export function bakeUnit(detail,source,rules){
  const mask=indexCuts(rules),volumes=rules.filter(r=>r?.clip&&r.box&&validCut(r));
  const chunks=[],meshes=[];let length=0,instances=0,triangles=0;
  const min=[Infinity,Infinity,Infinity],max=[-Infinity,-Infinity,-Infinity];
  function append(array){
    length=Math.ceil(length/4)*4;
    const offset=length;chunks.push({array,offset});length+=array.byteLength;return offset;
  }
  function emit(m,d,matrices,boxes){
    const count=matrices.length/12;
    const row={name:m.name,material:m.material,vertices:d.pos.length/3,indices:d.index.length,instances:count,
      positionOffset:append(d.pos),uvOffset:append(d.uv),paintOffset:d.paint?append(d.paint):null,
      indexComponentType:d.index.BYTES_PER_ELEMENT===2?'uint16':'uint32',indexOffset:append(d.index),
      matrixOffset:append(matrices),boundsOffset:append(boxes)};
    meshes.push(row);instances+=count;triangles+=count*row.indices/3;
    for(let i=0;i<boxes.length;i+=6)for(let a=0;a<3;a++){min[a]=Math.min(min[a],boxes[i+a]);max[a]=Math.max(max[a],boxes[i+a+3]);}
  }
  for(const m of detail.meshes){
    const matrices=new Float32Array(source,m.matrixOffset,m.instances*12),boxes=new Float32Array(source,m.boundsOffset,m.instances*6);
    const g={mesh:{name:m.name},matrices,boxes,instances:m.instances};mask(g);
    const Index=m.indexComponentType==='uint16'?Uint16Array:Uint32Array;
    const data={pos:new Float32Array(source,m.positionOffset,m.vertices*3),uv:new Float32Array(source,m.uvOffset,m.vertices*2),
      paint:m.paintOffset==null?null:new Uint8Array(source,m.paintOffset,m.vertices*4),index:new Index(source,m.indexOffset,m.indices)};
    const keep=[];
    for(let i=0;i<m.instances;i++){
      if(g.culled?.[i])continue;
      const boxesToCut=volumes.filter(r=>(!r.target||matchesInstance(r.target,g,i))&&overlaps(r.box,boxes,i*6)).map(r=>r.box);
      const matrix=matrices.subarray(i*12,i*12+12);
      const clipped=boxesToCut.length?clipInstance(data,matrix,boxesToCut):null;
      if(!clipped){keep.push(i);continue;}
      if(clipped.index.length)emit(m,clipped,matrix,Float32Array.from(clipped.bounds));
    }
    if(!keep.length)continue;
    function select(array,stride){
      if(keep.length===m.instances)return array;
      const out=new Float32Array(keep.length*stride);
      keep.forEach((id,i)=>out.set(array.subarray(id*stride,(id+1)*stride),i*stride));return out;
    }
    emit(m,data,select(matrices,12),select(boxes,6));
  }
  const output=new Uint8Array(length);
  for(const {array,offset} of chunks)output.set(new Uint8Array(array.buffer,array.byteOffset,array.byteLength),offset);
  return {buffer:output.buffer,detail:{meshes,stats:{bytes:length,exportedInstances:instances,meshGroups:meshes.length,instancedTriangles:triangles},
    bounds:instances?{min,max}:detail.bounds}};
}
