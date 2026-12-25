import * as THREE from 'three';

// Bone removed with the craniotome and burr is not cut out of the meshes. It is recorded in
// a voxel volume laid over the skull (one byte per cell, 0 = intact, 255 = removed) that the
// bone shaders sample: any bone fragment inside the removed region is discarded. Values ramp
// across the boundary, so with linear filtering the 0.5 level is a smooth surface rather than
// a staircase. The same array is read on the CPU for picking and for the tools themselves.

export const VOXEL = 0.8; // mm

// Phones and tablets have far less memory, for the page and for its graphics, than a computer, and
// a graphics chip that gives up on a long shader. There the canvas is drawn at fewer pixels, the
// shadows are coarser, and the cut walls are looked for in fewer, longer steps. The voxel grid stays
// the same everywhere: runs in Compete are recorded and scored against it. ?quality=low or
// ?quality=high overrides the guess.
const QUALITY = typeof location !== 'undefined' ? new URLSearchParams(location.search).get('quality') : null;
const NAV = typeof navigator !== 'undefined' ? navigator : {};
export const LOW_POWER = QUALITY === 'low' || (QUALITY !== 'high' && (
  /Android|iPhone|iPad|iPod|Mobile/i.test(NAV.userAgent || '')
  || (NAV.maxTouchPoints > 1 && /Macintosh/.test(NAV.userAgent || '')) // an iPad that says it is a Mac
  || (NAV.deviceMemory > 0 && NAV.deviceMemory <= 4)));
/** The most steps a cut-wall shader takes along a ray. */
const MARCH = LOW_POWER ? 96 : 200;
const MARCH_BRAIN = LOW_POWER ? 112 : 240;
// A cell of bone that came away in a piece cut free, rather than drilled (255). It looks the same;
// tools leave it as it is, and they never write it themselves.
export const LIFTED = 254;
const BARRED = 120; // see sphere

export const carveUniforms = {
  uCarveTex: { value: null },
  uCarveMin: { value: new THREE.Vector3() },
  uCarveInv: { value: new THREE.Vector3(1, 1, 1) },   // 1 / size of the volume in mm
  uCarveOn: { value: 0 },
};
/**
 * How much of each cell is bone, cut or not (255 = all of it), on the same grid as the cuts, and
 * the shares that count as inside. A little over half for the bone behind a cut face, or the face
 * stands proud; half at the face itself; less in the first wall pass, so that bone thinner than
 * a cell, such as the roof of the orbit, still counts. Much lower and faces appear in empty space.
 */
export const solidUniforms = { uSolidTex: { value: null }, uSolidMin: { value: 0.55 }, uThinMin: { value: 0.4 }, uEdgeMin: { value: 0.5 } };

export const CARVE_PARS = /* glsl */`
uniform highp sampler3D uCarveTex;
uniform vec3 uCarveMin;
uniform vec3 uCarveInv;
uniform float uCarveOn;
float carveAt(vec3 p) { return texture(uCarveTex, (p - uCarveMin) * uCarveInv).r; }
`;

/** Make a built-in material drop fragments that lie in removed bone. */
export function injectCarve(shader) {
  Object.assign(shader.uniforms, carveUniforms);
  shader.vertexShader = shader.vertexShader
    .replace('#include <common>', '#include <common>\nvarying vec3 vCarvePos;')
    .replace('#include <project_vertex>', '#include <project_vertex>\nvCarvePos = (modelMatrix * vec4(transformed, 1.0)).xyz;');
  shader.fragmentShader = shader.fragmentShader
    .replace('#include <common>', `#include <common>\nvarying vec3 vCarvePos;\n${CARVE_PARS}`)
    .replace('#include <clipping_planes_fragment>',
      '#include <clipping_planes_fragment>\nif (uCarveOn > 0.5 && carveAt(vCarvePos) > 0.5) discard;');
}

// Dura that a burr has opened is kept the same way, in a second volume on the same grid.
export const tornUniforms = {
  uTornTex: { value: null },
  uTornMin: { value: new THREE.Vector3() },
  uTornInv: { value: new THREE.Vector3(1, 1, 1) },
  uTornOn: { value: 0 },
};

/** Make a built-in material drop fragments of dura that is gone, and redden the edge that is left. */
export function injectTorn(shader) {
  Object.assign(shader.uniforms, tornUniforms);
  shader.vertexShader = shader.vertexShader
    .replace('#include <common>', '#include <common>\nvarying vec3 vTornPos;')
    .replace('#include <project_vertex>', '#include <project_vertex>\nvTornPos = (modelMatrix * vec4(transformed, 1.0)).xyz;');
  shader.fragmentShader = shader.fragmentShader
    .replace('#include <common>', `#include <common>
varying vec3 vTornPos;
uniform highp sampler3D uTornTex;
uniform vec3 uTornMin;
uniform vec3 uTornInv;
uniform float uTornOn;`)
    .replace('#include <clipping_planes_fragment>', `#include <clipping_planes_fragment>
float torn = uTornOn > 0.5 ? texture(uTornTex, (vTornPos - uTornMin) * uTornInv).r : 0.0;
if (torn > 0.5) discard;`)
    .replace('#include <color_fragment>', `#include <color_fragment>
diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.42, 0.05, 0.06), 0.75 * smoothstep(0.02, 0.4, torn));`);
}

// Until a volume is first written to, the shaders read one empty cell in its place. Each volume
// takes 14 MB of graphics memory (the brain's walls 28), which a phone cannot spare for tools that
// have not been used yet: it is sent to the graphics card the first time it holds anything.
const empties = new Map();
/** A 3D texture of one cell holding nothing, in this format (RedFormat or RGFormat). */
export function emptyVolume(format = THREE.RedFormat) {
  if (!empties.has(format)) {
    const t = new THREE.Data3DTexture(new Uint8Array(format === THREE.RGFormat ? 2 : 1), 1, 1, 1);
    t.format = format;
    t.type = THREE.UnsignedByteType;
    t.unpackAlignment = 1;
    t.needsUpdate = true;
    empties.set(format, t);
  }
  return empties.get(format);
}

// A stroke changes a volume many times between two frames: the dural knife, a few hundred times a
// second. The changes are gathered into one box per volume and sent once, just before the next
// frame is drawn (flushVolumes, called from main.js). The tools read the arrays here, never the
// textures, so nothing waits on that.
const volumes = new Set();

// The PowerVR driver of a Pixel 10 loses the graphics after some hundreds of changes to part of a 3D
// texture. Measured on a Pixel 10 Pro (Android 17, Chrome 159), one change and one draw a frame:
// a small box was lost after 155 to 398 changes in each of three runs, gl.finish() before each or
// not, and whole slices after 343; the whole volume sent every time was never lost, in 1,857
// changes over three runs. So there a volume that has changed is sent whole, once a frame.
let sendWhole = null;
function needsWhole(gl) {
  if (sendWhole === null) {
    if (gl.isContextLost()) return false; // it cannot say what it is just now
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    sendWhole = /PowerVR|Imagination/i.test(String(gl.getParameter(ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER)));
  }
  return sendWhole;
}
const wholeWaiting = new Map(); // texture -> renderer
/** Write cells of a 3D texture that is already on the graphics card, one or two bytes to a cell. */
function writeCells(renderer, tex, x, y, z, w, h, d, cells) {
  const gl = renderer.getContext();
  renderer.state.bindTexture(gl.TEXTURE_3D, renderer.properties.get(tex).__webglTexture);
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
  gl.texSubImage3D(gl.TEXTURE_3D, 0, x, y, z, w, h, d, tex.format === THREE.RGFormat ? gl.RG : gl.RED, gl.UNSIGNED_BYTE, cells);
  renderer.state.unbindTexture();
}
const onCard = (renderer, tex) => { const p = renderer.properties.get(tex); return !!p.__webglTexture && tex.version === p.__version; };
/**
 * Send a box of a 3D texture's cells (inclusive), which `cells()` copies out of its array, or, where
 * the driver cannot take part of a texture, the whole of it before the next frame.
 */
export function sendCells(renderer, tex, b, cells) {
  if (!onCard(renderer, tex)) { renderer.initTexture(tex); return; }
  if (needsWhole(renderer.getContext())) { wholeWaiting.set(tex, renderer); return; }
  writeCells(renderer, tex, b.x0, b.y0, b.z0, b.x1 - b.x0 + 1, b.y1 - b.y0 + 1, b.z1 - b.z0 + 1, cells());
}
/** When volume changes were last sent to the graphics card, for a report of a lost context. */
export const uploadTimes = [];
/** Send what every volume has gathered since the last frame. */
export function flushVolumes() {
  for (const v of volumes) v.flush();
  for (const [tex, renderer] of wholeWaiting) {
    const { data, width, height, depth } = tex.image;
    if (onCard(renderer, tex)) writeCells(renderer, tex, 0, 0, 0, width, height, depth, data);
    else renderer.initTexture(tex);
  }
  wholeWaiting.clear();
}

export class CarveVolume {
  /**
   * @param {THREE.Box3} box region of the model the tools may work in
   * @param uniforms the shader values this volume feeds: [texture, min, inverse size, on]
   * @param solid whether it also holds how much of each cell is bone (see solidUniforms)
   * @param onLive called once, when the volume is first written to (see emptyVolume)
   */
  constructor(box, { uniforms = Object.values(carveUniforms), solid = true, onLive = null } = {}) {
    this.min = box.min.clone().addScalar(-3);
    const size = box.max.clone().addScalar(3).sub(this.min);
    this.nx = Math.ceil(size.x / VOXEL);
    this.ny = Math.ceil(size.y / VOXEL);
    this.nz = Math.ceil(size.z / VOXEL);
    this.data = new Uint8Array(this.nx * this.ny * this.nz);
    this.texture = new THREE.Data3DTexture(this.data, this.nx, this.ny, this.nz);
    this.texture.format = THREE.RedFormat;
    this.texture.type = THREE.UnsignedByteType;
    this.texture.minFilter = this.texture.magFilter = THREE.LinearFilter;
    this.texture.unpackAlignment = 1;
    this.texture.needsUpdate = true;
    if (solid) {
      this.solid = new THREE.Data3DTexture(new Uint8Array(this.data.length), this.nx, this.ny, this.nz);
      this.solid.format = THREE.RedFormat;
      this.solid.type = THREE.UnsignedByteType;
      this.solid.minFilter = this.solid.magFilter = THREE.LinearFilter;
      this.solid.unpackAlignment = 1;
      this.solid.needsUpdate = true;
      solidUniforms.uSolidTex.value = emptyVolume();
    }
    this.active = false;          // anything removed at all
    this.bounds = new THREE.Box3(); // world box around everything removed so far
    this.pending = null;          // index box changed since the last frame, not yet sent
    volumes.add(this);
    this.op = null;               // undo record being filled

    const [tex, min, inv, on] = uniforms;
    this.on = on;
    this.texUniform = tex;
    this.live = false;
    this.onLive = onLive;
    tex.value = emptyVolume();
    min.value.copy(this.min);
    inv.value.set(1 / (this.nx * VOXEL), 1 / (this.ny * VOXEL), 1 / (this.nz * VOXEL));
  }

  /** Removed fraction 0..1 at a point in viewer space, with the same filtering as the GPU. */
  sample(x, y, z) {
    const fx = (x - this.min.x) / VOXEL - 0.5, fy = (y - this.min.y) / VOXEL - 0.5, fz = (z - this.min.z) / VOXEL - 0.5;
    const ix = Math.floor(fx), iy = Math.floor(fy), iz = Math.floor(fz);
    if (ix < 0 || iy < 0 || iz < 0 || ix >= this.nx - 1 || iy >= this.ny - 1 || iz >= this.nz - 1) return 0;
    const tx = fx - ix, ty = fy - iy, tz = fz - iz;
    const d = this.data, nx = this.nx, sl = nx * this.ny;
    const i = ix + iy * nx + iz * sl;
    const c00 = d[i] + (d[i + 1] - d[i]) * tx;
    const c10 = d[i + nx] + (d[i + nx + 1] - d[i + nx]) * tx;
    const c01 = d[i + sl] + (d[i + sl + 1] - d[i + sl]) * tx;
    const c11 = d[i + sl + nx] + (d[i + sl + nx + 1] - d[i + sl + nx]) * tx;
    const c0 = c00 + (c10 - c00) * ty, c1 = c01 + (c11 - c01) * ty;
    return (c0 + (c1 - c0) * tz) / 255;
  }

  removedAt(p) {
    return this.active && this.sample(p.x, p.y, p.z) > 0.5;
  }

  /** As removedAt, but as things stood before the operation now in progress began. */
  removedBefore(p) {
    const op = this.op;
    if (!op || !op.box) return this.removedAt(p);
    const x = Math.floor((p.x - this.min.x) / VOXEL), y = Math.floor((p.y - this.min.y) / VOXEL), z = Math.floor((p.z - this.min.z) / VOXEL);
    if (x < 0 || y < 0 || z < 0 || x >= this.nx || y >= this.ny || z >= this.nz) return false;
    const b = op.box;
    if (x >= b.x0 && x <= b.x1 && y >= b.y0 && y <= b.y1 && z >= b.z0 && z <= b.z1) {
      const w = b.x1 - b.x0 + 1, h = b.y1 - b.y0 + 1;
      return op.data[(x - b.x0) + (y - b.y0) * w + (z - b.z0) * w * h] > 127;
    }
    return this.data[x + y * this.nx + z * this.nx * this.ny] > 127;
  }

  /** Exact voxel index box (inclusive) covering `this.bounds`, or null if empty. */
  boundsBox() {
    if (this.bounds.isEmpty()) return null;
    const lo = this.bounds.min, hi = this.bounds.max, m = this.min;
    const b = {
      x0: Math.max(1, Math.floor((lo.x - m.x) / VOXEL)),
      y0: Math.max(1, Math.floor((lo.y - m.y) / VOXEL)),
      z0: Math.max(1, Math.floor((lo.z - m.z) / VOXEL)),
      x1: Math.min(this.nx - 2, Math.ceil((hi.x - m.x) / VOXEL) - 1),
      y1: Math.min(this.ny - 2, Math.ceil((hi.y - m.y) / VOXEL) - 1),
      z1: Math.min(this.nz - 2, Math.ceil((hi.z - m.z) / VOXEL) - 1),
    };
    return b.x0 > b.x1 || b.y0 > b.y1 || b.z0 > b.z1 ? null : b;
  }

  /** Voxel index box (inclusive) covering a world box, kept off the outer layer of cells. */
  indexBox(minX, minY, minZ, maxX, maxY, maxZ) {
    const lo = (v, m) => Math.max(1, Math.floor((v - m) / VOXEL - 0.5) - 1);
    const hi = (v, m, n) => Math.min(n - 2, Math.ceil((v - m) / VOXEL - 0.5) + 1);
    const b = {
      x0: lo(minX, this.min.x), y0: lo(minY, this.min.y), z0: lo(minZ, this.min.z),
      x1: hi(maxX, this.min.x, this.nx), y1: hi(maxY, this.min.y, this.ny), z1: hi(maxZ, this.min.z, this.nz),
    };
    return b.x0 > b.x1 || b.y0 > b.y1 || b.z0 > b.z1 ? null : b;
  }

  copyBox(b, src = this.data) {
    const w = b.x1 - b.x0 + 1, h = b.y1 - b.y0 + 1, dp = b.z1 - b.z0 + 1;
    const out = new Uint8Array(w * h * dp);
    const sl = this.nx * this.ny;
    let o = 0;
    for (let z = b.z0; z <= b.z1; z++) {
      for (let y = b.y0; y <= b.y1; y++) {
        const i = b.x0 + y * this.nx + z * sl;
        out.set(src.subarray(i, i + w), o);
        o += w;
      }
    }
    return out;
  }

  writeBox(b, src) {
    const w = b.x1 - b.x0 + 1;
    const sl = this.nx * this.ny;
    let o = 0;
    for (let z = b.z0; z <= b.z1; z++) {
      for (let y = b.y0; y <= b.y1; y++) {
        this.data.set(src.subarray(o, o + w), b.x0 + y * this.nx + z * sl);
        o += w;
      }
    }
  }

  // ---- undo: one record per stroke or craniotomy, holding the cells as they were before

  begin() { this.op = { box: null, data: null }; }

  /** Call before writing into `b`: keeps the old contents so the operation can be undone. */
  remember(b) {
    const op = this.op;
    if (!op) return;
    if (!op.box) { op.box = { ...b }; op.data = this.copyBox(b); return; }
    const o = op.box;
    if (b.x0 >= o.x0 && b.y0 >= o.y0 && b.z0 >= o.z0 && b.x1 <= o.x1 && b.y1 <= o.y1 && b.z1 <= o.z1) return;
    // Grow the saved box. Cells outside the old box have not been touched by this operation
    // yet, so their current contents are their original contents.
    const n = {
      x0: Math.min(o.x0, b.x0), y0: Math.min(o.y0, b.y0), z0: Math.min(o.z0, b.z0),
      x1: Math.max(o.x1, b.x1), y1: Math.max(o.y1, b.y1), z1: Math.max(o.z1, b.z1),
    };
    const data = this.copyBox(n);
    const nw = n.x1 - n.x0 + 1, nh = n.y1 - n.y0 + 1;
    const ow = o.x1 - o.x0 + 1, oh = o.y1 - o.y0 + 1, od = o.z1 - o.z0 + 1;
    let src = 0;
    for (let z = 0; z < od; z++) {
      for (let y = 0; y < oh; y++) {
        data.set(op.data.subarray(src, src + ow), (o.x0 - n.x0) + (y + o.y0 - n.y0) * nw + (z + o.z0 - n.z0) * nw * nh);
        src += ow;
      }
    }
    op.box = n; op.data = data;
  }

  /** Finish the operation; returns its undo record, or null if it changed nothing. */
  end() {
    const op = this.op;
    this.op = null;
    if (!op || !op.box) return null;
    const now = this.copyBox(op.box);
    for (let i = 0; i < now.length; i++) if (now[i] !== op.data[i]) return op;
    return null;
  }

  undo(renderer, op) {
    this.writeBox(op.box, op.data);
    this.upload(renderer, op.box);
  }

  clear(renderer) {
    const props = renderer.properties.get(this.texture);
    const hasTex = !!(props && props.__webglTexture && this.texture.version === props.__version);
    if (hasTex && this.active && !this.bounds.isEmpty()) {
      const lo = this.bounds.min, hi = this.bounds.max;
      const b = {
        x0: Math.max(0, Math.floor((lo.x - this.min.x) / VOXEL) - 2),
        y0: Math.max(0, Math.floor((lo.y - this.min.y) / VOXEL) - 2),
        z0: Math.max(0, Math.floor((lo.z - this.min.z) / VOXEL) - 2),
        x1: Math.min(this.nx - 1, Math.ceil((hi.x - this.min.x) / VOXEL) + 2),
        y1: Math.min(this.ny - 1, Math.ceil((hi.y - this.min.y) / VOXEL) + 2),
        z1: Math.min(this.nz - 1, Math.ceil((hi.z - this.min.z) / VOXEL) + 2),
      };
      const w = b.x1 - b.x0 + 1, sl = this.nx * this.ny;
      for (let z = b.z0; z <= b.z1; z++) {
        for (let y = b.y0; y <= b.y1; y++) {
          const i = b.x0 + y * this.nx + z * sl;
          this.data.fill(0, i, i + w);
        }
      }
      this.upload(renderer, b);
    } else if (this.active || (!hasTex && this.live)) {
      this.data.fill(0);
      this.texture.needsUpdate = true;
      if (this.live) renderer.initTexture(this.texture);
    }
    this.active = false;
    this.bounds.makeEmpty();
    this.on.value = 0;
    if (this.onChange) this.onChange(null);
  }

  // ---- keeping cuts between visits: only the part of the volume that has been cut is stored

  /** Everything needed to put the cuts back later, or null if there are none. */
  snapshot() {
    if (!this.active || this.bounds.isEmpty()) return null;
    const lo = this.bounds.min, hi = this.bounds.max;
    const box = this.indexBox(lo.x, lo.y, lo.z, hi.x, hi.y, hi.z);
    if (!box) return null;
    const data = this.copyBox(box);
    if (!data.some((v) => v > 0)) return null; // everything has been undone
    return { voxel: VOXEL, size: [this.nx, this.ny, this.nz], min: this.min.toArray(), box, data };
  }

  /** Put back cuts from snapshot(). Refused (false) if they were made on a different grid. */
  restore(renderer, saved) {
    const same = saved && saved.voxel === VOXEL && saved.data instanceof Uint8Array
      && saved.size.join() === [this.nx, this.ny, this.nz].join()
      && saved.min.every((v, i) => Math.abs(v - this.min.getComponent(i)) < 1e-3);
    const b = same && saved.box;
    if (!b || saved.data.length !== (b.x1 - b.x0 + 1) * (b.y1 - b.y0 + 1) * (b.z1 - b.z0 + 1)) return false;
    this.writeBox(b, saved.data);
    this.markChanged(b);
    this.upload(renderer, b);
    return true;
  }

  /** Send a changed box of cells to a 3D texture without re-uploading the whole volume. */
  uploadTex(renderer, tex, src, b) { sendCells(renderer, tex, b, () => this.copyBox(b, src)); }

  /** Send a changed box of carved cells to the GPU without re-uploading the whole volume. */
  upload(renderer, b) {
    this.goLive();
    this.renderer = renderer;
    if (this.onChange) this.onChange(b); // set by whatever follows the changes (DuraEdge)
    const p = this.pending;
    if (!p) { this.pending = { ...b }; return; }
    p.x0 = Math.min(p.x0, b.x0); p.y0 = Math.min(p.y0, b.y0); p.z0 = Math.min(p.z0, b.z0);
    p.x1 = Math.max(p.x1, b.x1); p.y1 = Math.max(p.y1, b.y1); p.z1 = Math.max(p.z1, b.z1);
  }

  /** Send the cells gathered by upload() since the last frame, in one go. */
  flush() {
    const b = this.pending;
    if (!b) return;
    this.pending = null;
    this.uploadTex(this.renderer, this.texture, this.data, b);
    const now = performance.now();
    uploadTimes.push(now);
    while (uploadTimes.length && (uploadTimes.length > 400 || uploadTimes[0] < now - 2000)) uploadTimes.shift();
  }

  /** From now on the shaders read this volume itself, not an empty stand-in (see emptyVolume). */
  goLive() {
    if (this.live) return;
    this.live = true;
    this.texUniform.value = this.texture;
    if (this.solid) solidUniforms.uSolidTex.value = this.solid;
    if (this.onLive) this.onLive();
  }

  /** Send a changed box of bone occupancy cells to the GPU without re-uploading the whole volume. */
  uploadSolid(renderer, b) { if (this.solid) this.uploadTex(renderer, this.solid, this.solid.image.data, b); }

  markChanged(b) {
    this.goLive();
    this.active = true;
    this.on.value = 1;
    const m = this.min;
    this.bounds.expandByPoint(new THREE.Vector3(m.x + b.x0 * VOXEL, m.y + b.y0 * VOXEL, m.z + b.z0 * VOXEL));
    this.bounds.expandByPoint(new THREE.Vector3(m.x + (b.x1 + 1) * VOXEL, m.y + (b.y1 + 1) * VOXEL, m.z + (b.z1 + 1) * VOXEL));
  }

  /**
   * Remove a ball of bone (the burr). Returns the changed index box, or null. `barred(x, y, z)`: whether something
   * stands between the tool and that point. A cell there stays, but at just under half, so that what is taken
   * reaches all the way to what bars it and no skin is left on it.
   */
  sphere(renderer, c, r, barred = null) {
    const pad = 2 * VOXEL;
    const b = this.indexBox(c.x - r - pad, c.y - r - pad, c.z - r - pad, c.x + r + pad, c.y + r + pad, c.z + r + pad);
    if (!b) return null;
    this.remember(b);
    const d = this.data, sl = this.nx * this.ny;
    for (let z = b.z0; z <= b.z1; z++) {
      const dz = this.min.z + (z + 0.5) * VOXEL - c.z;
      for (let y = b.y0; y <= b.y1; y++) {
        const dy = this.min.y + (y + 0.5) * VOXEL - c.y;
        let i = b.x0 + y * this.nx + z * sl;
        for (let x = b.x0; x <= b.x1; x++, i++) {
          const dx = this.min.x + (x + 0.5) * VOXEL - c.x;
          let v = 127.5 + (r - Math.sqrt(dx * dx + dy * dy + dz * dz)) * (127.5 / VOXEL);
          if (barred && v > BARRED && d[i] < v && barred(c.x + dx, c.y + dy, c.z + dz)) v = BARRED;
          if (v > d[i] && d[i] !== LIFTED) d[i] = v >= LIFTED ? 255 : v;
        }
      }
    }
    this.markChanged(b);
    this.upload(renderer, b);
    return b;
  }

  /**
   * Remove everything within `r` of the line from a to b: one step of a craniotome cut, taken
   * along the line of sight through the thickness of the bone. Returns the changed index box.
   */
  capsule(renderer, a, b, r) {
    const pad = r + 2 * VOXEL;
    const box = this.indexBox(
      Math.min(a.x, b.x) - pad, Math.min(a.y, b.y) - pad, Math.min(a.z, b.z) - pad,
      Math.max(a.x, b.x) + pad, Math.max(a.y, b.y) + pad, Math.max(a.z, b.z) + pad,
    );
    if (!box) return null;
    this.remember(box);
    const ex = b.x - a.x, ey = b.y - a.y, ez = b.z - a.z;
    const len2 = ex * ex + ey * ey + ez * ez || 1;
    const d = this.data, sl = this.nx * this.ny, k = 127.5 / VOXEL;
    for (let z = box.z0; z <= box.z1; z++) {
      const pz = this.min.z + (z + 0.5) * VOXEL - a.z;
      for (let y = box.y0; y <= box.y1; y++) {
        const py = this.min.y + (y + 0.5) * VOXEL - a.y;
        let i = box.x0 + y * this.nx + z * sl;
        for (let x = box.x0; x <= box.x1; x++, i++) {
          const px = this.min.x + (x + 0.5) * VOXEL - a.x;
          let t = (px * ex + py * ey + pz * ez) / len2;
          t = t < 0 ? 0 : t > 1 ? 1 : t;
          const qx = px - t * ex, qy = py - t * ey, qz = pz - t * ez;
          const v = 127.5 + (r - Math.sqrt(qx * qx + qy * qy + qz * qz)) * k;
          if (v > d[i] && d[i] !== LIFTED) d[i] = v >= LIFTED ? 255 : v;
        }
      }
    }
    this.markChanged(box);
    this.upload(renderer, box);
    return box;
  }

  /** Remove a disc: what lies within `r` of the line from a to b and between its two ends. Returns the changed index box. */
  disc(renderer, a, b, r) {
    const pad = r + 2 * VOXEL;
    const box = this.indexBox(
      Math.min(a.x, b.x) - pad, Math.min(a.y, b.y) - pad, Math.min(a.z, b.z) - pad,
      Math.max(a.x, b.x) + pad, Math.max(a.y, b.y) + pad, Math.max(a.z, b.z) + pad,
    );
    if (!box) return null;
    this.remember(box);
    const len = a.distanceTo(b) || 1, ex = (b.x - a.x) / len, ey = (b.y - a.y) / len, ez = (b.z - a.z) / len;
    const d = this.data, k = 127.5 / VOXEL;
    for (let z = box.z0; z <= box.z1; z++) {
      const pz = this.min.z + (z + 0.5) * VOXEL - a.z;
      for (let y = box.y0; y <= box.y1; y++) {
        const py = this.min.y + (y + 0.5) * VOXEL - a.y;
        let i = box.x0 + y * this.nx + z * this.nx * this.ny;
        for (let x = box.x0; x <= box.x1; x++, i++) {
          const px = this.min.x + (x + 0.5) * VOXEL - a.x;
          const t = px * ex + py * ey + pz * ez;
          const out = Math.sqrt(Math.max(0, px * px + py * py + pz * pz - t * t));
          const v = 127.5 + Math.min(r - out, t, len - t) * k;
          if (v > d[i] && d[i] !== LIFTED) d[i] = v >= LIFTED ? 255 : v;
        }
      }
    }
    this.markChanged(box);
    this.upload(renderer, box);
    return box;
  }

  /**
   * Remove the listed cells outright: a piece of bone that has been cut free. `box` bounds them.
   * `lifted`: it came away as a piece worth the name, so the bone still standing in it is marked
   * LIFTED rather than drilled (Compete scores the two apart).
   */
  removeCells(renderer, cells, box, lifted = false) {
    this.remember(box);
    const d = this.data;
    for (let i = 0; i < cells.length; i++) {
      const k = cells[i];
      if (d[k] !== LIFTED) d[k] = lifted && d[k] <= 127 ? LIFTED : 255;
    }
    this.markChanged(box);
    this.upload(renderer, box);
  }

  /**
   * Write a box of cells from a function of each cell's centre in viewer space, which gives the new
   * value (0 to 255) or 0 to leave the cell as it is; a cell is only ever raised. Returns whether
   * anything changed.
   */
  paint(renderer, b, value) {
    this.remember(b);
    const d = this.data, sl = this.nx * this.ny;
    let wrote = false;
    for (let z = b.z0; z <= b.z1; z++) {
      const wz = this.min.z + (z + 0.5) * VOXEL;
      for (let y = b.y0; y <= b.y1; y++) {
        const wy = this.min.y + (y + 0.5) * VOXEL;
        let i = b.x0 + y * this.nx + z * sl;
        for (let x = b.x0; x <= b.x1; x++, i++) {
          const v = value(this.min.x + (x + 0.5) * VOXEL, wy, wz);
          if (v > d[i] && d[i] !== LIFTED) { d[i] = Math.min(255, v); wrote = true; }
        }
      }
    }
    if (!wrote) return false;
    this.markChanged(b);
    this.upload(renderer, b);
    return true;
  }

  /**
   * Remove the bone under a loop drawn on screen (the craniotome).
   * @param cam        camera the loop was drawn through
   * @param loop       loop corners as [tx, ty] = view-space x/depth, y/depth
   * @param depthAt    (tx, ty) => [near, far] view depths bounding the bone to take, or null
   */
  prism(renderer, cam, loop, depthAt) {
    // 2D signed distance to the loop (positive inside) on a grid, in the same tx, ty units.
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const [x, y] of loop) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); }
    const margin = 0.06 * Math.max(x1 - x0, y1 - y0) + 1e-4;
    x0 -= margin; y0 -= margin; x1 += margin; y1 += margin;
    // Inside means inside the union of everything the line went round (non-zero winding), so
    // where the line crosses itself the lobes add up and no island is left between them.
    const n = loop.length;
    const inside = (px, py) => {
      let w = 0;
      for (let k = 0, m = n - 1; k < n; m = k++) {
        const ax = loop[m][0], ay = loop[m][1], bx = loop[k][0], by = loop[k][1];
        const left = (bx - ax) * (py - ay) - (px - ax) * (by - ay);
        if (ay <= py) { if (by > py && left > 0) w++; } else if (by <= py && left < 0) w--;
      }
      return w !== 0;
    };
    // The outline of that union: points along the line that have inside on one side only.
    // Stretches of line that run through the interior are not part of it.
    const size = Math.max(x1 - x0, y1 - y0);
    const step = size / 300, eps = size * 1e-3;
    const edge = [];
    for (let k = 0, m = n - 1; k < n; m = k++) {
      const ax = loop[m][0], ay = loop[m][1], ex = loop[k][0] - ax, ey = loop[k][1] - ay;
      const len = Math.hypot(ex, ey);
      if (!len) continue;
      const nx = -ey / len * eps, ny = ex / len * eps;
      for (let i = 0, c = Math.ceil(len / step); i < c; i++) {
        const px = ax + ex * (i + 0.5) / c, py = ay + ey * (i + 0.5) / c;
        if (inside(px + nx, py + ny) !== inside(px - nx, py - ny)) edge.push(px, py);
      }
    }
    if (!edge.length) return null;
    const S = 160;
    const sdf = new Float32Array(S * S);
    for (let j = 0; j < S; j++) {
      const py = y0 + (y1 - y0) * j / (S - 1);
      for (let i = 0; i < S; i++) {
        const px = x0 + (x1 - x0) * i / (S - 1);
        let best = Infinity;
        for (let e = 0; e < edge.length; e += 2) {
          const qx = px - edge[e], qy = py - edge[e + 1];
          const dd = qx * qx + qy * qy;
          if (dd < best) best = dd;
        }
        sdf[i + j * S] = (inside(px, py) ? 1 : -1) * Math.sqrt(best);
      }
    }
    const sdfAt = (tx, ty) => {
      const fx = (tx - x0) / (x1 - x0) * (S - 1), fy = (ty - y0) / (y1 - y0) * (S - 1);
      if (fx < 0 || fy < 0 || fx > S - 1 || fy > S - 1) return -1;
      const ix = Math.min(S - 2, Math.floor(fx)), iy = Math.min(S - 2, Math.floor(fy));
      const ux = fx - ix, uy = fy - iy, o = ix + iy * S;
      const a = sdf[o] + (sdf[o + 1] - sdf[o]) * ux, b = sdf[o + S] + (sdf[o + S + 1] - sdf[o + S]) * ux;
      return a + (b - a) * uy;
    };

    // Bone depth under the loop, sampled on a coarse grid and filled in where a ray missed.
    const G = 18;
    const near = new Float32Array(G * G).fill(NaN), far = new Float32Array(G * G).fill(NaN);
    const cell = Math.max(x1 - x0, y1 - y0) / (G - 1);
    let any = false;
    for (let j = 0; j < G; j++) {
      for (let i = 0; i < G; i++) {
        const tx = x0 + (x1 - x0) * i / (G - 1), ty = y0 + (y1 - y0) * j / (G - 1);
        if (sdfAt(tx, ty) < -1.5 * cell) continue;
        const d = depthAt(tx, ty);
        if (d) { near[i + j * G] = d[0]; far[i + j * G] = d[1]; any = true; }
      }
    }
    if (!any) return null;
    for (let pass = 0; pass < 2 * G; pass++) {
      let missing = false;
      const nn = near.slice(), ff = far.slice();
      for (let j = 0; j < G; j++) {
        for (let i = 0; i < G; i++) {
          const o = i + j * G;
          if (!Number.isNaN(near[o])) continue;
          let sn = 0, sf = 0, c = 0;
          for (const [di, dj] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
            const a = i + di, b = j + dj;
            if (a < 0 || b < 0 || a >= G || b >= G || Number.isNaN(near[a + b * G])) continue;
            sn += near[a + b * G]; sf += far[a + b * G]; c++;
          }
          if (c) { nn[o] = sn / c; ff[o] = sf / c; } else missing = true;
        }
      }
      near.set(nn); far.set(ff);
      if (!missing) break;
    }
    const gridAt = (g, tx, ty) => {
      const fx = clamp01((tx - x0) / (x1 - x0)) * (G - 1), fy = clamp01((ty - y0) / (y1 - y0)) * (G - 1);
      const ix = Math.min(G - 2, Math.floor(fx)), iy = Math.min(G - 2, Math.floor(fy));
      const ux = fx - ix, uy = fy - iy, o = ix + iy * G;
      const a = g[o] + (g[o + 1] - g[o]) * ux, b = g[o + G] + (g[o + G + 1] - g[o + G]) * ux;
      return a + (b - a) * uy;
    };

    // World box of the cut: the loop's bounds pushed out to the nearest and farthest depth.
    const FRONT = 6, BACK = 2; // mm taken beyond the measured bone, outward and inward
    let dMin = Infinity, dMax = -Infinity;
    for (let o = 0; o < G * G; o++) {
      if (Number.isNaN(near[o])) continue;
      dMin = Math.min(dMin, near[o]); dMax = Math.max(dMax, far[o]);
    }
    dMin = Math.max(1, dMin - FRONT); dMax += BACK;
    const wb = new THREE.Box3();
    const v = new THREE.Vector3();
    for (const d of [dMin, dMax]) {
      for (const [tx, ty] of [[x0, y0], [x1, y0], [x0, y1], [x1, y1]]) {
        wb.expandByPoint(v.set(tx * d, ty * d, -d).applyMatrix4(cam.matrixWorld));
      }
    }
    const b = this.indexBox(wb.min.x, wb.min.y, wb.min.z, wb.max.x, wb.max.y, wb.max.z);
    if (!b) return null;
    this.remember(b);

    const e = cam.matrixWorldInverse.elements;
    const d8 = this.data, sl = this.nx * this.ny, k = 127.5 / VOXEL;
    let wrote = false;
    for (let z = b.z0; z <= b.z1; z++) {
      const wz = this.min.z + (z + 0.5) * VOXEL;
      for (let y = b.y0; y <= b.y1; y++) {
        const wy = this.min.y + (y + 0.5) * VOXEL;
        let i = b.x0 + y * this.nx + z * sl;
        for (let x = b.x0; x <= b.x1; x++, i++) {
          const wx = this.min.x + (x + 0.5) * VOXEL;
          const depth = -(e[2] * wx + e[6] * wy + e[10] * wz + e[14]);
          if (depth < dMin - 2 || depth > dMax + 2) continue;
          const tx = (e[0] * wx + e[4] * wy + e[8] * wz + e[12]) / depth;
          const ty = (e[1] * wx + e[5] * wy + e[9] * wz + e[13]) / depth;
          const side = sdfAt(tx, ty) * depth; // mm inside the loop
          if (side < -VOXEL) continue;
          const along = Math.min(depth - (gridAt(near, tx, ty) - FRONT), gridAt(far, tx, ty) + BACK - depth);
          const val = 127.5 + Math.min(side, along) * k;
          if (val > d8[i] && d8[i] !== LIFTED) { d8[i] = val >= LIFTED ? 255 : val; wrote = true; }
        }
      }
    }
    if (!wrote) return null;
    this.markChanged(b);
    this.upload(renderer, b);
    return b;
  }
}

const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);

// ---------------------------------------------------------------- cut walls
//
// Discarding fragments leaves the bone looking like a hollow shell at the edge of a hole. The
// walls of the hole are drawn by a second pass over the bone's back faces: where the stencil
// count says the view ray enters solid bone through a removed region, the shader walks from
// the back face toward the eye until it reaches the removed region and shades that point. The
// count takes in every bone on the ray, so it can be non-zero because of another one: the walk
// gives up if it leaves the bone first.
//
// That count is zero where bone is left standing between two cuts: the ray goes in through one
// hole and out through another, so neither face of the bone is there to be counted, and on its
// own this pass would leave the two tables with nothing between them. A further pass
// (`between`) covers that. It needs no count: it walks every back face, whether that has been
// cut away or not, and takes the cut surface nearest the eye that has bone behind it, looking
// up where bone is in a second volume (solidUniforms). That volume is only as fine as the
// grid and misses bone much thinner than a cell, so the first pass, which follows the real
// surface, still draws all that it can.

// Shared by every wall material, so one update reaches them all.
export const wallUniforms = {
  uBoxMin: { value: new THREE.Vector3() },
  uBoxMax: { value: new THREE.Vector3() },
  uClip: { value: new THREE.Vector4() },   // kept side: dot(xyz, p) + w >= 0
  uClipOn: { value: 0 },
  uKeyDir: { value: new THREE.Vector3(0, 1, 0) },
  uTexel: { value: VOXEL },
};

/**
 * @param maskOn  shared uniform: 1 while the highlight mask is being rendered
 * @param maskId  what this material writes into the mask
 * @param tint    colour mixed over the wall (for a highlighted bone), with its strength
 * @param between true for the pass that draws bone left between two cuts
 */
export function wallMaterial(maskOn, maskId = 0, tint = 0xffffff, tintAmount = 0, between = false) {
  return new THREE.ShaderMaterial({
    side: THREE.BackSide,
    defines: between ? { BETWEEN: 1 } : {},
    uniforms: {
      ...carveUniforms,
      ...solidUniforms,
      ...wallUniforms,
      uColor: { value: new THREE.Color(0xb98a60) },
      uDeep: { value: new THREE.Color(0x7a3d2f) },
      uTint: { value: new THREE.Color(tint) },
      uTintAmount: { value: tintAmount },
      uMaskOn: maskOn,
      uMaskId: { value: maskId },
    },
    stencilWrite: !between, stencilRef: 0, stencilFunc: THREE.NotEqualStencilFunc,
    stencilFail: THREE.KeepStencilOp, stencilZFail: THREE.KeepStencilOp, stencilZPass: THREE.KeepStencilOp,
    vertexShader: /* glsl */`
      varying vec3 vWorld;
      void main() {
        vec4 w = modelMatrix * vec4(position, 1.0);
        vWorld = w.xyz;
        gl_Position = projectionMatrix * viewMatrix * w;
      }`,
    fragmentShader: /* glsl */`
      ${CARVE_PARS}
      uniform mat4 projectionMatrix;
      uniform vec3 uBoxMin, uBoxMax, uKeyDir, uColor, uDeep, uTint;
      uniform vec4 uClip;
      uniform float uClipOn, uTexel, uTintAmount, uMaskOn, uMaskId;
      varying vec3 vWorld;
      uniform highp sampler3D uSolidTex;
      uniform float uSolidMin, uThinMin, uEdgeMin;
      float solidAt(vec3 p) { return texture(uSolidTex, (p - uCarveMin) * uCarveInv).r; }
      float wHash(vec3 p) {
        p = fract(p * 0.3183099 + vec3(0.1, 0.2, 0.3)); p *= 17.0;
        return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
      }
      float wNoise(vec3 x) {
        vec3 i = floor(x), f = fract(x);
        f = f * f * (3.0 - 2.0 * f);
        return mix(
          mix(mix(wHash(i), wHash(i + vec3(1, 0, 0)), f.x), mix(wHash(i + vec3(0, 1, 0)), wHash(i + vec3(1, 1, 0)), f.x), f.y),
          mix(mix(wHash(i + vec3(0, 0, 1)), wHash(i + vec3(1, 0, 1)), f.x), mix(wHash(i + vec3(0, 1, 1)), wHash(i + vec3(1, 1, 1)), f.x), f.y),
          f.z);
      }
      void main() {
        if (uClipOn > 0.5 && dot(uClip.xyz, vWorld) + uClip.w < 0.0) discard;
        #ifndef BETWEEN
        if (carveAt(vWorld) > 0.5) discard;
        #endif
        vec3 dir = normalize(cameraPosition - vWorld);
        // Only the stretch of the ray inside the box around all removed bone can find a wall.
        // However obliquely a wall is seen, and so however far the ray runs inside the bone
        // behind it, that stretch is walked in full; everything else stops here.
        vec3 inv = 1.0 / (dir + vec3(1e-6));
        vec3 ta = (uBoxMin - vWorld) * inv, tb = (uBoxMax - vWorld) * inv;
        vec3 tlo = min(ta, tb), thi = max(ta, tb);
        float t0 = max(max(tlo.x, tlo.y), max(tlo.z, 0.0));
        float t1 = min(min(thi.x, thi.y), thi.z);
        if (t1 <= t0) discard;
        float stepLen = max(0.6, (t1 - t0) / ${MARCH}.0);
        float t = t0;
        bool found = false;
        #ifdef BETWEEN
        // Keep going after a cut surface is found: a nearer one hides it. Past the near side of
        // this bone the walk is over.
        float wall = 0.0, air = 0.0;
        bool bone = false;
        for (int i = 0; i < ${MARCH}; i++) {
          t += stepLen;
          if (t > t1) break;
          vec3 q = vWorld + dir * t;
          if (uClipOn > 0.5 && dot(uClip.xyz, q) + uClip.w < 0.0) break;
          bool inBone = solidAt(q) > uSolidMin, cut = carveAt(q) > 0.5;
          if (bone && cut) { wall = t; found = true; }
          bone = inBone && !cut;
          air = inBone ? 0.0 : air + stepLen;
          if (air > 3.0) break;
        }
        t = wall;
        #else
        for (int i = 0; i < ${MARCH}; i++) {
          t += stepLen;
          if (t > t1) break;
          vec3 q = vWorld + dir * t;
          if (uClipOn > 0.5 && dot(uClip.xyz, q) + uClip.w < 0.0) break;
          if (carveAt(q) > 0.5) { found = true; break; }
          // Out of the bone before reaching anything cut: the removed region also takes in empty
          // space (the orbit, say), and its boundary there is not a cut face.
          if (solidAt(q) < uThinMin) break;
        }
        #endif
        if (!found) discard;
        float lo = t - stepLen, hi = t;
        for (int i = 0; i < 6; i++) {
          float mid = 0.5 * (lo + hi);
          if (carveAt(vWorld + dir * mid) > 0.5) hi = mid; else lo = mid;
        }
        vec3 p = vWorld + dir * (0.5 * (lo + hi));
        float e = uTexel;
        // The point found must be in bone, with more just behind it. Where the removed region ends
        // in the air a hair short of an intact surface, only the second of these would hold.
        #ifdef BETWEEN
        if (solidAt(p) < uEdgeMin || solidAt(p - dir * 0.3) < uSolidMin) discard;
        #else
        if (solidAt(p) < uThinMin || solidAt(p - dir * 0.3) < uThinMin) discard;
        #endif
        // Several bones can reach the same wall point from behind. The one whose own back
        // face is closest owns it, so nudge the depth by the distance walked.
        float walked = 0.5 * (lo + hi);
        vec4 c = projectionMatrix * viewMatrix * vec4(p - dir * (0.01 * walked), 1.0);
        gl_FragDepth = 0.5 * c.z / c.w + 0.5;
        if (uMaskOn > 0.5) { gl_FragColor = vec4(uMaskId, 0.0, 0.0, 1.0); return; }
        vec3 n = normalize(vec3(
          carveAt(p + vec3(e, 0, 0)) - carveAt(p - vec3(e, 0, 0)),
          carveAt(p + vec3(0, e, 0)) - carveAt(p - vec3(0, e, 0)),
          carveAt(p + vec3(0, 0, e)) - carveAt(p - vec3(0, 0, e))) + 1e-5 * dir);
        // Cancellous bone: warm, darker than the surface, flecked with marrow spaces.
        float pores = smoothstep(0.52, 0.7, wNoise(p * 1.9));
        vec3 base = mix(uColor, uDeep, 0.55 * pores) * (0.9 + 0.2 * wNoise(p * 0.35));
        base = mix(base, uTint, uTintAmount);
        float light = 0.55 + 0.25 * max(dot(n, uKeyDir), 0.0) + 0.35 * max(dot(n, dir), 0.0); // flat, as in lighting.js
        gl_FragColor = vec4(base * light, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
  });
}

// ---------------------------------------------------------------- brain taken away
//
// Brain taken with the aspirator or the burr is kept in a third volume on the same grid, and the
// brain's own materials (and the ventricles') drop their fragments inside it, as bone and dura do.

export const resectUniforms = {
  uResectTex: { value: null },
  uResectMin: { value: new THREE.Vector3() },
  uResectInv: { value: new THREE.Vector3(1, 1, 1) },
  uResectOn: { value: 0 },
};

// The pia is not brain: it stays when the brain under it is taken, until it is opened itself. Where it has been
// is a fourth volume. uPialWhole is 0 where there is no pia to speak of (a Compete run).
export const pialUniforms = {
  uPialTex: { value: null },
  uPialMin: { value: new THREE.Vector3() },
  uPialInv: { value: new THREE.Vector3(1, 1, 1) },
  uPialOn: { value: 0 },
};
export const pialWhole = { value: 1 };

const SEAM = 1.2; // mm the underside of the pia is drawn past the edge of what was taken
const GONE_PARS = /* glsl */`
varying vec3 vResectPos;
uniform highp sampler3D uResectTex, uPialTex;
uniform vec3 uResectMin, uResectInv, uPialMin, uPialInv;
uniform float uResectOn, uPialOn, uPialWhole;
bool takenAt(vec3 p) { return uResectOn > 0.5 && texture(uResectTex, (p - uResectMin) * uResectInv).r > 0.5; }
bool piaAt(vec3 p) { return uPialWhole > 0.5 && !(uPialOn > 0.5 && texture(uPialTex, (p - uPialMin) * uPialInv).r > 0.5); }
// Whether brain has been taken from under the pia here, or right beside here (SEAM). The cut face of the brain is worked
// out on the grid, and stops a little short of the brain's surface: the pia runs on behind it, or one could see out between them.
// n points into the brain.
bool baredAt(vec3 p, vec3 n) {
  p += n * 0.6;
  if (takenAt(p)) return true;
  if (uResectOn < 0.5) return false;
  vec3 a = normalize(abs(n.x) < 0.6 ? cross(n, vec3(1.0, 0.0, 0.0)) : cross(n, vec3(0.0, 1.0, 0.0))) * ${SEAM.toFixed(2)}, b = cross(n, a);
  return takenAt(p + n * 0.7) || takenAt(p + a) || takenAt(p - a) || takenAt(p + b) || takenAt(p - b)
    || takenAt(p + 0.7 * (a + b)) || takenAt(p - 0.7 * (a + b)) || takenAt(p + 0.7 * (a - b)) || takenAt(p - 0.7 * (a - b));
}`;

function injectGone(shader) {
  Object.assign(shader.uniforms, resectUniforms, pialUniforms, { uPialWhole: pialWhole });
  shader.vertexShader = shader.vertexShader
    .replace('#include <common>', '#include <common>\nvarying vec3 vResectPos;')
    .replace('#include <project_vertex>', '#include <project_vertex>\nvResectPos = (modelMatrix * vec4(transformed, 1.0)).xyz;');
  shader.fragmentShader = shader.fragmentShader.replace('#include <common>', `#include <common>\n${GONE_PARS}`);
}

/**
 * Make a built-in material drop fragments of brain that has been taken away. The pia holds to the cortex, so from
 * outside the two are one surface, a little whiter than what is under it (`pia`, from tools/build_pia.py: 1 where the
 * pia looks out at open space, half in a fold between gyri, 0 or no such attribute where there is none). Where the
 * brain has been taken from under pia that is whole, that surface stays.
 */
export function injectResect(shader) {
  injectGone(shader);
  shader.vertexShader = shader.vertexShader
    .replace('#include <common>', '#include <common>\nattribute float pia;\nvarying float vPia;')
    .replace('#include <begin_vertex>', '#include <begin_vertex>\nvPia = pia;');
  shader.fragmentShader = shader.fragmentShader
    .replace('#include <common>', '#include <common>\nvarying float vPia;')
    .replace('#include <clipping_planes_fragment>', `#include <clipping_planes_fragment>
if (takenAt(vResectPos) && !(vPia > 0.75 && piaAt(vResectPos))) discard;`)
    .replace('#include <color_fragment>', `#include <color_fragment>
diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.97, 0.90, 0.87), 0.3 * smoothstep(0.1, 0.45, vPia));`);
}

/**
 * The pia seen from within: the inner side of the brain's surface, where the brain on it has been taken, or just beside that, and
 * the pia has not been opened. For a material that draws back faces, on the brain's own mesh. The sheet of pia in the atlas is for the
 * tools alone: it is a thinned copy in pieces, and one could see out through the cracks between them.
 */
export function injectUnderside(shader) {
  injectGone(shader);
  Object.assign(shader.uniforms, { uRBoxMin: brainWallUniforms.uRBoxMin, uRBoxMax: brainWallUniforms.uRBoxMax });
  shader.vertexShader = shader.vertexShader
    .replace('#include <common>', '#include <common>\nattribute float pia;\nvarying float vPia;\nvarying vec3 vSkinNormal;')
    .replace('#include <begin_vertex>', '#include <begin_vertex>\nvPia = pia;\nvSkinNormal = normal;');
  shader.fragmentShader = shader.fragmentShader
    .replace('#include <common>', '#include <common>\nuniform vec3 uRBoxMin, uRBoxMax;\nvarying float vPia;\nvarying vec3 vSkinNormal;')
    .replace('#include <clipping_planes_fragment>', `#include <clipping_planes_fragment>
if (vPia < 0.25 || any(lessThan(vResectPos, uRBoxMin)) || any(greaterThan(vResectPos, uRBoxMax))
  || !piaAt(vResectPos) || !baredAt(vResectPos, -normalize(vSkinNormal))) discard;`);
}

/**
 * Where the brain is, on the same grid (see BrainGrid): red is the share of the cell that is brain,
 * green that share again weighted by how pale the tissue is (deep nuclei 0, cortex 0.4, hippocampus and amygdala 0.55, white matter 1).
 * The box is the region the walls of what has been taken can be in.
 */
export const brainWallUniforms = {
  uBrainTex: { value: null },
  uRBoxMin: { value: new THREE.Vector3() },
  uRBoxMax: { value: new THREE.Vector3() },
};

// Share of a cell that is brain from which the cut face is drawn. Less than half, or the face would stop short of the brain's
// surface and leave a crack to see through along it.
const BRAIN_EDGE = 0.3;

/**
 * The walls of a cavity in the brain, drawn by one box over everything taken. From the box's far
 * side each ray is walked toward the eye, and the cut surface nearest the eye that has brain
 * behind it is shaded there, coloured by the tissue it is cut into. Unlike the walls in bone this
 * needs no count of faces: the brain is one solid, recorded cell by cell.
 */
export function brainWallMaterial(maskOn) {
  return new THREE.ShaderMaterial({
    side: THREE.BackSide,
    uniforms: {
      ...resectUniforms,
      ...brainWallUniforms,
      uClip: wallUniforms.uClip,
      uClipOn: wallUniforms.uClipOn,
      uKeyDir: wallUniforms.uKeyDir,
      uTexel: wallUniforms.uTexel,
      uDeep: { value: new THREE.Color(0x8c5f5d) },
      uGrey: { value: new THREE.Color(0xc4948a) },
      uWhite: { value: new THREE.Color(0xeee3d2) },
      uMaskOn: maskOn,
    },
    vertexShader: /* glsl */`
      varying vec3 vWorld;
      void main() {
        vec4 w = modelMatrix * vec4(position, 1.0);
        vWorld = w.xyz;
        gl_Position = projectionMatrix * viewMatrix * w;
      }`,
    fragmentShader: /* glsl */`
      uniform mat4 projectionMatrix;
      uniform highp sampler3D uResectTex;
      uniform highp sampler3D uBrainTex;
      uniform vec3 uResectMin, uResectInv, uRBoxMin, uRBoxMax, uKeyDir, uDeep, uGrey, uWhite;
      uniform vec4 uClip;
      uniform float uClipOn, uTexel, uMaskOn;
      varying vec3 vWorld;
      float cutAt(vec3 p) { return texture(uResectTex, (p - uResectMin) * uResectInv).r; }
      vec2 brainAt(vec3 p) { return texture(uBrainTex, (p - uResectMin) * uResectInv).rg; }
      float rHash(vec3 p) {
        p = fract(p * 0.3183099 + vec3(0.1, 0.2, 0.3)); p *= 17.0;
        return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
      }
      float rNoise(vec3 x) {
        vec3 i = floor(x), f = fract(x);
        f = f * f * (3.0 - 2.0 * f);
        return mix(
          mix(mix(rHash(i), rHash(i + vec3(1, 0, 0)), f.x), mix(rHash(i + vec3(0, 1, 0)), rHash(i + vec3(1, 1, 0)), f.x), f.y),
          mix(mix(rHash(i + vec3(0, 0, 1)), rHash(i + vec3(1, 0, 1)), f.x), mix(rHash(i + vec3(0, 1, 1)), rHash(i + vec3(1, 1, 1)), f.x), f.y),
          f.z);
      }
      bool kept(vec3 q) { return uClipOn < 0.5 || dot(uClip.xyz, q) + uClip.w >= 0.0; }
      void main() {
        vec3 dir = normalize(cameraPosition - vWorld);
        // From this point on the box's far side back toward the eye, as far as the box goes.
        vec3 inv = 1.0 / (dir + vec3(1e-6));
        vec3 ta = (uRBoxMin - vWorld) * inv, tb = (uRBoxMax - vWorld) * inv;
        vec3 thi = max(ta, tb);
        float t1 = min(min(thi.x, thi.y), thi.z);
        if (t1 <= 0.0) discard;
        float stepLen = max(0.4, t1 / ${MARCH_BRAIN}.0);
        float t = 0.0, wall = -1.0;
        bool tissue = false;
        for (int i = 0; i < ${MARCH_BRAIN}; i++) {
          t += stepLen;
          if (t > t1) break;
          vec3 q = vWorld + dir * t;
          if (!kept(q)) { tissue = false; continue; }
          bool cut = cutAt(q) > 0.5;
          if (tissue && cut) wall = t;          // brain behind, taken in front: a wall facing the eye
          tissue = !cut && brainAt(q).r > ${BRAIN_EDGE.toFixed(2)};
        }
        if (wall < 0.0) discard;
        float lo = wall - stepLen, hi = wall;
        for (int i = 0; i < 6; i++) {
          float mid = 0.5 * (lo + hi);
          if (cutAt(vWorld + dir * mid) > 0.5) hi = mid; else lo = mid;
        }
        vec3 p = vWorld + dir * (0.5 * (lo + hi));
        vec2 behind = brainAt(p - dir * 0.4);
        if (behind.r < ${(BRAIN_EDGE - 0.1).toFixed(2)} || !kept(p)) discard;
        // The grid is only so fine: at the brain's own surface the wall may come out just in front of it. Set back
        // there, it leaves that surface (the pia, if it is whole) in view. The same from within, where next to nothing is left on it.
        float skin = brainAt(p + dir * 0.8).r < 0.5 ? 0.9 : brainAt(p - dir * 0.9).r < 0.35 ? 0.6 : 0.0;
        vec4 c = projectionMatrix * viewMatrix * vec4(p - dir * skin, 1.0);
        gl_FragDepth = 0.5 * c.z / c.w + 0.5;
        if (uMaskOn > 0.5) { gl_FragColor = vec4(0.0, 0.0, 0.0, 1.0); return; }
        float e = uTexel;
        vec3 n = normalize(vec3(
          cutAt(p + vec3(e, 0, 0)) - cutAt(p - vec3(e, 0, 0)),
          cutAt(p + vec3(0, e, 0)) - cutAt(p - vec3(0, e, 0)),
          cutAt(p + vec3(0, 0, e)) - cutAt(p - vec3(0, 0, e))) + 1e-5 * dir);
        // Tissue a little behind the face, softened over a cell or so: the grid's steps do not show.
        vec2 soft = behind;
        for (int k = 0; k < 6; k++) {
          vec3 o = vec3(k == 0 ? 0.7 : k == 1 ? -0.7 : 0.0, k == 2 ? 0.7 : k == 3 ? -0.7 : 0.0, k == 4 ? 0.7 : k == 5 ? -0.7 : 0.0);
          soft += brainAt(p - dir * 0.6 + o);
        }
        float tone = clamp(soft.g / max(soft.r, 0.01), 0.0, 1.0);
        vec3 base = tone < 0.4 ? mix(uDeep, uGrey, tone / 0.4) : mix(uGrey, uWhite, (tone - 0.4) / 0.6);
        // Fresh brain: faintly mottled, with a sheen.
        base *= 0.93 + 0.12 * rNoise(p * 0.9);
        // Darker down in a hole: how much brain still stands around the space in front of the wall.
        float occ = 0.0;
        for (int k = 0; k < 6; k++) {
          vec3 o = vec3(k == 0 ? 1.0 : k == 1 ? -1.0 : 0.0, k == 2 ? 1.0 : k == 3 ? -1.0 : 0.0, k == 4 ? 1.0 : k == 5 ? -1.0 : 0.0);
          vec3 q = p + normalize(n + o) * 3.0;
          occ += (brainAt(q).r > 0.5 && cutAt(q) < 0.5) ? 1.0 : 0.0;
        }
        float ao = 1.0 - 0.05 * occ;
        float light = 0.55 + 0.25 * max(dot(n, uKeyDir), 0.0) + 0.3 * max(dot(n, dir), 0.0);
        float sheen = 0.12 * pow(max(dot(n, normalize(uKeyDir + dir)), 0.0), 24.0);
        gl_FragColor = vec4(base * light * ao + sheen * ao, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
  });
}
