"""Match independent walking surfaces to the rendered meshes before cutting a floor."""
from pathlib import Path
import re

import cv2
import moderngl as gl
import numpy as np

from atlas_ortho_floors import DECKS
from atlas_ortho_reference import FloorSurvey, VOID
from atlas_ortho_scene import PLANT, ROOF

NAV_VERTEX = """#version 460
in vec3 position;
uniform vec4 rect;
uniform vec2 yrange;
out float height;
void main() {
    height = position.y;
    gl_Position = vec4((position.xz-rect.xy)/rect.zw*2.-1.,
                       (position.y-yrange.x)/(yrange.y-yrange.x)*2.-1.,1.);
}"""
NAV_FRAGMENT = """#version 460
in float height;
uniform bool first;
uniform sampler2D last;
out float surface;
void main() {
    if (!first) {
        float below = texelFetch(last,ivec2(gl_FragCoord.xy),0).r;
        if (below < -9000. || height < below+1.45) discard;
    }
    surface = height;
}"""


def walking_layers(scene, path, size):
    """Peel the vertical stack without flattening bridges onto the road below."""
    faces = np.load(path, allow_pickle=False)
    if faces.dtype != np.float32 or faces.shape[1:] != (3,3):
        raise ValueError('Expecting world-space XYZ triangles')
    ctx = scene.ctx
    program = ctx.program(vertex_shader=NAV_VERTEX, fragment_shader=NAV_FRAGMENT)
    program['rect'].value = scene.rect
    program['yrange'].value = scene.yrange
    program['last'].value = 1
    buf = ctx.buffer(faces.tobytes())
    vao = ctx.vertex_array(program, [(buf,'3f','position')])
    frames = [ctx.framebuffer([ctx.texture(size,1,dtype='f4')],ctx.depth_renderbuffer(size))
              for _ in range(2)]
    try:
        ctx.enable(gl.DEPTH_TEST)
        for index in range(17):
            target = frames[index%2]
            target.use()
            target.clear(VOID,depth=1.)
            frames[1-index%2].color_attachments[0].use(1)
            program['first'].value = index==0
            vao.render()
            surface = np.frombuffer(target.read(components=1,dtype='f4'),np.float32).reshape(size[::-1])
            if surface.max() <= VOID:
                break
            yield surface
    finally:
        ctx.detect_framebuffer(0).use()
        for frame in frames:
            for item in [*frame.color_attachments,frame.depth_attachment,frame]:
                item.release()
        vao.release()
        buf.release()
        program.release()


def near_surface(field, radius):
    """Extend a seed only as a query for real triangles surrounding a narrow path."""
    if not (field>VOID).any():
        return field
    empty = (field==VOID).astype('uint8')
    dist, labels = cv2.distanceTransformWithLabels(empty, cv2.DIST_L2, 5,
                                                  labelType=cv2.DIST_LABEL_PIXEL)
    values = np.empty(int(labels.max())+1,'f4')
    values[0] = VOID
    values[labels[empty==0]] = field[empty==0]
    result = values[labels]
    result[dist>radius] = VOID
    return result


def target_storey(key, x, y, z, fields):
    # Fixed local landings are used only for the matching building. For sloped
    # terrain, use the existing nearby structural observations at each column.
    ranks = sorted(fields)
    rank = np.zeros(len(y), np.int16)
    distance = np.full(len(y), np.inf, 'f4')
    for i in sorted(ranks,key=abs):
        delta = abs(fields[i]-y)
        take = (fields[i]>VOID) & (delta<distance-.08)
        rank[take] = i
        distance[take] = delta[take]
    if key in DECKS:
        levels,base = DECKS[key]
        steps = np.asarray(levels)
        rank = np.searchsorted((steps[1:]+steps[:-1])*.5,y)-base
        rank[abs(steps[rank+base]-y)>1.85] = 99
        return rank
    ground = fields[0]
    missing = distance>1.35
    rank[missing] = 0
    rank[missing & (ground>VOID) & (y<ground-2.25)] = -1
    if key=='interchange':
        mall = (x>-205)&(x<111)&(z>-316)&(z<204)
        rank[mall] = np.searchsorted([24.2,32.5], y[mall])
        rank[mall & (y>37.6)] = 99
    if key=='streets':
        mall = (x>-205)&(x<-29)&(z>-82)&(z<3)&(y>-.25)&(y<11.)
        rank[mall] = np.searchsorted([2.8,7.55], y[mall])
        rank[(y>1.6)&(rank<0)] = 0
        rank[(y>18)&missing] = 99
    if key=='ground_zero':
        rank[(y>=21.8)&(y<26.8)] = 0
        rank[(y>=15.65)&(y<21.8)] = -1
        rank[y<15.65] = -2
        rank[(y>=26.8)&(y<33)] = 1
        rank[(y>=33)&(y<=35)&missing] = 2
        rank[(y>35)&missing] = 99
    if key=='reserve':
        # The bunker has a tunnel and a vehicle bay underneath a turf roof.
        bunker = (x>13)&(x<81)&(z>-212)&(z<-148)
        rank[bunker & (y<-9.5)] = -2
        rank[bunker & (y>=-9.5)&(y<-4.5)&(ground>-4.5)] = -1
        rank[bunker & (y>=-4.5)] = 0
        rank[(y<-10)&(rank>=0)] = -1
    if key=='shoreline':
        wings = (x>=-365)&(x<=-139)&(z>=-105)&(z<=-72)
        rank[wings] = np.searchsorted([-5.5,-2.35,.6,3.6],y[wings])-1
    # Outside an observed building don't turn a higher object into the ground.
    rank[missing & (rank==0) & (ground>VOID) & (y>ground+2.4)] = 99
    return rank


def local_slabs(scene, survey, fields, evidence, inside):
    """Trace whole physical decks, including the spaces under parked vehicles.

    These assemblies can be more than one storey away from the adjacent
    outdoor ground. Use the actual deck at every pixel, including on ramps.
    """
    def sample(pattern, level, tolerance, finish=None):
        matches = []
        for g in scene.m['meshes']:
            mat = scene.m['materials'][g['material']]
            match = re.search(pattern,g['name'].lower().split('__')[0])
            if finish:
                match = match and re.search(finish,(mat.get('tex') or '').lower())
            matches.append(bool(match))
        survey.select = np.repeat(matches,[g['instances'] for g in scene.m['meshes']])
        if not survey.select.any():
            raise ValueError('Missing structure: '+pattern)
        return survey.sample(np.full(inside.shape,level,'f4'),tolerance)

    def assign(rank, floor, mask):
        fields[rank][mask] = floor[mask]
        evidence[rank][mask] = True

    def building(pattern, landings, reset=()):
        # A building on a hillside can have its ground and upper floors
        # reversed between adjacent columns. Give each finished plate a
        # consistent identity across the assembly, including under furniture.
        decks = {i:sample(pattern, y, span) for i,y,span in landings}
        area = np.logical_or.reduce([a>VOID for a in decks.values()])
        for i in reset:
            fields[i][area] = VOID
        for i,deck in decks.items():
            assign(i,deck,deck>VOID)
        inside[area] = True

    if scene.key=='interchange':
        parking = sample(r'^parking_floor_',21.33,5.75)
        # The substructure also includes unfinished floor beneath inaccessible
        # stretches of the store. Require a nearby entrance/ramp for its low run.
        normal = (parking>=20.85)
        assign(0,parking,normal)
        inside[normal] = True
        fields[0][(fields[0]>25.9)&(fields[0]<28.)&(abs(fields[1]-27.1)<.55)] = VOID
        # Above the ramp, a shop ceiling can be the first horizontal face
        # encountered in the shaft. It must never replace the garage.
        fields[0][(fields[0]>fields[1]+.9)&(abs(fields[1]-27.1)<.7)] = VOID
        # The yard survey also intersects ventilation frames above OLI.
        # Keep the storey assembled from finished floors and arriving stairs.
        from atlas_ortho_storeys import measured_storeys
        upper = measured_storeys(scene,scene.fieldDensity)[2]
        near = near_surface(upper,.48*scene.fieldDensity)
        fields[2][:] = near
        evidence[2][:] = near>VOID
    elif scene.key=='customs':
        road = sample(r'^bridge_auto_bigmap',.37,.48)
        assign(0,road,road>VOID)
        factory = r'^custom_chemicalfactory_indo'
        building(factory,[(0,1.23,1.32),(1,4.18,.5)],reset=(1,2))
        # A flat tiled ceiling in the low wing sits at almost the same
        # elevation as the finished concrete deck of the adjoining tall bay.
        high = sample(factory,9.45,.19,r'concrete_rough')
        assign(2,high,high>VOID)
        soffit = sample(factory,9.43,.28,r'concrete_tile')
        fields[2][(soffit>VOID)&(high==VOID)] = VOID
        # Open steel walkways share the mezzanine with the enclosed offices.
        steel = sample(factory,7.21,1.6,r'metal_grate|concrete_plate|tiles_small')
        assign(1,steel,steel>VOID)
        frame = sample(factory,6.45,.76,r'metal|grate|stair')
        assign(1,frame,(frame>VOID)&~evidence[1])
        cap=sample(r'^bunker_ground_cap',1.4,1.55)
        fields[1][(cap>VOID)&(fields[1]<cap)] = VOID
        chimney=sample(r'^brick_pipe_metal_structures',39.,33.)
        fields[1][(chimney>VOID)&(fields[2]>VOID)&(fields[1]>fields[2]+1)] = VOID
        # The chimney's inspection rings above the plant do not lead
        # onto the roof of the adjoining building.
        evidence[1][(chimney>VOID)&(fields[2]>VOID)&(fields[1]==VOID)]=True
        slab=sample(r'^plate_single_',1.3,.45)
        assign(0,slab,(slab>VOID)&(fields[-1]>VOID)&(fields[0]<fields[-1]))
        basement=sample(r'^custom_chemicalfactory_basement_',-2.75,.48)
        deck=sample(factory,1.23,.48)
        landing=near_surface(deck,1.2*scene.fieldDensity)
        assign(0,landing,(basement>VOID)&(landing>VOID)&(fields[0]<basement))
        grate=sample(r'^floor_panel_grate_',1.13,.12)
        stair=sample(r'^metal_stairs_08_',2.75,1.48)
        cross=(stair>VOID)&(grate>VOID)&(fields[0]>grate)
        assign(0,grate,cross)
        assign(1,stair,cross)
        # Three stacked steel landings lie below the distillation ring.
        tower=sample(r'^distillation_column_platform_',15.56,.4)
        plant=near_surface(tower,6.*scene.fieldDensity)>VOID
        for rank,y in enumerate((5.17,8.44,11.70),1):
            grid=sample(r'^floor_metal_01_',y,.13)
            assign(rank,grid,plant&(grid>VOID))
        exit_roof=sample(r'^bunker_exit_',4.1,.64)
        cap=(exit_roof>VOID)&(fields[0]>VOID)&(fields[0]<exit_roof-1.25)&(abs(fields[-1]-exit_roof)<.64)
        fields[-1][cap]=VOID
        evidence[-1][cap]=True
    elif scene.key=='lighthouse':
        building(r'^chalet_(inside|floor_outside)_', [(-1,33.1,.5),(0,36.64,.65),(1,39.87,.48)],
                 reset=(-1,1,2,3))
        loft = sample(r'^chalet_inside_',42.89,.2,r'parquet')
        assign(2,loft,loft>VOID)
        for rank,level in enumerate((36.64,39.87,42.89)):
            stair = sample(r'^chalet_stairs_inside_',level-1.45,1.61)
            assign(rank,stair,(stair>VOID)&~evidence[rank])
        # Keep the two superposed flights in order, all the way back to
        # their foot, including where neither landing covers the stairwell.
        stairs=r'^chalet_stairs_inside_'
        for rank,lo,hi in [(0,33.15,36.73),(1,36.74,39.98),(2,39.99,43.15)]:
            stair=sample(stairs,(lo+hi)*.5,(hi-lo)*.5,r'wood')
            use=(stair>VOID)&((fields[rank]<lo)|(fields[rank]>hi))
            assign(rank,stair,use)
        # Separate the highway in the arch from the service passage. A
        # curved lining above the highway cannot be a basement floor.
        arch=sample(r'^tunnel_back_lod',11.,4.,r'sdvpbeka')
        highway=sample(r'^lighthouse_main_road_|^tunnel_back_lod',6.,.26)
        along=near_surface(arch,2.65*scene.fieldDensity)>VOID
        curb=near_surface(highway,2.*scene.fieldDensity)
        under=along&(curb>VOID)
        assign(0,highway,under&(highway>VOID))
        fields[-1][under&(fields[-1]>curb+.62)]=VOID
        evidence[-1][under]=True
        tunnel=sample(r'^tunnel_auxiliary_01_',6.11,3.9,r'conrete_floor')
        surface=sample(r'^terrain_',21.,15.)
        # Include the cut at the portal where the terrain was removed.
        tunnel=near_surface(tunnel,.48*scene.fieldDensity)
        # In the sloping bank the terrain mesh is locally vertical, so
        # it may have no horizontal hit directly above a passage wall.
        surface=near_surface(surface,2.25*scene.fieldDensity)
        covered=(tunnel>VOID)&(surface>tunnel+2.35)
        portal=near_surface(tunnel,1.25*scene.fieldDensity)
        wall=(portal>VOID)&(fields[-1]>portal+2.)&(fields[-1]<12.1)
        assign(-1,portal,wall)
        assign(0,surface,wall&(surface>portal+2.35))
        assign(0,surface,covered)
        assign(-1,tunnel,covered)
        track=sample(r'^lighthouse_railway_platform_',12.,.18,r'conrete_floor')
        assign(0,track,track>VOID)
    elif scene.key=='woods':
        # A concrete roof on top of a slope is not the bunker floor.
        roof=sample(r'^woods_bunker_01_walls_b',17.9,1.55)
        fields[-1][(roof>VOID)&(fields[-1]>fields[0]+1)] = VOID
        tunnel=sample(r'^bunker_hall_',45.96,.35)
        entry=sample(r'^bunker_floor_',4.75,.12)
        turf=sample(r'^grass_mesh_|^bunker_enter_',7.4,.63)
        covered=(entry>VOID)&(turf>VOID)
        assign(-1,entry,covered)
        assign(0,turf,covered)
        grass=sample(r'^graund_bunker_',50.,.6)
        assign(0,grass,(tunnel>VOID)&(grass>VOID))
        use=(tunnel>VOID)&(fields[0]>tunnel+2.)
        assign(-1,tunnel,use)
        fields[1][use&(fields[1]<fields[0])]=VOID
    elif scene.key=='shoreline':
        # The stepped auditorium descends below the administrative wing.
        building(r'^main_build_inside_', [(-1,-8.29,1.26),(0,-4.19,1.14),(1,-.79,2.24)],
                 reset=(-1,1,2,3))
        rows = sample(r'^main_build_inside_',-3.31,.48)
        _,z,_,_ = scene.rect
        rear = (z+(np.arange(rows.shape[0])[:,None]+.5)/scene.fieldDensity)<-156
        seats = rear & (rows>VOID)
        assign(1,rows,seats)
        below = sample(r'^main_build_inside_',-5.09,.3).copy()
        slope = sample(r'^terrain_',-6.8,5.)
        below[below==VOID] = slope[below==VOID]
        # Steep earth beneath the last rows fails the horizontal-slab test.
        # Borrow only a lower cut plane here. The rendered pixels still come
        # from the actual sloping terrain, not from the seat surface above.
        below = near_surface(below,2*scene.fieldDensity)
        assign(0,below,seats&(below>VOID))
    elif scene.key=='streets':
        # The two roof panels above the mall's side wings are at the
        # same altitude as the neighbouring food court. There is no third
        # storey under the roof material.
        roof=sample(r'^td_klimova_roof_[ab]_',9.6,.20,r'ruberoid')
        inset=near_surface(roof,1.12*scene.fieldDensity)>VOID
        # The dining room actually has a smaller third storey at the
        # south end. Keep the extension, remove the 8.9 m lintels on 2F.
        dining=sample(r'^beluga_3floor_',9.60,.1,r'parquet|tile|ceramic_floor|stone_facade')
        fields[2][inset&(fields[2]>7.65)] = VOID
        evidence[2][inset] = True
        assign(2,dining,dining>VOID)
        street = sample(r'^city_zmeiskiy_area_b_',-2.,5.)
        assign(0,street,street>VOID)
    elif scene.key=='reserve':
        platform = sample(r'^railway_platform_part_',-5.11,.68)
        assign(0,platform,platform>VOID)
        tunnel = sample(r'^reserve_bunkerbig_underground',-12.25,.6)
        bay = sample(r'^reserve_bunkerbig_underground',-6.96,.21)
        turf = sample(r'^terrain_',-.36,3.65)
        roof = (bay>VOID)&(turf>VOID)&(turf>bay+2.)
        assign(0,turf,(cv2.dilate(roof.astype('uint8'),np.ones((13,13),'uint8'))>0)&(turf>VOID))
        assign(-1,bay,roof)
        assign(-2,tunnel,tunnel>VOID)
        apron=sample(r'^reserve_train_assembly_factory_platform',-5.21,.19)
        assign(0,apron,apron>VOID)
        shaft=sample(r'^basement_shaft_wall',-15.9,.22)
        grate=sample(r'^basement_shaft_construction_',12.58,.13)
        upper=(shaft>VOID)&(grate>VOID)
        assign(-1,grate,upper)
        assign(-2,shaft,upper)
        underside=(shaft>VOID)&(fields[-2]>15.)&(fields[-1]<12.)
        assign(-2,shaft,underside)
        use=(shaft>VOID)&(fields[-2]>shaft+2.)&(abs(fields[-1]-shaft)<.6)
        assign(-1,fields[-2],use)
        assign(-2,shaft,use)
    elif scene.key=='ground_zero':
        # The underground roadway, mezzanine and entrance plaza are stacked.
        # Reassign their surfaces together, so one cannot replace the other.
        top = fields[0]
        original = [fields[i].copy() for i in (-2,-1)]
        for role,lo,hi,anchor in [(-2,8.,15.65,14.),(-1,15.65,21.8,17.5)]:
            layer = fields[role]
            layer.fill(VOID)
            for src in original:
                use = (src>=lo)&(src<hi)&(abs(src-anchor)<abs(layer-anchor))
                layer[use] = src[use]
        for src in original:
            use = (src>=21.8)&(src<26.8)&(top<21.8)
            top[use] = src[use]
        courtyard=sample(r'^area_03_courtyard_',16.23,.14)
        steps=sample(r'^fusion_outdoor_stairs_',21.42,1.4)
        rise=(courtyard>VOID)&(steps>VOID)&(top<steps)
        assign(-1,courtyard,rise)
        assign(0,steps,rise)
        road = sample(r'^sandbox_area_bottom_roads_',13.94,.75)
        assign(-2,road,road>VOID)
        for rank in (1,2):
            fields[rank][fields[rank]>38.] = VOID


def complete_decks(scene, survey, fields, evidence):
    # The navigation pass can reintroduce a lower slab as an upper storey
    # at a terrain seam. Resolve only overlapping, measured structures.
    if scene.key=='woods':
        below,ground,above=fields[-1],fields[0],fields[1]
        above[(ground>49.)&(ground<50.5)&(above>47.8)&(above<49.)&(below>45.)]=VOID
    elif scene.key=='lighthouse':
        for r,y0,y1 in [(0,39.9,40.8),(1,13.85,14.15)]:
            a,b=fields[r],fields[r+1]
            cross=(a>=y0)&(a<=y1)&(b<a-1.)&(b>a-4.1)
            a[cross],b[cross]=b[cross],a[cross]
    elif scene.key=='interchange':
        # Finish the accessible lower ramp up to the walls, following its grade.
        seed = np.where(evidence[0]&(fields[0]<20.85),fields[0],VOID)
        nearby = near_surface(seed,2.2*scene.fieldDensity)
        survey.select = np.repeat([g['name'].lower().startswith(('parking_floor_','goshan_parking_entrance'))
                                   for g in scene.m['meshes']],[g['instances'] for g in scene.m['meshes']])
        ramp = survey.sample(nearby,.98)
        use = (ramp>VOID)&~evidence[0]&(fields[0]<20.85)
        fields[0][use] = ramp[use]
    elif scene.key=='reserve':
        # The same underground hall runs beneath the platform and the berm.
        # Its ID must not change halfway through the hall at the turf edge.
        mid,deep = fields[-1],fields[-2]
        tunnel = evidence[-2] & (abs(deep+12.25)<.6)
        mid[tunnel & (mid<deep+1.5)] = VOID
        mid[(mid>VOID)&(mid>fields[0]-1.8)&(fields[0]>VOID)&~evidence[-1]] = VOID


def structural_geometry(scene):
    # Include e.g. untextured floors, sand in passages and combined floor/roof
    # meshes. Small props at the height of a navigation polygon are not floors.
    flags = []
    for mesh in scene.m['meshes']:
        name = mesh['name'].lower().split('__')[0]
        mat = scene.m['materials'][mesh['material']]
        omit = re.search(r'ceiling|ventil|armstrong|cable|glass|railing|trim|roof(?!_)|rubble|garbage|poster|fence|decal|window|lamp|wires|pipe_|bush|shelv|furniture', name)
        structural = not omit and mat.get('role')!='decal'
        flags.extend([structural]*mesh['instances'])
    footprint = (scene.box[:,3]-scene.box[:,0])*(scene.box[:,5]-scene.box[:,2])
    return np.asarray(flags) & (footprint>.55) & ((scene.kinds&(PLANT|ROOF)==0) |
             np.repeat(['floor_roof' in g['name'].lower() for g in scene.m['meshes']],
                       [g['instances'] for g in scene.m['meshes']]))


def deduplicate(fields, evidence):
    # Collapse equal elevations, but preserve overlapping stair landings.
    for i,rank in enumerate(sorted(fields,key=abs)):
        for other in sorted(fields,key=abs)[i+1:]:
            a,b = fields[rank],fields[other]
            same = (a>VOID)&(b>VOID)&(abs(a-b)<.72)
            if not same.any():
                continue
            take_b = same & evidence[other] & ~evidence[rank]
            if rank==0:
                # Don't punch holes in the outdoor ground for a duplicate layer.
                take_b.fill(False)
            a[take_b] = VOID
            b[same & ~take_b] = VOID


def refine(scene, fields, inside, directory):
    key = scene.key
    density = max(scene.fieldDensity, 6 if max(scene.size)<350 else 3 if max(scene.size)<1200 else 2)
    size = tuple(scene.size*density)
    if density != scene.fieldDensity:
        fields = {rank:cv2.resize(a,size,interpolation=cv2.INTER_NEAREST) for rank,a in fields.items()}
        inside = cv2.resize(inside.astype('uint8'),size,interpolation=cv2.INTER_NEAREST).astype(bool)
        scene.fieldDensity = density
    survey = FloorSurvey(scene,inside.shape)
    evidence = {i:np.zeros(inside.shape,bool) for i in fields}
    x0,z0,_,_ = scene.rect
    layers = walking_layers(scene,Path(directory)/(key+'.npy'),size)
    try:
        local_slabs(scene,survey,fields,evidence,inside)
        survey.select = structural_geometry(scene)
        for walk in layers:
            # Navigation outlines stop before walls. Recover floor material along
            # the edge, requiring a matching rendered surface at every sample.
            target = near_surface(walk,.72*density)
            measured = survey.sample(target,.48)
            row,col = np.nonzero(measured>VOID)
            if not len(row):
                continue
            y = measured[row,col]
            old = {i:f[row,col] for i,f in fields.items()}
            ranks = target_storey(key,x0+(col+.5)/density,y,z0+(row+.5)/density,old)
            for rank,field in fields.items():
                use = (ranks==rank) & ~evidence[rank][row,col]
                if key in ('streets','interchange') and rank>0:
                    # Shop furniture with a walkable top cannot move a verified floor.
                    use &= (old[rank]==VOID) | (abs(old[rank]-y)<.48)
                elif key=='streets' and rank==0:
                    xx,zz = x0+(col+.5)/density,z0+(row+.5)/density
                    shop = (xx>-205)&(xx<-29)&(zz>-82)&(zz<3)&(abs(old[0]-.6)<.3)
                    use &= ~shop
                elif rank and key!='ground_zero':
                    use &= (old[rank]==VOID) | (abs(old[rank]-y)<1.7)
                if key=='ground_zero':
                    use &= (old[rank]==VOID) | (abs(old[rank]-y)<.85) | (abs(old[rank]-y)>2.15)
                rr,cc = row[use],col[use]
                field[rr,cc] = y[use]
                evidence[rank][rr,cc] = True
        complete_decks(scene,survey,fields,evidence)
    finally:
        layers.close()
        survey.close()
    deduplicate(fields,evidence)
    print(key,'matched m2',{r:round(np.count_nonzero(a)/density**2) for r,a in evidence.items()},flush=True)
    return fields,inside
