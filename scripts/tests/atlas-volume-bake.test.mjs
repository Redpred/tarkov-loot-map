import assert from 'node:assert/strict';
import test from 'node:test';
import {bakeUnit} from '../../site/atlas-volume-bake.js';

function source(){
  const buffer=new ArrayBuffer(292);
  new Float32Array(buffer,0,12).set([-2,0,-2,2,0,-2,2,0,2,-2,0,2]);
  new Float32Array(buffer,48,8).set([0,0,1,0,1,1,0,1]);
  new Uint8Array(buffer,80,16).set([0,0,255,255,200,0,255,255,200,200,255,255,0,200,255,255]);
  new Uint16Array(buffer,96,6).set([0,1,2,0,2,3]);
  new Float32Array(buffer,108,24).set([1,0,0,0,0,1,0,3,0,0,1,5,1,0,0,20,0,1,0,3,0,0,1,5]);
  new Float32Array(buffer,204,12).set([-2,3,3,2,3,7,18,3,3,22,3,7]);
  const mesh={name:'platform',material:2,vertices:4,indices:6,instances:2,positionOffset:0,uvOffset:48,paintOffset:80,
    indexOffset:96,indexComponentType:'uint16',matrixOffset:108,boundsOffset:204};
  return {buffer,detail:{meshes:[mesh],bounds:{min:[-2,3,3],max:[22,3,7]}}};
}
function checkSurface(out){
  let area=0;
  for(const m of out.detail.meshes){
    const p=new Float32Array(out.buffer,m.positionOffset,3*m.vertices),uv=new Float32Array(out.buffer,m.uvOffset,2*m.vertices);
    const colors=new Uint8Array(out.buffer,m.paintOffset,4*m.vertices),idx=new Uint16Array(out.buffer,m.indexOffset,m.indices);
    for(let i=0;i<m.vertices;i++){
      assert(Math.abs((p[3*i]+2)/4-uv[2*i])<1e-6);
      assert(Math.abs((p[3*i+2]+2)/4-uv[2*i+1])<1e-6);
      assert(Math.abs(uv[2*i]*200-colors[4*i])<=.51);
    }
    for(let k=0;k<idx.length;k+=3){
      const [a,b,c]=idx.subarray(k,k+3).map(i=>3*i);
      const double=(p[b]-p[a])*(p[c+2]-p[a+2])-(p[b+2]-p[a+2])*(p[c]-p[a]);
      assert(double>0);area+=double*m.instances/2;
    }
  }
  return area;
}
test('subtraction opens an interior hole, interpolates UV/paint and preserves the remote instance',()=>{
  const {detail,buffer}=source(),hash=Buffer.from(buffer).toString('hex');
  const out=bakeUnit(detail,buffer,[{clip:true,box:[-1,3,4,1,4,6]}]);
  assert.equal(out.detail.meshes.length,2);assert.equal(checkSurface(out),28);
  assert.equal(Buffer.from(buffer).toString('hex'),hash);
});
test('overlapping cuts subtract their union and legacy boxes retain whole-instance semantics',()=>{
  const {detail,buffer}=source(),box=[-1,2,4,1,4,6],overlap=[0,2,4,2,4,6];
  assert.equal(checkSurface(bakeUnit(detail,buffer,[{box,clip:true},{box:overlap,clip:true}])),26);
  assert.equal(checkSurface(bakeUnit(detail,buffer,[{box}])),32);
  const all=bakeUnit(detail,buffer,[{box:[-2,2,3,22,4,7],clip:true}]);
  assert.equal(all.buffer.byteLength,0);assert.equal(all.detail.meshes.length,0);
});

test('a crossing batch does not retain collapsed particle faces inside the volume',()=>{
  const {buffer,detail}=source();
  new Uint16Array(buffer,96,6).set([0,0,0,0,2,3]);
  const out=bakeUnit(detail,buffer,[{clip:true,box:[-3,2,2,0,4,8]}]);
  const clipped=out.detail.meshes[0];
  assert.equal(clipped.instances,1);
  const pos=new Float32Array(out.buffer,clipped.positionOffset,clipped.vertices*3);
  for(let i=0;i<pos.length;i+=3)assert(pos[i]>=0);
});

test('targeted cuts preserve overlapping placements and other meshes, including after another bake',()=>{
  const {buffer,detail}=source(),first=detail.meshes[0];
  const matrices=new Float32Array(buffer,first.matrixOffset,24);
  matrices[15]=1;
  new Float32Array(buffer,first.boundsOffset+24,6).set([-1,3,3,3,3,7]);
  detail.meshes.push({...first,material:3},{...first,name:'walkway'});
  const target={name:first.name,matrix:Array.from(matrices.subarray(0,12))};
  const rule={clip:true,box:[-1,2,4,1,4,6],target};
  const clipped=bakeUnit(detail,buffer,[rule]);
  assert.equal(checkSurface(clipped),88); // Two target materials each lose 4 m².
  for(const m of clipped.detail.meshes){
    const tx=new Float32Array(clipped.buffer,m.matrixOffset,12)[3];
    if(m.name==='walkway'||tx===1){
      assert.deepEqual(new Float32Array(clipped.buffer,m.positionOffset,m.vertices*3),new Float32Array(buffer,0,12));
      assert.deepEqual(new Uint16Array(clipped.buffer,m.indexOffset,m.indices),new Uint16Array(buffer,96,6));
      assert.equal(m.instances,m.name==='walkway'?2:1);
    }
  }
  const cover={...rule,box:[-5,0,0,5,6,10]};
  for(const input of [{detail,buffer},clipped]){
    const out=bakeUnit(input.detail,input.buffer,[cover]);
    assert.equal(checkSurface(out),64);
    for(const m of out.detail.meshes.filter(m=>m.name==='platform'))
      assert.equal(new Float32Array(out.buffer,m.matrixOffset,12)[3],1);
  }
  const global={clip:true,box:[2,2,3,3,4,7]};
  assert.equal(checkSurface(bakeUnit(detail,buffer,[rule,global])),76);
  for(const invalid of [null,{}, {name:'platform',matrix:[]}]){
    assert.equal(checkSurface(bakeUnit(detail,buffer,[{...cover,target:invalid}])),96);
  }
});
