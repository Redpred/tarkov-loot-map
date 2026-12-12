"""Exclude disconnected render fragments beyond the client level border.

The all-white default preserves rooms, isolated landings and thin newly-resolved
geometry. Only confirmed exterior components receive an exclusion patch.
"""
import json
import sys
from pathlib import Path
import cv2
import numpy as np

root = Path(__file__).resolve().parents[1]
work = Path(sys.argv[1])
reg = json.loads((root/'site/images/factory-floors/registration.json').read_text())
data = json.loads((root/'site/data/factory-atlas.json').read_text(encoding='utf-8'))
border = data['coordinateAudit']['levelBorder']
report = {}
for name in ['basement', 'first', 'second', 'third']:
    rgba = cv2.imread(str(work/(name+'-raw.png')), cv2.IMREAD_UNCHANGED)
    h,w = rgba.shape[:2]
    density = w/(reg['xmax']-reg['xmin'])
    def project(p):
        return [round((p['x']-reg['xmin'])*density),round((reg['zmax']-p['z'])*density)]
    playable = np.zeros((h,w),np.uint8)
    cv2.fillPoly(playable,[np.array([project(p) for p in border],np.int32)],1)
    # Preserve boundary walls and any documented points just across the border.
    margin = round(.2*density)*2+1
    playable = cv2.dilate(playable,cv2.getStructuringElement(cv2.MORPH_ELLIPSE,(margin,margin)))
    for p in data['points']:
        if p.get('position') and not p.get('outsideClientEnvelope'):
            cv2.circle(playable,project(p['position']),round(density),1,-1)
    occupied = (rgba[:,:,3]>0).astype(np.uint8)
    # Bridge subpixel seams, without joining detached pieces metres away.
    grown = cv2.dilate(occupied,cv2.getStructuringElement(cv2.MORPH_ELLIPSE,(5,5)))
    count,labels,stats,_ = cv2.connectedComponentsWithStats(grown)
    keep = np.zeros(count,bool)
    keep[np.unique(labels[(playable!=0) & (occupied!=0)])] = True
    keep[0] = True
    rejected = (~keep[labels]).astype(np.uint8)
    # Allow for slightly different anti-alias coverage in high-res tiles.
    rejected = cv2.dilate(rejected,np.ones((7,7),np.uint8))
    cv2.imwrite(str(work/(name+'-keep.png')),(1-rejected)*255)
    mask = occupied*(1-rejected)
    cv2.imwrite(str(work/(name+'-coverage.png')),mask*255)
    report[name] = {'rejectedComponents':int(np.sum(~keep)), 'removedPixels':int((occupied*rejected).sum()),
                    'retainedPixels':int(mask.sum()),'pixelBounds':cv2.boundingRect(mask)}
(work/'footprints.json').write_text(json.dumps(report,indent=2))
