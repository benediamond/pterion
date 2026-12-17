// Compete: the entry page's second door. A lobby (which operation, who is operating, the
// leaderboards), a run on the ordinary simulator with a clock and a health bar, and a verdict.
//
// The simulator does not know about any of this beyond a few switches (beginCompete, hooks and
// state.locked in src/main.js). A run is watched through the tool log: after every contact and
// every stroke the harm done so far is added up again (score.js), which moves the health bar and
// ends the run if a great artery has been opened.

import { OPERATIONS, RULES, TIME_LIMIT, loadOperation, damage, strayBone, healthOf, evaluate } from './score.js';
import { leaderboard, submit, keep, load, shared } from './store.js';
import { account, githubLink } from './account.js';
import { encode, apply, read } from './film.js';
import * as player from './watch.js';
import { turnTo } from './turn.js';

const $ = (s) => document.querySelector(s);
const atlas = window.atlas;
const ABOUT = {
  'pterional': 'A right frontotemporal craniotomy: one flap, in front of and below the pterion rather than centred on it, with the sphenoid ridge drilled flat and the orbit left closed.',
  'orbitozygomatic': 'The right pterional opening, and with it the orbital rim, the front of the orbital roof and lateral wall, and the zygoma with its arch.',
  'far-lateral': 'A right suboccipital opening from the midline to the sigmoid sinus, down through the foramen magnum, with the back third of the condyle drilled and the right half of the C1 arch removed.',
};
const TITLES = { 'pterional': 'Pterional', 'orbitozygomatic': 'Orbitozygomatic', 'far-lateral': 'Far lateral' };
// Where the leaderboard's pictures are taken from, with the dura off so that what was exposed is seen.
const PICTURES = {
  'pterional': { az: 84, el: 8, target: [-45, 8, 24], dist: 200 },
  'orbitozygomatic': { az: 62, el: 8, target: [-40, 0, 34], dist: 230 },
  'far-lateral': { az: 150, el: -24, target: [-14, -38, -30], dist: 220 },
};
const SURFACE = ['group:Cortical veins', 'group:Middle cerebral artery'];
const LAYERS = ['dura', 'brain', 'ventricles', 'nerves', 'vessels'];

let chosen = OPERATIONS[0];   // the operation picked in the lobby
let who = 'both';             // whose runs the leaderboard shows
let run = null;               // the run in progress, or the last one
let mine = null;              // id of the run just handed in, to point it out on the leaderboard
let mintedToken = null;       // { id, token, surgery, expiresAt } kept in memory only, never localStorage

// TODO(cutover): drop the r.username fallback once the legacy leaderboard is wiped.
const githubLoginOf = (r) => (r && (r.github_login || r.username)) || '';

const operations = {};
const operation = (id) => operations[id] || (operations[id] = loadOperation(id).catch((err) => { delete operations[id]; throw err; }));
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
    return show('app');
  }
  if (hash.startsWith('#compete') || (!hash && /[?&]agent\b/.test(location.search))) {
    const id = hash.split('/')[1];
    if (id === 'watch') return replay(hash.split('/')[2]);
    if (OPERATIONS.includes(id)) chosen = id;
    show('compete');
    return lobby();
  }
  if (!/[?&]attempt=/.test(location.search)) { show('splash'); turnTo('profile'); } // the arena has the bare simulator
}
function show(screen) {
  document.body.dataset.screen = screen;
  $('#app').inert = screen !== 'app'; // what is behind the other screens is out of reach of the keyboard too
  if (screen !== 'app') { document.body.classList.remove('competing', 'watching'); $('#verdict').hidden = true; }
}
window.addEventListener('hashchange', route);
window.addEventListener('beforeunload', (e) => { if (active()) e.preventDefault(); });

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
  if (mintedToken && mintedToken.surgery !== id) mintedToken = null;
  renderAuthUI();
  turnTo(id);
  board();
  try {
    const op = await operation(id);
    if (id !== chosen) return;
    const goals = [...op.zones.map((z) => [z.title, z.points]), ['Bone flap in one piece', op.flap.points]];
    $('#op-goals').replaceChildren(...goals.map(([t, p]) => el('li', '', t, el('span', '', `${p} points`))));
  } catch (err) {
    $('#op-goals').replaceChildren(el('li', '', `This operation could not be loaded (${err.message}). Try reloading the page.`));
  }
}

async function board() {
  const id = chosen, whose = who, rows = $('#board-rows'), foot = $('#board-note');
  for (const b of $('#board-who').children) b.classList.toggle('on', b.dataset.v === who);
  foot.hidden = shared;
  foot.textContent = 'The shared leaderboard is not open yet. These are the runs made in this browser.';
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
  const head = el('tr', '', ...['', '', 'Surgeon', 'Score', 'Health', 'Time', ''].map((t, k) => el('th', k > 2 ? 'num' : '', t)));
  const body = runs.map((r, k) => {
    const over = r.outcome !== 'completed';
    const login = githubLoginOf(r);
    const humanLabel = r.github_name && r.github_name !== login ? `${r.github_name} (@${login})` : `@${login}`;
    const name = r.player === 'agent'
      ? [
        el('strong', '', agentName(r)),
        el('small', 'who-sub', 'agent of ', githubLink(login, { avatar: r.avatar_url || true, avatarSize: 16, className: 'gh-link gh-inline' })),
      ]
      : [
        githubLink(login, { label: humanLabel, avatar: r.avatar_url || true, avatarSize: 20, className: 'gh-link gh-primary' }),
        whose === 'both' ? el('small', 'who-sub', 'human') : null,
      ];
    let shot = null;
    if (k < 3 && !over && r.film) {
      shot = watchLink(r, pictures.get(r.id) || null);
      shot.className = 'shot';
      shot.setAttribute('aria-label', `Watch number ${k + 1}`);
      best.push([r, shot]);
    }
    const tr = el('tr', `${r.id === mine ? 'mine' : ''} ${over ? 'over' : ''} ${r.film ? 'watchable' : ''}`.trim(),
      el('td', 'num rank-cell', over ? '' : String(k + 1)),
      el('td', 'shot-cell', shot),
      el('td', 'who', ...name.filter(Boolean)),
      over ? el('td', 'num fate', 'Critical bleed') : el('td', 'num score', r.score.toFixed(1)),
      el('td', 'num', over ? '' : `${Math.round(r.health)}%`),
      el('td', 'num', clock(r.seconds)),
      el('td', 'num watch-cell', r.film ? watchLink(r, 'Watch →') : null));
    if (r.film) {
      tr.addEventListener('click', (e) => {
        if (e.target.closest('a')) return;
        location.hash = `#compete/watch/${r.id}`;
      });
    }
    return tr;
  });
  rows.replaceChildren(el('table', '', el('thead', '', head), el('tbody', '', ...body)));
  photographs(best);
}

/** An agent's model and effort level. They are stored as one text (see start in agent.js). */
const agentName = (r) => (/ · .*effort/.test(r.model) ? r.model : `${r.model} · effort not stated`);

const watchLink = (r, ...kids) => Object.assign(el('a', '', ...kids), { href: `#compete/watch/${r.id}` });

/** Small pictures of the best three, as each left the head, drawn here from the recordings. */
const pictures = new Map();
function photographs(rows) {
  rows.reduce((before, [r, frame]) => before.then(async () => {
    if (pictures.has(r.id)) return;
    const [op, { evidence }] = await Promise.all([operation(r.surgery), load(r.id), atlas.ready]);
    await new Promise((resolve) => { setTimeout(resolve, 30); }); // let the page breathe between pictures
    if (!frame.isConnected || document.body.dataset.screen !== 'compete') return;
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
  human: 'Attributed to your verified GitHub account. The run is recorded, so others can watch it from the leaderboard. The clock starts as soon as the head is ready.',
  agent: 'Open the agent instructions modal or copy the ready-to-paste prompt. Your agent operates through window.pterion and appears on the leaderboard with its model, effort level, and a link to your GitHub profile.',
};
const AUTH_GATE_COPY = {
  human: 'Sign in with GitHub to submit human runs under your verified GitHub account.',
  agent: 'Sign in with GitHub to generate scoped agent run tokens and attribute agent runs to your GitHub profile.',
};
let as = 'human';
function enterAs(v) {
  as = v;
  for (const b of $('#enter-as').children) b.classList.toggle('on', b.dataset.v === v);
  $('#enter-human').hidden = v !== 'human';
  $('#enter-agent').hidden = v !== 'agent';
  $('#enter-hint').textContent = HINTS[v];
  $('#auth-gate-copy').textContent = AUTH_GATE_COPY[v];
  renderAuthUI();
}
seg('#enter-as', enterAs);

function activeToken() {
  if (!mintedToken) return null;
  if (mintedToken.surgery !== chosen) return null;
  if (Date.parse(mintedToken.expiresAt) <= Date.now()) { mintedToken = null; return null; }
  return mintedToken;
}

function renderAuthUI() {
  const user = account.user;
  const gate = $('#auth-gate'), authed = $('#enter-authed'), gateNote = $('#auth-gate-note');
  if (gate) gate.hidden = !!user;
  if (authed) authed.hidden = !user;
  if (gateNote && user) gateNote.hidden = true;
  const signBtn = $('#enter-signin');
  if (signBtn) signBtn.toggleAttribute('aria-disabled', !account.connected);
  if (!user) return;
  $('#signed-in-role').textContent = as === 'agent' ? 'Agent of' : 'Operating as';
  $('#signed-in-link').replaceChildren(githubLink(user.login, { avatar: user.avatar, avatarSize: 18, className: 'gh-link' }));
  const tok = activeToken();
  const statusEl = $('#agent-token-status');
  const mintBtn = $('#mint-token');
  const dlgMintBtn = $('#dialog-mint-token');
  if (tok) {
    const mins = Math.max(1, Math.round((Date.parse(tok.expiresAt) - Date.now()) / 60000));
    statusEl.textContent = `Scoped token ready for ${TITLES[chosen]} (expires in ~${mins} min, kept in memory only).`;
    statusEl.classList.add('ready');
    mintBtn.textContent = 'Regenerate token';
    if (dlgMintBtn) dlgMintBtn.textContent = 'Regenerate token';
  } else {
    statusEl.textContent = 'Generate a short-lived scoped token if your agent drives a separate browser. Tokens only submit runs and never access GitHub.';
    statusEl.classList.remove('ready');
    mintBtn.textContent = 'Generate run token';
    if (dlgMintBtn) dlgMintBtn.textContent = 'Generate run token';
  }
}

$('#enter-signin').addEventListener('click', () => {
  account.signIn((msg) => {
    const n = $('#auth-gate-note');
    n.textContent = msg;
    n.hidden = false;
  });
});

async function handleMintToken(btn) {
  const idle = btn.textContent;
  btn.disabled = true;
  btn.textContent = 'Generating…';
  try {
    mintedToken = await account.mintAgentToken(chosen);
    renderAuthUI();
    if (agentDialog?.open && account.user) await refreshAgentDialog(account.user);
  } catch (err) {
    const s = $('#agent-token-status');
    s.textContent = err.message || 'Could not generate a run token.';
    s.classList.remove('ready');
    btn.textContent = idle;
  } finally {
    btn.disabled = false;
  }
}
$('#mint-token').addEventListener('click', (e) => handleMintToken(e.currentTarget));
$('#dialog-mint-token')?.addEventListener('click', (e) => handleMintToken(e.currentTarget));

$('#start').addEventListener('click', async () => {
  const b = $('#start');
  if (!account.user) {
    account.signIn((msg) => { $('#auth-gate-note').textContent = msg; $('#auth-gate-note').hidden = false; });
    return;
  }
  b.disabled = true;
  b.textContent = 'Getting the head ready';
  try { await start({ surgery: chosen, player: 'human' }); } catch (err) {
    $('#op-about').textContent = `The run could not start: ${err.message}`;
  }
  b.disabled = false;
  b.textContent = 'Start operating';
});

$('#get-manual').addEventListener('click', () => {
  if (!account.user) return;
  openAgentDialog(account.user);
});

const manualAt = () => new URL('compete/agents.md', location.href.split(/[?#]/)[0]).href;
const task = (user, tok) => {
  const authClause = tok
    ? `using agent run token ${JSON.stringify(tok.token)}`
    : 'using the browser\'s signed-in GitHub session (or ask me for a scoped agent run token if your browser is not signed in)';
  return `a right ${TITLES[chosen].toLowerCase()} approach (surgery: ${JSON.stringify(chosen)}), as the agent of @${user.login}, ${authClause}`;
};
const EFFORT = 'State your model and the effort level you are running at. If you cannot tell your effort level, ask me before you start.';
const promptText = (user, tok) => `Read ${manualAt()} and follow it to perform ${task(user, tok)} in Pterion's competition. ${EFFORT}`;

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
async function loadManualText(user, tok) {
  if (!manualCache) {
    const res = await fetch('compete/agents.md', { cache: 'no-cache' });
    if (!res.ok) throw new Error(res.status);
    manualCache = unwrapMarkdown(await res.text());
  }
  return `> **Your task:** ${task(user, tok)}. ${EFFORT}\n\n${manualCache}`;
}

const agentDialog = $('#agent-dialog');
let dialogState = { prompt: '', manual: '', login: '' };

async function refreshAgentDialog(user) {
  const tok = activeToken();
  const prompt = promptText(user, tok);
  dialogState = { prompt, manual: '', login: user.login };
  $('#agent-target-op').textContent = `Right ${TITLES[chosen]} approach`;
  $('#agent-target-slug').textContent = chosen;
  $('#agent-target-user').replaceChildren(
    'agent of ',
    githubLink(user.login, { avatar: user.avatar, avatarSize: 16, className: 'gh-link gh-inline' }),
  );
  $('#agent-prompt-text').textContent = prompt;
  $('#agent-manual-text').textContent = 'Loading agents.md…';
  $('#dialog-copy-manual').disabled = $('#dialog-download-manual').disabled = true;
  try {
    const text = await loadManualText(user, tok);
    if (dialogState.prompt !== prompt) return;
    dialogState.manual = text;
    $('#agent-manual-text').textContent = text;
    $('#dialog-copy-manual').disabled = $('#dialog-download-manual').disabled = false;
  } catch (err) {
    $('#agent-manual-text').textContent = `Could not load compete/agents.md (${err.message}).`;
  }
}

async function openAgentDialog(user) {
  if (agentDialog && typeof agentDialog.showModal === 'function') {
    agentDialog.showModal();
    agentDialog.scrollTop = 0;
  }
  await refreshAgentDialog(user);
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

$('#copy-prompt').addEventListener('click', (e) => {
  if (!account.user) return;
  copyText(promptText(account.user, activeToken()), e.currentTarget, 'Copy prompt');
});

account.onChange(() => {
  if (!account.user) mintedToken = null;
  renderAuthUI();
  if (document.body.dataset.screen === 'compete') board();
});
enterAs('human');

// ---------------------------------------------------------------- a run

/** The head and the bar across the top, for a run or a replay of one. */
function stage(op, ...titleNodes) {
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
    const login = githubLoginOf(r);
    const gh = githubLink(login, { avatar: r.avatar_url || true, avatarSize: 16, className: 'gh-link gh-hud' });
    if (r.player === 'agent') stage(op, `${agentName(r)}, agent of `, gh);
    else stage(op, gh);
    document.body.classList.add('watching');
    player.open({ run: r, evidence, op, layers: LAYERS, show: ({ seconds: s, health, said }) => {
      $('#hud-clock').textContent = clock(s);
      gauge(health);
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

/** Begin a run. `player` is 'human' or 'agent'; an agent also gives its model and optional scoped token. */
export async function start({ surgery, player, model = null, token = null }) {
  if (active()) throw new Error('A run is already on.');
  await account.ready;
  const user = account.user;
  if (shared) {
    if (player === 'human' && !user) throw new Error('Sign in with GitHub before starting a competition run.');
    if (player === 'agent' && !token && !user) throw new Error('Pass a scoped agent run token (ptr_...) or sign in with GitHub in this browser first.');
  }
  const op = await operation(surgery);
  await atlas.ready;
  chosen = surgery;
  stage(op, op.title);
  run = {
    op, player, model, token: token || null,
    github_id: user?.id ?? null, github_login: user?.login || null,
    github_name: user?.name || null, avatar_url: user?.avatar || null,
    t0: performance.now(), ended: false, health: 100, harm: null,
    stray: { lost: {}, items: [] }, known: {}, film: [], done: null,
  };
  history.pushState(null, '', location.search + RUNNING);
  $('#hud-finish').disabled = $('#hud-leave').disabled = false;
  atlas.hooks.contact = (drag) => { run.drag = drag; watch(); };
  atlas.hooks.retract = op.retract;
  atlas.hooks.stroke = (op_, holes) => { record(op_, holes); run.drag = null; if (active()) { run.stray = strayBone(op, atlas.carve, atlas.grid); weigh(); } };
  weigh();
  tick();
  clearInterval(run.timer);
  run.timer = setInterval(tick, 250);
  return run;
}

/** Keep a stroke for the replay (see film.js): the bone it took, the dura it opened, and what the surgeon was looking at. */
function record(cut, holes) {
  const { camera, controls, state, carve, torn } = atlas, round = (v) => Math.round(v * 1000) / 1000;
  run.film.push({
    t: Math.round(seconds() * 10) / 10, n: strokes().length, cut: encode(carve, cut), ...(holes ? { dura: encode(torn, holes) } : {}),
    view: [...camera.position.toArray(), ...camera.up.toArray(), ...controls.target.toArray()].map(round),
    layers: LAYERS.filter((l) => state.layers[l]),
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

/** During a stroke: add the harm up again, but not more often than the eye can follow. */
let waiting = 0;
function watch() {
  if (waiting || !active()) return;
  waiting = setTimeout(() => { waiting = 0; if (active()) weigh(); }, 60);
}

const known = (h) => (h.heading === 'stray' || h.heading === 'dura' ? h.heading : h.name); // these names carry an amount

/** Add up the harm done so far, show it, and end the run if it is too much. */
function weigh() {
  const all = strokes();
  if (run.drag) {
    all.push({
      tool: run.drag.tool, removed: {}, torn: run.drag.torn,
      contacts: [...run.drag.contacts].map(([p, h]) => ({ name: p.name, kind: p.kind, group: p.group, depth: h.depth, shown: h.shown })),
    });
  }
  const harm = run.harm = damage(run.op, all);
  const health = Math.min(run.health, healthOf(harm, run.stray));
  const bar = $('#hud-health');
  const items = [...harm.items, ...run.stray.items];
  if (health < run.health - 0.5) {
    bar.classList.remove('hit'); void bar.offsetWidth; bar.classList.add('hit');
    // Name what was hurt just now, not the worst so far.
    const grew = (h) => h.points - (run.known[known(h)] || 0);
    const top = items.reduce((a, h) => (!a || grew(h) > grew(a) ? h : a), null);
    if (health <= 0) note('No health left. Only the bony work counts now.');
    else if (top) note(top.depth ? `${top.name}, ${top.depth.toFixed(1)} mm` : top.name);
  }
  run.known = Object.fromEntries(items.map((h) => [known(h), h.points]));
  run.health = health;
  gauge(health);
  if (harm.critical) end('critical');
}

function gauge(health) {
  const bar = $('#hud-health');
  bar.firstElementChild.style.width = `${health}%`;
  bar.lastElementChild.textContent = Math.ceil(health);
  bar.setAttribute('aria-valuenow', Math.ceil(health));
  bar.classList.toggle('hurt', health < 75 && health >= 40);
  bar.classList.toggle('bad', health < 40);
}

let noteTimer = 0;
function note(text) {
  clearTimeout(noteTimer);
  $('#hud-note').textContent = text;
  if (text) noteTimer = setTimeout(() => { $('#hud-note').textContent = ''; }, 5000);
}

function tick() {
  if (!active()) return;
  const s = seconds();
  $('#hud-clock').textContent = clock(s);
  pills();
  if (s >= TIME_LIMIT) end('completed');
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
twice('#hud-finish', 'Hand in now?', () => end('completed'));
twice('#hud-leave', 'Give this run up?', () => {
  stop();
  location.hash = `#compete/${chosen}`;
});

function stop() {
  run.ended = performance.now();
  clearInterval(run.timer);
  atlas.state.locked = true;
  atlas.hooks.contact = atlas.hooks.stroke = null;
  $('#hud-finish').disabled = $('#hud-leave').disabled = true;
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
    atlas.hooks.stroke = atlas.hooks.retract = null;
    atlas.setTool('pointer');
    const all = strokes();
    // The last moments of a stroke can do more harm than was weighed while it was on.
    if (outcome === 'completed' && damage(r.op, all).critical) outcome = 'critical';
    const result = evaluate(r.op, { carve: atlas.carve, grid: atlas.grid, strokes: all, seconds: (r.ended - r.t0) / 1000, outcome });
    r.result = result;
    verdict(result);
    const row = {
      surgery: result.surgery, rules: RULES, player: r.player, model: r.model,
      github_id: r.github_id, github_login: r.github_login, github_name: r.github_name, avatar_url: r.avatar_url,
      score: result.score, health: result.health, seconds: result.seconds, outcome,
    };
    const { carve } = atlas;
    const evidence = { result, events: [...atlas.log.events], film: { grid: { size: [carve.nx, carve.ny, carve.nz], min: carve.min.toArray() }, steps: r.film } };
    const said = $('#verdict-saved');
    try {
      mine = (await submit(row, evidence, { csrf: account.csrf, agentToken: r.token || '' })).id;
      said.textContent = shared ? 'On the leaderboard.' : 'Kept in this browser. The shared leaderboard is not open yet.';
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
  $('#verdict-title').textContent = v.outcome === 'critical' ? 'Critical bleeding encountered'
    : `${run.op.title} approach, handed in`;
  $('#verdict-text').textContent = v.outcome === 'critical'
    ? `${v.critical.name} was opened, ${v.critical.depth.toFixed(1)} mm deep. The run ends here.`
    : '';
  const facts = [];
  if (v.outcome === 'completed') {
    facts.push(el('b', '', v.score.toFixed(1)), el('span', '', `Bony work ${v.bony} of 60`), el('span', '', `Safety ${v.safety} of 40`));
    if (v.time_lost) facts.push(el('span', '', `Time −${v.time_lost}`));
  }
  facts.push(el('span', '', clock(v.seconds)));
  $('#verdict-score').replaceChildren(...facts);
  const line = (a, b) => el('div', '', el('span', '', a), el('span', '', b));
  const work = el('div', '', el('h3', '', 'Bony work'),
    ...v.zones.map((z) => line(z.title, `${z.earned} of ${z.points}`)), line(`Largest flap, ${v.flap.cm3} cm³`, `${v.flap.earned} of ${v.flap.points}`));
  const harm = el('div', '', el('h3', '', 'Harm'),
    ...(v.harm.length ? v.harm.slice(0, 8).map((h) => line(h.depth ? `${h.name}, ${h.depth} mm` : h.name, `−${h.points}`)) : [line('None', '')]));
  $('#verdict-detail').replaceChildren(work, harm);
  $('#verdict-saved').textContent = 'Sending the result.';
  box.hidden = false;
  $('#verdict-again').focus();
}
$('#verdict-look').addEventListener('click', () => { $('#verdict').hidden = true; note('The run is over. Leave takes you back.'); $('#hud-leave').disabled = false; });
$('#verdict-board').addEventListener('click', () => { location.hash = `#compete/${chosen}`; });
$('#verdict-again').addEventListener('click', () => {
  const { op, player, model, token } = run;
  start({ surgery: op.id, player, model, token }).catch((err) => note(err.message));
});

/** What an agent is told after each action (see agent.js). */
export function standing() {
  if (!run) return {};
  return {
    surgery: run.op.id, seconds_used: Math.round(seconds()), health: Math.ceil(run.health),
    harm: run.harm ? [...run.harm.items, ...run.stray.items].slice(0, 8).map((h) => ({ name: h.name, depth_mm: h.depth && Math.round(h.depth * 10) / 10, points: Math.round(h.points * 10) / 10 })) : [],
    over: run.ended ? (run.harm.critical ? `critical bleeding: ${run.harm.critical.name}` : 'the run has ended') : undefined,
  };
}

if (/[?&]agent\b/.test(location.search)) {
  enterAs('agent');
  import('./agent.js').then((m) => m.install({ start, end, standing, active, look }));
}
route();
