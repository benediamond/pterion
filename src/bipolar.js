// What the bipolar does to the vessels: which part of the tree goes (vesseltree.js works that out),
// and the meshes with those parts left out.
//
// A place coagulated is kept as a mark, [part id, vertex of its mesh]. The marks in the order they were
// made are all there is to save, and to send with a run: the rest follows from them.
//
// The nerves are in the tree as well, from the brain outward, for the burr and the craniotome to cut those that
// lie over the skull. The bipolar does not close them.
//
// The vessels that run on the dura go with it where it is opened, and so does what lies distal to that.
// Such a place is marked [part id, vertex, 'cut'], and so is one where the burr went through a vessel or the
// aspirator tore it.

import * as THREE from 'three';
import { MeshBVH } from './bvh.js';
import { VesselTree } from './vesseltree.js';

// Where the tree starts: the arteries at the bottom of the neck, and the veins that leave it there.
const ROOT = /common carotid|vertebral artery, extracranial|internal jugular vein proper|external jugular|anterior jugular vein/i;
// Joined to others at both ends in life, so that what lies beyond may still be fed, or drained, the other way.
const FIRM = /communicating artery|\(A1\)|\(P1\)|basilar artery|vertebral artery|internal carotid|anastomotic vein|superficial middle cerebral vein|sinus|bulb of|jugular vein proper/i;
const CIRCLE = /^((left|right) )?(anterior|posterior) communicating artery$|\((A1|P1)\)|basilar artery/i;
// Labbé's vein drains back into the transverse sinus, though its front end meets the Sylvian veins.
const TO_SINUS = /vein \(of Labbe\)/i;
// It drains both ways: only the stretch that is coagulated goes, and nothing is lost for it.
const EITHER = /superficial middle cerebral vein/i;
// But not the small one that comes off it over the temporal lobe and ends in a fork, though the atlas gives it the same name:
// closed anywhere, it goes from there to its tips.
const FORKED = /^FJ5196\b/;
const BRAINSTEM = [0, -15, 0]; // the end of a nerve's trunk nearest here is where it starts
const INNER = /Circle of Willis|Internal carotid|cerebral|Vertebrobasilar|Ophthalmic|Dural|Cortical/;
// The arteries at the base of the brain: they never go with a piece of brain that comes away (goWith).
const AT_BASE = /internal carotid|basilar artery|vertebral artery|communicating artery|\((A1|M1|P1|P2)\)/i;
export const ON_DURA = /mening|superior tympanic artery|clivus branch|tentorial|sphenoparietal sinus/i;
// The arteries of the brain itself, which are never fed by one that runs in the dura, however near it lies.
const CEREBRAL = /^(Anterior|Middle|Posterior) cerebral artery$/;
// Nor does an artery of the cerebellum feed one of the brain, though they lie close under the tentorium.
const CEREBELLAR = /cerebellar artery/i;
const RESTS = 3;      // mm from the middle of a vessel to the dura it rests on, at most
const PROBE = 0.3;    // mm between the places looked at from one slice of a vessel on the dura to the next, for a cut between them
const STRETCH = 6;    // mm between two slices, at most, to look between them
const CRUMB = 4;      // mm: what is left of a vessel on a flap goes with it, if it is no longer than this
const REACH = 14;     // mm: the widest a tube is taken to be
const NOTHING = { at: [0, 0, 0], hit: -1, nearest: () => Infinity, anyHit: () => false, crossings: () => [], inBox() {} };

export class Coagulation {
  /** `parts` are the viewer's arteries, veins and nerves. */
  constructor(parts) {
    this.parts = parts;
    this.index = new Map(parts.map((p, k) => [p, k]));
    this.marks = [];
    this.tree = null;
    this.changed = null; // called after the vessels have lost or got back anything
  }
  get active() { return this.marks.length > 0; }

  /** Keep the original meshes once, shared by synchronous and background preparation. */
  descriptors() {
    this.whole ||= this.parts.map((p) => {
      const g = p.mesh.geometry;
      return { position: g.attributes.position, normal: g.attributes.normal, index: g.index, bvh: p.bvh || null };
    });
    // A large one with a zone is a branch all the same (the oculomotor nerve's, in the orbit).
    return this.parts.map((p, k) => ({
      kind: p.kind, group: p.group, system: INNER.test(p.group), rank: p.large && !p.zone ? 0 : FIRM.test(p.name) ? 1 : 2,
      root: p.kind === 'nerve' ? p.large && !p.zone && BRAINSTEM : ROOT.test(p.name), firm: FIRM.test(p.name), circle: CIRCLE.test(p.name), either: EITHER.test(p.name), outward: FORKED.test(p.id), toSinus: TO_SINUS.test(p.name),
      sinus: p.group === 'Dural venous sinuses', feeds: p.group === 'Cortical veins' || p.group === 'Deep cerebral veins', side: (/\b(left|right)\b/i.exec(p.name) || [''])[0].toLowerCase(),
      layer: p.kind !== 'artery' ? null : ON_DURA.test(p.name) ? 'dura' : CEREBRAL.test(p.group) ? 'brain' : CEREBELLAR.test(p.name) ? 'cerebellum' : null,
      pos: this.whole[k].position.array, idx: this.whole[k].index.array, thick: (i) => this.thick(k, i),
    }));
  }

  /** Synchronous fallback for a tool contact that needs the tree immediately. */
  ready() {
    this.tree ||= new VesselTree(this.descriptors());
    return this.tree;
  }

  /** Build the same tree off the main thread before a preview or tool needs it. */
  prepare() {
    if (this.tree) return Promise.resolve(this.tree);
    if (this.preparing) return this.preparing;
    let worker;
    this.preparing = new Promise((resolve, reject) => {
      const vessels = this.descriptors();
      worker = new Worker(new URL('./vesseltree-worker.js', import.meta.url), { type: 'module' });
      worker.onerror = (event) => { event.preventDefault(); reject(new Error(event.message || 'Vessel preparation failed')); };
      worker.onmessageerror = () => reject(new Error('Vessel preparation could not be received'));
      worker.onmessage = ({ data }) => {
        // A synchronous tool contact may have finished first and already changed the tree.
        if (!this.tree) {
          data.vessels.forEach((v, k) => { v.pos = vessels[k].pos; v.idx = vessels[k].idx; v.thick = vessels[k].thick; });
          this.tree = Object.setPrototypeOf(data, VesselTree.prototype);
        }
        resolve(this.tree);
      };
      // Transfer copies, never the live mesh buffers (many views share the whole atlas).
      const input = vessels.map(({ thick, ...v }) => ({ ...v, pos: v.pos.slice(), idx: v.idx.slice() }));
      worker.postMessage(input, input.flatMap((v) => [v.pos.buffer, v.idx.buffer]));
    }).finally(() => { worker?.terminate(); this.preparing = null; });
    return this.preparing;
  }

  /** From a vertex straight through the tube to the wall across from it, mm. 0 if there is none. */
  thick(k, i) {
    const w = this.whole[k], p = w.position.array, n = w.normal.array;
    w.bvh ||= new MeshBVH(p, w.index.array);
    const d = [-n[3 * i], -n[3 * i + 1], -n[3 * i + 2]];
    let best = Infinity;
    w.bvh.anyHit(p[3 * i] + 0.02 * d[0], p[3 * i + 1] + 0.02 * d[1], p[3 * i + 2] + 0.02 * d[2], ...d, REACH, (t) => {
      if (t > 0.05 && t < best) best = t;
      return false;
    });
    return best < REACH ? best : 0;
  }

  /** The vertex of a part's whole mesh nearest a point on it, from the triangle `tri` of the mesh as it is now. */
  vertexAt(part, tri, point) {
    const g = part.mesh.geometry, idx = g.index.array, pos = g.attributes.position.array;
    const most = this.whole[this.index.get(part)].position.count; // past that are the ends closed over by trim()
    let best = -1, near = Infinity;
    for (let c = 0; c < 3; c++) {
      const v = idx[3 * tri + c], d = Math.hypot(pos[3 * v] - point.x, pos[3 * v + 1] - point.y, pos[3 * v + 2] - point.z);
      if (v < most && d < near) { near = d; best = v; }
    }
    return best;
  }

  /**
   * Coagulate a part at a vertex. Returns null if nothing is left there, or what happened: `mark` and
   * `ids` (to undo it), the `width` of the vessel there in mm, how far `along` it that is (0 where it
   * begins, 1 at its end), and the `parts` that lost something.
   */
  close(part, vertex, mark = [part.id, vertex]) {
    const tree = this.ready(), k = this.index.get(part);
    if (k === undefined || !(vertex >= 0 && vertex < this.whole[k].position.count)) return null;
    const id = tree.sliceAt(k, vertex), ids = tree.coagulate(id, mark[2] === 'cut');
    if (!ids.length) return null;
    this.marks.push(mark);
    const parts = this.trim(ids);
    return { mark, ids, width: tree.widthAt(id), along: tree.nodes[id].along, parts };
  }

  /** How wide a vessel is at a vertex of it, mm. */
  widthAt(part, vertex) {
    const tree = this.ready();
    return tree.widthAt(tree.sliceAt(this.index.get(part), vertex));
  }

  /** Whether what is at a vertex of a part's whole mesh is gone. */
  lost(part, vertex) {
    if (!this.tree) return false;
    const v = this.tree.vessels[this.index.get(part)];
    return !!this.tree.gone[this.tree.node[v.at[vertex]]];
  }

  /** The slices of those parts that `pick` picks, nearest the root first: [{ id, part, vertex, c: its middle }]. */
  outer(pick) {
    const tree = this.ready();
    return tree.nodes.filter((s) => pick(this.parts[s.vessel])).sort((a, b) => a.d - b.d).map((s) => {
      const v = tree.vessels[s.vessel];
      return { id: s.id, part: this.parts[s.vessel], vertex: v.vert[s.points[0] - v.first], c: s.c };
    });
  }
  goneAt(s) { return !!this.tree.gone[s.id]; }

  /** Where each slice of a vessel of the dura rests on it: [{ id, at }], the slices nearest the root first. */
  onDura(nearest) {
    if (this.resting) return this.resting;
    const tree = this.ready();
    this.resting = tree.nodes.filter((s) => ON_DURA.test(this.parts[s.vessel].name))
      .map((s) => ({ id: s.id, d: s.d, at: nearest(s.c, RESTS) })).filter((s) => s.at).sort((a, b) => a.d - b.d);
    const at = new Map(this.resting.map((s) => [s.id, s.at]));
    for (const s of this.resting) {
      const { parent, vessel } = tree.nodes[s.id];
      if (parent >= 0 && tree.nodes[parent].vessel === vessel && at.has(parent)) { s.before = parent; s.from = at.get(parent); }
    }
    return this.resting;
  }
  /**
   * Whether the dura is open under a slice (one of onDura), or between it and the one before it: slices can lie
   * further apart than the knife's slit is wide.
   */
  bared({ at, before, from }, open) {
    if (open(at)) return true;
    if (before === undefined || this.tree.gone[before]) return false;
    const d = at.map((v, k) => v - from[k]), len = Math.hypot(...d);
    if (len > STRETCH) return false;
    for (let t = PROBE; t < len; t += PROBE) if (open(from.map((v, k) => v + d[k] * t / len))) return true;
    return false;
  }
  /**
   * The dura has been cut: what ran on it there is cut through, and goes with all distal to it. `nearest(c, reach)` is the point of the
   * dura nearest c, or null; `open([x, y, z])` whether the dura is open there. Returns null if nothing
   * went, or { marks, ids, parts }.
   */
  cutWith(nearest, open) {
    const { tree } = this.onDura(nearest) && this, marks = [], ids = [];
    for (const rest of this.resting) {
      const { id } = rest;
      if (tree.gone[id] || !this.bared(rest, open)) continue;
      const s = tree.nodes[id], v = tree.vessels[s.vessel];
      marks.push([this.parts[s.vessel].id, v.vert[s.points[0] - v.first], 'cut']);
      ids.push(...tree.coagulate(id, true));
    }
    if (!ids.length) return null;
    this.marks.push(...marks);
    return { marks, ids, parts: this.trim(ids) };
  }

  /**
   * A flap of dura has been folded back: what runs on it goes out of sight with it, whole. Nothing is cut, so
   * what is distal to the flap stays. As cutWith.
   */
  foldWith(nearest, open) {
    const { tree } = this.onDura(nearest) && this, { nodes, gone } = tree, ids = [], touched = new Set();
    for (const rest of this.resting) {
      if (gone[rest.id] || !this.bared(rest, open)) continue;
      ids.push(rest.id);
      touched.add(nodes[rest.id].vessel);
    }
    if (!ids.length) return null;
    for (const id of ids) gone[id] = 1;
    // A bit of a vessel that is left between those, joined to nothing that stays, goes with them.
    const seen = new Uint8Array(nodes.length);
    for (const s of nodes) {
      if (seen[s.id] || gone[s.id] || !touched.has(s.vessel)) continue;
      const bit = [s.id], lo = [...s.c], hi = [...s.c];
      let held = false;
      seen[s.id] = 1;
      for (let k = 0; k < bit.length; k++) {
        const a = nodes[bit[k]];
        for (let c = 0; c < 3; c++) { lo[c] = Math.min(lo[c], a.c[c]); hi[c] = Math.max(hi[c], a.c[c]); }
        for (const b of a.beside) {
          if (seen[b] || gone[b]) continue;
          if (nodes[b].vessel !== s.vessel) { held = true; continue; }
          seen[b] = 1;
          bit.push(b);
        }
      }
      if (held || Math.hypot(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]) > CRUMB) continue;
      for (const id of bit) { gone[id] = 1; ids.push(id); }
    }
    const marks = ids.map((id) => {
      const s = nodes[id], v = tree.vessels[s.vessel];
      return [this.parts[s.vessel].id, v.vert[s.points[0] - v.first], 'fold'];
    });
    this.marks.push(...marks);
    return { marks, ids, parts: this.trim(ids) };
  }

  /**
   * Something the vessels lie on goes: `on(at)` says whether a point is on it. A vessel goes with it from where
   * everything distal is on it too; one that runs on to somewhere else stays. As cutWith.
   */
  goWith(on) {
    const tree = this.ready(), { nodes, gone, vessels } = tree, all = new Uint8Array(nodes.length), marks = [], ids = [];
    const runs = (s) => this.parts[s.vessel].kind !== 'nerve' && !vessels[s.vessel].either && !vessels[s.vessel].sinus && !ON_DURA.test(this.parts[s.vessel].name) && !/ophthalmic/i.test(this.parts[s.vessel].name) && !AT_BASE.test(this.parts[s.vessel].name);
    const order = nodes.slice().sort((a, b) => b.d - a.d);
    for (const s of order) all[s.id] = runs(s) && (gone[s.id] || on(s.c)) && s.kids.every((k) => all[k]) ? 1 : 0;
    for (const s of order.reverse()) {
      if (!all[s.id] || gone[s.id] || (s.parent >= 0 && all[s.parent] && !gone[s.parent])) continue;
      const v = vessels[s.vessel], went = tree.coagulate(s.id, true);
      if (!went.length) continue;
      marks.push([this.parts[s.vessel].id, v.vert[s.points[0] - v.first], 'cut']);
      ids.push(...went);
    }
    if (!ids.length) return null;
    this.marks.push(...marks);
    return { marks, ids, parts: this.trim(ids) };
  }

  /** Take back marks and the slices they cost. */
  reopen(marks, ids) {
    this.marks = this.marks.filter((m) => !marks.includes(m));
    this.tree.restore(ids);
    this.trim(ids);
  }
  /** Every vessel whole again. */
  clear() {
    if (!this.active) return;
    this.marks = [];
    const gone = [];
    this.tree.gone.forEach((v, id) => { if (v) gone.push(id); });
    this.reopen([], gone);
  }
  /** Make marks again, in order. Those that mean nothing here are passed over. */
  apply(marks) {
    if (!Array.isArray(marks)) return;
    const byId = new Map(this.parts.map((p) => [p.id, p])), changed = [];
    for (const m of marks.slice(0, 4000)) {
      if (!Array.isArray(m) || !byId.has(m[0]) || !Number.isInteger(m[1])) continue;
      const part = byId.get(m[0]);
      if (m[2] === 'fold') this.fold(part, m, changed);
      else {
        // Replay the tree in order, but rebuild each affected mesh only once at the end.
        // Unlike an interactive close, replay needs neither a calibre measurement nor a
        // redraw for every mark (one vessel can have many marks in the same recording).
        const tree = this.ready(), k = this.index.get(part);
        if (!(m[1] >= 0 && m[1] < this.whole[k].position.count)) continue;
        const ids = tree.coagulate(tree.sliceAt(k, m[1]), m[2] === 'cut');
        if (ids.length) { this.marks.push(m); changed.push(...ids); }
      }
    }
    if (changed.length) this.trim(changed);
  }
  /** Take the one slice at a mark that foldWith made, and add it to `ids`. The meshes are left to the caller (trim). */
  fold(part, mark, ids) {
    const tree = this.ready(), k = this.index.get(part);
    if (!(mark[1] >= 0 && mark[1] < this.whole[k].position.count)) return;
    const id = tree.sliceAt(k, mark[1]);
    if (tree.gone[id]) return;
    tree.gone[id] = 1;
    this.marks.push(mark);
    ids.push(id);
  }

  /** Bring the meshes of the vessels these slices belong to in line with what is gone. Returns their parts. */
  trim(ids) {
    const { tree } = this, ks = [...new Set(ids.map((id) => tree.nodes[id].vessel))];
    for (const k of ks) this.redraw(k);
    if (this.changed) this.changed();
    return ks.map((k) => this.parts[k]);
  }

  redraw(k) {
    const { tree } = this, part = this.parts[k], whole = this.whole[k], g = part.mesh.geometry;
    const idx = whole.index.array, at = tree.vessels[k].at, gone = (v) => tree.gone[tree.node[at[v]]];
    const kept = [];
    for (let t = 0; t < idx.length; t += 3) if (!gone(idx[t]) && !gone(idx[t + 1]) && !gone(idx[t + 2])) kept.push(idx[t], idx[t + 1], idx[t + 2]);
    g.dispose();
    part.bvh = null;
    part.gone = !kept.length;
    if (kept.length === idx.length) {
      g.setAttribute('position', whole.position);
      g.setAttribute('normal', whole.normal);
      g.setIndex(whole.index);
      return;
    }
    if (part.gone) part.bvh = NOTHING;
    // Close the open ends over, drawn out to a blunt tip.
    const p = whole.position.array, tips = [], open = new Map(); // welded point -> [next welded point, vertex, next vertex, the third vertex]
    const edges = new Set(), n = tree.n;
    for (let t = 0; t < kept.length; t += 3) for (let c = 0; c < 3; c++) edges.add(at[kept[t + c]] * n + at[kept[t + (c + 1) % 3]]);
    for (let t = 0; t < kept.length; t += 3) {
      for (let c = 0; c < 3; c++) {
        const a = kept[t + c], b = kept[t + (c + 1) % 3];
        if (!edges.has(at[b] * n + at[a])) open.set(at[a], [at[b], a, b, kept[t + (c + 2) % 3]]);
      }
    }
    const count = whole.position.count, closed = [];
    while (open.size) {
      const first = open.keys().next().value, ring = [];
      for (let q = first; open.has(q);) { const e = open.get(q); open.delete(q); ring.push(e); q = e[0]; }
      const mid = new THREE.Vector3(), back = new THREE.Vector3(), v = new THREE.Vector3();
      for (const [, a, , c] of ring) { mid.add(v.fromArray(p, 3 * a)); back.add(v.fromArray(p, 3 * c)); }
      mid.multiplyScalar(1 / ring.length);
      back.multiplyScalar(1 / ring.length);
      let r = 0;
      for (const [, a] of ring) r += v.fromArray(p, 3 * a).distanceTo(mid) / ring.length;
      const out = mid.clone().sub(back);
      if (out.lengthSq() > 1e-6) mid.addScaledVector(out.normalize(), 0.7 * r);
      const tip = count + tips.length / 3;
      tips.push(mid.x, mid.y, mid.z);
      for (const [, a, b] of ring) closed.push(b, a, tip);
    }
    const pos = new Float32Array(p.length + tips.length);
    pos.set(p);
    pos.set(tips, p.length);
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setIndex(new THREE.BufferAttribute(new Uint32Array(kept.concat(closed)), 1));
    g.deleteAttribute('normal');
    g.computeVertexNormals();
  }
}
