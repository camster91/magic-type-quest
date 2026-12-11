/**
 * BloomType v2 — 3D meadow restoration scene (three.js)
 *
 * Same rules and the same interface as the 2D scene in `meadowScene.js`:
 * every finished word plants or grows a flower, the grass turns green and
 * wildlife comes back. Here the meadow is a real 3D place: rolling ground,
 * swaying grass, hills and trees, and the painted Higgsfield art standing in
 * it like paper cut-outs in a diorama. The fox guide trots over to each new
 * flower.
 *
 * It renders into its own WebGL canvas and copies the frame onto the game's
 * 2D canvas, so the word overlay, keyboard and other layers stay as they are.
 */
import {
  AmbientLight,
  BackSide,
  CanvasTexture,
  CircleGeometry,
  Color,
  DirectionalLight,
  Fog,
  Group,
  HemisphereLight,
  IcosahedronGeometry,
  InstancedMesh,
  Mesh,
  MeshBasicMaterial,
  MeshLambertMaterial,
  Object3D,
  PerspectiveCamera,
  PlaneGeometry,
  BufferGeometry,
  Float32BufferAttribute,
  Scene,
  ShaderMaterial,
  SphereGeometry,
  Sprite,
  SpriteMaterial,
  SRGBColorSpace,
  TextureLoader,
  Vector2,
  DoubleSide,
  InstancedBufferAttribute,
  WebGLRenderer,
  ConeGeometry,
  CylinderGeometry,
} from 'three';
import { MEADOW_ART, meadowPlan } from './meadowScene.js';

const PALETTE = {
  skyTop: '#B9DCEA',
  skyHorizon: '#F2EFE4',
  hillDry: '#B9B48E',
  hillGreen: '#9FC28E',
  soil: '#B8A77E',
  dry: '#C7B88E',
  grass: '#7FA65A',
  grassDeep: '#4E7A3E',
  dryTip: '#D8CB9E',
  grassTip: '#A9C97A',
  tree: '#5E8A4A',
  treeDry: '#9A9472',
  trunk: '#7A5A3E',
};

const clamp01 = (n) => Math.max(0, Math.min(1, n));
const lerp = (a, b, t) => a + (b - a) * t;

function easeOutBack(t) {
  const c = 1.6;
  return 1 + (c + 1) * (t - 1) ** 3 + c * (t - 1) ** 2;
}

/** Gentle rolling ground; the flower beds in the middle stay nearly flat. */
export function groundHeight(x, z) {
  const roll = Math.sin(x * 0.35) * 0.18 + Math.cos(z * 0.42 + x * 0.15) * 0.14;
  const bed = clamp01((Math.abs(z + 1) - 3) / 6) + clamp01((Math.abs(x) - 6) / 6);
  return roll * (0.25 + Math.min(1, bed) * 0.75) - Math.max(0, z - 3) * 0.05;
}

/**
 * Where a flower slot from `meadowPlan` sits in the 3D meadow. On narrow
 * (portrait) screens `spread` pulls everything toward the middle so the whole
 * flower bed stays in view.
 */
export function slotPosition(slot, spread = 1) {
  const x = (slot.x - 0.5) * 10.5 * spread;
  const z = 1.4 - (1 - slot.depth) * 4.6;
  return { x, y: groundHeight(x, z), z };
}

/** True when this browser can draw WebGL (and we are not in a test DOM). */
export function supportsWebGL(createCanvas = () => document.createElement('canvas')) {
  try {
    if (typeof navigator !== 'undefined' && /jsdom/i.test(navigator.userAgent || '')) return false;
    const canvas = createCanvas();
    return Boolean(canvas.getContext('webgl2') || canvas.getContext('webgl'));
  } catch {
    return false;
  }
}

const GRASS_VERTEX = /* glsl */ `
  uniform float uTime;
  uniform float uGrow;
  uniform float uSway;
  attribute float aSeed;
  varying float vHeight;
  varying float vSeed;
  void main() {
    vec3 p = position;
    float grow = uGrow * (0.55 + aSeed * 0.45);
    p.y *= grow;
    vec4 world = modelMatrix * instanceMatrix * vec4(p, 1.0);
    float bend = sin(uTime * 1.4 + world.x * 0.6 + world.z * 0.45 + aSeed * 6.0) * 0.12 * uSway;
    world.x += bend * position.y * position.y;
    world.z += bend * 0.4 * position.y * position.y;
    vHeight = position.y;
    vSeed = aSeed;
    gl_Position = projectionMatrix * viewMatrix * world;
  }
`;

const GRASS_FRAGMENT = /* glsl */ `
  uniform vec3 uBaseDry;
  uniform vec3 uBaseGreen;
  uniform vec3 uTipDry;
  uniform vec3 uTipGreen;
  uniform float uRestore;
  varying float vHeight;
  varying float vSeed;
  void main() {
    float r = clamp(uRestore * 1.15 - vSeed * 0.15, 0.0, 1.0);
    vec3 base = mix(uBaseDry, uBaseGreen, r);
    vec3 tip = mix(uTipDry, uTipGreen, r);
    vec3 color = mix(base, tip, vHeight) * (0.9 + vSeed * 0.2);
    gl_FragColor = vec4(color, 1.0);
    #include <colorspace_fragment>
  }
`;

const SKY_VERTEX = /* glsl */ `
  varying vec3 vDir;
  void main() {
    vDir = normalize(position);
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const SKY_FRAGMENT = /* glsl */ `
  uniform vec3 uTop;
  uniform vec3 uHorizon;
  uniform vec3 uGlow;
  uniform float uWarm;
  varying vec3 vDir;
  void main() {
    float h = clamp(vDir.y * 2.2, 0.0, 1.0);
    vec3 color = mix(uHorizon, uTop, pow(h, 0.7));
    float sun = pow(max(dot(normalize(vDir), normalize(vec3(-0.35, 0.45, -1.0))), 0.0), 18.0);
    color += uGlow * sun * (0.25 + uWarm * 0.6);
    color = mix(color, color * vec3(1.06, 1.0, 0.9), uWarm * 0.5);
    gl_FragColor = vec4(color, 1.0);
    #include <colorspace_fragment>
  }
`;

function bladeGeometry() {
  // A tapered blade in 3 segments, 1 unit tall, standing on y = 0.
  const w = 0.07;
  const pts = [
    [-w, 0], [w, 0],
    [-w * 0.8, 0.35], [w * 0.8, 0.35],
    [-w * 0.5, 0.7], [w * 0.5, 0.7],
    [0, 1],
  ];
  const position = [];
  for (const [x, y] of pts) position.push(x, y, 0);
  const index = [0, 1, 2, 1, 3, 2, 2, 3, 4, 3, 5, 4, 4, 5, 6];
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new Float32BufferAttribute(position, 3));
  geometry.setIndex(index);
  return geometry;
}

// Seeded random so the meadow looks the same every time.
function seeded(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

function softShadowTexture(createCanvas) {
  const c = createCanvas();
  c.width = 64;
  c.height = 64;
  const g = c.getContext('2d');
  const grad = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  grad.addColorStop(0, 'rgba(40, 52, 30, 0.45)');
  grad.addColorStop(1, 'rgba(40, 52, 30, 0)');
  g.fillStyle = grad;
  g.fillRect(0, 0, 64, 64);
  return new CanvasTexture(c);
}

export function createMeadowScene3d({
  context,
  state,
  prefersReducedMotion = () => false,
  createCanvas = () => document.createElement('canvas'),
  getKeyboardTop = () => state.canvasH * 0.83,
  now = () => performance.now(),
  RendererCtor = WebGLRenderer,
  loader = new TextureLoader(),
}) {
  let renderer = null;
  let glCanvas = null;
  let failed = false;
  const textures = {};
  const scene = new Scene();
  const camera = new PerspectiveCamera(40, 16 / 9, 0.1, 200);
  const rand = seeded(20261211);

  const plantChanges = new Map(); // index -> { stage, at }
  const plantSprites = new Map(); // index -> { sprite, shadow }
  const arrivals = new Map(); // id -> time first seen
  let foxMood = { pose: 'foxIdle', until: 0 };
  let celebratingSince = 0;
  let restoredShown = 0;
  let lastFrame = 0;
  let lastPlantCount = 0;
  let spread = 1;
  const fox = { x: -4.4, z: 2.2, targetX: -4.4, targetZ: 2.2, facing: 1, jumpAt: 0 };

  // --- World -------------------------------------------------------------
  const sky = new Mesh(
    new SphereGeometry(120, 32, 16),
    new ShaderMaterial({
      uniforms: {
        uTop: { value: new Color(PALETTE.skyTop) },
        uHorizon: { value: new Color(PALETTE.skyHorizon) },
        uGlow: { value: new Color('#FFE6A8') },
        uWarm: { value: 0 },
      },
      vertexShader: SKY_VERTEX,
      fragmentShader: SKY_FRAGMENT,
      side: BackSide,
      depthWrite: false,
    }),
  );
  scene.add(sky);
  scene.fog = new Fog(new Color(PALETTE.skyHorizon), 22, 70);

  scene.add(new HemisphereLight('#EAF4F7', '#8A7A5A', 1.1));
  scene.add(new AmbientLight('#FFFFFF', 0.35));
  const sun = new DirectionalLight('#FFF1D6', 1.6);
  sun.position.set(-6, 10, 6);
  scene.add(sun);

  // Ground with gentle hills.
  const groundGeo = new PlaneGeometry(70, 50, 70, 50);
  groundGeo.rotateX(-Math.PI / 2);
  {
    const pos = groundGeo.attributes.position;
    const colors = [];
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i);
      const z = pos.getZ(i);
      pos.setY(i, groundHeight(x, z));
      const v = 0.9 + Math.sin(x * 1.7 + z * 0.9) * 0.05 + Math.cos(x * 0.6 - z * 1.3) * 0.05;
      colors.push(v, v, v);
    }
    groundGeo.setAttribute('color', new Float32BufferAttribute(colors, 3));
    groundGeo.computeVertexNormals();
  }
  const groundMat = new MeshLambertMaterial({ color: new Color(PALETTE.soil), vertexColors: true });
  scene.add(new Mesh(groundGeo, groundMat));

  // Far hills.
  const hillMat = new MeshLambertMaterial({ color: new Color(PALETTE.hillDry) });
  const hills = new Group();
  for (const [x, z, sx, sy, sz] of [
    [-22, -30, 18, 3.2, 9], [-4, -38, 22, 2.2, 10], [16, -32, 18, 3, 9], [30, -26, 12, 2.8, 8], [-34, -24, 12, 2.6, 7],
  ]) {
    const hill = new Mesh(new SphereGeometry(1, 24, 12), hillMat);
    hill.scale.set(sx, sy, sz);
    hill.position.set(x, -0.6, z);
    hills.add(hill);
  }
  scene.add(hills);

  // Round trees on the edges; they leaf out as the meadow heals.
  const leafMat = new MeshLambertMaterial({ color: new Color(PALETTE.treeDry), flatShading: true });
  const trunkMat = new MeshLambertMaterial({ color: new Color(PALETTE.trunk) });
  const trees = [];
  for (const [x, z, s] of [[-11, -9, 1.6], [-8.5, -12, 1.2], [10.5, -10, 1.5], [13, -14, 1.1], [7.5, -15, 0.9], [-14, -15, 1.3]]) {
    const tree = new Group();
    const trunk = new Mesh(new CylinderGeometry(0.12, 0.18, 1.4, 6), trunkMat);
    trunk.position.y = 0.7;
    const crown = new Mesh(new IcosahedronGeometry(1, 0), leafMat);
    crown.position.y = 1.9;
    crown.scale.set(1, 1.15, 1);
    tree.add(trunk, crown);
    tree.position.set(x, groundHeight(x, z), z);
    tree.scale.setScalar(s);
    trees.push({ tree, crown });
    scene.add(tree);
  }
  // Small pines far back.
  for (let i = 0; i < 10; i++) {
    const x = -26 + i * 5.5 + rand() * 2;
    const z = -20 - rand() * 4;
    const pine = new Mesh(new ConeGeometry(0.7, 2.4, 6), leafMat);
    pine.position.set(x, groundHeight(x, z) + 1.1, z);
    scene.add(pine);
  }

  // Grass blades, many of them, drawn in one go.
  const GRASS = 2600;
  const grassGeo = bladeGeometry();
  const seeds = new Float32Array(GRASS);
  const grassMat = new ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uGrow: { value: 0.35 },
      uSway: { value: 1 },
      uRestore: { value: 0 },
      uBaseDry: { value: new Color(PALETTE.soil) },
      uBaseGreen: { value: new Color(PALETTE.grassDeep) },
      uTipDry: { value: new Color(PALETTE.dryTip) },
      uTipGreen: { value: new Color(PALETTE.grassTip) },
    },
    vertexShader: GRASS_VERTEX,
    fragmentShader: GRASS_FRAGMENT,
    side: DoubleSide,
  });
  const grass = new InstancedMesh(grassGeo, grassMat, GRASS);
  {
    const dummy = new Object3D();
    for (let i = 0; i < GRASS; i++) {
      const x = (rand() - 0.5) * 26;
      // Most blades in the meadow; the rest fill the near ground that
      // only shows when the camera stands farther back on phones.
      const near = i >= 2000;
      const z = near ? 4 + rand() * 5 : 4 - rand() * 13.5;
      dummy.position.set(x, groundHeight(x, z) - 0.02, z);
      dummy.rotation.set(0, rand() * Math.PI, 0);
      const s = 0.35 + rand() * 0.45;
      dummy.scale.set(1 + rand(), s, 1);
      dummy.updateMatrix();
      grass.setMatrixAt(i, dummy.matrix);
      seeds[i] = rand();
    }
    grassGeo.setAttribute('aSeed', new InstancedBufferAttribute(seeds, 1));
  }
  grass.frustumCulled = false;
  scene.add(grass);

  // Soft round shadows to stand the cut-outs on the ground.
  let shadowTexture = null;
  const shadowGeo = new CircleGeometry(0.5, 20);
  shadowGeo.rotateX(-Math.PI / 2);
  function addShadow(width) {
    if (!shadowTexture) shadowTexture = softShadowTexture(createCanvas);
    const mesh = new Mesh(shadowGeo, new MeshBasicMaterial({ map: shadowTexture, transparent: true, depthWrite: false }));
    mesh.scale.set(width, 1, width * 0.45);
    mesh.renderOrder = 1;
    scene.add(mesh);
    return mesh;
  }

  // Cut-out sprites made from the painted art.
  function makeSprite(name) {
    const material = new SpriteMaterial({ map: textures[name] || null, transparent: true, alphaTest: 0.2 });
    const sprite = new Sprite(material);
    sprite.center.set(0.5, 0);
    sprite.visible = Boolean(textures[name]?.image);
    scene.add(sprite);
    return sprite;
  }

  function setSprite(sprite, name, height, { flip = false, squashX = 1, opacity = 1 } = {}) {
    const tex = textures[name];
    if (!tex || !tex.image || !tex.image.width) {
      sprite.visible = false;
      return;
    }
    if (sprite.material.map !== tex) {
      sprite.material.map = tex;
      sprite.material.needsUpdate = true;
    }
    const aspect = tex.image.width / tex.image.height;
    sprite.scale.set(height * aspect * (flip ? -1 : 1) * squashX, height, 1);
    sprite.material.opacity = opacity;
    sprite.visible = opacity > 0.01 && height > 0.001;
  }

  const visitorSprites = {};
  const visitorShadows = {};
  function visitorSprite(id, art) {
    if (!visitorSprites[id]) visitorSprites[id] = makeSprite(art);
    return visitorSprites[id];
  }

  const foxSprite = makeSprite('foxIdle');
  const foxShadow = addShadow(1.3);

  // Petals for the celebration.
  const PETALS = 120;
  const petalGeo = new PlaneGeometry(0.09, 0.05);
  const petals = new InstancedMesh(petalGeo, new MeshBasicMaterial({ side: DoubleSide }), PETALS);
  const petalColors = ['#F9C74F', '#F8961E', '#F4A3C0', '#FFFFFF', '#FFD6E0'];
  const petalSeeds = [];
  for (let i = 0; i < PETALS; i++) {
    petalSeeds.push({ x: (rand() - 0.5) * 16, z: 3 - rand() * 10, speed: 0.6 + rand() * 0.7, phase: rand() * 10, top: 4 + rand() * 3 });
    petals.setColorAt(i, new Color(petalColors[i % petalColors.length]));
  }
  petals.visible = false;
  petals.frustumCulled = false;
  scene.add(petals);

  // --- Lifecycle ---------------------------------------------------------
  function load() {
    if (renderer || failed) return;
    try {
      glCanvas = createCanvas();
      renderer = new RendererCtor({ canvas: glCanvas, antialias: true, alpha: false, preserveDrawingBuffer: true, powerPreference: 'low-power' });
      renderer.outputColorSpace = SRGBColorSpace;
    } catch {
      failed = true;
      renderer = null;
      return;
    }
    for (const [name, src] of Object.entries(MEADOW_ART)) {
      if (['sky', 'far', 'groundDamaged', 'groundRestored', 'mid', 'foreground'].includes(name)) continue;
      loader.load(src, (tex) => {
        tex.colorSpace = SRGBColorSpace;
        tex.anisotropy = 4;
        textures[name] = tex;
      }, undefined, () => {});
    }
  }

  function isReady() {
    return Boolean(renderer) && !failed && Boolean(textures.foxIdle && textures.seedling);
  }

  function hasFailed() {
    return failed;
  }

  function reset() {
    plantChanges.clear();
    arrivals.clear();
    for (const { sprite, shadow } of plantSprites.values()) {
      sprite.visible = false;
      shadow.visible = false;
    }
    for (const sprite of Object.values(visitorSprites)) sprite.visible = false;
    for (const shadow of Object.values(visitorShadows)) shadow.visible = false;
    foxMood = { pose: 'foxIdle', until: 0 };
    celebratingSince = 0;
    restoredShown = 0;
    lastPlantCount = 0;
    Object.assign(fox, { x: -4.4, z: 2.2, targetX: -4.4, targetZ: 2.2, facing: 1, jumpAt: 0 });
  }

  function celebrate() {
    celebratingSince = now();
  }

  function cheer() {
    foxMood = { pose: 'foxHappy', until: now() + 1200 };
    fox.jumpAt = now();
  }

  function notice() {
    if (foxMood.pose !== 'foxHappy') foxMood = { pose: 'foxLook', until: now() + 900 };
  }

  function arrival(id, t) {
    if (!arrivals.has(id)) arrivals.set(id, t);
    if (prefersReducedMotion()) return 1;
    return clamp01((t - arrivals.get(id)) / 1100);
  }

  function placeCamera(width, height, t, progress, calm) {
    const aspect = width / Math.max(1, height);
    camera.aspect = aspect;
    camera.fov = aspect < 1 ? 46 : 40;
    // Keep the whole flower bed in view on narrow (portrait) screens.
    const halfWidth = 5.8 * spread;
    const fit = halfWidth / (Math.tan((camera.fov * Math.PI) / 360) * aspect);
    const distance = Math.max(9, fit) * (1 - 0.06 * progress);
    scene.fog.near = distance + 10;
    scene.fog.far = distance + 60;
    const drift = calm ? 0 : Math.sin(t / 7000) * 0.5;
    const orbit = celebratingSince && !calm ? Math.sin((t - celebratingSince) / 3000) * 0.08 : 0;
    camera.position.set(drift + Math.sin(orbit) * distance, 1.5 + distance * 0.17, Math.cos(orbit) * distance - 0.6);
    camera.lookAt(0, 2.0, -1.6);
    // The on-screen keyboard covers the bottom of the canvas, so shift the
    // view down a little and the meadow sits in the part kids can see.
    const keyboardShare = clamp01(1 - getKeyboardTop() / height);
    camera.setViewOffset(width, height, 0, height * keyboardShare * 0.45, width, height);
    camera.updateProjectionMatrix();
  }

  const colorDry = new Color();
  function updateColors(restored) {
    groundMat.color.copy(colorDry.set(PALETTE.soil)).lerp(new Color(PALETTE.grass), restored);
    hillMat.color.set(PALETTE.hillDry).lerp(new Color(PALETTE.hillGreen), restored);
    leafMat.color.set(PALETTE.treeDry).lerp(new Color(PALETTE.tree), restored);
    for (const { crown } of trees) crown.scale.setScalar(0.75 + restored * 0.35);
    grassMat.uniforms.uRestore.value = restored;
    grassMat.uniforms.uGrow.value = 0.45 + restored * 0.75;
  }

  function drawPlants(plan, t, calm) {
    for (const plant of plan.plants) {
      const prev = plantChanges.get(plant.index);
      if (!prev || prev.stage !== plant.stage) plantChanges.set(plant.index, { stage: plant.stage, at: t });
      if (!plantSprites.has(plant.index)) {
        plantSprites.set(plant.index, { sprite: makeSprite('seedling'), shadow: addShadow(0.6) });
      }
      const { sprite, shadow } = plantSprites.get(plant.index);
      const age = calm ? 1 : clamp01((t - plantChanges.get(plant.index).at) / 500);
      const pop = calm ? 1 : Math.max(0.15, easeOutBack(age));
      const sway = calm ? 1 : 1 + Math.sin(t / 900 + plant.index) * 0.03;
      let name = ['seedling', 'young', 'flowering'][plant.stage];
      let h = [0.45, 0.95, 1.35][plant.stage];
      if (plant.kind !== 'susan' && plant.stage === 2) {
        name = plant.kind;
        h = 1.7;
      }
      const p = slotPosition(plant, spread);
      sprite.position.set(p.x, p.y - 0.05, p.z);
      setSprite(sprite, name, h * pop, { squashX: sway });
      shadow.position.set(p.x, p.y + 0.02, p.z);
      shadow.scale.set(0.5 + plant.stage * 0.35, 1, (0.5 + plant.stage * 0.35) * 0.45);
      shadow.visible = true;
    }
    for (const [index, { sprite, shadow }] of plantSprites) {
      if (index >= plan.plants.length) {
        sprite.visible = false;
        shadow.visible = false;
      }
    }
  }

  function placeVisitor(id, art, { x: baseX, z, height, yOffset = 0, opacity = 1, flip = false, squashX = 1, shadow = 0 }) {
    const sprite = visitorSprite(id, art);
    const x = baseX * spread;
    const y = groundHeight(x, z);
    sprite.position.set(x, y + yOffset, z);
    setSprite(sprite, art, height, { opacity, flip, squashX });
    if (shadow) {
      if (!visitorShadows[id]) visitorShadows[id] = addShadow(shadow);
      visitorShadows[id].position.set(x, y + 0.02, z);
      visitorShadows[id].visible = opacity > 0.05;
      visitorShadows[id].material.opacity = opacity * (yOffset > 0.3 ? 0.5 : 1);
    }
  }

  function drawVisitors(plan, t, calm) {
    const visitors = new Set(plan.visitors);
    for (const id of Object.keys(visitorSprites)) {
      if (!visitors.has(id)) {
        visitorSprites[id].visible = false;
        if (visitorShadows[id]) visitorShadows[id].visible = false;
      }
    }
    if (visitors.has('beehotel')) {
      const a = arrival('beehotel', t);
      placeVisitor('beehotel', 'beehotel', { x: 4.6, z: -3.4, height: 1.6 * (0.6 + 0.4 * easeOutBack(a)), opacity: a, shadow: 0.9 });
    }
    if (visitors.has('nestbox')) {
      const a = arrival('nestbox', t);
      const h = 2.1 * (0.6 + 0.4 * easeOutBack(a));
      placeVisitor('nestbox', 'nestbox', { x: -4.9, z: -3.1, height: h, opacity: a, shadow: 0.9 });
      if (visitors.has('bluebird')) {
        const b = arrival('bluebird', t);
        const hop = calm ? 0 : Math.abs(Math.sin(t / 700)) * 0.06;
        placeVisitor('bluebird', 'bluebird', {
          x: -4.9 + (1 - b) * 2.5,
          z: -3.05,
          height: 0.55,
          yOffset: h * 0.96 + hop + (1 - b) * 1.6,
          opacity: b,
          flip: b < 1,
        });
      }
    }
    if (visitors.has('cottontail')) {
      const a = arrival('cottontail', t);
      const hop = calm || a >= 1 ? 0 : Math.abs(Math.sin(a * Math.PI * 4)) * 0.35;
      placeVisitor('cottontail', 'cottontail', {
        x: -2.8 + a * 1.2,
        z: 0.9,
        height: 0.75,
        yOffset: hop,
        opacity: Math.min(1, a * 2),
        shadow: 0.7,
      });
    }
    if (visitors.has('bee')) {
      const a = arrival('bee', t);
      const s = t / 1500;
      const x = calm ? 1.5 : 1.5 + Math.sin(s) * 2.4;
      const z = calm ? -0.8 : -0.8 + Math.sin(s * 2) * 1.2;
      placeVisitor('bee', 'bee', {
        x,
        z,
        height: 0.38,
        yOffset: 1.3 + (calm ? 0 : Math.sin(t / 300) * 0.1) + (1 - a) * 2,
        opacity: a,
        flip: !calm && Math.cos(s) < 0,
      });
    }
    for (const [id, phase, lane] of [['monarch', 0, -1.6], ['monarch2', 2.4, 2.6]]) {
      if (!visitors.has(id)) continue;
      const a = arrival(id, t);
      const s = t / 2600 + phase;
      const x = calm ? lane : lane + Math.sin(s) * 2.2;
      const z = calm ? -1.5 : -1.5 + Math.cos(s * 1.3) * 1.6;
      const flap = calm ? 1 : 0.55 + Math.abs(Math.sin(t / 120 + phase)) * 0.45;
      placeVisitor(id, 'monarch', {
        x,
        z,
        height: 0.45,
        yOffset: 1.8 + (calm ? 0 : Math.sin(t / 600 + phase) * 0.25) + (1 - a) * 2.5,
        opacity: a,
        squashX: flap,
        flip: !calm && Math.cos(s) < 0,
      });
    }
  }

  function drawFox(plan, t, dt, calm) {
    // The fox trots over to each new flower to have a look.
    if (plan.plants.length > lastPlantCount) {
      const newest = plan.plants[plan.plants.length - 1];
      const p = slotPosition(newest);
      const side = p.x > -3 ? -1 : 1;
      fox.targetX = p.x + side * 1.1;
      fox.targetZ = Math.min(2.4, p.z + 0.35);
    }
    lastPlantCount = plan.plants.length;
    if (celebratingSince) {
      fox.targetX = -0.6;
      fox.targetZ = 1.6;
    }
    const dx = fox.targetX - fox.x;
    const dz = fox.targetZ - fox.z;
    const dist = Math.hypot(dx, dz);
    let moving = false;
    if (calm) {
      fox.x = fox.targetX;
      fox.z = fox.targetZ;
    } else if (dist > 0.05) {
      const step = Math.min(dist, (dt / 1000) * 4.2);
      fox.x += (dx / dist) * step;
      fox.z += (dz / dist) * step;
      moving = true;
      if (Math.abs(dx) > 0.05) fox.facing = dx > 0 ? 1 : -1;
    }

    if (foxMood.until && t > foxMood.until) foxMood = { pose: 'foxIdle', until: 0 };
    let pose = foxMood.pose;
    if (celebratingSince) pose = 'foxHappy';

    let lift = 0;
    if (!calm) {
      if (moving) lift = Math.abs(Math.sin(t / 90)) * 0.12;
      const sinceJump = t - fox.jumpAt;
      if (fox.jumpAt && sinceJump < 600) lift = Math.max(lift, Math.sin((sinceJump / 600) * Math.PI) * 0.55);
      if (celebratingSince) lift = Math.max(lift, Math.abs(Math.sin(t / 260)) * 0.3);
    }
    const breathe = calm ? 1 : 1 + Math.sin(t / 800) * 0.012;
    const height = pose === 'foxIdle' ? 1.15 : 1.4;
    const foxX = fox.x * spread;
    const y = groundHeight(foxX, fox.z);
    foxSprite.position.set(foxX, y + lift - 0.02, fox.z);
    // The idle and happy art face right; the looking pose turns toward the words.
    setSprite(foxSprite, pose, height, { flip: fox.facing < 0, squashX: breathe });
    foxShadow.position.set(foxX, y + 0.02, fox.z);
    foxShadow.material.opacity = 1 - Math.min(0.6, lift);
  }

  const petalDummy = new Object3D();
  function drawPetals(t, calm) {
    if (!celebratingSince || calm) {
      petals.visible = false;
      return;
    }
    petals.visible = true;
    const elapsed = (t - celebratingSince) / 1000;
    for (let i = 0; i < PETALS; i++) {
      const s = petalSeeds[i];
      const fall = (elapsed * s.speed + s.phase) % s.top;
      petalDummy.position.set(s.x + Math.sin(elapsed + s.phase) * 0.4, s.top - fall, s.z);
      petalDummy.rotation.set(elapsed * 2 + i, elapsed + s.phase, 0);
      petalDummy.updateMatrix();
      petals.setMatrixAt(i, petalDummy.matrix);
    }
    petals.instanceMatrix.needsUpdate = true;
  }

  /** Paint the scene. `progress` is 0–1 through the level. */
  function draw(progress, wordsDone) {
    if (!renderer) return;
    const width = state.canvasW;
    const height = state.canvasH;
    if (!width || !height) return;
    const t = now();
    const dt = lastFrame ? Math.min(100, t - lastFrame) : 16;
    lastFrame = t;
    const calm = prefersReducedMotion();
    const plan = meadowPlan(progress, wordsDone);
    spread = Math.max(0.5, Math.min(1, width / height / 1.3));

    restoredShown = calm ? plan.restored : lerp(restoredShown, plan.restored, Math.min(1, dt / 700));
    updateColors(restoredShown);
    grassMat.uniforms.uTime.value = t / 1000;
    grassMat.uniforms.uSway.value = calm ? 0 : 1;
    sky.material.uniforms.uWarm.value = celebratingSince ? (calm ? 1 : clamp01((t - celebratingSince) / 1500)) : 0;

    drawPlants(plan, t, calm);
    drawVisitors(plan, t, calm);
    drawFox(plan, t, dt, calm);
    drawPetals(t, calm);

    const ratio = Math.min(1.25, globalThis.devicePixelRatio || 1);
    renderer.setPixelRatio(ratio);
    const size = renderer.getSize(new Vector2());
    if (size.x !== width || size.y !== height) renderer.setSize(width, height, false);
    placeCamera(width, height, t, progress, calm);
    renderer.render(scene, camera);
    context.drawImage(glCanvas, 0, 0, width, height);
  }

  function dispose() {
    renderer?.dispose();
    renderer = null;
  }

  return { load, isReady, hasFailed, reset, draw, cheer, notice, celebrate, isCelebrating: () => celebratingSince > 0, dispose };
}
