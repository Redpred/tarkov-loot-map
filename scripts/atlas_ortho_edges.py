"""Remove only disconnected peripheral components outside the client play area."""
import json,math
import cv2
import numpy as np
from PIL import Image
from atlas_ortho_scene import ROOT

def remove_fragments(dest,reg,layout):
    data=json.loads((ROOT/'site/data'/(dest.name+'-atlas.json')).read_bytes())
    border=data['coordinateAudit'].get('levelBorder',[])
    if len(border)<3:return {}
    xmin,zmax=reg['xmin'],reg['zmax'];den=reg['overviewDensity'];pad=layout['gutter']
    def xy(p):return (round((p['x']-xmin)*den),round((zmax-p['z'])*den))
    summary={};bounds=[]
    for item in reg['floors']:
        name=item['id'];path=dest/(name+'.webp')
        with Image.open(path) as src: im=src.convert('RGBA')
        alpha=np.asarray(im.getchannel('A'));occupied=(alpha>3).astype('uint8')
        allowed=np.zeros_like(occupied);cv2.fillPoly(allowed,[np.asarray([xy(q) for q in border],np.int32)],1)
        radius=max(1,den*2);allowed=cv2.dilate(allowed,cv2.getStructuringElement(cv2.MORPH_ELLIPSE,(2*radius+1,2*radius+1)))
        for point in data['points']:
            if point.get('position') and not point.get('outsideClientEnvelope'):cv2.circle(allowed,xy(point['position']),den*3,1,-1)
        radius=max(1,round(den*.65))
        grown=cv2.dilate(occupied,cv2.getStructuringElement(cv2.MORPH_ELLIPSE,(2*radius+1,2*radius+1)))
        n,labels,stats,_=cv2.connectedComponentsWithStats(grown)
        keep=np.zeros(n,bool);keep[0]=True;keep[np.unique(labels[allowed.astype(bool)&occupied.astype(bool)])]=True
        if n>1:keep[1+np.argmax(stats[1:,cv2.CC_STAT_AREA])]=True
        rejected=(~keep[labels]).astype('uint8')
        summary[name]=int(np.sum(~keep))
        if rejected.any():
            pix=np.array(im);pix[rejected!=0]=0;im=Image.fromarray(pix);im.save(path,quality=90,method=1)
            rejection=Image.fromarray(rejected*255)
            for level in layout['levels']:
                zoom,span=level['density'],level['span'];ids=layout['tiles'][name]
                keys=ids[str(zoom)] if str(zoom) in ids else ids[zoom];retained=[]
                for key in keys:
                    col,row=map(int,key.split('-'));x,y=col*span*den,row*span*den
                    w=min(span*den,im.width-x);h=min(span*den,im.height-y)
                    if not rejected[max(y-1,0):y+h+1,max(x-1,0):x+w+1].any():retained.append(key);continue
                    tilefile=dest/'tiles'/name/str(zoom)/(key+'.webp')
                    with Image.open(tilefile) as tile:tile=tile.convert('RGBA')
                    mask=rejection.transform(tile.size,Image.Transform.AFFINE,(den/zoom,0,x-pad*den/zoom,0,den/zoom,y-pad*den/zoom),resample=Image.Resampling.NEAREST)
                    tile.paste((0,0,0,0),(0,0),mask)
                    if tile.getbbox():tile.save(tilefile,quality=90,method=1);retained.append(key)
                keys[:]=retained
        area=im.getbbox()
        if area:bounds.append(area)
    if bounds:
        left,top,right,bottom=np.array(bounds).T
        layout['visibleBounds']={'min':[xmin+int(left.min())/den,0,zmax-int(bottom.max())/den],
                                 'max':[xmin+int(right.max())/den,0,zmax-int(top.min())/den]}
    return summary
