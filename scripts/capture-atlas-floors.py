"""Bake a registered, textured floor pyramid from an exported client scene.

Run with Python, ModernGL, NumPy, SciPy, OpenCV and Pillow. Rendering is
offscreen. Model files, palettes and loot coordinates are read-only inputs.
"""
import argparse,hashlib,json,math
from concurrent.futures import ThreadPoolExecutor
import numpy as np
import cv2
from PIL import Image
import moderngl as gl
from atlas_ortho_scene import Scene,ROOT,OUT,MAPS,FIELD
from atlas_ortho_reference import reconcile
from atlas_ortho_storeys import apply_storeys
from atlas_ortho_navigation import refine
from atlas_ortho_assemblies import Assemblies
from atlas_ortho_floors import floors
from atlas_ortho_edges import remove_fragments
from atlas_ortho_pyramid import intermediate_tiles

COLOR='''#version 460
in vec3 world;in vec2 uv;in vec3 paint;flat in uint mid;flat in uint kind;
uniform sampler2DArray pics,pics2;uniform sampler2D supports;
uniform sampler2D detail;
uniform bool hasDetail;
uniform vec4 extent;uniform bool ground;
layout(std430,binding=3) readonly buffer Materials {vec4 mat[];};
out vec4 frag;
vec4 sampleMap(float id,vec4 st){vec2 at=uv*st.xy+st.zw;return id<1536.?texture(pics,vec3(at,id)):texture(pics2,vec3(at,id-1536.));}
void main(){
 vec2 field=texture(supports,(world.xz-extent.xy)/extent.zw).rg;
 if(hasDetail){
   float local=texelFetch(detail,ivec2(gl_FragCoord.xy),0).r;
   if(local > -15000.){
     if(abs(field.x-local)>.7)field.y=2.25;
     field.x=local;
   }
 }
 if(field.x < -9000.)discard;
 bool land=(kind&1u)!=0u; bool ceiling=(kind&4u)!=0u;
 if(!ground && land && abs(world.y-field.x)>.32)discard;
 float margin=field.y;
 if(ceiling && world.y>field.x+.65)discard;
 if(world.y>field.x+margin || ((!ground||!land) && world.y<field.x-.62))discard;
 uint i=mid*10u;vec4 ids=mat[i],mainUV=mat[i+1],tint=mat[i+2],info=mat[i+3];
 vec4 base=sampleMap(ids.x,mainUV);
 if(tint.a>=0.){
  // A scaled cutout needs fractional coverage once the grid is subpixel.
  float a=base.a;
  if(fwidth(uv.x)+fwidth(uv.y)>.003)a=clamp((a-.1)/.88,0.,1.);
  else a=smoothstep(max(0.,tint.a-.1),min(1.,tint.a+.1),a);
  if(a<fract(dot(floor(gl_FragCoord.xy),vec2(.7548777,.5698403))))discard;
 }
 vec3 col=base.rgb;
 if(info.x>=0.){
  vec3 w=sampleMap(info.x,vec4(1,1,0,0)).rgb*paint;float v=max(w.r,max(w.g,w.b));
  w=v>1e-6?pow(max(vec3(1e-5),w/v),vec3(max(1.,info.y))):vec3(1,0,0);
  w/=dot(w,vec3(1.));
  col=sampleMap(ids.y,mat[i+4]).rgb*mat[i+7].rgb*w.r+sampleMap(ids.z,mat[i+5]).rgb*mat[i+8].rgb*w.g+sampleMap(ids.w,mat[i+6]).rgb*mat[i+9].rgb*w.b;
 }
 if(info.z>0. && base.a*info.z<.45)discard;
 vec3 n=normalize(cross(dFdx(world),dFdy(world)));
 frag=vec4(col*tint.rgb*(.78+.22*abs(dot(n,normalize(vec3(.35,1.,.6))))),1.);
}'''
def save_webp(im,path):
    im.save(path,format='WEBP',quality=93,method=1)

def floor_id(rank):return 'first' if rank==0 else ('b'+str(-rank) if rank<0 else 'l'+str(rank+1))
def floor_name(rank):return ('地下 '+str(-rank) if rank<0 else str(rank+1))+' 层'

def material_bank(s):
    previous_error=s.ctx.error
    if previous_error != 'GL_NO_ERROR':raise RuntimeError('Geometry survey: '+previous_error)
    key=s.key;base=ROOT/'site/data/atlas'/key;medium=ROOT/'site/data/model-quality'/key
    versions=json.loads((medium/'manifest.json').read_bytes())['variants']['medium']['textures']
    meta=s.m['textures']; mats=s.m['materials']; bank=[None]; ids={None:0}
    def slot(name):
        if name not in ids:ids[name]=len(bank);bank.append(name)
        return ids[name]
    rows=np.zeros((len(mats),10,4),np.float32)
    for i,m in enumerate(mats):
        layers=m.get('vp',{}).get('layers',[])
        row=rows[i];row[0,0]=slot(m.get('tex'));row[1]=m.get('uv') or [1,1,0,0]
        row[2,:3]=(m.get('col') or [1,1,1])[:3];row[2,3]=m.get('cut',.5) if m.get('role')=='cutout' else -1
        row[3]=[slot(m['vp'].get('heights')) if layers else -1,m.get('vp',{}).get('blend',1),m.get('col',[1,1,1,1])[3] if m.get('role')=='decal' else 0,0]
        for j,layer in enumerate(layers[:3]):
            row[0,1+j]=slot(layer.get('tex'));row[4+j]=layer.get('uv') or [1,1,0,0];row[7+j,:3]=(layer.get('col') or [1,1,1])[:3]
    size=512
    if len(bank)>3072 or s.ctx.info['GL_MAX_ARRAY_TEXTURE_LAYERS']<1536:raise ValueError('Texture array limit')
    pages=[s.ctx.texture_array((size,size,min(1536,len(bank))),4),s.ctx.texture_array((size,size,max(1,len(bank)-1536)),4)]
    archived=ROOT/'work/desktop-resource-archive/objects'
    restored=[ROOT/'work/scenery-v3-groundfix-backup/site/data/atlas'/key,ROOT/'work/factory-restore-20261013-0100/final-reviewed/factory']
    counts=[0,0]
    for i,n in enumerate(bank):
        if n is None:img=Image.new('RGBA',(size,size),'white')
        else:
            orig=meta[n];v=versions[n];candidates=[base/orig['file'],archived/orig['sha256'],*[r/orig['file'] for r in restored]]
            path=next((p for p in candidates if p.is_file()),None)
            if path and hashlib.sha256(path.read_bytes()).hexdigest()!=orig['sha256']:path=None
            if path is None:
                path=medium/v['file'];counts[1]+=1
                if hashlib.sha256(path.read_bytes()).hexdigest()!=v['sha256']:raise ValueError(str(path))
            else:counts[0]+=1
            with Image.open(path) as image:img=image.convert('RGBA').resize((size,size),Image.Resampling.BILINEAR).transpose(Image.Transpose.FLIP_TOP_BOTTOM)
        pages[i//1536].write(img.tobytes(),viewport=(0,0,i%1536,size,size,1))
    for tex in pages:
        tex.build_mipmaps();tex.filter=(gl.LINEAR_MIPMAP_LINEAR,gl.LINEAR);tex.anisotropy=4
    error=s.ctx.error
    if error!='GL_NO_ERROR':raise RuntimeError('Texture upload: '+error)
    buf=s.ctx.buffer(rows.tobytes());buf.bind_to_storage_buffer(3)
    return pages,buf,counts

def bake(key,output=OUT,navigation=None):
    s=Scene(key);c=s.ctx;dest=output/key;dest.mkdir(parents=True,exist_ok=True)
    terrain,stack=s.survey();p,v=s.program(FIELD);p['rect'].value=s.rect;p['direction'].value=1;p['mode'].value=0;p['prior'].value=0
    fb=c.simple_framebuffer(tuple(s.size*s.fieldDensity),components=1,dtype='f4');fb.use();fb.clear(-10000.,depth=1.)
    s.draw(v,s.kinds&64!=0);sub=np.frombuffer(fb.read(components=1,dtype='f4'),np.float32).reshape(terrain.shape)
    fields,inside,_=floors(s,terrain,stack,sub);c.detect_framebuffer(0).use();fb.release();v.release();p.release()
    fields,inside=reconcile(s,fields,inside,stack)
    fields,inside=apply_storeys(s,fields,inside,sub)
    if navigation:
        fields,inside=refine(s,fields,inside,navigation)
    details=Assemblies(s,fields) if navigation else None
    if details:
        print('Assembly sheets',json.dumps(details.notes),flush=True)
    p,vao=s.program(COLOR);p['direction'].value=-1;p['extent'].value=s.rect;p['supports'].value=1;p['pics'].value=0;p['pics2'].value=2
    images,materialBuffer,qualities=material_bank(s)
    p['detail'].value=4
    x,z,w,h=map(int,s.rect);d=s.fieldDensity
    small=max(w,h)<350
    dense=key in ['ground_zero','streets']
    levels=([{'span':32,'density':48},{'span':8,'density':192}] if small else
            [{'span':64,'density':24},{'span':16,'density':96}] if dense else
            [{'span':96,'density':16},{'span':24,'density':64}])
    overview=max(1,min(12,1800//max(w,h)));gutter=2
    reg={'xmin':x,'zmin':z,'xmax':x+w,'zmax':z+h,'bounds':s.m['bounds'],'sceneSha256':s.m['sceneSha256'],'sha256':s.m['sha256'],
         'floors':[{'id':floor_id(i),'name':floor_name(i)} for i in fields],'heightOrigin':math.floor(s.yrange[0]),'overviewDensity':overview,
         'textures':{'original':qualities[0],'medium':qualities[1]}}
    if key=='icebreaker':
        reg['clearanceUnit']=.05
    layout={'levels':levels,'gutter':gutter,'overviewDensity':overview,'tiles':{},'visibleBounds':{'min':[x,0,z],'max':[x+w,0,z+h]}}
    boxes=s.box
    bins={}
    def select(left,top,ww,hh,low,high):
        key=(math.floor((left-x)/96),math.floor((top-z)/96))
        if key not in bins:
            bx=x+key[0]*96;bz=z+key[1]*96
            bins[key]=np.where((boxes[:,3]>=bx-3)&(boxes[:,0]<=bx+194)&(boxes[:,5]>=bz-98)&(boxes[:,2]<=bz+98))[0]
        a=bins[key];b=boxes[a]
        return a[(b[:,3]>=left)&(b[:,0]<=left+ww)&(b[:,5]>=top-hh)&(b[:,2]<=top)&(b[:,4]>=low)&(b[:,1]<=high)]
    frames={}
    def shot(left,top,ww,hh,den,low,high):
        extra=gutter/den;size=(ww*den+2*gutter,hh*den+2*gutter)
        if size not in frames:frames[size]=c.simple_framebuffer(size,components=4)
        f=frames[size];f.use();f.clear(0,0,0,0,depth=1.);c.enable(gl.DEPTH_TEST)
        p['rect'].value=(left-extra,top-hh-extra,ww+2*extra,hh+2*extra)
        local=details.tile(rank,(left-extra,top-hh-extra),size[::-1],den) if details else None
        p['hasDetail'].value=local is not None
        if local is not None:
            image=c.texture(size,1,local.tobytes(),dtype='f4')
            image.use(4)
        s.draw(vao,select(left-extra,top+extra,ww+2*extra,hh+2*extra,low,high))
        data=f.read(components=4,alignment=1)
        if local is not None:
            image.release()
        return Image.frombytes('RGBA',size,data,'raw','RGBA',0,-1)
    futures=[]
    with ThreadPoolExecutor(max_workers=4) as pool:
        for rank,field in fields.items():
            name=floor_id(rank);layout['tiles'][name]={};sheet=Image.new('RGBA',(w*overview,h*overview))
            margin=np.full_like(field,2.65)
            if rank==0:margin[~inside]=4.2
            if navigation or 'clearanceUnit' in reg:
                # In the ship's tightly stacked cabins another deck can sit
                # inside the usual headroom. Follow its actual local underside.
                for higher,deck in fields.items():
                    if higher<=rank:continue
                    gap=deck-field
                    near=(field>-9000)&(gap>1.35)&(gap<margin+.32)
                    margin[near]=gap[near]-.32
            heights=np.stack((field,margin),axis=-1).astype('f4')
            ft=c.texture((field.shape[1],field.shape[0]),2,heights.tobytes(),dtype='f4');ft.filter=(gl.NEAREST,gl.NEAREST);ft.repeat_x=ft.repeat_y=False;ft.use(1);images[0].use(0);images[1].use(2)
            p['ground'].value=bool(rank==0)
            # Browser data is independent of raster zoom. Pack 5 cm elevations
            # and local indoor coverage into lossless RGB, leaving zero as void.
            runtimeD=min(1.,2560/max(field.shape));hf=field[::-1]
            blue=(np.rint(margin/reg['clearanceUnit']) if 'clearanceUnit' in reg else inside*255).astype('uint8')[::-1]
            if runtimeD<1:
                scale=(round(hf.shape[1]*runtimeD),round(hf.shape[0]*runtimeD))
                hf=cv2.resize(hf,scale,interpolation=cv2.INTER_NEAREST_EXACT);blue=cv2.resize(blue,scale,interpolation=cv2.INTER_NEAREST_EXACT)
            code=np.where(hf>-9000,np.clip(np.rint((hf-reg['heightOrigin'])*20)+1,1,65535),0).astype('uint16')
            Image.fromarray(np.stack((code>>8,code&255,blue),axis=-1).astype('uint8')).save(dest/(name+'-height.png'))
            interest=inside.copy()
            if rank==0 and not small:
                # Bridges and other measured outdoor decks also need
                # the highest zoom, even away from buildings and POIs.
                if details:
                    interest |= details.ground
                for i,fv in fields.items():
                    if i:interest|=fv>-9000
                interest=interest.astype('uint8')
                for q in s.points:cv2.circle(interest,(round((q[0]-x)*d),round((q[2]-z)*d)),3*d,1,-1)
            for idx,level in enumerate(levels):
                span,den=level['span'],level['density'];target=dest/'tiles'/name/str(den);target.mkdir(parents=True,exist_ok=True);keys=[]
                for row in range(math.ceil(h/span)):
                    dz=row*span;hh=min(span,h-dz);y0=(h-dz-hh)*d;y1=(h-dz)*d
                    for col in range(math.ceil(w/span)):
                        dx=col*span;ww=min(span,w-dx);xx=slice(dx*d,(dx+ww)*d);yy=slice(y0,y1)
                        part=field[yy,xx];valid=part[part>-9000]
                        if not valid.size or (idx and not rank and not small and not interest[yy,xx].any()):continue
                        im=shot(x+dx,z+h-dz,ww,hh,den,float(valid.min())-4,float(valid.max())+8)
                        if not im.getbbox():continue
                        if idx==0:
                            inner=im.crop((gutter,gutter,im.width-gutter,im.height-gutter))
                            sheet.paste(inner.resize((ww*overview,hh*overview),Image.Resampling.BOX),(dx*overview,dz*overview))
                        cell=f'{col}-{row}';keys.append(cell)
                        futures.append(pool.submit(save_webp,im,target/(cell+'.webp')))
                        if len(futures)>=8:futures.pop(0).result()
                layout['tiles'][name][den]=keys
            if max(v for _,v in sheet.getextrema()[:3])<10:raise RuntimeError(key+' '+name+' has no visible material')
            ft.release();save_webp(sheet,dest/(name+'.webp'));print(key,name,{k:len(v) for k,v in layout['tiles'][name].items()},flush=True)
        for f in futures:f.result()
    removed=remove_fragments(dest,reg,layout)
    intermediate_tiles(dest,reg,layout)
    print(key,'peripheral components removed',removed,flush=True)
    (dest/'tiles.json').write_text(json.dumps(layout,separators=(',',':'))+'\n')
    (dest/'registration.json').write_text(json.dumps(reg,ensure_ascii=False,indent=2)+'\n',encoding='utf8')
if __name__=='__main__':
    parser=argparse.ArgumentParser();parser.add_argument('map',choices=MAPS)
    parser.add_argument('--output',type=type(OUT),default=OUT)
    parser.add_argument('--navigation',type=type(OUT),help='World-space walking surfaces from export-floor-navigation.py')
    args=parser.parse_args();bake(args.map,args.output,args.navigation)
