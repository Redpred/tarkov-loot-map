// Run with desktop Electron after factory-floor-support.py. --source=<directory>
// selects a restored original Factory mesh and its matching textures.
import {app,BrowserWindow} from 'electron';
import fs from 'node:fs/promises';
import path from 'node:path';
import http from 'node:http';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {createRequire} from 'node:module';

const root=path.resolve(import.meta.dirname,'..'), site=path.join(root,'site');
const work=path.resolve(root,process.argv.find(s=>s.startsWith('--work='))?.slice(7)||'work/factory-2d-hd/bake');
const upperOnly=process.argv.includes('--upper-only');
const out=path.resolve(root,process.argv.find(s=>s.startsWith('--output='))?.slice(9)||'site/images/factory-floors');
const source=path.resolve(root,process.argv.find(s=>s.startsWith('--source='))?.slice(9)||'site/data/atlas');
const sharp=createRequire(path.join(root,'package.json'))('sharp');
const names=['basement','first','second','third'];
const levels=[{density:48,span:32},{density:192,span:8}];
const gutter=2;
app.setPath('userData',path.join(work,'profile'));
const server=http.createServer(async(req,res)=>{
  try{
    const url=new URL(req.url,'http://localhost').pathname;
    if(url==='/capture'){
      res.setHeader('Content-Type','text/html');
      res.end('<script type="importmap">{"imports":{"three":"/vendor/three.module.js"}}</script>');return;
    }
    const base=url.startsWith('/source/')?source:url.startsWith('/mask/')?work:url.startsWith('/floors/')?out:site;
    const relative=base===site?url.slice(1):url.slice(url.indexOf('/',1)+1);
    const file=path.resolve(base,relative);
    if(!file.startsWith(base+path.sep))throw Error('Invalid path');
    const types={'.js':'text/javascript','.json':'application/json','.webp':'image/webp','.png':'image/png'};
    res.setHeader('Content-Type',types[path.extname(file)]||'application/octet-stream');
    res.end(await fs.readFile(file));
  }catch{res.writeHead(404);res.end();}
});

async function createCapture(){
  const THREE=await import('three');
  const {buildGeometryGroups}=await import('/atlas-sectors.js');
  const {createMaterialLibrary}=await import('/factory-materials.js');
  const json=async url=>(await fetch(url)).json();
  const base='/floors/';
  const [reg,m,buffer,atlas,ceiling]=await Promise.all([
    json(base+'registration.json'),json('/source/factory-geometry.json'),
    fetch('/source/factory-geometry.bin').then(r=>r.arrayBuffer()),
    new THREE.TextureLoader().loadAsync(base+'support.png'),new THREE.TextureLoader().loadAsync(base+'ceiling.png')
  ]);
  if(reg.sha256!==m.sha256||reg.sceneSha256!==m.sceneSha256)throw Error('工厂楼层坐标版本不匹配');
  for(const t of [atlas,ceiling])t.minFilter=t.magFilter=THREE.NearestFilter;
  const floor={value:0}, extent=new THREE.Vector2(reg.xmax-reg.xmin,reg.zmax-reg.zmin);
  const library=createMaterialLibrary(m,{low:{value:-100},high:{value:100},floorAtlas:{value:atlas},
    firstCeiling:{value:ceiling},floorIndex:floor,floorOrigin:{value:new THREE.Vector2(reg.xmin,reg.zmin)},floorExtent:{value:extent}},'/source/');
  const materials=await library.acquire(m.meshes.map(v=>v.material));
  // Generate mipmaps from covered texels. Applying the original 0.8 cut to
  // an averaged alpha makes an entire distant grating vanish at once.
  const captureDensity={value:1};
  for(const [id,material] of materials){
    const source=m.materials[id];
    if(source.role!=='cutout'||!/^floor_metal_grate_/i.test(source.tex))continue;
    const image=material.uniforms.baseMap.value.image,canvas=document.createElement('canvas');
    canvas.width=image.width;canvas.height=image.height;
    const ctx=canvas.getContext('2d');ctx.drawImage(image,0,0);
    const {data}=ctx.getImageData(0,0,canvas.width,canvas.height);
    const mask=new Uint8Array(canvas.width*canvas.height);
    for(let i=0;i<mask.length;i++)mask[i]=data[i*4+3]>=source.cut*255?255:0;
    const tex=new THREE.DataTexture(mask,canvas.width,canvas.height,THREE.RedFormat);
    tex.flipY=true;tex.wrapS=tex.wrapT=THREE.RepeatWrapping;tex.generateMipmaps=true;
    tex.minFilter=THREE.LinearMipmapLinearFilter;tex.magFilter=THREE.LinearFilter;tex.needsUpdate=true;
    material.uniforms.grateCoverage={value:tex};material.uniforms.captureDensity=captureDensity;
    material.fragmentShader='uniform sampler2D grateCoverage;uniform float captureDensity;\n'+
      material.fragmentShader.replace('if(sampleColor.a<cutoff)discard;',`
        if(floorIndex>=2.){
          float coverage=texture2D(grateCoverage,st(rawUV,uvTransform)).r;
          // World-locked ordered coverage aligns across tiles and their gutters.
          vec2 cell=mod(floor((vec2(world.x,-world.z)-floorOrigin)*captureDensity),4.);
          vec2 lowBit=mod(cell,2.),highBit=floor(cell*.5);
          float lowRank=2.*mod(lowBit.x+lowBit.y,2.)+lowBit.y;
          float highRank=2.*mod(highBit.x+highBit.y,2.)+highBit.y;
          if(coverage<(lowRank*4.+highRank+.5)/16.)discard;
        }else if(sampleColor.a<cutoff)discard;`);
  }
  const world=new THREE.Scene(), game=new THREE.Group();
  game.scale.z=-1;world.add(game);
  const groups=buildGeometryGroups(m,buffer,materials);
  const matrix=new THREE.Matrix4();
  for(const {mesh} of groups){mesh.frustumCulled=false;game.add(mesh);}
  const camera=new THREE.OrthographicCamera(-1,1,1,-1,.1,160);
  camera.up.set(0,0,-1);
  const renderer=new THREE.WebGLRenderer({antialias:false,alpha:true,premultipliedAlpha:false,preserveDrawingBuffer:true});
  const target=new THREE.WebGLRenderTarget(1,1,{samples:4,depthTexture:new THREE.DepthTexture(1,1)});
  target.texture.colorSpace=THREE.SRGBColorSpace;
  const post=new THREE.Scene(), screenCamera=new THREE.Camera();
  const shader=new THREE.ShaderMaterial({
    uniforms:{colorMap:{value:target.texture},depthMap:{value:target.depthTexture},keep:{value:null},
      useMask:{value:false},region:{value:new THREE.Vector4()},origin:{value:new THREE.Vector2(reg.xmin,reg.zmin)},extent:{value:extent},stepUV:{value:new THREE.Vector2()}},
    depthTest:false,depthWrite:false,
    vertexShader:'varying vec2 v;void main(){v=uv;gl_Position=vec4(position.xy,0.,1.);}',
    fragmentShader:`varying vec2 v;uniform sampler2D colorMap,depthMap,keep;uniform bool useMask;
      uniform vec4 region;uniform vec2 origin,extent,stepUV;
      float occlusion(float z,vec2 offset){return clamp((z-texture2D(depthMap,v+offset*stepUV).r)*195.,0.,1.);}
      void main(){
        vec2 coord=(region.xy+v*region.zw-origin)/extent;
        if(useMask&&texture2D(keep,coord).r<.5)discard;
        vec4 c=texture2D(colorMap,v);if(c.a<.002)discard;
        float z=texture2D(depthMap,v).r;
        float shade=occlusion(z,vec2(-1.,0.))+occlusion(z,vec2(0.,1.))+occlusion(z,vec2(-.5,.5))+occlusion(z,vec2(.5,-.5));
        gl_FragColor=vec4(c.rgb*(1.-.082*shade),c.a);
        #include <colorspace_fragment>
      }`
  });
  post.add(new THREE.Mesh(new THREE.PlaneGeometry(2,2),shader));
  const masks=new Map();
  window.setMask=async name=>{
    if(!masks.has(name))masks.set(name,await new THREE.TextureLoader().loadAsync('/mask/'+name+'-keep.png'));
    shader.uniforms.keep.value=masks.get(name);shader.uniforms.useMask.value=true;
  };
  window.capture=({index,left,top,width,height,density,pad})=>{
    // Render extra geometry beyond tile edges for identical contact shading at seams.
    const extra=pad/density;
    const x=left-extra,z=top+extra,ww=width+2*extra,hh=height+2*extra;
    const pw=Math.round(ww*density),ph=Math.round(hh*density);
    floor.value=index;
    captureDensity.value=density;
    for(const {mesh,boxes,matrices,instances} of groups){
      let count=0;
      for(let i=0;i<instances;i++){
        const k=i*6;
        if(boxes[k]>x+ww||boxes[k+3]<x||boxes[k+2]>z||boxes[k+5]<z-hh)continue;
        matrix.set(...matrices.subarray(i*12,i*12+12),0,0,0,1);
        mesh.setMatrixAt(count++,matrix);
      }
      mesh.count=count;mesh.visible=count>0;if(count)mesh.instanceMatrix.needsUpdate=true;
    }
    if(target.width!==pw||target.height!==ph){target.setSize(pw,ph);renderer.setSize(pw,ph,false);}
    camera.left=-ww/2;camera.right=ww/2;camera.top=hh/2;camera.bottom=-hh/2;camera.updateProjectionMatrix();
    camera.position.set(x+ww/2,80,-z+hh/2);camera.lookAt(camera.position.x,0,camera.position.z);
    shader.uniforms.region.value.set(x,z-hh,ww,hh);shader.uniforms.stepUV.value.set(.28/ww,.28/hh);
    renderer.setRenderTarget(target);renderer.render(world,camera);
    renderer.setRenderTarget(null);renderer.render(post,screenCamera);
    return renderer.domElement.toDataURL('image/png').split(',')[1];
  };
}

async function run(){
  await fs.mkdir(work,{recursive:true});
  const reg=JSON.parse(await fs.readFile(path.join(out,'registration.json'),'utf8'));
  const raw=await fs.readFile(path.join(source,'factory-geometry.bin'));
  if(createHash('sha256').update(raw).digest('hex')!==reg.sha256)throw Error('工厂原规格模型校验失败');
  await app.whenReady();
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const win=new BrowserWindow({show:false,webPreferences:{backgroundThrottling:false}});
  win.webContents.on('console-message',e=>{if(e.level==='error')console.error(e.message);});
  await win.loadURL('http://127.0.0.1:'+server.address().port+'/capture');
  const evaluate=js=>win.webContents.executeJavaScript(js);
  await evaluate('('+createCapture.toString()+')()');
  const width=reg.xmax-reg.xmin,height=reg.zmax-reg.zmin;
  const full={left:reg.xmin,top:reg.zmax,width,height,pad:0};
  const capture=async settings=>Buffer.from(await evaluate('window.capture('+JSON.stringify(settings)+')'),'base64');
  for(const [index,name] of names.entries())
    await fs.writeFile(path.join(work,name+'-raw.png'),await capture({index,...full,density:16}));
  execFileSync('python',[path.join(root,'scripts/factory-floor-footprint.py'),work],{cwd:root,stdio:'inherit'});
  const footprints=JSON.parse(await fs.readFile(path.join(work,'footprints.json'),'utf8'));
  const previous=upperOnly?JSON.parse(await fs.readFile(path.join(out,'tiles.json'),'utf8')):null;
  if(previous&&(previous.gutter!==gutter||JSON.stringify(previous.levels)!==JSON.stringify(levels)))throw Error('原图块规格不匹配');
  const layout={levels,gutter,tiles:previous?.tiles||{},visibleBounds:{min:[Infinity,0,Infinity],max:[-Infinity,0,-Infinity]}};
  for(const [index,name] of names.entries()){
    const [bx,by,bw,bh]=footprints[name].pixelBounds,bounds=layout.visibleBounds;
    bounds.min[0]=Math.min(bounds.min[0],reg.xmin+bx/16);bounds.max[0]=Math.max(bounds.max[0],reg.xmin+(bx+bw)/16);
    bounds.min[2]=Math.min(bounds.min[2],reg.zmax-(by+bh)/16);bounds.max[2]=Math.max(bounds.max[2],reg.zmax-by/16);
    if(upperOnly&&index<2)continue;
    await evaluate('window.setMask('+JSON.stringify(name)+')');
    if(index<2)await sharp(await capture({index,...full,density:12})).webp({quality:94,alphaQuality:100}).toFile(path.join(out,name+'.webp'));
    const coverage=await sharp(path.join(work,name+'-coverage.png')).greyscale().raw().toBuffer();
    layout.tiles[name]={};
    for(const {span,density} of levels){
      if(index>=2&&density===levels[0].density)continue;
      const dir=path.join(out,'tiles',name,String(density));await fs.mkdir(dir,{recursive:true});
      const keys=[];layout.tiles[name][density]=keys;
      for(let row=0;row*span<height;row++)for(let col=0;col*span<width;col++){
        const dx=col*span,dz=row*span,w=Math.min(span,width-dx),h=Math.min(span,height-dz);
        let filled=false;
        for(let y=dz*16;y<(dz+h)*16&&!filled;y++){
          const p=(y*width+dx)*16;filled=coverage.subarray(p,p+w*16).some(Boolean);
        }
        if(!filled)continue;
        const pad=Math.ceil(.30*density)+gutter,key=col+'-'+row;
        const png=await capture({index,left:reg.xmin+dx,top:reg.zmax-dz,width:w,height:h,density,pad});
        await sharp(png).extract({left:pad-gutter,top:pad-gutter,width:w*density+2*gutter,height:h*density+2*gutter})
          .webp({quality:94,alphaQuality:100,effort:3}).toFile(path.join(dir,key+'.webp'));
        keys.push(key);
      }
      console.log(name,density,keys.length+' tiles');
    }
    if(index>=2){
      const keys=execFileSync('python',[path.join(root,'scripts/factory-floor-pyramid.py'),out,name],
        {input:JSON.stringify(layout),encoding:'utf8',cwd:root});
      layout.tiles[name][levels[0].density]=JSON.parse(keys);
    }
  }
  await fs.writeFile(path.join(out,'tiles.json'),JSON.stringify(layout)+'\n');
}
run().then(()=>app.exit(0),error=>{console.error(error);app.exit(1);});
