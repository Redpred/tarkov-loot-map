"""Build local floor supports from peeled structural triangles and game anchors."""
import numpy as np
import cv2
from scipy import ndimage as nd
from atlas_ortho_scene import ROOT

# Deck elevations measured from the model, for the interiors that do not have
# a terrain datum. They identify a deck; clipping still follows its local mesh.
DECKS={'labs':([-4.1,0.1,4.1],1),'labyrinth':([.38,3.62],0),
       'icebreaker':([7.6,10.38,12.88,15.62,18.38,20.88,23.88,26.12,29.12,31.88,34.62,37.38,39.88,42.38],4)}
# Typical distance between occupied decks. Nearby observed floor pairs take
# precedence, so sloping streets and separate building entrances remain local.
PITCH={'streets':3.3,'customs':3.4,'shoreline':3.4,'woods':3.2,'reserve':3.5,
       'lighthouse':3.3,'terminal':3.9,'ground_zero':4.7,'interchange':5.7}

def extend(values,limit):
    valid=values>-9000
    if not valid.any():return values.copy()
    dist,idx=nd.distance_transform_edt(~valid,return_indices=True)
    return np.where(dist<=limit,values[tuple(idx)],-10000.).astype('f4')

def floors(scene,terrain,stack,sub):
    key=scene.key;d=scene.fieldDensity;p=scene.points;x,z,w,h=scene.rect
    # Only use in-scene coordinates; some POIs refer to an adjacent map.
    p=p[(p[:,0]>=x)&(p[:,0]<x+w)&(p[:,2]>=z)&(p[:,2]<z+h)]
    cols=((p[:,0]-x)*d).astype(int);rows=((p[:,2]-z)*d).astype(int)
    valid=(terrain>np.percentile(p[:,1],.1)-30)&(terrain<np.percentile(p[:,1],99.9)+25)
    terrain=np.where(valid,terrain,-10000.).astype('f4')
    if valid.any():
        terrain=extend(terrain,np.inf)
    else:terrain.fill(np.percentile(p[:,1],45)-.7)
    # Large meshes occasionally include an elevated yard or loading ramp.
    # Use the surrounding approach level in holes under the building.
    coarse=cv2.resize(terrain,None,fx=1/(4*d),fy=1/(4*d),interpolation=cv2.INTER_AREA)
    approach=cv2.resize(nd.median_filter(coarse,size=9),terrain.shape[::-1],interpolation=cv2.INTER_LINEAR)
    terrain=np.where(valid,terrain,approach).astype('f4')
    fields={};errors={};seeds={}
    fixed=DECKS.get(key)
    base=terrain
    if key=='ground_zero':
        # Subterranean access roads are not the street-level entrance datum.
        base=np.where((terrain>19)&(terrain<28),terrain,-10000.)
        base=extend(base,np.inf)
    if fixed:
        centers=np.array(fixed[0]);base=np.full_like(terrain,centers[fixed[1]])
    else:
        pitch=PITCH[key]
        pair=(stack[1:]-stack[:-1])
        good=(stack[:-1]>-9000)&(pair>pitch*.84)&(pair<pitch*1.22)
        local=nd.uniform_filter(np.where(good,pair,0.).sum(0),size=17*d)
        weight=nd.uniform_filter(good.sum(0).astype('f4'),size=17*d)
        step=np.clip((local+pitch*.1)/(weight+.1),pitch*.88,pitch*1.15)
    resort=None
    if key=='shoreline':
        # The two resort wings and their central connection stand above the
        # terrain mesh cutout. Use the surveyed basement and lobby slabs here.
        xx=x+(np.arange(base.shape[1])+.5)/d
        zz=z+(np.arange(base.shape[0])[:,None]+.5)/d
        wings=((xx>=-365)&(xx<=-298)|(xx>=-206)&(xx<=-139))&(zz>=-94)&(zz<=-72)
        link=(xx>=-302)&(xx<=-202)&(zz>=-105)&(zz<=-83)
        resort=wings|link
    mall=None
    if key=='interchange':
        # The mall's ground shopping level sits above an independently
        # traversable garage. Use its measured footprint, not the yard datum.
        mall=np.any(abs(stack-27.1)<.75,axis=0)
        mall=cv2.dilate(mall.astype('uint8'),np.ones((9*d,9*d),np.uint8))>0
    # On a mountain a tunnel can run tens of metres below its entrance.
    # Count the actual intervening decks independently at each X/Z column.
    ups=np.zeros_like(base,np.int16);downs=np.sum((stack>-9000)&(stack<base-1.9),axis=0)
    for s in stack:
        ok=s>-9000
        if fixed:
            rank=np.searchsorted((centers[:-1]+centers[1:])*.5,s)-fixed[1]
            delta=abs(s-centers[np.clip(rank+fixed[1],0,len(centers)-1)])
            ok&=delta<2.
        else:
            rank=np.rint((s-base)/step).astype('int16');delta=abs(s-base-rank*step)
            ups+=(s>base+1.9)
            rank=np.clip(rank,-downs,ups)
            downs-=(s>-9000)&(s<base-1.9)
            confirmed=(sub>-9000)&(abs(s-sub)<.75)
            rank=np.where(confirmed,np.minimum(rank,-1),rank)
            # Sloping bunker tunnels can be far below the hilltop. Two
            # basement buttons require two distinct local underground slabs.
            deeper=np.any((stack>s+2.1)&(stack<s+6.5)&(stack<base-1.9),axis=0)
            rank=np.where(rank<0,np.where((rank<-1)&deeper,-2,-1),rank)
            if resort is not None:
                # Lobby -3.9 m, lower rooms -7 m, upper rooms -0.9/2.1 m.
                # The roof deck has separate walkable surfaces near 5.1 m.
                levels=np.array([-10.4,-7.,-3.9,-.9,2.1,5.1])
                deck=np.searchsorted((levels[1:]+levels[:-1])*.5,s)
                rank=np.where(resort,deck-2,rank)
                delta=np.where(resort,abs(s-levels[deck]),delta)
                ok&=(~resort)|(delta<2.2)
            if mall is not None:
                mallRank=np.where(s<24.1,-1,np.where(s<32.5,0,1))
                mallDelta=abs(s-np.choose(mallRank+1,[21.38,27.12,36.62]))
                rank=np.where(mall,mallRank,0);delta=np.where(mall,mallDelta,abs(s-base))
                ok&=(~mall)|(mallDelta<2.8)
        for r in np.unique(rank[ok]):
            if abs(r)>12:continue
            if r not in fields:
                fields[r]=np.full_like(s,-10000.);errors[r]=np.full_like(s,np.inf)
            q=ok&(rank==r)&(delta<errors[r]);fields[r][q]=s[q];errors[r][q]=delta[q]
    if not fixed:
        # Give each contiguous level slab one identity even where the terrain
        # or the number of floors directly underneath changes along it.
        validRanks=sorted(fields)
        samples=[]
        for j,r in enumerate(validRanks):
            y,x=np.where(fields[r]>-9000)
            samples.append(np.column_stack((np.full_like(x,j),y,x,fields[r][y,x])))
        sample=np.concatenate(samples)
        ticks=np.rint(sample[:,3]*2).astype(int);order=np.argsort(ticks)
        for chunk in np.split(order,np.flatnonzero(np.diff(ticks[order]))+1):
            if len(chunk)<4:continue
            group,ys,xs=sample[chunk,:3].T.astype(int);v=sample[chunk,3]
            y0,x0=ys.min(),xs.min();y,x=ys-y0,xs-x0
            mask=np.zeros((y.max()+1,x.max()+1),np.uint8);mask[y,x]=1
            count,labels=cv2.connectedComponents(cv2.dilate(mask,np.ones((3,3),np.uint8)))
            labels=labels[y,x]
            votes=np.bincount(group*count+labels,minlength=len(validRanks)*count).reshape(-1,count)
            dest=votes.argmax(0)[labels]
            for j in np.unique(group[group!=dest]):
                for k in np.unique(dest[(group==j)&(group!=dest)]):
                    active=(group==j)&(dest==k)
                    yy,xx,val=ys[active],xs[active],v[active]
                    target=fields[validRanks[k]]
                    keep=(target[yy,xx]<-9000)|(abs(target[yy,xx]-val)<1.2)
                    target[yy[keep],xx[keep]]=val[keep]
                    fields[validRanks[j]][yy[keep],xx[keep]]=-10000.
    # Connect within each floor, and require evidence that isolated decks are
    # occupied. A distant roof or scenery fragment cannot create a floor button.
    for r in list(fields):
        f=fields[r]
        near=extend(f,2.6*d)
        below=p[:,1]-near[rows,cols]
        matches=(below>=-.65)&(below<=2.35)
        count,labels,stats,_=cv2.connectedComponentsWithStats(cv2.dilate((f>-9000).astype('uint8'),np.ones((3,3),np.uint8)))
        hits=np.bincount(labels[rows[matches],cols[matches]],minlength=count)
        allowed=(hits>0)&(stats[:,cv2.CC_STAT_AREA]>=max(3,4*d*d))
        if fixed:allowed|=(stats[:,cv2.CC_STAT_AREA]>=24*d*d)
        if r==0 and not fixed:allowed|=(stats[:,cv2.CC_STAT_AREA]>=12*d*d)
        allowed[0]=False;f[~allowed[labels]]=-10000.
        if not np.any(f>-9000) or (r!=0 and not fixed and ((f>-9000).sum()<16*d*d or hits[allowed].sum()<2)):
            del fields[r];continue
        fields[r]=extend(f,max(1,.65*d));seeds[int(r)]=int(hits[allowed].sum())
    if 0 not in fields:fields[0]=np.full_like(base,-10000.)
    interior=fields[0]>-9000
    if not fixed:fields[0]=np.where(interior,fields[0],terrain).astype('f4')
    return dict(sorted(fields.items())),interior,seeds
