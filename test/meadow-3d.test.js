import { describe, expect, it, vi } from 'vitest';
import { createMeadow, wants3d } from '../src/v2/meadow.js';
import { groundHeight, slotPosition, supportsWebGL } from '../src/v2/meadowScene3d.js';
import { meadowPlan } from '../src/v2/meadowScene.js';

const ctx2d = () => ({
  drawImage: vi.fn(), save: vi.fn(), restore: vi.fn(), translate: vi.fn(), scale: vi.fn(), globalAlpha: 1,
});

class FakeImage {
  constructor() { this.complete = true; this.naturalWidth = 400; this.naturalHeight = 200; }
}

const options = () => ({
  context: ctx2d(),
  state: { canvasW: 800, canvasH: 500 },
  ImageCtor: FakeImage,
  createCanvas: () => ({ width: 0, height: 0, getContext: () => ctx2d() }),
  getKeyboardTop: () => 420,
  prefersReducedMotion: () => true,
  now: () => 1000,
});

function fake3d({ ready = true, failed = false } = {}) {
  const scene = {
    load: vi.fn(), isReady: () => ready, hasFailed: () => failed, reset: vi.fn(), draw: vi.fn(),
    cheer: vi.fn(), notice: vi.fn(), celebrate: vi.fn(), isCelebrating: () => false,
  };
  return { scene, module: { supportsWebGL: () => true, createMeadowScene3d: () => scene } };
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('choosing the meadow', () => {
  it('lets ?meadow=2d force the painted meadow', () => {
    expect(wants3d({ location: { search: '?meadow=2d' }, supports: () => true })).toBe(false);
    expect(wants3d({ location: { search: '' }, supports: () => true })).toBe(true);
    expect(wants3d({ location: { search: '' }, supports: () => false })).toBe(false);
  });

  it('does not report WebGL in the test DOM', () => {
    expect(supportsWebGL()).toBe(false);
  });

  it('switches to the 3D meadow once it is ready', async () => {
    const { scene, module } = fake3d();
    const meadow = createMeadow(options(), { load3d: () => Promise.resolve(module), location: { search: '' } });
    meadow.load();
    expect(meadow.is3d()).toBe(false);
    await flush();
    expect(meadow.is3d()).toBe(true);
    meadow.cheer();
    meadow.draw(0.5, 3);
    expect(scene.cheer).toHaveBeenCalled();
    expect(scene.draw).toHaveBeenCalledWith(0.5, 3);
  });

  it('keeps the 2D meadow when the 3D one cannot load', async () => {
    const opts = options();
    const meadow = createMeadow(opts, { load3d: () => Promise.reject(new Error('offline')), location: { search: '' } });
    meadow.load();
    await flush();
    expect(meadow.is3d()).toBe(false);
    expect(meadow.isReady()).toBe(true);
    meadow.draw(0.2, 1);
    expect(opts.context.drawImage).toHaveBeenCalled();
  });

  it('keeps the 2D meadow when WebGL fails to start', async () => {
    const { module } = fake3d({ failed: true });
    const meadow = createMeadow(options(), { load3d: () => Promise.resolve(module), location: { search: '' } });
    meadow.load();
    await flush();
    expect(meadow.is3d()).toBe(false);
  });

  it('never loads three.js when ?meadow=2d is set', async () => {
    const load3d = vi.fn();
    const meadow = createMeadow(options(), { load3d, location: { search: '?meadow=2d' } });
    meadow.load();
    await flush();
    expect(load3d).not.toHaveBeenCalled();
  });
});

describe('3D meadow layout', () => {
  it('keeps every flower slot inside the flower bed', () => {
    for (const slot of meadowPlan(1, 12).plants) {
      const p = slotPosition(slot);
      expect(Math.abs(p.x)).toBeLessThan(6);
      expect(p.z).toBeGreaterThan(-3.5);
      expect(p.z).toBeLessThan(1.5);
      expect(Math.abs(p.y)).toBeLessThan(0.3);
    }
  });

  it('puts nearer plants closer to the camera', () => {
    expect(slotPosition({ x: 0.5, depth: 1 }).z).toBeGreaterThan(slotPosition({ x: 0.5, depth: 0 }).z);
  });

  it('has gentle ground', () => {
    for (let x = -10; x <= 10; x += 2.5) {
      for (let z = -12; z <= 4; z += 2) expect(Math.abs(groundHeight(x, z))).toBeLessThan(0.6);
    }
  });
});
