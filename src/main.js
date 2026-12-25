import * as THREE from 'three';
import { TrackballControls } from 'three/addons/controls/TrackballControls.js';
import { TransformControls } from 'three/addons/controls/TransformControls.js';
import { createLighting } from './lighting.js';
import { tissueOptions, applyTissue } from './tissue.js';
import { VOXEL, LOW_POWER, emptyVolume, flushVolumes, uploadTimes, CarveVolume, injectCarve, injectTorn, tornUniforms, wallMaterial, wallUniforms, resectUniforms, injectResect, injectUnderside, brainWallMaterial, brainWallUniforms, pialUniforms, pialWhole } from './carve.js';
import { MeshBVH } from './bvh.js';
import { BoneGrid } from './bonegrid.js';
import { BrainGrid } from './braingrid.js';
import { tidyPia, bornePia } from './pia.js';
import { clearDura } from './durascraps.js';
import { DuraEdge } from './duraedge.js';
import { log } from './log.js';
import { flapRegions, rasterize } from './flaps.js';
import { Coagulation, ON_DURA } from './bipolar.js';

// Viewer space: X = patient left, Y = superior, Z = anterior. Units are millimetres.

const $ = (sel) => document.querySelector(sel);
const canvas = $('#view');
const stage = $('#stage');
const X = new THREE.Vector3(1, 0, 0);
const Y = new THREE.Vector3(0, 1, 0);
const Z = new THREE.Vector3(0, 0, 1);
const rad = THREE.MathUtils.degToRad;
const deg = THREE.MathUtils.radToDeg;
const clamp = THREE.MathUtils.clamp;

// ---------------------------------------------------------------- renderer

// What the page was doing when the graphics were last lost, kept for the next visit (see gpuLost).
const GPU_LOST = 'pterion-gpu-lost';
const lastLoss = () => { try { return JSON.parse(localStorage.getItem(GPU_LOST)); } catch { return null; } };
const lossLine = (l) => l && `${new Date(l.at).toLocaleString()}: lost ${l.t} s after loading, while ${l.doing}; `
  + `${l.tris} triangles${l.calls ? ` in ${l.calls} draws` : ''} a frame at ${l.dpr}x`
  + `${l.ago !== undefined ? `, last frame ${l.ago} ms before` : ''}${l.live ? `; cut volumes on the GPU: ${l.live}` : ''}`
  + `${l.sent !== undefined ? `; ${l.sent} volume updates in the last 2 s` : ''}`
  + `; ${l.gpu}.`;
// A phone draws at no more than 1.5 device pixels to the CSS pixel: at 2 or 3 the buffers alone take
// tens of megabytes of a graphics memory the volumes in carve.js already crowd.
let FULL_DPR = Math.min(window.devicePixelRatio || 1, LOW_POWER ? 1.5 : 2);

let renderer;
try {
  renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, stencil: true });
} catch (err) {
  // The browser gives no 3D graphics to the page: most often because they crashed here before
  // and Chrome has turned them off for the site until it is restarted.
  const box = $('#gpu-fail');
  box.hidden = false;
  const l = lossLine(lastLoss());
  if (l) box.querySelector('.gpu-fail-last').textContent = `Last time: ${l}`;
  throw err;
}
const GPU = (() => {
  try {
    const gl = renderer.getContext(), ext = gl.getExtension('WEBGL_debug_renderer_info');
    return String(gl.getParameter(ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER)).replace(/^ANGLE \((.*)\)$/, '$1').slice(0, 80);
  } catch { return 'unknown graphics'; }
})();
renderer.setPixelRatio(FULL_DPR);
renderer.setClearColor(0x000000, 0);
renderer.localClippingEnabled = true;
// No shadows on a phone: a Pixel 10 (PowerVR) loses the graphics within seconds of drawing them.
renderer.shadowMap.enabled = !LOW_POWER;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.shadowMap.autoUpdate = false;
renderer.shadowMap.needsUpdate = true;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 0.95;

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(32, 1, 5, 5000);
const HOME = { pos: new THREE.Vector3(300, 50, 520), target: new THREE.Vector3(0, -8, 0), up: Y.clone() };
camera.position.copy(HOME.pos);
// Vessels live on their own layer so the highlight mask can be drawn without them; otherwise
// every artery crossing a highlighted bone would be outlined as well.
const VESSEL_LAYER = 1;
camera.layers.enable(VESSEL_LAYER);
scene.add(camera);

const lighting = createLighting(renderer, scene, LOW_POWER);
const keyLight = lighting.key;

// The browser can take the graphics context away: on a phone when graphics memory runs short, or
// when the graphics process restarts. three.js asks for it back. When it comes back, everything
// with a copy on this side (meshes, and the voxel volumes, whose arrays are kept up to date) is
// sent again by itself; what was only ever drawn on the graphics side is drawn again here. On a
// phone, or lost a second time, the page then draws at one pixel to the CSS pixel and without
// shadows, to ask less. What it was doing at the time is shown and kept (GPU_LOST), so that a
// report from a phone can say what ran out.
let contextLosses = 0, restoreWait = 0;
const gpuNote = $('#gpu-note');
const loadedAt = performance.now();
let turnedAt = -1e9, framesDrawn = 0, drawnAt = 0;
canvas.addEventListener('webglcontextlost', (e) => {
  e.preventDefault();
  contextLosses++;
  const now = performance.now(), hidden = document.visibilityState === 'hidden';
  const loss = {
    at: Date.now(), t: Math.round((now - loadedAt) / 1000), gpu: GPU, dpr: renderer.getPixelRatio(),
    tris: renderer.info.render.triangles.toLocaleString('en'), calls: renderer.info.render.calls, frames: framesDrawn,
    ago: Math.round(now - drawnAt),
    sent: uploadTimes.filter((t) => t > now - 2000).length,
    live: [['bone', carve], ['dura', torn], ['brain', resect], ['pia', pial]].filter(([, v]) => v?.live).map(([k]) => k).join(', ') || 'none',
    doing: hidden ? 'in the background'
      : `${now - turnedAt < 1500 ? 'turning the head' : 'still'} (${loaded ? `tool ${state.tool}${carve?.active ? ', bone cut' : ''}${torn?.active ? ', dura open' : ''}` : 'still loading'})`,
  };
  if (!hidden) try { localStorage.setItem(GPU_LOST, JSON.stringify(loss)); } catch {}
  gpuNote.hidden = false;
  gpuNote.querySelector('span').textContent = 'The graphics were reset. Restoring the view…';
  gpuNote.querySelector('small').textContent = lossLine(loss);
  clearTimeout(restoreWait);
  restoreWait = setTimeout(() => {
    gpuNote.querySelector('span').textContent = 'The graphics stopped. Reload to carry on: your bone cuts are kept.';
  }, 4000);
});
canvas.addEventListener('webglcontextrestored', () => {
  clearTimeout(restoreWait);
  gpuNote.hidden = true;
  if (contextLosses > 1 || LOW_POWER) {
    FULL_DPR = 1;
    renderer.shadowMap.enabled = false;
  }
  lighting.rebuildEnvironment();
  fitView();
  if (loaded) warmShaders();
  invalidateShadows();
  hlDirty = true;
  requestRender();
});
let dirty = true;
const requestRender = () => { dirty = true; };
const invalidateShadows = () => { renderer.shadowMap.needsUpdate = true; };

// On slower high-DPI GPUs (e.g. integrated Intel on Retina laptops), step down to 1x CSS pixels
// while actively dragging or sliding the cut plane, then snap back to crisp full DPR once still.
let slowGpu = false, slowStreak = 0, lastFrameAt = 0, interactDpr = false, interactTimer = 0, previewing = false;
function syncCanvasSize(dpr) {
  if (previewing) return;
  const w = stage.clientWidth, h = stage.clientHeight;
  if (!w || !h) return;
  renderer.setPixelRatio(dpr);
  renderer.setSize(w, h, false);
  const buf = renderer.getDrawingBufferSize(hlLineMat.uniforms.uRes.value);
  hlLineMat.uniforms.uWidth.value = 2.2 * dpr;
  edgePass.material.uniforms.uPx.value.set(1 / buf.x, 1 / buf.y);
  edgePass.material.uniforms.uWidth.value = 1.15 * dpr;
}
function noteInteractiveMove() {
  if (FULL_DPR <= 1 || !slowGpu) return;
  if (!interactDpr) {
    interactDpr = true;
    syncCanvasSize(1);
  }
  clearTimeout(interactTimer);
  interactTimer = setTimeout(() => {
    interactDpr = false;
    syncCanvasSize(FULL_DPR);
    requestRender();
  }, 130);
}

// ---------------------------------------------------------------- state

const state = {
  hovered: null,
  selected: null,
  isolated: null,  // { part, on: boolean[], layers: object } while Isolate is toggled on
  undo: [],
  layers: { bone: true, vessels: true, brain: true, ventricles: true, dura: true, nerves: true },
  boneOpacity: 1,
  clickRemoves: false,
  tool: 'pointer', // 'pointer' | 'craniotome' | 'burr' | 'knife' | 'aspirator' | 'bipolar'
  burrRadius: 3,
  cusaRadius: 1.5, // the aspirator's tip, mm
  soft: false,     // and it is one on the brain (see bony)
  compete: false,  // a scored run is on: no undo of bone, no cross-section, every bone on show, cuts not saved
  locked: false,   // the bone tools are switched off (a run has ended)
  review: false,   // a finished run is being looked at or played back: the cross-section is there again
  advanced: false, // craniotome starts at a hole, a cut or a bone edge and cuts a line; the flap lifts out once cut free
  section: {
    on: false, preset: 'axial', flip: -1, t: 0, a: 0, b: 0,
    q: new THREE.Quaternion(), cutVessels: true, outline: true, drag: 'view', wheel: true,
  },
};
const parts = [];
const pickables = [];
let groups = [];
let defaultOff = new Set();
const modelBox = new THREE.Box3();
let carve = null; // bone removed by the craniotome and burr (see carve.js)
let torn = null;  // dura opened by the burr or the dural knife, on the same grid
let duraEdge = null; // what is seen of the dura's thickness where it has been cut (duraedge.js)
let coag = null; // vessels the bipolar has closed (bipolar.js)
let resect = null; // brain taken with the aspirator or the burr, on the same grid
let pial = null; // pia that has been opened, on the same grid
let brainGrid = null; // where the brain is, cell by cell (see braingrid.js)
let grid = null;  // where the bone is, cell by cell (see bonegrid.js)
let boneKey = ''; // the bones the grid was last built for
let loaded = false;
let barriers = []; // displayed dura, brain and ventricle parts: what stops a bone tool (see reachable)
const hooks = { contact: null, stroke: null, tool: null, dura: null, section: null }; // what a scored run listens to (see src/compete/compete.js)
let barrierShown = false; // whether any of them is dura or brain

// ---------------------------------------------------------------- materials

const clipPlane = new THREE.Plane(new THREE.Vector3(0, -1, 0), 0);
// Keep one plane in every toggleable material: Section changes a uniform, not the
// shader's plane count. The idle plane is placed below all anatomy once it loads.
const keepAllPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
const SECTION_CLIP = [clipPlane], KEEP_ALL_CLIP = [keepAllPlane];

// The black line around a highlighted bone is found in image space. Whenever a bone is
// hovered or selected the scene is drawn a second time into an off-screen "mask", with every
// material writing a flat id instead of its colour; a final full-screen pass then inks the
// pixels where that id changes. Because it is the real scene that is drawn, the line follows
// whatever is actually visible: sutures, cut planes, craniotomy edges, things in front.
const MASK = { none: 0, hover: 2 / 8, hoverWall: 3 / 8, selected: 5 / 8, selectedWall: 6 / 8 };
const maskUniforms = { uMaskOn: { value: 0 } };
function injectMask(shader, id) {
  shader.uniforms.uMaskOn = maskUniforms.uMaskOn;
  shader.uniforms.uMaskId = { value: id };
  shader.fragmentShader = shader.fragmentShader
    .replace('#include <common>', '#include <common>\nuniform float uMaskOn;\nuniform float uMaskId;')
    .replace('#include <map_fragment>',
      'if (uMaskOn > 0.5) { gl_FragColor = vec4(uMaskId, 0.0, 0.0, 1.0); return; }\n#include <map_fragment>');
}

function materialSet(hex, roughness, envMapIntensity = 0.6, glass = 0, tissue = null) {
  const finish = tissueOptions(tissue);
  const Material = finish.clearcoat ? THREE.MeshPhysicalMaterial : THREE.MeshStandardMaterial;
  const base = new Material({
    color: hex, roughness, metalness: 0, side: THREE.FrontSide, envMapIntensity,
    shadowSide: THREE.FrontSide, clipShadows: true, ...finish,
  });
  // See-through: both sides drawn (three draws the far side first), nothing hidden behind it.
  if (glass) Object.assign(base, { transparent: true, opacity: glass, depthWrite: false, side: THREE.DoubleSide });
  const hover = base.clone();
  hover.emissive.copy(base.color).multiplyScalar(0.3);
  const sel = base.clone();
  sel.color.lerp(new THREE.Color(0xffa914), 0.6);
  sel.emissive.set(0x5a3300);
  for (const m of [base, hover, sel]) m.onBeforeCompile = plainShader;
  return { base, hover, sel };
}
function plainShader(shader) { injectMask(shader, this.userData.maskId || 0); }
const mats = {
  bone: materialSet(0xead5ae, 0.66, 0.55, 0, 'bone'),
  tooth: materialSet(0xf4f0e6, 0.28, 0.9, 0, 'tooth'),
  artery: materialSet(0xc62f28, 0.34, 0.9, 0, 'artery'),
  vein: materialSet(0x3460cc, 0.36, 0.9, 0, 'vein'),
  sinus: materialSet(0x3f86e0, 0.36, 0.9, 0, 'sinus'),
};
// Brain, ventricles, dura and nerves. Each part's tissue (from the data) picks its surface
// colour and the colour of its cut face. The cut fills are painted in `order`, later over
// earlier, so on a slice the deep nuclei show inside the white matter that encloses them.
// A hollow tissue has no cut fill, and a glass one is drawn see-through at that opacity: the
// ventricles are light blue casts of fluid, and a cut through one opens into it, onto the brain
// that walls it (tools/build_brain.py makes those walls meet the ventricle).
const TISSUE = {
  white: { color: 0xefe5d4, rough: 0.55, cut: 0xe2d8c6, order: -9 },
  grey: { color: 0xd9a99a, rough: 0.5, cut: 0xa9786e, order: -8 },
  // The hippocampus and amygdala: pale in the fresh brain, a shade lighter than the cortex.
  limbic: { color: 0xe6c0b3, rough: 0.5, cut: 0xc69c90, order: -7 },
  nucleus: { color: 0xb5857f, rough: 0.55, cut: 0x7d5556, order: -6 },
  csf: { color: 0x4aa8dc, rough: 0.25, cut: 0x1c5670, order: -5, hollow: true, glass: 0.45 },
  plexus: { color: 0xcf5f6a, rough: 0.5, cut: 0xc9505c, order: -4 },
  // The pia is not a layer of its own to look at: it is the surface of the cortex, from outside (injectResect) and from within (injectUnderside).
  // This is what its underside looks like, seen where the brain on it has been taken.
  pia: { color: 0xd07a72, rough: 0.38, cut: 0xd07a72, order: -3, hollow: true },
  dura: { color: 0xb7b4c4, rough: 0.7, cut: 0x6c6790, order: -2 },
  nerve: { color: 0xf0cf4a, rough: 0.45, cut: 0xf5d23c, order: -1 },
  // The fluid spaces of the inner ear, hollowed out of the temporal bone (tools/labyrinth.py).
  labyrinth: { color: 0x9fd3ea, rough: 0.3, cut: 0x4c9cc2, order: 0 },
};
for (const [key, t] of Object.entries(TISSUE)) mats[key] = materialSet(t.color, t.rough, 0.7, t.glass, key);
// Thin, branching structures. They are left out of the outline mask (see VESSEL_LAYER) and
// are not outlined themselves.
const THREADLIKE = new Set(['artery', 'vein', 'sinus', 'nerve']);

function carveShader(shader) { injectCarve(shader); }
// Where a venous sinus runs in the dura, its outer face shows it as a faint blue band. The atlas has how
// strongly at each vertex (tools/build_layers.py); see syncBand for the second number, which lights it up.
const BAND_COLOR = /* glsl */`
diffuseColor.rgb = mix(diffuseColor.rgb, mix(vec3(0.255, 0.345, 0.545), vec3(0.95, 0.42, 0.05), smoothstep(0.5, 1.0, vBand.y)),
  smoothstep(0.1, 0.9, vBand.x) * (0.55 + 0.35 * smoothstep(0.0, 0.5, vBand.y)));`;
function duraShader(shader) {
  shader.vertexShader = shader.vertexShader
    .replace('#include <common>', '#include <common>\nattribute vec2 band;\nvarying vec2 vBand;')
    .replace('#include <begin_vertex>', '#include <begin_vertex>\nvBand = band;');
  shader.fragmentShader = shader.fragmentShader
    .replace('#include <common>', '#include <common>\nvarying vec2 vBand;')
    .replace('#include <color_fragment>', `#include <color_fragment>\n${BAND_COLOR}`);
  injectTorn(shader);
  injectMask(shader, this.userData.maskId || 0);
}
function duraCapShader(shader) { injectTorn(shader); injectMask(shader, this.userData.maskId || 0); }
function litShader(shader) { injectCarve(shader); injectMask(shader, this.userData.maskId || 0); }
function resectShader(shader) { injectResect(shader); injectMask(shader, this.userData.maskId || 0); }
// Brain and ventricles: what the aspirator or the burr has taken is not drawn. The choroid plexus stays when
// the brain round it goes, as the vessels do.
const RESECTABLE = new Set(['white', 'grey', 'limbic', 'nucleus', 'csf']);
for (const key of Object.keys(mats)) {
  if (THREADLIKE.has(key)) continue;
  mats[key].hover.userData.maskId = MASK.hover;
  mats[key].sel.userData.maskId = MASK.selected;
}
for (const key of ['bone', 'tooth']) {
  for (const m of Object.values(mats[key])) m.onBeforeCompile = litShader;
}
// Through an opening the far face of the dura shows from behind, so both sides are drawn.
for (const m of Object.values(mats.dura)) { m.onBeforeCompile = duraShader; m.side = THREE.DoubleSide; }
for (const key of RESECTABLE) for (const m of Object.values(mats[key])) m.onBeforeCompile = resectShader;
// The pia from within: the inner side of the brain's surface, drawn for the parts next to what has been taken (syncUndersides).
const underside = mats.pia.base.clone();
underside.side = THREE.BackSide;
underside.onBeforeCompile = (shader) => { injectUnderside(shader); injectMask(shader, 0); };
// The edge of the dura where it has been cut, between its two faces (duraedge.js).
const duraEdgeMat = mats.dura.base.clone();
duraEdgeMat.color.lerp(new THREE.Color(0.42, 0.05, 0.06), 0.3); // as the faces redden toward it (injectTorn)
duraEdgeMat.emissive.copy(duraEdgeMat.color).multiplyScalar(0.22); // a narrow face, half of it turned from the light: never black
duraEdgeMat.onBeforeCompile = (shader) => injectMask(shader, 0);
// Compose material detail with the anatomical clipping/mask hooks. Cache by shader
// family, not by structure or selection, so every tissue reuses the same programs.
for (const [key, set] of [...Object.entries(mats), ['pia', { underside }], ['dura', { duraEdgeMat }]]) {
  for (const m of Object.values(set)) {
    m.clippingPlanes = KEEP_ALL_CLIP;
    applyTissue(m, key);
  }
}
// Shadows have to respect removed bone too, or a craniotomy would let no light in. The same for dura.
const duraDepthMat = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking });
duraDepthMat.onBeforeCompile = (shader) => injectTorn(shader);
const boneDepthMat = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking });
boneDepthMat.onBeforeCompile = carveShader;
const brainDepthMat = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking });
brainDepthMat.onBeforeCompile = (shader) => injectResect(shader);

/**
 * Per-vertex concavity in 0..1 (0.5 = flat, higher = hollow): how far a vertex sits below
 * the average of its neighbours, at the scale of one edge and again after smoothing.
 * Vertices are welded by position first so seams in the source mesh do not show up as creases.
 */
function computeCavity(geometry) {
  const pos = geometry.attributes.position.array;
  const nor = geometry.attributes.normal.array;
  const idx = geometry.index.array;
  const n = pos.length / 3;
  const weld = new Uint32Array(n);
  const seen = new Map();
  for (let v = 0; v < n; v++) {
    const ix = Math.round(pos[3 * v] * 50) + 16384;
    const iy = Math.round(pos[3 * v + 1] * 50) + 16384;
    const iz = Math.round(pos[3 * v + 2] * 50) + 16384;
    const k = (ix * 32768 + iy) * 32768 + iz;
    const w = seen.get(k);
    if (w === undefined) { seen.set(k, v); weld[v] = v; } else weld[v] = w;
  }
  const sum = new Float32Array(n * 3), wn = new Float32Array(n * 3), cnt = new Float32Array(n);
  for (let v = 0; v < n; v++) {
    const w = 3 * weld[v];
    wn[w] += nor[3 * v]; wn[w + 1] += nor[3 * v + 1]; wn[w + 2] += nor[3 * v + 2];
  }
  let edge = 0;
  for (let t = 0; t < idx.length; t += 3) {
    for (let e = 0; e < 3; e++) {
      const a = weld[idx[t + e]], b = weld[idx[t + (e + 1) % 3]];
      const dx = pos[3 * b] - pos[3 * a], dy = pos[3 * b + 1] - pos[3 * a + 1], dz = pos[3 * b + 2] - pos[3 * a + 2];
      edge += Math.hypot(dx, dy, dz);
      sum[3 * a] += pos[3 * b]; sum[3 * a + 1] += pos[3 * b + 1]; sum[3 * a + 2] += pos[3 * b + 2]; cnt[a]++;
      sum[3 * b] += pos[3 * a]; sum[3 * b + 1] += pos[3 * a + 1]; sum[3 * b + 2] += pos[3 * a + 2]; cnt[b]++;
    }
  }
  const meanEdge = edge / idx.length || 1;
  const raw = new Float32Array(n);
  for (let v = 0; v < n; v++) {
    if (weld[v] !== v || !cnt[v]) continue;
    const len = Math.hypot(wn[3 * v], wn[3 * v + 1], wn[3 * v + 2]) || 1;
    raw[v] = ((sum[3 * v] / cnt[v] - pos[3 * v]) * wn[3 * v]
      + (sum[3 * v + 1] / cnt[v] - pos[3 * v + 1]) * wn[3 * v + 1]
      + (sum[3 * v + 2] / cnt[v] - pos[3 * v + 2]) * wn[3 * v + 2]) / (len * meanEdge);
  }
  let smooth = raw.slice();
  const acc = new Float32Array(n);
  for (let pass = 0; pass < 4; pass++) {
    acc.fill(0);
    for (let t = 0; t < idx.length; t += 3) {
      for (let e = 0; e < 3; e++) {
        const a = weld[idx[t + e]], b = weld[idx[t + (e + 1) % 3]];
        acc[a] += smooth[b]; acc[b] += smooth[a];
      }
    }
    const next = new Float32Array(n);
    for (let v = 0; v < n; v++) if (cnt[v]) next[v] = 0.4 * smooth[v] + 0.6 * acc[v] / cnt[v];
    smooth = next;
  }
  const out = new Float32Array(n);
  for (let v = 0; v < n; v++) {
    const w = weld[v];
    out[v] = clamp(0.5 + 0.9 * raw[w] + 3.2 * smooth[w], 0, 1);
  }
  geometry.setAttribute('cavity', new THREE.BufferAttribute(out, 1));
}
const capKeyOf = { bone: 'bone', tooth: 'bone', artery: 'artery', vein: 'vein', sinus: 'vein' };
for (const key of Object.keys(TISSUE)) capKeyOf[key] = key;

// Cut surfaces are filled with the stencil buffer: count back faces minus front faces
// of every closed mesh in front of the plane, then paint the plane where the count is
// non-zero. One pass per tissue type so each gets its own cut colour.
function stencilMaterial(side, op) {
  return new THREE.MeshBasicMaterial({
    side, colorWrite: false, depthWrite: false, depthTest: false,
    stencilWrite: true, stencilFunc: THREE.AlwaysStencilFunc,
    stencilFail: op, stencilZFail: op, stencilZPass: op,
    clippingPlanes: [clipPlane],
  });
}
const caps = {};
const planeObj = new THREE.Group();
planeObj.visible = false;
scene.add(planeObj);
// 520 mm square covers every point of the head's bounding box (max corner distance ~240 mm) at any
// tilt or slice position, while avoiding massive off-head fill. stencilFail: KeepStencilOp lets
// hardware early-stencil reject every pixel outside the cut; ZPass/ZFail: Replace resets stencil
// to 0 in-pass without mid-frame clearStencil() flushes.
const capGeo = new THREE.PlaneGeometry(520, 520);
const stencilResetMat = new THREE.MeshBasicMaterial({
  side: THREE.DoubleSide, colorWrite: false, depthWrite: false, depthTest: false,
  stencilWrite: true, stencilRef: 0, stencilFunc: THREE.NotEqualStencilFunc,
  stencilFail: THREE.KeepStencilOp, stencilZFail: THREE.ReplaceStencilOp, stencilZPass: THREE.ReplaceStencilOp,
});
function makeCapReset(order) {
  const m = new THREE.Mesh(capGeo, stencilResetMat);
  m.renderOrder = order;
  m.visible = false;
  m.raycast = () => {};
  planeObj.add(m);
  return m;
}
for (const [key, order, color] of [
  ...Object.entries(TISSUE).map(([key, t]) => [key, t.order, t.cut]),
  ['bone', 1, 0xc9b184], ['artery', 2, 0xff6b57], ['vein', 3, 0x6d9dff],
]) {
  const cap = new THREE.Mesh(
    capGeo,
    new THREE.MeshStandardMaterial({
      color, roughness: 0.95, metalness: 0, side: THREE.DoubleSide,
      stencilWrite: true, stencilRef: 0, stencilFunc: THREE.NotEqualStencilFunc,
      stencilFail: THREE.KeepStencilOp, stencilZFail: THREE.ReplaceStencilOp, stencilZPass: THREE.ReplaceStencilOp,
    }),
  );
  cap.material.onBeforeCompile = key === 'bone' ? litShader : key === 'dura' ? duraCapShader : RESECTABLE.has(key) ? resectShader : plainShader;
  if (THREADLIKE.has(key)) cap.layers.set(VESSEL_LAYER);
  cap.renderOrder = order + 0.5;
  planeObj.add(cap);
  // Bone and dura caps can discard pixels inside carved/torn openings, leaving stencil non-zero
  // there; a zero-cost reset quad clears those pixels in-pass when carve or torn is active.
  const reset = (key === 'bone' || key === 'dura' || RESECTABLE.has(key)) ? makeCapReset(order + 0.55) : null;
  caps[key] = {
    order, cap, reset,
    back: stencilMaterial(THREE.BackSide, THREE.IncrementWrapStencilOp),
    front: stencilMaterial(THREE.FrontSide, THREE.DecrementWrapStencilOp),
  };
}

// Walls of craniotomies and burr holes: a second stencil count over the bone, this time with
// the removed region left out, then a pass that draws the wall wherever the count is non-zero.
const carvePass = {
  back: stencilMaterial(THREE.BackSide, THREE.IncrementWrapStencilOp),
  front: stencilMaterial(THREE.FrontSide, THREE.DecrementWrapStencilOp),
  wall: wallMaterial(maskUniforms.uMaskOn),
  wallHover: wallMaterial(maskUniforms.uMaskOn, MASK.hoverWall, 0xf0dcae, 0.45),
  wallSel: wallMaterial(maskUniforms.uMaskOn, MASK.selectedWall, 0xe9a23b, 0.6),
  between: wallMaterial(maskUniforms.uMaskOn, 0, 0xffffff, 0, true),
  betweenHover: wallMaterial(maskUniforms.uMaskOn, MASK.hoverWall, 0xf0dcae, 0.45, true),
  betweenSel: wallMaterial(maskUniforms.uMaskOn, MASK.selectedWall, 0xe9a23b, 0.6, true),
  order: 5,
};
carvePass.back.onBeforeCompile = carveShader;
carvePass.front.onBeforeCompile = carveShader;
// Keep all bone until Section is on; the idle cut must not hide craniotomy walls.
carvePass.back.clippingPlanes = carvePass.front.clippingPlanes = KEEP_ALL_CLIP;
wallUniforms.uKeyDir.value.copy(keyLight.position).normalize();
const carveClear = new THREE.Mesh(
  new THREE.PlaneGeometry(2, 2),
  new THREE.ShaderMaterial({
    colorWrite: false, depthTest: false, depthWrite: false,
    stencilWrite: true, stencilRef: 0, stencilFunc: THREE.NotEqualStencilFunc,
    stencilFail: THREE.KeepStencilOp, stencilZFail: THREE.ReplaceStencilOp, stencilZPass: THREE.ReplaceStencilOp,
    vertexShader: 'void main() { gl_Position = vec4(position.xy, 0.0, 1.0); }',
    fragmentShader: 'void main() {}',
  }),
);
carveClear.frustumCulled = false;
carveClear.renderOrder = carvePass.order + 0.9;
carveClear.visible = false;
carveClear.raycast = () => {};
scene.add(carveClear);

// Walls of a cavity in the brain (see brainWallMaterial): one box laid over everything taken.
const brainWall = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), brainWallMaterial(maskUniforms.uMaskOn));
brainWall.renderOrder = 11;
brainWall.frustumCulled = false;
brainWall.visible = false;
brainWall.raycast = () => {};
scene.add(brainWall);

// The highlighted (selected or hovered) bone gets its own cut colour and a black outline on
// the cut, so its edges can be told apart from the neighbouring bones in cross-section.
const hlLineMat = new THREE.ShaderMaterial({
  uniforms: { uRes: { value: new THREE.Vector2(1, 1) }, uWidth: { value: 2.5 } },
  side: THREE.DoubleSide,
  vertexShader: /* glsl */`
    attribute vec3 other;
    attribute float side;
    uniform vec2 uRes;
    uniform float uWidth;
    void main() {
      vec4 a = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      vec4 b = projectionMatrix * modelViewMatrix * vec4(other, 1.0);
      vec2 d = (b.xy / b.w - a.xy / a.w) * uRes;
      d = normalize(d + vec2(1e-5, 0.0));
      a.xy += vec2(-d.y, d.x) * side * uWidth / uRes * a.w;
      a.z -= 0.0006 * a.w; // sit just in front of the cut surface
      gl_Position = a;
    }`,
  fragmentShader: 'void main() { gl_FragColor = vec4(0.0, 0.0, 0.0, 1.0); }',
});
function makeHighlight(order, color, maskId) {
  const back = new THREE.Mesh(new THREE.BufferGeometry(), caps.bone.back);
  const front = new THREE.Mesh(back.geometry, caps.bone.front);
  const cap = new THREE.Mesh(caps.bone.cap.geometry, caps.bone.cap.material.clone());
  cap.material.color.set(color);
  cap.material.userData.maskId = maskId;
  cap.material.onBeforeCompile = litShader;
  const boneCap = cap.material, duraCap = boneCap.clone();
  duraCap.onBeforeCompile = duraCapShader;
  const reset = makeCapReset(order + 0.15);
  const line = new THREE.Mesh(new THREE.BufferGeometry(), hlLineMat);
  back.renderOrder = front.renderOrder = order;
  cap.renderOrder = order + 0.1;
  line.renderOrder = order + 0.2;
  for (const m of [back, front, cap, line]) { m.visible = false; m.frustumCulled = false; m.raycast = () => {}; }
  scene.add(back, front, line);
  planeObj.add(cap);
  return { back, front, cap, reset, line, boneCap, duraCap, part: null };
}
const highlight = {
  selected: makeHighlight(4, 0xe9a23b, MASK.selected),
  hovered: makeHighlight(4.4, 0xead9b0, MASK.hover),
};

const maskTarget = new THREE.WebGLRenderTarget(4, 4, {
  depthBuffer: true, stencilBuffer: true, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter,
});
const edgePass = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.ShaderMaterial({
  uniforms: { uMask: { value: maskTarget.texture }, uPx: { value: new THREE.Vector2(1, 1) }, uWidth: { value: 2 } },
  depthTest: false, depthWrite: false, transparent: true, toneMapped: false,
  vertexShader: 'void main() { gl_Position = vec4(position.xy, 0.0, 1.0); }',
  fragmentShader: /* glsl */`
    uniform sampler2D uMask;
    uniform vec2 uPx;
    uniform float uWidth;
    float idAt(vec2 uv) { return floor(texture2D(uMask, uv).r * 8.0 + 0.5); }
    void main() {
      vec2 uv = gl_FragCoord.xy * uPx;
      float here = idAt(uv);
      vec2 s = uWidth * uPx, d = s * 0.70710678;
      float n = float(idAt(uv + vec2( s.x,  0.0)) != here)
              + float(idAt(uv + vec2(-s.x,  0.0)) != here)
              + float(idAt(uv + vec2( 0.0,  s.y)) != here)
              + float(idAt(uv + vec2( 0.0, -s.y)) != here)
              + float(idAt(uv + vec2( d.x,  d.y)) != here)
              + float(idAt(uv + vec2(-d.x,  d.y)) != here)
              + float(idAt(uv + vec2( d.x, -d.y)) != here)
              + float(idAt(uv + vec2(-d.x, -d.y)) != here);
      float alpha = smoothstep(0.0, 3.0, n);
      if (alpha <= 0.0) discard;
      gl_FragColor = vec4(0.0, 0.0, 0.0, alpha);
    }`,
}));
edgePass.frustumCulled = false;
edgePass.renderOrder = 100;
edgePass.visible = false;
edgePass.raycast = () => {};
scene.add(edgePass);
let hlDirty = true;

const outline = new THREE.Group();
{
  const h = 135;
  const ring = new THREE.LineLoop(
    new THREE.BufferGeometry().setFromPoints([[-h, -h], [h, -h], [h, h], [-h, h]].map(([x, y]) => new THREE.Vector3(x, y, 0))),
    new THREE.LineBasicMaterial({ color: 0xf2a93b }),
  );
  const sheet = new THREE.Mesh(
    new THREE.PlaneGeometry(2 * h, 2 * h),
    new THREE.MeshBasicMaterial({ color: 0xf2a93b, transparent: true, opacity: 0.045, side: THREE.DoubleSide, depthWrite: false }),
  );
  sheet.renderOrder = 20;
  outline.add(ring, sheet);
  planeObj.add(outline);
}

// ---------------------------------------------------------------- controls

// The gizmo is created before the trackball so it sees pointer events first and can
// switch the trackball off before a ring drag is mistaken for a camera drag.
const gizmo = new TransformControls(camera, canvas);
gizmo.setMode('rotate');
gizmo.setSpace('local');
gizmo.setSize(1.5);
gizmo.showZ = false; // spinning a plane about its own normal changes nothing
gizmo.attach(planeObj);
gizmo.visible = false;
gizmo.enabled = false;
scene.add(gizmo);

const controls = new TrackballControls(camera, canvas);
controls.rotateSpeed = 3.4;
controls.zoomSpeed = 1.1;
controls.panSpeed = 0.9;
controls.noPan = true;
controls.staticMoving = true;
controls.minDistance = 60;
controls.maxDistance = 2000;
controls.keys = ['', '', ''];
controls.target.copy(HOME.target);
controls.addEventListener('change', () => { turnedAt = performance.now(); noteInteractiveMove(); requestRender(); });

// Screen-space pan offset (in units of stage height): positive x shifts the skull right,
// positive y shifts it down. Applied via camera.setViewOffset so controls.target stays
// anchored to the skull and subsequent orbit/trackball drags spin the skull in place.
const panOffset = { x: 0, y: 0 };
function applyViewOffset() {
  if (previewing) return;
  const w = stage.clientWidth, h = stage.clientHeight;
  if (!w || !h) return;
  if (Math.abs(panOffset.x) > 1e-6 || Math.abs(panOffset.y) > 1e-6) {
    camera.setViewOffset(w, h, -panOffset.x * h, -panOffset.y * h, w, h);
  } else {
    camera.clearViewOffset();
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
  }
}
function clampPan() {
  const w = Math.max(1, stage.clientWidth), h = Math.max(1, stage.clientHeight);
  const dist = camera.position.distanceTo(controls.target);
  const rFrac = 160 / (2 * dist * Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2));
  const maxX = 0.42 * (w / h) + rFrac, maxY = 0.42 + rFrac;
  panOffset.x = clamp(panOffset.x, -maxX, maxX);
  panOffset.y = clamp(panOffset.y, -maxY, maxY);
}
function clearPanOffset() {
  panOffset.x = 0; panOffset.y = 0;
  applyViewOffset();
}

gizmo.addEventListener('change', requestRender);
gizmo.addEventListener('objectChange', onPlaneTurned);
gizmo.addEventListener('dragging-changed', (e) => {
  controls.enabled = !e.value;
  if (!e.value) foldPlaneIntoSliders();
});

function fitView() {
  if (previewing) return;
  const w = stage.clientWidth, h = stage.clientHeight;
  if (!w || !h) return;
  const dpr = interactDpr ? 1 : FULL_DPR;
  syncCanvasSize(dpr);
  maskTarget.setSize(w, h);
  applyViewOffset();
  controls.handleResize();
  if (loaded && window.atlas) { dirty = false; window.atlas.renderNow(); } else requestRender();
}
new ResizeObserver(fitView).observe(stage);

// ---------------------------------------------------------------- loading

/**
 * Fetch a binary file, reporting progress as a fraction of `size`, the file's real length.
 * The Content-Length header is not used for that: a web host that compresses the file on the
 * way gives the compressed length there, which is smaller than what arrives.
 */
async function fetchBuffer(url, size, onProgress) {
  const res = await fetch(url, { cache: 'no-cache' }); // revalidate so a rebuilt atlas is picked up
  if (!res.ok) throw new Error(`${url}: ${res.status}`);
  if (!res.body) return res.arrayBuffer();
  const reader = res.body.getReader();
  const chunks = [];
  let got = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    got += value.length;
    onProgress(Math.min(1, got / size));
  }
  const out = new Uint8Array(got);
  let at = 0;
  for (const c of chunks) { out.set(c, at); at += c.length; }
  return out.buffer;
}

const partById = new Map();
function addPart(meta, id, name, positions, indices, tint = null) {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geometry.setIndex(new THREE.BufferAttribute(indices, 1));
  geometry.computeVertexNormals();
  geometry.computeBoundingBox();
  geometry.computeBoundingSphere();
  modelBox.union(geometry.boundingBox);

  const matKey = meta.tissue ? meta.tissue
    : meta.group === 'Teeth' ? 'tooth'
    : meta.kind === 'bone' ? 'bone'
    : meta.group === 'Dural venous sinuses' ? 'sinus'
    : meta.kind;
  const capKey = capKeyOf[matKey];
  if (matKey === 'bone') computeCavity(geometry);
  let skin = null;
  if (tint && (meta.kind === 'pia' || meta.kind === 'brain')) { // which face looks at brain; where the brain has pia on it
    geometry.setAttribute(meta.kind === 'pia' ? 'inner' : 'pia', new THREE.BufferAttribute(tint, 1, true));
    if (meta.kind === 'brain') skin = tint;
    tint = null;
  }
  if (matKey === 'dura') geometry.setAttribute('band', new THREE.BufferAttribute(new Uint8Array(2 * positions.length / 3), 2, true));
  const mesh = new THREE.Mesh(geometry, mats[matKey].base);
  // Draw outer shells before interior anatomy so hardware Early-Z skips occluded brain/vessels.
  mesh.renderOrder = capKey === 'bone' ? 8 : meta.kind === 'dura' ? 9 : 10;
  mesh.castShadow = !TISSUE[matKey]?.glass && meta.kind !== 'pia';
  mesh.receiveShadow = true;
  const stencil = [caps[capKey].back, caps[capKey].front].map((m) => {
    const s = new THREE.Mesh(geometry, m);
    s.renderOrder = caps[capKey].order;
    s.raycast = () => {};
    s.visible = false;
    mesh.add(s);
    return s;
  });
  if (capKey === 'dura') mesh.customDepthMaterial = duraDepthMat;
  if (RESECTABLE.has(capKey)) mesh.customDepthMaterial = brainDepthMat;
  let under = null;
  if (skin) {
    under = new THREE.Mesh(geometry, underside);
    under.renderOrder = 10;
    under.receiveShadow = true;
    under.raycast = () => {};
    under.visible = false;
    mesh.add(under);
  }
  let carveMeshes = [];
  if (capKey === 'bone') {
    mesh.customDepthMaterial = boneDepthMat;
    carveMeshes = [[carvePass.back, 0], [carvePass.front, 0], [carvePass.wall, 0.5], [carvePass.between, 0.6]].map(([m, o]) => {
      const c = new THREE.Mesh(geometry, m);
      c.renderOrder = carvePass.order + o;
      c.raycast = () => {};
      c.visible = false;
      mesh.add(c);
      return c;
    });
  }
  const solid = !THREADLIKE.has(matKey);
  if (!solid) for (const m of [mesh, ...stencil]) m.layers.set(VESSEL_LAYER);
  const part = {
    id, name, kind: meta.kind, group: meta.group, matKey, capKey, mesh, stencil, carveMeshes, under,
    solid, vessel: meta.kind === 'artery' || meta.kind === 'vein',
    size: SIZED_KINDS.includes(meta.kind) ? meta.kind + (meta.major ? 'Large' : meta.zone === 'skull' ? 'Small' : 'Extra') : null,
    large: !!meta.major, zone: meta.zone || null, gone: false, tint, skin,
    on: false, shown: false, row: null,
  };
  part.on = startsOn(part);
  mesh.userData.part = part;
  scene.add(mesh);
  parts.push(part);
  partById.set(id, part);
}

// Arteries, veins and nerves are large, or small inside the skull, or small outside it (the orbit is
// outside). The atlas opens with everything inside the skull, and outside it with the large ones only;
// that is also what Restore all goes back to.
const SIZED_KINDS = ['artery', 'vein', 'nerve'];
const LARGE = SIZED_KINDS.map((k) => `${k}Large`), SMALL = SIZED_KINDS.map((k) => `${k}Small`), EXTRA = SIZED_KINDS.map((k) => `${k}Extra`);
const SIZES = [...LARGE, ...SMALL, ...EXTRA], BRANCHES = [...SMALL, ...EXTRA];
const isDefaultOn = (p) => !defaultOff.has(p.group);
const startsOn = (p) => isDefaultOn(p) && !EXTRA.includes(p.size);
/** An operation's own additions to what starts on: names, 'group:NAME', or 'zone:NAME' ('zone:orbit', the vessels and nerves of the orbit that do not start on). */
const asked = (show, p) => show.includes(p.name) || show.includes(`group:${p.group}`) || (!!p.zone && show.includes(`zone:${p.zone}`));

async function load() {
  const meta = await (await fetch('data/atlas.json', { cache: 'no-cache' })).json();
  const size = Math.max(...meta.parts.map((m) => Math.max(m.vOff + m.vCount * 12, m.iOff + m.iCount * 2, (m.tint || 0) + (m.tint ? m.vCount : 0))));
  const buf = await fetchBuffer('data/atlas.bin', size, (p) => {
    const pct = Math.round(p * 100);
    $('#loading-bar').style.width = `${pct}%`;
    const al = $('#approach-loading');
    if (al) al.textContent = pct < 100 ? `Loading specimen ${pct}%` : 'Preparing preview…';
  });
  if (buf.byteLength < size) throw new Error(`data/atlas.bin is incomplete: ${buf.byteLength} of ${size} bytes`);
  groups = meta.groups;
  defaultOff = new Set(meta.defaultOff);
  for (const m of meta.parts) {
    const pos = new Float32Array(buf, m.vOff, m.vCount * 3);
    const idx = new Uint16Array(buf, m.iOff, m.iCount);
    addPart(m, m.id, m.name, pos, idx, m.tint === undefined ? null : new Uint8Array(buf, m.tint, m.vCount));
    if (m.mirrorName) {
      // Mirror across the midsagittal plane; reverse winding so faces still point outward.
      const mpos = new Float32Array(pos);
      for (let i = 0; i < mpos.length; i += 3) mpos[i] = -mpos[i];
      const midx = new Uint16Array(idx.length);
      for (let i = 0; i < idx.length; i += 3) {
        midx[i] = idx[i]; midx[i + 1] = idx[i + 2]; midx[i + 2] = idx[i + 1];
      }
      addPart(m, `${m.id}-L`, m.mirrorName, mpos, midx);
    }
  }
  keepAllPlane.constant = 1 - modelBox.min.y;
  const skull = new THREE.Box3();
  for (const p of parts) if (p.capKey === 'bone' && p.group !== 'Cervical spine') skull.union(p.mesh.geometry.boundingBox);
  carve = new CarveVolume(skull);
  sealSetup(skull);
  torn = new CarveVolume(skull, { uniforms: Object.values(tornUniforms), solid: false });
  duraEdge = new DuraEdge(torn, parts.filter((p) => p.kind === 'dura'), bvhOf, duraEdgeMat, (ms) => setTimeout(requestRender, ms));
  resect = new CarveVolume(skull, {
    uniforms: Object.values(resectUniforms), solid: false,
    onLive: () => { brainWallUniforms.uBrainTex.value = brainGrid.texture; },
  });
  pial = new CarveVolume(skull, { uniforms: Object.values(pialUniforms), solid: false });
  grid = new BoneGrid(carve);
  brainGrid = new BrainGrid(resect, parts.filter((p) => p.kind === 'brain'));
  brainWallUniforms.uBrainTex.value = resect.live ? brainGrid.texture : emptyVolume(THREE.RGFormat);
  await loadOrbits();
  coag = new Coagulation(parts.filter((p) => p.vessel || p.kind === 'nerve'));
  coag.changed = () => { bandStale = true; requestRender(); };
  await loadCuts();
  buildTree();
  refreshVisibility();
  planeFromSliders();
  syncCarve();
  loaded = true;
  $('#loading-text').textContent = 'Preparing materials';
  warmShaders();
  $('#loading').remove();
}

/** Prepare sections and cut surfaces while loading, using the actual display variants. */
function warmShaders() {
  const on = state.section.on, visibility = canvas.style.visibility;
  // These surfaces otherwise first appear after opening dura or removing brain.
  // Submit their real materials without changing any cuts or allocating volumes.
  const skin = parts.find(p => p.under)?.mesh.geometry || brainWall.geometry;
  const cutSurfaces = [underside, duraEdgeMat, brainWall.material].map(material => {
    const mesh = new THREE.Mesh(material === underside ? skin : brainWall.geometry, material);
    mesh.receiveShadow = material !== brainWall.material;
    mesh.frustumCulled = false;
    return mesh;
  });
  canvas.style.visibility = 'hidden';
  try {
    state.section.on = true;
    applySectionMode();
    // Prepare the cut-outline geometry too, without changing the user's selection.
    setHighlight(highlight.selected, parts.find(p => p.capKey === 'bone' && p.mesh.visible && boxSideOfClip(p.mesh.geometry.boundingBox) === 0));
    renderHighlightMask(true);
    scene.add(...cutSurfaces);
    // A render target would compile different output-color/tone-mapping variants.
    renderer.render(scene, camera);
  } finally {
    scene.remove(...cutSurfaces); // geometry and materials belong to the real surfaces
    state.section.on = on;
    canvas.style.visibility = visibility;
    applySectionMode();
    updateHighlightCut();
    renderHighlightMask();
    // Restore the requested view before yielding, even if C was pressed during load.
    renderer.render(scene, camera);
  }
}

// ---------------------------------------------------------------- visibility, selection

const LAYER_OF = { bone: 'bone', artery: 'vessels', vein: 'vessels', brain: 'brain', ventricle: 'ventricles', dura: 'dura', nerve: 'nerves' };
/** A scored run on the bone alone: no pia to speak of, and neither the knife nor the aspirator. */
const bony = () => state.compete && !state.soft;
function layerOn(p) {
  if (p.kind === 'pia') return state.layers.brain && !bony();
  return state.layers[LAYER_OF[p.kind]];
}

/**
 * Classify an axis-aligned box against clipPlane (kept side: n·p + c >= 0).
 * Returns -1 if fully clipped away, +1 if fully on the kept side, or 0 if straddling.
 */
function boxSideOfClip(bb) {
  const n = clipPlane.normal, c = clipPlane.constant;
  const maxD = (n.x >= 0 ? bb.max.x : bb.min.x) * n.x
    + (n.y >= 0 ? bb.max.y : bb.min.y) * n.y
    + (n.z >= 0 ? bb.max.z : bb.min.z) * n.z + c;
  if (maxD < -0.05) return -1;
  const minD = (n.x >= 0 ? bb.min.x : bb.max.x) * n.x
    + (n.y >= 0 ? bb.min.y : bb.max.y) * n.y
    + (n.z >= 0 ? bb.min.z : bb.max.z) * n.z + c;
  return minD > 0.05 ? 1 : 0;
}

/**
 * Cull meshes that lie wholly on the clipped-away side of the cross-section plane, draw stencil
 * passes only for meshes that actually straddle the plane (non-straddling closed meshes sum to 0),
 * and hide cap planes whose tissue type has no straddling meshes.
 */
function syncClipCulling() {
  const on = state.section.on;
  const capActive = {};
  for (const p of parts) {
    if (!p.shown) {
      p.mesh.visible = false;
      p.stencil[0].visible = p.stencil[1].visible = false;
      continue;
    }
    const clipped = isClipped(p);
    if (!clipped) {
      p.mesh.visible = true;
      p.stencil[0].visible = p.stencil[1].visible = false;
      continue;
    }
    const side = boxSideOfClip(p.mesh.geometry.boundingBox);
    p.mesh.visible = side >= 0;
    const straddles = side === 0;
    const filled = straddles && !TISSUE[p.capKey]?.hollow;
    p.stencil[0].visible = p.stencil[1].visible = filled;
    if (filled) capActive[p.capKey] = true;
  }
  for (const [key, entry] of Object.entries(caps)) {
    const show = on && !!capActive[key];
    entry.cap.visible = show;
    if (entry.reset) entry.reset.visible = show && (key === 'dura' ? !!torn?.active : key === 'bone' ? !!carve?.active : !!resect?.active);
  }
}

function refreshVisibility() {
  pickables.length = 0;
  for (const p of parts) p.shown = (p.on || p.kind === 'pia') && layerOn(p) && !p.gone;
  for (const p of parts) if (p.shown && p.kind !== 'pia') pickables.push(p.mesh); // the pia is known to the tools alone
  pialWhole.value = bony() ? 0 : 1;
  syncClipCulling();
  barriers = parts.filter((p) => p.shown && p.solid && p.capKey !== 'bone' && p.kind !== 'pia');
  barrierShown = barriers.some((p) => p.kind === 'dura' || p.kind === 'brain');
  syncGrid();
  syncResect();
  logVisibility();
  syncBand();
  if (state.hovered && !state.hovered.shown) setHovered(null);
  hlDirty = true;
  invalidateShadows();
  syncTree();
  syncLayerUI();
  requestRender();
}

/** Keep the bone grid in step with the bones on show. It fills itself in when it is first asked something. */
function syncGrid() {
  if (!grid) return;
  const bones = pickables.map((m) => m.userData.part).filter((p) => p.capKey === 'bone');
  const key = bones.map((p) => p.id).join();
  if (key === boneKey) return;
  boneKey = key;
  grid.setBones(bones);
  if (carve.active) {
    const b = carve.boundsBox();
    if (b) grid.showSolid(renderer, b);
  }
}

/** Note in the log which structures have just been shown or hidden. */
let shownBefore = null;
function logVisibility() {
  const now = new Set(parts.filter((p) => p.shown && p.kind !== 'pia'));
  if (loaded && shownBefore) {
    const shown = [...now].filter((p) => !shownBefore.has(p)).map((p) => p.name);
    const hidden = [...shownBefore].filter((p) => !now.has(p)).map((p) => p.name);
    if (shown.length || hidden.length) log.add('visibility', { shown, hidden });
  }
  shownBefore = now;
}

function paint(p) {
  if (!p) return;
  const set = mats[p.matKey];
  p.mesh.material = p === state.selected ? set.sel : p === state.hovered ? set.hover : set.base;
  if (p.carveMeshes.length) {
    p.carveMeshes[2].material = p === state.selected ? carvePass.wallSel : p === state.hovered ? carvePass.wallHover : carvePass.wall;
    p.carveMeshes[3].material = p === state.selected ? carvePass.betweenSel : p === state.hovered ? carvePass.betweenHover : carvePass.between;
  }
  if (p.row) {
    p.row.classList.toggle('selected', p === state.selected);
    p.row.classList.toggle('hover', p === state.hovered);
  }
  hlDirty = true;
  requestRender();
}

function setHovered(p) {
  if (p === state.hovered) return;
  const old = state.hovered;
  state.hovered = p;
  paint(old);
  paint(p);
  syncBand();
}

function syncInfoCard() {
  $('#info').hidden = $('#info-body').hidden;
}

function syncIsolateUI() {
  const btn = $('#btn-isolate');
  if (!btn) return;
  const active = !!state.isolated && state.isolated.part === state.selected;
  btn.setAttribute('aria-pressed', String(active));
  btn.classList.toggle('is-active', active);
  btn.title = active ? 'Restore structures hidden by Isolate' : 'Hide everything else';
}

function toggleIsolate(part = state.selected) {
  if (!part || state.compete) return;
  if (state.isolated && state.isolated.part === part) {
    const { on, layers } = state.isolated;
    for (let i = 0; i < parts.length; i++) parts[i].on = on[i];
    Object.assign(state.layers, layers);
    state.isolated = null;
    refreshVisibility();
    syncIsolateUI();
    return;
  }
  const snapshot = state.isolated || { on: parts.map((q) => q.on), layers: { ...state.layers } };
  state.isolated = { part, on: snapshot.on, layers: snapshot.layers };
  for (const q of parts) q.on = q === part;
  state.layers[LAYER_OF[part.kind]] = true;
  refreshVisibility();
  syncIsolateUI();
}

function setSelected(p, { reveal = false } = {}) {
  const old = state.selected;
  state.selected = p;
  paint(old);
  paint(p);
  syncBand();
  $('#info-empty').hidden = !!p;
  $('#info-body').hidden = !p;
  syncInfoCard();
  if (p) {
    $('#info-kind').textContent = p.group;
    $('#info-name').textContent = p.name;
    $('#btn-remove').hidden = state.compete && p.kind === 'bone'; // see removeParts
    if (reveal && p.row) {
      p.row.closest('.group').classList.add('open');
      p.row.scrollIntoView({ block: 'nearest' });
    }
  }
  syncIsolateUI();
}

function removeParts(list) {
  const changed = list.filter((p) => p.on && !(state.compete && p.kind === 'bone')); // in a run, bone goes only by the tools
  if (!changed.length) return;
  if (state.isolated && changed.includes(state.isolated.part)) state.isolated = null;
  for (const p of changed) p.on = false;
  state.undo.push(changed);
  if (state.selected && !state.selected.on) setSelected(null);
  $('#btn-undo').disabled = false;
  refreshVisibility();
  syncIsolateUI();
}

// Bone cuts are kept in the browser (IndexedDB) so they are still there after a reload. Only
// the cuts are kept: not the undo history, the view, or which structures are shown.
// (the database keeps the app's first name, so cuts saved before the rename are still found)
const CUTS_DB = 'head-atlas', CUTS_STORE = 'state', CUTS_KEY = 'cuts', TORN_KEY = 'dura', RESECT_KEY = 'brain', PIAL_KEY = 'pia', KNIFE_KEY = 'knife', COAG_KEY = 'vessels';
function cutsStore(mode) {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open(CUTS_DB, 1);
    open.onupgradeneeded = () => open.result.createObjectStore(CUTS_STORE);
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const tx = open.result.transaction(CUTS_STORE, mode);
      tx.oncomplete = () => open.result.close();
      resolve(tx.objectStore(CUTS_STORE));
    };
  });
}
let cutsTimer = 0;
/** Save the cuts shortly after they change (or forget them, if there are none left). */
function saveCuts() {
  if (state.compete) return; // a run's cuts are its own; the ones from training stay as they were saved
  clearTimeout(cutsTimer);
  cutsTimer = setTimeout(async () => {
    if (state.compete) return; // a run began in the meantime and cleared them
    try {
      const snaps = [[CUTS_KEY, carve.snapshot()], [TORN_KEY, torn.snapshot()], [RESECT_KEY, resect.snapshot()], [PIAL_KEY, pial.snapshot()],
        [KNIFE_KEY, knifeLines.length ? knifeLines.map(({ pts, n }) => ({ pts, n })) : null], [COAG_KEY, coag.active ? coag.marks : null]];
      const store = await cutsStore('readwrite');
      for (const [key, snap] of snaps) if (snap) store.put(snap, key); else store.delete(key);
    } catch (err) { console.warn('Cuts could not be saved', err); }
  }, 200);
}
async function loadCuts() {
  try {
    const store = await cutsStore('readonly');
    const read = (key) => new Promise((resolve, reject) => {
      const get = store.get(key);
      get.onsuccess = () => resolve(get.result);
      get.onerror = () => reject(get.error);
    });
    const [cuts, holes, taken, opened, knife, closed] = await Promise.all([CUTS_KEY, TORN_KEY, RESECT_KEY, PIAL_KEY, KNIFE_KEY, COAG_KEY].map(read));
    if (cuts) carve.restore(renderer, cuts);
    if (holes) torn.restore(renderer, holes);
    if (taken) resect.restore(renderer, taken);
    // Brain saved before the pia had a volume of its own took the pia with it.
    if (opened || taken) pial.restore(renderer, opened || taken);
    if (Array.isArray(knife)) knifeLines = knife.filter((l) => Array.isArray(l.pts) && Array.isArray(l.n));
    // Open the flaps again from the saved cuts: it only ever adds to the holes, and it fills in
    // anything a flap saved by an earlier version of knifeReflect left behind.
    if (knifeLines.length) knifeReflect();
    if (closed) coag.apply(closed);
    duraTakes();
  } catch (err) { console.warn('Saved cuts could not be read', err); }
}

/** Undo the last removal: structures taken away, or bone cut with a tool. */
function undoRemove() {
  const last = state.undo.pop();
  if (!last) return;
  if (Array.isArray(last)) {
    for (const p of last) p.on = true;
    log.add('undo', { what: 'structures' });
  } else {
    if (last.carve) carve.undo(renderer, last.carve);
    if (last.torn) torn.undo(renderer, last.torn);
    if (last.resect) resect.undo(renderer, last.resect);
    if (last.pial) pial.undo(renderer, last.pial);
    if (last.closed) coag.reopen(last.closed.marks, last.closed.ids);
    if (last.knife) knifeLines = knifeLines.filter((l) => !last.knife.includes(l));
    if (last.event) last.event.undone = true;
    log.add('undo', { what: 'bone' });
    syncCarve();
    saveCuts();
  }
  $('#btn-undo').disabled = !state.undo.length;
  refreshVisibility();
}

function restoreAll() {
  if (state.compete) return;
  state.isolated = null;
  for (const p of parts) p.on = startsOn(p);
  state.undo.length = 0;
  $('#btn-undo').disabled = true;
  if (carve) { carve.clear(renderer); torn.clear(renderer); resect.clear(renderer); pial.clear(renderer); coag.clear(); knifeLines = []; syncCarve(); saveCuts(); bonePutBack('all'); }
  refreshVisibility();
  syncIsolateUI();
}

/** Put back all that the tools have taken: bone, brain and vessels, and close the dura. */
function restoreBone() {
  if (state.compete) return;
  carve.clear(renderer);
  torn.clear(renderer);
  resect.clear(renderer);
  pial.clear(renderer);
  coag.clear();
  knifeLines = [];
  state.undo = state.undo.filter(Array.isArray);
  $('#btn-undo').disabled = !state.undo.length;
  refreshVisibility();
  syncCarve();
  saveCuts();
  bonePutBack('bone');
}

/** All cut bone is back: no stroke in the log stands any more. */
function bonePutBack(what) {
  for (const e of log.events) if (e.type === 'stroke') e.undone = true;
  log.add('restore', { what });
}

/** Show or hide the walls of brain taken away, and keep their box current. */
function syncResect() {
  if (!resect) return;
  const show = resect.active && state.layers.brain && parts.some((p) => p.kind === 'brain' && p.shown);
  if (show) {
    const b = resect.boundsBox();
    if (b) brainGrid.showSolid(renderer, b);
    const lo = resect.bounds.min, hi = resect.bounds.max;
    brainWallUniforms.uRBoxMin.value.copy(lo).addScalar(-1.5);
    brainWallUniforms.uRBoxMax.value.copy(hi).addScalar(1.5);
    brainWall.position.copy(lo).add(hi).multiplyScalar(0.5);
    brainWall.scale.copy(hi).sub(lo).addScalar(3);
  }
  brainWall.visible = show;
  if (state.section.on) syncClipCulling();
  hlDirty = true;
  invalidateShadows();
  requestRender();
}

const carveBoxPad = new THREE.Box3();
/** Show or hide the passes that draw the walls of holes, and keep their bounds current. */
function syncCarve() {
  if (!carve) return;
  const show = carve.active && state.boneOpacity >= 1;
  if (show) {
    const b = carve.boundsBox();
    if (b) grid.showSolid(renderer, b);
  }
  wallUniforms.uBoxMin.value.copy(carve.bounds.min).addScalar(-1.5);
  wallUniforms.uBoxMax.value.copy(carve.bounds.max).addScalar(1.5);
  carveBoxPad.min.copy(wallUniforms.uBoxMin.value);
  carveBoxPad.max.copy(wallUniforms.uBoxMax.value);
  for (const p of parts) {
    if (!p.carveMeshes.length) continue;
    const hit = show && p.mesh.geometry.boundingBox.intersectsBox(carveBoxPad);
    for (const m of p.carveMeshes) m.visible = hit;
  }
  carveClear.visible = show;
  if (state.section.on) syncClipCulling();
  $('#carve-reset').disabled = !carve.active && !torn.active && !resect.active && !pial.active && !coag.active;
  syncResect();
  hlDirty = true;
  invalidateShadows();
  requestRender();
}

// ---------------------------------------------------------------- picking

const raycaster = new THREE.Raycaster();
raycaster.layers.enable(VESSEL_LAYER);
const ndc = new THREE.Vector2();
const vPick = new THREE.Vector3();

function isClipped(part) {
  return state.section.on && (!part.vessel || state.section.cutVessels);
}

/**
 * Ray-sphere test returning the near entry distance along the current raycaster ray, or -1 on miss.
 * Used to cull non-intersecting parts and test closest bounding spheres first for early-out.
 */
function sphereNearDist(part) {
  const o = raycaster.ray.origin, d = raycaster.ray.direction;
  const sph = part.mesh.geometry.boundingSphere;
  const ocx = sph.center.x - o.x, ocy = sph.center.y - o.y, ocz = sph.center.z - o.z;
  const along = ocx * d.x + ocy * d.y + ocz * d.z;
  if (along + sph.radius < 0) return -1;
  const perp2 = ocx * ocx + ocy * ocy + ocz * ocz - along * along;
  if (perp2 > sph.radius * sph.radius) return -1;
  const near = along - sph.radius;
  return near > 0 ? near : 0;
}

// ---- venous sinuses seen from outside the dura
//
// The dura's outer face runs over them, and shows each as a band; over the cavernous sinuses it is a
// leaf of dura of their own, seen from the brain's side, and over the intercavernous sinuses the diaphragma
// sellae. Pointing at the band is pointing at the sinus in it.

const BANDED = /superior sagittal sinus|sinus confluence|transverse sinus|sigmoid sinus|occipital sinus|marginal sinus|^(right|left) cavernous sinus|intercavernous sinus/i;
const BAND_REACH = 9; // mm from the dura's outer face to the sinus, at most
let bandStale = false;
let bands = null;     // for each part of the dura that shows some: { part, own: [sinus part or null per vertex], vertex: the sinus's nearest, key }

function bandsOf() {
  if (bands) return bands;
  const sinuses = parts.filter((p) => BANDED.test(p.name));
  return (bands = parts.filter((p) => p.tint).map((part) => {
    const pos = part.mesh.geometry.attributes.position.array;
    const own = new Array(part.tint.length).fill(null), vertex = new Int32Array(part.tint.length).fill(-1);
    for (let i = 0; i < own.length; i++) {
      if (!part.tint[i]) continue;
      let reach = BAND_REACH;
      for (const s of sinuses) {
        const bvh = wholeBvh(s), d = bvh.nearest(pos[3 * i], pos[3 * i + 1], pos[3 * i + 2], reach);
        if (d < reach) { reach = d; own[i] = s; vertex[i] = coag.whole ? coag.whole[coag.index.get(s)].index.array[3 * bvh.hit] : s.mesh.geometry.index.array[3 * bvh.hit]; }
      }
    }
    return { part, own, vertex, key: '' };
  }));
}
// The first time is while loading or after it, when a sinus may have lost some of itself already.
const wholeBvh = (s) => {
  if (!coag.whole) return bvhOf(s);
  const w = coag.whole[coag.index.get(s)];
  return (w.bvh ||= new MeshBVH(w.position.array, w.index.array));
};
/** Bring the bands in line with which sinuses are on show, what is left of them, and which is lit up. */
function syncBand() {
  bandStale = false;
  const marks = coag.active ? coag.marks.length + coag.marks.map(String).join() : '';
  for (const band of bandsOf()) {
    const { part, own, vertex } = band;
    band.sinuses ||= [...new Set(own)].filter(Boolean);
    const key = band.sinuses.map((s) => `${s.shown}${s === state.selected ? 2 : s === state.hovered ? 1 : 0}`).join() + marks;
    if (key === band.key) continue;
    band.key = key;
    const at = part.mesh.geometry.attributes.band, out = at.array;
    for (let i = 0; i < own.length; i++) {
      const s = own[i];
      if (!s) continue;
      out[2 * i] = s.shown && !(coag.active && coag.lost(s, vertex[i])) ? part.tint[i] : 0;
      out[2 * i + 1] = s === state.selected ? 255 : s === state.hovered ? 128 : 0;
    }
    at.needsUpdate = true;
    requestRender();
  }
}
/** The sinus showing in the dura at a triangle of it, or null. */
function bandAt(part, tri) {
  if (!part.tint) return null;
  const { own } = bandsOf().find((b) => b.part === part), g = part.mesh.geometry, idx = g.index.array, out = g.attributes.band.array;
  let sum = 0, best = null, most = 0;
  for (let c = 0; c < 3; c++) {
    const v = idx[3 * tri + c];
    sum += out[2 * v];
    if (out[2 * v] > most) { most = out[2 * v]; best = own[v]; }
  }
  return sum > 3 * 110 ? best : null;
}

/** The structure under the pointer. Given `hit`, also sets hit.t, the distance along raycaster.ray to it. */
function pickAt(clientX, clientY, hit) {
  const r = canvas.getBoundingClientRect();
  ndc.set(((clientX - r.left) / r.width) * 2 - 1, -((clientY - r.top) / r.height) * 2 + 1);
  raycaster.setFromCamera(ndc, camera);
  const o = raycaster.ray.origin, d = raycaster.ray.direction;
  const candidates = [];
  for (let i = 0; i < pickables.length; i++) {
    const m = pickables[i];
    if (!m.visible) continue;
    const part = m.userData.part;
    const near = sphereNearDist(part);
    if (near >= 0) candidates.push({ part, near });
  }
  candidates.sort((a, b) => a.near - b.near);
  const ghostSkull = state.boneOpacity < 0.5;
  let bestDist = Infinity, bestPart = null, bestTri = -1;
  let bestBoneDist = Infinity, bestBone = null;
  for (let i = 0; i < candidates.length; i++) {
    const { part, near } = candidates[i];
    const isGhostBone = (ghostSkull && part.kind === 'bone') || !!TISSUE[part.matKey]?.glass; // see-through: last choice
    if (!isGhostBone && near >= bestDist) break;
    if (isGhostBone && (bestPart !== null || near >= bestBoneDist)) continue;
    const clipped = isClipped(part);
    const checkCarve = part.capKey === 'bone' && carve && carve.active;
    const checkTorn = part.kind === 'dura' && torn && torn.active;
    const checkResect = RESECTABLE.has(part.matKey) && resect && resect.active;
    let limit = isGhostBone ? bestBoneDist : bestDist;
    bvhOf(part).anyHit(o.x, o.y, o.z, d.x, d.y, d.z, limit, (t, tri) => {
      if (t >= limit) return false;
      if (clipped || checkCarve || checkTorn || checkResect) {
        vPick.set(o.x + d.x * t, o.y + d.y * t, o.z + d.z * t);
        if (clipped && clipPlane.distanceToPoint(vPick) < 0) return false;
        if (checkCarve && carve.removedAt(vPick)) return false;
        if (checkTorn && torn.removedAt(vPick)) return false;
        if (checkResect && resect.removedAt(vPick) && !skinAt(part, tri, vPick)) return false;
      }
      limit = t;
      if (isGhostBone) { bestBoneDist = t; bestBone = part; }
      else { bestDist = t; bestPart = part; bestTri = tri; }
      return false;
    });
  }
  if (bestPart && bestPart.tint) bestPart = bandAt(bestPart, bestTri) || bestPart;
  // The walls of a cavity in the brain are drawn from the resection volume, not from a mesh: the
  // brain the ray first meets there belongs to whichever part owns that cell.
  if (resect && resect.active && state.layers.brain) {
    const wall = brainRun();
    if (wall && wall.t < bestDist - 0.05) {
      const v = resect, q = vPick.copy(d).multiplyScalar(wall.t + 0.3).add(o);
      const x = Math.floor((q.x - v.min.x) / VOXEL), y = Math.floor((q.y - v.min.y) / VOXEL), z = Math.floor((q.z - v.min.z) / VOXEL);
      const owner = x > 0 && y > 0 && z > 0 && x < v.nx - 1 && y < v.ny - 1 && z < v.nz - 1
        ? brainGrid.partAt(x + y * v.nx + z * v.nx * v.ny) : null;
      if (owner && owner.mesh.visible) { bestPart = owner; bestDist = wall.t; }
    }
  }
  // The red underside of the pia belongs to the gyrus that was taken from it.
  if (resect && resect.active) {
    const film = piaRun(bestDist, true);
    if (film && film.on) { bestPart = film.on; bestDist = film.t; }
  }
  if (hit) hit.t = bestPart ? bestDist : bestBone ? bestBoneDist : Infinity;
  return bestPart || bestBone;
}

const pointer = { x: 0, y: 0, pending: false, downX: 0, downY: 0, down: false, onGizmo: false };
const tooltip = $('#tooltip');

canvas.addEventListener('pointermove', (e) => {
  pointer.x = e.clientX; pointer.y = e.clientY;
  if (e.buttons === 0 && e.pointerType !== 'touch') {
    pointer.pending = true;
  } else {
    if (pointer.down && state.hovered && Math.hypot(e.clientX - pointer.downX, e.clientY - pointer.downY) > 3) {
      setHovered(null);
    }
    if (performance.now() >= tipHold) tooltip.hidden = true; // a label saying why a cut could not start stays up
  }
});
canvas.addEventListener('pointerleave', () => { pointer.pending = false; setHovered(null); tooltip.hidden = true; });
canvas.addEventListener('pointerdown', (e) => {
  if (e.pointerType === 'touch' && activeTouches.size > 1) { pointer.down = false; return; }
  pointer.down = e.button === 0;
  pointer.downX = e.clientX; pointer.downY = e.clientY;
  pointer.onGizmo = gizmo.enabled && (gizmo.dragging || gizmo.axis !== null);
});
canvas.addEventListener('pointerup', (e) => {
  if (!pointer.down) return;
  pointer.down = false;
  if (pointer.onGizmo || Math.hypot(e.clientX - pointer.downX, e.clientY - pointer.downY) > 5) return;
  const part = pickAt(e.clientX, e.clientY);
  if (part && state.clickRemoves) removeParts([part]);
  else setSelected(part === state.selected ? null : part, { reveal: true }); // a second click lets go, as in the list
});

/** Position and reveal #tooltip near (clientX, clientY), flipping left/up and clamping inside #stage. */
function placeTooltip(text, clientX, clientY) {
  const r = stage.getBoundingClientRect();
  const pad = 8, gap = 14;
  tooltip.textContent = text;
  tooltip.hidden = false;
  const w = tooltip.offsetWidth, h = tooltip.offsetHeight;
  const px = clientX - r.left, py = clientY - r.top;
  let x = px + gap;
  if (x + w > r.width - pad) {
    const left = px - gap - w;
    x = left >= pad ? left : Math.max(pad, r.width - pad - w);
  }
  let y = py + gap;
  if (y + h > r.height - pad) {
    const above = py - gap - h;
    y = above >= pad ? above : Math.max(pad, r.height - pad - h);
  }
  tooltip.style.left = `${Math.round(x)}px`;
  tooltip.style.top = `${Math.round(y)}px`;
}

function updateHover() {
  pointer.pending = false;
  if (state.tool !== 'pointer') return toolHover();
  const overGizmo = gizmo.enabled && gizmo.axis !== null;
  const part = overGizmo ? null : pickAt(pointer.x, pointer.y);
  setHovered(part);
  if (part) placeTooltip(part.name, pointer.x, pointer.y);
  else tooltip.hidden = true;
  canvas.style.cursor = part ? 'pointer' : '';
}

// ---------------------------------------------------------------- structure tree

const NECK_VESSEL_GROUPS = ['Neck arteries', 'Jugular and neck veins', 'Spinal cord', 'Cranial nerves in the neck'];
const tree = $('#tree');
const groupEls = new Map();

function buildTree() {
  const kindTitle = { bone: 'Bones', dura: 'Dura', brain: 'Brain', ventricle: 'Ventricles', nerve: 'Cranial nerves', artery: 'Arteries', vein: 'Veins' };
  let lastKind = null;
  for (const g of groups) {
    const members = parts.filter((p) => p.group === g).sort((a, b) => a.name.localeCompare(b.name));
    if (!members.length || members[0].kind === 'pia') continue;
    if (members[0].kind !== lastKind) {
      lastKind = members[0].kind;
      const h = document.createElement('div');
      h.className = 'kind-head';
      h.textContent = kindTitle[lastKind];
      tree.append(h);
    }
    const el = document.createElement('div');
    el.className = 'group';
    el.innerHTML = '<div class="group-head"><svg class="caret" viewBox="0 0 20 20" aria-hidden="true"><path d="m7.5 5 5 5-5 5"/></svg><input type="checkbox">'
      + '<span class="name"></span><span class="count"></span></div><div class="group-body"></div>';
    el.querySelector('.name').textContent = g;
    const body = el.querySelector('.group-body');
    for (const p of members) {
      const row = document.createElement('div');
      row.className = 'part';
      row.innerHTML = '<input type="checkbox"><span class="label"></span>';
      row.querySelector('.label').textContent = p.name;
      row._part = p;
      p.row = row;
      body.append(row);
    }
    tree.append(el);
    groupEls.set(g, { el, members, box: el.querySelector('.group-head input'), count: el.querySelector('.count') });
  }

  tree.addEventListener('click', (e) => {
    const row = e.target.closest('.part');
    if (row) {
      if (e.target.tagName !== 'INPUT') setSelected(row._part === state.selected ? null : row._part);
      return;
    }
    const head = e.target.closest('.group-head');
    if (head && e.target.tagName !== 'INPUT') head.parentElement.classList.toggle('open');
  });
  tree.addEventListener('change', (e) => {
    const row = e.target.closest('.part');
    if (row) {
      row._part.on = e.target.checked;
    } else {
      const name = e.target.closest('.group').querySelector('.name').textContent;
      const branches = EXTRA.filter((k) => ofSize(k).some((p) => p.on));
      for (const p of groupEls.get(name).members) p.on = e.target.checked;
      // The neck vessels, neck nerves and spinal cord are off by default because they hang in
      // space below the skull. The cervical spine gives them context, so they come and go with it.
      if (name === 'Cervical spine') {
        for (const g of NECK_VESSEL_GROUPS) {
          // The small branches come only if those outside the skull are being shown.
          for (const p of groupEls.get(g)?.members ?? []) p.on = e.target.checked && (!EXTRA.includes(p.size) || branches.includes(p.size));
        }
      }
    }
    if (state.selected && !state.selected.on) setSelected(null);
    refreshVisibility();
  });
  tree.addEventListener('mouseover', (e) => {
    const row = e.target.closest('.part');
    setHovered(row && row._part.shown ? row._part : null);
  });
  tree.addEventListener('mouseleave', () => setHovered(null));
}

function syncTree() {
  for (const { members, box, count } of groupEls.values()) {
    let on = 0;
    for (const p of members) {
      if (p.on) on++;
      p.row.firstChild.checked = p.on;
      p.row.classList.toggle('off', !p.on || !layerOn(p));
    }
    box.checked = on === members.length;
    box.indeterminate = on > 0 && on < members.length;
    count.textContent = on === members.length ? `${on}` : `${on}/${members.length}`;
  }
}

function applySearch() {
  const input = $('#search');
  const q = input.value.trim().toLowerCase();
  const wrap = $('#search-wrap'), clr = $('#search-clear');
  if (wrap) wrap.classList.toggle('has-value', !!q);
  if (clr) clr.hidden = !q;
  for (const { el, members } of groupEls.values()) {
    let any = false;
    for (const p of members) {
      const hit = !q || p.name.toLowerCase().includes(q);
      p.row.classList.toggle('hidden', !hit);
      any = any || hit;
    }
    el.classList.toggle('hidden', !any);
    if (q) el.classList.toggle('open', any);
  }
}
$('#search').addEventListener('input', applySearch);
$('#search-clear')?.addEventListener('click', () => { $('#search').value = ''; applySearch(); $('#search').focus(); });

// ---------------------------------------------------------------- layers

// Large / Small / Extracranial are not separate visibility switches: they tick and untick the matching
// entries in the Structures list, so individual vessels can be added back afterwards.
const ofSize = (...keys) => parts.filter((p) => keys.includes(p.size));

function majorOnly() {
  return !ofSize(...BRANCHES).some((p) => p.on) && ofSize(...LARGE).some((p) => p.on);
}
function syncLayerUI() {
  for (const k of Object.keys(state.layers)) $(`#layer-${k}`).checked = state.layers[k];
  for (const k of SIZES) {
    const members = ofSize(k);
    const on = members.filter((p) => p.on).length;
    const full = members.filter(isDefaultOn).every((p) => p.on);
    const pill = $(`#layer-${k}`);
    pill.classList.toggle('on', on > 0 && full);
    pill.classList.toggle('some', on > 0 && !full);
  }
  $('#major-only').classList.toggle('on', parts.length > 0 && majorOnly());
}
/** Tick the default set of the given size classes, or untick all of them. */
function setSizes(keys, on) {
  if (on) {
    for (const p of ofSize(...keys)) if (isDefaultOn(p)) p.on = true;
    refreshVisibility();
  } else {
    removeParts(ofSize(...keys)); // through the undo stack, so Z brings them back
  }
}
// Bone stops casting shadows when it is see-through (no solid shadow on the vessels inside)
// and when a cut is open (no hard shadow edge across the exposed interior). The front fill
// comes up with the cut to help illuminate the exposed interior.
function syncBoneShadows() {
  const cast = state.boneOpacity >= 1 && !state.section.on;
  for (const p of parts) if (p.kind === 'bone') p.mesh.castShadow = cast;
  lighting.setSection(state.section.on);
  invalidateShadows();
}

function setLayers(patch) {
  if (state.compete) patch.bone = true;
  Object.assign(state.layers, patch);
  syncLayerUI();
  if (state.selected && !layerOn(state.selected)) setSelected(null);
  refreshVisibility();
}
function toggleMajorOnly() {
  state.layers.vessels = state.layers.nerves = true;
  if (majorOnly()) {
    setSizes(SMALL, true); // those outside the skull are left for their own button
  } else {
    for (const p of ofSize(...LARGE)) if (isDefaultOn(p)) p.on = true; // neck trunks stay as they are
    setSizes(BRANCHES, false);
    refreshVisibility();
  }
}
for (const k of Object.keys(state.layers)) {
  $(`#layer-${k}`).addEventListener('change', (e) => setLayers({ [k]: e.target.checked }));
}
for (const k of SIZES) {
  $(`#layer-${k}`).addEventListener('click', () => {
    state.layers[k.startsWith('nerve') ? 'nerves' : 'vessels'] = true;
    setSizes([k], !ofSize(k).some((p) => p.on));
    refreshVisibility();
  });
}
$('#major-only').addEventListener('click', toggleMajorOnly);

$('#bone-opacity').addEventListener('input', (e) => {
  const v = Number(e.target.value);
  state.boneOpacity = v;
  $('#bone-opacity-out').textContent = `${Math.round(v * 100)}%`;
  for (const key of ['bone', 'tooth']) {
    for (const m of Object.values(mats[key])) {
      m.opacity = v;
      m.transparent = v < 1;
      m.depthWrite = v >= 1;
      m.needsUpdate = true;
    }
  }
  syncBoneShadows();
  syncCarve();
  requestRender();
});

// ---------------------------------------------------------------- cross-section

const PRESETS = {
  axial: { normal: Y, up: Z, sides: ['Above', 'Below'], a: 'Pitch (nod forward or back)', b: 'Roll (tilt to one side)' },
  coronal: { normal: Z, up: Y, sides: ['Front', 'Behind'], a: 'Pitch (toward axial)', b: 'Yaw (toward sagittal)' },
  sagittal: { normal: X, up: Y, sides: ['Left', 'Right'], a: 'Roll (toward axial)', b: 'Yaw (toward coronal)' },
};
const qBase = new THREE.Quaternion();
const qTmp = new THREE.Quaternion();
const vN = new THREE.Vector3();
const vP = new THREE.Vector3();

function planeNormal(out = vN) {
  return out.set(0, 0, 1).applyQuaternion(state.section.q).normalize();
}

function sliceRange(n) {
  const a = modelBox.min.dot(n), b = modelBox.max.dot(n);
  return [Math.ceil(Math.min(a, b)), Math.floor(Math.max(a, b))];
}

/** Rebuild the cut plane from preset + tilt sliders + position. */
function planeFromSliders() {
  const s = state.section;
  const baseNormal = PRESETS[s.preset].normal;
  qBase.setFromUnitVectors(Z, baseNormal);
  s.q.copy(qBase)
    .multiply(qTmp.setFromAxisAngle(X, rad(s.a)))
    .multiply(qTmp.setFromAxisAngle(Y, rad(s.b)));
  const n = planeNormal();
  const [lo, hi] = sliceRange(baseNormal);
  s.t = clamp(s.t, lo, hi);
  planeObj.quaternion.copy(s.q);
  planeObj.position.copy(n).multiplyScalar(s.t);
  commitPlane();

  const tEl = $('#sec-t');
  tEl.min = lo; tEl.max = hi; tEl.value = s.t;
  $('#sec-t-out').textContent = `${s.t > 0 ? '+' : ''}${s.t.toFixed(1)} mm`;
  $('#sec-a').value = s.a; $('#sec-a-out').textContent = `${Math.round(s.a)}°`;
  $('#sec-b').value = s.b; $('#sec-b-out').textContent = `${Math.round(s.b)}°`;
}

/** Push planeObj's current pose into the clipping plane. */
function commitPlane() {
  const s = state.section;
  vN.set(0, 0, 1).applyQuaternion(planeObj.quaternion).normalize();
  // Everything on the far side of the viewer's look direction is kept.
  clipPlane.setFromNormalAndCoplanarPoint(vP.copy(vN).multiplyScalar(s.flip), planeObj.position);
  wallUniforms.uClip.value.set(clipPlane.normal.x, clipPlane.normal.y, clipPlane.normal.z, clipPlane.constant);
  if (s.on) syncClipCulling();
  hlDirty = true;
  invalidateShadows();
  requestRender();
}

/** The plane was turned by hand (ring or free drag): take its pose as the cut. */
function onPlaneTurned() {
  state.section.q.copy(planeObj.quaternion);
  commitPlane();
}

function foldPlaneIntoSliders() {
  // Fold the free rotation back into the two tilt sliders so everything stays in step.
  const s = state.section;
  const n = planeNormal(new THREE.Vector3());
  const local = n.clone().applyQuaternion(qTmp.copy(qBase).invert());
  if (local.z < 0) { // tipped past 90 degrees: same plane, described from the other side
    local.negate(); n.negate();
    s.flip = -s.flip;
  }
  s.b = deg(Math.asin(clamp(local.x, -1, 1)));
  s.a = deg(Math.atan2(-local.y, local.z));
  s.t = planeObj.position.dot(n);
  planeFromSliders();
  syncSectionUI();
}

function applySectionMode() {
  const s = state.section;
  for (const [key, set] of Object.entries(mats)) {
    const clipped = s.on && (!(key === 'artery' || key === 'vein' || key === 'sinus') || s.cutVessels);
    for (const m of Object.values(set)) {
      m.clippingPlanes = clipped ? SECTION_CLIP : KEEP_ALL_CLIP;
    }
  }
  for (const m of [carvePass.back, carvePass.front, duraEdgeMat, underside]) {
    m.clippingPlanes = s.on ? SECTION_CLIP : KEEP_ALL_CLIP;
  }
  wallUniforms.uClipOn.value = s.on ? 1 : 0;
  syncClipCulling();
  hlDirty = true;
  syncBoneShadows();
  planeObj.visible = s.on;
  outline.visible = s.outline;
  gizmo.visible = gizmo.enabled = s.on && s.drag === 'plane';
  canvas.classList.toggle('turning-plane', s.on && s.drag === 'plane');
  canvas.classList.toggle('pan-mode', s.on && s.drag === 'pan');
  requestRender();
}

function syncSectionUI() {
  const s = state.section, P = PRESETS[s.preset];
  $('#sec-on').checked = s.on;
  const sec = $('#section');
  sec.classList.toggle('open', s.on);
  sec.inert = !s.on;
  sec.setAttribute('aria-hidden', String(!s.on));
  for (const b of $('#sec-preset').children) b.classList.toggle('on', b.dataset.v === s.preset);
  const [first, second] = $('#sec-side').children;
  first.textContent = P.sides[0]; second.textContent = P.sides[1];
  first.classList.toggle('on', s.flip === -1); second.classList.toggle('on', s.flip === 1);
  $('#sec-a-label').textContent = P.a;
  $('#sec-b-label').textContent = P.b;
  for (const b of $('#sec-drag').children) b.classList.toggle('on', b.dataset.v === s.drag);
  $('#sec-vessels').checked = s.cutVessels;
  $('#sec-outline').checked = s.outline;
  $('#sec-wheel').checked = s.wheel;
}

function setSection(on) {
  if (on && state.compete && !state.review) return;
  state.section.on = on;
  syncSectionUI();
  applySectionMode();
  if (on && state.tool !== 'pointer') setTool('pointer'); // the tools are not used on a cross-section
  else syncToolUI();
  if (hooks.section) hooks.section(on);
}

function moveSlice(mm) {
  state.section.t += mm;
  planeFromSliders();
}

/** Turn the camera to look square-on at the cut from the chosen side. */
function faceCut() {
  const s = state.section;
  const look = planeNormal(new THREE.Vector3()).multiplyScalar(s.flip);
  const target = planeObj.position.clone();
  const dist = camera.position.distanceTo(controls.target);
  const up = PRESETS[s.preset].up.clone();
  up.addScaledVector(look, -up.dot(look));
  if (up.lengthSq() < 1e-4) up.copy(Y).addScaledVector(look, -Y.dot(look));
  flyTo(target.clone().addScaledVector(look, -dist), target, up.normalize());
}

$('#sec-on').addEventListener('change', (e) => setSection(e.target.checked));
$('#sec-preset').addEventListener('click', (e) => {
  const v = e.target.dataset.v;
  if (!v) return;
  Object.assign(state.section, { preset: v, a: 0, b: 0, t: 0 });
  planeFromSliders();
  syncSectionUI();
});
$('#sec-side').addEventListener('click', (e) => {
  if (!e.target.dataset.v) return;
  state.section.flip = Number(e.target.dataset.v);
  commitPlane();
  syncSectionUI();
  faceCut();
});
$('#sec-t').addEventListener('input', (e) => { noteInteractiveMove(); state.section.t = Number(e.target.value); planeFromSliders(); });
$('#sec-a').addEventListener('input', (e) => { noteInteractiveMove(); state.section.a = Number(e.target.value); planeFromSliders(); });
$('#sec-b').addEventListener('input', (e) => { noteInteractiveMove(); state.section.b = Number(e.target.value); planeFromSliders(); });
function setDragMode(mode) {
  state.section.drag = mode;
  syncSectionUI();
  applySectionMode();
}
$('#sec-drag').addEventListener('click', (e) => { if (e.target.dataset.v) setDragMode(e.target.dataset.v); });

// Screen-plane camera pan: Space + drag works anywhere (even with a bone tool active),
// and Section > Drag: Pan lets single-finger/left-drag pan without rotating.
let spaceDown = false, shiftDown = false, altDown = false, panDrag = null;
const modActive = () => spaceDown || shiftDown || (altDown && state.section.on);
function syncModKeys() {
  const on = modActive();
  canvas.classList.toggle('panning', spaceDown);
  canvas.classList.toggle('roll-ready', shiftDown && !spaceDown);
  canvas.classList.toggle('alt-plane', altDown && state.section.on && !spaceDown && !shiftDown);
  if (on) { setHovered(null); tooltip.hidden = true; burrRing.setAttribute('visibility', 'hidden'); }
  else pointer.pending = true;
}
const vPan = new THREE.Vector3();
function panBy(dx, dy) {
  noteInteractiveMove();
  if (state.compete) {
    // Keep world-target pan in Compete so film.js camera recordings stay faithful.
    const dist = camera.position.distanceTo(controls.target);
    const pxToWorld = (2 * dist * Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2)) / Math.max(1, stage.clientHeight);
    vEye.copy(camera.position).sub(controls.target);
    const up = vP.copy(camera.up).normalize();
    vRight.crossVectors(up, vEye).normalize();
    vPan.copy(vRight).multiplyScalar(-dx * pxToWorld).addScaledVector(up, dy * pxToWorld);
    camera.position.add(vPan);
    controls.target.add(vPan);
    camera.updateMatrixWorld();
  } else {
    const h = Math.max(1, stage.clientHeight);
    panOffset.x += dx / h;
    panOffset.y += dy / h;
    clampPan();
    applyViewOffset();
  }
  setHovered(null);
  tooltip.hidden = true;
  burrRing.setAttribute('visibility', 'hidden');
  requestRender();
}
// Two fingers on the 3D stage move the view as a map is moved: sliding them pans, pinching
// zooms, and twisting them rolls the head about the line of sight, all at once and all about the
// point between the fingers, so what is under them stays under them. A twist counts once the
// fingers have turned TWIST_START together, so that a pinch does not tilt the head; from then on
// it follows them. Works cleanly in every mode (including Cross-Section Plane/Pan/Orbit) and
// prevents single-finger drag handlers from alternating between two touch pointers.
const activeTouches = new Map(); // pointerId -> { x, y }
let pinchDrag = null, touchHold = false, clearingTouch = false;
const TWIST_START = THREE.MathUtils.degToRad(6);
function touchPair() {
  const it = activeTouches.values();
  const a = it.next().value, b = it.next().value;
  return {
    mx: (a.x + b.x) / 2, my: (a.y + b.y) / 2,
    dist: Math.hypot(b.x - a.x, b.y - a.y),
    angle: Math.atan2(b.y - a.y, b.x - a.x),
    twist: 0, twisting: false,
  };
}
/** Roll the view by `d` (radians, clockwise on screen) about a point of the screen. */
function twistBy(d, clientX, clientY) {
  noteInteractiveMove();
  const r = canvas.getBoundingClientRect();
  const c = vP.copy(controls.target).project(camera); // the roll turns the picture about here
  const cx = r.left + (c.x + 1) / 2 * r.width, cy = r.top + (1 - c.y) / 2 * r.height;
  const forward = vP.copy(controls.target).sub(camera.position).normalize();
  camera.up.applyAxisAngle(forward, -d).normalize();
  camera.lookAt(controls.target);
  camera.updateMatrixWorld();
  // Pan back what the roll carried away from under the fingers.
  const ox = clientX - cx, oy = clientY - cy, cos = Math.cos(d), sin = Math.sin(d);
  panBy(ox - (cos * ox - sin * oy), oy - (sin * ox + cos * oy));
}
function zoomBy(factor, clientX = null, clientY = null) {
  noteInteractiveMove();
  vEye.copy(camera.position).sub(controls.target);
  const oldDist = vEye.length();
  const next = clamp(oldDist * factor, controls.minDistance, controls.maxDistance);
  vEye.setLength(next);
  camera.position.copy(controls.target).add(vEye);
  camera.lookAt(controls.target);
  camera.updateMatrixWorld();
  if (!state.compete && clientX !== null && clientY !== null && next !== oldDist) {
    const r = stage.getBoundingClientRect();
    const h = Math.max(1, r.height);
    const mx = (clientX - (r.left + r.width / 2)) / h;
    const my = (clientY - (r.top + r.height / 2)) / h;
    const scale = oldDist / next;
    panOffset.x = mx - (mx - panOffset.x) * scale;
    panOffset.y = my - (my - panOffset.y) * scale;
    clampPan();
    applyViewOffset();
  }
  requestRender();
}
stage.addEventListener('pointerdown', (e) => {
  if (e.pointerType !== 'touch' || e.target !== canvas) return;
  activeTouches.set(e.pointerId, { x: e.clientX, y: e.clientY });
  if (activeTouches.size < 2) return;
  // Two or more fingers on the canvas: hand off to pan, pinch-zoom and twist, with a tool on as well.
  // A stroke that had not begun yet (holdTool) never does; one under way ends where it is, and a loop
  // not yet closed cuts nothing.
  pointer.down = false;
  heldTool?.drop();
  if (toolDrag) {
    onToolEnd({ type: 'pointercancel', pointerId: toolDrag.id });
    controls.enabled = false; // it never saw the finger the stroke had
  }
  if (panDrag) onPanEnd({ pointerId: panDrag.id });
  if (planeDrag) onPlaneDragEnd({ pointerId: planeDrag.id });
  if (rollDrag) onRollEnd({ pointerId: rollDrag.id });
  // Release any first finger TrackballControls began tracking so its internal pointer list stays clean.
  if (controls.enabled) {
    clearingTouch = true;
    for (const id of activeTouches.keys()) {
      if (id !== e.pointerId) canvas.dispatchEvent(new PointerEvent('pointerup', { pointerId: id, pointerType: 'touch' }));
    }
    clearingTouch = false;
  }
  e.stopImmediatePropagation();
  e.preventDefault();
  pinchDrag = touchPair();
  touchHold = true;
  controls.enabled = false;
  setHovered(null);
  tooltip.hidden = true;
  burrRing.setAttribute('visibility', 'hidden');
}, { capture: true });
window.addEventListener('pointermove', (e) => {
  if (e.pointerType !== 'touch' || !activeTouches.has(e.pointerId)) return;
  activeTouches.set(e.pointerId, { x: e.clientX, y: e.clientY });
  if (!pinchDrag || activeTouches.size < 2) return;
  const cur = touchPair();
  panBy(cur.mx - pinchDrag.mx, cur.my - pinchDrag.my);
  if (pinchDrag.dist > 8 && cur.dist > 8) {
    let d = cur.angle - pinchDrag.angle;
    if (d > Math.PI) d -= 2 * Math.PI; else if (d < -Math.PI) d += 2 * Math.PI;
    cur.twisting = pinchDrag.twisting;
    if (!cur.twisting) {
      cur.twist = pinchDrag.twist + d;
      if (Math.abs(cur.twist) >= TWIST_START) { cur.twisting = true; d = cur.twist - Math.sign(cur.twist) * TWIST_START; } else d = 0;
    }
    if (d) twistBy(d, cur.mx, cur.my);
    zoomBy(clamp(pinchDrag.dist / cur.dist, 0.7, 1.4), cur.mx, cur.my);
  } else {
    cur.twist = pinchDrag.twist;
    cur.twisting = pinchDrag.twisting;
  }
  pinchDrag = cur;
});
function onTouchClear(e) {
  if (clearingTouch || e.pointerType !== 'touch' || !activeTouches.has(e.pointerId)) return;
  activeTouches.delete(e.pointerId);
  if (activeTouches.size < 2) pinchDrag = null;
  if (activeTouches.size === 0 && touchHold) {
    touchHold = false;
    if (!toolDrag && !panDrag && !planeDrag && !rollDrag) controls.enabled = !anim;
  }
}
window.addEventListener('pointerup', onTouchClear);
window.addEventListener('pointercancel', onTouchClear);

stage.addEventListener('pointerdown', (e) => {
  if (e.target !== canvas || anim || panDrag || pinchDrag || touchHold) return;
  const rightPan = e.button === 2;
  const secPan = e.button === 0 && state.section.on && state.section.drag === 'pan' && state.tool === 'pointer' && !e.shiftKey && !e.altKey;
  const spacePan = e.button === 0 && spaceDown;
  if (!rightPan && !spacePan && !secPan) return;
  if (gizmo.enabled && gizmo.axis !== null && !spaceDown && !rightPan) return;
  e.stopImmediatePropagation();
  e.preventDefault();
  panDrag = { id: e.pointerId, x: e.clientX, y: e.clientY };
  controls.enabled = false;
  setHovered(null);
  tooltip.hidden = true;
  burrRing.setAttribute('visibility', 'hidden');
  canvas.classList.add('panning-active');
  window.addEventListener('pointermove', onPanMove);
  window.addEventListener('pointerup', onPanEnd);
  window.addEventListener('pointercancel', onPanEnd);
}, { capture: true });
function onPanMove(e) {
  if (!panDrag || e.pointerId !== panDrag.id) return;
  panBy(e.clientX - panDrag.x, e.clientY - panDrag.y);
  panDrag.x = e.clientX; panDrag.y = e.clientY;
}
function onPanEnd(e) {
  if (!panDrag || e.pointerId !== panDrag.id) return;
  window.removeEventListener('pointermove', onPanMove);
  window.removeEventListener('pointerup', onPanEnd);
  window.removeEventListener('pointercancel', onPanEnd);
  panDrag = null;
  canvas.classList.remove('panning-active');
  if (!touchHold) controls.enabled = !anim;
}
let keyboardFocus = false;
window.addEventListener('keydown', (e) => {
  if (e.key === 'Tab') keyboardFocus = true;
  if (document.body.dataset.screen !== 'app') return;
  if (e.key === 'Shift' && !shiftDown) { shiftDown = true; syncModKeys(); }
  if (e.key === 'Alt' && !altDown) { altDown = true; syncModKeys(); }
}, true);
window.addEventListener('pointerdown', () => { keyboardFocus = false; }, true);
window.addEventListener('keyup', (e) => {
  if (e.code === 'Space' && spaceDown) { spaceDown = false; syncModKeys(); }
  if (e.key === 'Shift' && shiftDown) { shiftDown = false; syncModKeys(); }
  if (e.key === 'Alt' && altDown) { altDown = false; syncModKeys(); }
});
window.addEventListener('blur', () => {
  if (spaceDown || shiftDown || altDown) { spaceDown = shiftDown = altDown = false; syncModKeys(); }
});

// Free rotation of the cut: in "Plane" drag mode (or with Alt/Option held) a left-drag
// turns the plane about its centre, following the pointer like a trackball. Captured on the
// stage so the camera controls never see the gesture.
let planeDrag = null;
const qDrag = new THREE.Quaternion();
stage.addEventListener('pointerdown', (e) => {
  const s = state.section;
  if (!s.on || e.target !== canvas || e.button !== 0 || e.shiftKey || spaceDown || planeDrag || pinchDrag || touchHold || !(s.drag === 'plane' || e.altKey) || arrowMode) return;
  if (gizmo.enabled && gizmo.axis !== null) return; // on a ring: let the ring handle it
  if (state.tool !== 'pointer' && !e.altKey) return; // a bone tool is active: only Alt-drag turns the plane
  e.stopPropagation();
  e.preventDefault();
  planeDrag = { id: e.pointerId, x: e.clientX, y: e.clientY };
  controls.enabled = false;
  setHovered(null);
  tooltip.hidden = true;
  window.addEventListener('pointermove', onPlaneDragMove);
  window.addEventListener('pointerup', onPlaneDragEnd);
  window.addEventListener('pointercancel', onPlaneDragEnd);
}, { capture: true });
function onPlaneDragMove(e) {
  if (!planeDrag || e.pointerId !== planeDrag.id) return;
  noteInteractiveMove();
  const k = Math.PI / Math.min(stage.clientWidth, stage.clientHeight);
  const dx = (e.clientX - planeDrag.x) * k, dy = (e.clientY - planeDrag.y) * k;
  planeDrag.x = e.clientX; planeDrag.y = e.clientY;
  qDrag.setFromAxisAngle(vP.copy(Y).applyQuaternion(camera.quaternion), dx);
  planeObj.quaternion.premultiply(qDrag);
  qDrag.setFromAxisAngle(vP.copy(X).applyQuaternion(camera.quaternion), dy);
  planeObj.quaternion.premultiply(qDrag).normalize();
  onPlaneTurned();
}
function onPlaneDragEnd(e) {
  if (!planeDrag || e.pointerId !== planeDrag.id) return;
  window.removeEventListener('pointermove', onPlaneDragMove);
  window.removeEventListener('pointerup', onPlaneDragEnd);
  window.removeEventListener('pointercancel', onPlaneDragEnd);
  planeDrag = null;
  if (!touchHold) controls.enabled = !anim;
  foldPlaneIntoSliders();
}
$('#sec-face').addEventListener('click', faceCut);
$('#sec-reset').addEventListener('click', () => { Object.assign(state.section, { a: 0, b: 0, t: 0 }); planeFromSliders(); });
$('#sec-vessels').addEventListener('change', (e) => { state.section.cutVessels = e.target.checked; applySectionMode(); });
$('#sec-outline').addEventListener('change', (e) => { state.section.outline = e.target.checked; applySectionMode(); });
$('#sec-wheel').addEventListener('change', (e) => { state.section.wheel = e.target.checked; });

/** Turn the view about its centre as if the pointer had dragged (dx, dy) pixels. */
const qOrbit = new THREE.Quaternion();
const vEye = new THREE.Vector3();
const vRight = new THREE.Vector3();
function orbitBy(dx, dy) {
  noteInteractiveMove();
  const k = 0.0055; // radians per pixel
  vEye.copy(camera.position).sub(controls.target);
  const up = vP.copy(camera.up).normalize();
  vRight.crossVectors(up, vEye).normalize();
  qOrbit.setFromAxisAngle(up, -dx * k);
  qTmp.setFromAxisAngle(vRight, -dy * k);
  qOrbit.multiply(qTmp);
  vEye.applyQuaternion(qOrbit);
  camera.up.applyQuaternion(qOrbit).normalize();
  camera.position.copy(controls.target).add(vEye);
  camera.lookAt(controls.target);
  setHovered(null);
  tooltip.hidden = true;
  burrRing.setAttribute('visibility', 'hidden');
  requestRender();
}

// With the section tool on, the wheel steps through slices like a scan viewer.
// Captured on the stage so it runs before the trackball's zoom handler.
stage.addEventListener('wheel', (e) => {
  const s = state.section;
  if (e.target !== canvas) return;
  if (spaceDown && !e.ctrlKey && !e.metaKey && !anim) {
    e.preventDefault();
    e.stopPropagation();
    panBy(-e.deltaX, -e.deltaY);
    return;
  }
  // With a bone tool on, a one-finger drag on bone cuts, so a two-finger drag on the trackpad
  // turns the head instead of zooming or moving the slice. Pinch (which arrives as Ctrl +
  // wheel) still zooms. A mouse wheel cannot be told from a trackpad reliably, so it turns
  // the head too while a tool is on, except where it reports whole lines (deltaMode 1).
  if (state.tool !== 'pointer' && !e.ctrlKey && !e.metaKey && !e.shiftKey && e.deltaMode === 0 && !anim) {
    e.preventDefault();
    e.stopPropagation();
    orbitBy(-e.deltaX, -e.deltaY);
    return;
  }
  if (!s.on) return;
  const slice = e.shiftKey || (s.wheel && !e.ctrlKey && !e.metaKey);
  if (!slice) return;
  e.preventDefault();
  e.stopPropagation();
  const d = e.deltaY || e.deltaX;
  const mm = e.deltaMode === 1 ? clamp(d, -3, 3) : clamp(d, -60, 60) * 0.035;
  noteInteractiveMove();
  moveSlice(mm * s.flip); // scrolling down goes deeper, away from the viewer
}, { capture: true, passive: false });

// A two-finger swipe sideways is the browser's gesture for the page before. Here it is only ever a slip or meant for
// the head, so it goes to what can scroll that way, if there is anything, and no further. (The stylesheet says so
// too, with overscroll-behavior, but not every browser listens.)
window.addEventListener('wheel', (e) => {
  if (e.defaultPrevented || e.ctrlKey || Math.abs(e.deltaX) <= Math.abs(e.deltaY)) return;
  for (let el = e.target instanceof Element ? e.target : null; el; el = el.parentElement) {
    const room = el.scrollWidth - el.clientWidth;
    if (room > 1 && (e.deltaX < 0 ? el.scrollLeft > 0 : el.scrollLeft < room - 1) && /auto|scroll/.test(getComputedStyle(el).overflowX)) return;
  }
  e.preventDefault();
}, { passive: false });

// ---------------------------------------------------------------- highlighted bone on the cut

/** Where the cut plane crosses a part's surface: pairs of points, one pair per triangle crossed. */
function cutSegments(part) {
  const pos = part.mesh.geometry.attributes.position.array;
  const idx = part.mesh.geometry.index.array;
  const n = clipPlane.normal, c = clipPlane.constant;
  const dist = new Float32Array(pos.length / 3);
  for (let v = 0, i = 0; v < dist.length; v++, i += 3) dist[v] = n.x * pos[i] + n.y * pos[i + 1] + n.z * pos[i + 2] + c;
  const out = [], gone = part.kind === 'dura' ? torn : carve;
  const pt = [0, 0, 0, 0, 0, 0];
  for (let t = 0; t < idx.length; t += 3) {
    let k = 0;
    for (let e = 0; e < 3 && k < 2; e++) {
      const a = idx[t + e], b = idx[t + (e + 1) % 3];
      const da = dist[a], db = dist[b];
      if ((da < 0) === (db < 0)) continue;
      const f = da / (da - db);
      for (let j = 0; j < 3; j++) pt[3 * k + j] = pos[3 * a + j] + f * (pos[3 * b + j] - pos[3 * a + j]);
      k++;
    }
    if (k < 2) continue;
    if (gone.active && gone.sample((pt[0] + pt[3]) / 2, (pt[1] + pt[4]) / 2, (pt[2] + pt[5]) / 2) > 0.5) continue;
    out.push(pt[0], pt[1], pt[2], pt[3], pt[4], pt[5]);
  }
  return out;
}

function setHighlight(h, part) {
  const show = !!part && part.solid && state.section.on && part.mesh.visible && boxSideOfClip(part.mesh.geometry.boundingBox) === 0;
  h.back.visible = h.front.visible = h.cap.visible = h.line.visible = show;
  h.reset.visible = show && (part.kind === 'dura' ? !!torn?.active : !!carve?.active);
  if (!show) return;
  h.back.geometry = h.front.geometry = part.mesh.geometry;
  h.cap.material = part.kind === 'dura' ? h.duraCap : h.boneCap;
  const seg = cutSegments(part);
  const count = seg.length / 6;
  const position = new Float32Array(count * 12), other = new Float32Array(count * 12);
  const side = new Float32Array(count * 4), index = new Uint32Array(count * 6);
  for (let s = 0; s < count; s++) {
    const o = 6 * s, p12 = 12 * s, p4 = 4 * s, p6 = 6 * s;
    const px = seg[o], py = seg[o + 1], pz = seg[o + 2];
    const qx = seg[o + 3], qy = seg[o + 4], qz = seg[o + 5];
    position[p12] = px; position[p12 + 1] = py; position[p12 + 2] = pz;
    position[p12 + 3] = px; position[p12 + 4] = py; position[p12 + 5] = pz;
    position[p12 + 6] = qx; position[p12 + 7] = qy; position[p12 + 8] = qz;
    position[p12 + 9] = qx; position[p12 + 10] = qy; position[p12 + 11] = qz;
    other[p12] = qx; other[p12 + 1] = qy; other[p12 + 2] = qz;
    other[p12 + 3] = qx; other[p12 + 4] = qy; other[p12 + 5] = qz;
    other[p12 + 6] = px; other[p12 + 7] = py; other[p12 + 8] = pz;
    other[p12 + 9] = px; other[p12 + 10] = py; other[p12 + 11] = pz;
    side[p4] = 1; side[p4 + 1] = -1; side[p4 + 2] = -1; side[p4 + 3] = 1;
    index[p6] = p4; index[p6 + 1] = p4 + 1; index[p6 + 2] = p4 + 2;
    index[p6 + 3] = p4 + 2; index[p6 + 4] = p4 + 1; index[p6 + 5] = p4 + 3;
  }
  h.line.geometry.dispose();
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(position, 3));
  g.setAttribute('other', new THREE.BufferAttribute(other, 3));
  g.setAttribute('side', new THREE.BufferAttribute(side, 1));
  g.setIndex(new THREE.BufferAttribute(index, 1));
  h.line.geometry = g;
}

function updateHighlightCut() {
  hlDirty = false;
  if (!carve) return;
  setHighlight(highlight.selected, state.selected);
  setHighlight(highlight.hovered, state.hovered === state.selected ? null : state.hovered);
}

// ---------------------------------------------------------------- bone tools
//
// Craniotome: drag a loop on exposed bone; on release the full thickness of bone under the
// loop is removed. Burr: press and drag; bone is ground away under the pointer, deeper the
// longer it stays. A drag that starts off the bone still turns the head.

const overlay = $('#tool-overlay');
const lassoPath = overlay.querySelector('path');
const burrRing = overlay.querySelector('circle');
const vRayO = new THREE.Vector3(), vRayD = new THREE.Vector3(), vRun = new THREE.Vector3();
let toolDrag = null;

function isRemaining(p) {
  return !carve.removedAt(p) && !(state.section.on && clipPlane.distanceToPoint(p) < 0);
}
/** The same test against the bone as it was when the current burr stroke began. */
function wasRemaining(p) {
  return !carve.removedBefore(p) && !(state.section.on && clipPlane.distanceToPoint(p) < 0);
}

/** Collect all BVH ray intersections along the current raycaster ray on visible bone meshes, sorted by distance. */
function boneRayHits() {
  const o = raycaster.ray.origin, d = raycaster.ray.direction;
  const hits = [];
  for (let i = 0; i < pickables.length; i++) {
    const m = pickables[i];
    if (!m.visible) continue;
    const part = m.userData.part;
    if (part.capKey !== 'bone' || sphereNearDist(part) < 0) continue;
    bvhOf(part).anyHit(o.x, o.y, o.z, d.x, d.y, d.z, Infinity, (t, triIndex) => {
      hits.push({
        distance: t,
        point: new THREE.Vector3(o.x + d.x * t, o.y + d.y * t, o.z + d.z * t),
        object: m,
        triIndex,
        face: null,
      });
      return false;
    });
  }
  hits.sort((a, b) => a.distance - b.distance);
  return hits;
}

function triNormalOf(mesh, triIndex) {
  const pos = mesh.geometry.attributes.position.array, idx = mesh.geometry.index.array;
  const t3 = triIndex * 3;
  const a = idx[t3] * 3, b = idx[t3 + 1] * 3, c = idx[t3 + 2] * 3;
  const e1x = pos[b] - pos[a], e1y = pos[b + 1] - pos[a + 1], e1z = pos[b + 2] - pos[a + 2];
  const e2x = pos[c] - pos[a], e2y = pos[c + 1] - pos[a + 1], e2z = pos[c + 2] - pos[a + 2];
  return new THREE.Vector3(e1y * e2z - e1z * e2y, e1z * e2x - e1x * e2z, e1x * e2y - e1y * e2x).normalize();
}

/**
 * Follow the raycaster's ray to the first solid bone that is still there (the bone surface,
 * a cut face, or the wall of an earlier hole), and on to where that run of bone ends.
 * A point is inside a bone when the ray has crossed that bone's surface an odd number of times.
 */
function boneRun(remaining = isRemaining, hits = null) {
  hits = hits || boneRayHits();
  const o = raycaster.ray.origin, d = raycaster.ray.direction;
  const inside = new Set();
  let tIn = -1, at = -1, face = null;
  for (let i = 0; i < hits.length && tIn < 0; i++) {
    const h = hits[i], p = h.object.userData.part;
    const entering = !inside.has(p);
    if (entering) inside.add(p); else inside.delete(p);
    at = i;
    if (entering && remaining(h.point)) { tIn = h.distance; face = h; continue; } // the bone's own surface, not a cut
    if (inside.size && i + 1 < hits.length) {
      for (let t = h.distance + 0.2; t < hits[i + 1].distance; t += 0.4) {
        if (remaining(vRun.copy(d).multiplyScalar(t).add(o))) { tIn = t; break; }
      }
    }
  }
  if (tIn < 0) return null;
  if (face && !face.face && face.triIndex !== undefined) face.face = { normal: triNormalOf(face.object, face.triIndex) };
  let tOut = tIn;
  for (let j = at + 1; j < hits.length; j++) {
    const h = hits[j], p = h.object.userData.part;
    if (!inside.size && h.distance - tOut > 2.5) break; // open space behind: the bone ends here
    if (inside.has(p)) inside.delete(p); else inside.add(p);
    tOut = h.distance;
    if (tOut - tIn > 45) break;
  }
  tOut = clamp(tOut, tIn + 2, tIn + 45);
  return { tIn, tOut, hits, face, point: new THREE.Vector3().copy(d).multiplyScalar(tIn).add(o) };
}

function boneRunAt(clientX, clientY) {
  const r = canvas.getBoundingClientRect();
  ndc.set(((clientX - r.left) / r.width) * 2 - 1, -((clientY - r.top) / r.height) * 2 + 1);
  raycaster.setFromCamera(ndc, camera);
  return boneRun();
}

// Through a hole the tools can still reach bone a little way in (the skull base through a
// craniotomy, say), but not the far side of the skull.
// What bone the tools may work on. The rule is what a surgeon would expect: bone you can see.
// Dura and brain that are displayed and lie between you and the bone stop the tool, so a burr
// that has gone through the skull meets dura, not the far side of the head, and bone at any
// depth can be drilled once nothing covers it. Only when no dura or brain is displayed at all
// is there nothing to stop the tool; then it is kept within TOOL_REACH of the first bone
// surface on the ray (more when zoomed in, or with a small burr), so it still cannot wander
// to the far side of an empty skull.
const TOOL_REACH = 70; // mm
const REACH_ZOOM_REF = 3; // pixels per millimetre: about the whole-skull view

/** Distance along the ray to the first bone surface on the shown side of the cut, removed or not. */
function firstSurface(run) {
  for (const h of run.hits) if (!(state.section.on && clipPlane.distanceToPoint(h.point) < 0)) return h.distance;
  return run.tIn;
}

// The eye and the rest of the orbital contents are not drawn, but they count as tissue all the
// same: a tool that has come through the lateral wall of the orbit meets them, and does not go
// on to the medial wall. The shapes come from tools/build_orbits.py. Like the dura and brain
// they are there only while dura or brain is displayed, so a bare skull can be drilled anywhere.
let orbits = [];
async function loadOrbits() {
  try {
    const meta = await (await fetch('data/orbits.json', { cache: 'no-cache' })).json();
    orbits = meta.orbits.map((o) => {
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(o.position), 3));
      geometry.setIndex(new THREE.BufferAttribute(new Uint16Array(o.index), 1));
      geometry.computeBoundingSphere();
      return { name: o.name, mesh: { geometry }, bvh: null };
    });
  } catch (err) { console.warn('The orbital contents could not be read; the tools will not stop at them', err); }
}

const vBar = new THREE.Vector3();
/** True if displayed soft tissue, or an orbit's contents, crosses the ray boneRun has just followed nearer than tMax. */
function softBarrier(tMax) {
  return crosses(barriers, tMax) || (barrierShown && crosses(orbits, tMax));
}
function crosses(list, tMax) {
  const o = raycaster.ray.origin, d = raycaster.ray.direction;
  const there = (t) => !state.section.on || clipPlane.distanceToPoint(vBar.copy(d).multiplyScalar(t).add(o)) >= 0; // not on the cut-away side
  const closed = (t) => !torn.removedAt(vBar.copy(d).multiplyScalar(t).add(o)) && there(t); // nor where the dura has been opened
  const kept = (t) => !resect.removedAt(vBar.copy(d).multiplyScalar(t).add(o)) && there(t); // nor where the brain has been taken
  for (const p of list) {
    const accept = p.kind === 'dura' && torn.active ? closed
      : (p.kind === 'brain' || p.kind === 'ventricle') && p.matKey !== 'plexus' && resect.active ? kept
        : state.section.on ? there : null;
    const g = p.mesh.geometry, sph = g.boundingSphere;
    const along = vBar.copy(sph.center).sub(o).dot(d);
    if (along - sph.radius > tMax || along + sph.radius < 0) continue;
    if (vBar.lengthSq() - along * along > sph.radius * sph.radius) continue;
    if (!p.bvh) p.bvh = new MeshBVH(g.attributes.position.array, g.index.array);
    if (p.bvh.anyHit(o.x, o.y, o.z, d.x, d.y, d.z, tMax, accept)) return true;
  }
  return false;
}
/** Whether a tool may work on the bone this run found. `fine` > 1 lengthens the fallback reach. */
function reachable(run, fine = 1) {
  if (barrierShown) return !softBarrier(run.tIn - 0.3);
  const d0 = Math.max(firstSurface(run), 1);
  const pxPerMm = canvas.clientHeight / (2 * d0 * Math.tan(rad(camera.fov) / 2));
  return run.tIn <= d0 + TOOL_REACH * Math.max(1, pxPerMm / REACH_ZOOM_REF) * fine;
}
/** True if displayed dura, brain or ventricle is under the cursor. */
function overTissue(clientX, clientY) {
  const r = canvas.getBoundingClientRect();
  ndc.set(((clientX - r.left) / r.width) * 2 - 1, -((clientY - r.top) / r.height) * 2 + 1);
  raycaster.setFromCamera(ndc, camera);
  return softBarrier(Infinity);
}
function toolRunAt(clientX, clientY) {
  const run = boneRunAt(clientX, clientY);
  return run && reachable(run) ? run : null;
}

function setTool(tool) {
  if (state.locked || state.section.on || (bony() && (tool === 'knife' || tool === 'aspirator'))) tool = 'pointer';
  if (tool !== 'pointer' && arrowMode) setArrowMode(false); // a bone tool and the arrow pen take the same drag
  state.tool = tool;
  setHovered(null);
  tooltip.hidden = true;
  burrRing.setAttribute('visibility', 'hidden');
  syncToolUI();
}

function syncToolUI() {
  for (const b of $('#tool').children) {
    b.classList.toggle('on', b.dataset.v === state.tool);
    if (b.dataset.v === 'pointer') continue;
    b.dataset.title ??= b.title;
    b.disabled = state.section.on;
    b.title = state.section.on ? 'Turn the cross-section off to use the tools' : b.dataset.title;
  }
  if (state.tool === 'bipolar') setTimeout(() => coag.ready(), 40); // worked out before it is first pressed
  else if (state.tool === 'aspirator' || state.tool === 'craniotome') setTimeout(() => coag.ready(), 40);
  else if (state.tool === 'knife' || state.tool === 'burr') setTimeout(() => coag.onDura(duraNearest), 40);
  $('#burr-size-row').hidden = state.tool !== 'burr';
  $('#burr-size-out').textContent = `${(state.burrRadius * 2).toFixed(0)} mm`;
  $('#cusa-size-row').hidden = state.tool !== 'aspirator';
  $('#cusa-size-out').textContent = `${(state.cusaRadius * 2).toFixed(0)} mm`;
  const advRow = $('#tool-advanced-row');
  if (advRow) advRow.hidden = state.tool !== 'craniotome';
  const opts = $('#tool-options');
  if (opts) opts.hidden = !(state.tool === 'burr' || state.tool === 'aspirator' || (state.tool === 'craniotome' && !state.compete));
  $('#tool-advanced').checked = state.advanced;
  syncTopbarScroll();
  const hint = $('#tool-hint'), help = $('#tool-help');
  if (help) {
    help.hidden = state.tool === 'pointer';
    if (state.tool === 'pointer') help.open = false;
  } else hint.hidden = state.tool === 'pointer';
  const guide = state.tool === 'burr'
    ? {
      title: 'Burr',
      text: 'Press and drag on bone to drill it away; hold still to go deeper. Pressed too far past the bone, it opens the dura. Dura in front of bone stops it, and so does brain behind dura that is whole. Where the dura is open the burr goes into the brain, fast. A vessel it gets into is cut through at once, and everything distal to that goes. A stroke may start on dura or brain and cuts once it reaches what it can cut.',
      controls: ['Drag on bone to drill', 'Hold still to deepen', TWO_FINGERS, 'Esc to inspect'],
    }
    : state.tool === 'knife'
      ? {
        title: 'Dural knife',
        text: 'Drag across exposed dura to cut it; the cut is a slit about a millimetre wide. When you let go, a curved cut is joined end to end by a straight hinge and the flap between folds back. A straight cut stays a slit. Cuts that cross open a flap between each pair of neighbouring limbs: a second limb across a straight cut makes a cruciate opening.',
        controls: ['Drag on dura to cut', 'Curve it for a flap', 'Cross cuts for a cruciate', 'Esc to inspect'],
      }
      : state.tool === 'aspirator'
        ? {
          title: 'Ultrasonic aspirator',
          text: 'Press and drag on brain where the dura is open to take it away, a little at a time; hold still to go deeper. It does not cut bone or dura. A vessel stops it: coagulate the vessel first to get at the brain behind. It is gentle on vessels, but held on one spot of a vessel for a second it tears it, which counts as harm. It goes straight through the pia from the surface, but from within, where the pia shows red, it stops there, so a gyrus can be emptied and its pia left; held on one spot for half a second, it goes through. Choroid plexus stops it too, and is not taken. Brain cut free all round comes away by itself.',
          controls: ['Drag on brain to aspirate', 'Hold still to deepen', TWO_FINGERS, 'Esc to inspect'],
        }
        : state.tool === 'bipolar'
          ? {
            title: 'Bipolar',
            text: 'Press on an artery or vein to coagulate it, or drag across several. The vessel goes there and everything distal to that point with it, along with any branch left with no other supply or way to drain. Where there is no telling which way is distal, only a short stretch goes. A small vessel hardly matters to safety; a large one matters a great deal.',
            controls: ['Press on a vessel to coagulate', 'Drag across several', TWO_FINGERS, 'Esc to inspect'],
          }
        : state.advanced
      ? {
        title: 'Advanced craniotome',
        text: 'Start at a burr hole at least 6 by 8 mm, a cut that runs from one, or a natural bone edge and drag: the craniotome cuts a line. A stroke may also start on dura or brain and cuts once it reaches such an edge. It stops at bone more than 1 cm thick along your line of sight, so look at the bone square-on and take thick bone down with the burr. The flap lifts out once it is cut free all the way round.',
        controls: ['Start at burr hole or edge', '1 cm blade limit', TWO_FINGERS, 'Esc to inspect'],
      }
      : {
        title: 'Craniotome',
        text: 'Drag a loop on exposed bone. The bone inside lifts out when you let go, cut no more than 1 cm deep, and the tool switches off. A loop may start over dura and swing out over bone.',
        controls: ['Drag loop on exposed bone', 'Max 1 cm depth', TWO_FINGERS, 'Esc to inspect'],
      };
  hint.textContent = guide.text;
  const titleEl = $('#tool-guide-title'), labelEl = $('#tool-guide-label'), ctrlEl = $('#tool-guide-controls');
  if (titleEl) titleEl.textContent = guide.title;
  if (labelEl) labelEl.textContent = `${guide.title} guide`;
  if (ctrlEl) {
    ctrlEl.replaceChildren(...guide.controls.map((c) => {
      const s = document.createElement('span');
      s.textContent = c;
      return s;
    }));
  }
  canvas.classList.toggle('tooling', state.tool !== 'pointer');
  syncInfoCard();
}

function setAdvanced(on) {
  if (state.advanced === !!on || state.compete) return;
  state.advanced = !!on;
  log.add('mode', { advanced: state.advanced });
  syncToolUI();
}

function toolHover() {
  setHovered(null);
  if (performance.now() >= tipHold) tooltip.hidden = true;
  const burr = state.tool === 'burr';
  if (state.tool === 'craniotome' && state.advanced) {
    // The craniotome can only go in where the bone has an edge: a hole, a cut, or its own. A
    // stroke may also start on dura or brain and be dragged to such an edge.
    const entry = entryNear(pointer.x, pointer.y);
    const onBone = !!toolRunAt(pointer.x, pointer.y);
    const idle = !entry && !onBone && overTissue(pointer.x, pointer.y);
    const ok = entry ? entryRoom(entry) : idle && !narrowNear(pointer.x, pointer.y);
    canvas.style.cursor = ok ? 'crosshair' : onBone || idle || entry ? 'not-allowed' : '';
    showBurrRing(null);
    return;
  }
  if (state.tool === 'knife') {
    canvas.style.cursor = duraAt(pointer.x, pointer.y) ? 'crosshair' : overTissue(pointer.x, pointer.y) ? 'not-allowed' : '';
    showBurrRing(null);
    return;
  }
  if (state.tool === 'aspirator') {
    const at = cusaTarget(pointer.x, pointer.y, null);
    canvas.style.cursor = at ? 'crosshair' : overTissue(pointer.x, pointer.y) || toolRunAt(pointer.x, pointer.y) ? 'not-allowed' : '';
    showBurrRing(at ? { tIn: at.t } : null, state.cusaRadius);
    return;
  }
  if (state.tool === 'bipolar') {
    const at = bipolarTarget(pointer.x, pointer.y);
    canvas.style.cursor = at ? 'crosshair' : overTissue(pointer.x, pointer.y) || toolRunAt(pointer.x, pointer.y) ? 'not-allowed' : '';
    if (at && performance.now() >= tipHold) placeTooltip(at.part.name, pointer.x, pointer.y);
    showBurrRing(null);
    return;
  }
  const hit = burr ? burrTarget(pointer.x, pointer.y, null) : toolRunAt(pointer.x, pointer.y);
  canvas.style.cursor = hit || overTissue(pointer.x, pointer.y) ? 'crosshair' : '';
  showBurrRing(burr && hit ? { tIn: hit.t } : null);
}

function showBurrRing(run, radius = state.burrRadius) {
  if (!run) { burrRing.setAttribute('visibility', 'hidden'); return; }
  const r = stage.getBoundingClientRect();
  const mmPerPx = 2 * run.tIn * Math.tan(rad(camera.fov) / 2) / r.height;
  burrRing.setAttribute('cx', pointer.x - r.left);
  burrRing.setAttribute('cy', pointer.y - r.top);
  burrRing.setAttribute('r', Math.max(2, radius / mmPerPx));
  burrRing.setAttribute('visibility', 'visible');
}

// Two fingers never land at the same instant. So on a touch screen a stroke waits until the finger
// has moved a little, or stayed for a moment: if a second one lands first, the two move the view
// and nothing is cut.
const TWO_FINGERS = matchMedia('(pointer: coarse)').matches ? 'Two fingers to move and zoom' : 'Two-finger drag to rotate';
const HOLD_MS = 130, HOLD_PX = 7;
let heldTool = null;
function holdTool(e) {
  const id = e.pointerId, x = e.clientX, y = e.clientY;
  let at = [x, y];
  const drop = () => {
    clearTimeout(timer);
    window.removeEventListener('pointermove', move);
    window.removeEventListener('pointerup', up);
    window.removeEventListener('pointercancel', up);
    heldTool = null;
    if (!touchHold) controls.enabled = !anim;
  };
  const begin = () => {
    drop();
    const nothing = () => {};
    toolDown({ pointerId: id, pointerType: 'touch', clientX: x, clientY: y, target: canvas, button: 0, stopPropagation: nothing, preventDefault: nothing }, true);
    if (at[0] !== x || at[1] !== y) onToolMove({ pointerId: id, clientX: at[0], clientY: at[1] });
  };
  const move = (m) => {
    if (m.pointerId !== id) return;
    at = [m.clientX, m.clientY];
    if (Math.hypot(at[0] - x, at[1] - y) > HOLD_PX) begin();
  };
  const up = (u) => {
    if (u.pointerId !== id) return;
    if (u.type === 'pointercancel') { drop(); return; }
    begin(); // a tap is a short stroke
    onToolEnd(u);
  };
  const timer = setTimeout(begin, HOLD_MS);
  window.addEventListener('pointermove', move);
  window.addEventListener('pointerup', up);
  window.addEventListener('pointercancel', up);
  heldTool = { drop };
}
function toolDown(e, held = false) {
  if (state.tool === 'pointer' || state.locked || !carve || e.target !== canvas || e.button !== 0 || anim || e.shiftKey || spaceDown || toolDrag || heldTool || pinchDrag || touchHold) return;
  if (state.section.on && e.altKey) return;          // Alt-drag still turns the cut plane
  if (gizmo.enabled && gizmo.axis !== null) return;  // on a ring
  const soft = state.tool === 'knife' || state.tool === 'aspirator' || state.tool === 'bipolar';
  if (!state.layers.bone && !soft) return;
  if (soft) {
    // The knife on dura, the aspirator on brain, the bipolar on vessels; started over other tissue they idle until they reach it.
    const hit = state.tool === 'knife' ? duraAt(e.clientX, e.clientY) : state.tool === 'bipolar' ? bipolarTarget(e.clientX, e.clientY) : cusaTarget(e.clientX, e.clientY, null);
    if (!hit && !overTissue(e.clientX, e.clientY) && !toolRunAt(e.clientX, e.clientY)) return;
    e.stopPropagation();
    e.preventDefault();
    controls.enabled = false;
    if (e.pointerType === 'touch' && !held) { holdTool(e); return; }
    toolDrag = {
      id: e.pointerId, tool: state.tool, pts: [[e.clientX, e.clientY]], last: null, timer: 0, moved: 0, depth: null, at: null, push: 0,
      began: performance.now(), contacts: new Map(), giving: [], torn: 0, lines: [], closed: [], off: 0, bit: 0, cutting: true,
    };
    pointer.x = e.clientX; pointer.y = e.clientY;
    if (state.tool === 'knife') {
      torn.begin();
      knifeTo(e.clientX, e.clientY);
    } else if (state.tool === 'bipolar') {
      bipolarAt(e.clientX, e.clientY);
    } else {
      resect.begin();
      pial.begin();
      cusaAt(e.clientX, e.clientY);
      toolDrag.timer = setInterval(() => {
        if (performance.now() - toolDrag.moved > 70) cusaAt(pointer.x, pointer.y);
      }, CUSA_EVERY + 5);
    }
    window.addEventListener('pointermove', onToolMove);
    window.addEventListener('pointerup', onToolEnd);
    window.addEventListener('pointercancel', onToolEnd);
    return;
  }
  // A stroke may begin on bone, or on dura or brain: there the tool is on but idle, and starts
  // cutting when it is dragged onto bone. That is how leftover bits of bone are painted away
  // from inside an opening, and how a craniotomy is extended with a half-moon that starts and
  // ends over the dura. Off the head altogether, the drag is an ordinary camera drag.
  const kerf = state.tool === 'craniotome' && state.advanced;
  const hit = state.tool === 'burr' ? burrTarget(e.clientX, e.clientY, null) : toolRunAt(e.clientX, e.clientY);
  const entry = kerf ? entryNear(e.clientX, e.clientY) : null;
  if (!hit && !entry && !overTissue(e.clientX, e.clientY)) return;
  e.stopPropagation();
  e.preventDefault();
  controls.enabled = false;
  if (e.pointerType === 'touch' && !held) { holdTool(e); return; }
  toolDrag = {
    id: e.pointerId, tool: state.tool, pts: [[e.clientX, e.clientY]], last: null, timer: 0, moved: 0, depth: null, at: null, push: 0,
    kerf, lifted: false, blocked: false, cutting: false, began: performance.now(), contacts: new Map(), giving: [], torn: 0,
  };
  pointer.x = e.clientX; pointer.y = e.clientY;
  if (state.tool === 'burr') {
    carve.begin();
    torn.begin();
    resect.begin();
    pial.begin();
    toolDrag.cutting = true;
    burrAt(e.clientX, e.clientY);
    // Holding still keeps grinding: each tick takes the newly exposed surface down further.
    toolDrag.timer = setInterval(() => {
      if (performance.now() - toolDrag.moved > 70) burrAt(pointer.x, pointer.y);
    }, 80);
  } else if (kerf) {
    const narrow = entry ? !entryRoom(entry) : narrowNear(e.clientX, e.clientY);
    if (entry && !narrow) {
      kerfBegin(entry, e.clientX, e.clientY);
    } else if (narrow) {
      refuseNarrow(e.clientX, e.clientY);
    } else if (hit) {
      // On bone, with nowhere to go in: say so, and cut nothing.
      log.add('refused', { tool: 'craniotome', reason: 'not started at a burr hole, a cut or a bone edge' });
      showTip('The craniotome starts at a burr hole, a cut or a bone edge', e.clientX, e.clientY);
    }
    // Pressed on dura or brain, the craniotome idles until it is dragged to an edge (kerfSeek).
    toolDrag.lifted = !!hit && !toolDrag.cutting;
  } else {
    drawLasso();
  }
  window.addEventListener('pointermove', onToolMove);
  window.addEventListener('pointerup', onToolEnd);
  window.addEventListener('pointercancel', onToolEnd);
}
stage.addEventListener('pointerdown', (e) => toolDown(e), { capture: true });

/** Say by the cursor why the tool is not cutting, for long enough to be read. */
function showTip(text, clientX, clientY) {
  placeTooltip(text, clientX, clientY);
  tipHold = performance.now() + TIP_HOLD;
}
/** Take such a label away once it has had its time, unless another stroke is under way. */
function dropTip() {
  const wait = tipHold - performance.now();
  if (wait > 0) setTimeout(() => { if (!toolDrag && performance.now() >= tipHold) tooltip.hidden = true; }, wait + 20);
  else tooltip.hidden = true;
}

function onToolMove(e) {
  if (!toolDrag || e.pointerId !== toolDrag.id) return;
  pointer.x = e.clientX; pointer.y = e.clientY;
  const [lx, ly] = toolDrag.pts[toolDrag.pts.length - 1];
  if (toolDrag.tool === 'burr') {
    toolDrag.moved = performance.now();
    burrAt(e.clientX, e.clientY);
  } else if (toolDrag.tool === 'aspirator') {
    toolDrag.moved = performance.now();
    cusaAt(e.clientX, e.clientY);
  } else if (toolDrag.tool === 'bipolar') {
    bipolarAt(e.clientX, e.clientY);
  } else if (toolDrag.tool === 'knife') {
    knifeTo(e.clientX, e.clientY);
  } else if (toolDrag.kerf) {
    if (toolDrag.cutting) kerfTo(e.clientX, e.clientY);
    else if (!toolDrag.lifted) kerfSeek(e.clientX, e.clientY);
  } else if (Math.hypot(e.clientX - lx, e.clientY - ly) > 3) {
    toolDrag.pts.push([e.clientX, e.clientY]);
    drawLasso();
  }
}

function onToolEnd(e) {
  if (!toolDrag || e.pointerId !== toolDrag.id) return;
  window.removeEventListener('pointermove', onToolMove);
  window.removeEventListener('pointerup', onToolEnd);
  window.removeEventListener('pointercancel', onToolEnd);
  const drag = toolDrag;
  toolDrag = null;
  clearInterval(drag.timer);
  if (!touchHold) controls.enabled = !anim;
  lassoPath.setAttribute('d', '');
  if (drag.kerf) {
    // The craniotome stays on from cut to cut, and switches off once a flap has come away.
    dropTip();
    if (drag.cutting && finishStroke(drag) >= FLAP_MIN) setTool('pointer');
  } else if (drag.tool === 'burr' || drag.tool === 'aspirator') {
    burrRing.setAttribute('visibility', 'hidden');
    finishStroke(drag);
  } else if (drag.tool === 'bipolar') {
    finishBipolar(drag);
  } else if (drag.tool === 'knife') {
    finishKnife(drag);
  } else if (e.type !== 'pointercancel') {
    // One flap per use: the tool switches itself off once a cut has been made, so the next
    // drag turns the head. A loop that cut nothing leaves it on for another try.
    if (craniotomy(drag.pts, drag)) setTool('pointer');
  }
}

/**
 * Take away bone the operation in progress has cut loose from the rest of the skull, whatever
 * its size and whichever tool did it, and any scraps left hanging. Returns its volume, mm3.
 */
function liftLoose() {
  if (!carve.op || !carve.op.box) return 0;
  let freed = 0;
  for (const piece of grid.freePieces(carve.op)) {
    carve.removeCells(renderer, piece.cells, piece.box, piece.volume >= LIFT_MIN);
    freed += piece.volume;
  }
  const scraps = grid.scraps();
  if (scraps) carve.removeCells(renderer, scraps.cells, scraps.box);
  return freed;
}

/**
 * End a burr stroke or an advanced-mode craniotome cut: lift out any bone the stroke has cut
 * loose, then record the stroke. Returns the volume of bone that came loose, mm3.
 */
function finishStroke(drag) {
  duraGives(drag, true);
  const freed = liftLoose();
  drag.brainFreed = drag.tookBrain ? liftLooseBrain(drag) : 0;
  if (tidyOpened(drag)) syncResect();
  const op = carve.end(), holes = torn.end(), taken = resect.end(), film = pial.end();
  drag.brainOp = taken;
  pushCarveUndo(op, logStroke(drag, op, freed), holes, taken, null, drag.divided, film);
  syncCarve();
  const marks = [...(drag.severed?.marks || []), ...(drag.carried || [])];
  if (hooks.stroke) hooks.stroke(op, holes, taken, marks.length ? marks : undefined, film);
  return freed;
}

/** Let go of the tool in the middle of a stroke, as if the button had come up. */
function endStroke() {
  heldTool?.drop();
  if (toolDrag) onToolEnd({ type: 'pointerup', pointerId: toolDrag.id });
}

/**
 * Set the head up for a scored run: all bone back, the starting set of structures and `show`
 * (see `asked`) on display, advanced craniotome, an empty log. Cuts saved from
 * training are left in the browser's storage; a reload brings them back. `soft`: the operation goes on into the
 * brain, so the dural knife and the aspirator may be used, and the pia is there.
 */
function beginCompete(show = [], soft = false) {
  clearArrows(true); // teaching arrows belong to Train
  state.compete = state.locked = false;
  state.isolated = null;
  clearPanOffset();
  endStroke();
  setSection(false);
  setTool('pointer');
  setSelected(null);
  $('#bone-opacity').value = 1;
  $('#bone-opacity').dispatchEvent(new Event('input'));
  state.clickRemoves = $('#click-removes').checked = false;
  setAdvanced(true);
  state.compete = true;
  state.soft = !!soft;
  for (const p of parts) p.on = startsOn(p) || asked(show, p);
  for (const k of Object.keys(state.layers)) state.layers[k] = true;
  state.undo.length = 0;
  $('#btn-undo').disabled = true;
  carve.clear(renderer);
  torn.clear(renderer);
  resect.clear(renderer);
  pial.clear(renderer);
  coag.clear();
  knifeLines = [];
  syncCarve();
  refreshVisibility();
  log.clear();
  syncToolUI();
}

/**
 * Open a temporary off-screen WebGL preview session at `w × h` with custom visibility and cuts,
 * saving all Train state and restoring it cleanly when `close()` is called. A scene: `show` as for a run, `hide` layers,
 * `without` these structures by name, `soft` if brain has been taken in it (see beginCompete), `cut(carve)` to make the cuts.
 * Calling `draw(place, destCtx)` renders one Retina frame without re-baking shadows.
 */
function openPreview(first, w, h) {
  const kept = {
    on: parts.map((p) => p.on), layers: { ...state.layers }, section: state.section.on, opacity: $('#bone-opacity').value,
    selected: state.selected, compete: state.compete, soft: state.soft, cut: carve.snapshot(), closed: coag.marks.slice(),
    softCut: [torn, resect, pial].map((v) => [v, v.snapshot()]), events: log.events.slice(),
    pos: camera.position.clone(), up: camera.up.clone(), target: controls.target.clone(), ratio: renderer.getPixelRatio(),
    panX: panOffset.x, panY: panOffset.y,
  };
  const opacity = (v) => { $('#bone-opacity').value = v; $('#bone-opacity').dispatchEvent(new Event('input')); };
  let closed = false, sized = false;
  previewing = true;
  state.compete = true; // nothing done here is to be saved
  state.soft = false;
  coag.clear();
  function setScene({ show: s = [], hide: hd = [], without = [], soft = false, cut: fn }) {
    if (closed) return;
    state.soft = soft;
    for (const k of Object.keys(state.layers)) state.layers[k] = !hd.includes(k);
    for (const p of parts) {
      p.on = (startsOn(p) || asked(s, p)) && !without.includes(p.name);
      p.shown = p.on && layerOn(p) && !p.gone;
      p.mesh.visible = p.shown;
    }
    for (const v of [carve, torn, resect, pial]) v.clear(renderer);
    coag.clear();
    if (fn) fn(carve);
    syncCarve();
    if (!sized) {
      sized = true;
      renderer.setPixelRatio(1);
      renderer.setSize(w, h, false);
      camera.clearViewOffset();
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
    }
    invalidateShadows();
  }
  function close() {
    if (closed) return;
    closed = true;
    previewing = false;
    coag.clear();
    renderer.setPixelRatio(kept.ratio);
    parts.forEach((p, i) => { p.on = kept.on[i]; });
    coag.apply(kept.closed);
    Object.assign(state.layers, kept.layers);
    refreshVisibility();
    for (const [v, was] of [[carve, kept.cut], ...kept.softCut]) { v.clear(renderer); if (was) v.restore(renderer, was); }
    opacity(kept.opacity);
    syncCarve();
    state.compete = false;
    if (kept.section) setSection(true);
    state.compete = kept.compete;
    state.soft = kept.soft;
    setSelected(kept.selected);
    controls.target.copy(kept.target);
    camera.position.copy(kept.pos);
    camera.up.copy(kept.up);
    camera.lookAt(kept.target);
    panOffset.x = kept.panX; panOffset.y = kept.panY;
    fitView();
    log.clear();
    log.events.push(...kept.events);
    if (log.onchange) log.onchange();
  }
  try {
    setSelected(null);
    setHovered(null);
    if (kept.section) setSection(false);
    opacity(1);
    // Point BoneGrid at all skull + cervical bones; showSolid() fills only the tiles touched by the cut.
    if (grid) {
      boneKey = '__preview__';
      grid.setBones(parts.filter((p) => p.capKey === 'bone'));
    }
    setScene(first);
  } catch (err) {
    close();
    throw err;
  }
  return {
    setScene,
    draw(place, ctx) {
      if (closed) return;
      place();
      window.atlas.renderNow();
      ctx.clearRect(0, 0, w, h);
      ctx.drawImage(canvas, 0, 0, w, h);
    },
    close,
  };
}

function pushCarveUndo(op, event = null, holes = null, taken = null, knife = null, closed = null, film = null) {
  if ((!op && !holes && !taken && !film && !knife && !closed) || state.compete) return; // bone taken in a run stays taken
  state.undo.push({ carve: op, torn: holes, resect: taken, pial: film, knife, closed, event });
  $('#btn-undo').disabled = false;
  saveCuts();
}

// ---- what a stroke did, for the log (see log.js)

// The pia is a film on the brain: whatever meets it meets the brain, so it is not counted on its own.
let softParts = null;
const isSoft = (p) => p.kind !== 'bone' && p.kind !== 'pia';
const bvhOf = (p) => p.bvh || (p.bvh = new MeshBVH(p.mesh.geometry.attributes.position.array, p.mesh.geometry.index.array));

// The dura is in the way of what lies under it. Taking the last of the bone off it does it no
// harm: the ball rides with half its radius sunk in (see burrTarget), so it comes through that
// far, and the dura gives a little. A ball pressed in further than that opens it, through its
// whole thickness, over the width of the ball. It gives way DURA_HOLD after that, and until then,
// and wherever it is still whole, nothing beneath it can be touched: first the dura goes, then
// what it covered.
const duraStands = (r) => Math.min(0.5 * r + 0.5, 0.9 * r); // mm
const DURA_HOLD = 400;  // ms
const DURA_THICK = 4;   // mm: the most that is looked through for the other face of the dura
// In the wall of the dura or outside it, so it does not shield them: the venous sinuses and the meningeal vessels.
const unshielded = (p) => p.group === 'Dural venous sinuses' || /mening/i.test(p.name);
// Inside the dura by anatomy. Some of the vessels on the brain's surface come through the dura's in
// this data, by up to a few millimetres, so for these the dura right over the spot counts too.
const INSIDE = new Set(['Circle of Willis', 'Anterior cerebral artery', 'Middle cerebral artery', 'Posterior cerebral artery', 'Vertebrobasilar system', 'Cortical veins', 'Deep cerebral veins']);
const inside = (p) => p.kind === 'brain' || p.kind === 'ventricle' || INSIDE.has(p.group);
const DURA_OVER = 4; // mm
/**
 * Dura that counts as being there. In training, dura that is switched off has been held back and
 * is out of it altogether. In a run it is there whether it is displayed or not: hiding it lets the
 * surgeon see and reach the bone behind, and the burr opens it just the same.
 */
const duraHere = () => softParts.filter((p) => p.kind === 'dura' && (state.compete || p.shown));

const vSee = new THREE.Vector3(), vPole = new THREE.Vector3(), vHole = new THREE.Vector3();
/** True if dura that has not been opened lies between two points. */
function covered(dura, a, x, y, z) {
  const d = vSee.set(x, y, z).sub(a), len = d.length();
  if (len < 0.05) return false;
  d.multiplyScalar(1 / len);
  const { x: dx, y: dy, z: dz } = d;
  const whole = torn.active ? (t) => torn.sample(a.x + dx * t, a.y + dy * t, a.z + dz * t) <= 0.5 : null;
  return dura.some((p) => bvhOf(p).anyHit(a.x, a.y, a.z, dx, dy, dz, len - 0.02, whole));
}

/** True if the dura nearest to a spot, the vault's, has not been opened there. */
function lidOn(dura, x, y, z) {
  const p = dura.find((q) => q.name === 'Dura mater of the cranial vault');
  return !!p && bvhOf(p).nearest(x, y, z, DURA_OVER) < DURA_OVER && !(torn.active && torn.sample(...p.bvh.at) > 0.5);
}

/** The burr is in the dura at a point of `p`, found by its bvh: that much of it will give way. */
function duraStrained(drag, p, c, r) {
  const { bvh } = p, g = p.mesh.geometry, pos = g.attributes.position.array, idx = g.index.array, t3 = bvh.hit * 3;
  const at = new THREE.Vector3(...bvh.at);
  const corner = (k) => new THREE.Vector3().fromArray(pos, idx[t3 + k] * 3);
  const a = corner(0), n = corner(1).sub(a).cross(corner(2).sub(a)).normalize();
  // Right through, to the far face on whichever side that is, and as wide as the ball is there.
  const off = vSee.copy(at).sub(c).dot(n);
  const foot = new THREE.Vector3().copy(c).addScaledVector(n, off);
  const through = (s) => {
    const far = bvh.crossings(at.x, at.y, at.z, s * n.x, s * n.y, s * n.z, DURA_THICK).find((t) => t > 0.05);
    return new THREE.Vector3().copy(foot).addScaledVector(n, s * (far === undefined ? 1.2 : far + 0.8));
  };
  const wide = Math.max(0.9, Math.sqrt(Math.max(0, r * r - off * off)));
  drag.giving.push({ from: through(-1), to: through(1), r: wide, due: performance.now() + DURA_HOLD });
}
/** Whether a point is in dura that is about to give way. */
function giving(drag, x, y, z) {
  return drag.giving.some(({ from, to, r }) => {
    const d = vHole.copy(to).sub(from), len = d.length();
    d.multiplyScalar(1 / len);
    const px = x - from.x, py = y - from.y, pz = z - from.z, t = px * d.x + py * d.y + pz * d.z;
    return t > 0 && t < len && px * px + py * py + pz * pz - t * t < r * r;
  });
}

/** Open the dura where its time has come (or wherever the burr has been in it, at the end of a stroke). */
function duraGives(drag, all = false) {
  if (!drag.giving || !drag.giving.length) return;
  const now = performance.now(), due = drag.giving.filter((h) => all || h.due <= now);
  if (!due.length) return;
  drag.giving = drag.giving.filter((h) => !due.includes(h));
  for (const { from, to, r } of due) {
    // How much goes, from the triangles whose middles go. The dura has two faces: half of that.
    const q = [0, 1, 2].map((k) => Math.min(from.getComponent(k), to.getComponent(k)) - r - 1)
      .concat([0, 1, 2].map((k) => Math.max(from.getComponent(k), to.getComponent(k)) + r + 1));
    const whole = [];
    for (const p of softParts) {
      if (p.kind !== 'dura') continue;
      const pos = p.mesh.geometry.attributes.position.array, idx = p.mesh.geometry.index.array;
      bvhOf(p).inBox(q, (t) => {
        const [a, b, c] = [0, 1, 2].map((k) => new THREE.Vector3().fromArray(pos, idx[3 * t + k] * 3));
        const mid = new THREE.Vector3().add(a).add(b).add(c).multiplyScalar(1 / 3);
        if (!torn.removedAt(mid)) whole.push([mid, b.sub(a).cross(c.sub(a)).length() / 2]);
      });
    }
    torn.disc(renderer, from, to, r);
    if (hooks.dura) hooks.dura(from, to, r);
    for (const [mid, area] of whole) if (torn.removedAt(mid)) drag.torn += area / 2;
  }
  duraTakes(drag);
  hlDirty = true;
  if (state.section.on) syncClipCulling();
  invalidateShadows();
  requestRender();
  if (hooks.contact) hooks.contact(drag);
}

/** The point of the dura nearest c, if it is within reach. */
function duraNearest([x, y, z], reach) {
  let at = null;
  for (const p of parts) {
    if (p.kind !== 'dura') continue;
    const d = bvhOf(p).nearest(x, y, z, reach);
    if (d < reach) { reach = d; at = [...p.bvh.at]; }
  }
  return at;
}
/**
 * The vessels that run on the dura go where it has been opened (see bipolar.js). Where the knife or the burr went
 * through it they are cut, and what is distal to that goes too. `folded`: a flap has been reflected, and those on it
 * go out of sight with it, whole. Kept in `drag.divided`, if there is a stroke, to be undone with it; its `names` are
 * those that were cut, `drag.onFlap` those that went with a flap.
 */
function duraTakes(drag = null, folded = false) {
  if (!torn.active) return;
  const open = ([x, y, z]) => torn.sample(x, y, z) > 0.5, did = folded ? coag.foldWith(duraNearest, open) : coag.cutWith(duraNearest, open);
  if (!did) return;
  if (drag) {
    drag.divided ||= { marks: [], ids: [], names: new Set() };
    drag.divided.marks.push(...did.marks);
    for (const id of did.ids) drag.divided.ids.push(id);
    const names = folded ? (drag.onFlap ||= new Set()) : drag.divided.names;
    for (const p of did.parts) names.add(p.name);
    if (hooks.contact) hooks.contact(drag);
  }
  vesselsWent(did.parts);
}
/** Bring the scene in line after parts of these vessels have gone. */
function vesselsWent(some) {
  if (state.selected && state.selected.gone) setSelected(null);
  if (some.some((p) => p.gone)) refreshVisibility();
  hlDirty = true;
  if (state.section.on) syncClipCulling();
  $('#carve-reset').disabled = false;
  invalidateShadows();
  requestRender();
}

/**
 * Note against the stroke every soft structure within r of c, displayed or not, that the dura
 * does not cover. The craniotome's footplate runs between bone and dura, so for it the dura
 * itself does not count. `dir` is the way the tool points. A vessel the burr gets into is cut
 * through there and then; the aspirator slides past vessels (see leanOn).
 */
function touch(drag, c, r, dir, footplate = false) {
  if (!softParts) softParts = parts.filter(isSoft);
  const dura = duraHere();
  // A ball that has sunk past the dura before it gave way has not got at what is below it yet. And
  // where the dura lies hard against the bone, or in it, the footplate is outside it all the same.
  const under = covered(dura, vPole.copy(dir).multiplyScalar(footplate ? -FOOT_BACK : -r).add(c), c.x, c.y, c.z);
  const inView = (x, y, z) => !covered(dura, c, x, y, z);
  const bare = (x, y, z) => !lidOn(dura, x, y, z) && inView(x, y, z);
  const whole = (x, y, z) => !(torn.active && torn.sample(x, y, z) > 0.5) && !giving(drag, x, y, z);
  const through = [];
  for (const p of softParts) {
    const isDura = p.kind === 'dura';
    if (drag.tool === 'aspirator' && (isStem(p) || p.vessel)) continue; // near is not in: see takeBrain and leanOn
    if (isDura && (footplate || drag.tool === 'aspirator' || !dura.includes(p))) continue; // the aspirator does not open dura
    const shielded = !isDura && !unshielded(p), reached = inside(p) ? bare : inView;
    if (shielded && under) continue;
    const g = p.mesh.geometry, s = g.boundingSphere, reach = s.radius + r;
    if (s.center.distanceToSquared(c) > reach * reach) continue;
    let dist = bvhOf(p).nearest(c.x, c.y, c.z, r);
    if (dist >= r) continue;
    if (isDura ? !whole(...p.bvh.at) : shielded && !reached(...p.bvh.at)) {
      dist = p.bvh.nearest(c.x, c.y, c.z, r, isDura ? whole : reached);
      if (dist >= r) continue;
    }
    // Nor does the aspirator get at a nerve that lies behind pia that is whole, or behind brain that is there.
    if (drag.tool === 'aspirator' && p.kind === 'nerve' && hidden(c, ...p.bvh.at)) continue;
    if (isDura && r - dist > duraStands(r)) duraStrained(drag, p, c, r);
    let hit = drag.contacts.get(p);
    if (!hit) drag.contacts.set(p, hit = { depth: 0, samples: 0, shown: false });
    hit.depth = Math.max(hit.depth, r - dist);
    hit.samples++;
    hit.shown = hit.shown || p.shown;
    if (drag.tool === 'burr' && severs(p, r - dist, r)) through.push([p, p.bvh.hit, new THREE.Vector3(...p.bvh.at)]);
  }
  for (const [p, tri, at] of through) sever(drag, p, tri, at);
  if (hooks.contact && drag.contacts.size) hooks.contact(drag);
}

// ---- vessels cut through by the burr, or torn by an aspirator that is held on them

const BURR_SEVERS = 1; // mm of the ball in a vessel that cut it through: a graze does not
const SCALP = new Set(['External carotid artery', 'Neck arteries', 'Jugular and neck veins', 'Face, scalp and orbit veins']);
/** Outside the skull: the vessels and nerves of the scalp, face and orbit. */
const isOuter = (p) => (EXTRA.includes(p.size) || p.zone === 'orbit' || (LARGE.includes(p.size) && SCALP.has(p.group))) && !unshielded(p) && !isSinus(p) && !/(internal|common) carotid artery|vertebral artery/i.test(p.name);
const isSinus = (p) => (p.group === 'Dural venous sinuses' && !/sphenoparietal/i.test(p.name)) || /bulb of|jugular vein/i.test(p.name);
/**
 * Whether a ball of radius r this deep in a vessel goes right through it. A great sinus is opened, not
 * cut in two. What lies on the dura is met by a ball that only takes the last of the bone off it, and gives
 * way when the dura would. The arteries of the dura stand up to it, until the dura under them is open (duraTakes). What lies outside the skull is left alone while it is not displayed.
 */
function severs(p, depth, r) {
  if (!p.vessel || isSinus(p) || (isOuter(p) && !p.shown) || (p.kind === 'artery' && ON_DURA.test(p.name))) return false;
  return depth >= (unshielded(p) ? duraStands(r) : Math.min(BURR_SEVERS, 0.9 * r));
}
/** Cut a vessel through at a point on triangle `tri` of it: that and all distal to it goes. Undone with the stroke. */
function sever(drag, part, tri, point) {
  coag.ready();
  severAt(drag, part, coag.vertexAt(part, tri, point));
}
/** The same at a vertex of a vessel's mesh, or a nerve's. */
function severAt(drag, part, vertex) {
  const did = vertex < 0 ? null : coag.close(part, vertex, [part.id, vertex, 'cut']);
  if (!did) return;
  drag.divided ||= { marks: [], ids: [], names: new Set() };
  drag.divided.marks.push(did.mark);
  for (const id of did.ids) drag.divided.ids.push(id);
  (drag.severed ||= { marks: [], names: new Set() }).marks.push(did.mark);
  drag.severed.names.add(part.name);
  vesselsWent(did.parts);
}

// The vessels and nerves outside the skull, if they are displayed at all, are in the way of the burr and the
// craniotome. They go where the tool comes through them, with what is distal to that.
let outerSlices = null; // slices of them, those nearest their origin first
function overlying() {
  if (!coag.parts.some((p) => p.shown && isOuter(p))) return [];
  outerSlices ||= coag.outer(isOuter);
  return outerSlices.filter((s) => s.part.shown && !coag.goneAt(s));
}
/** Cut those that a tool of radius r at `to` has come through on its way from the viewer. */
function comeThrough(drag, to, r) {
  const from = camera.position, way = vOver.copy(to).sub(from), len = way.length();
  way.multiplyScalar(1 / len);
  for (const s of overlying()) {
    const x = s.c[0] - from.x, y = s.c[1] - from.y, z = s.c[2] - from.z, t = x * way.x + y * way.y + z * way.z;
    if (t > 0 && t < len + r && x * x + y * y + z * z - t * t < (r + 0.4) ** 2 && !coag.goneAt(s)) severAt(drag, s.part, s.vertex);
  }
}
const vOver = new THREE.Vector3();
/** Those over the bone that a loop of screen points takes. */
function overLoop(pts) {
  const r = canvas.getBoundingClientRect(), out = [];
  for (const s of overlying()) {
    const q = vOver.fromArray(s.c).project(camera), x = r.left + (q.x + 1) / 2 * r.width, y = r.top + (1 - q.y) / 2 * r.height;
    let within = false;
    for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
      const [ax, ay] = pts[i], [bx, by] = pts[j];
      if ((ay > y) !== (by > y) && x < (bx - ax) * (y - ay) / (by - ay) + ax) within = !within;
    }
    const run = within && toolRunAt(x, y);
    if (run && vOver.fromArray(s.c).sub(raycaster.ray.origin).dot(raycaster.ray.direction) < run.tOut) out.push(s);
  }
  return out;
}

/** A vessel coagulated, as the log has it. */
const closedAs = ({ part, at, width, along, shown, sinus }) => ({
  name: part.name, id: part.id, kind: part.kind, group: part.group, at: at.map(Math.round), width: Math.round(width * 100) / 100, along: Math.round(along * 100) / 100, shown,
  ...(sinus === undefined ? {} : { sinus: Math.round(sinus) }), // mm to the superior sagittal sinus, for a bridging vein
});

function logStroke(drag, op, freed = 0) {
  const removed = op ? grid.removed(op) : {};
  const brain = drag.brainOp ? brainGrid.removed(drag.brainOp) : {};
  // A stroke that took nothing and touched nothing is not worth a line.
  if (!freed && !drag.blocked && !drag.contacts.size && !drag.closed?.length && !Object.keys(removed).length && !Object.keys(brain).length) return null;
  const contacts = [...drag.contacts]
    .map(([p, h]) => ({ name: p.name, kind: p.kind, group: p.group, depth: Math.round(h.depth * 10) / 10, samples: h.samples, shown: h.shown, ...(h.mm3 ? { mm3: Math.round(h.mm3 * 10) / 10 } : {}) }))
    .sort((a, b) => b.depth - a.depth);
  const e = { tool: drag.tool, advanced: state.advanced, ms: Math.round(performance.now() - drag.began) };
  if (drag.tool === 'burr') e.size = state.burrRadius * 2;
  if (drag.tool === 'aspirator') e.size = state.cusaRadius * 2;
  e.removed = removed;
  if (Object.keys(brain).length) e.brain = brain; // mm3 of brain taken, by part
  if (drag.brainFreed) e.brainFreed = drag.brainFreed;
  if (drag.brainPiece >= PIECE_MIN) e.brainPiece = drag.brainPiece; // mm3 of the largest piece that came away whole
  e.contacts = contacts;
  if (drag.closed?.length) e.coagulated = drag.closed.map(closedAs);
  if (drag.divided?.names.size) e.divided = [...drag.divided.names]; // gone with the dura they ran on
  if (drag.severed) e.severed = [...drag.severed.names];
  if (drag.torn) e.torn = Math.round(drag.torn * 10) / 10; // mm2 of dura opened
  if (freed) e.freed = freed;
  if (drag.blocked) e.blocked = true; // the craniotome met bone too thick for it
  return log.add('stroke', e);
}

// Where to look around the cursor for bone the ball would be up against: a ring just outside
// the ball and a few points inside it, as fractions of the burr radius.
const BURR_BITE = 0.9; // mm: the least depth of bone the ball takes at a touch (the bone grid is 0.8 mm)
const BURR_CLEAR = 0.7; // of the radius: bone no nearer than this to the middle of the ball lets it through a hole
const BURR_FEEL = [
  ...[0, 1, 2, 3, 4, 5].map((k) => [1.15 * Math.cos(k * Math.PI / 3 + 0.3), 1.15 * Math.sin(k * Math.PI / 3 + 0.3)]),
  ...[0, 1, 2].map((k) => [0.55 * Math.cos(k * Math.PI * 2 / 3), 0.55 * Math.sin(k * Math.PI * 2 / 3)]),
];

/**
 * The bone the burr may work on along the ray boneRunAt has just followed: not behind dura or
 * brain (see reachable). When no dura or brain is displayed there is nothing to stop a held
 * burr going on through to whatever is behind, so then it is also kept to the layer that was
 * nearest the viewer when the stroke began.
 */
function burrable(run) {
  if (!run || !reachable(run, Math.sqrt(clamp(3 / state.burrRadius, 1, 2.25)))) return null;
  if (barrierShown) return run;
  const near = boneRun(wasRemaining, run.hits);
  return near && run.tIn <= near.tOut - 0.05 ? run : null;
}

/**
 * Where the burr would cut with the cursor here: { t, c } (depth along the ray, ball centre),
 * or null. The burr stays at the depth it is working at: it goes deeper a little at a time and
 * follows a sloping surface, but never drops through a hole onto bone far behind. Over a hole
 * it works on the rim if the ball touches it. `drag` is the stroke in progress, if any.
 */
function burrTarget(clientX, clientY, drag) {
  const r = state.burrRadius;
  const raw = boneRunAt(clientX, clientY);
  const run = burrable(raw);
  const o = vRayO.copy(raycaster.ray.origin), d = vRayD.copy(raycaster.ray.direction);
  const started = !!drag && drag.depth !== null;
  const mmPerPx = (t) => 2 * t * Math.tan(rad(camera.fov) / 2) / canvas.getBoundingClientRect().height;
  let limit = Infinity;
  if (started) {
    const slid = Math.hypot(clientX - drag.at[0], clientY - drag.at[1]) * mmPerPx(drag.depth);
    limit = drag.depth + Math.max(r, 2) + 2.5 * slid;
  }
  let t = run && run.tIn <= limit ? run.tIn : -1;
  // On a surface the ball rides with half its radius sunk in, and never less than BURR_BITE:
  // a small burr that only grazed the surface would fall between the cells of the bone grid
  // and take nothing off.
  let sink = r - Math.max(0.5 * r, Math.min(r, BURR_BITE));
  // Nothing to cut straight ahead (a hole, bone behind dura, or bone past the working depth):
  // feel for bone around the cursor, so the ball works on a rim it is touching. With dura and
  // brain displayed that is the only time; bone you can see under the cursor, however deep in
  // a pit, is what gets cut. With none displayed, a new stroke over a hole also prefers the rim
  // to bone seen through the hole.
  let rim = false;
  const overHole = t < 0 || (!barrierShown && !started && run.tIn > firstSurface(run) + r);
  if (overHole) {
    const ref = started ? drag.depth : raw ? firstSurface(raw) : camera.position.distanceTo(controls.target);
    const px = r / mmPerPx(ref);
    let tRim = Infinity;
    for (const [fx, fy] of BURR_FEEL) {
      const side = burrable(boneRunAt(clientX + fx * px, clientY + fy * px));
      if (side && side.tIn <= limit && side.tIn < tRim) tRim = side.tIn;
    }
    if (tRim < (t < 0 ? Infinity : run.tIn - r)) { t = tRim; sink = -0.2 * r; rim = true; }
  }
  // Brain in view where the dura is open, nearer than any bone found: the burr goes into it. So it does
  // through a hole of its own size, as long as the ball is clear of the rim.
  let brain = false;
  const bt = resect ? brainTarget(clientX, clientY) : null;
  if (bt && bt.t <= limit && (t < 0 || bt.t < t - 0.1 || (rim && !rimmed(clientX, clientY, BURR_CLEAR * r / mmPerPx(bt.t), bt.t)))) { t = bt.t; sink = BRAIN_BURR_SINK * r; brain = true; }
  if (t < 0) return null;
  // Held still on a spot that did not get deeper last time: lean in a little more each tick.
  const push = started && drag.push && !brain ? drag.push : 0;
  return { t, brain, c: new THREE.Vector3().copy(d).multiplyScalar(t - sink + push).add(o) };
}

/** Whether bone nearer than tMax lies within px of a point of the screen. */
function rimmed(clientX, clientY, px, tMax) {
  for (let k = 0; k < 8; k++) {
    const run = burrable(boneRunAt(clientX + px * Math.cos(k * Math.PI / 4), clientY + px * Math.sin(k * Math.PI / 4)));
    if (run && run.tIn < tMax) return true;
  }
  return false;
}

/** Grind at the cursor. */
function burrAt(clientX, clientY) {
  const drag = toolDrag, r = state.burrRadius;
  duraGives(drag);
  let hit = burrTarget(clientX, clientY, drag);
  showBurrRing(hit && { tIn: hit.t });
  if (!hit) { drag.last = null; drag.push = 0; return; }
  // Making no headway (same spot, same depth as the last tick): push further in next time.
  const stalled = drag.depth !== null && Math.abs(hit.t - drag.depth) < 0.05
    && Math.hypot(clientX - drag.at[0], clientY - drag.at[1]) < 1.5;
  const push = stalled ? Math.min(drag.push + 0.3, r + 1) : 0;
  if (push !== drag.push) { drag.push = push; if (push) hit = burrTarget(clientX, clientY, drag) || hit; }
  drag.depth = hit.t;
  drag.at = [clientX, clientY];
  const c = hit.c;
  const last = drag.last;
  if (hooks.tool) hooks.tool('burr', r, c, null, !!last && last.distanceTo(c) < 4 * r);
  if (last) {
    const gap = last.distanceTo(c);
    if (gap < 4 * r) { // fill in between samples so a fast drag leaves a groove, not dots
      for (let k = 1, n = Math.floor(gap / (0.5 * r)); k < n; k++) {
        carve.sphere(renderer, vRun.lerpVectors(last, c, k / n), r);
        touch(drag, vRun, r, vRayD);
        comeThrough(drag, vRun, r);
        takeBrain(drag, vRun, r, vRayD);
      }
    }
  }
  carve.sphere(renderer, c, r);
  touch(drag, c, r, vRayD);
  comeThrough(drag, c, r);
  if (takeBrain(drag, c, r, vRayD) || drag.tookBrain) syncResect();
  drag.last = c;
  if (!carveClear.visible) syncCarve();
  else invalidateShadows();
  requestRender();
}

function drawLasso() {
  const r = stage.getBoundingClientRect();
  lassoPath.setAttribute('d', toolDrag.pts.map(([x, y], i) => `${i ? 'L' : 'M'}${(x - r.left).toFixed(1)} ${(y - r.top).toFixed(1)}`).join(' ') + ' Z');
}

const CRANIOTOME_DEPTH = 10; // mm of bone, along the line of sight
const FOOT = 1;              // mm: half the thickness of the footplate that runs under the bone ahead of the blade
const FOOT_BACK = 4;         // mm back from it that is sure to be in the bone or outside it

/** Remove the bone under a loop of screen points [clientX, clientY]. Returns true if any went. */
function craniotomy(pts, drag = { tool: 'craniotome', began: performance.now(), contacts: new Map() }) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const [x, y] of pts) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); }
  if (pts.length < 6 || x1 - x0 < 8 || y1 - y0 < 8) return false; // a click or a scribble, not a loop
  // Where the footplate runs: under the bone along the line, wherever the cut goes right through.
  const feet = [];
  for (let i = 0, stride = Math.max(1, Math.floor(pts.length / 60)); i < pts.length; i += stride) {
    const run = toolRunAt(pts[i][0], pts[i][1]);
    if (!run || run.tOut - run.tIn > CRANIOTOME_DEPTH - 2) continue;
    const dir = raycaster.ray.direction.clone();
    feet.push([new THREE.Vector3().copy(dir).multiplyScalar(run.tOut + FOOT).add(raycaster.ray.origin), dir]);
  }
  const r = canvas.getBoundingClientRect();
  camera.updateMatrixWorld();
  const ty = Math.tan(rad(camera.fov) / 2), tx = ty * camera.aspect;
  const ox = panOffset.x * r.height, oy = panOffset.y * r.height;
  const loop = pts.map(([x, y]) => [(((x - r.left - ox) / r.width) * 2 - 1) * tx, (-((y - r.top - oy) / r.height) * 2 + 1) * ty]);
  const forward = camera.getWorldDirection(new THREE.Vector3());
  vRayO.setFromMatrixPosition(camera.matrixWorld);
  const depthAt = (a, b) => {
    vRayD.set(a, b, -1).applyMatrix4(camera.matrixWorld).sub(vRayO).normalize();
    raycaster.set(vRayO, vRayD);
    const run = boneRun();
    if (!run || !reachable(run)) return null; // nothing, or only bone behind dura or brain
    const cos = vRayD.dot(forward);
    // The craniotome only gets through so much bone. Where the bone is thicker (the sphenoid
    // wing under a pterional flap), the cut stops that deep and the flap comes away along a
    // floor at that depth, leaving the deep part in place. prism() takes 2 mm past this.
    const tOut = Math.min(run.tOut, run.tIn + CRANIOTOME_DEPTH - 2);
    return [run.tIn * cos, tOut * cos];
  };
  const over = overLoop(pts);
  carve.begin();
  carve.prism(renderer, camera, loop, depthAt);
  const freed = liftLoose();
  const op = carve.end();
  if (op) for (const [at, dir] of feet) touch(drag, at, FOOT, dir, true);
  if (op) for (const s of over) if (!coag.goneAt(s)) severAt(drag, s.part, s.vertex);
  pushCarveUndo(op, op && logStroke(drag, op, freed), null, null, null, drag.divided);
  syncCarve();
  return !!op;
}

// ---- advanced mode: the craniotome goes in through a hole and cuts a line
//
// In the simple mode above a loop is drawn and the bone inside it goes, wherever the loop is.
// Here the craniotome behaves more like the real one. It is a side cutter with a footplate that
// has to get under the bone, so a cut can only start where the bone has an edge to come at: a
// burr hole, an earlier cut, or an edge the skull has of its own (the rim of the foramen magnum
// for a posterior fossa craniectomy). Each stroke removes only the line the blade has travelled. The flap comes
// away when the cuts and holes between them have separated it from the rest of the skull all
// the way round and all the way through (see freePieces in bonegrid.js), not before. The blade
// is CRANIOTOME_DEPTH long: bone thicker than that along the line of sight stops it dead, as it
// stops the real one, and the burr has to take that stretch down or through.

const KERF = 2.4;       // mm: width of the cut
const KERF_PAST = 1.5;  // mm cut beyond the inner surface, so nothing is left holding at the bottom
const KERF_STEP = 1.2;  // mm between the points of a stroke where the bone's depth is measured
const ENTRY_FEEL = 2.5; // mm: how near an opening a stroke may start and still count as starting in it
const ENTRY_WIDE = 6;   // mm: the least width of opening the footplate will go into
const ENTRY_LONG = 8;   // mm: and the least length, so a burr hole is at least 6 by 8 mm
const TIP_HOLD = 2200;  // ms a label saying why a cut could not start stays up
let tipHold = 0;        // until when, on the performance.now() clock
const FLAP_MIN = 1000;  // mm3: bone coming loose that counts as a flap rather than a chip
const LIFT_MIN = 500;   // mm3: a piece that comes away counts as lifted rather than drilled (see LIFTED in carve.js)
const ENTRY_RING = [0, 1, 2, 3, 4, 5, 6, 7].map((k) => [Math.cos(k * Math.PI / 4), Math.sin(k * Math.PI / 4)]);
const vKerfA = new THREE.Vector3(), vKerfB = new THREE.Vector3();
const mmPerPixel = (t) => 2 * t * Math.tan(rad(camera.fov) / 2) / canvas.clientHeight;
const notClipped = (p) => !(state.section.on && clipPlane.distanceToPoint(p) < 0);

/** True where the bone that was under this point has been cut right through. */
function throughAt(clientX, clientY) {
  const r = canvas.getBoundingClientRect();
  ndc.set(((clientX - r.left) / r.width) * 2 - 1, -((clientY - r.top) / r.height) * 2 + 1);
  raycaster.setFromCamera(ndc, camera);
  const was = boneRun(notClipped); // the bone as it was before any cutting
  if (!was) return false;
  const now = boneRun(isRemaining, was.hits);
  return !now || now.tIn > was.tOut - 0.2;
}

const ENTRY_GAP = 0.5;   // mm clear behind a piece of bone before the space beside it counts as open
const ENTRY_SLOPE = 6;   // mm the bone's surface may fall away over ENTRY_FEEL and still be faced, not seen edge-on
const ENTRY_FACED = 0.35; // least cosine between the line of sight and the bone's surface for it to count as faced
const vFace = new THREE.Vector3();

/**
 * What the blade would find under a point of the screen: `open`, the depth at which bone still
 * standing begins there (Infinity if none), and `run`, that bone if the blade could be put to
 * it, else null: it has to be in reach, at the surface, and seen more or less face-on rather
 * than grazed where a rounded surface turns away.
 */
function bladeAt(clientX, clientY) {
  const raw = boneRunAt(clientX, clientY);
  if (!raw) return { open: Infinity, run: null };
  let ok = reachable(raw) && raw.tIn <= firstSurface(raw) + CRANIOTOME_DEPTH;
  if (ok && raw.face && raw.face.face) {
    vFace.copy(raw.face.face.normal).transformDirection(raw.face.object.matrixWorld);
    ok = Math.abs(vFace.dot(raycaster.ray.direction)) >= ENTRY_FACED;
  }
  return { open: raw.tIn, run: ok ? raw : null };
}

/**
 * Where the craniotome can go in for a stroke starting here, or null: a point with bone on one
 * side and, beside it, nothing standing at that depth. That is a burr hole or a cut that has
 * gone right through, and equally an edge the bone has of its own. The bone has to carry on
 * away from the edge at much the same depth: the outline of a rounded surface seen from the
 * side is not an edge. Returned are `at`, the open point (the cursor may be on it or on the bone
 * just beside it), `depth`, half-way through the bone beside it, and `toBone`, the way from the
 * open point to that bone on the screen.
 */
function entryNear(clientX, clientY) {
  const here = bladeAt(clientX, clientY);
  const px = ENTRY_FEEL / mmPerPixel(here.open < Infinity ? here.open : camera.position.distanceTo(controls.target));
  const carriesOn = (run, x, y) => {
    const on = bladeAt(x, y).run;
    return !!on && Math.abs(on.tIn - run.tIn) <= ENTRY_SLOPE;
  };
  for (const [fx, fy] of ENTRY_RING) {
    const dx = fx * px, dy = fy * px;
    const side = bladeAt(clientX + dx, clientY + dy);
    // The cursor is over the opening and the bone is beside it ...
    if (side.run && here.open > side.run.tOut + ENTRY_GAP && carriesOn(side.run, clientX + 2 * dx, clientY + 2 * dy)) {
      return { at: [clientX, clientY], depth: (side.run.tIn + side.run.tOut) / 2, toBone: [fx, fy] };
    }
    // ... or the cursor is on the bone and the opening is beside it.
    if (here.run && side.open > here.run.tOut + ENTRY_GAP && carriesOn(here.run, clientX - dx, clientY - dy)) {
      return { at: [clientX + dx, clientY + dy], depth: (here.run.tIn + here.run.tOut) / 2, toBone: [-fx, -fy] };
    }
  }
  return null;
}

const vRoomA = new THREE.Vector3(), vRoomB = new THREE.Vector3(), vRoomAxis = new THREE.Vector3();
/**
 * Whether the opening found by entryNear will take the craniotome's footplate: a burr hole has
 * to be ENTRY_WIDE across and ENTRY_LONG long. A cut that runs from such a hole will do, and so will a bone flap's
 * bed or the open side of a natural edge; a hole or a groove made with a small burr will not.
 * It is measured in the bone itself (BoneGrid.room), so it does not change with the view.
 */
function entryRoom(entry) {
  const r = canvas.getBoundingClientRect();
  const along = (x, y, out) => {
    ndc.set(((x - r.left) / r.width) * 2 - 1, -((y - r.top) / r.height) * 2 + 1);
    raycaster.setFromCamera(ndc, camera);
    return out.copy(raycaster.ray.direction).multiplyScalar(entry.depth).add(raycaster.ray.origin);
  };
  const px = 1 / mmPerPixel(entry.depth);
  const p = along(entry.at[0], entry.at[1], vRoomA);
  const away = along(entry.at[0] + entry.toBone[0] * px, entry.at[1] + entry.toBone[1] * px, vRoomB).sub(p).negate();
  vRoomAxis.copy(raycaster.ray.direction);
  return grid.room(p, away, ENTRY_WIDE, ENTRY_LONG, vRoomAxis);
}

const vNarrow = new THREE.Vector3(), NO_WAY = new THREE.Vector3();
/**
 * True if this point of the screen is in or just beside a hole or a cut that is too narrow for
 * the craniotome. It words the refusal of a stroke pressed where entryNear found nothing to
 * start from: dead centre in a small burr hole, say, as against on untouched bone.
 */
function narrowNear(clientX, clientY) {
  const r = canvas.getBoundingClientRect();
  let px = 0;
  for (const [fx, fy] of [[0, 0], ...ENTRY_RING]) {
    ndc.set(((clientX + fx * px - r.left) / r.width) * 2 - 1, -((clientY + fy * px - r.top) / r.height) * 2 + 1);
    raycaster.setFromCamera(ndc, camera);
    const was = boneRun(notClipped); // the bone as it was before any cutting
    if (!px) px = ENTRY_FEEL / mmPerPixel(was ? was.tIn : camera.position.distanceTo(controls.target));
    if (!was) continue;
    const t = was.tIn + Math.min(was.tOut - was.tIn, CRANIOTOME_DEPTH) / 2;
    vNarrow.copy(raycaster.ray.direction).multiplyScalar(t).add(raycaster.ray.origin);
    if (carve.removedAt(vNarrow)) return !grid.room(vNarrow, NO_WAY, ENTRY_WIDE, ENTRY_LONG, raycaster.ray.direction);
  }
  return false;
}

/** Say that an opening is too narrow for the craniotome, and note it once in a stroke. */
function refuseNarrow(clientX, clientY) {
  if (!toolDrag.refused) log.add('refused', { tool: 'craniotome', reason: 'opening smaller than 6 by 8 mm' });
  toolDrag.refused = true;
  showTip('The burr hole is too small for the craniotome', clientX, clientY);
}

/**
 * Start cutting at an opening found by entryNear, and go on to this point of the screen. The
 * cut begins in the opening even if the cursor is on the bone just beside it.
 */
function kerfBegin(entry, clientX, clientY) {
  carve.begin();
  toolDrag.cutting = true;
  toolDrag.began = performance.now();
  toolDrag.pts = [entry.at];
  kerfTo(clientX, clientY);
}

/**
 * Carry on a stroke that was started on dura or brain and has not cut anything yet. It does
 * nothing there; at the first edge it is dragged to that the footplate will go under, it cuts.
 */
function kerfSeek(clientX, clientY) {
  const drag = toolDrag;
  if (performance.now() >= tipHold) tooltip.hidden = true;
  const [lx, ly] = drag.pts[0];
  const step = 0.8 * ENTRY_FEEL / mmPerPixel(camera.position.distanceTo(controls.target));
  const n = Math.ceil(Math.hypot(clientX - lx, clientY - ly) / Math.max(1, step));
  for (let k = 1; k <= n; k++) {
    const x = lx + (clientX - lx) * k / n, y = ly + (clientY - ly) * k / n;
    const entry = entryNear(x, y);
    if (!entry) continue;
    if (entryRoom(entry)) {
      kerfBegin(entry, x, y);
      kerfTo(clientX, clientY);
      return;
    }
    refuseNarrow(x, y);
  }
  drag.pts = [[clientX, clientY]];
}

/** Carry an advanced-mode cut on to this point of the screen. */
function kerfTo(clientX, clientY) {
  const drag = toolDrag;
  const [lx, ly] = drag.pts[drag.pts.length - 1];
  const px = Math.hypot(clientX - lx, clientY - ly);
  if (px < 1 || drag.lifted) return;
  const depth = drag.depth || camera.position.distanceTo(controls.target);
  const n = Math.ceil(px / clamp(KERF_STEP / mmPerPixel(depth), 1, 24));
  // The blade follows the cursor a step at a time and stays where the bone stops it; from there
  // it will still go wherever the bone is thin enough, so each move starts from the blade.
  let k = 1;
  while (k <= n && !drag.lifted && kerfAt(lx + (clientX - lx) * k / n, ly + (clientY - ly) * k / n)) k++;
  const stuck = k <= n && !drag.lifted;
  if (k > 1) drag.pts.push([lx + (clientX - lx) * (k - 1) / n, ly + (clientY - ly) * (k - 1) / n]);
  if (stuck) {
    drag.blocked = true;
    placeTooltip('Too thick for the craniotome: use the burr here', clientX, clientY);
  } else tooltip.hidden = true;
}

/**
 * Cut through the bone under one point of an advanced-mode stroke. False if the bone there is
 * too thick for the blade, which then stays where it was.
 */
function kerfAt(clientX, clientY) {
  const drag = toolDrag;
  const raw = boneRunAt(clientX, clientY);
  // Only the bone the footplate is under: not bone behind dura or brain, and not bone seen
  // deep in a hole.
  const run = raw && reachable(raw) && raw.tIn <= firstSurface(raw) + CRANIOTOME_DEPTH ? raw : null;
  if (!run) {
    // Over an opening, or off the edge of the bone, the blade runs free.
    drag.last = null;
    return true;
  }
  if (run.tOut - run.tIn > CRANIOTOME_DEPTH) return false;
  const o = raycaster.ray.origin, d = raycaster.ray.direction;
  const a = new THREE.Vector3().copy(d).multiplyScalar(run.tIn - 1).add(o);
  const b = new THREE.Vector3().copy(d).multiplyScalar(run.tOut + KERF_PAST).add(o);
  const last = drag.last, on = !!last && last.a.distanceTo(a) < 4 && last.b.distanceTo(b) < 8;
  if (hooks.tool) hooks.tool('craniotome', KERF / 2, a, b, on);
  if (on) {
    // Fill in between the two measured points, so the cut is a slot and not a row of holes.
    const n = Math.max(1, Math.ceil(Math.max(last.a.distanceTo(a), last.b.distanceTo(b)) / (0.4 * KERF)));
    for (let k = 1; k <= n; k++) {
      carve.capsule(renderer, vKerfA.lerpVectors(last.a, a, k / n), vKerfB.lerpVectors(last.b, b, k / n), KERF / 2);
      comeThrough(drag, vKerfB, KERF / 2);
    }
  } else {
    carve.capsule(renderer, a, b, KERF / 2);
    comeThrough(drag, b, KERF / 2);
  }
  touch(drag, vKerfA.copy(d).multiplyScalar(run.tOut + FOOT).add(o), FOOT, d, true);
  drag.last = { a, b };
  drag.depth = run.tIn;
  if (!carveClear.visible) syncCarve();
  else invalidateShadows();
  requestRender();
  return true;
}

// ---------------------------------------------------------------- brain: what the burr and aspirator reach
//
// Brain can be taken once the dura over it is open: the burr takes it fast, as it takes whatever
// it is put into, and the ultrasonic aspirator takes it a little at a time. What has been taken is
// kept in `resect`, a third volume on the same grid. A piece of brain cut free all round comes
// away, as a loose piece of bone does (BrainGrid.freePieces).

const BRAIN_BURR_SINK = 0.25; // of the radius: how far in front of the brain's surface the burr's centre rides (so it sinks in by 0.75 r a touch)
const CUSA_BITE = 0.3;        // mm of brain the aspirator takes at a touch
const CUSA_EVERY = 70;        // ms: the least time between two touches, so it goes no faster than CUSA_BITE / CUSA_EVERY
const CUSA_SIZES = [1, 1.5, 2, 3]; // mm: the tip's radius

const presentBrain = (p) => notClipped(p) && !(resect.active && resect.sample(p.x, p.y, p.z) > 0.5);

/** Crossings of the raycaster's ray with displayed brain, sorted. */
function brainRayHits() {
  const o = raycaster.ray.origin, d = raycaster.ray.direction, hits = [];
  for (const p of parts) {
    if (p.kind !== 'brain' || !p.shown) continue;
    const sph = p.mesh.geometry.boundingSphere;
    const along = vBar.copy(sph.center).sub(o).dot(d);
    if (along + sph.radius < 0 || vBar.lengthSq() - along * along > sph.radius * sph.radius) continue;
    bvhOf(p).anyHit(o.x, o.y, o.z, d.x, d.y, d.z, Infinity, (t) => { hits.push({ t, part: p }); return false; });
  }
  return hits.sort((a, b) => a.t - b.t);
}

/** The first brain still there along the raycaster's ray: { t, point }, or null. */
function brainRun() {
  const hits = brainRayHits(), o = raycaster.ray.origin, d = raycaster.ray.direction;
  const at = (t) => vRun.copy(d).multiplyScalar(t).add(o);
  const inside = new Set();
  for (let i = 0; i < hits.length; i++) {
    const h = hits[i], entering = !inside.has(h.part);
    if (entering) inside.add(h.part); else inside.delete(h.part);
    if (entering && presentBrain(at(h.t + 0.05))) return { t: h.t, point: at(h.t).clone() };
    if (inside.size && i + 1 < hits.length) {
      for (let t = h.t + 0.2; t < hits[i + 1].t; t += 0.4) if (presentBrain(at(t))) return { t, point: at(t).clone() };
    }
  }
  return null;
}

/**
 * Brain the burr or aspirator may work on under a point of the screen: in view, with no bone left
 * in front of it and no dura that is still whole. { t, run } or null; `run` is the bone the same ray
 * meets, if any.
 */
function brainTarget(clientX, clientY) {
  const r = canvas.getBoundingClientRect();
  ndc.set(((clientX - r.left) / r.width) * 2 - 1, -((clientY - r.top) / r.height) * 2 + 1);
  raycaster.setFromCamera(ndc, camera);
  if (!state.layers.brain) return null;
  const hit = brainRun();
  if (!hit) return null;
  const bone = state.layers.bone ? boneRun() : null;
  if (bone && bone.tIn < hit.t - 0.3) return null;           // bone in front
  if (!softParts) softParts = parts.filter(isSoft);
  if (crosses(duraHere(), hit.t - 0.2)) return null;          // dura that has not been opened
  return { t: hit.t, point: hit.point };
}

/**
 * Whether a ball at c reaches brain through dura that is open: from its near side to its centre
 * nothing whole is in the way, and either the centre is in the brain's own space or the way from it
 * to the brain nearest by is open too.
 */
function brainOpenTo(c, r, dir) {
  if (!softParts) softParts = parts.filter(isSoft);
  const dura = duraHere();
  if (covered(dura, vPole.copy(dir).multiplyScalar(-r).add(c), c.x, c.y, c.z)) return false;
  const v = resect, x = Math.floor((c.x - v.min.x) / VOXEL), y = Math.floor((c.y - v.min.y) / VOXEL), z = Math.floor((c.z - v.min.z) / VOXEL);
  if (x > 0 && y > 0 && z > 0 && x < v.nx - 1 && y < v.ny - 1 && z < v.nz - 1 && brainGrid.partAt(x + y * v.nx + z * v.nx * v.ny)) return true;
  for (const p of brainGrid.parts) {
    const s = p.mesh.geometry.boundingSphere, reach = s.radius + r;
    if (s.center.distanceToSquared(c) > reach * reach) continue;
    if (bvhOf(p).nearest(c.x, c.y, c.z, r) < r && !covered(dura, c, ...p.bvh.at)) return true;
  }
  return false;
}

/**
 * Take the brain within r of c, if the dura lets the tool at it. The burr is charged for it by the
 * depth it went in (a cap of the ball holding that much brain); the aspirator is not.
 */
function takeBrain(drag, c, r, dir) {
  if (!brainOpenTo(c, r, dir)) return false;
  // Cut whatever the ball is in, even a bite thinner than a cell: the volume ramps across its cells.
  // The aspirator leaves what is on the other side of pia that is whole.
  const barred = drag.tool === 'aspirator' ? piaBars(c, r, dir) : null;
  const counts = brainGrid.inBall(c, r, barred);
  resect.sphere(renderer, c, r, barred);
  if (!bony() && (drag.tool === 'burr' || !piaParts().length)) {
    pial.sphere(renderer, c, r);
    piaOpened(drag, { x: c.x, y: c.y, z: c.z, r });
  }
  drag.tookBrain = true;
  if (drag.tool === 'aspirator') {
    // Brain is what it is for; only the brainstem and what lies deep in the hemisphere are noted.
    for (const [p, n] of counts) {
      if (!isDeep(p) && (!isStem(p) || n < 2)) continue;
      noteBrain(drag, p, n, capHeight(n * VOXEL ** 3, r));
    }
    if (hooks.contact && drag.contacts.size) hooks.contact(drag);
  }
  if (drag.tool === 'burr') {
    for (const [p, n] of counts) {
      const depth = capHeight(n * VOXEL ** 3, r);
      let hit = drag.contacts.get(p);
      if (!hit) drag.contacts.set(p, hit = { depth: 0, samples: 0, shown: false });
      hit.depth = Math.max(hit.depth, depth);
      hit.samples++;
      hit.shown = hit.shown || p.shown;
    }
    if (hooks.contact) hooks.contact(drag);
  }
  return true;
}

const isStem = (p) => p.group === 'Brainstem' || p.group === 'Spinal cord';
/** The deep nuclei and the internal capsule. */
const isDeep = (p) => p.kind === 'brain' && !isStem(p) && (p.matKey === 'nucleus' || /internal capsule/i.test(p.name));
/** Note `n` cells of a part of the brain against the aspirator's stroke. */
function noteBrain(drag, p, n, depth) {
  const hit = drag.contacts.get(p) || { depth: 0, samples: 0, shown: false, mm3: 0 };
  drag.contacts.set(p, { depth: Math.max(hit.depth, depth), samples: hit.samples + 1, shown: hit.shown || p.shown, mm3: (hit.mm3 || 0) + n * VOXEL ** 3 });
}

/** How deep a ball of radius r has to sink into a flat surface to hold this volume (a spherical cap), mm. */
function capHeight(vol, r) {
  if (vol >= 4 / 3 * Math.PI * r ** 3) return 2 * r;
  let lo = 0, hi = 2 * r;
  for (let k = 0; k < 24; k++) {
    const h = (lo + hi) / 2;
    if (Math.PI * h * h * (3 * r - h) / 3 < vol) lo = h; else hi = h;
  }
  return (lo + hi) / 2;
}

const PIECE_MIN = 1000; // mm3: brain that comes away in a piece at least this large is marked as such (LIFTED in carve.js)
/**
 * Take away brain the stroke in progress has cut loose from the rest. What comes away in a large piece takes its pia with it,
 * and the vessels that run nowhere but on it; a crumb takes only pia that was cut off all round. Returns its volume, mm3.
 */
function liftLooseBrain(drag) {
  if (!resect.op || !resect.op.box) return 0;
  let freed = 0;
  const lift = (piece, whole = piece.volume >= PIECE_MIN) => {
    if (drag.tool === 'aspirator') for (const [p, n] of piece.parts) if (isDeep(p) || isStem(p)) noteBrain(drag, p, n, 1);
    resect.removeCells(renderer, piece.cells, piece.box, whole);
    // Crumbs come off the pia they lie on, and it stays: to go through it, the tip has to be held on it.
    const film = bony() ? [] : whole ? piece.cells : bornePia(brainGrid, pial, piece, isGyrus);
    if (film.length) {
      pial.removeCells(renderer, film, piece.box);
      piaOpened(drag, { cells: film, box: piece.box });
    }
    if (whole) carryOff(drag, piece);
    return piece.volume;
  };
  const come = (piece) => {
    drag.brainPiece = Math.max(drag.brainPiece || 0, piece.volume);
    freed += lift(piece);
  };
  for (const piece of brainGrid.freePieces(resect.op)) come(piece);
  for (const piece of brainGrid.freePieces(resect.op, PIECE_MIN)) come(piece); // and what hangs by a shred
  const scraps = brainGrid.scraps(); // many crumbs together, never a piece, however much they come to
  if (scraps) freed += lift(scraps, false);
  return freed;
}

/** The vessels that lie on a piece of brain that came away, with all that is distal to them, go with it. */
function carryOff(drag, piece) {
  const { x0, y0, z0, x1, y1, z1 } = piece.box, w = x1 - x0 + 1, h = y1 - y0 + 1, on = new Uint8Array(w * h * (z1 - z0 + 1));
  const { nx, ny, min } = resect, sl = nx * ny;
  for (const i of piece.cells) on[(i % nx) - x0 + ((((i / nx) | 0) % ny) - y0) * w + (((i / sl) | 0) - z0) * w * h] = 1;
  const at = (x, y, z) => {
    const i = Math.floor((x - min.x) / VOXEL) - x0, j = Math.floor((y - min.y) / VOXEL) - y0, k = Math.floor((z - min.z) / VOXEL) - z0;
    return i >= 0 && j >= 0 && k >= 0 && i < w && j < h && k <= z1 - z0 && on[i + j * w + k * w * h];
  };
  const did = coag.goWith(([x, y, z]) => at(x, y, z) || at(x - 1, y, z) || at(x + 1, y, z) || at(x, y - 1, z) || at(x, y + 1, z) || at(x, y, z - 1) || at(x, y, z + 1));
  if (!did) return;
  drag.divided ||= { marks: [], ids: [], names: new Set() };
  drag.divided.marks.push(...did.marks);
  for (const id of did.ids) drag.divided.ids.push(id);
  (drag.carried ||= []).push(...did.marks);
  vesselsWent(did.parts);
}

// ---- the edge of an opening in the pia, smoothed once it has been made (pia.js)
//
// Only what opens the pia asks for this. Taking brain from under it does not: bare pia stands until the tip has been held on it.

const TIDY_EVERY = 250; // ms, while pia is being opened from the surface
/** The stroke has opened pia in this ball, or (`f.cells`) in these cells. */
const piaOpened = (drag, f) => (drag.opened ||= []).push(f);
/** Smooth the edges of what the stroke has opened since the last time. Returns the number of cells that took. */
function tidyOpened(drag) {
  const fresh = drag.opened;
  drag.opened = null;
  return fresh && !bony() && piaParts().length ? tidyPia(renderer, brainGrid, pial, fresh, isGyrus) : 0;
}
/** The same, if it is time again. */
function tidySoon(drag, now) {
  if (!drag.opened || now - (drag.tidied || drag.began) < TIDY_EVERY) return;
  tidyOpened(drag);
  drag.tidied = performance.now(); // from when it is done, so that it never takes up most of the time
}

const vCusa = new THREE.Vector3();
/** Whether t is out of an aspirator's reach: like the burr it stays at the depth it is working at, and does not drop through into a hole. */
function beyond(drag, clientX, clientY, t) {
  if (!drag || drag.depth === null) return false;
  const slid = Math.hypot(clientX - drag.at[0], clientY - drag.at[1]) * mmPerPixel(drag.depth);
  return t > drag.depth + Math.max(state.cusaRadius, 2) + 2.5 * slid;
}
/** Where the aspirator would work with the cursor here: { t, c } or null. */
function cusaTarget(clientX, clientY, drag) {
  const r = state.cusaRadius;
  const hit = brainTarget(clientX, clientY);
  if (!hit) return null;
  if (beyond(drag, clientX, clientY, hit.t)) return null;
  const dir = raycaster.ray.direction.clone();
  return { t: hit.t, p: hit.point, dir, c: dir.clone().multiplyScalar(hit.t + CUSA_BITE - r).add(raycaster.ray.origin) };
}

// A vessel stops the aspirator: nothing is taken through it until it has been coagulated. The aspirator is gentle
// on it, too. Only held on one spot of it for a second does it tear it, whatever its width. Then the vessel goes
// from there on, as if the burr had been through it, and it counts as harm. A vessel behind what the tip rests on,
// or far below where it is working, is not under it, though it can be seen past the edge of that: the pituitary
// protects the sinuses behind it.
const LEAN_MS = 1000;   // held on a vessel until it tears
const LEAN_SPOT = 1.5;  // mm along it that count as the same spot, however wide the tip: a tip that moves on is not held
const LEAN_BEHIND = 0.3; // mm a vessel beside the middle of the tip may lie deeper than what the middle is on
const LEAN_DEEP = 1;    // mm the tip is in it then, at most
const LEAN_CORE = 0.35; // of the tip's radius: a vessel this near the middle of the tip is under it
const LEAN_FEEL = [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1]];

/**
 * The vessel under the aspirator's tip, nearest the viewer first, if it is not under whole dura: as vesselAt, or null.
 * `t` is about how far off the tip is. `rest` is set to how far off what the middle of the tip is on is.
 */
function vesselUnder(clientX, clientY, r, t) {
  const px = LEAN_CORE * r / mmPerPixel(t);
  let best = null, rest = Infinity;
  for (const [x, y] of LEAN_FEEL) {
    const hit = { t: Infinity }, at = vesselAt(clientX + px * x, clientY + px * y, hit);
    if (!x && !y) rest = hit.t;
    // A sinus shows through the dura over it, but the tip is on the dura.
    if (at && (!best || at.t < best.t) && !(unshielded(at.part) && crosses(duraHere(), at.t + 0.2))) best = at;
  }
  if (best) best.rest = rest;
  return best;
}
/** Whether the tip touches a vessel that vesselUnder found, rather than having it somewhere behind. */
function touchesVessel(drag, clientX, clientY, vessel) {
  if (vessel.t > vessel.rest + LEAN_BEHIND) return false;
  if (drag.depth === null) return true;
  // Nearer to where it works than brain has to be (beyond): it does not go down to a vessel by being moved about over a hole.
  const slid = Math.hypot(clientX - drag.at[0], clientY - drag.at[1]) * mmPerPixel(drag.depth);
  return vessel.t <= drag.depth + Math.max(state.cusaRadius, 2) + slid;
}

/** How far off choroid plexus is under a point of the screen, or Infinity. The aspirator does not take it, or go through it, however long it is held. */
function plexusUnder(clientX, clientY) {
  const r = canvas.getBoundingClientRect();
  ndc.set(((clientX - r.left) / r.width) * 2 - 1, -((clientY - r.top) / r.height) * 2 + 1);
  raycaster.setFromCamera(ndc, camera);
  const o = raycaster.ray.origin, d = raycaster.ray.direction;
  let best = Infinity;
  for (const p of parts) {
    if (p.matKey !== 'plexus' || !p.shown) continue;
    bvhOf(p).anyHit(o.x, o.y, o.z, d.x, d.y, d.z, Infinity, (t) => {
      if (t < best && notClipped(vBar.copy(d).multiplyScalar(t).add(o))) best = t;
      return false;
    });
  }
  return best;
}

/** The aspirator is on this vessel, or (null) on none: tear it once it has been there too long. */
function leanOn(drag, hit, r, now) {
  const was = drag.lean;
  if (!hit) { drag.lean = null; return; }
  const { part, point, tri } = hit;
  if (!was || was.part !== part || was.at.distanceTo(point) > LEAN_SPOT) {
    coag.ready();
    const vertex = coag.vertexAt(part, tri, point), width = vertex < 0 ? 1 : coag.widthAt(part, vertex);
    drag.lean = { part, at: point, since: now, width };
    return;
  }
  if (now - was.since < LEAN_MS) return;
  drag.lean = null;
  const h = drag.contacts.get(part) || { depth: 0, samples: 0, shown: false };
  drag.contacts.set(part, { depth: Math.max(h.depth, Math.min(LEAN_DEEP, r, was.width)), samples: h.samples + 1, shown: true });
  if (!isSinus(part)) sever(drag, part, tri, point);
  if (hooks.contact) hooks.contact(drag);
}

// The pia stops the aspirator too, but only from within, on the side that looks at brain (drawn red): a gyrus can be
// emptied and its pia left standing, with the vessels and the next gyrus behind it. Held on one spot of it for half
// a second, the aspirator goes through, as wide as its tip. From the surface it goes through at once.
const PIA_MS = 500;    // held on the pia from within until it opens
const PIA_SNUG = 0.6;  // mm the thinned film may lie under the untouched surface of the brain

const piaParts = () => parts.filter((p) => p.kind === 'pia' && p.shown);

/** Whether a ray along (dx, dy, dz) meets this triangle of the pia from within: on a face that looks at brain, from its front. */
function fromWithin(part, tri, dx, dy, dz) {
  const g = part.mesh.geometry, inner = g.attributes.inner.array, idx = g.index.array;
  if (!(inner[idx[3 * tri]] && inner[idx[3 * tri + 1]] && inner[idx[3 * tri + 2]])) return false;
  const n = triNormalOf(part.mesh, tri);
  return n.x * dx + n.y * dy + n.z * dz < 0;
}

/** The part of the brain a point is in, whether it is still there or not, or null. */
function brainPartAt(px, py, pz) {
  const v = resect, x = Math.floor((px - v.min.x) / VOXEL), y = Math.floor((py - v.min.y) / VOXEL), z = Math.floor((pz - v.min.z) / VOXEL);
  if (x < 1 || y < 1 || z < 1 || x > v.nx - 2 || y > v.ny - 2 || z > v.nz - 2) return null;
  return brainGrid.partAt(x + y * v.nx + z * v.nx * v.ny);
}
/** A gyrus of a hemisphere: where two of them meet there is pia (tools/build_pia.py). */
const isGyrus = (p) => !!p && p.matKey === 'grey' && !!p.skin && /lobe/.test(p.group);

/** The part of the brain that a face of the pia, met at q, holds to. Null if there is none. */
function piaOn(part, tri, q) {
  const g = part.mesh.geometry, n = triNormalOf(part.mesh, tri);
  const k = g.attributes.inner.array[g.index.array[3 * tri]] ? 0.6 : -0.6 - 0.35; // from its other side, through it
  return brainPartAt(q.x + k * n.x, q.y + k * n.y, q.z + k * n.z);
}

/** Whether a point on this triangle of the brain, whose brain has been taken, is still there as pia (injectResect draws it so). */
function skinAt(part, tri, q) {
  if (!part.skin || bony() || pial.removedAt(q)) return false;
  const idx = part.mesh.geometry.index.array, s = part.skin;
  return s[idx[3 * tri]] + s[idx[3 * tri + 1]] + s[idx[3 * tri + 2]] > 3 * 191;
}

/** The first pia still whole along the raycaster's ray, nearer than tMax: { part, t, point, within, on } or null. `on`: see piaOn. Pia on a gyrus that is hidden is passed over. `bared`: only where brain on one side of it is gone. */
function piaRun(tMax, bared = false) {
  const o = raycaster.ray.origin, d = raycaster.ray.direction;
  let best = null, limit = tMax;
  for (const part of parts) {
    if (part.kind !== 'pia' || !part.mesh.visible || sphereNearDist(part) < 0) continue;
    bvhOf(part).anyHit(o.x, o.y, o.z, d.x, d.y, d.z, limit, (t, tri) => {
      if (t >= limit) return false;
      const q = vPick.copy(d).multiplyScalar(t).add(o);
      if (!notClipped(q) || pial.removedAt(q)) return false;
      const on = piaOn(part, tri, q);
      if (on && !on.shown) return false;
      if (bared) {
        const n = triNormalOf(part.mesh, tri), { x, y, z } = q;
        if (!(resect.sample(x + 0.6 * n.x, y + 0.6 * n.y, z + 0.6 * n.z) > 0.5 || resect.sample(x - 0.6 * n.x, y - 0.6 * n.y, z - 0.6 * n.z) > 0.5)) return false;
      }
      limit = t;
      best = { part, t, tri, on };
      return false;
    });
  }
  if (best) {
    best.point = new THREE.Vector3().copy(d).multiplyScalar(best.t).add(o);
    best.within = fromWithin(best.part, best.tri, d.x, d.y, d.z);
  }
  return best;
}

/**
 * Pia met from within along the raycaster's ray before the brain at t, where the ray goes through a crack in the sheet of
 * it: as piaRun, or null.
 */
function seamRun(t) {
  const o = raycaster.ray.origin, d = raycaster.ray.direction, from = Math.max(0, t - SEAM_BACK), len = t + SEAM_STEP - from;
  const at = seamAlong(piaParts(), o.x + d.x * from, o.y + d.y * from, o.z + d.z * from, d.x, d.y, d.z, len, false);
  return at && { part: null, t: from + at.t, point: d.clone().multiplyScalar(from + at.t).add(o), within: true, on: at.on };
}

/** The pia the aspirator is on with the cursor here, given the brain it would work on (cusaTarget): as piaRun, or null. */
function piaTarget(clientX, clientY, brain, drag) {
  if (!piaParts().length) return null;
  const r = canvas.getBoundingClientRect();
  ndc.set(((clientX - r.left) / r.width) * 2 - 1, -((clientY - r.top) / r.height) * 2 + 1);
  raycaster.setFromCamera(ndc, camera);
  // On the brain's own surface the film counts though it lies a hair deeper; in a cavity, what is left before it goes first.
  const whole = brain && !(resect.active && resect.sample(brain.p.x, brain.p.y, brain.p.z) > 0.1);
  const hit = piaRun(brain ? brain.t + (whole ? PIA_SNUG : 0) : Infinity) || (brain && !whole ? seamRun(brain.t) : null);
  if (!hit || beyond(drag, clientX, clientY, hit.t)) return null;
  if (!brain) {
    const bone = state.layers.bone ? boneRun() : null;
    if (bone && bone.tIn < hit.t - 0.3) return null;
    if (crosses(duraHere(), hit.t - 0.2)) return null;
  }
  return hit;
}

/** For a ball of the aspirator at c: whether a point is behind whole pia that the tip would meet from within. Null if there is none near. */
function piaBars(c, r, dir) {
  const near = piaParts().filter((p) => p.mesh.geometry.boundingSphere.distanceToPoint(c) < r + 1 && bvhOf(p).nearest(c.x, c.y, c.z, r + 1) < r + 1);
  if (!near.length) return null;
  // From the surface it works on, not from the depth of its bite: where less brain than that is left, the pia is nearer.
  const s = dir.clone().multiplyScalar(r - CUSA_BITE + TIP_IN).add(c);
  // Only brain has to be spared: held back in the open too, the edge of the brain's surface would be ragged.
  return (x, y, z) => brainGrid.brainAt(vBar.set(x, y, z)) && (piaBetween(near, s, x, y, z) || seamBetween(near, s, x, y, z));
}

const TIP_IN = 0.05;   // mm past the surface of the brain it is on that the aspirator is taken to work from
const SEAM_STEP = 0.3; // mm
const SEAM_BACK = 30;  // mm in front of the brain the aspirator is on that are looked through for pia
const SEAM_NEAR = 1;   // mm: where brain ends this near to pia, it ends at pia
/** Whether pia lies between two parts of the brain that meet: two gyri, or two that only touch across a fissure. */
const seamed = (p, q) => p !== q && ((isGyrus(p) && isGyrus(q)) || brainGrid.areApart(p, q));
/**
 * Pia that is whole on the way from a point, by the grid: { t, on } or null. The sheet of pia is a little coarser than the
 * brain it lies on and has cracks along the edges of its pieces, so where the way leaves a part of the brain counts as
 * well: into another across a fissure, or into the open beside pia. Not the way in from the open: that is from the surface.
 * Nor a notch in the grid's edge, where the same part goes on right behind it. `out`: whether it counts if the way ends in the open.
 */
function seamAlong(list, x, y, z, ux, uy, uz, len, out) {
  const n = Math.max(1, Math.ceil(len / SEAM_STEP));
  let was = brainPartAt(x, y, z), shut = !pial.removedAt(vPick.set(x, y, z)), left = null;
  for (let k = 1; k <= n; k++) {
    const t = len * k / n, now = brainPartAt(x + ux * t, y + uy * t, z + uz * t), whole = !pial.removedAt(vPick.set(x + ux * t, y + uy * t, z + uz * t));
    if (left && (now ? now !== left.on : t - left.t > SEAM_NEAR)) return left;
    if (now) left = null;
    if (was && now !== was && shut && whole) {
      const at = { t: len * (k - 1) / n, on: was };
      if (now) { if (now.shown && seamed(was, now)) return at; }
      else if (list.some((p) => bvhOf(p).nearest(vPick.x, vPick.y, vPick.z, SEAM_NEAR) < SEAM_NEAR)) left = at;
    }
    was = now; shut = whole;
  }
  return out ? left : null;
}
/** The same as piaBetween, by the grid. */
function seamBetween(list, s, x, y, z) {
  const dx = x - s.x, dy = y - s.y, dz = z - s.z, len = Math.hypot(dx, dy, dz);
  return len > 1e-4 && !!seamAlong(list, s.x, s.y, s.z, dx / len, dy / len, dz / len, len, true);
}

/** Whether pia that is whole, met from within, lies between s and a point. */
function piaBetween(list, s, x, y, z) {
  const dx = x - s.x, dy = y - s.y, dz = z - s.z, len = Math.hypot(dx, dy, dz);
  if (len < 1e-4) return false;
  const ux = dx / len, uy = dy / len, uz = dz / len;
  return list.some((p) => bvhOf(p).anyHit(s.x, s.y, s.z, ux, uy, uz, len,
    (t, tri) => {
      if (!fromWithin(p, tri, ux, uy, uz) || pial.removedAt(vPick.set(s.x + ux * t, s.y + uy * t, s.z + uz * t))) return false;
      return piaOn(p, tri, vPick)?.shown !== false;
    }));
}

/**
 * Whether a point of a nerve is out of the aspirator's reach from the middle of its tip: whole pia met from within, or brain,
 * is in the way. Nerves run outside the pia, some in a groove of a gyrus finer than the grid. So from within
 * the brain one is reached only where the pia right by it has been opened.
 */
function hidden(c, x, y, z) {
  const near = piaParts();
  if (!near.length) return false;
  if (piaBetween(near, c, x, y, z) || seamBetween(near, c, x, y, z)) return true;
  const dx = x - c.x, dy = y - c.y, dz = z - c.z, len = Math.hypot(dx, dy, dz) || 1e-4;
  const at = (t) => vBar.set(c.x + dx * t / len, c.y + dy * t / len, c.z + dz * t / len);
  for (let t = SEAM_STEP; t < len - VOXEL; t += SEAM_STEP) if (brainGrid.brainAt(at(t))) return true;
  if (!brainPartAt(c.x, c.y, c.z)) return false;
  for (let t = Math.max(0, len - GROOVE); t <= len + GROOVE; t += SEAM_STEP) if (pial.removedAt(at(t))) return false;
  return true;
}
const GROOVE = 1.2; // mm

/**
 * Open the pia from the surface around a point of it, as wide as the tip. What runs down a sulcus within reach is met
 * from within there, and stays.
 */
function openPia(drag, point, r, dir) {
  const s = dir.clone().multiplyScalar(PIA_SNUG).add(point);
  const near = piaParts().filter((p) => p.mesh.geometry.boundingSphere.distanceToPoint(s) < r + 2);
  const own = brainPartAt(s.x, s.y, s.z), into = isGyrus(own) ? own : null;
  pial.sphere(renderer, point, r, (x, y, z) => {
    // The next gyrus has pia of its own.
    const other = into && brainPartAt(x, y, z);
    if (other && other !== into && isGyrus(other)) return true;
    // a cell's width further than the cell, whose edge would else be taken off that pia
    const dx = x - s.x, dy = y - s.y, dz = z - s.z, k = 1 + 1.2 * VOXEL / (Math.hypot(dx, dy, dz) || 1);
    return piaBetween(near, s, s.x + dx * k, s.y + dy * k, s.z + dz * k) || seamBetween(near, s, x, y, z);
  });
  piaOpened(drag, { x: point.x, y: point.y, z: point.z, r });
}

/** The aspirator is on this pia from within, or (null) on none: open it once it has been there long enough. */
function pressPia(drag, hit, r, now) {
  const was = drag.pia;
  if (!hit) { drag.pia = null; return; }
  if (!was || was.at.distanceTo(hit.point) > Math.max(LEAN_SPOT, r)) { drag.pia = { at: hit.point, since: now }; return; }
  if (now - was.since < PIA_MS) return;
  drag.pia = null;
  pial.sphere(renderer, hit.point, r);
  piaOpened(drag, { x: hit.point.x, y: hit.point.y, z: hit.point.z, r });
  tidyOpened(drag);
  syncResect();
}

/** Work the aspirator at the cursor. */
function cusaAt(clientX, clientY) {
  const drag = toolDrag, r = state.cusaRadius, now = performance.now();
  const hit = cusaTarget(clientX, clientY, drag);
  if (now - drag.bit < CUSA_EVERY) { if (!drag.lean && !drag.pia) showBurrRing(hit && { tIn: hit.t }, r); return; }
  drag.bit = now;
  const far = hit ? hit.t : drag.depth ?? camera.position.distanceTo(controls.target);
  const vessel = vesselUnder(clientX, clientY, r, far), choroid = plexusUnder(clientX, clientY), seen = piaTarget(clientX, clientY, hit, drag);
  const film = seen && seen.within ? seen : null;
  const first = Math.min(vessel ? vessel.t : Infinity, choroid, film ? film.t : Infinity);
  const stopped = !!film || first < (hit ? hit.t : Infinity);
  leanOn(drag, stopped && vessel && first === vessel.t && touchesVessel(drag, clientX, clientY, vessel) ? vessel : null, r, now);
  pressPia(drag, film && first === film.t ? film : null, r, now);
  showBurrRing(stopped ? { tIn: first } : hit && { tIn: hit.t }, r);
  if (stopped) { drag.last = drag.film = null; return; }
  const skin = seen && !film ? seen : null, skinned = drag.film; // pia met from the surface, now and the last time
  drag.film = skin && skin.point;
  if (skin) {
    openPia(drag, skin.point, r, raycaster.ray.direction.clone());
    if (!hit || hit.t > skin.t + 1) { // nothing under it: the brain there has gone already
      drag.depth = skin.t;
      drag.at = [clientX, clientY];
      drag.last = null;
      if (hooks.tool) hooks.tool('aspirator', r, skin.point, null, false);
      tidySoon(drag, now);
      syncResect();
      return;
    }
  }
  if (!hit) { drag.last = null; return; }
  const from = drag.at;
  drag.depth = hit.t;
  drag.at = [clientX, clientY];
  const c = hit.c, dir = hit.dir, last = drag.last;
  if (hooks.tool) hooks.tool('aspirator', r, c, null, !!last && last.distanceTo(c) < 4 * r);
  if (last) {
    const gap = last.distanceTo(c);
    // Nor does it take what lies on the way if there is pia between here and there.
    const tip = dir.clone().multiplyScalar(r - CUSA_BITE), to = hit.p;
    if (gap < 4 * r && !piaBetween(piaParts(), tip.add(last), to.x, to.y, to.z) && !seamBetween(piaParts(), tip, to.x, to.y, to.z)) {
      for (let k = 1, n = Math.floor(gap / (0.5 * r)); k < n; k++) {
        // Drawn quickly over a vessel or the choroid plexus, it does not take what is under that either.
        const x = from[0] + (clientX - from[0]) * k / n, y = from[1] + (clientY - from[1]) * k / n, over = vesselUnder(x, y, r, hit.t);
        if ((over && over.t < hit.t + r) || plexusUnder(x, y) < hit.t) continue;
        vCusa.lerpVectors(last, c, k / n);
        if (skin && skinned) openPia(drag, new THREE.Vector3().lerpVectors(skinned, skin.point, k / n), r, dir);
        takeBrain(drag, vCusa, r, dir);
        touch(drag, vCusa, r, dir);
      }
    }
  }
  takeBrain(drag, c, r, dir);
  touch(drag, c, r, dir);
  drag.last = c;
  tidySoon(drag, now);
  syncResect();
}

// ---------------------------------------------------------------- bipolar
//
// Touching a vessel closes it there, and what lies distal to that goes with it (bipolar.js). It reaches
// only what can be seen: not through bone, brain or dura that is whole. In a run dura and brain are in
// the way whether they are displayed or not, as for the other tools.

const BIPOLAR_NEAR = [0, 1, 2, 3, 4, 5, 6, 7].map((k) => [Math.cos(k * Math.PI / 4), Math.sin(k * Math.PI / 4)]);
const BIPOLAR_PX = 5;    // px round the cursor a vessel is still caught in: the small ones are a pixel or two wide
const BIPOLAR_STEP = 8;  // px the tip has to move on before it closes another

/** The vessel that shows at the cursor and that a tool can get at: { part, tri, t, point } or null. */
function vesselAt(clientX, clientY, hit = {}) {
  if (!state.layers.vessels) return null;
  const part = pickAt(clientX, clientY, hit);
  if (!part || !part.vessel) return null;
  if (!softParts) softParts = parts.filter(isSoft);
  if (!unshielded(part) && crosses(duraHere(), hit.t - 0.2)) return null;
  if (state.compete && !state.layers.brain && crosses(brainGrid.parts, hit.t - 1)) return null;
  const point = new THREE.Vector3().copy(raycaster.ray.direction).multiplyScalar(hit.t).add(raycaster.ray.origin);
  // Seen through the dura, the triangle under the cursor is not the vessel's own.
  return { part, t: hit.t, point, get tri() { bvhOf(part).nearest(point.x, point.y, point.z, BAND_REACH); return part.bvh.hit; } };
}
/** The vessel the bipolar would close with the cursor here, or one just beside it. As vesselAt. */
function bipolarTarget(clientX, clientY) {
  const look = vesselAt, straight = look(clientX, clientY);
  if (straight) return straight;
  for (const f of [0.5, 1]) {
    let best = null;
    for (const [x, y] of BIPOLAR_NEAR) {
      const at = look(clientX + f * BIPOLAR_PX * x, clientY + f * BIPOLAR_PX * y);
      if (at && (!best || at.t < best.t)) best = at;
    }
    if (best) return best;
  }
  return null;
}
/** How far a point is from the superior sagittal sinus as it was to begin with, mm. */
function toSagittalSinus(x, y, z) {
  const s = parts.find((p) => p.name === 'Superior sagittal sinus');
  return s ? wholeBvh(s).nearest(x, y, z, 200) : 200;
}
/** Close the vessel at the cursor. */
function bipolarAt(clientX, clientY) {
  const drag = toolDrag;
  if (drag.at && Math.hypot(clientX - drag.at[0], clientY - drag.at[1]) < BIPOLAR_STEP) return;
  const hit = bipolarTarget(clientX, clientY);
  if (!hit) return;
  const { part, point } = hit, { x, y, z } = point, bvh = bvhOf(part);
  coag.ready();
  if (!(bvh.nearest(x, y, z, BAND_REACH) < (BANDED.test(part.name) ? BAND_REACH : 1))) return; // a sinus may lie a little under the dura that shows it
  const vertex = coag.vertexAt(part, bvh.hit, point), shown = part.shown;
  const did = vertex < 0 ? null : coag.close(part, vertex);
  if (!did) return;
  drag.at = [clientX, clientY];
  drag.closed.push({ ...did, part, at: [x, y, z], shown, ...(/Trolard/.test(part.name) ? { sinus: toSagittalSinus(x, y, z) } : {}) });
  vesselsWent(did.parts);
  showTip(`${part.name}: coagulated`, clientX, clientY);
  if (hooks.tool) hooks.tool('bipolar', 1, point, null, false);
  if (hooks.contact) hooks.contact(drag);
}

function finishBipolar(drag) {
  dropTip();
  if (!drag.closed.length) return;
  const marks = drag.closed.map((c) => c.mark);
  pushCarveUndo(null, logStroke(drag, null), null, null, null, { marks, ids: drag.closed.flatMap((c) => c.ids) });
  if (hooks.stroke) hooks.stroke(null, null, null, marks);
}

// ---------------------------------------------------------------- dural knife
//
// The knife cuts the dura where it is drawn, through its thickness, leaving a slit about a
// millimetre wide. When it is lifted, the cuts are read for flaps (see flaps.js): a cut that bulges
// is joined end to end by its hinge and what lies between falls back, and cuts that cross make a
// flap between each pair of neighbouring limbs, as in a cruciate opening. All the cuts made so far
// are read together, so the second limb of a cruciate opens the four flaps the first could not.

const SINUS_CUT = 1.5; // mm under the dura's outer face: a sinus that begins within this is cut with it
const SLIT = 0.5;      // mm: half the width of the knife's cut
const KNIFE_STEP = 0.5; // mm between the points of a stroke where the dura is found
const KNIFE_GAP = 3;   // mm: points further apart than this are two cuts, not one
const KNIFE_DROP = 10; // mm: dura this much further off than what a stroke is cutting is out of its reach
const KNIFE_MEET = 3;  // mm: cuts this near one another are read together
// mm: how far past each face of the dura a reflected flap is opened. The dura's shader blends the
// hole volume between cells 0.8 mm apart, up to 1.4 mm away along a slanting normal: less than
// that, and specks of the flap's outer face stay drawn.
const FLAP_MARGIN = 1.6;
const SHEET_STEP = 6;    // mm: the most a sheet of dura rises or falls from one column to the next
const FLAP_THICK = 12;   // mm: the most dura a column goes through, where it slopes away steeply
const FLAP_SPREAD = 1;   // columns of 1 mm each way whose band a column also takes
let knifeLines = [];   // every cut so far: { pts: [[x, y, z], ...], n: [x, y, z] (the dura's outward normal) }

/**
 * The dura under a point of the screen that the knife can cut: the first that is still whole, on
 * show and not behind bone. { a, b, mid, n }: the way straight through it from where the ray meets it, a little
 * beyond either face, its middle, and its outward normal; or null. `last` is the place a stroke has come from: it
 * does not go through its own slit to what lies behind, or drop off an edge to dura far beyond.
 */
function duraAt(clientX, clientY, last = null) {
  const r = canvas.getBoundingClientRect();
  ndc.set(((clientX - r.left) / r.width) * 2 - 1, -((clientY - r.top) / r.height) * 2 + 1);
  raycaster.setFromCamera(ndc, camera);
  if (!state.layers.dura) return null;
  const o = raycaster.ray.origin, d = raycaster.ray.direction;
  let best = null;
  for (const p of parts) {
    if (p.kind !== 'dura' || !p.shown) continue;
    const bvh = bvhOf(p), ts = [];
    bvh.anyHit(o.x, o.y, o.z, d.x, d.y, d.z, Infinity, (t, k) => { ts.push([t, k]); return false; });
    ts.sort((a, b) => a[0] - b[0]);
    for (let k = 0; k + 1 < ts.length; k += 2) {
      const t0 = ts[k][0];
      if (best && t0 >= best.t0) break;
      const at = vRun.copy(d).multiplyScalar(t0).add(o);
      if (!notClipped(at)) continue;
      const cut = torn.active && torn.sample(at.x, at.y, at.z) > 0.5; // what still shows can be cut
      if (cut && !(last && at.distanceTo(last.mid) < KNIFE_GAP)) continue;
      best = { t0, part: p, triIndex: ts[k][1], cut };
      break;
    }
  }
  if (!best || best.cut || (last && best.t0 > last.t + KNIFE_DROP)) return null;
  if (state.layers.bone) {
    const bone = boneRun();
    if (bone && bone.tIn < best.t0 - 0.2) return null; // bone in front
  }
  if (state.layers.brain) {
    const brain = brainRun();
    if (brain && brain.t < best.t0 - 0.2) return null; // brain in front: the falx or tentorium seen through an opening
  }
  const n = triNormalOf(best.part.mesh, best.triIndex);
  if (n.dot(d) > 0) n.negate();
  // Straight through the dura, however slantwise it is looked at: along the line of sight the far face could be out of reach.
  const at = new THREE.Vector3().copy(d).multiplyScalar(best.t0).add(o);
  const deep = bvhOf(best.part).crossings(at.x - 0.02 * n.x, at.y - 0.02 * n.y, at.z - 0.02 * n.z, -n.x, -n.y, -n.z, DURA_THICK).find((t) => t > 0.05) ?? DURA_THICK;
  return {
    a: at.clone().addScaledVector(n, 0.4),
    b: at.clone().addScaledVector(n, -deep - 0.4),
    mid: at.clone().addScaledVector(n, -deep / 2),
    n, t: best.t0,
  };
}

/** Carry a knife stroke on to this point of the screen, cutting the dura along the way. */
function knifeTo(clientX, clientY) {
  const drag = toolDrag;
  const [lx, ly] = drag.pts[drag.pts.length - 1];
  const px = Math.hypot(clientX - lx, clientY - ly);
  if (px < 1 && drag.pts.length > 1) return;
  const depth = drag.depth || camera.position.distanceTo(controls.target);
  const n = Math.max(1, Math.ceil(px / clamp(KNIFE_STEP / mmPerPixel(depth), 1, 12)));
  for (let k = 1; k <= n; k++) knifeAt(lx + (clientX - lx) * k / n, ly + (clientY - ly) * k / n);
  drag.pts.push([clientX, clientY]);
  if (drag.cut) { duraTakes(drag); hlDirty = true; invalidateShadows(); requestRender(); }
}

function knifeAt(clientX, clientY) {
  const drag = toolDrag, hit = duraAt(clientX, clientY, drag.last || drag.from);
  if (!hit) {
    // Off the dura (over bone, or across a cut already made): one cut runs on over a short gap.
    if (drag.last && ++drag.off * KNIFE_STEP > KNIFE_GAP) drag.last = null;
    return;
  }
  drag.off = 0;
  drag.depth = hit.t;
  const last = drag.last, joined = !!last && last.mid.distanceTo(hit.mid) < KNIFE_GAP;
  if (hooks.tool) hooks.tool('knife', SLIT, hit.a, hit.b, joined);
  if (!joined) drag.lines.push({ pts: [], n: [0, 0, 0] });
  const cur = drag.lines[drag.lines.length - 1];
  if (joined) {
    const steps = Math.max(1, Math.ceil(Math.max(last.a.distanceTo(hit.a), last.b.distanceTo(hit.b)) / (0.8 * SLIT)));
    for (let k = 1; k <= steps; k++) torn.capsule(renderer, vKerfA.lerpVectors(last.a, hit.a, k / steps), vKerfB.lerpVectors(last.b, hit.b, k / steps), SLIT);
  } else {
    torn.capsule(renderer, hit.a, hit.b, SLIT);
  }
  if (!cur.pts.length || vRun.fromArray(cur.pts[cur.pts.length - 1]).distanceTo(hit.mid) >= 0.4) {
    cur.pts.push(hit.mid.toArray().map((v) => Math.round(v * 100) / 100));
    cur.n[0] += hit.n.x; cur.n[1] += hit.n.y; cur.n[2] += hit.n.z;
  }
  drag.cut = true;
  // What lies in the dura where the blade goes through: a venous sinus, a meningeal vessel. The
  // cortical vessels under it are often in contact with it in this data, and a dural opening is
  // made lifting the dura off them, so they do not count.
  const probe = { contacts: new Map(), giving: [], torn: 0 }, told = hooks.contact;
  hooks.contact = null;
  touch(probe, hit.mid, 0.8, raycaster.ray.direction, true);
  hooks.contact = told;
  // Cut through the middle of a wide sinus, the blade is nowhere near its walls: the way through the dura tells.
  const way = vRun.copy(hit.b).sub(hit.a), deep = Math.max(way.length(), SINUS_CUT);
  way.normalize();
  for (const p of parts) {
    if (!BANDED.test(p.name)) continue;
    const [a, d] = [hit.a, way];
    if (p.gone || !bvhOf(p).anyHit(a.x, a.y, a.z, d.x, d.y, d.z, deep, () => true)) { probe.contacts.delete(p); continue; }
    probe.contacts.set(p, { depth: 1, samples: 1, shown: p.shown });
  }
  for (const [p, h] of probe.contacts) {
    if (!unshielded(p)) continue;
    const was = drag.contacts.get(p);
    if (!was) drag.contacts.set(p, h);
    else { was.depth = Math.max(was.depth, h.depth); was.samples += h.samples; was.shown = was.shown || h.shown; }
  }
  if (hooks.contact && drag.contacts.size) hooks.contact(drag);
  drag.last = drag.from = hit;
}

/** Join cuts that meet into figures, each to be read on its own plane. */
function knifeFigures(lines) {
  const near = (A, B) => A.pts.some((p) => B.pts.some((q) => Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]) < KNIFE_MEET));
  const id = lines.map((_, k) => k);
  const find = (k) => (id[k] === k ? k : (id[k] = find(id[k])));
  for (let i = 0; i < lines.length; i++) for (let j = i + 1; j < lines.length; j++) if (find(i) !== find(j) && near(lines[i], lines[j])) id[find(i)] = find(j);
  const groups = new Map();
  lines.forEach((l, k) => { const g = find(k); if (!groups.has(g)) groups.set(g, []); groups.get(g).push(l); });
  return [...groups.values()];
}

/**
 * Open the dura that the cuts let fall back. Each figure is drawn flat on a plane across the dura's
 * normal there; its flaps are filled on that plane, and the dura opened wherever the vault's sheet
 * lies under them, through its thickness. Returns the area opened, mm2 (roughly).
 */
function knifeReflect() {
  let opened = 0;
  for (const fig of knifeFigures(knifeLines)) {
    const N = new THREE.Vector3();
    for (const l of fig) N.add(vRun.fromArray(l.n));
    if (N.lengthSq() < 1e-9) continue;
    N.normalize();
    const U = new THREE.Vector3().crossVectors(Math.abs(N.y) < 0.9 ? Y : X, N).normalize(), V = new THREE.Vector3().crossVectors(N, U);
    const O = new THREE.Vector3();
    let count = 0, hMax = -Infinity, hMin = Infinity;
    for (const l of fig) for (const p of l.pts) { O.add(vRun.fromArray(p)); count++; }
    O.multiplyScalar(1 / count);
    const flat = fig.map((l) => l.pts.map((p) => {
      vRun.fromArray(p).sub(O);
      const h = vRun.dot(N);
      hMax = Math.max(hMax, h); hMin = Math.min(hMin, h);
      return [vRun.dot(U), vRun.dot(V)];
    }));
    const regions = flapRegions(flat);
    if (!regions.length) continue;
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const poly of regions) for (const [x, y] of poly) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); }
    const RES = 0.4, cols = Math.ceil((x1 - x0) / RES) + 1, rows = Math.ceil((y1 - y0) / RES) + 1;
    if (cols * rows > 4e6) continue; // larger than the head: something has gone wrong
    const mask = rasterize(regions, x0, y0, RES, cols, rows);
    // The dura under the figure. Along the cuts it is where the blade went; from there inward the same
    // sheet is followed, column by column, so that another one above or below it is not taken for it.
    const BAND = 1, bc = Math.ceil((x1 - x0) / BAND) + 1, br = Math.ceil((y1 - y0) / BAND) + 1;
    const top = new Float32Array(bc * br).fill(NaN), bottom = new Float32Array(bc * br).fill(NaN);
    const lift = hMax + 15, down = N.clone().negate();
    const dura = parts.filter((p) => p.kind === 'dura');
    let lo = Infinity, hi = -Infinity;
    const level = new Float32Array(bc * br).fill(NaN), queue = []; // the height it is looked for at
    fig.forEach((l, a) => l.pts.forEach((p, c) => {
      const [u, v] = flat[a][c], k = Math.round((u - x0) / BAND) + Math.round((v - y0) / BAND) * bc;
      if (u < x0 || v < y0 || u > x1 || v > y1 || level[k] === level[k]) return;
      level[k] = vRun.fromArray(p).sub(O).dot(N);
      queue.push(k);
    }));
    for (let q = 0; q < queue.length; q++) {
      const k = queue[q], i = k % bc, j = (k - i) / bc;
      const from = vRun.copy(O).addScaledVector(U, x0 + i * BAND).addScaledVector(V, y0 + j * BAND).addScaledVector(N, lift);
      let best = SHEET_STEP, outer = 0, inner = 0;
      for (const p of dura) {
        const ts = bvhOf(p).crossings(from.x, from.y, from.z, down.x, down.y, down.z, lift - hMin + 25);
        for (let c = 0; c + 1 < ts.length; c += 2) {
          const t = lift - ts[c], b = lift - Math.min(ts[c + 1], ts[c] + FLAP_THICK), off = Math.abs((t + b) / 2 - level[k]);
          if (off < best) { best = off; outer = t; inner = b; }
        }
      }
      if (best < SHEET_STEP) {
        level[k] = (outer + inner) / 2;
        top[k] = outer + FLAP_MARGIN; bottom[k] = inner - FLAP_MARGIN;
      }
      for (const [di, dj] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const ii = i + di, jj = j + dj, n = ii + jj * bc;
        if (ii < 0 || jj < 0 || ii >= bc || jj >= br || level[n] === level[n]) continue;
        level[n] = level[k];
        queue.push(n);
      }
    }
    // Each column takes the band of its neighbours too: where the dura slopes steeply across the
    // normal, or a ray found no dura, a column of its own would leave specks of the flap behind.
    const topD = new Float32Array(bc * br).fill(NaN), bottomD = new Float32Array(bc * br).fill(NaN);
    for (let j = 0; j < br; j++) {
      for (let i = 0; i < bc; i++) {
        let t = -Infinity, b = Infinity;
        for (let dj = -FLAP_SPREAD; dj <= FLAP_SPREAD; dj++) for (let di = -FLAP_SPREAD; di <= FLAP_SPREAD; di++) {
          const ii = i + di, jj = j + dj;
          if (ii < 0 || jj < 0 || ii >= bc || jj >= br) continue;
          const k = ii + jj * bc;
          if (top[k] === top[k]) { t = Math.max(t, top[k]); b = Math.min(b, bottom[k]); }
        }
        if (t < b) continue;
        topD[i + j * bc] = t; bottomD[i + j * bc] = b;
        lo = Math.min(lo, b); hi = Math.max(hi, t);
      }
    }
    if (!(hi > lo)) continue;
    const band = (u, v) => {
      const i = clamp(Math.round((u - x0) / BAND), 0, bc - 1), j = clamp(Math.round((v - y0) / BAND), 0, br - 1);
      return i + j * bc;
    };
    const wb = new THREE.Box3();
    for (const u of [x0, x1]) for (const v of [y0, y1]) for (const h of [lo, hi]) {
      wb.expandByPoint(vRun.copy(O).addScaledVector(U, u).addScaledVector(V, v).addScaledVector(N, h));
    }
    const box = torn.indexBox(wb.min.x, wb.min.y, wb.min.z, wb.max.x, wb.max.y, wb.max.z);
    if (!box) continue;
    torn.paint(renderer, box, (x, y, z) => {
      const px = x - O.x, py = y - O.y, pz = z - O.z;
      const u = px * U.x + py * U.y + pz * U.z, v = px * V.x + py * V.y + pz * V.z;
      const c = Math.floor((u - x0) / RES), rr = Math.floor((v - y0) / RES);
      if (c < 0 || rr < 0 || c >= cols || rr >= rows || !mask[c + rr * cols]) return 0;
      const k = band(u, v), h = px * N.x + py * N.y + pz * N.z;
      return h <= topD[k] && h >= bottomD[k] ? 255 : 0;
    });
    let inside = 0;
    for (let k = 0; k < mask.length; k++) inside += mask[k];
    opened += inside * RES * RES;
  }
  return opened;
}

/** End a knife stroke: open what the cuts now let fall back, and record the stroke. */
function finishKnife(drag) {
  const mine = drag.lines.filter((l) => l.pts.length >= 2);
  if (drag.cut) duraTakes(drag); // what the blade itself went through, before anything is folded back
  knifeLines.push(...mine);
  let opened = mine.length ? knifeReflect() : 0;
  // What is cut off all round goes too, whether the knife did it alone or an opening already there helps.
  if (drag.cut) opened += clearDura(renderer, torn, parts.filter((p) => p.kind === 'dura').map(bvhOf));
  duraTakes(drag, true);
  const holes = torn.end();
  let length = 0;
  for (const l of mine) for (let k = 1; k < l.pts.length; k++) length += Math.hypot(...l.pts[k].map((v, i) => v - l.pts[k - 1][i]));
  let event = null;
  if (holes || drag.contacts.size) {
    const contacts = [...drag.contacts]
      .map(([p, h]) => ({ name: p.name, kind: p.kind, group: p.group, depth: Math.round(h.depth * 10) / 10, samples: h.samples, shown: h.shown }))
      .sort((a, b) => b.depth - a.depth);
    event = log.add('stroke', { tool: 'knife', ms: Math.round(performance.now() - drag.began), removed: {}, contacts, length: Math.round(length), reflected: Math.round(opened), ...(drag.divided?.names.size ? { divided: [...drag.divided.names] } : {}), ...(drag.onFlap ? { onFlap: [...drag.onFlap] } : {}) });
  }
  if (holes || mine.length) pushCarveUndo(null, event, holes, null, mine.length ? mine : null, drag.divided);
  if (hooks.stroke) hooks.stroke(null, holes, null, drag.divided?.marks, null);
  hlDirty = true;
  if (state.section.on) syncClipCulling();
  invalidateShadows();
  requestRender();
}

// ---------------------------------------------------------------- camera moves

let anim = null;
const mLook = new THREE.Matrix4();

function flyTo(pos, target, up, ms = 420) {
  const q1 = new THREE.Quaternion().setFromRotationMatrix(mLook.lookAt(pos, target, up));
  anim = {
    start: performance.now(), ms,
    q0: camera.quaternion.clone(), q1,
    t0: controls.target.clone(), t1: target.clone(),
    d0: camera.position.distanceTo(controls.target), d1: pos.distanceTo(target),
    px0: panOffset.x, py0: panOffset.y,
  };
  controls.enabled = false;
}

function stepAnim(now) {
  const k = Math.min(1, (now - anim.start) / anim.ms);
  const e = k < 0.5 ? 2 * k * k : 1 - ((-2 * k + 2) ** 2) / 2;
  const q = qTmp.slerpQuaternions(anim.q0, anim.q1, e);
  const target = vP.lerpVectors(anim.t0, anim.t1, e);
  const dist = THREE.MathUtils.lerp(anim.d0, anim.d1, e);
  controls.target.copy(target);
  camera.position.set(0, 0, 1).applyQuaternion(q).multiplyScalar(dist).add(target);
  camera.up.set(0, 1, 0).applyQuaternion(q);
  camera.lookAt(target);
  if (anim.px0 || anim.py0) {
    panOffset.x = anim.px0 * (1 - e);
    panOffset.y = anim.py0 * (1 - e);
    applyViewOffset();
  }
  requestRender();
  if (k >= 1) {
    anim = null;
    controls.enabled = !gizmo.dragging;
  }
}

// Shift-drag spins the view in-plane: the line of sight stays put and the head turns about
// it, following the pointer around the skull's centre on screen (the "rotate" tool of scan viewers).
let rollDrag = null;
const rollAngle = (e) => {
  const r = canvas.getBoundingClientRect();
  return Math.atan2(e.clientY - (r.top + r.height / 2 + panOffset.y * r.height), e.clientX - (r.left + r.width / 2 + panOffset.x * r.height));
};
stage.addEventListener('pointerdown', (e) => {
  if (!e.shiftKey || spaceDown || e.target !== canvas || e.button !== 0 || anim || rollDrag || pinchDrag || touchHold) return;
  if (gizmo.enabled && gizmo.axis !== null) return; // on a ring: let the ring handle it
  e.stopPropagation();
  e.preventDefault();
  rollDrag = { id: e.pointerId, angle: rollAngle(e) };
  controls.enabled = false;
  setHovered(null);
  tooltip.hidden = true;
  canvas.classList.add('rolling');
  window.addEventListener('pointermove', onRollMove);
  window.addEventListener('pointerup', onRollEnd);
  window.addEventListener('pointercancel', onRollEnd);
}, { capture: true });
function onRollMove(e) {
  if (!rollDrag || e.pointerId !== rollDrag.id) return;
  noteInteractiveMove();
  const a = rollAngle(e);
  let d = a - rollDrag.angle;
  if (d > Math.PI) d -= 2 * Math.PI; else if (d < -Math.PI) d += 2 * Math.PI;
  rollDrag.angle = a;
  // Screen angles grow clockwise (y points down); turning the camera's "up" the other way
  // about the line of sight makes the head follow the pointer.
  const forward = vP.copy(controls.target).sub(camera.position).normalize();
  camera.up.applyAxisAngle(forward, -d).normalize();
  camera.lookAt(controls.target);
  requestRender();
}
function onRollEnd(e) {
  if (!rollDrag || e.pointerId !== rollDrag.id) return;
  window.removeEventListener('pointermove', onRollMove);
  window.removeEventListener('pointerup', onRollEnd);
  window.removeEventListener('pointercancel', onRollEnd);
  rollDrag = null;
  canvas.classList.remove('rolling');
  if (!touchHold) controls.enabled = !anim;
}

// ---------------------------------------------------------------- teaching arrows
// Train only. With the Arrow button (A) on, a drag draws a block arrow over the view, from its
// tail to its tip. The tip is pinned to the structure under it, and the tail to the same depth,
// so an arrow keeps pointing at the same thing while the head is turned or zoomed. Clicking an
// arrow (or Delete, for the last one) takes it away; Clear arrows takes them all. They are not
// saved, and a Compete run starts without them.
const arrowLayer = $('#arrow-overlay');
const ARROW_MIN = 14;   // px: a shorter drag is a click, not an arrow
const arrows = [];      // { tip, tail: THREE.Vector3 in world space, el: SVGPathElement }
let arrowMode = false, arrowDraft = null;
const vArrow = new THREE.Vector3();

/** The outline of a block arrow from (x0, y0) to its point at (x1, y1), in stage pixels. */
function arrowOutline(x0, y0, x1, y1) {
  const dx = x1 - x0, dy = y1 - y0, len = Math.hypot(dx, dy);
  if (len < 2) return '';
  const k = Math.min(1, len / 150);              // short arrows are slimmer
  const head = Math.min(len * 0.55, 10 + 38 * k), half = 7 + 19 * k, shaft = 3 + 7 * k;
  const ux = dx / len, uy = dy / len, nx = -uy, ny = ux;
  const bx = x1 - ux * head, by = y1 - uy * head;
  const pts = [
    [x0 + nx * shaft, y0 + ny * shaft], [bx + nx * shaft, by + ny * shaft], [bx + nx * half, by + ny * half],
    [x1, y1],
    [bx - nx * half, by - ny * half], [bx - nx * shaft, by - ny * shaft], [x0 - nx * shaft, y0 - ny * shaft],
  ];
  return `M${pts.map(([x, y]) => `${x.toFixed(1)} ${y.toFixed(1)}`).join('L')}Z`;
}

/** A world point in stage pixels, or null when it is behind the camera. */
function toStage(p) {
  vArrow.copy(p).project(camera);
  if (vArrow.z > 1) return null;
  const c = canvas.getBoundingClientRect(), s = stage.getBoundingClientRect();
  return [(vArrow.x + 1) / 2 * c.width + c.left - s.left, (1 - vArrow.y) / 2 * c.height + c.top - s.top];
}

function drawArrows() {
  for (const a of arrows) {
    const t = toStage(a.tail), h = toStage(a.tip);
    a.el.setAttribute('d', t && h ? arrowOutline(t[0], t[1], h[0], h[1]) : '');
  }
}

function syncArrowUI() {
  $('#btn-arrow').setAttribute('aria-pressed', String(arrowMode));
  $('#btn-arrows-clear').hidden = !arrows.length;
  stage.classList.toggle('arrowing', arrowMode);
}

function setArrowMode(on) {
  on = !!on && !state.compete;
  if (on === arrowMode) return;
  arrowMode = on;
  if (on) {
    setTool('pointer');
    setHovered(null);
    tooltip.hidden = true;
  }
  syncArrowUI();
}

function removeArrow(a) {
  const i = arrows.indexOf(a);
  if (i < 0) return;
  arrows.splice(i, 1);
  a.el.remove();
  syncArrowUI();
}

/** Delete every arrow; with stopPen, put the pen away as well. */
function clearArrows(stopPen = false) {
  for (const a of arrows.splice(0)) a.el.remove();
  if (arrowDraft) onArrowEnd();
  if (stopPen) setArrowMode(false);
  syncArrowUI();
}

stage.addEventListener('pointerdown', (e) => {
  if (!arrowMode || e.target !== canvas || e.button !== 0 || e.shiftKey || spaceDown || pinchDrag || anim) return;
  e.stopPropagation();
  e.preventDefault();
  const s = stage.getBoundingClientRect();
  const el = document.createElementNS(SVG_NS, 'path');
  el.classList.add('draft');
  arrowLayer.appendChild(el);
  arrowDraft = { x0: e.clientX, y0: e.clientY, x: e.clientX, y: e.clientY, left: s.left, top: s.top, el };
  controls.enabled = false;
  window.addEventListener('pointermove', onArrowMove);
  window.addEventListener('pointerup', onArrowEnd);
  window.addEventListener('pointercancel', onArrowEnd);
}, { capture: true });

function onArrowMove(e) {
  const d = arrowDraft;
  d.x = e.clientX; d.y = e.clientY;
  d.el.setAttribute('d', Math.hypot(d.x - d.x0, d.y - d.y0) < ARROW_MIN ? ''
    : arrowOutline(d.x0 - d.left, d.y0 - d.top, d.x - d.left, d.y - d.top));
}

function onArrowEnd(e) {
  window.removeEventListener('pointermove', onArrowMove);
  window.removeEventListener('pointerup', onArrowEnd);
  window.removeEventListener('pointercancel', onArrowEnd);
  const d = arrowDraft;
  arrowDraft = null;
  controls.enabled = !anim;
  if (!d) return;
  if (!e || e.type !== 'pointerup' || Math.hypot(d.x - d.x0, d.y - d.y0) < ARROW_MIN) { d.el.remove(); return; }
  // The tip: on whatever is drawn under it, else level with the centre of the view.
  const hit = {};
  pickAt(d.x, d.y, hit);
  const tip = new THREE.Vector3();
  if (Number.isFinite(hit.t)) raycaster.ray.at(hit.t, tip);
  else {
    const facing = vArrow.copy(controls.target).sub(camera.position).normalize();
    if (!raycaster.ray.intersectPlane(new THREE.Plane().setFromNormalAndCoplanarPoint(facing, controls.target), tip)) {
      d.el.remove();
      return;
    }
  }
  // The tail: under where the drag began, at the tip's depth.
  const depth = vArrow.copy(tip).project(camera).z;
  const c = canvas.getBoundingClientRect();
  const tail = new THREE.Vector3((d.x0 - c.left) / c.width * 2 - 1, -((d.y0 - c.top) / c.height) * 2 + 1, depth).unproject(camera);
  d.el.classList.remove('draft');
  const a = { tip, tail, el: d.el };
  d.el.addEventListener('pointerdown', (ev) => {
    if (!arrowMode || ev.button !== 0) return;
    ev.stopPropagation();
    ev.preventDefault();
    removeArrow(a);
  });
  arrows.push(a);
  drawArrows();
  syncArrowUI();
}

$('#btn-arrow').addEventListener('click', () => setArrowMode(!arrowMode));
$('#btn-arrows-clear').addEventListener('click', () => clearArrows());

const VIEWS = {
  anterior: [Z, Y], posterior: [Z.clone().negate(), Y],
  left: [X, Y], right: [X.clone().negate(), Y],
  superior: [Y, Z], inferior: [Y.clone().negate(), Z],
};
$('#views').addEventListener('click', (e) => {
  const v = e.target.dataset.view;
  if (!v) return;
  if (v === 'home') return flyTo(HOME.pos, HOME.target, HOME.up);
  const [dir, up] = VIEWS[v];
  const dist = HOME.pos.distanceTo(HOME.target);
  flyTo(HOME.target.clone().addScaledVector(dir, dist), HOME.target, up);
});

// ---------------------------------------------------------------- orientation marker

const SVG_NS = 'http://www.w3.org/2000/svg';
const orient = $('#orient');
const orientSvg = document.createElementNS(SVG_NS, 'svg');
orientSvg.setAttribute('viewBox', '-42 -42 84 84');
orient.replaceChildren(orientSvg);
const AXES = [[X, 'L', 'R', '#e2574c'], [Y, 'S', 'I', '#58b368'], [Z, 'A', 'P', '#4f8ff7']];
const orientItems = AXES.flatMap(([axis, pos, neg, color]) => [
  { axis, sign: 1, label: pos, color, solid: true },
  { axis, sign: -1, label: neg, color, solid: false },
]).map((it) => {
  const g = document.createElementNS(SVG_NS, 'g');
  const line = document.createElementNS(SVG_NS, 'line');
  line.setAttribute('x1', '0'); line.setAttribute('y1', '0');
  line.setAttribute('stroke', it.color);
  line.setAttribute('stroke-width', it.solid ? '2' : '1');
  if (!it.solid) line.setAttribute('stroke-dasharray', '2 2');
  const text = document.createElementNS(SVG_NS, 'text');
  text.setAttribute('text-anchor', 'middle');
  text.setAttribute('font-size', '10');
  text.setAttribute('font-weight', '600');
  text.setAttribute('fill', it.solid ? it.color : '#8b97a7');
  text.textContent = it.label;
  g.append(line, text);
  orientSvg.append(g);
  return { ...it, g, line, text, x: 0, y: 0, z: 0 };
});
const qInv = new THREE.Quaternion();
function updateOrient() {
  qInv.copy(camera.quaternion).invert();
  for (let i = 0; i < orientItems.length; i++) {
    const it = orientItems[i];
    const v = vP.copy(it.axis).multiplyScalar(it.sign).applyQuaternion(qInv);
    it.x = v.x; it.y = -v.y; it.z = v.z;
  }
  orientItems.sort((a, b) => a.z - b.z);
  for (let i = 0; i < orientItems.length; i++) {
    const it = orientItems[i];
    it.g.setAttribute('opacity', (0.45 + 0.55 * (it.z + 1) / 2).toFixed(2));
    it.line.setAttribute('x2', (it.x * 24).toFixed(1));
    it.line.setAttribute('y2', (it.y * 24).toFixed(1));
    it.text.setAttribute('x', (it.x * 34).toFixed(1));
    it.text.setAttribute('y', (it.y * 34 + 3.5).toFixed(1));
    orientSvg.appendChild(it.g);
  }
}

// ---------------------------------------------------------------- buttons, keyboard

$('#btn-remove').addEventListener('click', () => state.selected && removeParts([state.selected]));
$('#btn-isolate').addEventListener('click', () => toggleIsolate());
$('#btn-deselect').addEventListener('click', () => setSelected(null));
$('#btn-undo').addEventListener('click', undoRemove);
$('#carve-reset').addEventListener('click', restoreBone);
$('#tool').addEventListener('click', (e) => {
  if (!e.target.dataset.v) return;
  setTool(e.target.dataset.v);
  e.target.scrollIntoView({ behavior: 'smooth', inline: 'nearest', block: 'nearest' });
});
const topbarScroll = $('#topbar .topbar-center');
function syncTopbarScroll() {
  if (!topbarScroll) return;
  const max = topbarScroll.scrollWidth - topbarScroll.clientWidth;
  topbarScroll.classList.toggle('scroll-left', max > 2 && topbarScroll.scrollLeft > 2);
  topbarScroll.classList.toggle('scroll-right', max > 2 && topbarScroll.scrollLeft < max - 2);
}
if (topbarScroll) {
  topbarScroll.addEventListener('scroll', syncTopbarScroll, { passive: true });
  topbarScroll.addEventListener('wheel', (e) => {
    if (topbarScroll.scrollWidth <= topbarScroll.clientWidth || Math.abs(e.deltaY) <= Math.abs(e.deltaX)) return;
    topbarScroll.scrollLeft += e.deltaY;
    e.preventDefault();
  }, { passive: false });
  new ResizeObserver(syncTopbarScroll).observe(topbarScroll);
  syncTopbarScroll();
}
$('#burr-size').addEventListener('input', (e) => { state.burrRadius = Number(e.target.value) / 2; syncToolUI(); });
$('#cusa-size').addEventListener('input', (e) => { state.cusaRadius = CUSA_SIZES[Number(e.target.value)] || 1.5; syncToolUI(); });
$('#tool-advanced').addEventListener('change', (e) => setAdvanced(e.target.checked));

// The tool log's two lines under the bone tools: the last stroke, and the visit so far.
const volumeText = (mm3) => (mm3 < 1000 ? `${Math.round(mm3)} mm\u00b3` : `${(mm3 / 1000).toFixed(1)} cm\u00b3`);
function syncLogUI() {
  const strokes = log.events.filter((e) => e.type === 'stroke' && !e.undone);
  $('#log-save').disabled = $('#log-clear').disabled = !log.events.length;
  const badge = $('#log-badge');
  if (badge) { badge.hidden = !strokes.length; badge.textContent = String(strokes.length); }
  if (!strokes.length) { $('#log-out').textContent = 'No strokes yet.'; return; }
  const last = strokes[strokes.length - 1];
  const took = Object.values(last.removed).reduce((a, v) => a + v, 0);
  const seen = last.contacts.filter((c) => c.shown).slice(0, 3).map((c) => `${c.name} ${c.depth.toFixed(1)} mm`);
  const s = log.summary();
  const classes = ['dura', 'brain', 'vessels', 'nerves'].filter((k) => s[k].strokes)
    .map((k) => `${k} ${s[k].strokes} (${s[k].deepest.toFixed(1)} mm)`);
  $('#log-out').textContent = `Last stroke: ${volumeText(took)} of bone`
    + (last.torn ? `; opened ${Math.round(last.torn)} mm² of dura` : '')
    + (last.freed >= 50 ? `, ${volumeText(last.freed)} came free` : '') // crumbs go unmentioned
    + (last.blocked ? ', stopped by thick bone' : '')
    + (seen.length ? `; reached ${seen.join(', ')}.` : '; nothing touched.')
    + `\n${s.strokes} stroke${s.strokes === 1 ? '' : 's'} in all. `
    + (classes.length ? `Strokes that reached, and deepest: ${classes.join(', ')}.` : 'No soft tissue reached.')
    + (s.hidden ? ` ${s.hidden} more on structures not displayed.` : '');
}
log.onchange = syncLogUI;
$('#log-clear').addEventListener('click', () => log.clear());
$('#log-save').addEventListener('click', () => {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([log.json()], { type: 'application/json' }));
  a.download = `pterion-log-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
});
$('#restore-all').addEventListener('click', restoreAll);
$('#click-removes').addEventListener('change', (e) => { state.clickRemoves = e.target.checked; });

function setSidebarOpen(open) {
  $('#app').classList.toggle('no-sidebar', !open);
  $('#sidebar-toggle').setAttribute('aria-expanded', String(open));
  const sb = $('#sidebar');
  if (sb) { sb.inert = !open; sb.setAttribute('aria-hidden', String(!open)); }
  const bd = $('#sidebar-backdrop');
  if (bd) bd.hidden = !open;
}
$('#sidebar-toggle').addEventListener('click', () => setSidebarOpen($('#app').classList.contains('no-sidebar')));
$('#sidebar-close')?.addEventListener('click', () => setSidebarOpen(false));
$('#sidebar-backdrop')?.addEventListener('click', () => setSidebarOpen(false));
setSidebarOpen(window.innerWidth >= 960);

$('#sec-close')?.addEventListener('click', () => setSection(false));
$('#sec-more-toggle')?.addEventListener('click', (e) => {
  const open = $('#section').classList.toggle('sec-expanded');
  e.currentTarget.setAttribute('aria-expanded', String(open));
  e.currentTarget.textContent = open ? 'Less' : 'More';
});

function setLogOpen(open) {
  const pop = $('#log-popover'), btn = $('#log-toggle');
  if (!pop || !btn) return;
  pop.hidden = !open;
  btn.setAttribute('aria-expanded', String(open));
}
$('#log-toggle')?.addEventListener('click', () => setLogOpen($('#log-popover').hidden));
$('#log-close')?.addEventListener('click', () => setLogOpen(false));

function applyTheme(theme) {
  document.documentElement.dataset.theme = theme;
  try { localStorage.setItem('pterion-theme', theme); } catch { /* private window */ }
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', theme === 'dark' ? '#080B10' : '#F3EFE4');
  for (const b of document.querySelectorAll('.theme-switch [data-theme-value]')) {
    b.setAttribute('aria-pressed', String(b.dataset.themeValue === theme));
  }
}
applyTheme(document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light');
for (const sw of document.querySelectorAll('.theme-switch')) {
  sw.addEventListener('click', (e) => {
    const b = e.target.closest('[data-theme-value]');
    if (b) applyTheme(b.dataset.themeValue);
  });
}

window.addEventListener('keydown', (e) => {
  if (e.target.matches('input:not([type=checkbox]):not([type=range]), textarea, select') || document.body.dataset.screen !== 'app') return;
  const s = state.section;
  if (e.code === 'Space') {
    if (keyboardFocus && e.target.matches('button, a, summary, input[type=checkbox]')) return;
    e.preventDefault();
    if (!spaceDown) { spaceDown = true; syncModKeys(); }
    return;
  }
  switch (e.key) {
    case '/':
      if (!state.compete) { setSidebarOpen(true); $('#search').focus(); }
      break;
    case 'Delete': case 'Backspace':
      if (arrowMode && arrows.length) { removeArrow(arrows[arrows.length - 1]); break; } // drawing arrows: the last one goes
      if (state.selected) removeParts([state.selected]);
      break;
    case 'h': case 'H':
      if (state.selected) removeParts([state.selected]);
      break;
    case 'a': case 'A': if (!state.compete) setArrowMode(!arrowMode); break;
    case 'z': case 'Z': undoRemove(); break;
    case 'Escape':
      if ($('#log-popover') && !$('#log-popover').hidden) setLogOpen(false);
      else if (window.innerWidth <= 960 && !$('#app').classList.contains('no-sidebar')) setSidebarOpen(false);
      else if (state.tool !== 'pointer') setTool('pointer');
      else if (arrowMode) setArrowMode(false);
      else setSelected(null);
      break;
    case 'k': case 'K': setTool(state.tool === 'craniotome' ? 'pointer' : 'craniotome'); break;
    case 'b': case 'B': setTool(state.tool === 'burr' ? 'pointer' : 'burr'); break;
    case 'd': case 'D': setTool(state.tool === 'knife' ? 'pointer' : 'knife'); break;
    case 'u': case 'U': setTool(state.tool === 'aspirator' ? 'pointer' : 'aspirator'); break;
    case 'p': case 'P': setTool(state.tool === 'bipolar' ? 'pointer' : 'bipolar'); break;
    case 'v': case 'V': setLayers({ vessels: !state.layers.vessels }); break;
    case 'm': case 'M': toggleMajorOnly(); break;
    case 'r': case 'R': if (s.on) setDragMode(s.drag === 'plane' ? 'view' : 'plane'); break;
    case 'c': case 'C': setSection(!s.on); break;
    case 'f': case 'F': if (s.on) faceCut(); break;
    case 'ArrowUp': case 'ArrowDown':
      if (!s.on) return;
      moveSlice((e.key === 'ArrowUp' ? 1 : -1) * (e.shiftKey ? 5 : 1));
      break;
    default: return;
  }
  e.preventDefault();
});

// ---------------------------------------------------------------- main loop

const isHighlightBone = (p) => !!p && p.solid && p.mesh.visible;
const maskHidden = [outline, gizmo, highlight.selected.line, highlight.hovered.line, edgePass];

/** Draw the id mask; `prepare` also initializes its shaders before the first highlight. */
function renderHighlightMask(prepare = false) {
  const needed = isHighlightBone(state.selected) || isHighlightBone(state.hovered);
  edgePass.visible = false;
  if (!needed && !prepare) return;
  const was = maskHidden.map((o) => o.visible);
  for (const o of maskHidden) o.visible = false;
  const sNeed = renderer.shadowMap.needsUpdate;
  renderer.shadowMap.needsUpdate = false; // shading is irrelevant here
  maskUniforms.uMaskOn.value = 1;
  camera.layers.disable(VESSEL_LAYER);
  renderer.setRenderTarget(maskTarget);
  renderer.clear();
  renderer.render(scene, camera);
  renderer.setRenderTarget(null);
  camera.layers.enable(VESSEL_LAYER);
  maskUniforms.uMaskOn.value = 0;
  renderer.shadowMap.needsUpdate = sNeed;
  maskHidden.forEach((o, i) => { o.visible = was[i]; });
  edgePass.visible = needed;
}

// ---------------------------------------------------------------- what a phone need not draw
//
// A phone's graphics chip works through every triangle it is sent, seen or not: with the whole head
// (some three million) a Pixel 10 Pro drew 35 frames a second, and 60 with what follows. So on a phone, while the skull is whole and seen from outside, nothing
// inside it is drawn; while the dura is whole, nothing under it; and while the surface of the
// brain is whole, nothing deep in it (the white matter, nuclei and ventricles). Whole means every
// bone (dura, cortex) that the atlas opens with is on show and uncut, opaque, with no
// cross-section. Not from below, where the foramen magnum looks in; the brainstem, which passes
// through it, is always drawn. On every device the sheet of pia is left out: the tools need it, but
// what is seen of the pia is the surface of the cortex (injectResect, injectUnderside).
const sealSkull = [], sealDura = [], sealBrain = [], wholeBone = [], wholeDura = [], wholeCortex = [], pias = [];
let skullBox = null, sealedAs = -1, noSeal = false; // noSeal: draw everything, to compare
function sealSetup(box) {
  pias.push(...parts.filter((p) => p.kind === 'pia'));
  if (!LOW_POWER) return;
  skullBox = box.clone().expandByScalar(4);
  for (const p of parts) {
    const inside = ['dura', 'brain', 'pia', 'ventricle'].includes(p.kind) || p.zone === 'skull';
    // In sight through the foramen magnum and the cribriform plate: the brainstem, what runs low
    // beside it, and the olfactory filaments.
    const through = p.group === 'Brainstem' || p.group === 'Spinal cord' || p.group === 'CN I Olfactory'
      || (p.kind === 'pia' && /brainstem/i.test(p.name))
      || ((p.vessel || p.kind === 'nerve') && p.mesh.geometry.boundingBox.min.y < -30);
    // The dura of the vault, the sinuses and the meningeal vessels on the dura's outside show
    // through the gaps of the skull's sutures and foramina, and through any opening in it.
    const onDura = p.kind === 'dura' || p.group === 'Dural venous sinuses' || /meningeal/i.test(p.name);
    if (inside && !through) {
      if (!onDura) sealDura.push(p);
      if (!onDura || (p.kind === 'dura' && !/vault/i.test(p.name))) sealSkull.push(p);
    }
    if (p.kind === 'bone' && startsOn(p)) wholeBone.push(p);
    if (p.kind === 'dura' && p.group !== 'Dural venous sinuses' && startsOn(p)) wholeDura.push(p);
    if (p.kind === 'brain' && p.group !== 'Brainstem' && p.matKey === 'grey' && startsOn(p)) wholeCortex.push(p);
    if ((p.kind === 'brain' && p.matKey !== 'grey' || p.kind === 'ventricle') && !through) sealBrain.push(p);
  }
}
//
// Once the dura is cut, what lies under it can be seen only through the cuts. So anything inside
// whose outline on the screen misses the outline of the cut dura is left out as well. That test
// is the boxes' corners projected, so it errs on the side of drawing.
const NONE = [], offLists = [], behindBone = [], vCorner = new THREE.Vector3(), openBox = new THREE.Box3();
/** The screen rectangle (normalized device coordinates) a box covers, or null if it reaches behind the camera. */
function screenRect(box, cam, out) {
  out[0] = out[1] = Infinity; out[2] = out[3] = -Infinity;
  for (let i = 0; i < 8; i++) {
    vCorner.set(i & 1 ? box.max.x : box.min.x, i & 2 ? box.max.y : box.min.y, i & 4 ? box.max.z : box.min.z);
    vCorner.applyMatrix4(cam.matrixWorldInverse);
    if (vCorner.z > -cam.near) return null;
    vCorner.applyMatrix4(cam.projectionMatrix);
    out[0] = Math.min(out[0], vCorner.x); out[1] = Math.min(out[1], vCorner.y);
    out[2] = Math.max(out[2], vCorner.x); out[3] = Math.max(out[3], vCorner.y);
  }
  return out;
}
const openRect = [0, 0, 0, 0], partRect = [0, 0, 0, 0];
function unseen(cam) {
  let level = 0;
  offLists.length = 0;
  if (!loaded || noSeal) return offLists;
  offLists.push(pias);
  if (skullBox && !state.section.on && state.boneOpacity >= 1 && !skullBox.containsPoint(cam.position)
    && cam.position.y - controls.target.y > -0.3 * cam.position.distanceTo(controls.target)) {
    if (wholeBone.every((p) => p.shown) && wholeDura.every((p) => p.shown)) {
      level = carve.active || torn.active ? 2 : 3;
      // Inside the skull and out of sight of the cut dura (or, while it is whole, all of it).
      behindBone.length = 0;
      openBox.makeEmpty();
      if (torn.active) openBox.copy(torn.bounds);
      const open = openBox.isEmpty() ? null : screenRect(openBox.expandByScalar(3), cam, openRect);
      if (openBox.isEmpty() || open) {
        for (const p of sealSkull) {
          if (!p.mesh.visible) continue;
          const r = open && screenRect(p.mesh.geometry.boundingBox, cam, partRect);
          if (!open || (r && (r[2] < open[0] || r[0] > open[2] || r[3] < open[1] || r[1] > open[3]))) behindBone.push(p);
        }
        offLists.push(behindBone);
      }
    }
    if (!resect.active && wholeCortex.every((p) => p.shown)) {
      offLists.push(sealBrain);
      if (!level) level = 1;
    }
  }
  if (level !== sealedAs) { sealedAs = level; invalidateShadows(); }
  return offLists;
}
/** Show the inner side of the brain's surface on the parts that something has been taken from, or from beside. */
const takenBox = new THREE.Box3();
function syncUndersides() {
  const any = !!resect && resect.active && !resect.bounds.isEmpty() && !bony();
  if (any) takenBox.copy(resect.bounds).expandByScalar(2);
  for (const p of parts) if (p.under) p.under.visible = any && takenBox.intersectsBox(p.mesh.geometry.boundingBox);
}
const drawScene = renderer.render.bind(renderer), sealed = [];
renderer.render = (s, cam) => {
  if (duraEdge) duraEdge.sync(VOXEL);
  flushVolumes();
  if (s === scene) {
    syncUndersides();
    for (const list of unseen(cam)) for (const p of list) if (p.mesh.visible) { p.mesh.visible = false; sealed.push(p.mesh); }
  }
  try { drawScene(s, cam); } finally {
    for (const m of sealed) m.visible = true;
    sealed.length = 0;
  }
};

function frame(now) {
  requestAnimationFrame(frame);
  if (anim) stepAnim(now); else controls.update();
  if (pointer.pending && !anim && !planeDrag && !panDrag && !pinchDrag && !modActive() && !toolDrag && !rollDrag) updateHover();
  if (dirty) {
    dirty = false;
    if (FULL_DPR > 1 && !slowGpu && !interactDpr) {
      const dt = now - lastFrameAt;
      if (lastFrameAt && dt > 28 && dt < 2000) {
        if (++slowStreak >= 3) slowGpu = true;
      } else {
        slowStreak = 0;
      }
      lastFrameAt = now;
    }
    if (bandStale) syncBand();
    if (hlDirty) updateHighlightCut();
    renderHighlightMask();
    renderer.render(scene, camera);
    framesDrawn++;
    drawnAt = performance.now();
    updateOrient();
    drawArrows();
  }
}

syncLayerUI();
syncSectionUI();
syncToolUI();
controls.update();
requestAnimationFrame(frame);
const ready = load();
ready.catch((err) => {
  console.error(err);
  const hint = location.protocol === 'file:' ? ' Serve this folder over http, for example: python3 -m http.server' : ' Try reloading the page.';
  $('#loading-text').textContent = `Could not load the anatomy data (${err.message}).${hint}`;
});

// Handy when poking at the scene from the browser console.
window.atlas = {
  state, parts, scene, camera, controls, renderer, flyTo, faceCut, setSection, planeFromSliders, removeParts, setSelected,
  ready, hooks, openPreview, syncCarve, beginCompete, endStroke, setTool, setAdvanced, craniotomy, restoreBone, highlight, maskTarget, get carve() { return carve; },
  get torn() { return torn; },
  get resect() { return resect; }, get pial() { return pial; }, get coag() { return coag; }, bipolarTarget, closedAs, refreshVisibility, duraTakes, get brainGrid() { return brainGrid; }, get knifeLines() { return knifeLines; }, duraAt, brainTarget,
  /** Whether dura still drawn lies in front of the brain under a point of the screen (bone ignored). */
  duraLeftAt(clientX, clientY) {
    const r = canvas.getBoundingClientRect();
    ndc.set(((clientX - r.left) / r.width) * 2 - 1, -((clientY - r.top) / r.height) * 2 + 1);
    raycaster.setFromCamera(ndc, camera);
    const brain = brainRun(), o = raycaster.ray.origin, d = raycaster.ray.direction, limit = brain ? brain.t : Infinity;
    for (const p of parts) {
      if (p.kind !== 'dura' || !p.mesh.visible) continue;
      let left = false;
      bvhOf(p).anyHit(o.x, o.y, o.z, d.x, d.y, d.z, limit, (t) => {
        const q = vPick.copy(d).multiplyScalar(t).add(o);
        if (notClipped(q) && !torn.removedAt(q)) left = true;
        return false;
      });
      if (left) return true;
    }
    return false;
  },
  log, get grid() { return grid; }, get duraEdge() { return duraEdge; }, throughAt, entryNear, get sealedAs() { return sealedAs; }, set noSeal(v) { noSeal = !!v; }, lastLoss,
  /** What a burr of radius r at `at`, pointing along `dir`, would touch as things stand. */
  touching(at, r, dir) { const d = { contacts: new Map(), giving: [], torn: 0 }; touch(d, at, r, dir); return d.contacts; },
  renderNow() { if (bandStale) syncBand(); if (hlDirty) updateHighlightCut(); renderHighlightMask(); renderer.render(scene, camera); },
  /** Bone or dura has changed, or only the camera has moved: draw it in the next frame. */
  redraw(cut = true) { if (cut) { hlDirty = true; invalidateShadows(); } requestRender(); },
  /** The burr's ring, as while drilling, around a ball of radius r at a point of the head; with no point, put it away. */
  ring(at, r) {
    const p = at && vPick.copy(at).project(camera);
    if (!p || Math.abs(p.x) > 1 || Math.abs(p.y) > 1 || p.z > 1) { burrRing.setAttribute('visibility', 'hidden'); return; }
    burrRing.setAttribute('cx', (p.x + 1) / 2 * stage.clientWidth);
    burrRing.setAttribute('cy', (1 - p.y) / 2 * stage.clientHeight);
    burrRing.setAttribute('r', Math.max(4, r / mmPerPixel(camera.position.distanceTo(at))));
    burrRing.setAttribute('visibility', 'visible');
  },
  burrTarget, boneRunAt, softBarrier, toolRunAt,
  get flying() { return !!anim; },
  /** Teaching arrows: their world tips and tails, and the pen. */
  arrows: { get list() { return arrows.map(({ tip, tail }) => ({ tip, tail })); }, set: setArrowMode, clear: clearArrows, get on() { return arrowMode; } },
  /** Finish a camera move at once, without waiting for the frames it would take. */
  land() { if (anim) stepAnim(anim.start + anim.ms); },
};
