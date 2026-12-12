"""Oriented, local floor and tread captures for the offline orthophoto renderer."""
import re
import cv2
import numpy as np
import moderngl as gl
from atlas_ortho_reference import VOID
from atlas_ortho_navigation import near_surface

# Project the *original* world-space triangles into the frame of the building.
# The colour pass samples these captures in reverse, so the material and map
# coordinates never have to be rotated/resampled in an intermediate bitmap.
VERTEX = """#version 460
in vec3 xyz;
uniform vec2 origin,extent;
uniform vec2 axis;
out float elevation;
void main(){
    vec2 v=xyz.xz-origin;
    vec2 local=vec2(dot(v,axis),dot(v,vec2(-axis.y,axis.x)));
    gl_Position=vec4(2.*local/extent-1.,0.,1.);
    elevation=xyz.y;
}"""
FRAGMENT = """#version 460
in float elevation;
uniform vec3 band;
out float y;
void main(){
    if(elevation<band.x || elevation>band.y)discard;
    gl_FragDepth=.99*abs(band.z-elevation)/(band.y-band.x);
    y=elevation;
}"""


def direction(tri):
    """Use long edges modulo 90 degrees. Diagonals should not set the axes."""
    v=tri[:,:,[0,2]]-np.roll(tri[:,:,[0,2]],1,axis=1)
    v=v.reshape(-1,2)
    lengths=np.linalg.norm(v,axis=1)
    angle=(np.degrees(np.arctan2(v[:,1],v[:,0]))+45)%90-45
    score=np.bincount(np.rint(angle*4).astype(int)+180,weights=np.minimum(lengths,8))
    peak=(score.argmax()-180)/4
    near=abs(angle-peak)<.3
    return round(float(np.average(angle[near],weights=lengths[near])),2)


def triangles(scene,select):
    offset=0
    for g in scene.m['meshes']:
        count=g['instances']
        ids=np.flatnonzero(select[offset:offset+count])
        offset+=count
        if not len(ids):
            continue
        def read(name,n,t='<f4'):
            return np.frombuffer(scene.raw,t,n,g[name])
        vertices=read('positionOffset',g['vertices']*3).reshape(-1,3)
        faces=read('indexOffset',g['indices'],'<u2' if g.get('indexComponentType')=='uint16' else '<u4').reshape(-1,3)
        transforms=read('matrixOffset',count*12).reshape(-1,3,4)
        for matrix in transforms[ids]:
            tri=(vertices@matrix[:,:3].T+matrix[:,3])[faces]
            n=np.cross(tri[:,1]-tri[:,0],tri[:,2]-tri[:,0])
            horizontal=abs(n[:,1])>np.maximum(.001,.68*np.linalg.norm(n,axis=1))
            if horizontal.any():
                yield tri[horizontal]


class Sheet:
    """A registered elevation image with a subpixel outline in building space."""
    def __init__(self,ctx,program,tri,band,angle,density,edge,trim):
        axis=np.deg2rad(angle)
        cs,sn=np.cos(axis),np.sin(axis)
        self.axes=np.array([[cs,sn],[-sn,cs]])
        local=tri[:,:,[0,2]].reshape(-1,2)@self.axes.T
        a=np.floor(local.min(0)-edge-trim-1)
        b=np.ceil(local.max(0)+edge+trim+1)
        self.origin=a@self.axes
        self.density=density
        size=tuple(np.int32((b-a)*density))
        self.lo,self.hi=band[:2]
        corners=np.array([a,b,[a[0],b[1]],[b[0],a[1]]])@self.axes
        self.bounds=(corners.min(0),corners.max(0))
        self.trim=trim
        program['origin'].value=tuple(self.origin)
        program['extent'].value=tuple(b-a)
        program['axis'].value=(cs,sn)
        program['band'].value=band
        buf=ctx.buffer(np.ascontiguousarray(tri,dtype='f4').tobytes())
        vao=ctx.vertex_array(program,[(buf,'3f','xyz')])
        fb=ctx.simple_framebuffer(size,components=1,dtype='f4')
        try:
            fb.use()
            fb.clear(VOID,depth=1.)
            ctx.enable(gl.DEPTH_TEST)
            vao.render()
            data=np.frombuffer(fb.read(components=1,dtype='f4'),np.float32).reshape(size[::-1])
        finally:
            ctx.detect_framebuffer(0).use()
            fb.release()
            vao.release()
            buf.release()
        # Dilation changes only the cut plane. An overhang or wall still
        # needs a real triangle in the final colour pass to become visible.
        limit=edge*density
        dist=cv2.distanceTransform((data==VOID).astype('uint8'),cv2.DIST_L2,5)
        near=near_surface(data,limit+2)
        self.data=np.where((near>VOID)&(dist<=limit),near,VOID).astype('f4')
        self.ring=None
        if trim:
            # Only trim the outline reachable from the outside. Enclosed
            # changes of finish and the landings in stair wells are protected.
            outside=(self.data==VOID).astype('uint8')
            cv2.floodFill(outside,None,(0,0),2)
            self.ring=((outside==2)&(dist<=limit+trim*density)).astype('uint8')

    def project(self,origin,shape,density):
        """Pull a window onto the world pixel lattice, with half-texel registration."""
        origin=np.asarray(origin)
        start=np.maximum(0,np.floor((self.bounds[0]-origin)*density).astype(int))
        stop=np.minimum(shape[::-1],np.ceil((self.bounds[1]-origin)*density).astype(int))
        if (stop<=start).any():
            return None
        win=np.s_[start[1]:stop[1],start[0]:stop[0]]
        delta=origin+(start+.5)/density-self.origin
        M=np.column_stack((self.axes*self.density/density,self.axes@delta*self.density-.5))
        def warp(a,value):
            return cv2.warpAffine(a,M,tuple(stop-start),flags=cv2.INTER_NEAREST|cv2.WARP_INVERSE_MAP,
                                  borderMode=cv2.BORDER_CONSTANT,borderValue=value)
        return win,warp(self.data,VOID),warp(self.ring,0) if self.trim else None


class Assemblies:
    def __init__(self,scene,fields):
        self.scene=scene
        self.sheets={i:[] for i in fields}
        self.fields=fields
        self.ground=np.zeros_like(fields[0],dtype=bool)
        self.origin=scene.rect[:2]
        self.program=scene.ctx.program(vertex_shader=VERTEX,fragment_shader=FRAGMENT)
        self.notes=[]
        try:
            self.build(scene.key)
        finally:
            self.program.release()

    def add(self,label,rank,tri,low,high,anchor=None,angle=None,edge=.16,trim=0,density=24):
        if rank not in self.fields:
            return
        take=(tri[:,:,1].max(1)>=low)&(tri[:,:,1].min(1)<=high)
        tri=tri[take]
        if not len(tri):
            return
        if angle is None:
            angle=direction(tri)
        if anchor is None:
            anchor=high
        sheet=Sheet(self.scene.ctx,self.program,tri,(low,high,anchor),angle,density,edge,trim)
        if not (sheet.data>VOID).any():
            return
        field=self.fields[rank]
        crop=sheet.project(self.origin,field.shape,self.scene.fieldDensity)
        if crop is None:
            return
        win,surface,ring=crop
        layer=field[win]
        mask=surface>VOID
        if not mask.any():
            return
        old=layer.copy()
        changed=mask&(abs(surface-old)>.7)
        self.notes.append((label,rank,angle,round(mask.sum()/self.scene.fieldDensity**2,2),
                           round(changed.sum()/self.scene.fieldDensity**2,2)))
        if trim:
            # Only retire the ragged border of this storey. Leave other
            # structures (and stairs outside the elevation band) alone.
            rim=(ring>0)&~mask&(layer>=low)&(layer<=high)
            layer[rim]=VOID
        layer[mask]=surface[mask]
        if not rank:
            self.ground[win] |= mask
        if rank:
            for other,f in self.fields.items():
                if other and other!=rank:
                    overlap=mask&(abs(surface-f[win])<.55)
                    f[win][overlap]=VOID
        self.sheets[rank].append(sheet)

    def tile(self,rank,origin,shape,density):
        out=None
        for sheet in self.sheets[rank]:
            crop=sheet.project(origin,shape,density)
            if crop is None:
                continue
            win,data,ring=crop
            if out is None:
                out=np.full(shape,-20000.,'f4')
            use=data>VOID
            if sheet.trim:
                # This ring is only on the top of the isolated shop wing.
                out[win][(ring>0)&~use&(out[win]<-15000.)]=VOID
            out[win][use]=data[use]
        return out

    def select(self,names,material='.',exclude=r'decal|railing|support|handrail|cable|lamp|bevel|frame|fence'):
        flags=[]
        for g in self.scene.m['meshes']:
            mat=self.scene.m['materials'][g['material']]
            name=g['name'].lower().split('__')[0]
            tex=(mat.get('tex') or '').lower().split('__')[0]
            match=(mat.get('role')!='decal' and re.search(names,name)
                   and re.search(material,tex) and not re.search(exclude,name+' '+tex))
            flags.extend([bool(match)]*g['instances'])
        return list(triangles(self.scene,np.asarray(flags)))

    def build(self,key):
        from atlas_ortho_landings import collect
        collect(self,key)
