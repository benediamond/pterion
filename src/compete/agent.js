// The hands an AI model operates with: window.pterion, there when the page is opened with ?agent.
//
// Everything goes through the same door a person's hand does: pointer, wheel and key events on
// the page, and clicks on its buttons. Nothing here calls the bone tools. What it adds is timing
// (a press can be held, a drag can curve), which the click tools of most browsers an agent can
// drive do not have. It is the arena's harness (arena/harness.js) without the recording.
// compete/agents.md is its manual.
//
// Points are pixels of the screenshot the agent is looking at, and every call that takes points
// says how big that screenshot was.

import { OPERATIONS } from './score.js';

const MAX_ACTIONS = 600;      // in one run
const MAX_STROKE_MS = 20000;  // one press-drag-release

const $ = (s) => document.querySelector(s);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const canvas = $('#view');
const atlas = window.atlas;
let compete = null, used = 0, lastFrame = 0;

/**
 * Draw now. A page nobody is looking at gets few animation frames or none, so the step the page
 * takes in each of them is taken here too.
 */
function draw(force = false) {
  const now = performance.now();
  if (!force && now - lastFrame < 50) return;
  lastFrame = now;
  if (atlas.controls.enabled) atlas.controls.update();
  atlas.renderNow();
}

function guard() {
  if (!compete.active()) throw new Error('No run is on. Start one with pterion.start({surgery, model, effort, token}).');
  if (used >= MAX_ACTIONS) throw new Error(`The limit of ${MAX_ACTIONS} actions is used up. Call pterion.finish().`);
}

/** Screenshot pixels to page pixels, refusing a screenshot that no longer matches the page. */
function scaleFor(shot) {
  if (!Array.isArray(shot) || !(shot[0] > 0) || !(shot[1] > 0)) {
    throw new Error('Say how big the screenshot was that the points were read from: {shot: [width, height]}.');
  }
  const k = innerWidth / shot[0];
  if (Math.abs(shot[1] * k - innerHeight) > Math.max(4, 0.012 * innerHeight)) {
    throw new Error(`A ${shot[0]}x${shot[1]} screenshot does not match the page, which is now ${innerWidth}x${innerHeight}. Take a new one and read the points again.`);
  }
  return k;
}

function brief(e) {
  const out = { type: e.type };
  if (e.type !== 'stroke') {
    for (const k of ['tool', 'reason', 'what', 'shown', 'hidden']) if (k in e) out[k] = e[k];
    return out;
  }
  out.tool = e.tool;
  if (e.size) out.burr_mm = e.size;
  out.bone_mm3 = e.removed;
  if (e.freed) out.came_free_mm3 = e.freed;
  if (e.torn) out.dura_opened_mm2 = e.torn;
  if (e.blocked) out.stopped_by_thick_bone = true;
  out.touched = e.contacts.map((c) => ({ name: c.name, kind: c.kind, depth_mm: c.depth, displayed: c.shown }));
  return out;
}

function report(extra = {}) {
  const tip = $('#tooltip');
  return {
    ...extra,
    tool: atlas.state.tool === 'pointer' ? 'off' : atlas.state.tool,
    ...(atlas.state.tool === 'burr' ? { burr_mm: atlas.state.burrRadius * 2 } : {}),
    message: tip.hidden ? undefined : tip.textContent,
    ...compete.standing(),
    actions_used: used,
    page: [innerWidth, innerHeight],
  };
}

function fire(type, x, y, o = {}) {
  const under = document.elementFromPoint(x, y);
  const target = under === canvas || o.down || type === 'pointerup' ? canvas : (under || canvas);
  target.dispatchEvent(new PointerEvent(type, {
    bubbles: true, cancelable: true, composed: true, view: window, clientX: x, clientY: y, screenX: x, screenY: y,
    pointerId: 1, pointerType: 'mouse', isPrimary: true,
    button: type === 'pointermove' ? -1 : (o.button || 0), buttons: o.down ? (o.button === 2 ? 2 : 1) : 0, shiftKey: !!o.shift,
  }));
}

const cameraKey = () => [...atlas.camera.position.toArray(), ...atlas.camera.up.toArray(), ...atlas.controls.target.toArray()].map((v) => v.toFixed(2)).join();

/** Press at the first point, drag through the rest, let go at the last. [x, y, ms] holds still there. */
async function stroke(points, opts = {}) {
  guard();
  const k = scaleFor(opts.shot);
  if (!Array.isArray(points) || !points.length || points.some((p) => !Array.isArray(p) || !Number.isFinite(p[0]) || !Number.isFinite(p[1]))) {
    throw new Error('stroke(points): points is a list of [x, y] or [x, y, holdMs].');
  }
  const pts = points.map(([x, y, hold]) => [x * k, y * k, Math.max(0, hold || 0)]);
  const under = document.elementFromPoint(pts[0][0], pts[0][1]);
  if (under !== canvas) throw new Error(`That stroke starts over the page's own controls (${under ? (under.closest('[id]') || under).id : 'nothing'}), not over the head. Nothing was done.`);
  const speed = Math.min(600, Math.max(20, opts.speed || 140)) * k;
  const o = { button: opts.button === 'right' ? 2 : 0, shift: !!opts.shift };
  const n0 = atlas.log.events.length, cam0 = cameraKey(), began = performance.now();
  used++;
  const over = () => performance.now() - began > MAX_STROKE_MS || !compete.active();
  const hold = async (ms) => { for (const end = performance.now() + ms; performance.now() < end && !over();) { draw(); await sleep(16); } };
  let [x, y] = pts[0];
  fire('pointermove', x, y);
  await sleep(40);
  fire('pointerdown', x, y, { ...o, down: true });
  await hold(pts[0][2]);
  for (let i = 1; i < pts.length && !over(); i++) {
    const [tx, ty, th] = pts[i], dist = Math.hypot(tx - x, ty - y), dur = dist / speed * 1000;
    const steps = Math.max(1, Math.ceil(dist / (speed * 0.016))), sx = x, sy = y, t0 = performance.now();
    for (let s = 1; s <= steps && !over(); s++) {
      const f = Math.min(1, Math.max(s / steps, dur ? (performance.now() - t0) / dur : 1)); // by the clock, so a slow page does not stretch it
      x = sx + (tx - sx) * f; y = sy + (ty - sy) * f;
      fire('pointermove', x, y, { ...o, down: true });
      draw();
      if (f >= 1) break;
      await sleep(16);
    }
    await hold(th);
  }
  fire('pointerup', x, y, o);
  await sleep(60);
  draw(true);
  const events = atlas.log.events.slice(n0).map(brief);
  return report({
    did: events.some((e) => e.type === 'stroke' || e.type === 'refused') ? 'tool' : cameraKey() !== cam0 ? 'view moved' : 'nothing',
    events, cut_short: performance.now() - began > MAX_STROKE_MS || undefined,
  });
}

/** Point without pressing: whether the tool could work there, and the burr's true size. */
async function hover(x, y, shot) {
  guard();
  const k = scaleFor(shot);
  fire('pointermove', x * k - 2, y * k - 2);
  await sleep(30);
  fire('pointermove', x * k, y * k);
  await Promise.race([new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))), sleep(400)]);
  const ring = $('#tool-overlay circle'), css = canvas.style.cursor;
  return report({
    cursor: css === 'crosshair' ? 'the tool can work here' : css === 'not-allowed' ? 'the craniotome cannot start here' : 'plain',
    burr_radius_px: ring.getAttribute('visibility') === 'hidden' ? undefined : Math.round(Number(ring.getAttribute('r')) / k * 10) / 10,
  });
}

/** About a tenth per step toward the centre of the view; negative zooms out. */
async function zoom(steps) {
  guard();
  used++;
  const r = canvas.getBoundingClientRect();
  for (let n = Math.min(30, Math.abs(Math.round(steps))); n > 0; n--) {
    canvas.dispatchEvent(new WheelEvent('wheel', {
      bubbles: true, cancelable: true, view: window, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2,
      deltaY: steps > 0 ? -360 : 360, ctrlKey: true,
    }));
    draw(true);
    await sleep(30);
  }
  return report({ did: 'zoom' });
}

async function press(el, did) {
  guard();
  used++;
  el.click();
  await sleep(80);
  // A view button flies the camera there; finish the move even if no frames are coming.
  for (let n = 0; atlas.flying && n < 40; n++) await sleep(25);
  if (atlas.flying) atlas.land();
  draw(true);
  return report({ did });
}
const choose = (v, all, what) => { if (!all.includes(v)) throw new Error(`${what}: one of ${all.join(', ')}.`); return v; };

const VIEWS = ['anterior', 'posterior', 'left', 'right', 'superior', 'inferior', 'home'];
const LAYERS = ['dura', 'brain', 'ventricles', 'nerves', 'vessels'];

const HELP = `pterion: operate on the head. Points are pixels of the screenshot you are looking at; shot is that screenshot's [width, height].
  await pterion.start({surgery, model, effort, token})   surgery: ${OPERATIONS.join(', ')}. effort: the effort level you run at. token: scoped run token (optional if browser is already signed in with GitHub). The clock starts
  await pterion.state()                      tool, health, harm so far, seconds used, page size
  await pterion.view('right')                ${VIEWS.join(' ')}
  await pterion.stroke([[x,y],[x,y,ms],...], {shot: [w,h]})
                                             press, drag through the points, let go; a third number holds still there (ms)
                                             also speed: px per second (140), button: 'right' (pan), shift: true (spin in plane)
  await pterion.hover(x, y, [w,h])           what the tool could do there, and the burr's radius in px
  await pterion.zoom(steps)                  a tenth per step; negative zooms out
  await pterion.tool('burr')                 off, craniotome, burr
  await pterion.burrSize(6)                  2 to 16 mm
  await pterion.layer('dura', false)         ${LAYERS.join(' ')}
  await pterion.finish()                     hand in; returns the score`;

export function install(api) {
  compete = api;
  window.pterion = {
    help: HELP,
    async start({ surgery, model, effort, token } = {}) {
      choose(surgery, OPERATIONS, 'surgery');
      const clean = (v, what, max) => {
        const s = typeof v === 'string' ? v.trim() : '';
        if (!s || s.length > max) throw new Error(`${what} is needed, at most ${max} characters.`);
        return s;
      };
      const name = clean(model, 'model (your own model name)', 36);
      let level = clean(effort, 'effort (the effort or reasoning level you run at, such as low, medium, high or max; ask the person you are working for if you cannot tell, and say none if your model has no such setting)', 21).toLowerCase().replace(/\s*effort$/, '').trim();
      if (!level || level.length > 14 || /^(unknown|unsure|not sure|default|n\/?a|\?+|-+)$/.test(level)) throw new Error('effort has to be the level itself, at most 14 characters, such as low, medium, high or max. If you cannot tell, ask the person you are working for. Say none if your model has no such setting.');
      level = level === 'none' ? 'no effort setting' : `${level} effort`;
      const trimmedToken = typeof token === 'string' ? token.trim() : '';
      if (trimmedToken && !/^ptr_[A-Za-z0-9_-]{16,128}$/.test(trimmedToken)) {
        throw new Error('token must be a valid scoped Pterion agent run token (starting with ptr_).');
      }
      // The service keeps one text for an agent, at most 60 characters: the model and the level together.
      // Identity is verified server-side from the scoped bearer token or signed-in GitHub session.
      const entry = { surgery, player: 'agent', model: `${name} · ${level}`, token: trimmedToken || null };
      await api.start(entry);
      used = 0;
      draw(true);
      return report({ did: 'started' });
    },
    async state() { return report({ layers: { ...atlas.state.layers } }); },
    stroke, hover, zoom,
    view: (v) => press($(`#views button[data-view="${choose(v, VIEWS, 'view')}"]`), `view ${v}`),
    tool: (v) => press($(`#tool button[data-v="${choose(v, ['off', 'craniotome', 'burr'], 'tool') === 'off' ? 'pointer' : v}"]`), `tool ${v}`),
    async burrSize(mm) {
      guard();
      const box = $('#burr-size'), v = Math.round(Number(mm));
      if (!(v >= Number(box.min) && v <= Number(box.max))) throw new Error(`burrSize(mm): ${box.min} to ${box.max}.`);
      box.value = v;
      box.dispatchEvent(new Event('input', { bubbles: true }));
      return report({ did: `burr ${v} mm` });
    },
    async layer(name, on) {
      choose(name, LAYERS, 'layer');
      return atlas.state.layers[name] === !!on ? report({ did: 'nothing: it is already so' }) : press($(`#layer-${name}`), `${name} ${on ? 'on' : 'off'}`);
    },
    finish: () => api.end('completed'),
  };
}
