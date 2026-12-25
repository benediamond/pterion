#!/usr/bin/env python3
"""Make the optic nerves, the chiasm and the optic tracts one body.

Usage:  python3 tools/build_optic.py data      (after tools/build_sella.py; once per atlas)

In the dataset they are six closed pieces that do not meet: a gap ran down the middle of the chiasm, and the nerves and
tracts were cut off square, with a step, where they came to it. Their courses and sizes are kept. The six are joined in
a volume, the gaps between them closed and the steps evened out, and the one smooth surface that comes of it is divided
again into the parts it had, each closed, along cuts they share. So nothing shows where one ends and the next begins, and
each still has its name. Away from the chiasm the surface is where it was.

Needs numpy, scipy, pyfqmr and manifold3d.
"""
import json
import os
import sys

import numpy as np
from scipy import ndimage as ndi

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import build_brain as BB  # noqa: E402
import build_layers as BL  # noqa: E402

NERVE, HALF, TRACT = '%s optic nerve', '%s half of optic chiasm', '%s optic tract'
H = 0.25                 # mm: voxels
CLOSE = 2.4              # mm: a gap narrower than twice this is filled at the chiasm
EVEN = 0.9               # mm: how far the surface is evened out there,
LIGHT = 0.3              # and elsewhere
NEAR = (3.0, 9.0)        # mm from the chiasm: up to where all of that is done, and from where on none
ROUND = 0.125            # mm: a volume counts the voxels a surface goes through, and so is that much too wide
FACES = 26000            # triangles of the whole
MIDDLE = -0.1            # x of the cut between the halves


def smooth(t):
    t = np.clip(t, 0, 1)
    return t * t * (3 - 2 * t)


def outside(m):
    """mm to the edge of the mask, less than 0 inside it."""
    return (ndi.distance_transform_edt(~m) - ndi.distance_transform_edt(m)) * H + np.where(m, H / 2, -H / 2)


def even(phi, s):
    return ndi.gaussian_filter(np.clip(phi, -4, 4), s / H)


def divided(body, point, normal):
    """The body on the side of the plane its normal points to, and on the other."""
    n = np.asarray(normal, float) / np.linalg.norm(normal)
    return body.split_by_plane(tuple(n), float(np.dot(n, point)))


def parted(body, planes):
    """Points and triangles of a closed piece. Those of its cut faces have points of their own, so that the light does
    not turn at the edge of a cut."""
    m = body.to_mesh()
    v, f = np.asarray(m.vert_properties, float)[:, :3], np.asarray(m.tri_verts).astype(np.int64)
    v, f = BB.weld(v, f)
    flat = np.zeros(len(f), bool)
    for point, normal in planes:
        n = np.asarray(normal, float) / np.linalg.norm(normal)
        flat |= (np.abs((v[f] - point) @ n) < 1e-3).all(1)
    used, at = np.unique(f[flat], return_inverse=True)
    f[flat] = at.reshape(-1, 3) + len(v)
    v = np.concatenate([v, v[used]])
    used, at = np.unique(f, return_inverse=True)
    return v[used], at.reshape(-1, 3)


def main(data):
    import manifold3d as M
    import pyfqmr
    meta, buf = BB.read_atlas(data)
    if meta.get('optic'):
        sys.exit('The optic pathway is one body already.')
    P = {m['name']: m for m in meta['parts'] if m['kind'] == 'nerve'}
    names = [k % s for s in ('Right', 'Left') for k in (NERVE, HALF, TRACT)]
    mesh = {n: BB.atlas_mesh(P[n], buf) for n in names}
    every = np.concatenate([v for v, _ in mesh.values()])
    g = BB.Grid(every.min(0) - 3, every.max(0) + 3, H)
    old = BL.filled(mesh.values(), g)
    chiasm = BL.filled([mesh[HALF % s] for s in ('Right', 'Left')], g)

    # ---- one body
    away = ndi.distance_transform_edt(~chiasm) * H
    w = 1 - smooth((away - NEAR[0]) / (NEAR[1] - NEAR[0]))
    phi = outside(old)
    grown = outside(phi < CLOSE)
    closed = grown + CLOSE
    phi = (1 - w) * (even(phi, LIGHT) + ROUND) + w * (even(np.minimum(phi, closed), EVEN) + ROUND - 0.12)
    label, n = ndi.label(phi < 0)
    size = np.bincount(label.ravel())[1:]
    phi[(label > 0) & (label != 1 + size.argmax())] = H
    v, f = BL.surface(phi, g)
    v, f = BB.weld(v, f)
    s = pyfqmr.Simplify()
    s.setMesh(v, f)
    s.simplify_mesh(target_count=FACES, aggressiveness=3, preserve_border=True, verbose=0)
    v, f, _ = s.getMesh()
    body = M.Manifold(M.Mesh(np.asarray(v, np.float32), np.asarray(f, np.uint32)))
    assert body.status() == M.Error.NoError and body.volume() > 0, body.status()
    assert len(body.decompose()) == 1, 'it is not in one piece'
    print('  one body: %.0f mm3, the six pieces had %.0f' % (body.volume(), old.sum() * H ** 3))

    # ---- and its parts
    replace = {}
    cut = [((MIDDLE, 0, 0), (1, 0, 0))]
    halves = dict(zip(('Left', 'Right'), divided(body, *cut[0])))
    for side, x in (('Right', -1), ('Left', 1)):
        def end(name):
            """The place where a nerve or a tract comes to the chiasm, and its direction from there."""
            q = mesh[name % side][0]
            d = np.linalg.norm(q[:, None] - mesh[HALF % side][0][None], axis=2).min(1)
            a, b = q[d < 1.2].mean(0), q[(d > 3) & (d < 7)].mean(0)
            return a, BL.unit((b - a)[None])[0]
        planes = list(cut)
        rest = halves[side]
        for name in (NERVE, TRACT):
            at, way = end(name)
            far, rest = divided(rest, at, way)
            pieces = sorted(far.decompose(), key=lambda p: -p.volume())
            for p in pieces[1:]:                      # the plane met something else further off
                rest += p
            replace[P[name % side]['id']] = parted(pieces[0], [(at, way)])
            planes.append((at, way))
            print('  %s: from %s' % (name % side, at.round(1)))
        assert len(rest.decompose()) == 1
        replace[P[HALF % side]['id']] = parted(rest, planes)
    print('  points:', {n: len(replace[P[n]['id']][0]) for n in names})

    meta['optic'] = 1
    tints = {m['id']: buf[m['tint']:m['tint'] + m['vCount']] for m in meta['parts'] if 'tint' in m}
    BB.write_atlas(data, meta, buf, replace)
    with open(os.path.join(data, 'atlas.bin'), 'ab') as h:
        at = h.seek(0, 2)
        for m in meta['parts']:
            if m['id'] in tints:
                m['tint'] = at
                at += h.write(tints[m['id']])
    with open(os.path.join(data, 'atlas.json'), 'w') as h:
        json.dump(meta, h, separators=(',', ':'))
    print('optic pathway: atlas %.1f MB' % (at / 1e6))


if __name__ == '__main__':
    main(sys.argv[1] if len(sys.argv) > 1 else 'data')
