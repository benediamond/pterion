#!/usr/bin/env python3
"""Line the sella turcica with its dura, and seat the pituitary in it.

Usage:  python3 tools/build_sella.py data      (after tools/build_seams.py; once per atlas)

The dataset's dura hangs across the sella as a V, some 2 mm thick, over a floor of bone that is flat. The bone of the
floor and of the dorsum came up inside the dura, the posterior clinoid processes stood right through it, and the gland,
which is as wide as the bony sella, came out through the dura in front, behind and below.

1.  The outer face of the dura is laid on the bone, GAP off it, over the sella and the dorsum.
2.  In the sella the inner face follows it at THICK. The dura of the sella's floor is thinner still in life, about
    0.17 mm (13 cadavers: Acta Neurochir 2005, doi 10.1007/s00701-005-0513-7); this is as thin as the diaphragma is
    here. Under the rim, where the diaphragma is let in and the intercavernous sinuses run, the dura keeps its
    thickness. Over the dorsum the inner face is only raised, where the bone would else leave less than THICK.
3.  The gland is pressed in wherever it is not clear of the dura and the diaphragma, and the small vessels on it go along.

Needs numpy and scipy.
"""
import json
import os
import re
import sys

import numpy as np
from scipy import ndimage as ndi
from scipy.spatial import cKDTree

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import build_brain as BB  # noqa: E402
import build_layers as BL  # noqa: E402
import build_vessels as BV  # noqa: E402
import courses as C  # noqa: E402

BONE, GLAND, ROOF = 'FJ6485', 'FJ3848', 'DIAPHRAGMA'
WALLS = ('FJ5064-W', 'FJ5064-WL')
ON_GLAND = re.compile(r'portal vein of hypophysis|(superior|inferior) hypophyseal', re.I)
LO, HI = (-16.0, -15.0, 3.0), (16.0, 8.0, 34.0)      # mm: what is looked at
H = 0.2                       # mm: voxels
GAP = 0.1                     # mm from the bone to the dura
THICK = 0.5                   # mm of dura in the sella
CLEAR = 0.12                  # mm from the gland to the dura
AT = ((-8.5, 8.5), (-11.0, 3.0), (9.5, 26.0))        # x, y, z of the sella and the dorsum
FADE = 2.5                    # mm about that over which the work fades out
FOSSA = (14.0, 15.0)          # z: from here forward it is the sella, not the dorsum
RIM = (-3.6, -1.4)            # y: below the first the dura of the sella is thin, above the second as thick as it was
FINE = 0.8                    # mm: the longest edge of the dura's triangles there
STALK = (0.2, 1.4)            # y over which the gland becomes the infundibulum, which stays


def smooth(t):
    t = np.clip(t, 0, 1)
    return t * t * (3 - 2 * t)


def signed(m):
    """mm to the edge of the mask, more than 0 inside it."""
    return (ndi.distance_transform_edt(m) - ndi.distance_transform_edt(~m)) * H + np.where(m, -H / 2, H / 2)


def reached(free, seed, g):
    label, _ = ndi.label(free)
    k = label[tuple(((np.array(seed) - g.lo) / H).astype(int))]
    assert k, 'no room at %s' % (seed,)
    return label == k


def neighbours(n, f):
    e = np.unique(np.sort(np.concatenate([f[:, [0, 1]], f[:, [1, 2]], f[:, [2, 0]]]), 1), axis=0)
    i, j = np.concatenate([e[:, 0], e[:, 1]]), np.concatenate([e[:, 1], e[:, 0]])
    count = np.maximum(np.bincount(i, minlength=n), 1)
    return lambda x: BL.add(i, x[j], n) / (count[:, None] if x.ndim > 1 else count)


def normals(v, f):
    n = np.cross(v[f[:, 1]] - v[f[:, 0]], v[f[:, 2]] - v[f[:, 0]])
    return BL.unit(sum(BL.add(f[:, k], n, len(v)) for k in range(3)))


def main(data):
    meta, buf = BB.read_atlas(data)
    P = {m['id']: m for m in meta['parts']}
    if meta.get('sella'):
        sys.exit('The sella has its dura already.')
    if ROOF not in P:
        sys.exit('Run build_diaphragm.py first.')
    mesh = lambda i: BB.atlas_mesh(P[i], buf)
    g = BB.Grid(np.array(LO), np.array(HI), H)
    replace = {}

    # The space on the brain's side of the bone. It must not get into the air sinus under the sella.
    space = reached(~BL.filled([mesh(BONE)], g), (0, 3, 12), g)
    assert not space[tuple(((np.array((0, -12, 24)) - g.lo) / H).astype(int))], 'the sphenoid is open to the sella'
    off = BL.Field(ndi.gaussian_filter(signed(space), 0.3 / H), g)       # mm off the bone

    # ---- the dura
    v0, f0 = mesh(BV.SAC)
    weight = lambda p: np.prod([smooth(1 - np.maximum(np.maximum(a - p[:, k], p[:, k] - b), 0) / FADE) for k, (a, b) in enumerate(AT)], 0)
    v, f = BL.finer(v0, f0, lambda v, f: weight(v)[f].max(1) > 0.05, FINE)
    assert len(v) < 65536
    welded, back = np.unique(np.round(v * 1e4).astype(np.int64), axis=0, return_inverse=True)
    back = back.reshape(-1)
    first = np.zeros(len(welded), int)
    first[back] = np.arange(len(v))
    p, t = v[first].copy(), back[f]
    w = weight(p)
    work = np.nonzero(w > 0)[0]
    outer = np.zeros(len(p), bool)
    outer[work] = (normals(p, t)[work] * off.slope(p[work], 0.4)).sum(1) < 0
    mean = neighbours(len(p), t)
    start = p.copy()
    for _ in range(40):
        q = p[work]
        d, up = off.at(q), off.slope(q, 0.3)
        fossa = smooth((q[:, 2] - FOSSA[0]) / (FOSSA[1] - FOSSA[0]))
        deep = fossa * smooth((RIM[1] - q[:, 1]) / (RIM[1] - RIM[0]))
        least = GAP + THICK
        want = np.where(outer[work],
                        np.where(d < GAP, GAP, d + fossa * (GAP - d)),
                        np.where(d < least, least, d + deep * (least - d)))
        step = np.zeros_like(p)
        step[work] = (0.5 * w[work] * (want - d))[:, None] * up
        p += step
        # keep the triangles even: along the surface only
        n = normals(p, t)
        u = mean(p) - p
        u -= (u * n).sum(1)[:, None] * n
        p[work] += 0.3 * (w[work, None]) * u[work]
    print('  dura: %d points more, moved by up to %.1f mm' % (len(v) - len(v0), np.linalg.norm(p - start, axis=1).max()))
    new = p[back]
    replace[BV.SAC] = new, f
    tints = {m['id']: buf[m['tint']:m['tint'] + m['vCount']] for m in meta['parts'] if 'tint' in m}
    if BV.SAC in tints:                       # the band of a sinus: from the points about it
        d, i = cKDTree(v0).query(v[len(v0):], 3)
        old = np.frombuffer(tints[BV.SAC], np.uint8).astype(float)
        more = (old[i] / (d + 1e-3)).sum(1) / (1 / (d + 1e-3)).sum(1)
        tints[BV.SAC] = tints[BV.SAC] + np.round(more).astype(np.uint8).tobytes()

    # ---- the diaphragma: out of the posterior clinoids, now under the dura there
    v, f = mesh(ROOF)
    d = off.at(v)
    v = v + (np.maximum(GAP + 0.05 - d, 0) * (d < GAP + 0.05))[:, None] * off.slope(v, 0.3)
    replace[ROOF] = v, f

    # ---- the gland
    solid = BL.filled([replace[BV.SAC], replace[ROOF]] + [mesh(i) for i in WALLS], g) | ~space
    v, f = mesh(GLAND)
    body = lambda q: 1 - smooth((q[:, 1] - STALK[0]) / (STALK[1] - STALK[0]))
    room = BL.Field(ndi.gaussian_filter(signed(~solid), 0.15 / H), g)
    mean = neighbours(len(v), f)
    p = v.copy()
    for k in range(60):
        need = np.maximum(CLEAR - room.at(p), 0) * body(p)
        p = p + 0.5 * need[:, None] * room.slope(p, 0.3)
        if k < 45:
            u = p - v
            p = v + u + 0.4 * (mean(u) - u) * body(v)[:, None]
    went = p - v
    replace[GLAND] = p, f
    trunk = v[:, 1] < STALK[0]
    print('  gland: moved by up to %.1f mm; now %.1f wide, %.1f from front to back, %.1f high' % (
        np.linalg.norm(went, axis=1).max(), *(np.ptp(p[trunk][:, k]) for k in (0, 2, 1))))

    # ---- the vessels on it
    tree = cKDTree(v)

    def along(q):
        d, i = tree.query(q, 12)
        k = np.exp(-(d / 0.8) ** 2) + 1e-9
        return (went[i] * k[..., None]).sum(1) / k.sum(1)[:, None] * smooth((3.0 - d[:, 0]) / 2)[:, None]

    for m in meta['parts']:
        if m['kind'] not in ('artery', 'vein') or not ON_GLAND.search(m['name']):
            continue
        x, y = mesh(m['id'])
        tube = C.Tube(m, m['name'], x, y)
        c = tube.c
        u = along(c)
        if m.get('mirrorName'):               # one course for both sides
            u = (u + along(c * [-1, 1, 1]) * [-1, 1, 1]) / 2
        tube.new = c + u
        wall = tube.bent()
        if wall is not None:
            replace[m['id']] = wall, tube.f
            print('  %s: moved by up to %.1f mm' % (m['name'], np.linalg.norm(u, axis=1).max()))

    meta['sella'] = 1
    for i in replace:
        assert i not in tints or len(tints[i]) == len(replace[i][0]), i
    BB.write_atlas(data, meta, buf, replace)
    with open(os.path.join(data, 'atlas.bin'), 'ab') as h:
        at = h.seek(0, 2)
        for m in meta['parts']:
            if m['id'] in tints:
                m['tint'] = at
                at += h.write(bytes(tints[m['id']]))
    with open(os.path.join(data, 'atlas.json'), 'w') as h:
        json.dump(meta, h, separators=(',', ':'))
    print('sella: atlas %.1f MB' % (at / 1e6))


if __name__ == '__main__':
    main(sys.argv[1] if len(sys.argv) > 1 else 'data')
