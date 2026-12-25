// Compete: the entry page's second door. A lobby (which operation, who is operating, the
// leaderboards), a run on the ordinary simulator with a clock and two bars, health and
// progress, and a verdict.
//
// The simulator does not know about any of this beyond a few switches (beginCompete, hooks and
// state.locked in src/main.js). A run is watched through the tool log: after every contact and
// every stroke, and four times a second for the time that drains away, both bars are worked out
// again (score.js). The score is the two added up. A critical event, such as opening a great artery, ends the run with zero, and so
// does safety running out.

import { OPERATIONS, RULES, WIDE, TIME_LIMIT, loadOperation, HEALTH, PROGRESS, HAND_IN, damage, disaster, strayBone, unharmed, healthAt, progressOf, evaluate } from './score.js';
import { leaderboard, submit, keep, load, shared, unshared } from './store.js';
import { encode, decode, apply, Recorder } from './film.js';
import * as player from './watch.js';
import * as account from './account.js';
import * as mePage from './me.js';
import * as scoring from './scoring.js';

const $ = (s) => document.querySelector(s);
const atlas = window.atlas;
const ABOUT = {
  'pterional': 'A right frontotemporal craniotomy: one flap, in front of and below the pterion rather than centred on it, with the sphenoid ridge drilled flat and the orbit left closed.',
  'orbitozygomatic': 'A larger frontotemporal opening, its frontal limb carried down to the rim at the supraorbital foramen, and an osteotomy of the orbital bar: a McCarty keyhole, the lateral wall cut down to the inferior orbital fissure, the malar eminence and the arch root cut, and the roof and rim cut to the foramen. The bone has to come away in pieces.',
  'far-lateral': 'A right suboccipital opening from the midline to the sigmoid sinus, down through the foramen magnum, with the back third of the condyle drilled and the right half of the C1 arch removed.',
  'temporal-lobectomy': 'A right temporal craniotomy, the dura opened, and the front 4 to 5 cm of the temporal lobe taken out with the hippocampus, the parahippocampal gyrus, the uncus and the lower third of the amygdala. The temporal pole earns more if it comes out in one large piece.',
};
const TITLES = { 'pterional': 'Pterional', 'orbitozygomatic': 'Orbitozygomatic', 'far-lateral': 'Far lateral', 'temporal-lobectomy': 'Temporal lobectomy' };
/** What an operation is called in a sentence. */
const called = (id) => (id === 'temporal-lobectomy' ? TITLES[id] : `${TITLES[id]} approach`);
// Framed 2x-Retina WebGL preview angles for the lobby's specimen window (aspect 2:1).
const PREVIEW_VIEWS = {
  'pterional': { az: 78, el: 10, target: [-18, -6, 16], dist: 420 },
  'orbitozygomatic': { az: 56, el: 10, target: [-18, -6, 20], dist: 420 },
  'far-lateral': { az: 150, el: -22, target: [-12, -22, -20], dist: 390 },
  'temporal-lobectomy': { az: 64, el: 14, target: [-18, -6, 18], dist: 420 },
};
const SURFACE = ['group:Cortical veins', 'group:Middle cerebral artery'];
// Pictures of more than bone: also the dura, the brain and the pia that were opened or taken, and the vessels that were closed.
const DEEP_PICTURE = new Set(['temporal-lobectomy']);
const LAYERS = ['dura', 'brain', 'ventricles', 'nerves', 'vessels'];

let chosen = OPERATIONS[0];   // the operation picked in the lobby
let who = 'both';             // whose runs the leaderboard shows
let run = null;               // the run in progress, or the last one
let mine = null;              // id of the run just handed in, to point it out on the leaderboard

const operations = {};
/**
 * What a real run of this operation left, for the lobby's picture (tools/build_openings.py), or null: { bone }, and for
 * DEEP_PICTURE also { dura, brain, pia, closed, gone }, `gone` naming the structures that were taken off the display.
 */
const opening = (id) => fetch(`data/compete/${id}-opening.${DEEP_PICTURE.has(id) ? 'json' : 'bin'}`, { cache: 'no-cache' })
  .then(async (r) => {
    if (!r.ok) return null;
    if (!DEEP_PICTURE.has(id)) return { bone: new Uint8Array(await r.arrayBuffer()) };
    const s = await r.json();
    return { bone: decode(s.cut), dura: decode(s.dura), brain: decode(s.brain), pia: decode(s.pia), closed: s.closed, gone: s.gone };
  }).catch(() => null);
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
  setLobbyMenu(false);
  scoring.close();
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
    const parts = hash.split('/'), id = parts[1];
    if (id === 'watch') return replay(parts[2]);
    if (id === 'u') {
      let name = '';
      try { name = decodeURIComponent(parts.slice(2).join('/')).trim(); } catch { name = ''; }
      if (!name) { location.hash = '#compete'; return; }
      show('compete');
      cancelPreview();
      page('me');
      return mePage.show(name, chosen);
    }
    if (id === 'me') {
      show('compete');
      cancelPreview();
      page('me');
      return mePage.show(null, chosen);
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
  if (screen !== 'app') { review(false); document.body.classList.remove('competing', 'watching'); $('#verdict').hidden = true; }
}
/** A finished run is looked at: nothing can be hurt or scored any more, so the head may be cut in cross-section. */
function review(on) {
  atlas.state.review = on;
  document.body.classList.toggle('reviewing', on);
  if (!on && atlas.state.section.on) atlas.setSection(false);
}
window.addEventListener('hashchange', route);
window.addEventListener('beforeunload', (e) => { if (active()) e.preventDefault(); });

// ---------------------------------------------------------------- training
//
// Training keeps no score and has no Safety bar, but what the tools hurt is named as it happens,
// as in a run. A structure counts as it does in the operation that treats it most seriously,
// and the left side as the right.

const SEVERITY = ['critical+', 'critical', 'deep', 'major+', 'major', 'orbital', 'minor+', 'minor'];
const NO_CAPS = { dura: Infinity, brain: Infinity, vessels: Infinity, orbit: Infinity };
const mirror = (n) => n.replace(/\b(Left|left|Right|right)\b/g, (w) => ({ Left: 'Right', left: 'right', Right: 'Left', right: 'left' })[w]);
let trainer = null;

async function training() {
  if (trainer) return;
  trainer = { n0: strokes().length, drag: null, dragAt: 0, known: {}, events: 0, graveTill: 0, waiting: 0, timer: 0 };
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
  if (all.length < t.n0) { t.n0 = 0; t.known = {}; t.events = 0; } // the log was cleared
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
  const more = harm.events.length > t.events;
  t.events = harm.events.length;
  if (more) {
    t.graveTill = performance.now() + 9000;
    return trainNote(disaster(harm.events[harm.events.length - 1]), 9000);
  }
  if (performance.now() < t.graveTill) return; // nothing lesser takes its place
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
    const goals = [...op.zones.map((z) => [z.title, z.points]), ...(op.flap.points ? [['Bone flap in one piece', op.flap.points]] : []),
      ...(op.dura ? [['Dura opened', op.dura.points]] : []), ...(op.piece ? [['Temporal pole in one piece', op.piece.points]] : [])];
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
  const agentBadge = () => {
    const s = el('span', 'who-avatar agent-face');
    s.setAttribute('aria-hidden', 'true');
    s.innerHTML = '<svg viewBox="0 0 16 16"><rect x="3" y="4.5" width="10" height="8" rx="2"/><path d="M8 2v2.5M6 8.5h.01M10 8.5h.01M6.2 10.5h3.6"/></svg>';
    return s;
  };
  const userLink = (r) => Object.assign(el('a', 'who-link', r.username), { href: account.profileHash(r.username) });
  const head = el('tr', '', ...['', 'Surgeon', 'Score', 'Safety', 'Time', ''].map((t, k) => el('th', k === 5 ? 'board-go' : k > 1 ? 'num' : '', t)));
  const body = runs.map((r, k) => {
    const over = r.outcome !== 'completed';
    const whoCell = r.player === 'agent'
      ? el('div', 'who-cell',
        agentBadge(),
        el('div', 'who-text',
          el('strong', '', r.nickname || agentName(r)),
          el('small', 'who-sub',
            `${r.nickname ? `${agentName(r)} · ` : ''}agent of `,
            r.avatar ? account.avatarEl(r.username, r.avatar, 32, 'account-face who-owner-face') : null,
            userLink(r))))
      : el('div', 'who-cell',
        account.avatarEl(r.username, r.avatar, 64, 'account-face who-avatar'),
        el('div', 'who-text',
          el('strong', '', userLink(r)),
          whose === 'both' ? el('small', 'who-sub', 'human') : null));
    const label = over ? fate(r) : null;
    const scoreTd = el('td', 'num score', r.score.toFixed(1), label ? el('small', 'fate', label) : null);
    if (label) scoreTd.dataset.fate = label;
    const tr = el('tr', `${r.id === mine ? 'mine' : ''} ${over ? 'over' : ''} ${r.film ? 'watchable' : ''}`.trim(),
      el('td', 'num rank-cell', over ? '' : String(k + 1)),
      el('td', 'who', whoCell),
      scoreTd,
      el('td', 'num', over ? '' : r.health.toFixed(1)),
      el('td', 'num board-time', clock(r.seconds)),
      el('td', 'num board-go', r.film ? scoringButton(r) : null));
    if (r.film) {
      tr.tabIndex = 0;
      tr.setAttribute('role', 'link');
      tr.setAttribute('aria-label', `Watch ${r.nickname || (r.player === 'agent' ? agentName(r) : r.username)}, score ${r.score.toFixed(1)}`);
      tr.addEventListener('click', (e) => {
        if (e.target.closest('a, button')) return;
        location.hash = `#compete/watch/${r.id}`;
      });
      tr.addEventListener('keydown', (e) => {
        if (e.target === tr && (e.key === 'Enter' || e.key === ' ')) {
          e.preventDefault();
          location.hash = `#compete/watch/${r.id}`;
        }
      });
    }
    return tr;
  });
  rows.replaceChildren(el('table', '', el('thead', '', head), el('tbody', '', ...body)));
}

/** A button in a list of runs, for one run's detailed scoring. */
function scoringButton(r) {
  const b = el('button', 'scoring-link', 'Scoring');
  b.type = 'button';
  b.title = 'What this run earned and lost its points for';
  b.addEventListener('click', () => scoring.open(r.id));
  return b;
}

/** Why a run ended with zero: a critical-event row keeps the safety it had left; an empty bar left none. */
export const fate = (r) => (r.health > 0 ? 'Critical event' : 'Safety ran out');
/** An agent's model, as it gave it. */
export const agentName = (r) => r.model || 'Agent';
/** The agent with its nickname first, when its person gave it one. */
export const agentFull = (r) => (r.nickname ? `${r.nickname} · ${agentName(r)}` : agentName(r));

const idleYield = (ms = 80) => new Promise((resolve) => {
  if (typeof requestIdleCallback === 'function') requestIdleCallback(() => resolve(), { timeout: ms + 250 });
  else setTimeout(resolve, ms);
});

const PREVIEW_W = 1200, PREVIEW_H = 600;
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
const cutCache = new Map(); // op.id -> { box, data } precomputed fleck-free carve sub-volume
const preparations = new Map();
let previewToken = 0, previewRaf = 0, previewSession = null, previewPose = null, previewOp = null;
let previewSettled = Promise.resolve(), resolvePreviewSettled = null;

function stopPreviewLoop() {
  if (previewRaf) { cancelAnimationFrame(previewRaf); previewRaf = 0; }
  if (resolvePreviewSettled) { const r = resolvePreviewSettled; resolvePreviewSettled = null; r(); }
}

function cancelPreview() {
  previewToken++;
  stopPreviewLoop();
  $('#approach-canvas')?.classList.remove('preparing');
  if (previewSession) { previewSession.close(); previewSession = null; }
}

function opPreviewBox(carve, op, stroke = op.opening?.bone) {
  const nx = carve.nx, ny = carve.ny, nz = carve.nz, sl = nx * ny;
  let x0 = nx, y0 = ny, z0 = nz, x1 = 0, y1 = 0, z1 = 0;
  if (stroke) {
    const s = stroke;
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
  for (const zone of op.zones.filter((z) => !z.of)) {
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
  const was = op.opening;
  if (was) {
    apply(carve, renderer, [was.bone]);
    if (!was.brain) return;
    apply(atlas.torn, renderer, [was.dura]);
    apply(atlas.resect, renderer, [was.brain]);
    apply(atlas.pial, renderer, [was.pia]);
    atlas.coag.apply(was.closed);
    return;
  }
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
  for (const zone of op.zones.filter((z) => !z.of)) {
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
          if (d[i] === 255 || (label[i] !== 0 && label[i] !== WIDE) || solid[i] >= maxSolid) continue;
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
  hide: op.opening?.brain ? [] : ['dura'],
  without: op.opening?.gone,
  soft: !!op.opening?.brain,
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
function preparePreview(op) {
  if (!op.opening?.brain) return Promise.resolve();
  if (!preparations.has(op.id)) {
    const box = opPreviewBox(atlas.resect, op, op.opening.brain);
    preparations.set(op.id, Promise.all([
      atlas.coag.prepare().catch(() => {}), // synchronous replay remains available without workers
      box && atlas.brainGrid.prepare(atlas.renderer, box, () => new Promise((resolve) => setTimeout(resolve, 0))),
    ]).catch((error) => { preparations.delete(op.id); throw error; }));
  }
  return preparations.get(op.id);
}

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
        // Prepare immutable anatomy without changing the displayed cut.
        preparePreview(otherOp).catch(() => {});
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
  out.classList.remove('preparing');
  previewSettled = new Promise((r) => { resolvePreviewSettled = r; });
  try {
    const [op] = await Promise.all([operation(id), atlas.ready]);
    if (mine !== previewToken || id !== chosen || document.body.dataset.screen !== 'compete') return;
    if (op.opening?.brain) {
      $('#approach-loading').textContent = 'Preparing preview…';
      out.classList.add('preparing');
      await preparePreview(op);
    }
    if (mine !== previewToken || id !== chosen || document.body.dataset.screen !== 'compete') {
      if (mine === previewToken) stopPreviewLoop();
      return;
    }
    out.classList.remove('preparing');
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
  } finally {
    if (mine === previewToken) out.classList.remove('preparing');
  }
}

function seg(sel, pick) {
  $(sel).addEventListener('click', (e) => { if (e.target.dataset.v) pick(e.target.dataset.v); });
}
seg('#board-who', (v) => { who = v; board(); });
const HINTS = {
  human: 'The run is recorded, so others can watch it from the leaderboard. Dry run scores the same way without submitting.',
  humanOut: 'Sign in to submit runs to the leaderboard. Dry run scores locally with no account needed.',
  agent: 'Open the agent instructions or copy the ready-to-paste prompt. Your agent uses your account\'s key and appears on the leaderboard with its model and your username.',
  agentOut: 'Sign in to get an agent key and prompt. Only runs authenticated with an account key can be submitted to the leaderboard.',
};
let as = 'human';
function enterAs(v) {
  as = v;
  for (const b of $('#enter-as').children) b.classList.toggle('on', b.dataset.v === v);
  $('#enter-human').hidden = v !== 'human';
  $('#enter-agent').hidden = v !== 'agent';
  syncEnter();
}
function syncEnter() {
  const authed = signedUp(), m = account.me;
  const startBtn = $('#start'), manualBtn = $('#get-manual'), copyBtn = $('#copy-prompt');
  if (authed) {
    startBtn.textContent = 'Start operating';
    manualBtn.textContent = 'Agent instructions';
    copyBtn.hidden = false;
  } else if (m.signedIn) {
    startBtn.textContent = 'Choose username';
    manualBtn.textContent = 'Choose username';
    copyBtn.hidden = true;
  } else {
    startBtn.textContent = 'Sign in to compete';
    manualBtn.textContent = 'Sign in for agent key';
    copyBtn.hidden = true;
  }
  const canSignIn = account.accounts && !m.error;
  startBtn.disabled = manualBtn.disabled = !authed && !m.signedIn && (!m.ready || !canSignIn);
  $('#enter-hint').textContent = m.error && !authed
    ? `${m.error} Dry run still works locally.`
    : HINTS[authed ? as : `${as}Out`];
  $('#nickname-row').hidden = !(as === 'agent' && authed);
}
try { $('#nickname').value = localStorage.getItem('pterion-nickname') || ''; } catch { /* private window */ }
function nickname() {
  if (!signedUp()) return '';
  const v = $('#nickname').value.replace(/\s+/g, ' ').trim();
  try { localStorage.setItem('pterion-nickname', v); } catch { /* private window */ }
  return v;
}

// ---------------------------------------------------------------- accounts in the lobby

const signedUp = () => account.me.signedIn && !!account.me.username;
/** The top right corner and the operate card follow whoever is signed in. */
function accountShown(m) {
  const slot = $('#account-slot');
  slot.hidden = !account.accounts;
  const as_ = $('#signed-as');
  as_.hidden = !signedUp();
  if (signedUp()) {
    as_.replaceChildren(
      el('span', 'signed-as-user', account.avatarEl(m.username, m.image, 48, 'account-face signed-as-face'), el('strong', '', m.username)),
      el('span', 'hint', 'Your account'),
    );
  }
  syncEnter();
  if (!account.accounts) return;
  if (!m.ready) { slot.replaceChildren(); return; }
  if (!m.signedIn) {
    const b = el('button', 'btn sm account-in', 'Sign in');
    b.type = 'button';
    b.onclick = () => account.signIn();
    slot.replaceChildren(b);
    return;
  }
  const face = account.avatarEl(m.username || m.email, m.image, 64, 'account-face');
  const a = el('a', 'account-button', face, el('span', 'account-name', m.username || 'Choose a username'));
  a.href = m.username ? account.profileHash(m.username) : '#compete/me';
  a.title = 'My account';
  slot.replaceChildren(a);
  if (m.error) a.title = m.error;
}

function setLobbyMenu(open) {
  const drawer = $('#lobby-drawer'), backdrop = $('#lobby-backdrop'), btn = $('#lobby-menu-toggle');
  if (!drawer) return;
  drawer.classList.toggle('open', open);
  drawer.setAttribute('aria-hidden', String(!open));
  drawer.inert = !open;
  if (backdrop) backdrop.hidden = !open;
  if (btn) btn.setAttribute('aria-expanded', String(open));
}
$('#lobby-menu-toggle')?.addEventListener('click', () => setLobbyMenu(!$('#lobby-drawer')?.classList.contains('open')));
$('#lobby-drawer-close')?.addEventListener('click', () => setLobbyMenu(false));
$('#lobby-backdrop')?.addEventListener('click', () => setLobbyMenu(false));
$('#lobby-drawer')?.addEventListener('click', (e) => { if (e.target.closest('a.lobby-drawer-item')) setLobbyMenu(false); });
window.addEventListener('keydown', (e) => { if (e.key === 'Escape' && $('#lobby-drawer')?.classList.contains('open')) setLobbyMenu(false); });

function syncLobbyMenu(m) {
  const box = $('#lobby-menu-account');
  if (!box) return;
  const heading = el('p', 'eyebrow', 'ACCOUNT');
  if (!account.accounts) {
    box.replaceChildren(heading, el('p', 'lobby-drawer-note', 'Accounts are not available on this copy of the site.'));
    return;
  }
  const itemBtn = (label, onClick, disabled = false) => {
    const b = el('button', 'lobby-drawer-item', label);
    b.type = 'button';
    b.disabled = disabled;
    b.onclick = () => { setLobbyMenu(false); onClick(); };
    return b;
  };
  if (!m.signedIn) {
    const disabled = !m.ready || !!m.error;
    const kids = [heading, itemBtn('Sign in', () => account.signIn(), disabled)];
    if (m.error) kids.push(el('p', 'lobby-drawer-note', m.error));
    box.replaceChildren(...kids);
    return;
  }
  const face = account.avatarEl(m.username || m.email, m.image, 64, 'account-face');
  const profile = Object.assign(el('a', 'lobby-drawer-item', 'View profile'), { href: m.username ? account.profileHash(m.username) : '#compete/me' });
  box.replaceChildren(
    heading,
    el('div', 'lobby-drawer-user', face, el('span', '', m.username || 'No username yet')),
    profile,
    itemBtn(m.username ? 'Change username' : 'Choose username', () => askName({ change: true })),
    itemBtn('Sign out', async () => { await account.signOut(); location.hash = '#compete'; }),
  );
}
let seenAvatar = account.me.image;
account.onChange(accountShown);
account.onChange(syncLobbyMenu);
account.onChange((m) => {
  if (m.image !== seenAvatar) {
    seenAvatar = m.image;
    if (document.body.dataset.screen === 'compete' && !$('#lobby-home').hidden) board();
  }
  if (m.ready && m.signedIn && m.username === null && !m.error) askName();
});
accountShown(account.me);
syncLobbyMenu(account.me);

// Choosing a username: right after signing up, and from My Account.
const nameDialog = $('#name-dialog');
let asked_ = false;
export function askName({ change = false } = {}) {
  if (nameDialog.open || (!change && asked_)) return;
  asked_ = true;
  const changing = change && !!account.me.username;
  $('#name-dialog-title').textContent = changing ? 'Change your username' : 'Choose your username';
  $('#name-dialog-text').textContent = changing
    ? 'Your runs move with you: the leaderboards show them under the new name. The old one is free for others.'
    : 'It is shown on the leaderboards, and nobody else can claim it. You can change it later.';
  $('#name-input').value = account.me.username || '';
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
const whose = (r) => (r.player === 'agent' ? `${agentFull(r)}, agent of ${r.username}` : r.username);
scoring.install({ operation, called, whose });
mePage.install({ titles: TITLES, askName, board, scoringButton, fate: (r) => fate(r), agentName: (r) => agentFull(r) });
seg('#enter-as', enterAs);

function requireAccount() {
  if (signedUp()) return true;
  if (account.me.signedIn) askName({ change: true });
  else account.signIn();
  return false;
}

async function launchHuman(btn, { dryRun = false } = {}) {
  if (!dryRun && !requireAccount()) return;
  const name = dryRun ? (account.me.username || 'dry run') : account.me.username;
  const idle = btn.textContent;
  btn.disabled = true;
  btn.textContent = 'Getting the head ready';
  try { await start({ surgery: chosen, player: 'human', username: name, dryRun }); } catch (err) {
    $('#op-about').textContent = `The run could not start: ${err.message}`;
  }
  btn.disabled = false;
  btn.textContent = idle;
}
/** The account's agent key, for prompts, when someone signed in is sending an agent. */
async function keyFor() {
  try { return await account.agentKey(); } catch (err) {
    $('#enter-hint').textContent = `No agent key could be made (${err.message}).`;
    return null;
  }
}
$('#enter-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  if (as === 'agent') {
    if (!requireAccount()) return;
    const key = await keyFor();
    if (key) openAgentDialog(account.me.username, key, nickname());
    return;
  }
  launchHuman($('#start'));
});
$('#dry-run').addEventListener('click', (e) => launchHuman(e.currentTarget, { dryRun: true }));

const manualAt = () => new URL('compete/agents.md', location.href.split(/[?#]/)[0]).href;
const task = (name, key, nick) => `a right ${called(chosen).toLowerCase()} (surgery: ${JSON.stringify(chosen)}), as the agent of ${JSON.stringify(name)}, with my agent key ${JSON.stringify(key)} (give it to pterion.start as key)${nick ? ` and the nickname ${JSON.stringify(nick)} (give it as nickname)` : ''}`;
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
  $('#agent-target-op').textContent = `Right ${called(chosen)}`;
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
  if (!requireAccount()) return;
  const btn = e.currentTarget, key = await keyFor();
  if (key) copyText(promptText(account.me.username, key, nickname()), btn, 'Copy prompt');
});
enterAs('human');

// ---------------------------------------------------------------- a run

/** The head and the bar across the top, for a run or a replay of one. */
function stage(op, ...titleNodes) {
  cancelPreview();
  player.close();
  document.body.classList.remove('watching');
  review(false);
  atlas.beginCompete(op.show, op.soft);
  document.body.classList.toggle('soft-tissue', !!op.soft); // the knife and the aspirator are among the tools (style.css)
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
    stage(op, whose(r));
    document.body.classList.add('watching');
    review(true);
    player.open({ run: r, evidence, op, layers: LAYERS, scoring: () => scoring.open(r.id, { run: r, evidence }), show: ({ seconds: s, health, progress, said }) => {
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
  atlas.hooks.stroke = (op_, holes, brain, closed, pia) => { record(op_, holes, brain, closed, pia); run.drag = null; if (active()) { run.stray = strayBone(op, atlas.carve, atlas.grid, atlas); weigh(); const e = strokes().pop(); if (op.piece && brain && e?.brainPiece) note(`Came away in one piece, ${(e.brainPiece / 1000).toFixed(1)} cm³`); } };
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

/** Keep a stroke for the replay (see film.js): the bone it took, the dura it opened, the brain and the pia it took, the vessels it closed, and how the tool moved. */
function record(cut, holes, brain, closed, pia) {
  run.film.push({
    t: Math.round(seconds() * 10) / 10, n: strokes().length, cut: encode(atlas.carve, cut), ...(holes ? { dura: encode(atlas.torn, holes) } : {}),
    ...(brain ? { brain: encode(atlas.resect, brain) } : {}), ...(pia && run.op.soft ? { pia: encode(atlas.pial, pia) } : {}), ...(closed ? { closed } : {}),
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
  tool: drag.tool, removed: {}, torn: drag.torn, ...(drag.tool === 'burr' ? { size: atlas.state.burrRadius * 2 } : {}),
  contacts: [...drag.contacts].map(([p, h]) => ({ name: p.name, kind: p.kind, group: p.group, depth: h.depth, shown: h.shown, ...(h.mm3 ? { mm3: h.mm3 } : {}) })),
  ...(drag.closed?.length ? { coagulated: drag.closed.map(atlas.closedAs) } : {}),
  ...(drag.divided?.names.size ? { divided: [...drag.divided.names] } : {}),
});

const known = (h) => (h.heading.startsWith('stray') || h.heading === 'dura' ? h.heading : h.name); // these names carry an amount

/** Work out both bars as they stand now, show them, and end the run if there has been a critical event. */
function weigh() {
  const all = strokes();
  if (run.drag) all.push(live(run.drag));
  const harm = run.harm = damage(run.op, all);
  const left = Math.min(run.left, unharmed(harm, run.stray)); // the health but for the time
  const health = healthAt(left, seconds(), run.op), bar = $('#hud-health');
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
  run.progress = harm.critical ? 0 : progressOf(run.op, atlas.carve, strokes(), atlas.resect).progress;
  gauges(run.health, run.progress);
  $('#hud-finish').disabled = !run.dryRun && !ready();
  // A critical event, or safety run out: the run is over, with zero.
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
    const at = { carve: atlas.carve, grid: atlas.grid, resect: atlas.resect, brainGrid: atlas.brainGrid, strokes: all, seconds: (r.ended - r.t0) / 1000 };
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
    // A run ended by a critical event keeps the safety it still had then, so that the board can tell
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
    kicker.textContent = v.outcome === 'critical' ? (v.critical ? 'CRITICAL EVENT' : 'SAFETY RAN OUT')
      : run.dryRun ? 'DRY RUN · LOCAL VERDICT' : run.op.soft ? 'VERDICT' : 'APPROACH VERDICT';
  }
  $('#verdict-title').textContent = v.outcome === 'critical' ? `${run.op.title} — ${v.critical ? 'critical event' : 'safety ran out'}`
    : called(run.op.id);
  $('#verdict-text').textContent = scoring.ending(v);
  $('#verdict-score').replaceChildren(...scoring.headline(v));
  $('#verdict-detail').replaceChildren(...scoring.detail(v, run.op, v.rules));
  $('#verdict-saved').textContent = run.dryRun ? 'Dry run — scored locally and not submitted to the leaderboard.' : 'Sending the result.';
  box.hidden = false;
  box.firstElementChild.scrollTop = 0;
  $('#verdict-again').focus({ preventScroll: true });
}
$('#hud-scoring').addEventListener('click', () => { $('#verdict').hidden = false; });
$('#verdict-look').addEventListener('click', () => { $('#verdict').hidden = true; review(true); note('The run is over. Leave takes you back.'); $('#hud-leave').disabled = false; });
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
    over: run.ended ? (run.harm.critical ? disaster(run.harm.critical) : run.health <= 0 ? 'safety ran out: the score is zero' : 'the run has ended') : undefined,
  };
}

if (/[?&]agent\b/.test(location.search)) {
  enterAs('agent');
  import('./agent.js').then((m) => m.install({ start, handIn, standing, active, look }));
}
route();
