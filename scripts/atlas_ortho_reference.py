"""Reconcile reference footprints with horizontal surfaces in the local Unity scene."""
import hashlib
import json
import re
import cv2
import moderngl as gl
import numpy as np
from scipy import ndimage as nd
from atlas_ortho_scene import ROOT, ROOF, PLANT, SUPPORT

GUIDES = ROOT / 'docs/references/tarkov-dev-maps'
VOID = -10000.
ARCHITECTURE = re.compile(r'floor|linoleum|parquet|walkway|catwalk|deck|stairs?|grate|platform|hallway|indo[o]?r|interior|parking|asphalt|tarmac|pavement|room|basement|wall|warehouse|hangar|garage|building|stair|concrete_slab|lodging|lodge|balcony|tunnel|bridge|woodroad|grating')
FURNISHING = re.compile(r'decal|trim|ceiling|roof|pipe|cable|railing|rubble|garbage|furniture|shelf|cupboard|table|chair|rack|blockout|lamp|armstrong|tree_|doorhandle|barricade|window|bullet|collision|collider')
SLAB = """#version 460
in vec3 world;
uniform sampler2D target;
uniform float tolerance;
out float height;
void main(){
    float expected=texelFetch(target,ivec2(gl_FragCoord.xy),0).r;
    float difference=abs(world.y-expected);
    vec3 n=cross(dFdx(world),dFdy(world));
    if(expected < -9000. || difference>=tolerance || abs(n.y)<length(n)*.76)discard;
    gl_FragDepth=difference/tolerance;
    height=world.y;
}"""

def closest(values, limit):
    good=values>VOID+1
    if not good.any():return values.copy()
    distance,index=nd.distance_transform_edt(~good,return_indices=True)
    return np.where(distance<=limit,values[tuple(index)],VOID).astype('f4')

def floor_rank(name):
    if name=='first':return 0
    return -int(name[1:]) if name.startswith('b') else int(name[1:])-1

class FloorSurvey:
    def __init__(self,scene,shape):
        self.scene=scene
        self.program,self.vao=scene.program(SLAB)
        self.program['rect'].value=scene.rect
        self.program['direction'].value=1
        self.program['target'].value=0
        size=shape[::-1];ctx=scene.ctx
        self.frame=ctx.simple_framebuffer(size,components=1,dtype='f4')
        self.texture=ctx.texture(size,1,dtype='f4')
        self.texture.filter=(gl.NEAREST,gl.NEAREST)
        flags=[]
        for mesh in scene.m['meshes']:
            name=mesh['name'].split('__')[0].lower()
            material=scene.m['materials'][mesh['material']]
            tex=(material.get('tex') or '').split('__')[0].lower()
            arch=bool(ARCHITECTURE.search(name) or ARCHITECTURE.search(tex))
            flags.append(np.full(mesh['instances'],arch and not FURNISHING.search(name+' '+tex) and material.get('role')!='decal',bool))
        self.select=(np.concatenate(flags)|(scene.kinds&SUPPORT!=0))&(scene.kinds&(ROOF|PLANT)==0)

    def sample(self,target,tolerance):
        self.texture.write(np.ascontiguousarray(target,dtype='f4').tobytes());self.texture.use(0)
        self.frame.use();self.frame.clear(VOID,depth=1.)
        self.scene.ctx.enable(gl.DEPTH_TEST)
        self.program['tolerance'].value=tolerance
        self.scene.draw(self.vao,self.select)
        return np.frombuffer(self.frame.read(components=1,dtype='f4'),np.float32).reshape(target.shape)

    def close(self):
        self.scene.ctx.detect_framebuffer(0).use()
        for item in (self.texture,self.frame,self.vao,self.program):item.release()

def reconcile(scene,fields,indoor,stack):
    key=scene.key;meta=json.loads((GUIDES/'layers.json').read_bytes())[key]
    x,z,w,h=map(int,scene.rect);d=scene.fieldDensity;shape=indoor.shape
    assert meta['registration']==[x,z,x+w,z+h]
    masks={}
    if 'maskSha256' in meta:
        path=GUIDES/(key+'.npz')
        if hashlib.sha256(path.read_bytes()).hexdigest()!=meta['maskSha256']:raise ValueError('Reference registration: '+key)
        with np.load(path) as archive:
            for name in archive.files:
                if name!='terrain':masks[floor_rank(name)]=archive[name]
    xx=x+(np.arange(shape[1])+.5)/d
    zz=z+(np.arange(shape[0])[:,None]+.5)/d
    def box(x1,z1,x2,z2):
        return (xx>=min(x1,x2))&(xx<=max(x1,x2))&(zz>=min(z1,z2))&(zz<=max(z1,z2))
    def blank():return np.full(shape,VOID,'f4')
    survey=FloorSurvey(scene,shape)
    if key=='interchange':
        # The garage shares street level. Keep the yard outside the shopping centre.
        garage=fields.pop(-1,blank())
        lower=fields[0].copy()
        fields[2]=fields.pop(1,blank());fields[1]=np.where(masks[1] & (abs(lower-27.12)<1.6),lower,VOID).astype('f4')
        mall=masks[1]|masks[2]|(garage>VOID+1)
        fields[0][mall]=np.where(garage[mall]>VOID+1,garage[mall],21.38)
        indoor[mall]=True
    terrain=fields[0].copy()
    specs={}
    for layer in meta['metadata'].get('layers',[]):
        name=layer['name'];match=re.match(r'(\d+)(?:nd|rd|th)',name)
        rank=int(match.group(1))-1 if match else -1 if name in ('Bunkers','Underground','Garage') else None
        if rank is None:continue
        for extent in layer.get('extents',[]):
            for a,b,*_ in extent.get('bounds',[]):
                specs.setdefault(rank,[]).append((a,b,extent['height']))
    doors=json.loads((ROOT/'site/data'/(key+'-pois.json')).read_bytes()).get('points',[])
    # Independent storey anchors from actual locked doors. XY regions are allowed
    # to overlap; the nearest door's own elevation wins inside compound buildings.
    door_groups={}
    for door in doors:
        pos=door.get('position');template=door.get('keyId')
        if not pos or not template:continue
        if key=='streets' and template in ('68c165f1903341d88b092b2a','67ee7680562d5057e60ccc3a'):
            rank=1;radius=17;foot=4.80 if template.startswith('68c') else 3.22
        elif key=='labs' and template in ('5c1d0f4986f7744bb01837fa','5c1e2a1e86f77431ea0ea84c'):
            rank=int(pos['y']>3);radius=16;foot=4.09 if rank else .05
        else:continue
        door_groups.setdefault(rank,[]).append((pos['x'],pos['z'],foot,radius))
    pitch={'streets':3.4,'ground_zero':4.5,'reserve':3.1,'shoreline':3.1,'customs':3.3}.get(key,3.4)
    try:
        for rank in sorted(set(fields)|set(masks)|set(specs)|set(door_groups)):
            field=fields.get(rank,blank());existing=field>VOID+1
            # Reconnect narrow gaps inside the actual structures even on reference
            # maps with outdoor artwork only. New pixels require a measured face.
            seeds=np.where(indoor,field,VOID) if rank==0 else field
            nearby=closest(seeds,3*d)
            target=nearby.copy()
            if rank in masks:
                mask=masks[rank]
                expected=closest(seeds,14*d)
                fallback=terrain+rank*pitch
                if key=='shoreline' and rank<0:fallback=np.full_like(field,-7.)
                if key=='interchange':expected=np.full_like(field,{1:27.12,2:36.62}[rank])
                if key=='labs':expected=np.full_like(field,{-1:-4.1,0:.05,1:4.09}[rank])
                target[mask]=np.where(expected[mask]>VOID+1,expected[mask],fallback[mask])
            for a,b,(low,high) in specs.get(rank,[]):
                if key in ('interchange','labs'):continue
                region=box(*a,*b)
                if rank in masks:region=region&masks[rank]
                if low < -100:continue
                # A height interval selects locally present slabs. Do not fill an
                # entire bounding box with the interval's lower bound.
                center=low if high-low>7 else low+.12
                observed=np.full(shape,VOID,'f4');best=np.full(shape,np.inf,'f4')
                for slab in stack:
                    dist=abs(slab-center);ok=region&(slab>=low-1.1)&(slab<=min(high,low+4))&(dist<best)
                    observed[ok]=slab[ok];best[ok]=dist[ok]
                use=observed>VOID+1
                if rank not in masks:use&=(~existing)|(abs(field-observed)<1.6)
                target[use]=observed[use]
            if key=='interchange' and rank==0:target[mall]=21.38
            if rank in door_groups:
                best=np.full(shape,np.inf,'f4')
                for cx,cz,foot,radius in door_groups[rank]:
                    dist=(xx-cx)**2+(zz-cz)**2
                    use=(dist<=radius**2)&(dist<best)
                    target[use]=foot;best[use]=dist[use]
            sampled=survey.sample(target,1.22 if rank>=0 else 1.5)
            found=sampled>VOID+1
            new=found&~existing
            # Preserve exact old surfaces outside registered footprints and room
            # anchors. The broad pass there is only for adjoining floor holes.
            revise=(masks.get(rank,np.zeros(shape,bool)) if rank not in door_groups else target>VOID+1)
            field[new|(found&revise)]=sampled[new|(found&revise)]
            if rank==0:
                indoor|=found
                if key=='interchange':
                    inside=mall&found
                    field[inside]=sampled[inside]
                    # An opening below the mall must remain transparent where
                    # neither a garage slab nor an exterior ground mesh exists.
                    field[mall&~found&(garage<VOID+1)]=VOID
            if (field>VOID+1).any():fields[rank]=field
            print('reference',key,rank,'new samples',int(new.sum()),flush=True)
    finally:survey.close()
    return dict(sorted(fields.items())),indoor
