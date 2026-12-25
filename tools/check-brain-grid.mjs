// Node 24+: node tools/check-brain-grid.mjs. No server, packages, or GPU required.
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
registerHooks({ resolve(specifier, context, next) {
  if (specifier === 'three') return { url: new URL('../vendor/three.module.min.js', import.meta.url).href, shortCircuit: true };
  return next(specifier, context);
} });
const THREE = await import('three');
const { BrainGrid } = await import('../src/braingrid.js');
const { MeshBVH } = await import('../src/bvh.js');
const { VOXEL } = await import('../src/carve.js');
const { interiorCrossings } = await import('../src/grid-columns.js');
const volume = { nx: 67, ny: 37, nz: 31, min: { x: -26.3, y: -14.1, z: -12.5 } };
const { nx, ny, nz, min } = volume, size = nx * ny * nz;
volume.data = new Uint8Array(size);
function part(name, geometry, x, y, z, matKey = 'grey') {
  geometry.translate(x, y, z);
  geometry.computeBoundingBox();
  return { name, group: 'test', matKey, mesh: new THREE.Mesh(geometry) };
}
const parts = [
  part('Left sphere', new THREE.SphereGeometry(8, 20, 16), -14, 0, 0),
  part('Right priority', new THREE.BoxGeometry(8, 10, 8), 14, 0, 0, 'nucleus'),
  part('Right overlap', new THREE.SphereGeometry(9, 20, 16), 14, 0, 0, 'white'),
  part('Across midline', new THREE.TorusGeometry(5, 1.5, 8, 20), 0, 7, 0, 'limbic'),
  part('Thin boundary', new THREE.BoxGeometry(0.021, 5, 5), min.x + 40.5 * VOXEL, -7, 2),
];

// Independent exhaustive full-column reference: no x filtering, tile cache, or
// spatial candidate index. It retains the atlas's original first-part ownership.
const expectedOwner = new Uint8Array(size), crossings = [];
const bvhs = parts.map(p => new MeshBVH(p.mesh.geometry.attributes.position.array, p.mesh.geometry.index.array));
for (let z = 1; z < nz - 1; z++) for (let y = 1; y < ny - 1; y++) {
  const cy = min.y + (y + 0.5) * VOXEL, cz = min.z + (z + 0.5) * VOXEL;
  const ox = min.x - 1, row = (y + z * ny) * nx;
  for (let b = 0; b < parts.length; b++) {
    const bb = parts[b].mesh.geometry.boundingBox;
    if (cy < bb.min.y - 0.1 || cy > bb.max.y + 0.1 || cz < bb.min.z - 0.1 || cz > bb.max.z + 0.1) continue;
    interiorCrossings(bvhs[b], ox, cy, cz, crossings);
    for (let k = 0; k < crossings.length; k += 2) {
      const lo = Math.max(1, Math.ceil((ox + crossings[k] - min.x) / VOXEL - 0.5));
      const hi = Math.min(nx - 2, Math.floor((ox + crossings[k + 1] - min.x) / VOXEL - 0.5));
      for (let x = lo; x <= hi; x++) if (!expectedOwner[row + x]) expectedOwner[row + x] = b + 1;
    }
  }
}
const grid = new BrainGrid(volume, parts), expectedTexture = new Uint8Array(2 * size);
let uploads = 0;
const renderer = { properties: { get() { return {}; } }, initTexture() { uploads++; } };
let rays = new Map();
const inside = grid.inside;
grid.inside = function(p, ox, y, z) {
  const key = `${p.name}:${y}:${z}`;
  rays.set(key, (rays.get(key) || 0) + 1);
  return inside.call(this, p, ox, y, z);
};
function display(box) {
  rays = new Map();
  grid.showSolid(renderer, box);
  assert.ok([...rays.values()].every(n => n === 1), 'each part/column is raycast at most once per display request');
  // Independently mark every interior cell whose tile touches the padded request.
  const low = [box.x0 - 3, box.y0 - 3, box.z0 - 3].map((v, a) => Math.floor(Math.max(1, v) / 8));
  const high = [box.x1 + 3, box.y1 + 3, box.z1 + 3].map((v, a) => Math.floor(Math.min([nx, ny, nz][a] - 2, v) / 8));
  for (let z = 1; z < nz - 1; z++) for (let y = 1; y < ny - 1; y++) for (let x = 1; x < nx - 1; x++) {
    if ([x, y, z].some((v, a) => Math.floor(v / 8) < low[a] || Math.floor(v / 8) > high[a])) continue;
    const i = x + nx * (y + z * ny), owner = expectedOwner[i];
    assert.equal(grid.owner[i], owner, `display owner ${x},${y},${z}`);
    expectedTexture[2 * i] = owner ? 255 : 0;
    expectedTexture[2 * i + 1] = owner ? grid.tone[owner - 1] : 0;
  }
  assert.deepEqual(grid.texture.image.data, expectedTexture, 'display texture is byte-exact after partial preparation');
}
const right = { x0: 49, x1: 57, y0: 12, y1: 20, z0: 11, z1: 19 };
display(right);
const rightTexture = grid.texture.image.data.slice();
assert.ok(!parts[0].bvh, 'a right-side display must not construct the left-side BVH');
assert.ok(parts[1].bvh, 'the displayed right-side BVH was prepared');
assert.equal(grid.filled.reduce((a, b) => a + b, 0), 0, 'partial columns cannot satisfy later full-column queries');
const firstUploads = uploads;
display(right);
assert.equal(uploads, firstUploads, 'already displayed tiles need no upload');
assert.equal(rays.size, 0, 'already displayed tiles need no raycasts');

// A tool can query the opposite side before any display there. Previously prepared
// owners must retain their priority, and the remaining full column must be filled.
const query = 12 + nx * (17 + 16 * ny);
assert.equal(grid.partAt(query), expectedOwner[query] ? parts[expectedOwner[query] - 1] : null);
assert.equal(grid.filled[17 + 16 * ny], 1);
for (const box of [
  { x0: 4, x1: 16, y0: 12, y1: 20, z0: 11, z1: 19 },
  { x0: 25, x1: 33, y0: 16, y1: 26, z0: 8, z1: 15 },
  { x0: 3, x1: 61, y0: 10, y1: 23, z0: 7, z1: 22 }, // new tiles around already prepared gaps
  { x0: -5, x1: nx + 3, y0: -2, y1: ny, z0: -3, z1: nz + 2 },
]) display(box);
assert.deepEqual(grid.owner, expectedOwner, 'full display preserves all voxel owners');
for (let i = 0; i < size; i++) {
  assert.equal(grid.partAt(i), expectedOwner[i] ? parts[expectedOwner[i] - 1] : null, `tool owner ${i}`);
}
assert.deepEqual(grid.owner, expectedOwner, 'later full-column queries preserve every owner');

// Cooperative preparation uses the same cells, supports cancellation between units,
// and resumes without rebuilding a completed BVH or poisoning full-column queries.
const stagedParts = parts.map(p => ({ ...p, bvh: null }));
const staged = new BrainGrid(volume, stagedParts);
assert.equal(await staged.prepare(renderer, right, async () => false), false);
assert.ok(stagedParts.every(p => !p.bvh), 'cancellation before the first unit does no work');
let yields = 0, previousTrees = 0;
assert.equal(await staged.prepare(renderer, right, async () => {
  yields++;
  const trees = stagedParts.filter(p => p.bvh).length;
  assert.ok(trees - previousTrees <= 1, 'at most one BVH is built between yields');
  previousTrees = trees;
  return !staged.tileDone.some(Boolean); // stop after the first completed slab
}), false);
assert.ok(yields > 1);
assert.ok(!stagedParts[0].bvh, 'cooperative right-side preparation also skips the left hemisphere');
const trees = stagedParts.map(p => p.bvh);
assert.equal(await staged.prepare(renderer, right, async () => true), true);
stagedParts.forEach((p, i) => assert.strictEqual(p.bvh, trees[i], 'completed BVHs survive cancellation'));
assert.deepEqual(staged.texture.image.data, rightTexture, 'cooperative slabs match one synchronous display byte for byte');
for (let key = 0; key < ny * nz; key++) staged.column(key);
assert.deepEqual(staged.owner, expectedOwner, 'tool queries remain exact after cancelled/resumed preparation');
console.log(`Brain grid checks passed: ${size} voxel owners and ${2 * size} texture bytes; partial, repeated, overlapping, boundary, and full-column queries.`);
