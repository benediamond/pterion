import * as THREE from 'three';
import { VOXEL, sendCells } from './carve.js';
import { MeshBVH } from './bvh.js';
import { columnIndex, interiorCrossings } from './grid-columns.js';

// Which cells of the grid are brain, and which part of it, for the aspirator and the burr.
//
// The brain's parts meet one another (tools/build_brain.py), so together they are one solid. A
// cell is brain if its centre is inside one of them, worked out a column at a time as in
// BoneGrid. Three things use it: the walls of a cavity are drawn from it (the texture below), the
// log and the harm done say how much of which part a stroke took, and a piece of brain that has
// been cut free of the rest comes away, as loose bone does.

/** A cell counts as taken from this value up, as in BoneGrid. */
const CUT = 64;
/** A piece this many cells or more (about 360 cm3) is the brain, not a piece cut out of it. */
const LIMIT = 700000;
const SEED = 255, HALO = 254, MAX_PIECES = 200;
/** A piece of drawn brain with this many cells or more (about 1 cm3) is not a scrap (see scraps). */
const SCRAP_LIMIT = 2000;
// The lobes of the two hemispheres. Where these parts meet one another, or the cerebellum or the
// brainstem, across a fissure they only touch (see `apart`).
const LOBES = new Set(['Frontal lobe', 'Parietal lobe', 'Temporal lobe', 'Occipital lobe', 'Limbic lobe and insula']);
const sideOf = (name) => (/^left /i.test(name) ? 'L' : /^right /i.test(name) ? 'R' : '');

/**
 * Whether two parts of the brain only touch, with a fissure between them, so that neither holds the
 * other: the hemispheres across the midline, the frontal lobe and the postcentral gyrus against the
 * temporal lobe across the Sylvian fissure, and the cerebellum and brainstem against the lobes over them.
 * What really joins them (white matter, corpus callosum, insula, peduncles) are parts of their own.
 */
function apart(p, q) {
  const a = LOBES.has(p.group), b = LOBES.has(q.group);
  if (!a && !b) return false;
  if (a && b) {
    const l = sideOf(p.name), r = sideOf(q.name);
    if (l && r && l !== r) return true;
    const over = (u) => u.group === 'Frontal lobe' || /postcentral gyrus/i.test(u.name);
    return (over(p) && q.group === 'Temporal lobe') || (over(q) && p.group === 'Temporal lobe');
  }
  const other = a ? q : p;
  return other.group === 'Cerebellum' || other.group === 'Brainstem';
}

/** 1 for the gyri over the Sylvian fissure, 2 for those under it, 3 for white matter, else 0 (see `leak`). */
const bank = (p) => (p.group === 'Frontal lobe' || /postcentral gyrus/i.test(p.name) ? 1 : p.group === 'Temporal lobe' ? 2 : /cerebral white matter/i.test(p.name) ? 3 : 0);

/** How pale each tissue's cut face is (see brainWallUniforms in carve.js). */
const TONE = { nucleus: 0, grey: 0.4, limbic: 0.55, white: 1 };
const TILE = 8;

export class BrainGrid {
  /** @param vol the volume brain taken away is kept in; @param parts every brain part, displayed or not */
  constructor(vol, parts) {
    this.vol = vol;
    const { nx, ny, nz } = vol, n = nx * ny * nz;
    this.parts = parts.slice(0, 250);
    this.columns = columnIndex(this.parts, vol, VOXEL);
    this.crossings = [];
    this.tone = this.parts.map((p) => Math.round(255 * (TONE[p.matKey] ?? 0.4)));
    this.n1 = this.parts.length + 1;
    this.apart = new Uint8Array(this.n1 * this.n1); // by owner of one cell * n1 + owner of the next
    this.parts.forEach((p, i) => this.parts.forEach((q, j) => { if (apart(p, q)) this.apart[(i + 1) * this.n1 + j + 1] = 1; }));
    this.bank = new Uint8Array([0, ...this.parts.map(bank)]);
    this.owner = new Uint8Array(n);                // 0 = not brain, else index into parts + 1
    this.filled = new Uint8Array(ny * nz);         // columns worked out so far
    this.mark = new Uint8Array(n);
    this.queue = new Int32Array(LIMIT + 8);
    this.texture = new THREE.Data3DTexture(new Uint8Array(2 * n), nx, ny, nz);
    this.texture.format = THREE.RGFormat;
    this.texture.type = THREE.UnsignedByteType;
    this.texture.minFilter = this.texture.magFilter = THREE.LinearFilter;
    this.texture.unpackAlignment = 1;
    this.texture.needsUpdate = true;
    this.txN = Math.ceil(nx / TILE); this.tyN = Math.ceil(ny / TILE);
    this.tileDone = new Uint8Array(this.txN * this.tyN * Math.ceil(nz / TILE));
  }

  /** Whether two parts only touch, with a fissure between them. */
  areApart(p, q) {
    this.number ||= new Map(this.parts.map((r, i) => [r, i + 1]));
    return !!this.apart[(this.number.get(p) || 0) * this.n1 + (this.number.get(q) || 0)];
  }

  /** Where a line along x enters and leaves a part, in pairs; empty if that cannot be told. */
  inside(p, ox, y, z) {
    return interiorCrossings(p.bvh, ox, y, z, this.crossings);
  }

  /** Prepare a column, or just its displayed x span. Only full columns satisfy tool queries. */
  column(key, x0 = 1, x1 = this.vol.nx - 2) {
    if (this.filled[key]) return;
    const v = this.vol, y = key % v.ny, z = (key / v.ny) | 0;
    this.filled[key] = x0 === 1 && x1 === v.nx - 2 ? 1 : 0;
    if (y < 1 || z < 1 || y > v.ny - 2 || z > v.nz - 2) return; // the outer layer stays empty
    const row = y * v.nx + z * v.nx * v.ny, ox = v.min.x - 1;
    const cy = v.min.y + (y + 0.5) * VOXEL, cz = v.min.z + (z + 0.5) * VOXEL;
    const cx0 = v.min.x + (x0 + 0.5) * VOXEL, cx1 = v.min.x + (x1 + 0.5) * VOXEL;
    for (const b of this.columns(y, z)) {
      const p = this.parts[b], g = p.mesh.geometry, bb = g.boundingBox;
      if (cx1 < bb.min.x - 0.1 || cx0 > bb.max.x + 0.1) continue;
      if (cy < bb.min.y - 0.1 || cy > bb.max.y + 0.1 || cz < bb.min.z - 0.1 || cz > bb.max.z + 0.1) continue;
      if (!p.bvh) p.bvh = new MeshBVH(g.attributes.position.array, g.index.array);
      const ts = this.inside(p, ox, cy, cz);
      for (let k = 0; k < ts.length; k += 2) {
        const f0 = (ox + ts[k] - v.min.x) / VOXEL - 0.5, f1 = (ox + ts[k + 1] - v.min.x) / VOXEL - 0.5;
        const i0 = Math.max(x0, Math.ceil(f0)), i1 = Math.min(x1, Math.floor(f1));
        for (let i = i0; i <= i1; i++) if (!this.owner[row + i]) this.owner[row + i] = b + 1;
      }
    }
  }

  /** The part a cell is in, or null. */
  partAt(i) {
    this.column((i / this.vol.nx) | 0);
    const o = this.owner[i];
    return o ? this.parts[o - 1] : null;
  }

  /** Whether a point is in brain that is still there. */
  brainAt(p) {
    const v = this.vol;
    const x = Math.floor((p.x - v.min.x) / VOXEL), y = Math.floor((p.y - v.min.y) / VOXEL), z = Math.floor((p.z - v.min.z) / VOXEL);
    if (x < 1 || y < 1 || z < 1 || x > v.nx - 2 || y > v.ny - 2 || z > v.nz - 2) return false;
    const i = x + y * v.nx + z * v.nx * v.ny;
    return !!this.partAt(i) && v.data[i] <= 127;
  }

  /** Prepare displayed cells between yields; false cancels without invalidating completed work. */
  async prepare(renderer, box, yieldFn) {
    const v = this.vol, axes = ['x', 'y', 'z'];
    const lo = axes.map(a => Math.max(1, box[`${a}0`] - 3));
    const hi = axes.map(a => Math.min(v[`n${a}`] - 2, box[`${a}1`] + 3));
    if (lo.some((n, i) => n > hi[i])) return true;
    const first = lo.map(n => Math.floor(n / TILE) * TILE);
    const last = hi.map(n => Math.floor(n / TILE) * TILE + TILE - 1);
    const bounds = new THREE.Box3(
      new THREE.Vector3(...axes.map((a, i) => v.min[a] + (Math.max(1, first[i]) + 0.5) * VOXEL - 0.1)),
      new THREE.Vector3(...axes.map((a, i) => v.min[a] + (Math.min(v[`n${a}`] - 2, last[i]) + 0.5) * VOXEL + 0.1)),
    );
    for (const p of this.parts) {
      const g = p.mesh.geometry;
      if (p.bvh || !bounds.intersectsBox(g.boundingBox)) continue;
      if (await yieldFn() === false) return false;
      p.bvh ||= new MeshBVH(g.attributes.position.array, g.index.array);
    }
    for (let z = first[2]; z <= last[2]; z += TILE) {
      if (await yieldFn() === false) return false;
      // Undo showSolid's three-cell padding so each call covers exactly one tile slab.
      this.showSolid(renderer, { ...box, z0: z + 3, z1: z + TILE - 4 });
    }
    return true;
  }

  /**
   * Fill the texture the walls are drawn from over a box of cells (and a margin), as far as it has
   * not been filled, and send what changed to the GPU.
   */
  showSolid(renderer, box) {
    const v = this.vol, { nx, ny, nz } = v, sl = nx * ny, to = this.texture.image.data;
    const pad = 3;
    const x0 = Math.max(1, box.x0 - pad), y0 = Math.max(1, box.y0 - pad), z0 = Math.max(1, box.z0 - pad);
    const x1 = Math.min(nx - 2, box.x1 + pad), y1 = Math.min(ny - 2, box.y1 + pad), z1 = Math.min(nz - 2, box.z1 + pad);
    if (x0 > x1 || y0 > y1 || z0 > z1) return;
    let dx0 = nx, dy0 = ny, dz0 = nz, dx1 = -1, dy1 = -1, dz1 = -1;
    const tsl = this.txN * this.tyN;
    for (let tz = (z0 / TILE) | 0; tz <= ((z1 / TILE) | 0); tz++) {
      for (let ty = (y0 / TILE) | 0; ty <= ((y1 / TILE) | 0); ty++) {
        // Merge new x tiles into one span, so each y/z column is raycast once.
        // Prepared gaps already have the same first-part ownership.
        let ax = nx, bx = -1;
        for (let tx = (x0 / TILE) | 0; tx <= ((x1 / TILE) | 0); tx++) {
          const t = tx + ty * this.txN + tz * tsl;
          if (this.tileDone[t]) continue;
          this.tileDone[t] = 1;
          ax = Math.min(ax, Math.max(1, tx * TILE));
          bx = Math.max(bx, Math.min(nx - 2, tx * TILE + TILE - 1));
        }
        const ay = Math.max(1, ty * TILE), by = Math.min(ny - 2, ty * TILE + TILE - 1);
        const az = Math.max(1, tz * TILE), bz = Math.min(nz - 2, tz * TILE + TILE - 1);
        if (ax > bx || ay > by || az > bz) continue;
        for (let z = az; z <= bz; z++) {
          for (let y = ay; y <= by; y++) {
            this.column(y + z * ny, ax, bx);
            for (let x = ax, i = ax + y * nx + z * sl; x <= bx; x++, i++) {
              const o = this.owner[i];
              to[2 * i] = o ? 255 : 0;
              to[2 * i + 1] = o ? this.tone[o - 1] : 0;
            }
          }
        }
        if (ax < dx0) dx0 = ax; if (bx > dx1) dx1 = bx;
        if (ay < dy0) dy0 = ay; if (by > dy1) dy1 = by;
        if (az < dz0) dz0 = az; if (bz > dz1) dz1 = bz;
      }
    }
    if (dx1 < 0) return;
    sendCells(renderer, this.texture, { x0: dx0, y0: dy0, z0: dz0, x1: dx1, y1: dy1, z1: dz1 }, () => {
      const w = dx1 - dx0 + 1, sub = new Uint8Array(2 * w * (dy1 - dy0 + 1) * (dz1 - dz0 + 1));
      let o = 0;
      for (let z = dz0; z <= dz1; z++) {
        for (let y = dy0; y <= dy1; y++, o += 2 * w) {
          const i = dx0 + y * nx + z * sl;
          sub.set(to.subarray(2 * i, 2 * (i + w)), o);
        }
      }
      return sub;
    });
  }

  /**
   * The cells of brain still there within r of c, counted by part: what a ball there would take
   * (less those `barred`, as in CarveVolume.sphere). Returns a Map of part -> cells.
   */
  inBall(c, r, barred = null) {
    const v = this.vol, { nx, ny, nz } = v, sl = nx * ny, d = v.data, out = new Map();
    const lo = (q, m) => Math.max(1, Math.floor((q - r - m) / VOXEL));
    const x0 = lo(c.x, v.min.x), y0 = lo(c.y, v.min.y), z0 = lo(c.z, v.min.z);
    const x1 = Math.min(nx - 2, Math.ceil((c.x + r - v.min.x) / VOXEL)), y1 = Math.min(ny - 2, Math.ceil((c.y + r - v.min.y) / VOXEL));
    const z1 = Math.min(nz - 2, Math.ceil((c.z + r - v.min.z) / VOXEL));
    for (let z = z0; z <= z1; z++) {
      const dz = v.min.z + (z + 0.5) * VOXEL - c.z;
      for (let y = y0; y <= y1; y++) {
        const dy = v.min.y + (y + 0.5) * VOXEL - c.y;
        this.column(y + z * ny);
        for (let x = x0, i = x0 + y * nx + z * sl; x <= x1; x++, i++) {
          const o = this.owner[i];
          if (!o || d[i] > 127) continue;
          const dx = v.min.x + (x + 0.5) * VOXEL - c.x;
          if (dx * dx + dy * dy + dz * dz >= r * r || (barred && barred(c.x + dx, c.y + dy, c.z + dz))) continue;
          const p = this.parts[o - 1];
          out.set(p, (out.get(p) || 0) + 1);
        }
      }
    }
    return out;
  }

  /** Brain an operation has taken away so far, in cubic millimetres per part. */
  removed(op) {
    const out = {};
    if (!op || !op.box) return out;
    const v = this.vol, b = op.box, nx = v.nx, sl = nx * v.ny;
    const counts = new Uint32Array(this.parts.length + 1);
    let k = 0;
    for (let z = b.z0; z <= b.z1; z++) {
      for (let y = b.y0; y <= b.y1; y++) {
        this.column(y + z * v.ny);
        for (let x = b.x0, i = b.x0 + y * nx + z * sl; x <= b.x1; x++, i++, k++) {
          if (op.data[k] <= 127 && v.data[i] > 127) counts[this.owner[i]]++;
        }
      }
    }
    for (let j = 1; j < counts.length; j++) if (counts[j]) out[this.parts[j - 1].name] = Math.round(counts[j] * VOXEL ** 3);
    return out;
  }

  /**
   * In a few places the cortex of one bank of the Sylvian fissure is missing, and its white matter lies bare against the
   * gyrus of the other bank. That is the fissure too: whether white matter `i` and gyrus `j` touch so, which shows
   * by a gyrus of the first bank within 4 mm of the white matter.
   */
  leak(i, j) {
    const b = this.bank, own = this.owner, nx = this.vol.nx, sl = nx * this.vol.ny;
    let g = b[own[j]];
    if (b[own[i]] !== 3) { const k = i; i = j; j = k; g = b[own[j]]; }
    if (b[own[i]] !== 3 || (g !== 1 && g !== 2)) return false;
    for (const s of [1, -1, nx, -nx, sl, -sl]) for (let k = 1; k <= 5; k++) if (b[own[i + k * s]] === 3 - g) return true;
    return false;
  }

  /**
   * Pieces of brain the operation in progress has cut loose from the rest, as in BoneGrid: each is
   * { cells, box, volume, parts }, `parts` being how many cells of which part of the brain are in it. Nothing bridges a gap here: brain is joined to brain only where it touches,
   * and not where two parts touch across a fissure (see `apart`).
   * With `least` (mm3) it is the pieces that hang by a shred: brain within a cell of what has been taken does not
   * count as holding, so a neck up to two cells across (1.6 mm) gives. Only pieces that large are looked for.
   */
  freePieces(op, least = 0) {
    if (!op || !op.box) return [];
    const v = this.vol, d = v.data, own = this.owner, mark = this.mark, queue = this.queue, filled = this.filled;
    const parted = this.apart, n1 = this.n1;
    const nx = v.nx, sl = nx * v.ny;
    const STEP = [1, -1, nx, -nx, sl, -sl];
    const thin = (j) => d[j + 1] > CUT || d[j - 1] > CUT || d[j + nx] > CUT || d[j - nx] > CUT || d[j + sl] > CUT || d[j - sl] > CUT;
    const isBrain = (j) => { const key = (j / nx) | 0; if (!filled[key]) this.column(key); return own[j] !== 0 && !(least && thin(j)); };

    const seeds = [];
    const b = op.box;
    let k = 0;
    for (let z = b.z0; z <= b.z1; z++) {
      for (let y = b.y0; y <= b.y1; y++) {
        let i = b.x0 + y * nx + z * sl;
        for (let x = b.x0; x <= b.x1; x++, i++, k++) {
          if (op.data[k] > CUT || d[i] <= CUT) continue; // not taken by this operation
          for (let s = 0; s < 6; s++) {
            const j = i + STEP[s];
            if (mark[j] === 0 && d[j] <= CUT && isBrain(j)) { mark[j] = SEED; seeds.push(j); }
            else if (least && d[j] <= CUT) {
              for (let q = 0; q < 6; q++) { const j2 = j + STEP[q]; if (mark[j2] === 0 && d[j2] <= CUT && isBrain(j2)) { mark[j2] = SEED; seeds.push(j2); } }
            }
          }
        }
      }
    }

    const pieces = [];
    let left = seeds.length, single = false;
    for (let si = 0; si < seeds.length && pieces.length < MAX_PIECES && !single; si++) {
      if (mark[seeds[si]] !== SEED) continue;
      const id = pieces.length + 1;
      let head = 0, tail = 0, anchored = false;
      mark[seeds[si]] = id; queue[tail++] = seeds[si]; left--;
      walk: while (head < tail) {
        if (id === 1 && left === 0) { single = true; break; }
        const i = queue[head++], from = own[i] * n1;
        for (let s = 0; s < 6; s++) {
          const j = i + STEP[s];
          if (d[j] > CUT || !isBrain(j) || parted[from + own[j]] || (own[i] !== own[j] && this.leak(i, j))) continue;
          const m = mark[j];
          if (m === id) continue;
          if (m === SEED) left--;
          else if (m !== 0) { anchored = true; break walk; }
          mark[j] = id; queue[tail++] = j;
          if (tail >= LIMIT) { anchored = true; break walk; }
        }
      }
      pieces.push({ id, cells: queue.slice(0, tail), anchored });
    }

    let free = [];
    if (!single) {
      free = pieces.filter((p) => !p.anchored);
      if (free.length && free.length === pieces.length) {
        const biggest = free.reduce((a, p) => (p.cells.length > a.cells.length ? p : a));
        free = free.filter((p) => p !== biggest);
      }
    }
    if (least) {
      free = free.filter((p) => p.cells.length * VOXEL ** 3 >= least);
      // The outer cell of brain left out above goes with the piece.
      for (const p of free) {
        const more = [];
        for (const i of p.cells) for (let s = 0; s < 6; s++) { const j = i + STEP[s]; if (mark[j] === 0 && d[j] <= CUT && own[j] && !parted[own[i] * n1 + own[j]] && !(own[i] !== own[j] && this.leak(i, j))) { mark[j] = p.id; more.push(j); } }
        const all = new Int32Array(p.cells.length + more.length);
        all.set(p.cells); all.set(more, p.cells.length);
        p.cells = all;
      }
    }
    const out = free.map((p) => this.withMargin(p));
    for (const p of pieces) for (let q = 0; q < p.cells.length; q++) mark[p.cells[q]] = 0;
    for (const s of seeds) mark[s] = 0;
    for (const p of out) for (let q = 0; q < p.cells.length; q++) mark[p.cells[q]] = 0;
    return out;
  }

  /**
   * Scraps left hanging in the cavity: all of them, not only those beside the latest stroke, as in BoneGrid. freePieces misses two
   * sorts. Taking out a large piece leaves shreds of the neck it hung by. And brain is drawn down to 127 but counts as taken from CUT
   * up, so the aspirator leaves cells that are still drawn and yet hold nothing. Any small piece of drawn brain beside what was taken
   * that is joined to no more brain goes. Returns one piece, as freePieces does, or null.
   */
  scraps() {
    const v = this.vol, d = v.data, own = this.owner, mark = this.mark, queue = this.queue, filled = this.filled;
    const b = v.active && v.boundsBox();
    if (!b) return null;
    const nx = v.nx, sl = nx * v.ny, STEP = [1, -1, nx, -nx, sl, -sl];
    const isBrain = (j) => { const key = (j / nx) | 0; if (!filled[key]) this.column(key); return own[j] !== 0; };
    const x0 = Math.max(2, b.x0), y0 = Math.max(2, b.y0), z0 = Math.max(2, b.z0);
    const x1 = Math.min(nx - 3, b.x1), y1 = Math.min(v.ny - 3, b.y1), z1 = Math.min(v.nz - 3, b.z1);
    const cells = [], seen = [];
    for (let z = z0; z <= z1; z++) {
      for (let y = y0; y <= y1; y++) {
        for (let x = x0, i = x0 + y * nx + z * sl; x <= x1; x++, i++) {
          if (d[i] > 127 || mark[i] !== 0 || !STEP.some((s) => d[i + s] > 127) || !isBrain(i)) continue;
          // mark: 1 = in the piece being walked, 2 = known to be held, 3 = going
          let head = 0, tail = 0, held = false;
          mark[i] = 1; queue[tail++] = i;
          walk: while (head < tail) {
            const a = queue[head++];
            for (const s of STEP) {
              const j = a + s;
              if (d[j] > 127 || mark[j] === 1 || !isBrain(j)) continue;
              if (own[a] !== own[j] && (this.apart[own[a] * this.n1 + own[j]] || this.leak(a, j))) continue;
              if (mark[j] === 2 || tail >= SCRAP_LIMIT) { held = true; break walk; }
              mark[j] = 1; queue[tail++] = j;
            }
          }
          for (let q = 0; q < tail; q++) { mark[queue[q]] = held ? 2 : 3; seen.push(queue[q]); if (!held) cells.push(queue[q]); }
        }
      }
    }
    for (const i of seen) mark[i] = 0;
    if (!cells.length) return null;
    for (const i of cells) mark[i] = 3;
    const out = this.withMargin({ cells }, 127); // not the half-taken face of the wall beside them
    for (const i of out.cells) mark[i] = 0;
    return out;
  }

  /** A loose piece's cells plus the cells within two of them that are not brain staying behind: brain is taken from `cut` up. */
  withMargin(piece, cut = CUT) {
    const v = this.vol, d = v.data, own = this.owner, mark = this.mark;
    const { nx, ny, nz } = v, sl = nx * ny;
    const cells = Array.from(piece.cells);
    let x0 = nx, y0 = ny, z0 = nz, x1 = 0, y1 = 0, z1 = 0;
    for (let q = 0, count = piece.cells.length; q < count; q++) {
      const i = piece.cells[q];
      const x = i % nx, y = ((i / nx) | 0) % ny, z = (i / sl) | 0;
      for (let dz = -2; dz <= 2; dz++) {
        const zz = z + dz;
        if (zz < 1 || zz > nz - 2) continue;
        for (let dy = -2; dy <= 2; dy++) {
          const yy = y + dy;
          if (yy < 1 || yy > ny - 2) continue;
          this.column(yy + zz * ny);
          for (let dx = -2; dx <= 2; dx++) {
            const xx = x + dx;
            if (xx < 1 || xx > nx - 2 || dx * dx + dy * dy + dz * dz > 6) continue;
            if (xx < x0) x0 = xx; if (xx > x1) x1 = xx;
            if (yy < y0) y0 = yy; if (yy > y1) y1 = yy;
            if (zz < z0) z0 = zz; if (zz > z1) z1 = zz;
            const j = xx + yy * nx + zz * sl;
            if (mark[j] !== 0) continue;
            if (own[j] !== 0 && d[j] <= cut) continue; // brain that stays
            mark[j] = HALO;
            cells.push(j);
          }
        }
      }
    }
    const counts = new Uint32Array(this.parts.length + 1), parts = new Map();
    for (const i of piece.cells) counts[own[i]]++;
    for (let k = 1; k < counts.length; k++) if (counts[k]) parts.set(this.parts[k - 1], counts[k]);
    return { cells, parts, box: { x0, y0, z0, x1, y1, z1 }, volume: Math.round(piece.cells.length * VOXEL ** 3) };
  }
}
