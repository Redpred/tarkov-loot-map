"""Local assembly identities, measured on 48982. Heights select faces, never solids."""
import numpy as np
from atlas_ortho_assemblies import triangles,direction
from atlas_ortho_storeys import selections


def collect(a,key):
    def group(label,pattern,material,bands,*,individual=False,**kw):
        pieces=a.select(pattern,material)
        if not pieces:
            raise ValueError(f'{key}: missing {label}')
        for t in pieces if individual else [np.concatenate(pieces)]:
            for band in bands:
                a.add(label,band[0],t,*band[1:],**kw)

    if key=='streets':
        rooms,stairs,shop=selections(a.scene)
        # Use the longitudinal axes of the actual local finish, not the
        # reference drawing. Upper galleries have an open central well.
        shell=np.concatenate(list(triangles(a.scene,rooms)))
        axis=direction(shell)
        # Escalators and stair runs are separate objects from the shop tile.
        for t in triangles(a.scene,stairs):
            x,y,z=t.mean((0,1))
            if -200<x<-42 and -76<z<0 and .25<y<10.:
                # Keep the full run under the upper landing. Handrail caps
                # reach above that storey but never form another landing.
                lo,hi=t[:,:,1].min(),t[:,:,1].max()
                if hi-lo>.55:
                    if lo<4.95 and hi>1.1:
                        a.add('Mall stair',1,t,.9,5.25,edge=.12)
                    if hi>6.4 and lo>4.85:
                        a.add('Mall stair',2,t,5.36,9.8,edge=.12)
        for rank,level in enumerate((.6,5.08,9.56)):
            bits=[shell]
            if rank<2:
                bits.extend(triangles(a.scene,shop==rank))
            if rank==2:
                bits.extend(a.select('^beluga_3floor_',r'parquet|tile|ceramic_floor|stone_facade'))
            t=np.concatenate(bits)
            # The raised dining galleries are at +5.34 to +5.55. On the
            # top storey exclude the 9.38 soffit below the 9.60 floor.
            span=(.32,.54,.14)[rank]
            a.add('Klimov + toy store',rank,t,level-span,level+span,level,angle=axis,
                  edge=.24,trim=.84 if rank else 0,density=32)
        group('Factory catwalk',r'^factory_catwalk_',r'metal_grate',[(1,2.65,8.54)],
              individual=True,edge=.19,density=36)
        group('Razvedchikov stairs',r'^razvedchikov_(7|9)_stair',r'marble|casarm_ladder|stairs|concrete_floor',
              [(0,-1.55,3.36,3.1),(1,3.37,6.54,6.38),(2,6.55,9.64,9.41)],individual=True)

    if key=='reserve':
        group('Workshop steel',r'^metal_grate_lod',r'metal_grate',[(1,-6.65,-3.15)],individual=True,edge=.18,density=36)
        group('Station',r'^railway_platform_part_',r'conrete_floor|concrete_rough',[(0,-5.8,-5.04,-5.11)],individual=True)
        group('Academy',r'^reserve_academy_stairs',r'casarm_ladder|construction_stucco|concrete',
              [(1,-8.85,-6.15),(2,-6.12,-3.25),(3,-3.2,-.29)],individual=True)
        for rank,y in enumerate((-6.32,-3.42,-.52,2.38,5.28)):
            for side in ('left','right'):
                parts=a.select('^reserve_casarm_'+side+'_floor_',r'floor|parquet|linoleum|tile|concrete_rough|lenoleum')
                if parts:
                    a.add('Barracks '+side,rank,np.concatenate(parts),y-.23,y+.23,y,edge=.25)

    if key=='woods':
        group('Bridge',r'^bridge_auto_bigmap',r'custom_concrete_rough',[(0,14.63,15.21,15.04)],individual=True,edge=.18)
        group('Guard posts',r'reserve_guardian_tower',r'metall_floor',[(1,.1,3.6)],individual=True)
    if key in ('woods','lighthouse','customs'):
        for t in a.select('^bitovka_ladder',r'metal_grate'):
            top=float(t[:,:,1].max())
            a.add('Exterior stair',1,t,top-2.65,top+.05,edge=.15)

    if key=='customs':
        group('Cistern walkway',r'^custom_chemicalfactory_indor_l_construction',r'floor_metal_grate',
              [(1,1.72,8.52),(2,8.53,9.6)],edge=.17,density=40)
        group('Pump station',r'^customs_pump_station_interior',r'floor_metal_grate',
              [(1,1.86,5.1)],edge=.16)
        group('Storage',r'^water_storage_01_',r'metall_floor',[(1,4.48,5.1)],individual=True)
        group('Factory stair',r'^construction_factory_stairs',r'concrete_plate',
              [(0,-2.71,1.47),(1,1.5,7.8)],edge=.13)
        group('Warehouse stair',r'^construction_warehouse_stairs',r'custom_concrete',
              [(1,1.6,7.43)],edge=.14)

    if key=='terminal':
        group('Hopper platform',r'^hopper_03_net',r'floor_metal_grate',
              [(1,-59.93,-53.8)],individual=True,edge=.16)
        group('Yard stairs',r'^metal_stairs_',r'floor_metal_grate',
              [(1,-61.72,-53.7)],individual=True,edge=.15)
    if key=='interchange':
        group('Exterior fire escape',r'ladder_fireescape_mall',r'metal_grate',
              [(2,27.5,36.9)],individual=True,edge=.14)
        group('Shopping centre stairs',r'^shopping_mall_stairs_shops',r'shopping_mall_tile',
              [(2,28.1,37.11,36.63)],individual=True,edge=.08)
        group('Escalators',r'escalat',r'escalat|tile',[(1,21.69,27.28),(2,27.54,36.78)],
              individual=True,edge=.09)
    if key=='labs':
        group('Office mezzanine',r'^lab_work_area_platform',r'lab_platform_grey',
              [(1,1.72,2.17,2.08)],individual=True)
        group('Recreation stairs',r'^lab_recreation_stairs',r'lab_dark_wood',
              [(0,-3.89,.19),(1,.27,4.36)],individual=True)
    if key=='shoreline':
        group('Weather station',r'^meteo_tower_',r'metall_floor',
              [(1,-21.99,-13.4),(2,-13.32,-9.5),(3,-9.4,-7.)],edge=.15)
        group('Dam grille',r'^hydrostation_dam',r'metal_grate',[(1,-40.9,-38.1)])
    if key=='lighthouse':
        group('Service passage',r'^tunnel_auxiliary_01_',r'conrete_floor',
              [(-1,5.89,6.31,6.11)],edge=.26,density=32)
        group('Plant',r'^water_filter_facility_indoor_floo',r'concrete_rough_floor',[(0,4.53,5.09,4.9)],individual=True)
        group('Radar station',r'^lighthouse_rls_station_stairs',r'casarm_ladder|communal|concrete_damaged',
              [(0,12.45,15.6),(1,15.62,20.33)])
    if key=='ground_zero':
        # Multiple half flights overlap in plan. Resolve them together, by
        # proximity to the storey landing rather than scene instance order.
        flights=a.select(r'^fusion_ladder_.*stairs',r'marble|casarm_ladder|stairs')
        for cell in sorted({tuple(np.floor(t.mean((0,1))[[0,2]]/18)) for t in flights}):
            subset=[t for t in flights if tuple(np.floor(t.mean((0,1))[[0,2]]/18))==cell]
            for r,y0,y1,y in [(-1,14.4,19.15,17.1),(0,19.16,24.6,23.16),
                              (1,24.61,29.43,29.14),(2,29.44,33.56,32.18)]:
                a.add('Fusion stairwell',r,np.concatenate(subset),y0,y1,y,edge=.1)
        group('Olive',r'^olive_floor_02',r'city_marble',[(2,32.68,33.17,32.93)])
    if key=='icebreaker':
        for tri in a.select('^icebreaker_stairs_',r'metal_painted_flat'):
            from atlas_ortho_floors import DECKS
            levels,base=DECKS[key]
            top=float(tri[:,:,1].max())
            rank=int(np.argmin(abs(np.array(levels)-top)))-base
            if abs(levels[rank+base]-top)<.62:
                a.add('Deck stair',rank,tri,top-2.7,top+.05,edge=.08,density=36)
