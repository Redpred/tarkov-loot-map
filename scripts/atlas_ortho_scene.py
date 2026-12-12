"""OpenGL orthographic baking of the client's instanced meshes (ModernGL 5)."""
from pathlib import Path
import hashlib, json, re
import numpy as np
import moderngl as gl

ROOT=Path(__file__).resolve().parents[1]
MAPS='streets customs woods shoreline interchange reserve labs ground_zero labyrinth terminal icebreaker lighthouse'.split()
CACHE=ROOT/'work/map-orthos'
OUT=ROOT/'site/images/map-floors'
GROUND=1
SUPPORT=2
ROOF=4
PLANT=8
ROOM=16
STAIR=32
EXCLUDED=re.compile(r'decal|bevel|garbage|furniture|floorcloth|floorlamp|sign_wet|floor.?sign|floor.?support|pipe_support|cable|curtain|lightfixture|carpet_roll|floor.?poster|floor.*debris|floor.*trash|floor.*frag|floor.*paper|floor.?lamp|floor.?drain|support_floor|streetlight|wallpaper|bracing')
SURFACE=re.compile(r'floor|linoleum|lenoleum|parquet|metal_grate|metal_grid|walkway|catwalk|platform|hallway|sidewalk|balcony|stair|staircase|stairs|footbridge|gangway|corridor|pavement|parking|bunker.*(hall|tunnel)|woodroad|tunnel.*(segment|section)|(_|^)deck(_|$)|concrete_slab')
ROOFS=re.compile(r'roof|ceiling|armstrong|eave|cornice|chandelier')
TERRAIN=re.compile(r'^terrain(_|$)|terrain_\d+_slice|asphalt|pavement|sidewalk|courtyard|street_ground|road_surface|(^|_)road(_|$)|(^|_)ground(_|$)|_terrain_')
ROOMS=re.compile(r'indoor|interior|apartment|staircase|room_|_room|hallway|corridor|bunker|basement|tunnel|cabin_|_cabin|inside|entrance|enterance')
BUILDINGS={
    'streets':r'^(cardinal_.*(?:flat|entrance|enterance|indoor)|concordia_.*(?:flat|wall|lobby)|cinema_.*(?:hall|wall)|pinewood_.*(?:hall|wall)|lexos_.*(?:wall|building))',
    'customs':r'^(hostel_0[12]_|custom_chemicalfactory_indor|kpp_military_indoor|azs_old_indoor)',
    'woods':r'^(village_house|abandoned_house|hunting_tower|woods_bunker_01|bunker_concrete|bunker_enter)',
    'shoreline':r'^(?:left_build|right_build|main_build|sanatorium_(?:left|right|basement)|summerhouse_0|cottag)',
    'interchange':r'^(?:shopping_mall_(?:shops|hall|parking|operating)|idea_wall_extension|oli_lod|goshan_wall_extension|ultra_.*(?:shop|hall)|combined_rubber_floor)',
    'reserve':r'^reserv[e]?_(?:academy|warehouseschool|warehousevegetable|tower_.*(?:wall|room)|bunkers_command)',
    'labs':r'^(?:lab_|laboratory_|secret_lab_)(?:recreation|offic|reception|atrium|medical|gym_|cafe_|parking|central|server|walls)',
    'ground_zero':r'^(?:terragroup_office|skyside_(?:coffee|lobby|office)|skyside_lod|olive_floor|sandbox_.*(?:parking|underground|office))',
    'terminal':r'^(?:administration_(?:old|0[1-3])|office_terminal|warehouse_walls|pavilion_[1-6]_lod)',
    'lighthouse':r'^(?:chalet_(?:inside|terrace)|lighthouse_(?:chalet|village_house|aeration.*building)|lighthouse_tower_.*(?:room|stair))',
}
def flags(name,mat,key=''):
    name=name.split('__')[0].lower()
    tex=(mat.get('tex') or '').lower().split('__')[0]
    if EXCLUDED.search(name) or mat.get('role')=='decal':return 0
    if ROOFS.search(name) or ROOFS.search(tex):return ROOF
    if re.search(r'^(?:pine|birch|filbert|tree)\d|tree_|spruce|pine_|birch|bush_|branch|foliage|grass_|leaves',name):return PLANT
    terrain=bool(TERRAIN.search(name)) and not re.search(r'cone|sign|barrier|support|rail|pipe|debris|roadblock|fence|lamp|marking|bunker|tunnel|basement|cave|woodroad|bridge|railway',name)
    strict=bool(SURFACE.search(name) or re.search(r'linoleum|lenoleum|parquet|floor_|tile_floor|asphalt|metal_grate|wooden_floor',tex))
    room=bool(ROOMS.search(name))
    if key in BUILDINGS and re.search(BUILDINGS[key],name) and not re.search(r'window|railing|pipe|door_|lamp|vent|furniture|column|sign_|glass|beam|wire|skirt',name):
        room=True
    if key=='labyrinth' and name.startswith('labyrinth_central_zone_') and 'sand_desert' in tex:room=True
    sub=bool(re.search('basement|underground|bunker|cellar|tunnel',name)) and not re.search('lamp|light|paper|poster|control_panel|switch|cable|cabel|tube|clutter|locker|ground_cap|terrain|shaft_elevator|rail_|bridge|train|car_|weapon',name)
    return (GROUND if terrain else 0)|(SUPPORT if strict or room else 0)|(ROOM if room or strict and not terrain else 0)|(STAIR if re.search(r'stair|ramp|ladder',name) else 0)|(64 if sub else 0)

VERT='''#version 460
layout(std430,binding=0) readonly buffer Source { uint src[]; };
layout(std430,binding=1) readonly buffer Instances { uvec4 obj[]; };
layout(std430,binding=2) readonly buffer Geometry { uvec4 geom[]; };
uniform vec4 rect;
uniform vec2 yrange;
uniform float direction;
out vec3 world;
out vec2 uv;
out vec3 paint;
flat out uint mid;
flat out uint kind;
float f(uint at){return uintBitsToFloat(src[at]);}
vec4 row(uint at){return vec4(f(at),f(at+1),f(at+2),f(at+3));}
void main(){
 uvec4 instance=obj[gl_BaseInstance+gl_InstanceID];uvec4 m=geom[instance.x];
 uint idx=uint(gl_VertexID),p=m.x+idx*3,u=m.y+idx*2,t=instance.y;
 vec4 pos=vec4(f(p),f(p+1),f(p+2),1.);
 world=vec3(dot(pos,row(t)),dot(pos,row(t+4)),dot(pos,row(t+8)));
 uv=vec2(f(u),f(u+1));mid=m.z;kind=instance.z;
 paint=m.w==0xffffffffu?vec3(1,0,0):unpackUnorm4x8(src[m.w+idx]).rgb;
 gl_Position=vec4((world.xz-rect.xy)/rect.zw*2.-1.,direction*((world.y-yrange.x)/(yrange.y-yrange.x)*2.-1.),1.);
}'''
FIELD='''#version 460
in vec3 world;flat in uint kind;
uniform sampler2D prior;uniform int mode;out float val;
void main(){
 vec3 n=cross(dFdx(world),dFdy(world));if(abs(n.y)<length(n)*.68)discard;
 if(mode==2 && world.y < texelFetch(prior,ivec2(gl_FragCoord.xy),0).r+1.95)discard;
 val=world.y;
}'''

class Scene:
    def __init__(self,key):
        self.key=key
        base=ROOT/'site/data/atlas'/key
        self.m=m=json.loads((base/(key+'-geometry.json')).read_bytes())
        self.raw=np.memmap(base/(key+'-geometry.bin'),mode='r',dtype=np.uint8)
        if hashlib.sha256(self.raw).hexdigest()!=m['sha256']:raise ValueError(key+' geometry hash mismatch')
        data=json.loads((ROOT/'site/data'/(key+'-atlas.json')).read_bytes())
        self.points=np.array([[p['position'][k] for k in 'xyz'] for p in data['points'] if p.get('position') and not p.get('outsideClientEnvelope')])
        bounds=m['bounds'];self.yrange=(float(bounds['min'][1]-2),float(bounds['max'][1]+2))
        border=np.array([[p['x'],p['z']] for p in data['coordinateAudit'].get('levelBorder',[])])
        # Use the client envelope in X/Z. The ship and the underground arenas
        # have a tighter model bound than the point database's off-scene refs.
        lo=np.array(bounds['min'])[::2];hi=np.array(bounds['max'])[::2]
        if len(border)>2:
            coords=np.vstack((border,self.points[:,::2]))
            lo=np.maximum(lo,coords.min(0)-12);hi=np.minimum(hi,coords.max(0)+12)
        lo=np.floor(lo/8)*8;hi=np.ceil(hi/8)*8
        self.rect=(*lo,*(hi-lo));self.size=(hi-lo).astype(int)
        count=sum(x['instances'] for x in m['meshes'])
        self.box=np.empty((count,6),np.float32)
        objects=np.zeros((count,4),np.uint32);groups=[];cmd=np.zeros((count,5),np.uint32);cmd[:,1]=1
        ptr=0
        for i,mesh in enumerate(m['meshes']):
            n=mesh['instances'];s=slice(ptr,ptr+n);k=flags(mesh['name'],m['materials'][mesh['material']],key)
            self.box[s]=np.frombuffer(self.raw,'<f4',n*6,mesh['boundsOffset']).reshape(-1,6)
            objects[s,0]=i;objects[s,1]=mesh['matrixOffset']//4+np.arange(n)*12;objects[s,2]=k
            assert mesh.get('indexComponentType','uint32')=='uint32'
            groups.append([mesh['positionOffset']//4,mesh['uvOffset']//4,mesh['material'],mesh['paintOffset']//4 if mesh.get('paintOffset') is not None else 0xffffffff])
            cmd[s,0]=mesh['indices'];cmd[s,2]=mesh['indexOffset']//4;ptr+=n
        cmd[:,4]=np.arange(count);self.cmd=cmd;self.kinds=objects[:,2];self.ctx=c=gl.create_standalone_context(require=460)
        self.rawbuf=c.buffer(self.raw);self.rawbuf.bind_to_storage_buffer(0)
        self.ob=c.buffer(objects.tobytes());self.ob.bind_to_storage_buffer(1)
        self.gb=c.buffer(np.asarray(groups,np.uint32).tobytes());self.gb.bind_to_storage_buffer(2)
        self.indirect=c.buffer(reserve=cmd.nbytes)
        self.fieldDensity=3 if max(self.size)<=350 else 1
    def program(self,fragment):
        prog=self.ctx.program(vertex_shader=VERT,fragment_shader=fragment)
        prog['yrange'].value=self.yrange
        return prog,self.ctx.vertex_array(prog,[],self.rawbuf,index_element_size=4)
    def draw(self,vao,select):
        cmds=self.cmd[select]
        if len(cmds):
            self.indirect.write(cmds.tobytes());vao.render_indirect(self.indirect,count=len(cmds))
    def survey(self):
        c=self.ctx;p,v=self.program(FIELD);p['rect'].value=self.rect;p['prior'].value=0
        size=tuple(self.size*self.fieldDensity)
        ts=[c.texture(size,1,dtype='f4') for _ in range(2)];dep=c.depth_renderbuffer(size)
        fb=[c.framebuffer([t],dep) for t in ts];c.enable(gl.DEPTH_TEST)
        def read(i):
            return np.frombuffer(fb[i].read(components=1,dtype='f4'),np.float32).reshape(size[::-1]).copy()
        fb[0].use();ts[1].use(0);fb[0].clear(-10000.,depth=1.);p['direction'].value=-1;p['mode'].value=0
        self.draw(v,self.kinds&GROUND!=0);terrain=read(0)
        p['direction'].value=1;layers=[]
        for i in range(13):
            a=i%2;b=1-a;fb[a].use();ts[b].use(0);fb[a].clear(-10000.,depth=1.)
            p['mode'].value=1 if i==0 else 2
            self.draw(v,self.kinds&SUPPORT!=0);y=read(a)
            # Carry the last valid depth forward for ray peeling; exhausted
            # rays must stay exhausted throughout all subsequent passes.
            if layers:y[layers[-1]<-9000]=-10000.
            if (y>-9000).sum()<4:break
            layers.append(y)
        c.detect_framebuffer(0).use()
        for item in [*fb,*ts,dep,v,p]:item.release()
        return terrain,np.stack(layers)
