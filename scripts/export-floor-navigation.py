"""Cache triangulated walking surfaces for offline 2D capture from a local scene snapshot."""
import argparse
import hashlib
import json
import struct
from pathlib import Path

import numpy as np
import UnityPy

ROOT = Path(__file__).resolve().parents[1]
SCENES = dict(customs=4, shoreline=24, woods=42, interchange=66, labs=113,
              reserve=136, lighthouse=184, streets=212, ground_zero=508,
              factory=536, labyrinth=555, terminal=635, icebreaker=706)


def triangles(tree):
    if any(tree['m_Position'].values()) or tree['m_Rotation']['w'] != 1:
        raise ValueError('Navigation coordinates require a world transform')
    for tile in tree['m_NavMeshTiles']:
        raw = bytes(tile['m_MeshData'])
        magic, version, _, _, _, count, nv = struct.unpack_from('<4s6i', raw)
        if magic != b'VAND' or version != 16 or 72+12*nv+32*count > len(raw):
            raise ValueError('Unexpected navigation tile layout')
        if not count:
            continue
        vertices = np.frombuffer(raw, '<f4', nv*3, 72).reshape(-1, 3)
        faces = np.frombuffer(raw, 'u1', count*32, 72+12*nv).reshape(-1,32)
        indices = faces[:, :12].view('<u2')
        sizes = faces[:, 28]
        if sizes.min() < 3 or sizes.max() > 6:
            raise ValueError('Invalid convex face size')
        for i in range(1, int(sizes.max())-1):
            yield vertices[indices[sizes>i+1][:, [0, i, i+1]]]


def export(snapshot, output, keys):
    records = json.loads((snapshot/'client-snapshot.json').read_bytes())['files']
    hashes = {r['path']: r['sha256'] for r in records}
    output.mkdir(exist_ok=True, parents=True)
    for key in keys:
        name = f'EscapeFromTarkov_Data/sharedassets{SCENES[key]}.assets'
        file = snapshot/name
        with file.open('rb') as stream:
            if hashlib.file_digest(stream, 'sha256').hexdigest() != hashes[name]:
                raise ValueError(f'Snapshot mismatch for {key}')
        asset = next(iter(UnityPy.load(str(file)).files.values()))
        parts = []
        for obj in asset.objects.values():
            if obj.type.name == 'NavMeshData':
                parts.extend(triangles(obj.read_typetree()))
        faces = np.concatenate(parts)
        if not np.isfinite(faces).all():
            raise ValueError(f'Invalid geometry in {key}')
        np.save(output/(key+'.npy'),faces)
        print(key, len(faces), faces.min((0,1)).round(1), faces.max((0,1)).round(1), flush=True)


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--snapshot',type=Path,required=True)
    parser.add_argument('--output',type=Path,required=True)
    parser.add_argument('--maps',nargs='+',choices=list(SCENES),default=list(SCENES))
    args = parser.parse_args()
    export(args.snapshot, args.output, args.maps)
