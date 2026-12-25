// Which dura a set of knife cuts lets fall back, worked out on a flat drawing of the cuts.
//
// A dural opening is made by cutting and then reflecting what was cut. Each cut that bulges is a
// flap: its two ends are joined by a straight line, the hinge, and everything between the cut and
// the hinge folds back. A straight cut has nothing to fold. Where cuts meet or cross they are taken
// together: walking round the outside of the figure they make, from one free end to the next, each
// stretch and the hinge across it is a flap. A cruciate opening is two straight cuts that cross,
// and so four little flaps, one between each pair of neighbouring limbs. Any part of the dura cut
// all the way round falls away too.
//
// The cuts come in as lines of [x, y] in millimetres, drawn on a plane laid over the dura; the
// regions to open go out as polygons on the same plane.

const SNAP = 2;     // mm: a cut that ends this near another one, or its own start, is taken to meet it
const STUB = 3;     // mm: a free end that sticks out this little past a junction is an overshoot, not a limb
const BULGE = 3;    // mm: a flap has to stand this far off its hinge, or the cut is a slit
const BOW = 0.2;    // but across a short hinge, as in the sella, this share of the hinge's length will do,
const LEAST = 1.2;  // mm: down to this, a little more than the width of the slit
const MERGE = 0.05; // mm: crossings this close together are one

export function flapRegions(input) {
  const lines = input.map(clean).filter((l) => l.length >= 2);
  if (!lines.length) return [];
  snapEnds(lines);
  const { nodes, edges } = graph(lines);
  pruneStubs(nodes, edges);
  return faces(nodes, edges);
}

function clean(line) {
  const out = [];
  for (const p of line) {
    const q = out[out.length - 1];
    if (!q || Math.hypot(p[0] - q[0], p[1] - q[1]) > 0.25) out.push([p[0], p[1]]);
  }
  return out;
}

/** Nearest point on segment ab to p: [x, y, distance, t]. */
function onSegment(p, a, b) {
  const ex = b[0] - a[0], ey = b[1] - a[1], l2 = ex * ex + ey * ey;
  let t = l2 ? ((p[0] - a[0]) * ex + (p[1] - a[1]) * ey) / l2 : 0;
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  const x = a[0] + t * ex, y = a[1] + t * ey;
  return [x, y, Math.hypot(p[0] - x, p[1] - y), t];
}

/**
 * Carry each free end that stops just short of a cut (another, or its own start) on to it, so
 * that a T or a loop drawn not quite closed meets as it was meant to.
 */
function snapEnds(lines) {
  for (let i = 0; i < lines.length; i++) {
    for (const atEnd of [false, true]) {
      const L = lines[i], p = atEnd ? L[L.length - 1] : L[0], other = atEnd ? L[0] : L[L.length - 1];
      let best = null;
      for (let j = 0; j < lines.length; j++) {
        const M = lines[j];
        // On its own line, only the stretch well away from this end (a loop coming round).
        let skip = 0;
        if (j === i) {
          let run = 0;
          for (let k = 1; k < M.length && run < 3 * SNAP; k++) {
            const a = atEnd ? M[M.length - k] : M[k - 1], b = atEnd ? M[M.length - 1 - k] : M[k];
            run += Math.hypot(b[0] - a[0], b[1] - a[1]);
            skip = k;
          }
          if (run < 3 * SNAP) continue;
        }
        for (let k = 0; k + 1 < M.length; k++) {
          if (j === i && (atEnd ? k >= M.length - 1 - skip : k < skip)) continue;
          const q = onSegment(p, M[k], M[k + 1]);
          // Not back to where its other end is: a short stroke that carries a cut on would fold up on itself.
          if (j !== i && Math.hypot(q[0] - other[0], q[1] - other[1]) < q[2]) continue;
          if (q[2] < SNAP && (!best || q[2] < best[2])) best = q;
        }
      }
      if (best && best[2] > 1e-6) {
        const q = [best[0], best[1]];
        if (atEnd) L.push(q); else L.unshift(q);
      }
    }
  }
}

/** Where segments ab and cd cross: [s, t] along each (0 to 1), or null. */
function cross(a, b, c, d) {
  const rx = b[0] - a[0], ry = b[1] - a[1], sx = d[0] - c[0], sy = d[1] - c[1];
  const den = rx * sy - ry * sx;
  if (Math.abs(den) < 1e-12) return null;
  const qx = c[0] - a[0], qy = c[1] - a[1];
  const s = (qx * sy - qy * sx) / den, t = (qx * ry - qy * rx) / den;
  const e = 1e-7;
  return s >= -e && s <= 1 + e && t >= -e && t <= 1 + e ? [Math.min(1, Math.max(0, s)), Math.min(1, Math.max(0, t))] : null;
}

/** The cuts as a graph: nodes where they end, meet or cross, and the stretches of cut between. */
function graph(lines) {
  const nodes = [];
  const node = (x, y) => {
    for (let k = 0; k < nodes.length; k++) if (Math.hypot(nodes[k].x - x, nodes[k].y - y) < MERGE) return k;
    nodes.push({ x, y, out: [] });
    return nodes.length - 1;
  };
  const splits = lines.map((L) => [[0, node(...L[0])], [L.length - 1, node(...L[L.length - 1])]]);
  for (let i = 0; i < lines.length; i++) {
    for (let j = i; j < lines.length; j++) {
      const A = lines[i], B = lines[j];
      for (let a = 0; a + 1 < A.length; a++) {
        for (let b = j === i ? a + 2 : 0; b + 1 < B.length; b++) {
          const st = cross(A[a], A[a + 1], B[b], B[b + 1]);
          if (!st) continue;
          const x = A[a][0] + st[0] * (A[a + 1][0] - A[a][0]), y = A[a][1] + st[0] * (A[a + 1][1] - A[a][1]);
          const n = node(x, y);
          splits[i].push([a + st[0], n]);
          splits[j].push([b + st[1], n]);
        }
      }
    }
  }
  const edges = [];
  lines.forEach((L, i) => {
    const sp = splits[i].sort((p, q) => p[0] - q[0]);
    for (let k = 0; k + 1 < sp.length; k++) {
      const [u0, n0] = sp[k], [u1, n1] = sp[k + 1];
      const pts = [[nodes[n0].x, nodes[n0].y]];
      for (let v = Math.floor(u0) + 1; v < u1; v++) pts.push(L[v]);
      pts.push([nodes[n1].x, nodes[n1].y]);
      let len = 0;
      for (let m = 1; m < pts.length; m++) len += Math.hypot(pts[m][0] - pts[m - 1][0], pts[m][1] - pts[m - 1][1]);
      if (len < MERGE) continue;
      edges.push({ a: n0, b: n1, pts, len, gone: false });
    }
  });
  return { nodes, edges };
}

const degree = (nodes, edges, n) => edges.reduce((s, e) => s + (e.gone ? 0 : (e.a === n) + (e.b === n)), 0);

/** Take off short ends sticking out past a junction: the knife ran on a little past the other cut. */
function pruneStubs(nodes, edges) {
  for (let pass = 0; pass < 4; pass++) {
    let any = false;
    for (const e of edges) {
      if (e.gone || e.len >= STUB || e.a === e.b) continue;
      const da = degree(nodes, edges, e.a), db = degree(nodes, edges, e.b);
      if ((da === 1 && db >= 3) || (db === 1 && da >= 3)) { e.gone = true; any = true; }
    }
    if (!any) break;
  }
}

/** Direction a stretch leaves its first node, looking half a millimetre along it. */
function leaving(pts) {
  const [x0, y0] = pts[0];
  for (let k = 1; k < pts.length; k++) {
    if (Math.hypot(pts[k][0] - x0, pts[k][1] - y0) >= 0.5 || k === pts.length - 1) return Math.atan2(pts[k][1] - y0, pts[k][0] - x0);
  }
  return 0;
}

const area = (poly) => {
  let s = 0;
  for (let k = 0, m = poly.length - 1; k < poly.length; m = k++) s += poly[m][0] * poly[k][1] - poly[k][0] * poly[m][1];
  return s / 2;
};

/** Distance from p to the segment ab (to a if they are the same point). */
const offHinge = (p, a, b) => onSegment(p, a, b)[2];

/**
 * Walk the faces of the graph. Each one inside (anticlockwise) is cut all the way round; the one
 * outside each figure (clockwise) is split at its free ends into flaps.
 */
function faces(nodes, edges) {
  const half = [];
  for (const e of edges) {
    if (e.gone) continue;
    const back = e.pts.slice().reverse();
    const h0 = { from: e.a, to: e.b, pts: e.pts, angle: leaving(e.pts) };
    const h1 = { from: e.b, to: e.a, pts: back, angle: leaving(back) };
    h0.twin = h1; h1.twin = h0;
    half.push(h0, h1);
  }
  for (const n of nodes) n.out = [];
  for (const h of half) nodes[h.from].out.push(h);
  for (const n of nodes) n.out.sort((p, q) => p.angle - q.angle);
  const next = (h) => {
    const out = nodes[h.to].out, k = out.indexOf(h.twin);
    return out[(k - 1 + out.length) % out.length];
  };

  const regions = [];
  const seen = new Set();
  for (const start of half) {
    if (seen.has(start)) continue;
    const walk = [];
    for (let h = start, guard = 0; !seen.has(h) && guard < 100000; h = next(h), guard++) { seen.add(h); walk.push(h); }
    const poly = walk.flatMap((h) => h.pts.slice(0, -1));
    if (poly.length < 3) continue;
    const a = area(poly);
    if (a > 0.5) { regions.push(poly); continue; } // cut all the way round
    // The outside of a figure: from one free end to the next, each stretch and its hinge.
    const tips = [];
    walk.forEach((h, k) => { if (nodes[h.to].out.length === 1) tips.push(k); });
    for (let t = 0; t < tips.length; t++) {
      const k0 = tips[t], k1 = tips[(t + 1) % tips.length];
      const span = [];
      for (let k = (k0 + 1) % walk.length; ; k = (k + 1) % walk.length) {
        span.push(...walk[k].pts.slice(0, -1));
        if (k === k1) { span.push(walk[k].pts[walk[k].pts.length - 1]); break; }
      }
      const a0 = span[0], a1 = span[span.length - 1];
      let bulge = 0;
      for (const p of span) bulge = Math.max(bulge, offHinge(p, a0, a1));
      const enough = Math.min(BULGE, Math.max(LEAST, BOW * Math.hypot(a1[0] - a0[0], a1[1] - a0[1])));
      if (bulge >= enough && span.length >= 3) regions.push(span);
    }
  }
  return regions;
}

/**
 * Fill polygons (non-zero winding each, all of them together) on a grid: `cols` by `rows` cells of
 * `res` mm from (x0, y0). Returns one byte per cell, 1 inside.
 */
export function rasterize(polys, x0, y0, res, cols, rows) {
  const mask = new Uint8Array(cols * rows);
  for (const poly of polys) {
    for (let j = 0; j < rows; j++) {
      const y = y0 + (j + 0.5) * res;
      const xs = [];
      for (let k = 0, m = poly.length - 1; k < poly.length; m = k++) {
        const [ax, ay] = poly[m], [bx, by] = poly[k];
        if ((ay <= y) === (by <= y)) continue;
        xs.push([ax + (y - ay) / (by - ay) * (bx - ax), by > ay ? 1 : -1]);
      }
      if (!xs.length) continue;
      xs.sort((p, q) => p[0] - q[0]);
      let w = 0;
      for (let k = 0; k < xs.length - 1; k++) {
        w += xs[k][1];
        if (!w) continue;
        const c0 = Math.max(0, Math.ceil((xs[k][0] - x0) / res - 0.5)), c1 = Math.min(cols - 1, Math.floor((xs[k + 1][0] - x0) / res - 0.5));
        for (let c = c0; c <= c1; c++) mask[c + j * cols] = 1;
      }
    }
  }
  return mask;
}
