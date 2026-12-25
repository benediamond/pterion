import * as THREE from 'three';

// Patient-space directions are shared by the reflection panels and their direct lights.
const KEY = [-260, 430, 360], RIM = [320, 140, -380], FILL = [220, -240, 420];

/** A compact radiance environment: linear HDR values, no images or baked highlights. */
export class LightingEnvironment extends THREE.Scene {
  constructor() {
    super();
    this.background = new THREE.Color(0.035, 0.045, 0.06);
    this.panelGeometry = new THREE.PlaneGeometry();
    // Large neutral sources give wet tissue broad reflections with a bright core;
    // the dim room between them leaves the folds readable. Radiance exceeds 1 here,
    // and stays HDR through PMREM; only the final displayed image is tone mapped.
    for (const [direction, width, height, radiance] of [
      [KEY, 5, 3, [13, 12.5, 11.8]],
      [RIM, 1.3, 4.5, [7, 8, 9.5]],
      [FILL, 4.5, 3, [1.4, 1.45, 1.5]],
    ]) {
      const material = new THREE.MeshBasicMaterial({ color: new THREE.Color(...radiance), toneMapped: false });
      const panel = new THREE.Mesh(this.panelGeometry, material);
      panel.position.fromArray(direction).setLength(8);
      panel.scale.set(width, height, 1);
      panel.lookAt(0, 0, 0);
      this.add(panel);
    }
  }

  dispose() {
    this.panelGeometry.dispose();
    for (const panel of this.children) panel.material.dispose();
  }
}

/**
 * Flat light, so that no part of the anatomy is dim from any side: most of it comes from all
 * around and from beside the eye, as from a microscope. The key and rim are fixed to the patient
 * and only model the surface; a shadow takes away the key's share, so its strength is how dark
 * a shadow gets.
 */
export function createLighting(renderer, scene, camera, lowPower) {
  const key = new THREE.DirectionalLight(0xfff3e8, 0.8);
  key.position.fromArray(KEY);
  key.castShadow = true;
  key.shadow.mapSize.set(lowPower ? 1024 : 2048, lowPower ? 1024 : 2048);
  Object.assign(key.shadow.camera, { left: -240, right: 240, top: 240, bottom: -280, near: 100, far: 1300 });
  key.shadow.bias = -0.0001;
  key.shadow.normalBias = 0.3;
  const rim = new THREE.DirectionalLight(0xd9e4ff, 0.3);
  rim.position.fromArray(RIM);
  const around = new THREE.AmbientLight(0xffffff, 0.4);
  const head = new THREE.DirectionalLight(0xffffff, 0.9);
  head.position.set(-0.2, 0.3, 1); // a little off the line of sight, which keeps relief in what is faced squarely
  camera.add(head, head.target);
  scene.add(key, rim, around);

  let target;
  function rebuildEnvironment() {
    const room = new LightingEnvironment(), pmrem = new THREE.PMREMGenerator(renderer);
    try {
      const next = pmrem.fromScene(room, 0.015);
      target?.dispose();
      target = next;
      scene.environment = target.texture;
    } finally {
      room.dispose();
      pmrem.dispose();
    }
  }
  rebuildEnvironment();
  return {
    key, rebuildEnvironment,
    dispose() {
      if (scene.environment === target?.texture) scene.environment = null;
      target?.dispose();
      key.shadow.dispose();
      scene.remove(key, rim, around);
      camera.remove(head, head.target);
    },
  };
}
