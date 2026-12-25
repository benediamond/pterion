// node tools/check-vesselworker.mjs — real worker threads exercise the browser worker protocol.
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { isMainThread, parentPort, workerData, Worker as NodeWorker } from 'node:worker_threads';

if (!isMainThread) {
  globalThis.self = { postMessage: (data, transfer) => parentPort.postMessage(data, transfer) };
  await import(workerData);
  parentPort.on('message', (data) => self.onmessage({ data }));
} else {
  registerHooks({ resolve(specifier, context, next) {
    return specifier === 'three'
      ? { url: new URL('../vendor/three.module.min.js', import.meta.url).href, shortCircuit: true }
      : next(specifier, context);
  } });
  const THREE = await import('three');
  const { Coagulation } = await import('../src/bipolar.js');
  let started = 0, terminated = 0;
  class BrowserWorker {
    constructor(url) {
      started++;
      this.worker = new NodeWorker(new URL(import.meta.url), { workerData: url.href });
      this.worker.on('message', (data) => this.onmessage?.({ data }));
      this.worker.on('error', (error) => this.onerror?.({ message: error.message, preventDefault() {} }));
    }
    postMessage(data, transfer) { this.worker.postMessage(data, transfer); }
    terminate() { terminated++; return this.worker.terminate(); }
  }
  globalThis.Worker = BrowserWorker;
  const parts = () => Array.from({ length: 4 }, (_, i) => {
    const geometry = new THREE.CylinderGeometry(1.5, 1.5, 40, 8, 30, true);
    geometry.translate(i < 2 ? 0 : 15, (i % 2) * 40, 0);
    return { id: `vessel-${i}`, name: i === 0 ? 'right common carotid artery' : i === 2 ? 'right internal jugular vein proper' : `branch ${i}`,
      kind: i < 2 ? 'artery' : 'vein', group: i < 2 ? 'Internal carotid' : 'Cortical veins', large: true, mesh: new THREE.Mesh(geometry) };
  });
  const fields = ['n', 'xyz', 'of', 'start', 'next', 'piece', 'pieces', 'joins', 'dist', 'prev', 'node', 'nodes', 'roots', 'gone'];
  const equal = (a, b) => { for (const key of fields) assert.deepEqual(a.tree[key], b.tree[key], key); };
  const marks = [['vessel-0', 126], ['vessel-1', 72, 'fold'], ['vessel-2', 126, 'cut']];
  const synchronous = new Coagulation(parts()), background = new Coagulation(parts());
  synchronous.ready();
  const buffers = background.parts.map((p) => [p.mesh.geometry.attributes.position.array, p.mesh.geometry.index.array]);
  const before = buffers.map((pair) => pair.map((a) => a.slice()));
  const pending = background.prepare();
  assert.equal(background.prepare(), pending, 'concurrent callers share one worker');
  await pending;
  assert.equal(started, 1); assert.equal(terminated, 1); assert.equal(background.preparing, null);
  equal(background, synchronous);
  buffers.forEach((pair, k) => pair.forEach((a, j) => assert.deepEqual(a, before[k][j], 'live geometry remains attached and unchanged')));
  background.tree.vessels.forEach((v, k) => {
    assert.equal(v.pos, buffers[k][0]); assert.equal(v.idx, buffers[k][1]);
    assert.equal(typeof v.thick, 'function');
  });
  for (const coag of [synchronous, background]) coag.apply(marks);
  equal(background, synchronous);
  assert.deepEqual(background.marks, synchronous.marks);
  background.parts.forEach((p, k) => {
    const a = p.mesh.geometry, b = synchronous.parts[k].mesh.geometry;
    assert.equal(p.gone, synchronous.parts[k].gone);
    assert.deepEqual(a.index.array, b.index.array);
    for (const key of ['position', 'normal']) assert.deepEqual(a.attributes[key].array, b.attributes[key].array);
  });
  for (const coag of [synchronous, background]) coag.clear();
  equal(background, synchronous);
  await background.prepare();
  assert.equal(started, 1, 'a ready tree starts no additional worker');

  const race = new Coagulation(parts()), preparing = race.prepare();
  race.apply(marks); // synchronous interaction finishes while the worker is still building
  const live = race.tree, gone = live.gone.slice(), applied = race.marks.slice();
  assert.equal(await preparing, live);
  assert.equal(race.tree, live); assert.deepEqual(race.tree.gone, gone); assert.deepEqual(race.marks, applied);

  for (const mode of ['constructor', 'postMessage', 'error', 'messageerror']) {
    let stopped = false;
    globalThis.Worker = class {
      constructor() { if (mode === 'constructor') throw new Error(mode); }
      postMessage() {
        if (mode === 'postMessage') throw new Error(mode);
        queueMicrotask(() => mode === 'error' ? this.onerror({ message: mode, preventDefault() {} }) : this.onmessageerror());
      }
      terminate() { stopped = true; }
    };
    const retry = new Coagulation(parts());
    await assert.rejects(retry.prepare());
    assert.equal(retry.preparing, null); assert.equal(retry.tree, null);
    assert.equal(stopped, mode !== 'constructor');
    globalThis.Worker = BrowserWorker;
    await retry.prepare();
    assert.ok(retry.tree, 'a failed preparation can be retried');
  }
  assert.equal(started, terminated);
  delete globalThis.Worker;
  console.log('Worker checks passed: exact graph/marks/meshes, intact buffers, coalescing, synchronous race, failure cleanup and retry.');
}
