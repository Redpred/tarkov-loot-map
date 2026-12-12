"""Recover storeys from the floor and stair assemblies of the two shopping centres."""
import re

import cv2
import moderngl as gl
import numpy as np
from scipy import ndimage as nd

VOID = -10000.
# Elevations of the entrances and finished landings in these particular buildings.
# They identify a storey; the actual capture elevation is rasterized per triangle.
LANDINGS = {'interchange': {1: 27.05, 2: 36.5}, 'streets': {0: .52, 1: 5., 2: 9.5}}
STREET_ROOM = re.compile(r'^(klimova_mall_|mall_[12]f_shop|toy_store_indoor_[12]floor|td_klimova_foodcourt_lod|beluga_[12]floor_lod|foodcourt_cafe_)')
MALL_ROOM = re.compile(r'^(shopping_mall_(floor_roof|floor_|2floor_floor|shops|main_|hall|concrete|notch|operating)|shop_[a-z]\d|goshan_(wall_extension|shop)|oli_(lod|office)|idea_(wall|base|enter|bistro|showroom)|office\d)')
FINISH = re.compile(r'floor|linoleum|lenoleum|parquet|tile|ceramic|asphalt|rubber_floor|pavestone|stair|concrete_(?:smooth|rough)|gashan_floor')
EXCLUDE = re.compile(r'decal|gridceiling|ceiling|fake_|fence|handrail|railing|column|window|garbage|shelv|furniture|ventil|poster|skirt|wire|bevel|ceilingplate')

# Depth selects the visible tread/finished face closest to the surveyed landing;
# do not substitute a building's AABB or fill a hole from its surrounding floor.
SURFACE = """#version 460
in vec3 world;
uniform float anchor, lo, hi;
out float elevation;
void main() {
    vec3 n = cross(dFdx(world), dFdy(world));
    if (abs(n.y) < .72 * length(n) || world.y < lo || world.y > hi) discard;
    gl_FragDepth = .99 * abs(world.y-anchor) / (hi-lo);
    elevation = world.y;
}"""


def selections(scene):
    rooms, stairs = [], []
    named_shop = []
    for mesh in scene.m['meshes']:
        name = mesh['name'].split('__')[0].lower()
        mat = scene.m['materials'][mesh['material']]
        tex = (mat.get('tex') or '').split('__')[0].lower()
        enabled = mat.get('role') != 'decal' and not EXCLUDE.search(name+' '+tex)
        if scene.key == 'streets':
            # Smooth concrete in the shop modules is the upper slab's soffit.
            # The visible ceramic, parquet and rubber walking faces are separate.
            room = STREET_ROOM.search(name) and FINISH.search(tex) and 'concrete_smooth' not in tex
        else:
            room = MALL_ROOM.search(name) and FINISH.search(tex)
        stair = re.search(r'stair|escalator|escalat|laddercage|ramp', name) and not re.search(r'wall|glass|side_|baseboard', tex)
        storey = re.match(r'(?:mall_([12])f_shop|toy_store_indoor_([12])floor)', name)
        # Some finished shop floors (e.g. Arena) have a solid-colour material.
        # Only the module's own labelled storey may claim an unlisted finish.
        rank = int(storey.group(1) or storey.group(2))-1 if enabled and storey else -99
        named_shop.extend([rank] * mesh['instances'])
        rooms.extend([bool(enabled and room)] * mesh['instances'])
        stairs.extend([bool(enabled and stair)] * mesh['instances'])
    return np.asarray(rooms), np.asarray(stairs), np.asarray(named_shop)


def measured_storeys(scene, density=3):
    rooms, stairs, named_shop = selections(scene)
    program, vao = scene.program(SURFACE)
    program['direction'].value = 1
    program['rect'].value = scene.rect
    shape = tuple(scene.size*density)
    frame = scene.ctx.simple_framebuffer(shape, components=1, dtype='f4')

    def sample(objects, anchor, low, high):
        frame.use()
        frame.clear(VOID, depth=1.)
        scene.ctx.enable(gl.DEPTH_TEST)
        program['anchor'].value = anchor
        program['lo'].value = low
        program['hi'].value = high
        scene.draw(vao, objects)
        return np.frombuffer(frame.read(components=1, dtype='f4'), np.float32).reshape(shape[::-1]).copy()

    floors = {}
    landings = LANDINGS[scene.key]
    try:
        for rank, level in landings.items():
            floor = sample(rooms, level, level-.7, level+.75)
            if scene.key=='streets' and rank in (0,1):
                finish = sample(named_shop==rank, level, level-.17, level+.17)
                missing = floor==VOID
                floor[missing] = finish[missing]
            if not (floor > VOID).any():
                raise ValueError(f'{scene.key}: missing surveyed landing {rank}')
            floors[rank] = floor
        # Each arriving stair must meet a measured landing. A roof, shelf or
        # disconnected piece at the same elevation cannot start a new storey.
        for rank, level in landings.items():
            below = landings.get(rank-1, 21.38 if scene.key=='interchange' else level)
            if below == level:
                continue
            floor = floors[rank]
            tread = sample(stairs, level, below+.25, level+.35)
            mask = tread > VOID
            anchors = nd.maximum_filter(floor > VOID, size=2*density+1)
            arrivals = mask & (abs(tread-level)<.65) & anchors
            labels, count = nd.label(nd.maximum_filter(mask, size=3))
            accepted = np.zeros(count+1, bool)
            accepted[labels[arrivals]] = True
            use = mask & accepted[labels] & (floor==VOID)
            floor[use] = tread[use]
    finally:
        scene.ctx.detect_framebuffer(0).use()
        frame.release()
        vao.release()
        program.release()
    return floors


def apply_storeys(scene, fields, inside, subterranean):
    if scene.key not in LANDINGS:
        return fields, inside
    if scene.key == 'streets' and -2 in fields:
        # Preserve deep sections of a verified basement or tunnel at their
        # real elevation on B1. Decorative low surfaces cannot add a button.
        deep = fields.pop(-2)
        first = fields[-1]
        use = (deep>VOID) & (first==VOID) & (subterranean>VOID) & (abs(deep-subterranean)<1.)
        first[use] = deep[use]
    density = 3
    floors = measured_storeys(scene, density)
    size = tuple(scene.size*density)
    fields = {rank: cv2.resize(f,size,interpolation=cv2.INTER_NEAREST) for rank,f in fields.items()}
    inside = cv2.resize(inside.astype('uint8'),size,interpolation=cv2.INTER_NEAREST).astype(bool)
    scene.fieldDensity = density
    footprint = np.logical_or.reduce([f>VOID for f in floors.values()])
    if scene.key=='streets':
        footprint |= nd.binary_fill_holes(nd.binary_closing(footprint,iterations=density))
        # Both wings share the street entrance datum. Old per-column votes
        # had assigned even the upper food-court floor to the basement.
        basement = fields[-1]
        basement[footprint & (basement >= LANDINGS['streets'][0]-.8)] = VOID
    for rank, field in fields.items():
        if rank < 0 or (scene.key=='interchange' and rank==0):
            continue
        if scene.key=='streets':
            # Remove the old per-column votes only inside measured building
            # footprints, including leftover upper floors above the toy store.
            field[footprint] = VOID
        if rank not in floors:
            continue
        observed = floors[rank]
        valid = observed>VOID
        # Carry the landing into the adjoining wall thickness, never across
        # an atrium or the gap between separate wings.
        dist, at = nd.distance_transform_edt(~valid,return_indices=True)
        near = dist <= .48*density
        field[near] = observed[tuple(a[near] for a in at)]
        if rank==0:
            inside[near] = True
    # Where an observed lower mall floor borders a proper open gallery, remove
    # inherited upper patches unless they have their own nearby landing.
    if scene.key=='interchange':
        upper = floors[2]>VOID
        stale = (floors[1]>VOID) & ~nd.maximum_filter(upper,size=2*density+1)
        # Retain independently sampled upper rooms outside the main gallery.
        # The enclosed holes of the surveyed upper slab are the atria.
        holes = nd.binary_fill_holes(nd.binary_closing(upper,iterations=density)) & ~upper
        fields[2][stale & holes] = VOID
    return dict(sorted(fields.items())), inside
