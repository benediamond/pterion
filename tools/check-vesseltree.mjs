// node tools/check-vesseltree.mjs [path/to/previous-vesseltree.mjs]
// An optional previous module checks the complete implementation across revisions, too.
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import { VesselTree } from '../src/vesseltree.js';

// Independent, uncompressed adjacency: each triangle contributes all six directed edges.
class RawEdges extends VesselTree {
  weld() {
    super.weld();
    const rows = Array.from({ length: this.n }, () => []);
    for (const v of this.vessels) for (let i = 0; i < v.idx.length; i += 3) {
      const [a, b, c] = [v.at[v.idx[i]], v.at[v.idx[i + 1]], v.at[v.idx[i + 2]]];
      rows[a].push(b); rows[b].push(c); rows[c].push(a);
      rows[b].push(a); rows[c].push(b); rows[a].push(c);
    }
    this.start = new Uint32Array(this.n + 1);
    rows.forEach((r, i) => { this.start[i + 1] = this.start[i] + r.length; });
    this.next = Uint32Array.from(rows.flat());
  }
}
const Reference = process.argv[2]
  ? (await import(pathToFileURL(resolve(process.argv[2])).href)).VesselTree : RawEdges;

function tube(x, y, length, { kind = 'artery', root = false, firm = false, either = false, toSinus = false, taper = 0 } = {}) {
  const sides = 8, rings = 21, pos = [], idx = [];
  // Duplicate the seam vertices and add degenerate triangles: welding creates self-loops.
  for (let i = 0; i < rings; i++) for (let j = 0; j <= sides; j++) {
    const a = 2 * Math.PI * j / sides, radius = 1.5 - taper * i / (rings - 1);
    pos.push(x + radius * Math.cos(a), y + length * i / (rings - 1), radius * Math.sin(a));
    if (i + 1 < rings && j < sides) {
      const a = i * (sides + 1) + j, b = a + 1, c = a + sides + 1, d = c + 1;
      idx.push(a, b, c, b, d, c);
    }
  }
  idx.push(0, sides, 1, 0, sides, 1);
  return { pos: Float32Array.from(pos), idx: Uint32Array.from(idx), kind, root, firm, either, toSinus,
    group: 'fixture', rank: root ? 0 : 2, system: true, side: x < 0 ? 'left' : 'right',
    feeds: kind === 'vein', sinus: toSinus, thick: () => 2 };
}
function fixture() {
  return [
    tube(0, 0, 30, { root: true, firm: true }),
    tube(0, 30, 30, { firm: true }),
    tube(4, 30, 30, { firm: true }), // tied routes through two nearby firm tubes
    tube(3, 60, 20),
    tube(80, 0, 20, { taper: 1 }), // disconnected, directed by its taper
    tube(110, 0, 20), // disconnected, with no known direction
    tube(0, 0, 30, { kind: 'vein', root: true, firm: true }),
    tube(0, 30, 30, { kind: 'vein', either: true }),
    tube(4, 30, 30, { kind: 'vein', toSinus: true }),
    tube(-4, 30, 30, { kind: 'vein' }), // an opposite-side vein cannot join this one
    tube(0, 0, 30, { kind: 'nerve', root: [0, 0, 0] }),
    tube(0, 30, 30, { kind: 'nerve' }),
  ];
}
const a = new Reference(fixture()), b = new VesselTree(fixture());
for (let i = 0; i < b.n; i++) {
  const expected = [...new Set(a.next.subarray(a.start[i], a.start[i + 1]))].filter((j) => i !== j);
  assert.deepEqual([...b.next.subarray(b.start[i], b.start[i + 1])], expected, `neighbours ${i}`);
}
assert.ok(b.next.length < a.next.length * 0.55, 'duplicate adjacency storage removed');
for (const key of ['n', 'xyz', 'of', 'piece', 'pieces', 'joins', 'dist', 'prev', 'node', 'nodes', 'roots']) {
  assert.deepEqual(b[key], a[key], key);
}
// Independently check shortest distances using a FIFO relaxation queue, without a heap or
// the positive-edge shortcut. Multiple components and joins are both covered.
for (const source of [0, b.vessels[4].first, b.vessels[6].first]) {
  const dist = new Float64Array(b.n).fill(Infinity), queued = new Uint8Array(b.n), queue = [source];
  dist[source] = 0; queued[source] = 1;
  const visit = (p, q, cost) => {
    const next = dist[p] + cost;
    if (next >= dist[q]) return;
    dist[q] = next;
    if (!queued[q]) { queued[q] = 1; queue.push(q); }
  };
  for (let i = 0; i < queue.length; i++) {
    const p = queue[i]; queued[p] = 0;
    for (let j = b.start[p]; j < b.start[p + 1]; j++) visit(p, b.next[j], 1e-5 + b.gap(p, b.next[j]));
    for (const [q, cost] of b.joins.get(p) || []) visit(p, q, cost);
  }
  const actual = b.spread([[source, 0]], { joined: true }).dist;
  for (let i = 0; i < b.n; i++) assert.ok(actual[i] === dist[i] || Math.abs(actual[i] - dist[i]) < 1e-10, `distance ${source} → ${i}`);
}
for (let vessel = 0; vessel < a.vessels.length; vessel++) {
  assert.equal(b.sliceAt(vessel, 72), a.sliceAt(vessel, 72));
  for (const strict of [false, true]) {
    const first = a.sliceAt(vessel, 72), second = a.sliceAt(vessel, 126);
    const takenA = a.coagulate(first, strict), takenB = b.coagulate(first, strict);
    assert.deepEqual(takenB, takenA, `vessel ${vessel}, strict ${strict}`);
    assert.deepEqual(b.coagulate(second, strict), a.coagulate(second, strict));
    assert.deepEqual(b.gone, a.gone);
    assert.deepEqual(b.coagulate(first, strict), a.coagulate(first, strict), 'repeated mark');
    a.restore(takenA); b.restore(takenB);
    assert.deepEqual(b.coagulate(first, !strict), a.coagulate(first, !strict), 'restored mark');
    const all = a.nodes.map((s) => s.id);
    a.restore(all); b.restore(all);
    // Folding directly marks a slice; the next coagulation must honor that changed state.
    a.gone[second] = b.gone[second] = 1;
    assert.deepEqual(b.coagulate(first, strict), a.coagulate(first, strict), 'folded neighbour');
    assert.deepEqual(b.gone, a.gone);
    a.restore(all); b.restore(all);
  }
}
console.log(`Vessel tree checks passed: ${b.n} vertices, ${b.nodes.length} slices, ${a.next.length} → ${b.next.length} adjacency entries.`);
