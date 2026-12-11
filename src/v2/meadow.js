/**
 * BloomType v2 — picks the meadow the learner sees.
 *
 * The 3D meadow (three.js) is used when the device can draw WebGL. It loads
 * only once play starts, so the home page stays light. Until it is ready, and
 * on any device without WebGL, the painted 2D meadow is shown instead.
 * Add `?meadow=2d` to the address to force the 2D meadow.
 */
import { createMeadowScene } from './meadowScene.js';

export function wants3d({ location = globalThis.location, supports = () => false } = {}) {
  try {
    const choice = new URLSearchParams(location?.search || '').get('meadow');
    if (choice === '2d') return false;
  } catch {
    // Ignore a broken address and fall through to the device check.
  }
  return supports();
}

export function createMeadow(options, {
  load3d = () => import('./meadowScene3d.js'),
  location = globalThis.location,
} = {}) {
  const flat = createMeadowScene(options);
  let deep = null;
  let requested = false;

  const active = () => (deep && deep.isReady() && !deep.hasFailed() ? deep : flat);

  function start3d() {
    if (requested) return;
    requested = true;
    load3d()
      .then((mod) => {
        if (!wants3d({ location, supports: () => mod.supportsWebGL(options.createCanvas) })) return;
        const scene = mod.createMeadowScene3d(options);
        scene.load();
        if (!scene.hasFailed()) deep = scene;
      })
      .catch(() => {
        // The 2D meadow keeps working if the 3D one cannot load.
      });
  }

  return {
    load() {
      flat.load();
      if (wants3d({ location, supports: () => true })) start3d();
      deep?.load();
    },
    isReady: () => active().isReady(),
    reset() {
      flat.reset();
      deep?.reset();
    },
    draw(progress, wordsDone) {
      active().draw(progress, wordsDone);
    },
    cheer() {
      flat.cheer();
      deep?.cheer();
    },
    notice() {
      flat.notice();
      deep?.notice();
    },
    celebrate() {
      flat.celebrate();
      deep?.celebrate();
    },
    isCelebrating: () => active().isCelebrating(),
    is3d: () => active() === deep,
  };
}
