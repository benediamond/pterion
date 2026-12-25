// Which way is distal along every artery and vein, worked out from the meshes themselves. The
// bipolar uses it: coagulating a vessel takes what lies beyond that point too.
//
// Each mesh is walked from vertex to vertex. Where a tube of one mesh ends against another mesh the
// two are joined, so that the walk goes on from the carotid into the middle cerebral artery and its
// branches. Distances are measured along the wall from where the blood comes in (the common carotid
// and vertebral arteries at the bottom of the neck) or, for veins, from where it leaves (the jugular
// and the other veins of the neck). "Distal" is away from there, for a vein as for an artery.
//
// The tubes are then cut into slices about SLICE mm long. Every slice hangs on the one before it.
//
// Nothing here knows about three.js or the page.

const SLICE = 1.2;    // mm along the vessel
const JOIN = 3;       // mm: the most there may be between the end of one mesh and the mesh it belongs to
const FAR = 7;        // mm: the same for a mesh that nothing nearer is found for
// What a join costs, as mm of the way: per mm of the gap, for a gap wider than JOIN, for going over to
// another group of vessels or another system of them, for going from a lesser vessel to a greater, and for
// going into a dural sinus from a vein that drains into it.
const JOIN_COST = 4, WIDE_COST = 30, GROUP_COST = 10, SYSTEM_COST = 60, RANK_COST = 100, UP_COST = 1000;
const BITE = 1.5;     // mm coagulated either side of the tip
const LOST = 4;       // mm taken either side when there is no telling which way is distal
const TAPER = 0.75;   // an end this much narrower than the other is the distal one

export class VesselTree {
  /**
   * `vessels`: [{ kind, group, system, rank, root, firm, pos, idx, thick }]. `rank`: 0 for the trunks, more
   * for lesser vessels. `root`: its lowest end is where the tree starts, or if this is a point, its end nearest that. `thick(i)`: how wide the tube is at
   * vertex i, mm. `firm`: a vessel that joins others at both ends in life (the circle of Willis, the dural sinuses,
   * the anastomotic veins), so what hangs beyond a coagulated point may still be fed from its other side.
   * `circle`: one of the circle of Willis, where the rest of the vessel itself may be. `either`: flows either
   * way, so that nothing is distal to a point on it. `outward`: joined up as such a vein is, but what is beyond a point on it is distal.
   * `toSinus`: drains into its sinus and no other way, so it is not joined to a vein that flows either way.
   * `layer`: what it lies in, where that keeps it apart from vessels of another layer: no join between the two.
   * `sinus`, `feeds`: a dural venous sinus, and a vein of the brain, which drains into one.
   * `side`: 'left' or 'right'. A vein of the brain is not joined to one of the other side, close as they lie at the midline.
   */
  constructor(vessels) {
    this.vessels = vessels;
    this.gone = null; // per slice: 1 once coagulated
    this.weld();
    this.join();
    this.walk();
    this.slice();
  }

  // ---- one numbering for the points of every mesh, those in the same place counted once

  weld() {
    let total = 0, edges = 0;
    for (const v of this.vessels) { total += v.pos.length / 3; edges += v.idx.length * 2; }
    const xyz = new Float32Array(total * 3), of = new Uint16Array(total);
    let n = 0;
    this.vessels.forEach((v, k) => {
      const seen = new Map(), count = v.pos.length / 3;
      v.at = new Uint32Array(count);
      v.vert = [];
      v.first = n;
      for (let i = 0; i < count; i++) {
        const x = v.pos[3 * i], y = v.pos[3 * i + 1], z = v.pos[3 * i + 2];
        const key = ((Math.round(x * 50) + 16384) * 32768 + Math.round(y * 50) + 16384) * 32768 + Math.round(z * 50) + 16384;
        let g = seen.get(key);
        if (g === undefined) { seen.set(key, g = n); xyz[3 * n] = x; xyz[3 * n + 1] = y; xyz[3 * n + 2] = z; v.vert.push(i); of[n++] = k; }
        v.at[i] = g;
      }
      v.end = n;
    });
    this.n = n;
    this.xyz = xyz.subarray(0, 3 * n);
    this.of = of.subarray(0, n);
    // Neighbours, in one array: those of point g are next[start[g]] .. next[start[g + 1] - 1].
    const start = new Uint32Array(n + 1), next = new Uint32Array(edges);
    const each = (f) => {
      for (const v of this.vessels) {
        for (let t = 0; t < v.idx.length; t += 3) {
          const a = v.at[v.idx[t]], b = v.at[v.idx[t + 1]], c = v.at[v.idx[t + 2]];
          f(a, b); f(b, c); f(c, a); f(b, a); f(c, b); f(a, c);
        }
      }
    };
    each((a) => { start[a + 1]++; });
    for (let i = 0; i < n; i++) start[i + 1] += start[i];
    const fill = start.slice(0, n);
    each((a, b) => { next[fill[a]++] = b; });
    // Adjacent triangles contribute the same edge twice; welding can also join an edge's
    // ends. Keep each neighbour once, in its original order, for every walk that follows.
    let used = 0;
    for (let a = 0; a < n; a++) {
      const from = start[a], end = start[a + 1];
      start[a] = used;
      for (let e = from; e < end; e++) {
        const b = next[e];
        if (b === a) continue;
        let j = start[a];
        while (j < used && next[j] !== b) j++;
        if (j === used) next[used++] = b;
      }
    }
    start[n] = used;
    this.start = start;
    this.next = next.slice(0, used);
    // Pieces: a mesh may be several tubes that do not touch.
    const piece = this.piece = new Int32Array(n).fill(-1), stack = [];
    this.pieces = [];
    for (let s = 0; s < n; s++) {
      if (piece[s] >= 0) continue;
      const id = this.pieces.length, points = [s];
      piece[s] = id;
      stack.push(s);
      while (stack.length) {
        const a = stack.pop();
        for (let e = start[a]; e < start[a + 1]; e++) if (piece[next[e]] < 0) { piece[next[e]] = id; stack.push(next[e]); points.push(next[e]); }
      }
      this.pieces.push({ vessel: of[s], points });
    }
    this.joins = new Map(); // point -> [[point, cost, gap]]
  }

  gap(a, b) {
    const { xyz } = this;
    return Math.hypot(xyz[3 * a] - xyz[3 * b], xyz[3 * a + 1] - xyz[3 * b + 1], xyz[3 * a + 2] - xyz[3 * b + 2]);
  }

  /** The way along the wall from `from` ([[point, distance]]) to every point, and the point before each. */
  spread(from, { joined = false, within = null } = {}) {
    const { n, start, next } = this;
    const dist = within ? this.scratch || (this.scratch = new Float64Array(n).fill(Infinity)) : new Float64Array(n).fill(Infinity);
    const prev = joined ? new Int32Array(n).fill(-1) : null;
    const heap = new Heap();
    for (const [p, d] of from) { dist[p] = d; heap.push(p, d); }
    let last = from[0][0];
    while (heap.size) {
      const d = heap.topKey(), a = heap.pop();
      if (d > dist[a]) continue;
      last = a;
      for (let e = start[a]; e < start[a + 1]; e++) {
        const b = next[e];
        if (dist[b] <= d) continue; // a positive edge cannot improve a nearer point
        const to = d + 1e-5 + this.gap(a, b);
        if (to < dist[b]) { dist[b] = to; if (prev) prev[b] = a; heap.push(b, to); }
      }
      if (joined && this.joins.has(a)) {
        for (const [b, cost] of this.joins.get(a)) if (d + cost < dist[b]) { dist[b] = d + cost; prev[b] = a; heap.push(b, d + cost); }
      }
    }
    return { dist, prev, last };
  }

  // ---- the ends of the tubes, and what they end against

  join() {
    const { xyz, start, next, piece, of, n, vessels } = this;
    const cell = (v) => Math.floor(v / FAR) + 100, hash = new Map();
    for (let i = 0; i < n; i++) {
      const k = (cell(xyz[3 * i]) * 512 + cell(xyz[3 * i + 1])) * 512 + cell(xyz[3 * i + 2]);
      const list = hash.get(k);
      if (list) list.push(i); else hash.set(k, [i]);
    }
    for (const p of this.pieces) {
      // Farthest from anywhere is one end; seen from there, the other ends are where the way stops.
      const a = this.spread([[p.points[0], 0]], { within: p });
      const one = a.last;
      for (const q of p.points) a.dist[q] = Infinity;
      const { dist } = this.spread([[one, 0]], { within: p });
      const tops = p.points.filter((q) => {
        for (let e = start[q]; e < start[q + 1]; e++) if (dist[next[e]] > dist[q]) return false;
        return dist[q] > 1;
      }).sort((x, y) => dist[y] - dist[x]);
      // An end of a tube has several such points around its rim: two of them will do.
      const ends = [one];
      for (const q of tops) if (ends.filter((x) => this.gap(x, q) < 1.5).length < 2) ends.push(q);
      for (const q of p.points) dist[q] = Infinity;
      p.ends = ends;
      // The nearest point of every other mesh about each end.
      p.near = new Map(); // piece -> { a, b, gap }
      for (const q of ends) {
        const cx = cell(xyz[3 * q]), cy = cell(xyz[3 * q + 1]), cz = cell(xyz[3 * q + 2]);
        for (let x = cx - 1; x <= cx + 1; x++) for (let y = cy - 1; y <= cy + 1; y++) for (let z = cz - 1; z <= cz + 1; z++) {
          for (const b of hash.get((x * 512 + y) * 512 + z) || []) {
            if (piece[b] === piece[q] || vessels[of[b]].kind !== vessels[of[q]].kind) continue;
            const gap = this.gap(q, b), was = p.near.get(piece[b]);
            if (gap < FAR && (!was || gap < was.gap)) p.near.set(piece[b], { a: q, b, gap });
          }
        }
      }
      for (const j of p.near.values()) this.link(j);
    }
  }
  link({ a, b, gap }) {
    const { joins, vessels, of } = this, one = vessels[of[a]], two = vessels[of[b]];
    if ((one.toSinus && two.either) || (two.toSinus && one.either)) return;
    if (one.layer && two.layer && one.layer !== two.layer) return;
    if (one.feeds && two.feeds && one.side && two.side && one.side !== two.side) return;
    for (const [p, q] of [[a, b], [b, a]]) {
      const u = vessels[of[p]], v = vessels[of[q]];
      const cost = 0.01 + gap * JOIN_COST + (gap > JOIN ? WIDE_COST : 0) + RANK_COST * Math.max(0, u.rank - v.rank) + (u.feeds && v.sinus ? UP_COST : 0)
        + (u.rank + v.rank === 0 ? 0 : u.system !== v.system ? SYSTEM_COST : u.group !== v.group ? GROUP_COST : 0);
      if (!joins.has(p)) joins.set(p, []);
      joins.get(p).push([q, cost, gap]);
    }
  }

  // ---- from the roots outward

  walk() {
    const { xyz, vessels } = this;
    const from = [];
    for (const v of vessels) {
      if (!v.root) continue;
      let low = v.first;
      const far = Array.isArray(v.root) ? (i) => Math.hypot(xyz[3 * i] - v.root[0], xyz[3 * i + 1] - v.root[1], xyz[3 * i + 2] - v.root[2]) : (i) => xyz[3 * i + 1];
      for (let i = v.first; i < v.end; i++) if (far(i) < far(low)) low = i;
      from.push([low, 0]);
    }
    let r = this.spread(from, { joined: true });
    // Each piece hangs on one other: the one it is first reached from. The tips of its branches may touch
    // others besides, and those joins are only kept between vessels that really do meet at both ends.
    const { piece, joins, of } = this;
    for (const p of this.pieces) {
      let first = p.points[0];
      for (const q of p.points) if (r.dist[q] < r.dist[first]) first = q;
      p.from = r.prev[first] >= 0 ? piece[r.prev[first]] : -1;
    }
    for (const [a, list] of joins) {
      const kept = list.filter(([b, , gap]) => this.pieces[piece[a]].from === piece[b] || this.pieces[piece[b]].from === piece[a]
        || (gap <= JOIN && vessels[of[a]].firm && vessels[of[b]].firm));
      if (kept.length) joins.set(a, kept); else joins.delete(a);
    }
    r = this.spread(from, { joined: true });
    this.dist = r.dist;
    this.prev = r.prev;
    // Whatever is still on its own gets a way of its own, from its wider end if one is clearly wider.
    for (const p of this.pieces) {
      p.rooted = p.points.some((q) => r.dist[q] < Infinity);
      if (p.rooted) continue;
      const alone = this.alone(p);
      p.tapers = alone.tapers;
      for (const q of p.points) { r.dist[q] = alone.dist.get(q); r.prev[q] = alone.prev.get(q); }
    }
  }
  /** A piece with no known origin: measured from its wider end. */
  alone(p) {
    const run = (s) => {
      const dist = new Map([[s, 0]]), prev = new Map([[s, -1]]), heap = new Heap();
      heap.push(s, 0);
      let last = s;
      while (heap.size) {
        const d = heap.topKey(), a = heap.pop();
        if (d > dist.get(a)) continue;
        last = a;
        for (let e = this.start[a]; e < this.start[a + 1]; e++) {
          const b = this.next[e], before = dist.get(b);
          if (before <= d) continue;
          const to = d + 1e-5 + this.gap(a, b);
          if (!(before <= to)) { dist.set(b, to); prev.set(b, a); heap.push(b, to); }
        }
      }
      return { dist, prev, last, long: dist.get(last) };
    };
    const a = run(run(p.points[0]).last);
    // How wide it is over the first and the last quarter of the way.
    const wide = (keep) => {
      const slices = new Map();
      for (const q of p.points) { const d = a.dist.get(q); if (keep(d / a.long)) { const k = Math.floor(d / 2); if (!slices.has(k)) slices.set(k, []); slices.get(k).push(q); } }
      const rs = [...slices.values()].map((s) => spanOf(this.xyz, s)).sort((x, y) => x - y);
      return rs.length ? rs[rs.length >> 1] : 0;
    };
    const near = wide((f) => f > 0.05 && f < 0.3), far = wide((f) => f > 0.7 && f < 0.95);
    if (far < near * TAPER) return { ...a, tapers: true };
    if (near < far * TAPER) return { ...run(a.last), tapers: true };
    return { ...a, tapers: false };
  }

  // ---- slices

  slice() {
    const { n, dist, prev, start, next, xyz, of, piece } = this;
    const node = this.node = new Int32Array(n).fill(-1), stack = [];
    const nodes = this.nodes = [];
    const order = Array.from({ length: n }, (_, i) => i).sort((a, b) => dist[a] - dist[b]);
    for (const s of order) {
      if (node[s] >= 0) continue;
      const band = Math.floor(dist[s] / SLICE), id = nodes.length, points = [s];
      node[s] = id;
      stack.push(s);
      while (stack.length) {
        const a = stack.pop();
        for (let e = start[a]; e < start[a + 1]; e++) {
          const b = next[e];
          if (node[b] < 0 && Math.floor(dist[b] / SLICE) === band) { node[b] = id; stack.push(b); points.push(b); }
        }
      }
      const before = prev[s];
      let x = 0, y = 0, z = 0;
      for (const p of points) { x += xyz[3 * p]; y += xyz[3 * p + 1]; z += xyz[3 * p + 2]; }
      const k = points.length;
      nodes.push({ id, vessel: of[s], piece: piece[s], d: dist[s], parent: before < 0 ? -1 : node[before], kids: [], points, c: [x / k, y / k, z / k], width: 0, beside: new Set() });
      if (before >= 0) nodes[node[before]].kids.push(id);
    }
    // Slices that touch: along the mesh, and across a join.
    const touch = (a, b) => { if (a !== b) { nodes[a].beside.add(b); nodes[b].beside.add(a); } };
    for (let a = 0; a < n; a++) for (let e = start[a]; e < start[a + 1]; e++) if (next[e] > a) touch(node[a], node[next[e]]);
    for (const [a, list] of this.joins) {
      for (const [b] of list) touch(node[a], node[b]);
    }
    // How far along its own vessel each lies: 0 where it begins, 1 at its farthest end.
    const span = this.vessels.map(() => [Infinity, 0]);
    for (const s of nodes) { const v = span[s.vessel]; v[0] = Math.min(v[0], s.d); v[1] = Math.max(v[1], s.d); }
    for (const s of nodes) { const [a, b] = span[s.vessel]; s.along = b > a ? (s.d - a) / (b - a) : 0; }
    this.gone = new Uint8Array(nodes.length);
    this.roots = nodes.filter((s) => s.parent < 0 && this.pieces[s.piece].rooted).map((s) => s.id);
    delete this.scratch;
  }

  /** How wide the tube is at a slice, mm: about the middle of what its points, and those of the slices beside it, measure. */
  widthAt(id) {
    const { nodes } = this, s = nodes[id], v = this.vessels[s.vessel];
    if (!s.width) {
      const near = new Set([id]), points = [], all = [];
      for (let ring = 0; ring < 2; ring++) for (const a of [...near]) for (const b of nodes[a].beside) if (nodes[b].piece === s.piece) near.add(b);
      for (const a of near) points.push(...nodes[a].points);
      const step = Math.max(1, points.length / 24);
      for (let k = 0; k < points.length; k += step) { const w = v.thick(v.vert[points[Math.floor(k)] - v.first]); if (w > 0.12) all.push(w); }
      all.sort((a, b) => a - b);
      s.width = all.length ? all[all.length >> 1] : 0.3;
    }
    return s.width;
  }

  /** The slice holding vertex `i` of a vessel's mesh. */
  sliceAt(vessel, i) { return this.node[this.vessels[vessel].at[i]]; }

  /**
   * Coagulate at a slice: marks as gone, and returns, the slices that go. The bit between the tips
   * always does. Beyond it everything in the same vessel goes, and everything else that is left
   * with no way back to a root. Where the vessel's direction is not known, LOST mm either side.
   * `strict`: cut there rather than coagulated, so no more goes on the near side than it takes to get
   * through the whole wall (a slice of a coarse mesh may be only a strand of it).
   */
  coagulate(id, strict = false) {
    const { nodes, gone } = this, s = nodes[id], out = [];
    if (!s || gone[id]) return out;
    const take = (k) => { if (!gone[k]) { gone[k] = 1; out.push(k); } };
    const sure = (!this.vessels[s.vessel].either || this.vessels[s.vessel].outward) && (this.pieces[s.piece].rooted || this.pieces[s.piece].tapers);
    // Either side of the point, and right through the tube there.
    const width = this.widthAt(id), reach = (sure ? BITE : LOST) + 0.3 * width, back = strict ? SLICE : reach, round = Math.max(1.3 * width, reach);
    const seen = new Set([id]), queue = [id];
    while (queue.length) {
      const a = queue.pop();
      take(a);
      for (const b of nodes[a].beside) {
        if (seen.has(b) || gone[b] || nodes[b].piece !== s.piece) continue;
        seen.add(b);
        const q = nodes[b];
        if (q.d - s.d > reach || s.d - q.d > back || Math.hypot(q.c[0] - s.c[0], q.c[1] - s.c[1], q.c[2] - s.c[2]) > round) continue;
        // Not up the trunk a branch comes off.
        if (q.d < s.d && this.widthAt(b) > 1.6 * width + 0.3) continue;
        queue.push(b);
      }
    }
    if (!sure) return out;
    // (Round the circle of Willis what lies beyond is fed from the other side, and stays if it can be.)
    if (!this.vessels[s.vessel].circle) {
      const down = out.slice();
      const go = (k) => { if (!gone[k]) { take(k); down.push(k); } };
      while (down.length) {
        const a = nodes[down.pop()];
        for (const k of a.kids) if (nodes[k].vessel === s.vessel) go(k);
        // The rest of the tube goes with it: a slice may be only a strand of the wall, and another strand may
        // have come past the point. Not right at the point, where it may be the wall of the next branch.
        if (a.d < s.d + width) continue;
        for (const b of a.beside) {
          const q = nodes[b];
          if (gone[b] || q.piece !== s.piece || q.d <= s.d || Math.hypot(q.c[0] - a.c[0], q.c[1] - a.c[1], q.c[2] - a.c[2]) > 1.3 * width + SLICE) continue;
          go(b);
          for (let k = q.parent; k >= 0 && !gone[k] && nodes[k].piece === s.piece && nodes[k].d > s.d; k = nodes[k].parent) take(k);
        }
      }
    }
    // What can no longer be reached.
    if (this.pieces[s.piece].rooted) {
      // Separate kinds never join: closing an artery cannot alter a vein's or nerve's supply.
      const kind = this.vessels[s.vessel].kind;
      const roots = this.roots.filter((k) => this.vessels[nodes[k].vessel].kind === kind);
      const mine = new Set(out), now = this.fed((k) => gone[k], roots), before = this.fed((k) => gone[k] && !mine.has(k), roots);
      // (What was cut off already, along a vein that flows either way, had stayed, and does.)
      for (const q of nodes) if (!now[q.id] && before[q.id]) take(q.id);
    } else {
      const walk = out.slice();
      while (walk.length) for (const k of nodes[walk.pop()].kids) if (!gone[k]) { take(k); walk.push(k); }
    }
    return out;
  }
  /** Per slice, whether there is a way to it from a root when those that are `shut` are not to be passed. */
  fed(shut, roots = this.roots) {
    const { nodes } = this, fed = new Uint8Array(nodes.length), walk = roots.filter((k) => !shut(k));
    for (const k of walk) fed[k] = 1;
    while (walk.length) for (const b of nodes[walk.pop()].beside) if (!fed[b] && !shut(b)) { fed[b] = 1; walk.push(b); }
    return fed;
  }
  restore(ids) { for (const k of ids) this.gone[k] = 0; }
}

/** Half the width of a handful of points: their mean distance from their middle. */
function spanOf(xyz, points) {
  const c = [0, 0, 0];
  for (const p of points) for (let k = 0; k < 3; k++) c[k] += xyz[3 * p + k] / points.length;
  let sum = 0;
  for (const p of points) sum += Math.hypot(xyz[3 * p] - c[0], xyz[3 * p + 1] - c[1], xyz[3 * p + 2] - c[2]);
  return sum / points.length;
}

/** The nearest first. */
class Heap {
  constructor() { this.v = []; this.k = []; }
  get size() { return this.v.length; }
  topKey() { return this.k[0]; }
  push(v, key) {
    const { v: vs, k: ks } = this;
    let i = vs.length;
    vs.push(v); ks.push(key);
    while (i) {
      const p = (i - 1) >> 1;
      if (ks[p] <= key) break;
      vs[i] = vs[p]; ks[i] = ks[p]; i = p;
    }
    vs[i] = v; ks[i] = key;
  }
  pop() {
    const { v: vs, k: ks } = this, top = vs[0], v = vs.pop(), key = ks.pop(), n = vs.length;
    if (n) {
      let i = 0;
      for (;;) {
        let c = 2 * i + 1;
        if (c >= n) break;
        if (c + 1 < n && ks[c + 1] < ks[c]) c++;
        if (ks[c] >= key) break;
        vs[i] = vs[c]; ks[i] = ks[c]; i = c;
      }
      vs[i] = v; ks[i] = key;
    }
    return top;
  }
}
