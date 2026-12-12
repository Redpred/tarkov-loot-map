"""Build local walkable-height masks for the Factory orthographic capture."""
import argparse
import hashlib
import json
import re
from pathlib import Path

import cv2
import numpy as np

ROOT = Path(__file__).resolve().parents[1]
SOURCE = ROOT / 'site/data/geometry-quality/factory/low'
parser = argparse.ArgumentParser()
parser.add_argument('--source', type=Path, default=ROOT/'site/data/atlas')
parser.add_argument('--output', type=Path, default=ROOT/'site/images/factory-floors')
parser.add_argument('--navigation', type=Path, help='Directory of matched walking mesh exports')
args = parser.parse_args()
OUTPUT = args.output
OUTPUT.mkdir(parents=True, exist_ok=True)
model = json.loads((SOURCE / 'manifest.json').read_text())
binary = (SOURCE / 'model.bin').read_bytes()
xmin, zmin, xmax, zmax = -68, -108, 78, 70
density = 8
width, height = (xmax-xmin)*density, (zmax-zmin)*density
fields = [np.zeros((height, width), np.uint8) for _ in range(4)]


# Meshes with occupied decks or cabins confirmed by vertical intersections at client loot points.
def level(name, y):
    if re.search(r'decal|bevel|railing|handrail|bracing|fake_rooms', name):
        return
    if re.search(r'factory_basement_0[14]_[a-h]_(vp_)?lod|factory_basement_05_[a-r]_lod|factory_basement_0[23]_._floor|laboratory_basement_collector_tunnel_lod', name):
        if y < -1.15:
            return 0
    if re.search(r'^factory_(outside_(ground|road)|area_.*floor)|^factory_floor_wood', name):
        return 1
    if name=='area_02_inside_wall_c_lod0' and 2.65<y<2.85: return 2
    if name=='area_01_inside_wall_b_lod0' and 4.35<y<4.65: return 2
    if name=='reactor_lod0' and 3.45<y<3.85: return 2
    if name=='telfer_cabin_lod0' and 4.7<y<5.4: return 2
    if name=='helicopter_as350b3e_body_inside_lod0' and 6.55<y<7.45: return 3
    if name.startswith('admin_office_'):
        if 'floor_01' in name and y < 2: return 1
        if ('floor_01' in name or 'shower' in name) and 4.1 < y < 4.9: return 2
        if ('floor_03' in name or 'shower' in name) and 7.7 < y < 8.4: return 3
    if re.search(r'laboratory_f_0[12]_(floor|linoleum|lod)', name):
        if -.5 < y < 1: return 1
        if 3.3 < y < 4: return 2
    if name.startswith('factory_building_04_indoor') and 6.8 < y < 7.4: return 2
    if re.search(r'catwalk_(floor|end_segment)|floor_(metal_grate|panel_grate)|cistern_01_platform|separator_platform_metal_top|stairs|staircase', name):
        if y < -0.8: return 0
        if y < 2.45: return 1
        if y < 6.1: return 2
        if y < 9.3: return 3


def stamp(field, tri):
    # Interpolate the plane through the actual triangle, including ramps and steps.
    pts = np.column_stack(((tri[:,0]-xmin)*density, (zmax-tri[:,2])*density))
    lo = np.maximum(0, np.floor(pts.min(0)).astype(int))
    hi = np.minimum([width, height], np.ceil(pts.max(0)).astype(int)+1)
    w,h = hi-lo
    if min(w,h) < 1: return
    mask = np.zeros((h,w), np.uint8)
    cv2.fillConvexPoly(mask, np.rint((pts-lo)*16).astype(np.int32), 1, shift=4)
    x,y = lo
    v = field[y:y+h,x:x+w]
    if np.ptp(tri[:,1]) < .05:
        value = round((tri[:,1].mean()+8)*10)
    else:
        plane = np.linalg.solve(np.column_stack((pts,np.ones(3))),tri[:,1])
        value = np.uint8(np.clip(np.rint((np.arange(x,x+w)*plane[0]+np.arange(y,y+h)[:,None]*plane[1]+plane[2]+8)*10),1,255))
    np.maximum(v, value*mask, out=v)


overhead = np.zeros((height,width),np.uint8)
outside = np.zeros_like(overhead)
for mesh in model['meshes']:
    name = mesh['name'].split('__')[0].lower()
    # The ceiling field also captures compact single-storey rooms under elevated slabs.
    structure = re.search(r'^area_0._inside_wall|^admin_office|^laboratory_f_|^factory_building|roof|ceiling',name) and not re.search(r'bevel|decal|pipe|wire|support|basement',name)
    yard = name.startswith(('factory_outside_ground','factory_outside_road'))
    if not structure and not any(level(name,y) is not None for y in (-2.5,0,1,2.75,3.5,4.5,5.25,7,7.5,8)): continue
    def array(kind, offset, count):
        return np.frombuffer(binary,kind,count,mesh[offset])
    pos = array('<f4','positionOffset',mesh['vertices']*3).reshape(-1,3)
    indices = array('<u2' if mesh.get('indexComponentType')=='uint16' else '<u4','indexOffset',mesh['indices']).reshape(-1,3)
    for matrix in array('<f4','matrixOffset',mesh['instances']*12).reshape(-1,3,4):
        faces = (pos @ matrix[:,:3].T + matrix[:,3])[indices]
        normals = np.cross(faces[:,1]-faces[:,0],faces[:,2]-faces[:,0])
        for face in faces[np.abs(normals[:,1]) > np.maximum(.001,np.linalg.norm(normals,axis=1)*.66)]:
            y=float(face[:,1].mean())
            if structure and 1.85<y<4.4 and np.ptp(face[:,1])<.25:
                # Invert heights so stamp's max operation keeps the lowest overhead slab.
                inverted=face.copy();inverted[:,1]=12-face[:,1];stamp(overhead,inverted)
            if yard: stamp(outside,face)
            floor = level(name,y)
            if floor is not None: stamp(fields[floor],face)

# Extend to the wall thickness at room edges. Keep holes, shafts and disconnected decks.
for i, field in enumerate(fields):
    fields[i] = cv2.dilate(field, cv2.getStructuringElement(cv2.MORPH_ELLIPSE,(9,9)))

# A single platform mesh often contains the deck, its half-height frame and
# its handrails. Use the actual walking faces from the full-resolution mesh
# to keep the crop on the treads, including on a sloping flight of stairs.
original = args.source
scene = json.loads((original/'factory-geometry.json').read_bytes())
raw = (original/'factory-geometry.bin').read_bytes()
if (hashlib.sha256(raw).hexdigest() != model['geometryQuality']['sourceGeometrySha256']
        or scene['sceneSha256'] != model['sceneSha256']):
    raise ValueError('工厂原规格模型与分层坐标不匹配')

decks = {i: np.zeros_like(fields[i]) for i in (2,3)}
upper_landing = np.zeros_like(fields[2])
flights = [np.zeros_like(field) for field in fields]
for mesh in scene['meshes']:
    tex = scene['materials'][mesh['material']].get('tex') or ''
    name = mesh['name'].split('__')[0].lower()
    concrete = name.startswith(('staircase_ladder_04_', 'staircase_floor_05_')) and tex.lower().startswith(('casarm_ladder','factory_conrete_floor'))
    escape = name.startswith('factory_ladder01_') and tex.lower().startswith('metal_grate_')
    if not tex.lower().startswith('floor_metal_grate_') and not concrete and not escape:
        continue
    def read(kind, offset, count):
        return np.frombuffer(raw, kind, count, mesh[offset])
    vertices = read('<f4','positionOffset', mesh['vertices']*3).reshape(-1,3)
    indices = read('<u2' if mesh.get('indexComponentType')=='uint16' else '<u4',
                   'indexOffset', mesh['indices']).reshape(-1,3)
    for transform in read('<f4','matrixOffset',mesh['instances']*12).reshape(-1,3,4):
        faces = (vertices @ transform[:,:3].T + transform[:,3])[indices]
        normals = np.cross(faces[:,1]-faces[:,0], faces[:,2]-faces[:,0])
        walkable = faces[np.abs(normals[:,1]) > np.maximum(.001,np.linalg.norm(normals,axis=1)*.66)]
        if not len(walkable):
            continue
        if concrete:
            # An entire return flight and its half landing connect to one
            # destination. Sorting individual treads by Y splits the flight.
            # Rail caps share the stair material. Their sloped strip runs
            # one metre above the actual treads and cuts a slit along them.
            flat = np.ptp(walkable[:,:,1],axis=1)<.036
            footprint = np.ptp(walkable[:,:,[0,2]],axis=1).min(1)
            walkable = walkable[flat & (footprint>.085)]
            if not len(walkable):
                continue
            center = walkable.mean(axis=(0,1))
            landings = (0.,3.57,7.11) if center[2]<0 else (1.,4.51,8.04)
            rank = min(3, 1+int(np.searchsorted(np.add(landings,.10),center[1])))
            for face in walkable:
                stamp(flights[rank],face)
            continue
        if escape:
            for face in walkable:
                stamp(flights[2 if face[:,1].mean()>.65 else 1],face)
            continue
        # A flight and its arrival landing belong together. Use the landing
        # elevation for the floor identity, and each triangle for the cut.
        landing = float(walkable[:,:,1].mean(axis=1).max())
        if name.startswith('hanging_telfer_bridge'):
            floor = 3
        elif name.startswith('telfer_cabin'):
            floor = 2
        elif name.startswith('metal_stairs_') and 1.95 < landing < 2.45:
            floor = 2
        else:
            floor = level(name,landing)
        if floor in decks:
            for face in walkable:
                stamp(decks[floor],face)
            # The north return staircase ends at the long third-storey bunk platform.
            # Its underframe has horizontal faces of its own below the walking deck.
            center = walkable.reshape(-1,3).mean(axis=0)
            if (name == 'metal_stairs_platform_05_lod0' and floor == 3
                    and 2 < center[0] < 9 and 53 < center[2] < 64):
                for face in walkable:
                    stamp(upper_landing,face)

for floor, deck in decks.items():
    # Grow from the closest tread into its frame. A max filter would lift a
    # lower tread to the height of a neighbouring rail or a return flight.
    distance, labels = cv2.distanceTransformWithLabels(
        (deck==0).astype(np.uint8), cv2.DIST_L2, 5, labelType=cv2.DIST_LABEL_PIXEL)
    heights = np.zeros(labels.max()+1, np.uint8)
    heights[labels[deck!=0]] = deck[deck!=0]
    near = distance <= .5*density
    fields[floor][near] = heights[labels[near]]
# Restore registered SVG walkways only where an actual structural triangle
# exists at that storey. Keep the measured iron-mesh and stair fields intact.
guide_path = ROOT/'docs/references/tarkov-dev-maps/factory.npz'
with np.load(guide_path) as guide:
    missing = [cv2.resize(guide[key][::-1].astype('uint8'), (width,height),
                          interpolation=cv2.INTER_NEAREST).astype(bool) & (field==0)
               for key,field in zip(('b1','first','l2','l3'),fields)]
additions = [np.zeros_like(field) for field in fields]
intervals = [(-7.2,-1.25),(-.85,1.3),(2.5,6.05),(6.15,9.3)]
walk = [np.zeros_like(field) for field in fields]
if args.navigation:
    faces = np.load(args.navigation/'factory.npy', allow_pickle=False)
    normals = np.cross(faces[:,1]-faces[:,0], faces[:,2]-faces[:,0])
    for face in faces[abs(normals[:,1]) > .0001]:
        y = face[:,1].mean()
        if -7 < y < 9.3:
            stamp(walk[int(y>=-1.35)+int(y>=2.3)+int(y>=6.1)], face)
    intervals = [(-7.2,-1.25),(-1.35,1.7),(2.3,6.05),(6.1,9.3)]
for mesh in scene['meshes']:
    name=mesh['name'].split('__')[0].lower()
    tex=(scene['materials'][mesh['material']].get('tex') or '').split('__')[0].lower()
    if re.search(r'ceiling|roof|railing|handrail|decal|bevel|bracing|pipe|armstrong|fake_room',name+' '+tex):continue
    if not re.search(r'floor|platform|walkway|catwalk|stair|grate|basement|inside_wall|admin_office|factory_building|telfer_bridge',name):
        if not args.navigation or not re.search(r'pump_station|cistern|outside_ground|outside_road|laboratory_f_0|reactor',name):continue
    pos=np.frombuffer(raw,'<f4',mesh['vertices']*3,mesh['positionOffset']).reshape(-1,3)
    index=np.frombuffer(raw,'<u2' if mesh.get('indexComponentType')=='uint16' else '<u4',mesh['indices'],mesh['indexOffset']).reshape(-1,3)
    for matrix in np.frombuffer(raw,'<f4',mesh['instances']*12,mesh['matrixOffset']).reshape(-1,3,4):
        triangles=(pos @ matrix[:,:3].T+matrix[:,3])[index]
        normals=np.cross(triangles[:,1]-triangles[:,0],triangles[:,2]-triangles[:,0])
        horizontal=abs(normals[:,1])>np.maximum(.002,np.linalg.norm(normals,axis=1)*.82)
        heights=triangles[:,:,1].mean(axis=1)
        for i,(low,high) in enumerate(intervals):
            for face in triangles[horizontal & (heights>=low) & (heights<=high)]:
                stamp(additions[i],face)
for i,mask in enumerate(missing):
    valid=mask&(additions[i]>0)
    fields[i][valid]=additions[i][valid]
    print('Reference-supported factory samples',i,int(valid.sum()))
    if args.navigation:
        distance, labels = cv2.distanceTransformWithLabels(
            (walk[i]==0).astype('uint8'), cv2.DIST_L2, 5, labelType=cv2.DIST_LABEL_PIXEL)
        heights = np.zeros(labels.max()+1, np.uint8)
        heights[labels[walk[i]!=0]] = walk[i][walk[i]!=0]
        target = heights[labels].astype('int16')
        accept = (distance<=.5*density) & (additions[i]>0) & (abs(additions[i]-target)<=4)
        accept &= (fields[i]==0) | (abs(fields[i]-target)>5)
        if i in decks:
            accept &= decks[i]==0
        fields[i][accept] = additions[i][accept]
        print('Navigation-supported factory samples', i, int(accept.sum()))
ceiling=np.where(overhead>0,280-overhead.astype(np.int16),np.where(outside>0,255,0)).astype(np.uint8)
# Within this landing only a separately measured lower tread can support L2.
if not upper_landing.any():
    raise ValueError('Factory north stair landing missing from source geometry')
# Include the projecting cabin fascia and stair platform frame (1.25 m
# beyond the grate). Independent treads in the overlap still win below.
frame_radius = round(1.25*density)
kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE,(2*frame_radius+1,)*2)
landing = cv2.dilate(upper_landing,kernel) > 0
fields[2][landing] = decks[2][landing]
for rank,flight in enumerate(flights):
    if not flight.any():
        continue
    distance,labels=cv2.distanceTransformWithLabels(
        (flight==0).astype('uint8'),cv2.DIST_L2,5,labelType=cv2.DIST_LABEL_PIXEL)
    heights=np.zeros(labels.max()+1,np.uint8)
    heights[labels[flight>0]]=flight[flight>0]
    keep=distance<=.21*density
    if rank==2:
        keep &= ~landing
    fields[rank][keep]=heights[labels[keep]]
if args.navigation:
    # Open yard cells have no architectural ceiling. A spanning catwalk
    # still occludes the yard unless we cut just below the nearer deck.
    ground = np.where(fields[1]>0,fields[1],80).astype('int16')
    for upper in fields[2:]:
        use = (upper>ground+13) & ((ceiling==0) | (ceiling>upper))
        ceiling[use] = upper[use]
cv2.imwrite(str(OUTPUT/'ceiling.png'),ceiling)

# Pack as grayscale quadrants, leaving alpha free for the final floor images.
cv2.imwrite(str(OUTPUT/'support.png'), np.vstack((np.hstack(fields[:2]),np.hstack(fields[2:]))))
metadata = dict(xmin=xmin,xmax=xmax,zmin=zmin,zmax=zmax,bounds=model['bounds'],
                sha256=model['geometryQuality']['sourceGeometrySha256'],sceneSha256=model['sceneSha256'])
(OUTPUT/'registration.json').write_text(json.dumps(metadata,indent=2)+'\n')
