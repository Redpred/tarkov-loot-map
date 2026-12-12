"""Intermediate tiles bridge whole-map overviews and room-scale detail."""
from pathlib import Path
from PIL import Image

def intermediate_tiles(dest,reg,layout):
    mid=layout['levels'][0]
    den=mid['density']//4;span=mid['span']*4;pad=layout['gutter']
    if len(layout['levels'])!=2 or den<=layout['overviewDensity']*1.3:return
    w=reg['xmax']-reg['xmin'];h=reg['zmax']-reg['zmin']
    for floor,levels in layout['tiles'].items():
        sheet=Image.new('RGBA',(w*den,h*den))
        parents=set()
        keys=levels.get(str(mid['density']),levels.get(mid['density']))
        for key in keys:
            col,row=map(int,key.split('-'));x,y=col*mid['span'],row*mid['span']
            size=(min(w-x,mid['span'])*den,min(h-y,mid['span'])*den)
            with Image.open(dest/'tiles'/floor/str(mid['density'])/(key+'.webp')) as src:
                tile=src.convert('RGBA');inner=tile.crop((pad,pad,tile.width-pad,tile.height-pad))
                sheet.paste(inner.resize(size,Image.Resampling.BOX),(x*den,y*den))
            parents.add((col//4,row//4))
        folder=dest/'tiles'/floor/str(den);folder.mkdir(parents=True,exist_ok=True)
        levels[den]=[]
        for col,row in sorted(parents,key=lambda p:(p[1],p[0])):
            x=col*span;y=row*span;key=f'{col}-{row}'
            tile=sheet.crop((x*den-pad,y*den-pad,min(x+span,w)*den+pad,min(y+span,h)*den+pad))
            tile.save(folder/(key+'.webp'),quality=90,method=1);levels[den].append(key)
    layout['levels'].insert(0,{'span':span,'density':den})
