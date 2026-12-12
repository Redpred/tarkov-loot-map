"""Downsample one Factory floor in registered world coordinates.

Integrating the detailed orthophoto preserves open metal grids at overview
scale. Rendering the cutout material again at a coarse mip can erase a deck.
"""
import json
import sys
from pathlib import Path

from PIL import Image

directory = Path(sys.argv[1])
floor = sys.argv[2]
layout = json.load(sys.stdin)
middle, fine = layout['levels']
gutter = layout['gutter']
reg = json.loads((directory/'registration.json').read_bytes())
width, height = reg['xmax']-reg['xmin'], reg['zmax']-reg['zmin']
density = middle['density']
sheet = Image.new('RGBA', (width*density, height*density))
parents = set()
for key in layout['tiles'][floor][str(fine['density'])]:
    col,row = map(int,key.split('-'))
    x,z = col*fine['span'],row*fine['span']
    w,h = min(width-x,fine['span']),min(height-z,fine['span'])
    with Image.open(directory/'tiles'/floor/str(fine['density'])/(key+'.webp')) as source:
        interior = source.convert('RGBA').crop((gutter,gutter,source.width-gutter,source.height-gutter))
        sheet.paste(interior.resize((w*density,h*density),Image.Resampling.BOX),(x*density,z*density))
    parents.add((x//middle['span'],z//middle['span']))

target = directory/'tiles'/floor/str(density)
target.mkdir(parents=True,exist_ok=True)
keys = []
for col,row in sorted(parents,key=lambda cell: (cell[1],cell[0])):
    span = middle['span']
    x,z = col*span,row*span
    box = (x*density-gutter, z*density-gutter,
           min(x+span,width)*density+gutter, min(z+span,height)*density+gutter)
    key = f'{col}-{row}'
    sheet.crop(box).save(target/(key+'.webp'),quality=94,method=3)
    keys.append(key)
sheet.resize((width*12,height*12),Image.Resampling.BOX).save(directory/(floor+'.webp'),quality=94)
print(json.dumps(keys))
