// Compete: the entry page's second door. A lobby (which operation, who is operating, the
// leaderboards), a run on the ordinary simulator with a clock and two bars, health and
// progress, and a verdict.
//
// The simulator does not know about any of this beyond a few switches (beginCompete, hooks and
// state.locked in src/main.js). A run is watched through the tool log: after every contact and
// every stroke, and four times a second for the time that drains away, both bars are worked out
// again (score.js). The score is the two added up. Opening a great artery ends the run with zero, and so
// does safety running out.

import { OPERATIONS, RULES, TIME_LIMIT, loadOperation, HEALTH, PROGRESS, HAND_IN, damage, strayBone, unharmed, healthAt, progressOf, evaluate } from './score.js';
import { leaderboard, submit, keep, load, shared, unshared } from './store.js';
import { encode, apply, read, Recorder } from './film.js';
import * as player from './watch.js';
import * as account from './account.js';
import * as mePage from './me.js';

const $ = (s) => document.querySelector(s);
const atlas = window.atlas;
const ABOUT = {
  'pterional': 'A right frontotemporal craniotomy: one flap, in front of and below the pterion rather than centred on it, with the sphenoid ridge drilled flat and the orbit left closed.',
  'orbitozygomatic': 'A larger frontotemporal opening, its frontal limb carried down to the rim at the supraorbital foramen, and an osteotomy of the orbital bar: a McCarty keyhole, the lateral wall cut down to the inferior orbital fissure, the malar eminence and the arch root cut, and the roof and rim cut to the foramen. The bone has to come away in pieces.',
  'far-lateral': 'A right suboccipital opening from the midline to the sigmoid sinus, down through the foramen magnum, with the back third of the condyle drilled and the right half of the C1 arch removed.',
};
const TITLES = { 'pterional': 'Pterional', 'orbitozygomatic': 'Orbitozygomatic', 'far-lateral': 'Far lateral' };
// Where the leaderboard's pictures are taken from, with the dura off so that what was exposed is seen.
const PICTURES = {
  'pterional': { az: 84, el: 8, target: [-45, 8, 24], dist: 200 },
  'orbitozygomatic': { az: 62, el: 8, target: [-40, 0, 34], dist: 230 },
  'far-lateral': { az: 150, el: -24, target: [-14, -38, -30], dist: 220 },
};
// Framed 2x-Retina WebGL preview angles for the lobby's specimen window (aspect 2:1).
const PREVIEW_VIEWS = {
  'pterional': { az: 78, el: 10, target: [-18, -6, 16], dist: 420 },
  'orbitozygomatic': { az: 56, el: 10, target: [-18, -6, 20], dist: 420 },
  'far-lateral': { az: 150, el: -22, target: [-12, -22, -20], dist: 390 },
};
const SURFACE = ['group:Cortical veins', 'group:Middle cerebral artery'];
const LAYERS = ['dura', 'brain', 'ventricles', 'nerves', 'vessels'];

let chosen = OPERATIONS[0];   // the operation picked in the lobby
let who = 'both';             // whose runs the leaderboard shows
let run = null;               // the run in progress, or the last one
let mine = null;              // id of the run just handed in, to point it out on the leaderboard

const operations = {};
/** The bone a real run of this operation left, for the lobby's picture (tools/build_openings.py), or null. */
const opening = (id) => fetch(`data/compete/${id}-opening.bin`, { cache: 'no-cache' })
  .then((r) => (r.ok ? r.arrayBuffer() : null)).then((b) => (b ? new Uint8Array(b) : null)).catch(() => null);
const operation = (id) => operations[id] || (operations[id] = Promise.all([loadOperation(id), opening(id)])
  .then(([op, cut]) => Object.assign(op, { opening: cut }))
  .catch((err) => { delete operations[id]; throw err; }));
const clock = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
const active = () => !!run && !run.ended;

/** An element with text and children; names and usernames only ever go in as text. */
function el(tag, cls, ...kids) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  e.append(...kids.filter((k) => k !== null && k !== undefined));
  return e;
}

// ---------------------------------------------------------------- which screen is up

const RUNNING = '#compete/run';
let lent = false; // the head has been used for a run or a replay, so training needs a fresh page
function route() {
  const hash = location.hash;
  if (active() && hash !== RUNNING) {
    // Back, or a swipe on the trackpad: not a reason to lose a run. Leave does that.
    history.pushState(null, '', RUNNING);
    return note('A run is on. Use Leave to give it up.');
  }
  player.close();
  if (hash.startsWith('#train')) {
    // The cuts and the view from training come back with a fresh page.
    if (lent) location.reload();
    show('app');
    return training().catch((err) => console.warn('Training cannot name what is hurt', err));
  }
  if (hash.startsWith('#compete') || (!hash && /[?&]agent\b/.test(location.search))) {
    const id = hash.split('/')[1];
    if (id === 'watch') return replay(hash.split('/')[2]);
    if (id === 'me') {
      show('compete');
      cancelPreview();
      page('me');
      return mePage.show();
    }
    if (OPERATIONS.includes(id)) chosen = id;
    show('compete');
    page('home');
    return lobby();
  }
  show('splash');
}
/** The lobby's two pages: the operations and leaderboards, or My Account. */
function page(which) {
  $('#lobby-home').hidden = which !== 'home';
  $('#me-page').hidden = which !== 'me';
}
function show(screen) {
  if (screen !== 'compete') cancelPreview();
  document.body.dataset.screen = screen;
  $('#app').inert = screen !== 'app'; // what is behind the other screens is out of reach of the keyboard too
  if (screen !== 'app') { document.body.classList.remove('competing', 'watching'); $('#verdict').hidden = true; }
}
window.addEventListener('hashchange', route);
window.addEventListener('beforeunload', (e) => { if (active()) e.preventDefault(); });

// ---------------------------------------------------------------- training
//
// Training keeps no score and has no Safety bar, but what the tools hurt is named as it happens,
// as in a run. A structure counts as it does in the operation that treats it most seriously,
// and the left side as the right.

const SEVERITY = ['critical+', 'critical', 'major+', 'major', 'orbital', 'minor+', 'minor'];
const NO_CAPS = { dura: Infinity, brain: Infinity, vessels: Infinity, orbit: Infinity };
const mirror = (n) => n.replace(/\b(Left|left|Right|right)\b/g, (w) => ({ Left: 'Right', left: 'right', Right: 'Left', right: 'left' })[w]);
let trainer = null;

async function training() {
  if (trainer) return;
  trainer = { n0: strokes().length, drag: null, dragAt: 0, known: {}, bled: new Set(), waiting: 0, timer: 0 };
  const ops = await Promise.all(OPERATIONS.map(operation));
  const worst = (n) => ops.map((o) => o.structures[n] || 'free').filter((v) => v !== 'free')
    .sort((a, b) => SEVERITY.indexOf(a) - SEVERITY.indexOf(b))[0];
  const structures = {};
  for (const o of ops) for (const n of Object.keys(o.structures)) structures[n] = worst(n) || worst(mirror(n)) || 'free';
  const t = trainer;
  t.op = { id: 'training', structures, retract: [] };
  t.known = harmNow(t).known;
  if (!atlas.hooks.contact) {
    atlas.hooks.contact = (drag) => {
      if (active()) return;
      if (drag !== t.drag) { t.drag = drag; t.dragAt = strokes().length; }
      if (!t.waiting) t.waiting = setTimeout(() => { t.waiting = 0; if (!active()) feel(t); }, 60);
    };
  }
}

/** The harm done in training since it began, and the drag under way if it is not yet logged. */
function harmNow(t) {
  const all = strokes();
  if (all.length < t.n0) { t.n0 = 0; t.known = {}; } // the log was cleared
  const mine = all.slice(t.n0);
  if (t.drag && all.length === t.dragAt) mine.push(live(t.drag));
  const harm = damage(t.op, mine, RULES.pterional, NO_CAPS);
  return { harm, known: Object.fromEntries(harm.items.map((h) => [known(h), h.points])) };
}

/** Name what was hurt just now, if anything was. */
function feel(t) {
  const { harm, known: now } = harmNow(t), before = t.known;
  const grew = (h) => h.points - (before[known(h)] || 0);
  t.known = now;
  if (harm.critical && !t.bled.has(harm.critical.name)) {
    t.bled.add(harm.critical.name);
    return trainNote(`Critical bleeding: ${harm.critical.name}`, 9000);
  }
  const top = harm.items.reduce((a, h) => (!a || grew(h) > grew(a) ? h : a), null);
  if (top && grew(top) > 0.2) trainNote(top.depth ? `${top.name}, ${top.depth.toFixed(1)} mm` : top.name, 5000);
}

function trainNote(text, ms) {
  const box = $('#train-note');
  clearTimeout(trainer.timer);
  box.textContent = text;
  box.hidden = false;
  box.classList.remove('hit'); void box.offsetWidth; box.classList.add('hit');
  trainer.timer = setTimeout(() => { box.hidden = true; }, ms);
}

// ---------------------------------------------------------------- the lobby

for (const id of OPERATIONS) {
  const b = el('button', '', TITLES[id], el('small', '', 'Right side'));
  b.dataset.id = id;
  b.setAttribute('role', 'tab');
  b.onclick = () => { history.replaceState(null, '', `${location.search}#compete/${id}`); chosen = id; lobby(); };
  $('#ops').append(b);
}

async function lobby() {
  const id = chosen;
  for (const b of $('#ops').children) b.setAttribute('aria-selected', b.dataset.id === id);
  $('#op-about').textContent = ABOUT[id];
  const badge = $('#approach-badge');
  if (badge) badge.textContent = `RIGHT ${TITLES[id].toUpperCase()}`;
  showApproachPreview(id);
  board();
  try {
    const op = await operation(id);
    if (id !== chosen) return;
    const goals = [...op.zones.map((z) => [z.title, z.points]), ...(op.flap.points ? [['Bone flap in one piece', op.flap.points]] : [])];
    $('#op-goals').replaceChildren(...goals.map(([t, p]) => el('li', '', t, el('span', '', `${p} points`))));
  } catch (err) {
    $('#op-goals').replaceChildren(el('li', '', `This operation could not be loaded (${err.message}). Try reloading the page.`));
  }
}

async function board() {
  const id = chosen, whose = who, rows = $('#board-rows'), foot = $('#board-note');
  for (const b of $('#board-who').children) b.classList.toggle('on', b.dataset.v === who);
  foot.hidden = shared;
  foot.textContent = unshared;
  let runs;
  try { runs = await leaderboard(id, whose); } catch (err) {
    if (id === chosen && whose === who) rows.replaceChildren(el('p', 'empty', 'The leaderboard could not be reached. Check your connection and choose the operation again.'));
    return;
  }
  if (id !== chosen || whose !== who) return;
  if (!runs.length) {
    rows.replaceChildren(el('p', 'empty', `No ${whose === 'human' ? 'human' : whose === 'agent' ? 'agent' : ''} runs yet. The first one takes the top of the board.`.replace('  ', ' ')));
    return;
  }
  const best = [];
  const head = el('tr', '', ...['', '', 'Surgeon', 'Score', 'Safety', 'Time'].map((t, k) => el('th', k > 2 ? 'num' : '', t)));
  const body = runs.map((r, k) => {
    const over = r.outcome !== 'completed';
    const name = r.player === 'agent'
      ? [el('strong', '', r.nickname || agentName(r)), el('small', 'who-sub', `${r.nickname ? `${agentName(r)} · ` : ''}agent of ${r.username}`)]
      : [el('strong', '', r.username), whose === 'both' ? el('small', 'who-sub', 'human') : null];
    let shot = null;
    if (k < 3 && !over && r.film) {
      shot = watchLink(r, pictures.get(r.id) || null);
      shot.className = 'shot';
      shot.setAttribute('aria-label', `Watch number ${k + 1}`);
      best.push([r, shot]);
    }
    const label = over ? fate(r) : null;
    const scoreTd = el('td', 'num score', r.score.toFixed(1), label ? el('small', 'fate', label) : null);
    if (label) scoreTd.dataset.fate = label;
    const tr = el('tr', `${r.id === mine ? 'mine' : ''} ${over ? 'over' : ''} ${r.film ? 'watchable' : ''}`.trim(),
      el('td', 'num rank-cell', over ? '' : String(k + 1)),
      el('td', 'shot-cell', shot),
      el('td', 'who', ...name.filter(Boolean)),
      scoreTd,
      el('td', 'num', over ? '' : r.health.toFixed(1)),
      el('td', 'num', clock(r.seconds)));
    if (r.film) {
      tr.tabIndex = 0;
      tr.setAttribute('role', 'link');
      tr.setAttribute('aria-label', `Watch ${r.nickname || (r.player === 'agent' ? agentName(r) : r.username)}, score ${r.score.toFixed(1)}`);
      tr.addEventListener('click', (e) => {
        if (e.target.closest('a')) return;
        location.hash = `#compete/watch/${r.id}`;
      });
      tr.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          location.hash = `#compete/watch/${r.id}`;
        }
      });
    }
    return tr;
  });
  rows.replaceChildren(el('table', '', el('thead', '', head), el('tbody', '', ...body)));
  photographs(best);
}

/** The check mark of a run handed in under an account: whose it says it is, it is. */
export function checkMark(r) {
  if (!r.verified) return null;
  const t = el('span', 'tick', '✓');
  t.title = 'Handed in from a signed-in account';
  t.setAttribute('aria-label', 'signed-in account');
  return t;
}

/** Why a run ended with zero: a critical-bleed row keeps the safety it had left; an empty bar left none. */
export const fate = (r) => (r.health > 0 ? 'Critical bleed' : 'Safety ran out');
/** An agent's model, as it gave it. */
export const agentName = (r) => r.model || 'Agent';
/** The agent with its nickname first, when its person gave it one. */
export const agentFull = (r) => (r.nickname ? `${r.nickname} · ${agentName(r)}` : agentName(r));

const watchLink = (r, ...kids) => Object.assign(el('a', '', ...kids), { href: `#compete/watch/${r.id}` });

/** Small pictures of the best three, as each left the head, drawn here from the recordings. */
const pictures = new Map();
const idleYield = (ms = 80) => new Promise((resolve) => {
  if (typeof requestIdleCallback === 'function') requestIdleCallback(() => resolve(), { timeout: ms + 250 });
  else setTimeout(resolve, ms);
});

const PREVIEW_W = 1200, PREVIEW_H = 600;
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
const cutCache = new Map(); // op.id -> { box, data } precomputed fleck-free carve sub-volume
let previewToken = 0, previewRaf = 0, previewSession = null, previewPose = null, previewOp = null;
let previewSettled = Promise.resolve(), resolvePreviewSettled = null;

function stopPreviewLoop() {
  if (previewRaf) { cancelAnimationFrame(previewRaf); previewRaf = 0; }
  if (resolvePreviewSettled) { const r = resolvePreviewSettled; resolvePreviewSettled = null; r(); }
}

function cancelPreview() {
  previewToken++;
  stopPreviewLoop();
  if (previewSession) { previewSession.close(); previewSession = null; }
}

function opPreviewBox(carve, op) {
  const nx = carve.nx, ny = carve.ny, nz = carve.nz, sl = nx * ny;
  let x0 = nx, y0 = ny, z0 = nz, x1 = 0, y1 = 0, z1 = 0;
  if (op.opening) {
    const s = op.opening;
    for (let at = 0; at < s.length;) {
      const i = s[at] + s[at + 1] * 256 + s[at + 2] * 65536 + s[at + 3] * 16777216, n = s[at + 4];
      at += 5 + n;
      const x = i % nx, y = ((i / nx) | 0) % ny, z = (i / sl) | 0;
      if (x < x0) x0 = x; if (x + n - 1 > x1) x1 = x + n - 1;
      if (y < y0) y0 = y; if (y > y1) y1 = y;
      if (z < z0) z0 = z; if (z > z1) z1 = z;
    }
    return x0 > x1 ? null : { x0, y0, z0, x1, y1, z1 };
  }
  for (const zone of op.zones) {
    const cells = zone.at;
    for (let k = 0; k < cells.length; k++) {
      const i = cells[k];
      const z = (i / sl) | 0, rem = i - z * sl, y = (rem / nx) | 0, x = rem - y * nx;
      if (x < x0) x0 = x; if (x > x1) x1 = x;
      if (y < y0) y0 = y; if (y > y1) y1 = y;
      if (z < z0) z0 = z; if (z > z1) z1 = z;
    }
  }
  if (x0 > x1) return null;
  return {
    x0: Math.max(1, x0 - 3), y0: Math.max(1, y0 - 3), z0: Math.max(1, z0 - 3),
    x1: Math.min(nx - 2, x1 + 3), y1: Math.min(ny - 2, y1 + 3), z1: Math.min(nz - 2, z1 + 3),
  };
}

/**
 * Carve an operation's target bone zones cleanly into `carve` and cache the compact `{ box, data }`
 * sub-volume per operation so subsequent approach switches upload in ~0.5 ms with zero jank.
 * Dilates 2 voxels into adjacent air / grazing outer-and-inner surface cells (label === 0 and
 * not dense keep-bone) so surface mesh triangles never drop below the 0.5 trilinear discard
 * threshold, while stopping crisply at intact perimeter bone (label === 1 / >= 100 / dense solid).
 */
function cutApproach(carve, renderer, op) {
  // The picture is the end of a real run, its flap cut with the craniotome. Taking out the zones
  // below is only for when that could not be loaded: their edges look ground away.
  if (op.opening) { apply(carve, renderer, [op.opening]); return; }
  const cached = cutCache.get(op.id);
  if (cached) {
    atlas.grid.showSolid(renderer, cached.box);
    carve.writeBox(cached.box, cached.data);
    carve.markChanged(cached.box);
    carve.upload(renderer, cached.box);
    return;
  }
  const b = opPreviewBox(carve, op);
  if (!b) return;
  atlas.grid.showSolid(renderer, b);
  const label = op.label, solid = carve.solid.image.data, d = carve.data;
  const nx = carve.nx, ny = carve.ny, sl = nx * ny;
  for (const zone of op.zones) {
    const cells = zone.at;
    for (let k = 0; k < cells.length; k++) d[cells[k]] = 255;
  }
  // Close 1-voxel interior suture pinholes surrounded on opposing sides by removed bone.
  const closeIdx = [];
  for (let z = b.z0; z <= b.z1; z++) {
    for (let y = b.y0; y <= b.y1; y++) {
      let i = b.x0 + y * nx + z * sl;
      for (let x = b.x0; x <= b.x1; x++, i++) {
        if (d[i] === 255 || label[i] >= 100) continue;
        if ((d[i - 1] === 255 && d[i + 1] === 255)
          || (d[i - nx] === 255 && d[i + nx] === 255)
          || (d[i - sl] === 255 && d[i + sl] === 255)) {
          closeIdx.push(i);
        }
      }
    }
  }
  for (let k = 0; k < closeIdx.length; k++) d[closeIdx[k]] = 255;

  // Expand 26-connected into adjacent air / grazing surface cells so outer & inner table
  // mesh faces stay strictly above the 0.5 discard isosurface (eliminates bone flecks).
  const dilateAir = (maxSolid) => {
    const add = [];
    for (let z = b.z0; z <= b.z1; z++) {
      for (let y = b.y0; y <= b.y1; y++) {
        let i = b.x0 + y * nx + z * sl;
        for (let x = b.x0; x <= b.x1; x++, i++) {
          if (d[i] === 255 || label[i] !== 0 || solid[i] >= maxSolid) continue;
          let hit = false;
          for (let dz = -1; dz <= 1 && !hit; dz++) {
            for (let dy = -1; dy <= 1 && !hit; dy++) {
              const row = i + dz * sl + dy * nx;
              if (d[row - 1] === 255 || d[row] === 255 || d[row + 1] === 255) hit = true;
            }
          }
          if (hit) add.push(i);
        }
      }
    }
    for (let k = 0; k < add.length; k++) d[add[k]] = 255;
  };
  dilateAir(192);
  dilateAir(64);

  cutCache.set(op.id, { box: b, data: carve.copyBox(b) });
  carve.markChanged(b);
  carve.upload(renderer, b);
}

const sceneOf = (op) => ({
  show: [...op.show, ...SURFACE],
  hide: ['dura'],
  cut: (carve) => cutApproach(carve, atlas.renderer, op),
});

const lerp = (a, b, t) => a + (b - a) * t;
function blendPose(a, b, e) {
  const pull = Math.min(42, Math.abs(b.az - a.az) * 0.4) * Math.sin(Math.PI * e);
  return {
    az: lerp(a.az, b.az, e),
    el: lerp(a.el, b.el, e),
    target: [lerp(a.target[0], b.target[0], e), lerp(a.target[1], b.target[1], e), lerp(a.target[2], b.target[2], e)],
    dist: lerp(a.dist, b.dist, e) + pull,
  };
}

let prewarmingCuts = false;
function prewarmOps() {
  if (prewarmingCuts) return;
  prewarmingCuts = true;
  (async () => {
    for (const other of OPERATIONS) {
      if (cutCache.has(other)) continue;
      await previewSettled;
      await idleYield(150);
      if (document.body.dataset.screen !== 'compete' || active()) break;
      const otherOp = await operation(other).catch(() => null);
      if (otherOp && previewSession && document.body.dataset.screen === 'compete' && !active()) {
        await idleYield(150);
        if (previewSession && document.body.dataset.screen === 'compete' && !active()) {
          const b = opPreviewBox(atlas.carve, otherOp);
          if (b) atlas.grid.showSolid(atlas.renderer, b);
        }
      }
    }
    prewarmingCuts = false;
  })();
}

/**
 * Render the 2x-Retina WebGL specimen window and smoothly orbit the live 3D camera between
 * approaches at 60 fps. Keeps the preview session warm while in Compete (zero resize/teardown
 * stalls between tab clicks) and stops rAF (0% idle GPU) once landed; closes cleanly on exit.
 */
async function showApproachPreview(id) {
  const out = $('#approach-canvas');
  if (!out) return;
  const mine = ++previewToken;
  stopPreviewLoop();
  previewSettled = new Promise((r) => { resolvePreviewSettled = r; });
  try {
    const [op] = await Promise.all([operation(id), atlas.ready]);
    if (mine !== previewToken || id !== chosen || document.body.dataset.screen !== 'compete') {
      if (mine === previewToken) stopPreviewLoop();
      return;
    }
    const ctx = out.getContext('2d');
    const to = PREVIEW_VIEWS[id] || op.view;
    const from = previewPose
      ? { ...previewPose, target: [...previewPose.target] }
      : { az: to.az + 16, el: to.el - 4, target: [...to.target], dist: to.dist + 26 };
    const startOp = (previewOp && previewOp.id !== op.id) ? previewOp : op;
    if (!previewSession) {
      previewSession = atlas.openPreview(sceneOf(startOp), PREVIEW_W, PREVIEW_H);
      previewOp = startOp;
    }
    const samePose = Math.abs(to.az - from.az) < 0.2 && Math.abs(to.el - from.el) < 0.2;
    if (reducedMotion.matches || samePose) {
      if (previewOp?.id !== op.id) previewSession.setScene(sceneOf(op));
      previewSession.draw(() => look(to), ctx);
      previewPose = { ...to, target: [...to.target] };
      previewOp = op;
      out.classList.add('on');
      stopPreviewLoop();
      prewarmOps();
      return;
    }
    let swapped = previewOp?.id === op.id;
    const span = Math.max(Math.abs(to.az - from.az), Math.abs(to.el - from.el) * 1.4);
    const ms = Math.min(920, Math.max(460, span * 9));
    const t0 = performance.now();
    const step = (now) => {
      if (mine !== previewToken || document.body.dataset.screen !== 'compete') return;
      const t = Math.min(1, Math.max(0, (now - t0) / ms));
      const e = t < 0.5 ? 4 * t ** 3 : 1 - (2 - 2 * t) ** 3 / 2;
      if (!swapped && t >= 0.42) {
        swapped = true;
        previewSession.setScene(sceneOf(op));
        previewOp = op;
      }
      const pose = blendPose(from, to, e);
      previewSession.draw(() => look(pose), ctx);
      previewPose = pose;
      if (!out.classList.contains('on')) out.classList.add('on');
      if (t < 1) {
        previewRaf = requestAnimationFrame(step);
      } else {
        if (!swapped) { previewSession.setScene(sceneOf(op)); previewOp = op; }
        previewPose = { ...to, target: [...to.target] };
        previewRaf = 0;
        stopPreviewLoop();
        prewarmOps();
      }
    };
    step(t0);
  } catch (err) {
    console.warn(`No preview for ${id}`, err);
    if (mine === previewToken) stopPreviewLoop();
  }
}

function photographs(rows) {
  rows.reduce((before, [r, frame]) => before.then(async () => {
    if (pictures.has(r.id)) return;
    const [op, { evidence }] = await Promise.all([operation(r.surgery), load(r.id), atlas.ready]);
    await previewSettled;
    await idleYield(120); // let the lobby camera orbit & input breathe between WebGL snapshots
    await previewSettled;
    if (!frame.isConnected || document.body.dataset.screen !== 'compete' || previewRaf) return;
    // Close any idle preview session briefly so photograph() owns the renderer cleanly.
    if (previewSession) { previewSession.close(); previewSession = null; }
    const { steps } = read(evidence, atlas.carve);
    const picture = atlas.photograph({
      show: [...op.show, ...SURFACE], hide: ['dura'], place: () => look(PICTURES[op.id]),
      cut: (carve) => apply(carve, atlas.renderer, steps.map((s) => s.cut)),
    }, 288, 192);
    pictures.set(r.id, picture);
    frame.append(picture);
  }).catch((err) => { console.warn(`No picture of run ${r.id}`, err); }), Promise.resolve());
}

function seg(sel, pick) {
  $(sel).addEventListener('click', (e) => { if (e.target.dataset.v) pick(e.target.dataset.v); });
}
seg('#board-who', (v) => { who = v; board(); });
const HINTS = {
  human: 'The run is recorded, so others can watch it from the leaderboard. Dry run scores the same way but sends nothing to the leaderboard.',
  agent: 'Open the agent instructions or copy the ready-to-paste prompt. Your agent operates through window.pterion and appears on the leaderboard with its model and your username.',
};
let as = 'human';
function enterAs(v) {
  as = v;
  for (const b of $('#enter-as').children) b.classList.toggle('on', b.dataset.v === v);
  $('#enter-human').hidden = v !== 'human';
  $('#enter-agent').hidden = v !== 'agent';
  $('#enter-hint').textContent = HINTS[v];
  nicknameShown();
}
/** An agent sent from an account may be given a nickname, kept here for next time. */
function nicknameShown() { $('#nickname-row').hidden = !(as === 'agent' && signedUp()); }
try { $('#nickname').value = localStorage.getItem('pterion-nickname') || ''; } catch { /* private window */ }
function nickname() {
  if (!signedUp()) return '';
  const v = $('#nickname').value.replace(/\s+/g, ' ').trim();
  try { localStorage.setItem('pterion-nickname', v); } catch { /* private window */ }
  return v;
}

// ---------------------------------------------------------------- accounts in the lobby

const signedUp = () => account.me.signedIn && !!account.me.username;
/** The top right corner and the username line follow whoever is signed in. */
function accountShown(m) {
  const slot = $('#account-slot');
  slot.hidden = !account.accounts;
  $('#account-hint').hidden = !account.accounts || !m.ready || m.signedIn;
  const input = $('#username'), as_ = $('#signed-as');
  input.hidden = signedUp();
  input.required = !signedUp();
  as_.hidden = !signedUp();
  $('label[for=username]').textContent = signedUp() ? 'Operating as' : 'Username';
  if (signedUp()) {
    as_.replaceChildren(el('strong', '', m.username, checkMark({ verified: true })), el('span', 'hint', 'Your account'));
  }
  nicknameShown();
  if (!account.accounts) return;
  if (!m.ready) { slot.replaceChildren(); return; }
  if (!m.signedIn) {
    const b = el('button', 'btn sm account-in', 'Sign in');
    b.type = 'button';
    b.onclick = () => account.signIn();
    slot.replaceChildren(b);
    return;
  }
  const face = m.image ? Object.assign(el('img', 'account-face'), { src: m.image, alt: '', referrerPolicy: 'no-referrer' })
    : el('span', 'account-face', (m.username || m.email || '?').trim().charAt(0).toUpperCase());
  const a = el('a', 'account-button', face, el('span', 'account-name', m.username || 'Choose a username'));
  a.href = '#compete/me';
  a.title = 'My account';
  slot.replaceChildren(a);
  if (m.error) a.title = m.error;
}
account.onChange(accountShown);
account.onChange((m) => { if (m.ready && m.signedIn && m.username === null && !m.error) askName(); });
accountShown(account.me);
$('#account-hint-in').addEventListener('click', () => account.signIn());

// Choosing a username: right after signing up, and from My Account.
const nameDialog = $('#name-dialog');
let asked_ = false;
export function askName({ change = false } = {}) {
  if (nameDialog.open || (!change && asked_)) return;
  asked_ = true;
  const guess = (() => { try { return localStorage.getItem('pterion-username') || ''; } catch { return ''; } })();
  $('#name-dialog-title').textContent = change ? 'Change your username' : 'Choose your username';
  $('#name-dialog-text').textContent = change
    ? 'Your runs move with you: the leaderboards show them under the new name. The old one is free for others.'
    : 'It is shown on the leaderboards with a check mark, and nobody else can use it. You can change it later.';
  $('#name-input').value = account.me.username || guess;
  $('#name-error').textContent = '';
  nameDialog.showModal();
  $('#name-input').select();
}
$('#name-cancel').addEventListener('click', () => nameDialog.close());
$('#name-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const btn = $('#name-save'), name = $('#name-input').value.trim();
  btn.disabled = true;
  try {
    await account.claim(name);
    nameDialog.close();
    board();
  } catch (err) {
    $('#name-error').textContent = `${err.message.charAt(0).toUpperCase()}${err.message.slice(1)}.`;
  }
  btn.disabled = false;
});
mePage.install({ titles: TITLES, askName, board, tick: checkMark, fate: (r) => fate(r), agentName: (r) => agentFull(r) });
seg('#enter-as', enterAs);

try { $('#username').value = localStorage.getItem('pterion-username') || ''; } catch { /* private window */ }
/** The username typed in, kept for next time; empty (with validation shown) if there is none. */
function username() {
  if (signedUp()) return account.me.username;
  const input = $('#username'), name = input.value.trim();
  if (!name) {
    input.value = '';
    $('#enter-form').reportValidity();
    input.focus();
    return '';
  }
  try { localStorage.setItem('pterion-username', name); } catch { /* private window */ }
  return name;
}

/** False, with the reason shown, when a guest has typed a name an account holds. */
async function free(name) {
  if (signedUp() || !(await account.taken(name))) return true;
  $('#enter-hint').textContent = `${name} belongs to an account. Sign in to use it, or choose another name.`;
  $('#username').focus();
  return false;
}

async function launchHuman(btn, { dryRun = false } = {}) {
  // A dry run is not listed anywhere, so it needs no name.
  const name = dryRun ? (username.typed() || 'dry run') : username();
  if (!name) return;
  const idle = btn.textContent;
  btn.disabled = true;
  if (!dryRun && !(await free(name))) { btn.disabled = false; return; }
  btn.textContent = 'Getting the head ready';
  try { await start({ surgery: chosen, player: 'human', username: name, dryRun }); } catch (err) {
    $('#op-about').textContent = `The run could not start: ${err.message}`;
  }
  btn.disabled = false;
  btn.textContent = idle;
}
username.typed = () => (signedUp() ? account.me.username : $('#username').value.trim());
/** The account's agent key, for prompts, when someone signed in is sending an agent. */
async function keyFor() {
  if (!signedUp()) return null;
  try { return await account.agentKey(); } catch (err) {
    $('#enter-hint').textContent = `No agent key could be made (${err.message}). The prompt goes without one.`;
    return null;
  }
}
$('#enter-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  if (as === 'agent') {
    const name = username();
    if (name && await free(name)) openAgentDialog(name, await keyFor(), nickname());
    return;
  }
  launchHuman($('#start'));
});
$('#dry-run').addEventListener('click', (e) => launchHuman(e.currentTarget, { dryRun: true }));

const manualAt = () => new URL('compete/agents.md', location.href.split(/[?#]/)[0]).href;
const task = (name, key, nick) => `a right ${TITLES[chosen].toLowerCase()} approach (surgery: ${JSON.stringify(chosen)}), as the agent of ${JSON.stringify(name)}${key ? `, with my agent key ${JSON.stringify(key)} (give it to pterion.start as key, in place of a username)${nick ? ` and the nickname ${JSON.stringify(nick)} (give it as nickname)` : ''}` : ' (that is the username to give)'}`;
const promptText = (name, key, nick) => `Read ${manualAt()} and follow it to perform ${task(name, key, nick)} in Pterion's competition.`;

async function copyText(text, btn, idleText) {
  let ok = false;
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(text);
      ok = true;
    }
  } catch { /* fallback below */ }
  if (!ok) {
    const ta = Object.assign(document.createElement('textarea'), { value: text });
    ta.style.cssText = 'position:fixed;opacity:0;pointer-events:none';
    document.body.append(ta);
    ta.select();
    try { ok = document.execCommand('copy'); } catch { ok = false; }
    ta.remove();
  }
  if (!ok) {
    clearTimeout(btn._copyTimer);
    btn.textContent = 'Copy failed';
    btn._copyTimer = setTimeout(() => { btn.textContent = idleText; }, 2200);
    return false;
  }
  clearTimeout(btn._copyTimer);
  btn.textContent = 'Copied ✓';
  btn.classList.add('copied');
  btn._copyTimer = setTimeout(() => { btn.textContent = idleText; btn.classList.remove('copied'); }, 2000);
  return true;
}

/** Unwrap hard-wrapped intra-paragraph & list continuation newlines so <pre> wraps cleanly at any width. */
function unwrapMarkdown(md) {
  const out = [];
  let inPara = false, inFence = false;
  for (const raw of md.replace(/\r\n?/g, '\n').split('\n')) {
    if (/^```/.test(raw)) { inFence = !inFence; out.push(raw); inPara = false; continue; }
    if (inFence) { out.push(raw); continue; }
    if (!raw.trim()) { out.push(''); inPara = false; continue; }
    if (/^(?:#|\||>|---+$)/.test(raw) || (!inPara && /^ {4}/.test(raw))) {
      out.push(raw); inPara = false; continue;
    }
    if (/^\s*(?:[-*]|\d+\.)\s/.test(raw)) {
      out.push(raw); inPara = true; continue;
    }
    if (inPara && out.length) out[out.length - 1] += ` ${raw.trim()}`;
    else { out.push(raw); inPara = true; }
  }
  return out.join('\n');
}

let manualCache = null;
async function loadManualText(name, key, nick) {
  if (!manualCache) {
    const res = await fetch('compete/agents.md', { cache: 'no-cache' });
    if (!res.ok) throw new Error(res.status);
    manualCache = unwrapMarkdown(await res.text());
  }
  return `> **Your task:** ${task(name, key, nick)}.\n\n${manualCache}`;
}

const agentDialog = $('#agent-dialog');
let dialogState = { prompt: '', manual: '', name: '' };

async function refreshAgentDialog(name, key, nick) {
  const prompt = promptText(name, key, nick);
  dialogState = { prompt, manual: '', name };
  $('#agent-target-op').textContent = `Right ${TITLES[chosen]} approach`;
  $('#agent-target-slug').textContent = chosen;
  $('#agent-target-user').textContent = `${key && nick ? `${nick}, ` : ''}agent of ${name}`;
  $('#agent-prompt-text').textContent = prompt;
  $('#agent-manual-text').textContent = 'Loading agents.md…';
  $('#dialog-copy-manual').disabled = $('#dialog-download-manual').disabled = true;
  try {
    const text = await loadManualText(name, key, nick);
    if (dialogState.prompt !== prompt) return;
    dialogState.manual = text;
    $('#agent-manual-text').textContent = text;
    $('#dialog-copy-manual').disabled = $('#dialog-download-manual').disabled = false;
  } catch (err) {
    $('#agent-manual-text').textContent = `Could not load compete/agents.md (${err.message}).`;
  }
}

async function openAgentDialog(name, key, nick) {
  if (agentDialog && typeof agentDialog.showModal === 'function') {
    agentDialog.showModal();
    agentDialog.scrollTop = 0;
  }
  await refreshAgentDialog(name, key, nick);
}

$('#agent-dialog-close')?.addEventListener('click', () => agentDialog.close());
agentDialog?.addEventListener('click', (e) => { if (e.target === agentDialog) agentDialog.close(); });
$('#dialog-copy-prompt')?.addEventListener('click', (e) => copyText(dialogState.prompt, e.currentTarget, 'Copy prompt'));
$('#dialog-copy-manual')?.addEventListener('click', (e) => dialogState.manual && copyText(dialogState.manual, e.currentTarget, 'Copy manual'));
$('#dialog-download-manual')?.addEventListener('click', () => {
  if (!dialogState.manual) return;
  const a = Object.assign(document.createElement('a'), {
    href: URL.createObjectURL(new Blob([dialogState.manual], { type: 'text/markdown' })),
    download: 'agents.md',
  });
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
});

$('#copy-prompt').addEventListener('click', async (e) => {
  const btn = e.currentTarget, name = username();
  if (!name || !(await free(name))) return;
  copyText(promptText(name, await keyFor(), nickname()), btn, 'Copy prompt');
});
enterAs('human');

// ---------------------------------------------------------------- a run

/** The head and the bar across the top, for a run or a replay of one. */
function stage(op, ...titleNodes) {
  cancelPreview();
  player.close();
  document.body.classList.remove('watching');
  atlas.beginCompete(op.show);
  look(op.view);
  lent = true;
  show('app');
  document.body.classList.add('competing');
  $('#app').classList.add('no-sidebar');
  $('#hud').hidden = false;
  $('#verdict').hidden = true;
  $('#hud-op').replaceChildren(...titleNodes);
  note('');
}

let asked = 0;
async function replay(id) {
  const mineNow = ++asked;
  show('app');
  try {
    const { run: r, evidence } = await load(id || '');
    const op = await operation(r.surgery);
    await atlas.ready;
    if (mineNow !== asked || location.hash !== `#compete/watch/${id}`) return; // left again while it loaded
    chosen = r.surgery;
    stage(op, r.player === 'agent' ? `${agentFull(r)}, agent of ${r.username}` : r.username);
    document.body.classList.add('watching');
    player.open({ run: r, evidence, op, layers: LAYERS, show: ({ seconds: s, health, progress, said }) => {
      $('#hud-clock').textContent = clock(s);
      gauges(health, progress);
      pills();
      $('#hud-note').textContent = said;
    } });
  } catch (err) {
    if (mineNow !== asked) return;
    player.close();
    history.replaceState(null, '', `${location.search}#compete/${chosen}`);
    show('compete');
    await lobby();
    $('#board-note').hidden = false;
    $('#board-note').textContent = `That run cannot be played: ${err.message}.`;
  }
}
$('#player-close').addEventListener('click', () => { location.hash = `#compete/${chosen}`; });

/**
 * Begin a run. `player` is 'human' or 'agent'; `dryRun` runs full local scoring without
 * submission. `key` is an agent's key to its person's account (agent.js has checked it).
 */
export async function start({ surgery, player, username, model = null, dryRun = false, key = null, nickname = null }) {
  if (active()) throw new Error('A run is already on.');
  const op = await operation(surgery);
  await atlas.ready;
  chosen = surgery;
  if (dryRun) stage(op, op.title, el('span', 'hud-dry-badge', 'Dry run'));
  else stage(op, op.title);
  run = {
    op, player, username, model, dryRun: !!dryRun, key, nickname: key ? nickname : null,
    // A run handed in while signed in goes under the account; one with a key under the key's.
    account: !key && signedUp() ? account.me.id : null,
    t0: performance.now(), ended: false, left: HEALTH, health: HEALTH, progress: 0,
    harm: null, stray: { lost: {}, items: [] }, known: {}, film: [], moves: new Recorder(), done: null,
  };
  history.pushState(null, '', location.search + RUNNING);
  $('#hud-leave').disabled = false;
  $('#hud-finish').title = dryRun ? 'Hand in dry run for local score (not submitted)' : `Opens at ${HAND_IN} progress`;
  atlas.hooks.contact = (drag) => { run.drag = drag; watch(); };
  atlas.hooks.tool = (tool, r, a, b, on) => { if (!run.moves.now) glance(true); run.moves.tool(ms(), tool, r, a, b, on); watch(); };
  atlas.hooks.dura = (from, to, r) => run.moves.dura(ms(), from, to, r);
  atlas.hooks.stroke = (op_, holes) => { record(op_, holes); run.drag = null; if (active()) { run.stray = strayBone(op, atlas.carve, atlas.grid); weigh(); } };
  tick();
  note(dryRun ? 'Dry run — hand in any time to see your local score.' : `You can hand in once progress reaches ${HAND_IN}.`);
  clearInterval(run.timer);
  run.timer = setInterval(tick, 250);
  clearInterval(run.glances);
  run.glances = setInterval(glance, 50);
  return run;
}

const ms = () => seconds() * 1000;
/** Note where the surgeon is looking, for the replay. `sure` also between two looks. */
function glance(sure) {
  if (active()) run.moves.look(ms(), atlas.camera, atlas.controls.target, LAYERS.filter((l) => atlas.state.layers[l]), sure === true);
}
atlas.controls.addEventListener('change', () => glance()); // a page in the background has few timers, but this comes with every move

/** Keep a stroke for the replay (see film.js): the bone it took, the dura it opened, and how the tool moved. */
function record(cut, holes) {
  run.film.push({
    t: Math.round(seconds() * 10) / 10, n: strokes().length, cut: encode(atlas.carve, cut), ...(holes ? { dura: encode(atlas.torn, holes) } : {}),
    ...run.moves.end(ms()),
  });
}

/** Put the camera by bearing: az 90 is the patient's right side, 0 the front, 180 the back; el is up. */
function look({ az, el: up, target, dist }) {
  const a = az * Math.PI / 180, e = up * Math.PI / 180;
  atlas.controls.target.set(...target);
  atlas.camera.position.set(target[0] - Math.sin(a) * Math.cos(e) * dist, target[1] + Math.sin(e) * dist, target[2] + Math.cos(a) * Math.cos(e) * dist);
  atlas.camera.up.set(0, 1, 0);
  atlas.camera.lookAt(atlas.controls.target);
  atlas.controls.update();
}

const strokes = () => atlas.log.events.filter((e) => e.type === 'stroke');
export const seconds = () => (run ? (run.ended || performance.now()) - run.t0 : 0) / 1000;

/** During a stroke: work the bars out again, but not more often than the eye can follow. */
let waiting = 0;
function watch() {
  if (waiting || !active()) return;
  waiting = setTimeout(() => { waiting = 0; if (active()) weigh(); }, 60);
}

/** A stroke still under way, as damage() takes it. */
const live = (drag) => ({
  tool: drag.tool, removed: {}, torn: drag.torn,
  contacts: [...drag.contacts].map(([p, h]) => ({ name: p.name, kind: p.kind, group: p.group, depth: h.depth, shown: h.shown })),
});

const known = (h) => (h.heading === 'stray' || h.heading === 'dura' ? h.heading : h.name); // these names carry an amount

/** Work out both bars as they stand now, show them, and end the run if a great artery is open. */
function weigh() {
  const all = strokes();
  if (run.drag) all.push(live(run.drag));
  const harm = run.harm = damage(run.op, all);
  const left = Math.min(run.left, unharmed(harm, run.stray)); // the health but for the time
  const health = healthAt(left, seconds()), bar = $('#hud-health');
  const items = [...harm.items, ...run.stray.items];
  if (left < run.left - 0.2) {
    bar.classList.remove('hit'); void bar.offsetWidth; bar.classList.add('hit');
    // Name what was hurt just now, not the worst so far.
    const grew = (h) => h.points - (run.known[known(h)] || 0);
    const top = items.reduce((a, h) => (!a || grew(h) > grew(a) ? h : a), null);
    if (top) note(top.depth ? `${top.name}, ${top.depth.toFixed(1)} mm` : top.name, true);
  }
  run.known = Object.fromEntries(items.map((h) => [known(h), h.points]));
  if (left !== run.left) run.moves.hurt(ms(), left);
  run.left = left;
  if (!harm.critical) run.lastSafety = health;
  run.health = harm.critical ? 0 : health;
  run.progress = harm.critical ? 0 : progressOf(run.op, atlas.carve, strokes()).progress;
  gauges(run.health, run.progress);
  $('#hud-finish').disabled = !run.dryRun && !ready();
  // A great artery opened, or safety run out: the run is over, with zero.
  if (harm.critical || health <= 0) end('critical');
}
/** Enough has been done to hand the run in. Goes by the number on the bar. */
const ready = () => Number(run.progress.toFixed(1)) >= HAND_IN;

/** Both bars across the top. The score is the two numbers added up. */
function gauges(health, progress) {
  for (const [id, name, v, of] of [['#hud-health', 'Safety', health, HEALTH], ['#hud-progress', 'Progress', progress, PROGRESS]]) {
    const bar = $(id);
    bar.firstElementChild.style.width = `${100 * v / of}%`;
    bar.lastElementChild.textContent = `${name} ${v.toFixed(1)}`;
    bar.setAttribute('aria-valuenow', v.toFixed(1));
  }
  $('#hud-health').classList.toggle('hurt', health < 0.75 * HEALTH && health >= 0.4 * HEALTH);
  $('#hud-health').classList.toggle('bad', health < 0.4 * HEALTH);
}

let noteTimer = 0;
function note(text, alert = false) {
  clearTimeout(noteTimer);
  const elNote = $('#hud-note');
  elNote.textContent = text;
  elNote.classList.toggle('alert', !!alert);
  if (text) noteTimer = setTimeout(() => { elNote.textContent = ''; elNote.classList.remove('alert'); }, 5000);
}

function tick() {
  if (!active()) return;
  const s = seconds();
  $('#hud-clock').textContent = clock(s);
  pills();
  weigh(); // time drains health
  if (active() && s >= TIME_LIMIT) end('completed');
}
function pills() {
  for (const b of $('#hud-layers').querySelectorAll('button')) b.classList.toggle('on', atlas.state.layers[b.dataset.v]);
}
$('#hud-layers').addEventListener('click', (e) => {
  if (!LAYERS.includes(e.target.dataset.v)) return;
  $(`#layer-${e.target.dataset.v}`).click();
  pills();
});

/** A button that has to be pressed twice. */
function twice(sel, ask, act) {
  const b = $(sel), text = b.textContent;
  let timer = 0;
  const calm = () => { clearTimeout(timer); timer = 0; b.textContent = text; };
  b.addEventListener('click', () => {
    if (timer) { calm(); act(); return; }
    b.textContent = ask;
    timer = setTimeout(calm, 3000);
  });
}
twice('#hud-finish', 'Hand in now?', () => handIn().catch((err) => note(err.message)));
twice('#hud-leave', 'Give this run up?', () => {
  stop();
  location.hash = `#compete/${chosen}`;
});

function stop() {
  run.ended = performance.now();
  clearInterval(run.timer);
  clearInterval(run.glances);
  atlas.state.locked = true;
  atlas.hooks.contact = atlas.hooks.stroke = atlas.hooks.tool = atlas.hooks.dura = null;
  $('#hud-finish').disabled = $('#hud-leave').disabled = true;
}

/** The surgeon hands the run in, which takes HAND_IN progress. The time limit does not ask. */
export async function handIn() {
  if (active()) {
    weigh();
    if (active() && !run.dryRun && !ready()) throw new Error(`Progress is ${run.progress.toFixed(1)}. A run can be handed in from ${HAND_IN}.`);
  }
  return end('completed');
}

/** End the run, score it, put it on the leaderboard and give the verdict. Resolves to the result. */
export function end(outcome) {
  if (!run) return Promise.reject(new Error('There is no run.'));
  if (run.done) return run.done;
  stop();
  const r = run;
  // This may have been called from inside a stroke: let that finish, then take the tool away.
  r.done = new Promise((resolve) => { setTimeout(resolve, 0); }).then(async () => {
    atlas.hooks.stroke = record;
    atlas.endStroke();
    atlas.hooks.stroke = null;
    atlas.setTool('pointer');
    const all = strokes();
    // The last moments of a stroke can do more harm than was weighed while it was on.
    if (outcome === 'completed' && damage(r.op, all).critical) outcome = 'critical';
    const at = { carve: atlas.carve, grid: atlas.grid, strokes: all, seconds: (r.ended - r.t0) / 1000 };
    let result = evaluate(r.op, { ...at, outcome });
    if (outcome === 'completed' && result.health <= 0) result = evaluate(r.op, { ...at, outcome: outcome = 'critical' }); // nothing was left of safety
    r.result = result;
    r.health = result.health; r.progress = result.progress;
    gauges(result.health, result.progress); // the bars stop at what was scored
    verdict(result);
    const said = $('#verdict-saved');
    if (r.dryRun) {
      said.textContent = 'Dry run — scored locally and not submitted to the leaderboard.';
      return { ...result, dryRun: true, saved: said.textContent };
    }
    const row = {
      surgery: result.surgery, rules: RULES[result.surgery], player: r.player, username: r.username, model: r.model,
      ...(r.nickname ? { nickname: r.nickname } : {}), score: result.score, health: result.health, seconds: result.seconds, outcome,
    };
    // A run ended by a great artery keeps the safety it still had then, so that the board can tell
    // it from one whose safety ran out (0). The score is zero either way.
    if (result.critical) row.health = Math.max(0.1, Math.round((r.lastSafety ?? HEALTH) * 10) / 10);
    const { carve } = atlas;
    const evidence = { result, events: [...atlas.log.events], film: { grid: { size: [carve.nx, carve.ny, carve.nz], min: carve.min.toArray() }, steps: r.film, live: r.moves.out() } };
    let as_ = {};
    if (r.key) as_ = { key: r.key };
    else if (r.account) {
      const token = account.me.id === r.account ? await account.token().catch(() => null) : null;
      if (token) as_ = { token, id: r.account };
    }
    try {
      mine = (await submit(row, evidence, as_)).id;
      said.textContent = shared ? 'On the leaderboard.' : `Kept in this browser. ${unshared}`;
    } catch (err) {
      mine = (await keep(row, evidence)).id;
      said.textContent = `This run did not reach the leaderboard (${err.message}).`;
    }
    return { ...result, saved: said.textContent };
  });
  return r.done;
}

function verdict(v) {
  const box = $('#verdict');
  box.classList.toggle('bleed', v.outcome === 'critical');
  const kicker = $('#verdict-kicker');
  if (kicker) {
    kicker.textContent = v.outcome === 'critical' ? (v.critical ? 'CRITICAL BLEEDING' : 'SAFETY RAN OUT')
      : run.dryRun ? 'DRY RUN · LOCAL VERDICT' : 'APPROACH VERDICT';
  }
  $('#verdict-title').textContent = v.outcome === 'critical' ? `${run.op.title} — ${v.critical ? 'critical bleeding' : 'safety ran out'}`
    : `${run.op.title} approach`;
  $('#verdict-text').textContent = v.outcome === 'critical'
    ? (v.critical ? `${v.critical.name} was opened, ${v.critical.depth.toFixed(1)} mm deep. The run ends here, with a score of zero.`
      : 'Safety reached 0. The run ends here, with a score of zero.')
    : '';
  const facts = [el('b', '', v.score.toFixed(1))];
  if (v.outcome === 'completed') {
    facts.push(el('span', '', `Safety ${v.health.toFixed(1)}`), el('span', '', `+ Progress ${v.progress.toFixed(1)}`));
  }
  facts.push(el('span', '', clock(v.seconds)));
  $('#verdict-score').replaceChildren(...facts);
  const line = (a, b) => el('div', '', el('span', '', a), el('span', '', b));
  const work = el('div', '', el('h3', '', 'Progress'),
    ...v.zones.map((z) => line(z.title, `${z.earned} of ${z.points}`)), ...(v.flap.points ? [line(`Largest flap, ${v.flap.cm3} cm³`, `${v.flap.earned} of ${v.flap.points}`)] : []));
  const harm = el('div', '', el('h3', '', 'Safety lost'),
    ...(v.time_lost ? [line('Time', `−${v.time_lost}`)] : []),
    ...(v.harm.length ? v.harm.slice(0, 8).map((h) => line(h.depth ? `${h.name}, ${h.depth} mm` : h.name, `−${h.points}`)) : [line('No harm done', '')]));
  $('#verdict-detail').replaceChildren(work, harm);
  $('#verdict-saved').textContent = run.dryRun ? 'Dry run — scored locally and not submitted to the leaderboard.' : 'Sending the result.';
  box.hidden = false;
  $('#verdict-again').focus();
}
$('#verdict-look').addEventListener('click', () => { $('#verdict').hidden = true; note('The run is over. Leave takes you back.'); $('#hud-leave').disabled = false; });
$('#verdict-board').addEventListener('click', () => { location.hash = `#compete/${chosen}`; });
$('#verdict-again').addEventListener('click', () => {
  const { op, player, username, model, dryRun, key, nickname } = run;
  start({ surgery: op.id, player, username, model, dryRun, key, nickname }).catch((err) => note(err.message));
});

/** What an agent is told after each action (see agent.js). */
export function standing() {
  if (!run) return {};
  return {
    surgery: run.op.id, seconds_used: Math.round(seconds()), safety: Math.round(run.health * 10) / 10, progress: Math.round(run.progress * 10) / 10,
    harm: run.harm ? [...run.harm.items, ...run.stray.items].slice(0, 8).map((h) => ({ name: h.name, depth_mm: h.depth && Math.round(h.depth * 10) / 10, points: Math.round(h.points * 10) / 10 })) : [],
    over: run.ended ? (run.harm.critical ? `critical bleeding: ${run.harm.critical.name}` : run.health <= 0 ? 'safety ran out: the score is zero' : 'the run has ended') : undefined,
  };
}

if (/[?&]agent\b/.test(location.search)) {
  enterAs('agent');
  import('./agent.js').then((m) => m.install({ start, handIn, standing, active, look }));
}
route();
