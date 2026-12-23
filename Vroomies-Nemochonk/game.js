/* Vroomies — Skidmarks
   A self-contained, arcade-first top-down racer. No assets or backend required. */
(() => {
  'use strict';

  const $ = (selector) => document.querySelector(selector);
  const $$ = (selector) => [...document.querySelectorAll(selector)];
  const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
  const lerp = (a, b, t) => a + (b - a) * t;
  const TAU = Math.PI * 2;
  const FIXED_STEP = 1 / 120;
  const MAX_SKIDS = 1800;
  const STORAGE = {
    settings: 'vroomies-settings-v1',
    skids: 'vroomies-skids-v1',
    ghost: 'vroomies-ghost-v1',
    record: 'vroomies-record-v1',
    championship: 'vroomies-championship-v1'
  };

  function storageGet(key, fallback) {
    try {
      const value = localStorage.getItem(key);
      return value ? JSON.parse(value) : fallback;
    } catch (_) { return fallback; }
  }
  function storageSet(key, value) {
    try { localStorage.setItem(key, JSON.stringify(value)); } catch (_) { /* private mode */ }
  }
  function storageRemove(key) {
    try { localStorage.removeItem(key); } catch (_) { /* private mode */ }
  }
  function formatTime(seconds) {
    if (!Number.isFinite(seconds)) return '—:—.---';
    const minutes = Math.floor(seconds / 60);
    const secs = Math.floor(seconds % 60);
    const millis = Math.floor((seconds % 1) * 1000);
    return `${String(minutes).padStart(2, '0')}:${String(secs).padStart(2, '0')}.${String(millis).padStart(3, '0')}`;
  }
  function angleDifference(target, current) {
    let difference = (target - current + Math.PI) % TAU;
    if (difference < 0) difference += TAU;
    return difference - Math.PI;
  }
  function smoothstep(value) {
    value = clamp(value, 0, 1);
    return value * value * (3 - 2 * value);
  }

  const defaults = {
    opponents: 7,
    laps: 2,
    difficulty: 1,
    season: 'summer',
    weather: 'clear',
    time: 'day',
    camera: 'chase',
    skidmarks: true,
    damage: true,
    crowd: true,
    carColor: '#d7ff3f',
    upgrade: 0,
    carTier: 0,
    credits: 0
  };
  let settings = Object.assign({}, defaults, storageGet(STORAGE.settings, {}));
  let selectedMode = 'race';
  let gameState = 'menu';
  let previousState = 'menu';
  let player = null;
  let cars = [];
  let demoCars = [];
  let ghostCar = null;
  let race = null;
  let championship = storageGet(STORAGE.championship, { round: 1, playerPoints: 0 });
  let skidData = storageGet(STORAGE.skids, []);
  if (!Array.isArray(skidData)) skidData = [];
  let skidSaveCountdown = 0;
  let toastTimer = 0;
  let worldClock = 0;
  let cameraModeIndex = 0;
  let lastFrame = performance.now();
  let accumulator = 0;
  let minimapContext = null;

  function saveSettings() {
    storageSet(STORAGE.settings, settings);
    syncSettingsUI();
  }

  // ---------------------------------------------------------------------------
  // Renderer and lighting
  // ---------------------------------------------------------------------------
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x8fb7c4);
  scene.fog = new THREE.Fog(0x8fb7c4, 170, 460);
  const camera = new THREE.PerspectiveCamera(48, innerWidth / innerHeight, 0.1, 1200);
  camera.position.set(0, 145, 175);
  const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
  renderer.setPixelRatio(Math.min(devicePixelRatio || 1, 2));
  renderer.setSize(innerWidth, innerHeight);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.08;
  $('#scene').appendChild(renderer.domElement);

  const hemisphere = new THREE.HemisphereLight(0xd8f1ff, 0x526344, 1.35);
  scene.add(hemisphere);
  const sun = new THREE.DirectionalLight(0xfff1d2, 2.1);
  sun.position.set(-90, 140, 70);
  scene.add(sun);
  const fill = new THREE.DirectionalLight(0x91b8ff, 0.28);
  fill.position.set(100, 60, -100);
  scene.add(fill);

  function noiseTexture(base, fleck, size = 128) {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = size;
    const context = canvas.getContext('2d');
    context.fillStyle = base;
    context.fillRect(0, 0, size, size);
    let seed = 91;
    const random = () => {
      seed = (seed * 16807) % 2147483647;
      return (seed - 1) / 2147483646;
    };
    for (let i = 0; i < size * 5; i++) {
      context.globalAlpha = 0.08 + random() * 0.18;
      context.fillStyle = random() > 0.48 ? fleck : '#ffffff';
      const radius = random() * 2.2 + 0.3;
      context.fillRect(random() * size, random() * size, radius, radius);
    }
    context.globalAlpha = 1;
    const texture = new THREE.CanvasTexture(canvas);
    texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
    texture.colorSpace = THREE.SRGBColorSpace;
    return texture;
  }

  const grassTexture = noiseTexture('#64834e', '#314c35');
  grassTexture.repeat.set(32, 32);
  const asphaltTexture = noiseTexture('#505558', '#252b2e');
  asphaltTexture.repeat.set(2, 30);
  const groundMaterial = new THREE.MeshStandardMaterial({ map: grassTexture, color: 0xffffff, roughness: 1 });
  const ground = new THREE.Mesh(new THREE.PlaneGeometry(620, 620), groundMaterial);
  ground.rotation.x = -Math.PI / 2;
  ground.position.y = -0.12;
  scene.add(ground);

  // ---------------------------------------------------------------------------
  // Circuit: a closed, elevated ribbon with jumps and a bridge.
  // ---------------------------------------------------------------------------
  const controlPoints = [
    [-120, -90], [-40, -90], [40, -90], [120, -90],
    [145, -60], [145, 10], [120, 45], [70, 45],
    [35, 15], [0, 15], [-35, 45], [-80, 45],
    [-120, 75], [-150, 45], [-150, -30], [-135, -65]
  ].map(([x, z]) => new THREE.Vector3(x, 0, z));
  const curve = new THREE.CatmullRomCurve3(controlPoints, true, 'catmullrom', 0.18);
  const SAMPLE_COUNT = 720;
  const TRACK_WIDTH = 19;
  const track = [];

  function heightAtProgress(progress) {
    const p = ((progress % 1) + 1) % 1;
    let height = 0;
    const jump = (center, length, amplitude) => {
      const local = (p - center + length / 2) / length;
      if (local >= 0 && local <= 1) height = Math.max(height, Math.sin(local * Math.PI) * amplitude);
    };
    jump(0.18, 0.052, 2.4);
    jump(0.79, 0.045, 2.0);
    const bridgeLocal = (p - 0.535) / 0.095;
    if (bridgeLocal >= 0 && bridgeLocal <= 1) {
      const edge = Math.min(smoothstep(bridgeLocal / 0.22), smoothstep((1 - bridgeLocal) / 0.22));
      height = Math.max(height, edge * 5.8);
    }
    return height;
  }

  for (let i = 0; i < SAMPLE_COUNT; i++) {
    const progress = i / SAMPLE_COUNT;
    const position = curve.getPointAt(progress);
    const tangent = curve.getTangentAt(progress).normalize();
    const normal = new THREE.Vector3(-tangent.z, 0, tangent.x).normalize();
    position.y = heightAtProgress(progress);
    track.push({ position, tangent, normal, progress, width: TRACK_WIDTH, index: i });
  }

  function sampleAt(progress) {
    const wrapped = ((progress % 1) + 1) % 1;
    const exact = wrapped * SAMPLE_COUNT;
    const index = Math.floor(exact) % SAMPLE_COUNT;
    const next = (index + 1) % SAMPLE_COUNT;
    const fraction = exact - Math.floor(exact);
    const a = track[index];
    const b = track[next];
    return {
      position: a.position.clone().lerp(b.position, fraction),
      tangent: a.tangent.clone().lerp(b.tangent, fraction).normalize(),
      normal: a.normal.clone().lerp(b.normal, fraction).normalize(),
      progress: wrapped,
      index
    };
  }

  function nearestTrack(position, hint = null) {
    let best = hint == null ? 0 : hint;
    let bestDistance = Infinity;
    const check = (index) => {
      const sample = track[index];
      const dx = position.x - sample.position.x;
      const dz = position.z - sample.position.z;
      const distance = dx * dx + dz * dz;
      if (distance < bestDistance) { bestDistance = distance; best = index; }
    };
    if (hint == null) {
      for (let i = 0; i < SAMPLE_COUNT; i++) check(i);
    } else {
      for (let offset = -48; offset <= 48; offset++) check((hint + offset + SAMPLE_COUNT) % SAMPLE_COUNT);
      if (bestDistance > 130 * 130) {
        bestDistance = Infinity;
        for (let i = 0; i < SAMPLE_COUNT; i++) check(i);
      }
    }
    const sample = track[best];
    const dx = position.x - sample.position.x;
    const dz = position.z - sample.position.z;
    const lateral = dx * sample.normal.x + dz * sample.normal.z;
    const along = dx * sample.tangent.x + dz * sample.tangent.z;
    const progress = ((best + clamp(along / 2.2, -0.45, 0.45)) / SAMPLE_COUNT + 1) % 1;
    return { index: best, sample, lateral, along, distance: Math.sqrt(bestDistance), progress };
  }

  function makeRibbon(offsetA, offsetB, yOffset, material, colored = false) {
    const positions = [];
    const uvs = [];
    const colors = [];
    const indices = [];
    const color = new THREE.Color();
    for (let i = 0; i <= SAMPLE_COUNT; i++) {
      const sample = track[i % SAMPLE_COUNT];
      const a = sample.position.clone().addScaledVector(sample.normal, offsetA);
      const b = sample.position.clone().addScaledVector(sample.normal, offsetB);
      a.y += yOffset; b.y += yOffset;
      positions.push(a.x, a.y, a.z, b.x, b.y, b.z);
      uvs.push(0, i / 18, 1, i / 18);
      if (colored) {
        const shade = Math.floor(i / 5) % 2 ? 0.92 : 1;
        color.set(i % 10 < 5 ? '#e8e4d7' : '#d84b3e').multiplyScalar(shade);
        colors.push(color.r, color.g, color.b, color.r, color.g, color.b);
      }
    }
    for (let i = 0; i < SAMPLE_COUNT; i++) {
      const a = i * 2;
      indices.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
    }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    if (colored) geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
    geometry.setIndex(indices);
    geometry.computeVertexNormals();
    const mesh = new THREE.Mesh(geometry, material);
    scene.add(mesh);
    return mesh;
  }

  const trackMaterial = new THREE.MeshStandardMaterial({ map: asphaltTexture, color: 0xffffff, roughness: 0.93, metalness: 0.03, side: THREE.DoubleSide });
  makeRibbon(-TRACK_WIDTH / 2, TRACK_WIDTH / 2, 0, trackMaterial);
  const curbMaterial = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.8, side: THREE.DoubleSide });
  makeRibbon(-TRACK_WIDTH / 2 - 1.15, -TRACK_WIDTH / 2, 0.07, curbMaterial, true);
  makeRibbon(TRACK_WIDTH / 2, TRACK_WIDTH / 2 + 1.15, 0.07, curbMaterial, true);

  // Dashed center line.
  const dashGeometry = new THREE.BoxGeometry(0.18, 0.035, 2.25);
  const dashMaterial = new THREE.MeshBasicMaterial({ color: 0xe8e5c9 });
  const dashCount = Math.floor(SAMPLE_COUNT / 11);
  const dashes = new THREE.InstancedMesh(dashGeometry, dashMaterial, dashCount);
  const dummy = new THREE.Object3D();
  for (let i = 0; i < dashCount; i++) {
    const sample = track[i * 11];
    dummy.position.copy(sample.position);
    dummy.position.y += 0.075;
    dummy.rotation.set(0, Math.atan2(sample.tangent.x, sample.tangent.z), 0);
    dummy.scale.set(1, 1, 1);
    dummy.updateMatrix();
    dashes.setMatrixAt(i, dummy.matrix);
  }
  scene.add(dashes);

  // Start/finish checker and gantry.
  const startSample = track[0];
  const startGroup = new THREE.Group();
  startGroup.position.copy(startSample.position);
  startGroup.rotation.y = Math.atan2(startSample.tangent.x, startSample.tangent.z);
  scene.add(startGroup);
  for (let i = 0; i < 12; i++) {
    const tile = new THREE.Mesh(
      new THREE.BoxGeometry(TRACK_WIDTH / 12, 0.045, 1.65),
      new THREE.MeshBasicMaterial({ color: i % 2 ? 0x171b1d : 0xf1eedb })
    );
    tile.position.set((i - 5.5) * TRACK_WIDTH / 12, 0.11, 0);
    startGroup.add(tile);
  }
  const gantryMaterial = new THREE.MeshStandardMaterial({ color: 0x20272b, roughness: 0.65, metalness: 0.35 });
  for (const side of [-1, 1]) {
    const post = new THREE.Mesh(new THREE.BoxGeometry(0.65, 8, 0.65), gantryMaterial);
    post.position.set(side * (TRACK_WIDTH / 2 + 1.8), 4, 0);
    startGroup.add(post);
  }
  const beam = new THREE.Mesh(new THREE.BoxGeometry(TRACK_WIDTH + 4.2, 0.65, 0.8), gantryMaterial);
  beam.position.y = 8;
  startGroup.add(beam);
  const bannerCanvas = document.createElement('canvas');
  bannerCanvas.width = 512; bannerCanvas.height = 96;
  const bannerContext = bannerCanvas.getContext('2d');
  bannerContext.fillStyle = '#d7ff3f'; bannerContext.fillRect(0, 0, 512, 96);
  bannerContext.fillStyle = '#11161a'; bannerContext.font = 'italic 900 52px Arial';
  bannerContext.textAlign = 'center'; bannerContext.textBaseline = 'middle';
  bannerContext.fillText('VROOMIES  /  LE QUARTIER', 256, 50);
  const bannerTexture = new THREE.CanvasTexture(bannerCanvas);
  const banner = new THREE.Mesh(new THREE.PlaneGeometry(15, 2.8), new THREE.MeshBasicMaterial({ map: bannerTexture, side: THREE.DoubleSide }));
  banner.position.set(0, 7.1, 0.45);
  startGroup.add(banner);

  // Bridge supports and the road passing underneath.
  const bridgeSample = sampleAt(0.535);
  const underRoad = new THREE.Mesh(new THREE.BoxGeometry(15, 0.08, 105), new THREE.MeshStandardMaterial({ color: 0x3d4447, roughness: 1 }));
  underRoad.position.copy(bridgeSample.position);
  underRoad.position.y = 0.02;
  underRoad.rotation.y = Math.atan2(bridgeSample.tangent.x, bridgeSample.tangent.z) + Math.PI / 2;
  scene.add(underRoad);
  for (let i = 0; i < 8; i++) {
    const sample = sampleAt(0.50 + i * 0.011);
    if (sample.position.y < 2) continue;
    for (const side of [-1, 1]) {
      const support = new THREE.Mesh(new THREE.BoxGeometry(0.8, sample.position.y, 0.8), gantryMaterial);
      support.position.copy(sample.position).addScaledVector(sample.normal, side * (TRACK_WIDTH / 2 - 1));
      support.position.y = sample.position.y / 2;
      scene.add(support);
    }
  }

  // A dirt connector cuts across the infield: the shortest line is not always paved.
  const shortcutA = sampleAt(0.36).position;
  const shortcutB = sampleAt(0.44).position;
  const shortcutDelta = shortcutB.clone().sub(shortcutA);
  const shortcutLength = shortcutDelta.length();
  const shortcut = new THREE.Mesh(
    new THREE.BoxGeometry(7, 0.07, shortcutLength),
    new THREE.MeshStandardMaterial({ color: 0x8a7352, roughness: 1 })
  );
  shortcut.position.copy(shortcutA).lerp(shortcutB, 0.5);
  shortcut.position.y = 0.035;
  shortcut.rotation.y = Math.atan2(shortcutDelta.x, shortcutDelta.z);
  scene.add(shortcut);

  function makeTrackSign(text, progress, side = 1, color = '#d7ff3f') {
    const sample = sampleAt(progress);
    const canvas = document.createElement('canvas');
    canvas.width = 256; canvas.height = 112;
    const context = canvas.getContext('2d');
    context.fillStyle = '#151b1f'; context.fillRect(0, 0, 256, 112);
    context.strokeStyle = color; context.lineWidth = 5; context.strokeRect(4, 4, 248, 104);
    context.fillStyle = color; context.font = 'italic 900 30px Arial';
    context.textAlign = 'center'; context.textBaseline = 'middle';
    context.fillText(text, 128, 58);
    const texture = new THREE.CanvasTexture(canvas);
    const sign = new THREE.Mesh(new THREE.PlaneGeometry(5.8, 2.55), new THREE.MeshBasicMaterial({ map: texture, side: THREE.DoubleSide }));
    sign.position.copy(sample.position).addScaledVector(sample.normal, side * (TRACK_WIDTH / 2 + 4));
    sign.position.y += 3.1;
    sign.rotation.y = Math.atan2(sample.tangent.x, sample.tangent.z) + Math.PI / 2;
    scene.add(sign);
    const post = new THREE.Mesh(new THREE.BoxGeometry(0.18, 3, 0.18), gantryMaterial);
    post.position.copy(sign.position); post.position.y = sample.position.y + 1.5;
    scene.add(post);
  }
  makeTrackSign('SLIDE ZONE', 0.115, 1);
  makeTrackSign('SAUT', 0.18, -1, '#ff6338');
  makeTrackSign('RACCOURCI', 0.36, 1, '#ffcf5c');

  // ---------------------------------------------------------------------------
  // Hand-painted low-poly environment.
  // ---------------------------------------------------------------------------
  let randomSeed = 1994;
  function random() {
    randomSeed = (randomSeed * 16807) % 2147483647;
    return (randomSeed - 1) / 2147483646;
  }
  function distanceToTrack(x, z) {
    let minimum = Infinity;
    for (let i = 0; i < SAMPLE_COUNT; i += 8) {
      const sample = track[i];
      const dx = x - sample.position.x;
      const dz = z - sample.position.z;
      minimum = Math.min(minimum, dx * dx + dz * dz);
    }
    return Math.sqrt(minimum);
  }

  const treeCount = 125;
  const trunkMesh = new THREE.InstancedMesh(
    new THREE.CylinderGeometry(0.42, 0.65, 4.5, 5),
    new THREE.MeshStandardMaterial({ color: 0x65503a, roughness: 1 }), treeCount
  );
  const crownMaterial = new THREE.MeshStandardMaterial({ color: 0x315e3c, roughness: 1, flatShading: true });
  const crownMesh = new THREE.InstancedMesh(new THREE.IcosahedronGeometry(3.4, 0), crownMaterial, treeCount);
  let treeIndex = 0;
  for (let attempt = 0; attempt < 1000 && treeIndex < treeCount; attempt++) {
    const x = (random() - 0.5) * 480;
    const z = (random() - 0.5) * 480;
    if (distanceToTrack(x, z) < TRACK_WIDTH / 2 + 8) continue;
    const scale = 0.65 + random() * 1.25;
    dummy.position.set(x, 2.1 * scale, z);
    dummy.rotation.set(0, random() * TAU, 0);
    dummy.scale.set(scale, scale, scale);
    dummy.updateMatrix(); trunkMesh.setMatrixAt(treeIndex, dummy.matrix);
    dummy.position.y = 5.7 * scale;
    dummy.rotation.set(random(), random() * TAU, random());
    dummy.scale.set(scale * (0.8 + random() * 0.5), scale, scale * (0.8 + random() * 0.5));
    dummy.updateMatrix(); crownMesh.setMatrixAt(treeIndex, dummy.matrix);
    crownMesh.setColorAt(treeIndex, new THREE.Color().setHSL(0.27 + random() * 0.09, 0.35 + random() * 0.25, 0.25 + random() * 0.16));
    treeIndex++;
  }
  trunkMesh.count = crownMesh.count = treeIndex;
  scene.add(trunkMesh, crownMesh);

  const rockMesh = new THREE.InstancedMesh(
    new THREE.DodecahedronGeometry(1.5, 0),
    new THREE.MeshStandardMaterial({ color: 0x7c8276, roughness: 1, flatShading: true }), 38
  );
  for (let i = 0; i < 38; i++) {
    let x, z;
    do { x = (random() - 0.5) * 450; z = (random() - 0.5) * 450; } while (distanceToTrack(x, z) < TRACK_WIDTH / 2 + 5);
    dummy.position.set(x, 0.5, z);
    dummy.rotation.set(random() * 2, random() * TAU, random() * 2);
    dummy.scale.set(0.5 + random() * 1.8, 0.4 + random() * 1.2, 0.5 + random() * 1.8);
    dummy.updateMatrix(); rockMesh.setMatrixAt(i, dummy.matrix);
  }
  scene.add(rockMesh);

  const buildingColors = [0xb66d50, 0xc4a26a, 0x6d8790, 0x8b6c78, 0xa5a17d];
  const buildingPositions = [
    [-205, -120, 24, 18, 20], [-190, -70, 18, 26, 16], [190, -125, 28, 20, 18],
    [205, -65, 20, 16, 25], [195, 105, 26, 22, 18], [145, 135, 18, 18, 22],
    [-195, 125, 25, 20, 18], [-220, 65, 18, 28, 20], [-65, 145, 24, 16, 18],
    [45, 150, 20, 24, 16], [105, -150, 22, 18, 20], [-75, -150, 28, 18, 16]
  ];
  buildingPositions.forEach(([x, z, w, h, d], index) => {
    const group = new THREE.Group();
    const body = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), new THREE.MeshStandardMaterial({ color: buildingColors[index % buildingColors.length], roughness: 0.9 }));
    body.position.y = h / 2;
    group.add(body);
    const roof = new THREE.Mesh(new THREE.BoxGeometry(w + 1.2, 1.1, d + 1.2), new THREE.MeshStandardMaterial({ color: 0x343b3d, roughness: 0.8 }));
    roof.position.y = h + 0.5;
    group.add(roof);
    const windowMaterial = new THREE.MeshBasicMaterial({ color: 0x9bc4c5 });
    for (let floor = 0; floor < Math.max(1, Math.floor(h / 6)); floor++) {
      for (let side = -1; side <= 1; side += 2) {
        const windowMesh = new THREE.Mesh(new THREE.PlaneGeometry(2.2, 1.5), windowMaterial);
        windowMesh.position.set(side * (w / 2 + 0.02), 3 + floor * 5, 0);
        windowMesh.rotation.y = side * Math.PI / 2;
        group.add(windowMesh);
      }
    }
    group.position.set(x, 0, z);
    scene.add(group);
  });

  // Crowd instances are animated when the interactive crowd option is enabled.
  const crowdCount = 92;
  const crowdBase = [];
  const crowdBody = new THREE.InstancedMesh(
    new THREE.BoxGeometry(0.72, 1.45, 0.62),
    new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.9 }), crowdCount
  );
  const crowdHead = new THREE.InstancedMesh(
    new THREE.SphereGeometry(0.38, 6, 4),
    new THREE.MeshStandardMaterial({ color: 0xd6a27e, roughness: 1 }), crowdCount
  );
  const crowdColors = [0xe45b42, 0xe8c84a, 0x4c8fb5, 0xd8d4c2, 0x8a5ca8, 0x5c8b55];
  for (let i = 0; i < crowdCount; i++) {
    const sample = track[Math.floor(random() * SAMPLE_COUNT)];
    const side = random() > 0.5 ? 1 : -1;
    const position = sample.position.clone().addScaledVector(sample.normal, side * (TRACK_WIDTH / 2 + 3 + random() * 5));
    position.y = sample.position.y;
    crowdBase.push({ position, side, phase: random() * TAU });
    crowdBody.setColorAt(i, new THREE.Color(crowdColors[i % crowdColors.length]));
  }
  scene.add(crowdBody, crowdHead);

  function updateCrowd(time) {
    const center = player && gameState !== 'menu' ? player.pos : new THREE.Vector3();
    for (let i = 0; i < crowdCount; i++) {
      const base = crowdBase[i];
      let x = base.position.x;
      let z = base.position.z;
      let y = base.position.y + Math.sin(time * 3 + base.phase) * 0.08;
      if (settings.crowd && gameState !== 'menu') {
        const dx = x - center.x;
        const dz = z - center.z;
        const distance = Math.hypot(dx, dz);
        if (distance < 15 && distance > 0.01) {
          const push = (15 - distance) * 0.65;
          x += dx / distance * push;
          z += dz / distance * push;
          y += 0.35;
        }
      }
      dummy.position.set(x, y + 0.75, z);
      dummy.rotation.set(0, base.phase, 0);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix(); crowdBody.setMatrixAt(i, dummy.matrix);
      dummy.position.y = y + 1.65;
      dummy.updateMatrix(); crowdHead.setMatrixAt(i, dummy.matrix);
    }
    crowdBody.instanceMatrix.needsUpdate = true;
    crowdHead.instanceMatrix.needsUpdate = true;
  }

  // Street lamps and a small grandstand make the circuit feel inhabited.
  const lampMaterial = new THREE.MeshStandardMaterial({ color: 0x30383b, roughness: 0.7, metalness: 0.4 });
  const lampGlowMaterial = new THREE.MeshBasicMaterial({ color: 0xffe5a3 });
  for (let i = 0; i < 22; i++) {
    const sample = track[(i * 33 + 12) % SAMPLE_COUNT];
    const side = i % 2 ? 1 : -1;
    const group = new THREE.Group();
    const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.18, 7, 6), lampMaterial);
    pole.position.y = 3.5; group.add(pole);
    const lamp = new THREE.Mesh(new THREE.SphereGeometry(0.38, 6, 4), lampGlowMaterial);
    lamp.position.y = 7; group.add(lamp);
    group.position.copy(sample.position).addScaledVector(sample.normal, side * (TRACK_WIDTH / 2 + 2.5));
    group.position.y = sample.position.y;
    scene.add(group);
  }
  const stand = new THREE.Group();
  const standBase = new THREE.Mesh(new THREE.BoxGeometry(28, 2, 8), new THREE.MeshStandardMaterial({ color: 0x59666a, roughness: 0.9 }));
  standBase.position.y = 1; stand.add(standBase);
  for (let row = 0; row < 4; row++) {
    const seat = new THREE.Mesh(new THREE.BoxGeometry(27, 0.7, 1.25), new THREE.MeshStandardMaterial({ color: row % 2 ? 0xd7ff3f : 0x313a3e }));
    seat.position.set(0, 2.2 + row * 0.75, -3 + row * 1.5); stand.add(seat);
  }
  stand.position.copy(track[8].position).addScaledVector(track[8].normal, TRACK_WIDTH / 2 + 10);
  stand.rotation.y = Math.atan2(track[8].tangent.x, track[8].tangent.z);
  scene.add(stand);

  // Puddles are only visible in rain.
  const puddles = new THREE.Group();
  const puddleMaterial = new THREE.MeshBasicMaterial({ color: 0x8ac4d4, transparent: true, opacity: 0.28, depthWrite: false });
  for (let i = 0; i < 28; i++) {
    const sample = track[Math.floor(random() * SAMPLE_COUNT)];
    const puddle = new THREE.Mesh(new THREE.CircleGeometry(1 + random() * 2.8, 12), puddleMaterial);
    puddle.rotation.x = -Math.PI / 2;
    puddle.scale.y = 0.35 + random() * 0.5;
    puddle.position.copy(sample.position).addScaledVector(sample.normal, (random() - 0.5) * TRACK_WIDTH * 0.75);
    puddle.position.y += 0.09;
    puddles.add(puddle);
  }
  scene.add(puddles);

  // Weather particles and stars.
  function makeWeatherParticles(count, color, size, opacity) {
    const positions = new Float32Array(count * 3);
    const speeds = new Float32Array(count);
    for (let i = 0; i < count; i++) {
      positions[i * 3] = (random() - 0.5) * 220;
      positions[i * 3 + 1] = random() * 65;
      positions[i * 3 + 2] = (random() - 0.5) * 220;
      speeds[i] = 12 + random() * 18;
    }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    const material = new THREE.PointsMaterial({ color, size, transparent: true, opacity, depthWrite: false });
    const points = new THREE.Points(geometry, material);
    points.userData.speeds = speeds;
    scene.add(points);
    return points;
  }
  const rainParticles = makeWeatherParticles(850, 0xb9e5f2, 0.22, 0.65);
  const snowParticles = makeWeatherParticles(600, 0xf3f7f2, 0.42, 0.85);
  const leafParticles = makeWeatherParticles(180, 0xd77a35, 0.65, 0.8);
  const starPositions = new Float32Array(300 * 3);
  for (let i = 0; i < 300; i++) {
    starPositions[i * 3] = (random() - 0.5) * 700;
    starPositions[i * 3 + 1] = 100 + random() * 180;
    starPositions[i * 3 + 2] = (random() - 0.5) * 700;
  }
  const starGeometry = new THREE.BufferGeometry();
  starGeometry.setAttribute('position', new THREE.BufferAttribute(starPositions, 3));
  const stars = new THREE.Points(starGeometry, new THREE.PointsMaterial({ color: 0xd9e8ff, size: 1.2, transparent: true, opacity: 0.8 }));
  scene.add(stars);

  // ---------------------------------------------------------------------------
  // Persistent tire marks.
  // ---------------------------------------------------------------------------
  const skidGeometry = new THREE.PlaneGeometry(0.28, 1.35);
  skidGeometry.rotateX(-Math.PI / 2);
  const skidMaterial = new THREE.MeshBasicMaterial({ color: 0x171b19, transparent: true, opacity: 0.72, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2 });
  const skidMesh = new THREE.InstancedMesh(skidGeometry, skidMaterial, MAX_SKIDS);
  skidMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  skidMesh.count = 0;
  skidMesh.frustumCulled = false;
  scene.add(skidMesh);

  function writeSkid(index, data) {
    dummy.position.set(data.x, data.y + 0.085, data.z);
    dummy.rotation.set(0, data.h, 0);
    dummy.scale.set(data.s || 1, 1, data.s || 1);
    dummy.updateMatrix();
    skidMesh.setMatrixAt(index, dummy.matrix);
  }
  function rebuildSkids() {
    skidData = skidData.slice(-MAX_SKIDS);
    skidMesh.count = skidData.length;
    skidData.forEach((data, index) => writeSkid(index, data));
    skidMesh.instanceMatrix.needsUpdate = true;
    skidMesh.visible = settings.skidmarks;
  }
  function addSkid(x, y, z, heading, scale = 1) {
    if (!settings.skidmarks) return;
    skidData.push({ x, y, z, h: heading, s: scale });
    if (skidData.length > MAX_SKIDS) skidData.shift();
    const index = skidData.length - 1;
    writeSkid(index, skidData[index]);
    skidMesh.count = skidData.length;
    skidMesh.instanceMatrix.needsUpdate = true;
    skidSaveCountdown = 2;
  }
  rebuildSkids();

  // A small pooled particle system for smoke, dust, sparks and landing impacts.
  const particleCount = 360;
  const particlePositions = new Float32Array(particleCount * 3);
  const particleColors = new Float32Array(particleCount * 3);
  const particles = [];
  for (let i = 0; i < particleCount; i++) {
    particlePositions[i * 3 + 1] = -999;
    particles.push({ life: 0, velocity: new THREE.Vector3() });
  }
  const particleGeometry = new THREE.BufferGeometry();
  particleGeometry.setAttribute('position', new THREE.BufferAttribute(particlePositions, 3));
  particleGeometry.setAttribute('color', new THREE.BufferAttribute(particleColors, 3));
  const particleSystem = new THREE.Points(particleGeometry, new THREE.PointsMaterial({ size: 0.85, vertexColors: true, transparent: true, opacity: 0.72, depthWrite: false }));
  particleSystem.frustumCulled = false;
  scene.add(particleSystem);
  let particleCursor = 0;
  function emitParticle(position, color, velocity, life = 0.7) {
    const index = particleCursor++ % particleCount;
    const particle = particles[index];
    particle.life = life;
    particle.velocity.copy(velocity);
    particlePositions[index * 3] = position.x;
    particlePositions[index * 3 + 1] = position.y;
    particlePositions[index * 3 + 2] = position.z;
    const c = new THREE.Color(color);
    particleColors[index * 3] = c.r; particleColors[index * 3 + 1] = c.g; particleColors[index * 3 + 2] = c.b;
  }
  function updateParticles(dt) {
    for (let i = 0; i < particleCount; i++) {
      const particle = particles[i];
      if (particle.life <= 0) continue;
      particle.life -= dt;
      if (particle.life <= 0) { particlePositions[i * 3 + 1] = -999; continue; }
      particlePositions[i * 3] += particle.velocity.x * dt;
      particlePositions[i * 3 + 1] += particle.velocity.y * dt;
      particlePositions[i * 3 + 2] += particle.velocity.z * dt;
      particle.velocity.y -= 2 * dt;
    }
    particleGeometry.attributes.position.needsUpdate = true;
    particleGeometry.attributes.color.needsUpdate = true;
  }

  // ---------------------------------------------------------------------------
  // Cars: low-poly bodies, reusable physics state and simple damage visuals.
  // ---------------------------------------------------------------------------
  const wheelGeometry = new THREE.CylinderGeometry(0.47, 0.47, 0.36, 10);
  const wheelMaterial = new THREE.MeshStandardMaterial({ color: 0x171b1d, roughness: 0.85 });
  const rimMaterial = new THREE.MeshStandardMaterial({ color: 0xaab1ac, roughness: 0.35, metalness: 0.65 });
  const glassMaterial = new THREE.MeshStandardMaterial({ color: 0x17323d, roughness: 0.2, metalness: 0.35 });
  const aiColors = [0xff5538, 0x42a5ff, 0xf4f1df, 0xb06cff, 0xff9f1c, 0x54c6a2, 0xe36ca8, 0x8796a5];

  function createCarMesh(color, ghost = false, police = false) {
    const group = new THREE.Group();
    const bodyMaterial = new THREE.MeshStandardMaterial({ color, roughness: 0.52, metalness: 0.18, transparent: ghost, opacity: ghost ? 0.28 : 1 });
    const body = new THREE.Mesh(new THREE.BoxGeometry(2.25, 0.65, 4.5), bodyMaterial);
    body.position.y = 0.72; group.add(body);
    const nose = new THREE.Mesh(new THREE.BoxGeometry(2.05, 0.35, 1.15), bodyMaterial);
    nose.position.set(0, 0.58, 1.85); group.add(nose);
    const cabin = new THREE.Mesh(new THREE.BoxGeometry(1.82, 0.62, 2.05), glassMaterial.clone());
    cabin.position.set(0, 1.23, -0.25); group.add(cabin);
    const roof = new THREE.Mesh(new THREE.BoxGeometry(1.88, 0.16, 1.45), bodyMaterial);
    roof.position.set(0, 1.58, -0.3); group.add(roof);
    const bumperMaterial = new THREE.MeshStandardMaterial({ color: 0x252c2f, roughness: 0.65, metalness: 0.35 });
    for (const z of [-2.28, 2.28]) {
      const bumper = new THREE.Mesh(new THREE.BoxGeometry(2.35, 0.22, 0.22), bumperMaterial);
      bumper.position.set(0, 0.48, z); group.add(bumper);
    }
    const wheels = [];
    for (const x of [-1.17, 1.17]) for (const z of [-1.42, 1.42]) {
      const wheel = new THREE.Mesh(wheelGeometry, wheelMaterial);
      wheel.rotation.z = Math.PI / 2;
      wheel.position.set(x, 0.47, z); group.add(wheel); wheels.push(wheel);
      const rim = new THREE.Mesh(new THREE.CylinderGeometry(0.23, 0.23, 0.38, 8), rimMaterial);
      rim.rotation.z = Math.PI / 2; rim.position.copy(wheel.position); group.add(rim);
    }
    const headlightMaterial = new THREE.MeshBasicMaterial({ color: 0xfff1b0 });
    const tailMaterial = new THREE.MeshBasicMaterial({ color: 0xff3b2f });
    for (const x of [-0.72, 0.72]) {
      const headlight = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.2, 0.08), headlightMaterial);
      headlight.position.set(x, 0.75, 2.29); group.add(headlight);
      const tail = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.18, 0.08), tailMaterial);
      tail.position.set(x, 0.75, -2.29); group.add(tail);
    }
    const spoiler = new THREE.Mesh(new THREE.BoxGeometry(2.15, 0.13, 0.5), bodyMaterial);
    spoiler.position.set(0, 1.18, -2.05); group.add(spoiler);
    const flames = [];
    for (const x of [-0.55, 0.55]) {
      const flame = new THREE.Mesh(new THREE.ConeGeometry(0.18, 1.1, 6), new THREE.MeshBasicMaterial({ color: 0xff9f1c, transparent: true, opacity: 0.85 }));
      flame.rotation.x = -Math.PI / 2;
      flame.position.set(x, 0.48, -2.85);
      flame.visible = false; group.add(flame); flames.push(flame);
    }
    let policeLights = [];
    if (police) {
      for (const [x, color] of [[-0.45, 0xff3344], [0.45, 0x3399ff]]) {
        const light = new THREE.Mesh(new THREE.BoxGeometry(0.55, 0.18, 0.35), new THREE.MeshBasicMaterial({ color }));
        light.position.set(x, 1.78, -0.25); group.add(light); policeLights.push(light);
      }
    }
    if (ghost) {
      group.traverse((object) => {
        if (object.isMesh && object.material) {
          object.material = object.material.clone();
          object.material.transparent = true;
          object.material.opacity = 0.24;
          object.material.depthWrite = false;
        }
      });
    }
    group.userData = { body, bodyMaterial, baseColor: new THREE.Color(color), cabin, wheels, flames, policeLights, ghost };
    return group;
  }

  function makeShadow() {
    const shadow = new THREE.Mesh(new THREE.CircleGeometry(1.65, 16), new THREE.MeshBasicMaterial({ color: 0x111713, transparent: true, opacity: 0.28, depthWrite: false }));
    shadow.rotation.x = -Math.PI / 2;
    scene.add(shadow);
    return shadow;
  }

  function createCar(progress, color, isPlayer = false, options = {}) {
    const sample = sampleAt(progress);
    const lateral = options.lateral || 0;
    const position = sample.position.clone().addScaledVector(sample.normal, lateral);
    const mesh = createCarMesh(color, options.ghost || false, options.police || false);
    scene.add(mesh);
    const shadow = options.ghost ? null : makeShadow();
    const car = {
      mesh, shadow, isPlayer, ai: options.ai || false, police: options.police || false, ghost: options.ghost || false,
      pos: position, vel: new THREE.Vector3(), heading: Math.atan2(sample.tangent.x, sample.tangent.z),
      y: sample.position.y, vy: 0, airborne: false, lastGround: sample.position.y,
      trackIndex: sample.index, progress, lastProgress: progress, lap: 1, lateral: 0, onTrack: true,
      controls: { throttle: 0, brake: 0, steer: 0, handbrake: false },
      skidTimer: 0, damage: 0, disabled: 0, finished: false, finishTime: 0,
      aiIndex: options.aiIndex || 0, demo: options.demo || false, demoProgress: progress,
      lastSpeed: 0, driftScore: 0, topSpeed: 0, policeHeat: 0
    };
    mesh.position.copy(position);
    mesh.rotation.y = car.heading;
    if (shadow) shadow.position.set(position.x, sample.position.y + 0.025, position.z);
    cars.push(car);
    return car;
  }

  function clearCars() {
    for (const car of cars) {
      scene.remove(car.mesh);
      if (car.shadow) scene.remove(car.shadow);
    }
    cars = []; demoCars = []; player = null; ghostCar = null;
    for (const projectile of projectiles) scene.remove(projectile.mesh);
    projectiles.length = 0;
  }

  // ---------------------------------------------------------------------------
  // Input: keyboard and standard gamepad, with remappable browser events.
  // ---------------------------------------------------------------------------
  const keys = Object.create(null);
  const gamepad = { steer: 0, throttle: 0, brake: 0, handbrake: false };
  addEventListener('keydown', (event) => {
    keys[event.code] = true;
    if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space'].includes(event.code)) event.preventDefault();
    if (event.code === 'Escape') {
      if (!$('#settingsModal').classList.contains('hidden')) closeSettings();
      else if (gameState === 'paused') resumeGame();
      else if (gameState === 'racing' || gameState === 'countdown') pauseGame();
    }
    if (event.code === 'KeyR' && (gameState === 'racing' || gameState === 'countdown') && player) resetPlayer();
    if (event.code === 'KeyC' && gameState !== 'menu') cycleCamera();
    if (event.code === 'KeyX' && gameState === 'racing' && player && race && race.mode === 'career') fireWeapon();
  });
  addEventListener('keyup', (event) => { keys[event.code] = false; });
  addEventListener('blur', () => { for (const key of Object.keys(keys)) keys[key] = false; });

  function pollGamepad() {
    const pads = navigator.getGamepads ? navigator.getGamepads() : [];
    const pad = pads && pads[0];
    if (!pad) { gamepad.steer = gamepad.throttle = gamepad.brake = 0; gamepad.handbrake = false; return; }
    gamepad.steer = Math.abs(pad.axes[0] || 0) > 0.12 ? pad.axes[0] : 0;
    gamepad.throttle = pad.buttons[7] ? pad.buttons[7].value : (pad.buttons[0] && pad.buttons[0].pressed ? 1 : 0);
    gamepad.brake = pad.buttons[6] ? pad.buttons[6].value : (pad.buttons[1] && pad.buttons[1].pressed ? 1 : 0);
    gamepad.handbrake = !!(pad.buttons[2] && pad.buttons[2].pressed) || !!(pad.buttons[5] && pad.buttons[5].pressed);
  }

  function rumble(strength = 0.5, duration = 90) {
    const pad = navigator.getGamepads ? navigator.getGamepads()[0] : null;
    const actuator = pad && pad.vibrationActuator;
    if (actuator && actuator.playEffect) {
      actuator.playEffect('dual-rumble', { startDelay: 0, duration, strongMagnitude: strength, weakMagnitude: strength * 0.65 }).catch(() => {});
    }
  }

  function playerControls() {
    const left = keys.ArrowLeft || keys.KeyA;
    const right = keys.ArrowRight || keys.KeyD;
    const up = keys.ArrowUp || keys.KeyW;
    const down = keys.ArrowDown || keys.KeyS;
    const keyboardSteer = (right ? 1 : 0) - (left ? 1 : 0);
    const steer = Math.abs(gamepad.steer) > Math.abs(keyboardSteer) ? gamepad.steer : keyboardSteer;
    return {
      steer: clamp(steer, -1, 1),
      throttle: Math.max(up ? 1 : 0, gamepad.throttle),
      brake: Math.max(down ? 1 : 0, (keys.ShiftLeft || keys.ShiftRight) ? 0.75 : 0, gamepad.brake),
      handbrake: !!keys.Space || gamepad.handbrake
    };
  }

  // ---------------------------------------------------------------------------
  // Arcade vehicle simulation.
  // ---------------------------------------------------------------------------
  function surfaceGrip(car) {
    let grip = car.isPlayer ? 7.4 : 6.4 + settings.difficulty * 0.45;
    if (car.controls.handbrake) grip = 0.72;
    if (settings.season === 'winter') grip *= 0.43;
    if (settings.weather === 'rain') grip *= 0.72;
    if (!car.onTrack) grip *= 0.38;
    if (car.airborne) grip *= 0.16;
    return grip;
  }

  function updateCarPhysics(car, dt) {
    if (car.ghost || car.demo || car.disabled > 0) {
      if (car.disabled > 0) car.disabled -= dt;
      return;
    }
    const controls = car.controls;
    const oldVelocity = car.vel.clone();
    const speed = oldVelocity.length();
    const steeringAuthority = clamp(speed / 5, 0, 1) * (1 - clamp(speed / 150, 0, 0.42));
    const direction = oldVelocity.dot(new THREE.Vector3(Math.sin(car.heading), 0, Math.cos(car.heading))) < -0.5 ? -1 : 1;
    car.heading += controls.steer * steeringAuthority * 1.75 * direction * dt;

    const forward = new THREE.Vector3(Math.sin(car.heading), 0, Math.cos(car.heading));
    const right = new THREE.Vector3(Math.cos(car.heading), 0, -Math.sin(car.heading));
    let forwardSpeed = oldVelocity.dot(forward);
    let lateralSpeed = oldVelocity.dot(right);
    const carTier = settings.carTier || 0;
    const maxSpeed = car.isPlayer ? 43 + carTier * 5 + settings.upgrade * 2.2 : 34 + settings.difficulty * 3.2;
    const acceleration = car.isPlayer ? 23 + carTier * 3 + settings.upgrade * 1.8 : 18 + settings.difficulty * 1.5;

    if (controls.throttle > 0 && !car.airborne) forwardSpeed += acceleration * controls.throttle * dt;
    if (controls.brake > 0) {
      if (forwardSpeed > 0.5) forwardSpeed -= 30 * controls.brake * dt;
      else forwardSpeed -= 10 * controls.brake * dt;
    }
    if (controls.handbrake) forwardSpeed *= Math.exp(-0.42 * dt);
    forwardSpeed *= Math.exp(-0.055 * dt);
    forwardSpeed = clamp(forwardSpeed, -12, maxSpeed);
    lateralSpeed *= Math.exp(-surfaceGrip(car) * dt);

    car.vel.copy(forward).multiplyScalar(forwardSpeed).addScaledVector(right, lateralSpeed);
    car.pos.addScaledVector(car.vel, dt);
    car.lastSpeed = Math.abs(forwardSpeed);
    car.topSpeed = Math.max(car.topSpeed, car.vel.length());
    car.driftScore += Math.abs(lateralSpeed) * dt * (controls.handbrake ? 2.2 : 1);

    const near = nearestTrack(car.pos, car.trackIndex);
    car.trackIndex = near.index;
    car.progress = near.progress;
    car.lateral = near.lateral;
    car.onTrack = Math.abs(near.lateral) < near.sample.width / 2 + 0.8;
    const groundHeight = car.onTrack ? near.sample.position.y : 0;
    const drop = car.lastGround - groundHeight;

    if (!car.airborne) {
      if (groundHeight > car.y + 0.12) car.y = groundHeight;
      else if (drop > 0.32 && Math.abs(forwardSpeed) > 10 && car.onTrack) {
        car.airborne = true;
        car.vy = Math.max(2.2, Math.abs(forwardSpeed) * 0.13 + drop * 1.8);
      } else car.y = groundHeight;
    }
    if (car.airborne) {
      car.vy -= 18 * dt;
      car.y += car.vy * dt;
      if (car.y <= groundHeight) {
        if (car.vy < -5) {
          for (let i = 0; i < 8; i++) emitParticle(car.pos, 0xc8c2a5, new THREE.Vector3((random() - 0.5) * 5, random() * 3, (random() - 0.5) * 5), 0.6);
        }
        car.y = groundHeight; car.vy = 0; car.airborne = false;
      }
    }
    car.lastGround = groundHeight;

    if (!car.onTrack && speed > 8) {
      car.vel.multiplyScalar(Math.exp(-1.25 * dt));
      if (random() < dt * 14) emitParticle(car.pos, settings.season === 'winter' ? 0xe8f0ec : 0xb69a67, new THREE.Vector3((random() - 0.5) * 3, 2 + random() * 2, (random() - 0.5) * 3), 0.55);
    }
    if (Math.abs(car.pos.x) > 290 || Math.abs(car.pos.z) > 290) resetCar(car);

    // Tire marks are emitted by the rear tires during a slide.
    car.skidTimer -= dt;
    const sliding = Math.abs(lateralSpeed) > 2.8 || (controls.handbrake && speed > 5);
    if (sliding && car.skidTimer <= 0 && !car.airborne && (car.isPlayer || car.pos.distanceTo(player ? player.pos : car.pos) < 85)) {
      car.skidTimer = 0.035;
      const rear = car.pos.clone().addScaledVector(forward, -1.35);
      for (const side of [-1, 1]) {
        const markPosition = rear.clone().addScaledVector(right, side * 1.02);
        addSkid(markPosition.x, groundHeight, markPosition.z, car.heading, 0.85 + Math.min(Math.abs(lateralSpeed) / 20, 0.5));
      }
      if (random() < 0.35) emitParticle(rear, settings.season === 'winter' ? 0xe8f0ec : 0xb7b2a0, new THREE.Vector3((random() - 0.5) * 2, 1.5, (random() - 0.5) * 2), 0.65);
    }
  }

  function updateProgress(car) {
    const previous = car.lastProgress;
    const current = car.progress;
    const forward = new THREE.Vector3(Math.sin(car.heading), 0, Math.cos(car.heading));
    const movingForward = car.vel.dot(forward) > 0;
    if (previous > 0.78 && current < 0.22 && movingForward) {
      car.lap++;
      if (car.isPlayer && gameState === 'racing' && race && race.mode !== 'career') {
        if (car.lap <= race.laps) showToast(`TOUR ${car.lap} / ${race.laps}`);
      }
    } else if (previous < 0.22 && current > 0.78 && !movingForward) car.lap--;
    car.lastProgress = current;
  }

  function resetCar(car) {
    const near = nearestTrack(car.pos, null);
    const sample = near.sample;
    car.pos.copy(sample.position);
    car.heading = Math.atan2(sample.tangent.x, sample.tangent.z);
    car.vel.set(0, 0, 0); car.y = sample.position.y; car.vy = 0; car.airborne = false;
    car.trackIndex = sample.index; car.progress = sample.progress; car.lastProgress = sample.progress;
    car.lastGround = sample.position.y;
  }
  function resetPlayer() {
    if (!player) return;
    resetCar(player);
    if (race && gameState === 'racing') race.time += 2;
    showToast('REMETTRE SUR PISTE  +2 S');
  }

  function collideCars() {
    for (let i = 0; i < cars.length; i++) {
      const a = cars[i];
      if (a.ghost || a.demo) continue;
      for (let j = i + 1; j < cars.length; j++) {
        const b = cars[j];
        if (b.ghost || b.demo) continue;
        const delta = b.pos.clone().sub(a.pos);
        delta.y = 0;
        const distance = delta.length();
        if (distance <= 0 || distance > 3.25 || Math.abs(a.y - b.y) > 2.2) continue;
        const normal = delta.multiplyScalar(1 / distance);
        const overlap = 3.25 - distance;
        a.pos.addScaledVector(normal, -overlap * 0.5);
        b.pos.addScaledVector(normal, overlap * 0.5);
        const relative = b.vel.clone().sub(a.vel).dot(normal);
        if (relative < 0) {
          const impulse = -relative * 0.55;
          a.vel.addScaledVector(normal, -impulse);
          b.vel.addScaledVector(normal, impulse);
        }
        if (settings.damage && (a.isPlayer || b.isPlayer)) {
          const other = a.isPlayer ? b : a;
          const victim = a.isPlayer ? a : b;
          victim.damage = clamp(victim.damage + Math.abs(relative) * 0.7, 0, 100);
          other.damage = clamp(other.damage + Math.abs(relative) * 0.25, 0, 100);
          if (Math.abs(relative) > 5) {
            emitParticle(victim.pos, 0xffb13b, new THREE.Vector3((random() - 0.5) * 8, 3, (random() - 0.5) * 8), 0.4);
            if (victim.isPlayer) rumble(clamp(Math.abs(relative) / 25, 0.25, 1), 120);
          }
        }
      }
    }
  }

  // ---------------------------------------------------------------------------
  // AI drivers and police pursuit.
  // ---------------------------------------------------------------------------
  function updateAI(car, dt) {
    if (car.ghost || car.demo || car.disabled > 0) return;
    const speed = car.vel.length();
    let target;
    if (car.police && player) {
      target = player.pos.clone();
      if (car.pos.distanceTo(player.pos) > 80) target = sampleAt((car.progress + 0.04) % 1).position;
    } else {
      const lookAhead = Math.floor(8 + speed * 0.48);
      target = track[(car.trackIndex + lookAhead) % SAMPLE_COUNT].position;
    }
    const desiredHeading = Math.atan2(target.x - car.pos.x, target.z - car.pos.z);
    const difference = angleDifference(desiredHeading, car.heading);
    let steer = clamp(difference * 2.25, -1, 1);
    const currentTangent = track[car.trackIndex].tangent;
    const futureTangent = track[(car.trackIndex + 15) % SAMPLE_COUNT].tangent;
    const curvature = Math.abs(angleDifference(Math.atan2(futureTangent.x, futureTangent.z), Math.atan2(currentTangent.x, currentTangent.z)));
    let targetSpeed = (31 + settings.difficulty * 3.5) * (1 - clamp(curvature * 0.52, 0, 0.58));
    if (car.police) targetSpeed = 39;
    if (car.isPlayer) targetSpeed = 40;

    // A little traffic awareness keeps the pack readable instead of ramming constantly.
    for (const other of cars) {
      if (other === car || other.ghost || other.demo) continue;
      const offset = other.pos.clone().sub(car.pos);
      const distance = offset.length();
      if (distance > 8 || distance <= 0) continue;
      const forward = new THREE.Vector3(Math.sin(car.heading), 0, Math.cos(car.heading));
      const right = new THREE.Vector3(Math.cos(car.heading), 0, -Math.sin(car.heading));
      if (offset.dot(forward) > 0 && Math.abs(offset.dot(right)) < 3.1) {
        steer += offset.dot(right) >= 0 ? -0.65 : 0.65;
        if (distance < 4.5) targetSpeed *= 0.75;
      }
    }
    car.controls.steer = clamp(steer, -1, 1);
    car.controls.throttle = speed < targetSpeed ? 1 : 0;
    car.controls.brake = speed > targetSpeed * 1.13 ? 1 : 0;
    car.controls.handbrake = !car.police && settings.difficulty >= 2 && curvature > 0.65 && speed > 20;
    if (settings.difficulty === 0 && random() < dt * 0.35) car.controls.steer *= 0.25;
  }

  // ---------------------------------------------------------------------------
  // Projectiles for the flee-driver mode.
  // ---------------------------------------------------------------------------
  const projectiles = [];
  function fireWeapon() {
    if (!player || player.disabled > 0) return;
    const forward = new THREE.Vector3(Math.sin(player.heading), 0, Math.cos(player.heading));
    const right = new THREE.Vector3(Math.cos(player.heading), 0, -Math.sin(player.heading));
    const mesh = new THREE.Mesh(new THREE.SphereGeometry(0.18, 6, 4), new THREE.MeshBasicMaterial({ color: 0xffd36a }));
    mesh.position.copy(player.pos).addScaledVector(forward, 1.2).addScaledVector(right, 1.25);
    mesh.position.y = player.y + 1;
    scene.add(mesh);
    projectiles.push({ mesh, velocity: forward.multiplyScalar(65).add(player.vel), life: 1.5 });
    showToast('TIR DEPUIS LA VITRE');
  }
  function updateProjectiles(dt) {
    for (let i = projectiles.length - 1; i >= 0; i--) {
      const projectile = projectiles[i];
      projectile.life -= dt;
      projectile.mesh.position.addScaledVector(projectile.velocity, dt);
      let hit = false;
      for (const car of cars) {
        if (!car.police || car.ghost) continue;
        if (projectile.mesh.position.distanceTo(car.pos) < 2.2) {
          car.disabled = 3.5; car.damage = 100; hit = true;
          showToast('VOITURE POLICE IMMOBILISÉE');
          for (let p = 0; p < 12; p++) emitParticle(car.pos, 0xffb13b, new THREE.Vector3((random() - 0.5) * 10, random() * 5, (random() - 0.5) * 10), 0.6);
          break;
        }
      }
      if (hit || projectile.life <= 0) {
        scene.remove(projectile.mesh); projectiles.splice(i, 1);
      }
    }
  }

  // ---------------------------------------------------------------------------
  // Ghost recording and career checkpoints.
  // ---------------------------------------------------------------------------
  let careerRings = [];
  function clearCareerRings() {
    for (const ring of careerRings) scene.remove(ring);
    careerRings = [];
  }
  function loadGhost() {
    const data = storageGet(STORAGE.ghost, null);
    return data && Array.isArray(data.frames) && data.frames.length > 1 ? data : null;
  }
  function updateGhost(dt) {
    if (!race || race.mode !== 'time') return;
    if (player) {
      race.recordTimer -= dt;
      if (race.recordTimer <= 0) {
        race.recordTimer = 0.05;
        race.recording.push([Number(race.time.toFixed(3)), player.pos.x, player.y, player.pos.z, player.heading]);
      }
    }
    if (!ghostCar || !race.ghostData) return;
    const frames = race.ghostData.frames;
    const time = race.time;
    if (time > frames[frames.length - 1][0] + 1) { ghostCar.mesh.visible = false; return; }
    ghostCar.mesh.visible = true;
    let index = 0;
    while (index < frames.length - 2 && frames[index + 1][0] < time) index++;
    const a = frames[index];
    const b = frames[Math.min(index + 1, frames.length - 1)];
    const span = Math.max(0.001, b[0] - a[0]);
    const t = clamp((time - a[0]) / span, 0, 1);
    ghostCar.pos.set(lerp(a[1], b[1], t), lerp(a[2], b[2], t), lerp(a[3], b[3], t));
    ghostCar.heading = a[4] + angleDifference(b[4], a[4]) * t;
    ghostCar.y = ghostCar.pos.y;
    ghostCar.mesh.position.copy(ghostCar.pos);
    ghostCar.mesh.rotation.y = ghostCar.heading;
  }
  function setupCareer() {
    clearCareerRings();
    const checkpoints = [0.22, 0.47, 0.72, 0.94];
    checkpoints.forEach((progress, index) => {
      const sample = sampleAt(progress);
      const geometry = new THREE.TorusGeometry(4.2, 0.28, 8, 32);
      geometry.rotateX(Math.PI / 2);
      const ring = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({ color: index === 3 ? 0xd7ff3f : 0xff6338, transparent: true, opacity: 0.85 }));
      ring.position.copy(sample.position); ring.position.y += 0.3;
      scene.add(ring); careerRings.push(ring);
    });
    race.career = { checkpoint: 0, heat: 0, arrested: 0 };
    $('#careerHud').classList.remove('hidden');
    $('#careerObjective').textContent = 'REJOINDRE LE POINT 1 / 4';
    showToast('X : TIR DEPUIS LA VITRE  /  ATTEINS LA PLANQUE');
  }
  function updateCareer(dt) {
    if (!race || race.mode !== 'career' || !player || !race.career) return;
    const career = race.career;
    const ring = careerRings[career.checkpoint];
    if (ring && player.pos.distanceTo(ring.position) < 5.2) {
      ring.visible = false;
      career.checkpoint++;
      if (career.checkpoint >= careerRings.length) {
        finishCareer(true);
        return;
      }
      $('#careerObjective').textContent = `REJOINDRE LE POINT ${career.checkpoint + 1} / 4`;
      showToast(`POINT ${career.checkpoint} / 4  ·  PLANQUE EN VUE`);
    }
    let nearestPolice = Infinity;
    for (const car of cars) if (car.police) nearestPolice = Math.min(nearestPolice, car.pos.distanceTo(player.pos));
    if (nearestPolice < 13) career.heat = clamp(career.heat + dt * (nearestPolice < 6 ? 1.4 : 0.65), 0, 5);
    else career.heat = clamp(career.heat - dt * 0.35, 0, 5);
    $('#careerHeat').textContent = `CHALEUR POLICE ${'●'.repeat(Math.ceil(career.heat))}${'○'.repeat(5 - Math.ceil(career.heat))}`;
    if (career.heat >= 5) finishCareer(false);
  }
  function finishCareer(success) {
    if (gameState !== 'racing') return;
    gameState = 'results';
    clearCareerRings();
    $('#careerHud').classList.add('hidden');
    if (success) {
      settings.credits = (settings.credits || 0) + 1200;
      saveSettings();
      showResults('PLANQUE<br><em>ATTEINTE.</em>', 'MISSION RÉUSSIE', [
        ['TEMPS', formatTime(race.time)], ['CRÉDITS', `+1200`], ['DÉGÂTS', `${Math.round(player.damage)}%`]
      ], [
        ['REJOUER LA MISSION', 'primary', () => startRace('career')],
        ['RETOUR AU MENU', 'secondary', showMenu]
      ]);
    } else {
      const caution = Math.min(300, settings.credits || 0);
      settings.credits = (settings.credits || 0) - caution;
      saveSettings();
      showResults('ARRESTATION.<br><em>REPRENDS.</em>', 'MISSION ÉCHOUÉE', [
        ['TEMPS', formatTime(race.time)], ['POINTS', `${race.career ? race.career.checkpoint : 0}/4`], ['CAUTION', `-${caution}`], ['DÉGÂTS', `${Math.round(player.damage)}%`]
      ], [
        ['REJOUER LA MISSION', 'primary', () => startRace('career')],
        ['RETOUR AU MENU', 'secondary', showMenu]
      ]);
    }
  }

  // ---------------------------------------------------------------------------
  // Race flow, modes and results.
  // ---------------------------------------------------------------------------
  function showToast(message) {
    const toast = $('#toast');
    toast.textContent = message;
    toast.classList.remove('hidden');
    toastTimer = 2.6;
  }

  function setupRace(mode) {
    clearCars(); clearCareerRings();
    $('#careerHud').classList.add('hidden');
    race = {
      mode, time: 0, countdown: 3.4, laps: settings.laps, recording: [], recordTimer: 0,
      ghostData: mode === 'time' ? loadGhost() : null, round: mode === 'championship' ? clamp(championship.round || 1, 1, 3) : 1,
      career: null, finished: false
    };
    player = createCar(0.018, settings.carColor, true);
    if (mode === 'race' || mode === 'championship') {
      const count = settings.opponents;
      for (let i = 0; i < count; i++) {
        const row = Math.floor(i / 2);
        const side = i % 2 ? 1 : -1;
        createCar(0.035 + row * 0.011, aiColors[i % aiColors.length], false, { ai: true, aiIndex: i, lateral: side * 3.2 });
      }
    } else if (mode === 'career') {
      for (let i = 0; i < 2; i++) createCar(0.94 - i * 0.025, 0x28343e, false, { ai: true, police: true, lateral: i ? 3 : -3 });
      setupCareer();
    }
    if (mode === 'time' && race.ghostData) {
      ghostCar = createCar(0.018, 0x42a5ff, false, { ghost: true });
      // createCar expects a track progress; place the ghost from its first recorded frame instead.
      const frame = race.ghostData.frames[0];
      ghostCar.pos.set(frame[1], frame[2], frame[3]); ghostCar.heading = frame[4]; ghostCar.y = frame[2];
      ghostCar.mesh.position.copy(ghostCar.pos); ghostCar.mesh.rotation.y = ghostCar.heading;
    }
    gameState = 'countdown';
    accumulator = 0;
    $('#menu').classList.add('hidden');
    $('#hud').classList.remove('hidden');
    $('#topbar .topbar-right').classList.add('hidden');
    $('#resultsOverlay').classList.add('hidden');
    $('#pauseOverlay').classList.add('hidden');
    $('#countdown').classList.remove('hidden');
    $('#modeValue').textContent = mode === 'time' ? 'CONTRE-LA-MONTRE' : mode === 'career' ? 'CHAUFFEUR DE FUITE' : mode === 'championship' ? `CHAMPIONNAT / M${race.round}` : 'COURSE CLASSIQUE';
    $('#positionTotal').textContent = `/ ${cars.filter(car => !car.ghost).length}`;
    $('#minimapMode').textContent = mode === 'time' ? 'GHOST' : mode === 'career' ? 'FUITE' : 'LIVE';
    updateCamera(1, true);
  }

  function startRace(mode = selectedMode) {
    closeSettings();
    if (mode === 'championship' && (!championship || championship.round > 3)) championship = { round: 1, playerPoints: 0 };
    setupRace(mode);
  }

  function racePosition() {
    if (!player) return 1;
    const ranked = cars.filter(car => !car.ghost && !car.demo).sort((a, b) => {
      if (a.lap !== b.lap) return b.lap - a.lap;
      if (Math.abs(a.progress - b.progress) > 0.5) return a.progress > b.progress ? -1 : 1;
      return b.progress - a.progress;
    });
    return ranked.indexOf(player) + 1;
  }

  function finishRace() {
    if (!race || race.finished || !player) return;
    race.finished = true;
    player.finished = true; player.finishTime = race.time;
    gameState = 'results';
    $('#countdown').classList.add('hidden');
    const position = racePosition();
    let title = position === 1 ? 'POLE<br><em>POSITION.</em>' : 'BON<br><em>DÉRAPAGE.</em>';
    let kicker = race.mode === 'time' ? 'CONTRE-LA-MONTRE TERMINÉ' : 'COURSE TERMINÉE';
    const stats = [
      ['TEMPS', formatTime(race.time)],
      [race.mode === 'time' ? 'GHOST' : 'POSITION', race.mode === 'time' ? (race.ghostData ? 'SAUVEGARDÉ' : 'NOUVEAU') : `${position} / ${cars.filter(car => !car.ghost).length}`],
      ['DRIFT', `${Math.round(player.driftScore)}`]
    ];
    const actions = [];
    if (race.mode === 'time') {
      const oldRecord = storageGet(STORAGE.record, null);
      const isRecord = !oldRecord || race.time < oldRecord.time;
      if (isRecord) {
        storageSet(STORAGE.record, { time: race.time, date: Date.now() });
        storageSet(STORAGE.ghost, { time: race.time, frames: race.recording });
        race.ghostData = loadGhost();
        stats[1][1] = 'RECORD';
      }
      actions.push(['NOUVEAU RUN', 'primary', () => startRace('time')]);
    } else if (race.mode === 'championship') {
      const points = [10, 7, 5, 3, 2, 1][position - 1] || 0;
      championship.playerPoints = (championship.playerPoints || 0) + points;
      championship.round = Math.min(3, race.round + 1);
      storageSet(STORAGE.championship, championship);
      stats[1][1] = `+${points} PTS`;
      if (race.round < 3) {
        actions.push(['MANCHE SUIVANTE', 'primary', () => startRace('championship')]);
        actions.push([`INSTALLER UN UPGRADE  (${settings.upgrade}/3)`, 'secondary', () => {
          if (settings.upgrade < 3) { settings.upgrade++; saveSettings(); showToast('UPGRADE INSTALLÉ  ·  MOTEUR + GRIP'); }
          else showToast('UPGRADE DÉJÀ AU NIVEAU MAX');
        }]);
      } else {
        title = 'CHAMPION<br><em>DU QUARTIER.</em>';
        kicker = `CHAMPIONNAT TERMINÉ  ·  ${championship.playerPoints} PTS`;
      }
    } else if (race.mode === 'race') {
      actions.push(['REVANCHE', 'primary', () => startRace('race')]);
    }
    actions.push(['RETOUR AU MENU', 'secondary', showMenu]);
    showResults(title, kicker, stats, actions);
  }

  function showResults(title, kicker, stats, actions) {
    $('#resultTitle').innerHTML = title;
    $('#resultKicker').innerHTML = `<span></span> ${kicker}`;
    $('#resultStats').innerHTML = stats.map(([label, value]) => `<div><small>${label}</small><b>${value}</b></div>`).join('');
    const container = $('#resultActions');
    container.innerHTML = '';
    actions.forEach(([label, style, callback]) => {
      const button = document.createElement('button');
      button.className = style === 'primary' ? 'primary-button' : 'secondary-button';
      button.innerHTML = style === 'primary' ? `<span>${label}</span><b>→</b>` : label;
      button.addEventListener('click', callback);
      container.appendChild(button);
    });
    $('#resultsOverlay').classList.remove('hidden');
    saveSkidsSoon();
  }

  function saveSkidsSoon() {
    storageSet(STORAGE.skids, skidData);
    $('#saveStatus').innerHTML = '<i></i> TRACES SAUVEGARDÉES';
  }

  function pauseGame() {
    if (gameState !== 'racing' && gameState !== 'countdown') return;
    previousState = gameState; gameState = 'paused';
    $('#pauseOverlay').classList.remove('hidden');
  }
  function resumeGame() {
    if (gameState !== 'paused') return;
    gameState = previousState;
    $('#pauseOverlay').classList.add('hidden');
    lastFrame = performance.now();
  }
  function showMenu() {
    gameState = 'menu'; race = null; player = null;
    clearCars(); clearCareerRings();
    $('#menu').classList.remove('hidden');
    $('#hud').classList.add('hidden');
    $('#topbar .topbar-right').classList.remove('hidden');
    $('#pauseOverlay').classList.add('hidden');
    $('#resultsOverlay').classList.add('hidden');
    $('#countdown').classList.add('hidden');
    $('#careerHud').classList.add('hidden');
    setupDemo();
    applyEnvironment();
    updateRecordLabel();
  }

  // ---------------------------------------------------------------------------
  // Menu demo, environment and camera.
  // ---------------------------------------------------------------------------
  function setupDemo() {
    clearCars();
    for (let i = 0; i < 6; i++) {
      const car = createCar((i * 0.13 + 0.04) % 1, i === 0 ? settings.carColor : aiColors[i % aiColors.length], i === 0, { demo: true, aiIndex: i });
      car.isPlayer = false;
      demoCars.push(car);
    }
  }
  function updateDemo(dt) {
    for (const car of demoCars) {
      car.demoProgress = (car.demoProgress + dt * (0.018 + car.aiIndex * 0.001)) % 1;
      const sample = sampleAt(car.demoProgress);
      car.pos.copy(sample.position).addScaledVector(sample.normal, (car.aiIndex % 2 ? 1 : -1) * 2.5);
      car.heading = Math.atan2(sample.tangent.x, sample.tangent.z);
      car.y = sample.position.y;
      car.mesh.position.copy(car.pos); car.mesh.rotation.y = car.heading;
      if (car.shadow) car.shadow.position.set(car.pos.x, car.y + 0.025, car.pos.z);
    }
  }

  function applyEnvironment() {
    const season = settings.season;
    const groundColors = { spring: 0xe2f0c8, summer: 0xffffff, autumn: 0xd5b27a, winter: 0xd9e5e4 };
    const trackColors = { spring: 0xf0f2e8, summer: 0xffffff, autumn: 0xc4b5a0, winter: 0xc4d0d2 };
    groundMaterial.color.setHex(groundColors[season] || 0xffffff);
    trackMaterial.color.setHex(trackColors[season] || 0xffffff);
    crownMaterial.color.setHex(season === 'autumn' ? 0xb06b32 : season === 'winter' ? 0xd7e2dc : season === 'spring' ? 0x70a85b : 0x315e3c);
    if (season === 'autumn') crownMesh.instanceColor.needsUpdate = true;
    puddles.visible = settings.weather === 'rain';
    rainParticles.visible = settings.weather === 'rain';
    snowParticles.visible = season === 'winter';
    leafParticles.visible = season === 'autumn';
    skidMesh.visible = settings.skidmarks;
    updateLighting();
  }

  function updateLighting() {
    let hour = 12;
    if (settings.time === 'dusk') hour = 19;
    if (settings.time === 'night') hour = 0;
    if (settings.time === 'cycle') hour = worldClock % 24;
    const daylight = clamp(Math.sin((hour - 6) / 12 * Math.PI), 0, 1);
    const night = 1 - daylight;
    const dusk = clamp(1 - Math.abs(hour - 18.5) / 3, 0, 1);
    const sky = new THREE.Color(0x8fb7c4).lerp(new THREE.Color(0x111a31), night * 0.92);
    sky.lerp(new THREE.Color(0xd17b63), dusk * 0.35);
    if (settings.weather === 'rain') sky.lerp(new THREE.Color(0x53646c), 0.45);
    if (settings.weather === 'fog') sky.lerp(new THREE.Color(0xa4afb0), 0.55);
    scene.background.copy(sky);
    scene.fog.color.copy(sky);
    scene.fog.near = settings.weather === 'fog' ? 45 : settings.time === 'night' ? 75 : 170;
    scene.fog.far = settings.weather === 'fog' ? 190 : settings.time === 'night' ? 280 : 460;
    sun.intensity = 0.16 + daylight * 2.0;
    sun.color.setHex(dusk > 0.2 ? 0xffa06c : 0xfff1d2);
    hemisphere.intensity = 0.28 + daylight * 1.1;
    fill.intensity = 0.12 + night * 0.25;
    stars.visible = night > 0.55;
    renderer.toneMappingExposure = 0.78 + daylight * 0.3;
  }

  function updateWeather(dt) {
    const center = player && gameState !== 'menu' ? player.pos : new THREE.Vector3(0, 0, 0);
    const update = (points, speedScale, drift = 0) => {
      if (!points.visible) return;
      const positions = points.geometry.attributes.position.array;
      const speeds = points.userData.speeds;
      for (let i = 0; i < speeds.length; i++) {
        positions[i * 3 + 1] -= speeds[i] * speedScale * dt;
        positions[i * 3] += drift * dt;
        if (positions[i * 3 + 1] < 0 || Math.abs(positions[i * 3] - center.x) > 125 || Math.abs(positions[i * 3 + 2] - center.z) > 125) {
          positions[i * 3] = center.x + (random() - 0.5) * 220;
          positions[i * 3 + 1] = 35 + random() * 35;
          positions[i * 3 + 2] = center.z + (random() - 0.5) * 220;
        }
      }
      points.geometry.attributes.position.needsUpdate = true;
    };
    update(rainParticles, 1.5, -4);
    update(snowParticles, 0.28, 1.5);
    update(leafParticles, 0.18, 3);
  }

  function cycleCamera() {
    const modes = ['chase', 'north', 'high'];
    cameraModeIndex = (cameraModeIndex + 1) % modes.length;
    settings.camera = modes[cameraModeIndex];
    saveSettings();
    showToast(`CAMÉRA  ·  ${settings.camera.toUpperCase()}`);
  }
  function updateCamera(dt, snap = false) {
    if (gameState === 'menu' || !player) {
      const time = performance.now() * 0.00006;
      const desired = new THREE.Vector3(Math.sin(time) * 175, 125, Math.cos(time) * 175);
      camera.position.lerp(desired, snap ? 1 : 1 - Math.exp(-dt * 1.5));
      camera.lookAt(0, 0, 0);
      return;
    }
    const forward = new THREE.Vector3(Math.sin(player.heading), 0, Math.cos(player.heading));
    let desired;
    let lookAt;
    if (settings.camera === 'north') {
      desired = player.pos.clone().add(new THREE.Vector3(0, 68, 48));
      lookAt = player.pos.clone().add(new THREE.Vector3(0, 0, -4));
    } else if (settings.camera === 'high') {
      desired = player.pos.clone().add(new THREE.Vector3(0, 100, 62));
      lookAt = player.pos.clone().addScaledVector(forward, 5);
    } else {
      desired = player.pos.clone().addScaledVector(forward, -34).add(new THREE.Vector3(0, 55, 0));
      lookAt = player.pos.clone().addScaledVector(forward, 10);
    }
    desired.y += player.y * 0.35;
    lookAt.y += player.y * 0.55;
    camera.position.lerp(desired, snap ? 1 : 1 - Math.exp(-dt * 4.5));
    camera.lookAt(lookAt);
  }

  // ---------------------------------------------------------------------------
  // HUD and minimap.
  // ---------------------------------------------------------------------------
  function updateHUD() {
    if (!player || !race) return;
    const speed = Math.round(player.vel.length() * 3.6);
    const forwardSpeed = player.vel.dot(new THREE.Vector3(Math.sin(player.heading), 0, Math.cos(player.heading)));
    const lateralSpeed = player.vel.dot(new THREE.Vector3(Math.cos(player.heading), 0, -Math.sin(player.heading)));
    $('#speedValue').textContent = String(speed).padStart(3, '0');
    $('#gearValue').textContent = player.vel.length() < 0.5 ? 'N' : forwardSpeed < -0.5 ? 'R' : String(clamp(Math.floor(speed / 32) + 1, 1, 5));
    $('#raceTimer').textContent = formatTime(race.time);
    $('#lapValue').textContent = race.mode === 'career' ? `POINT ${Math.min((race.career?.checkpoint || 0) + 1, 4)}/4` : `TOUR ${Math.min(player.lap, race.laps)}/${race.laps}`;
    $('#positionValue').textContent = racePosition();
    $('#positionTotal').textContent = `/ ${cars.filter(car => !car.ghost && !car.demo).length}`;
    const drift = Math.round(player.driftScore);
    $('#driftValue').textContent = drift;
    $('#driftFill').style.width = `${clamp(Math.abs(lateralSpeed) / 15 * 100, 0, 100)}%`;
    $('#driftMeter').classList.toggle('active', Math.abs(lateralSpeed) > 2 || (player.controls.handbrake && player.vel.length() > 5));
    const bars = $$('.gear-bars i');
    const activeBars = clamp(Math.floor(speed / 32) + 1, 1, 5);
    bars.forEach((bar, index) => bar.classList.toggle('active', index < activeBars));
    drawMinimap();
  }

  function drawMinimap() {
    const canvas = $('#minimap');
    if (!minimapContext) minimapContext = canvas.getContext('2d');
    const context = minimapContext;
    const width = canvas.width, height = canvas.height;
    context.clearRect(0, 0, width, height);
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    for (const sample of track) {
      minX = Math.min(minX, sample.position.x); maxX = Math.max(maxX, sample.position.x);
      minZ = Math.min(minZ, sample.position.z); maxZ = Math.max(maxZ, sample.position.z);
    }
    const scale = Math.min((width - 24) / (maxX - minX), (height - 24) / (maxZ - minZ));
    const offsetX = (width - (maxX - minX) * scale) / 2;
    const offsetY = (height - (maxZ - minZ) * scale) / 2;
    const project = (position) => [offsetX + (position.x - minX) * scale, offsetY + (position.z - minZ) * scale];
    context.lineJoin = 'round'; context.lineCap = 'round';
    context.beginPath();
    track.forEach((sample, index) => {
      const [x, y] = project(sample.position);
      if (index === 0) context.moveTo(x, y); else context.lineTo(x, y);
    });
    context.closePath(); context.strokeStyle = 'rgba(242,242,233,.35)'; context.lineWidth = 7; context.stroke();
    context.strokeStyle = 'rgba(215,255,63,.55)'; context.lineWidth = 1.5; context.stroke();
    if (race && race.mode === 'career') {
      for (const ring of careerRings) {
        if (!ring.visible) continue;
        const [x, y] = project(ring.position);
        context.beginPath(); context.arc(x, y, 5, 0, TAU); context.strokeStyle = '#ff6338'; context.lineWidth = 2; context.stroke();
      }
    }
    for (const car of cars) {
      if (car.demo || car.ghost) continue;
      const [x, y] = project(car.pos);
      context.beginPath(); context.arc(x, y, car.isPlayer ? 4.5 : car.police ? 3.5 : 2.7, 0, TAU);
      context.fillStyle = car.isPlayer ? '#d7ff3f' : car.police ? '#ff5538' : '#f2f2e9'; context.fill();
    }
    if (ghostCar && ghostCar.mesh.visible) {
      const [x, y] = project(ghostCar.pos);
      context.beginPath(); context.arc(x, y, 3, 0, TAU); context.fillStyle = '#42a5ff'; context.fill();
    }
  }

  // ---------------------------------------------------------------------------
  // Settings UI.
  // ---------------------------------------------------------------------------
  function syncSettingsUI() {
    const setValue = (selector, value) => { const element = $(selector); if (element) element.value = value; };
    setValue('#opponentsInput', settings.opponents); $('#opponentsOutput').textContent = settings.opponents;
    setValue('#lapsInput', settings.laps); setValue('#difficultyInput', settings.difficulty);
    setValue('#cameraInput', settings.camera); setValue('#seasonInput', settings.season);
    setValue('#weatherInput', settings.weather); setValue('#timeInput', settings.time);
    setValue('#menuSeason', settings.season); setValue('#menuWeather', settings.weather);
    $('#skidsInput').checked = settings.skidmarks; $('#damageInput').checked = settings.damage; $('#crowdInput').checked = settings.crowd;
    $$('#colorSwatches button').forEach(button => button.classList.toggle('selected', button.dataset.color === settings.carColor));
    $('#creditsValue').textContent = settings.credits || 0;
    const buyCarButton = $('#buyCarBtn');
    buyCarButton.textContent = settings.carTier ? 'REVENDRE LA GT — +600' : 'ACHETER LA GT — 1200';
    buyCarButton.disabled = !settings.carTier && (settings.credits || 0) < 1200;
    updateModeLabel();
  }
  function updateModeLabel() {
    const labels = {
      race: ['COURSE CLASSIQUE', `${settings.opponents} ADVERSAIRES`],
      time: ['CONTRE-LA-MONTRE', 'FANTÔME ENREGISTRÉ'],
      championship: ['CHAMPIONNAT', `MANCHE ${clamp(championship.round || 1, 1, 3)} / 3`],
      career: ['CHAUFFEUR DE FUITE', '4 POINTS · PLANQUE']
    };
    $('#selectedModeLabel').textContent = labels[selectedMode][0];
    $('#selectedModeDetail').textContent = labels[selectedMode][1];
    $('#startBtn span').textContent = selectedMode === 'time' ? 'LANCER LE CONTRE-LA-MONTRE' : selectedMode === 'career' ? 'ACCEPTER LA MISSION' : selectedMode === 'championship' ? 'LANCER LE CHAMPIONNAT' : 'LANCER LA COURSE';
  }
  function updateRecordLabel() {
    const record = storageGet(STORAGE.record, null);
    $('#menuRecord').textContent = record ? formatTime(record.time) : '—:—.---';
  }
  function openSettings() {
    syncSettingsUI();
    $('#settingsModal').classList.remove('hidden');
  }
  function closeSettings() { $('#settingsModal').classList.add('hidden'); }

  $$('.mode-card').forEach(button => button.addEventListener('click', () => {
    selectedMode = button.dataset.mode;
    $$('.mode-card').forEach(card => card.classList.toggle('selected', card === button));
    updateModeLabel();
  }));
  $('#startBtn').addEventListener('click', () => startRace(selectedMode));
  $('#brandButton').addEventListener('click', () => { if (gameState !== 'menu') showMenu(); });
  $('#buyCarBtn').addEventListener('click', () => {
    if (settings.carTier) {
      settings.carTier = 0;
      settings.credits = (settings.credits || 0) + 600;
      showToast('GT REVENDUE  ·  +600 CRÉDITS');
    } else if ((settings.credits || 0) >= 1200) {
      settings.credits -= 1200;
      settings.carTier = 1;
      showToast('VROOMIES GT ACHETÉE  ·  PLUS DE PUISSANCE');
    }
    saveSettings();
    syncSettingsUI();
  });
  $('#settingsBtn').addEventListener('click', openSettings);
  $('#closeSettingsBtn').addEventListener('click', closeSettings);
  $('#applySettingsBtn').addEventListener('click', () => { saveSettings(); applyEnvironment(); closeSettings(); showToast('RÈGLAGES APPLIQUÉS'); });
  $('#pauseBtn').addEventListener('click', pauseGame);
  $('#resumeBtn').addEventListener('click', resumeGame);
  $('#restartBtn').addEventListener('click', () => startRace(race ? race.mode : selectedMode));
  $('#quitBtn').addEventListener('click', showMenu);
  $('#menuSeason').addEventListener('change', (event) => { settings.season = event.target.value; saveSettings(); applyEnvironment(); });
  $('#menuWeather').addEventListener('change', (event) => { settings.weather = event.target.value; saveSettings(); applyEnvironment(); });
  $('#opponentsInput').addEventListener('input', (event) => { settings.opponents = Number(event.target.value); $('#opponentsOutput').textContent = settings.opponents; updateModeLabel(); });
  const settingBindings = [
    ['#lapsInput', 'laps', Number], ['#difficultyInput', 'difficulty', Number], ['#cameraInput', 'camera', String],
    ['#seasonInput', 'season', String], ['#weatherInput', 'weather', String], ['#timeInput', 'time', String]
  ];
  settingBindings.forEach(([selector, key, cast]) => $(selector).addEventListener('change', (event) => { settings[key] = cast(event.target.value); saveSettings(); applyEnvironment(); }));
  [['#skidsInput', 'skidmarks'], ['#damageInput', 'damage'], ['#crowdInput', 'crowd']].forEach(([selector, key]) => $(selector).addEventListener('change', (event) => { settings[key] = event.target.checked; saveSettings(); applyEnvironment(); }));
  $$('#colorSwatches button').forEach(button => button.addEventListener('click', () => {
    settings.carColor = button.dataset.color; saveSettings();
    if (player && !player.ghost) {
      player.mesh.userData.baseColor.set(settings.carColor);
      player.mesh.userData.bodyMaterial.color.set(settings.carColor);
    }
  }));
  $('#resetSaveBtn').addEventListener('click', () => {
    skidData = []; rebuildSkids(); storageRemove(STORAGE.skids); storageRemove(STORAGE.ghost); storageRemove(STORAGE.record);
    championship = { round: 1, playerPoints: 0 }; storageRemove(STORAGE.championship); updateRecordLabel(); showToast('TRACES ET RECORDS EFFACÉS');
  });

  // ---------------------------------------------------------------------------
  // Main loop.
  // ---------------------------------------------------------------------------
  function stepGame(dt) {
    if (!race || !player) return;
    race.time += dt;
    player.controls = playerControls();
    for (const car of cars) if (car.ai && !car.ghost && !car.demo) updateAI(car, dt);
    for (const car of cars) updateCarPhysics(car, dt);
    collideCars();
    for (const car of cars) if (!car.ghost && !car.demo) updateProgress(car);
    updateProjectiles(dt);
    updateGhost(dt);
    updateCareer(dt);
    if (race.mode !== 'career' && player.lap > race.laps) finishRace();
    if (skidSaveCountdown > 0) {
      skidSaveCountdown -= dt;
      if (skidSaveCountdown <= 0) saveSkidsSoon();
    }
  }

  function updateVisuals(dt) {
    if (player && gameState !== 'menu') {
      for (const car of cars) {
        if (car.demo || car.ghost) continue;
        car.mesh.position.set(car.pos.x, car.y, car.pos.z);
        car.mesh.rotation.y = car.heading;
        const lateral = car.vel.dot(new THREE.Vector3(Math.cos(car.heading), 0, -Math.sin(car.heading)));
        car.mesh.userData.body.rotation.z = lerp(car.mesh.userData.body.rotation.z, clamp(-lateral * 0.012, -0.12, 0.12), 0.15);
        car.mesh.userData.cabin.rotation.z = car.mesh.userData.body.rotation.z;
        const throttle = car.controls.throttle || 0;
        car.mesh.userData.flames.forEach((flame, index) => {
          flame.visible = throttle > 0.5 && (settings.upgrade > 0 || car.police) && !car.airborne;
          if (flame.visible) flame.scale.y = 0.65 + random() * 0.8 + index * 0.1;
        });
        if (settings.damage) {
          const damage = car.damage / 100;
          car.mesh.userData.bodyMaterial.color.copy(car.mesh.userData.baseColor).offsetHSL(0, -damage * 0.2, -damage * 0.22);
          car.mesh.userData.body.scale.y = 1 - damage * 0.18;
        } else {
          car.mesh.userData.bodyMaterial.color.copy(car.mesh.userData.baseColor);
          car.mesh.userData.body.scale.y = 1;
        }
        if (settings.damage && car.damage > 65 && random() < dt * 9) {
          emitParticle(car.pos, 0x424746, new THREE.Vector3((random() - 0.5) * 1.5, 2 + random() * 2, (random() - 0.5) * 1.5), 1.1);
        }
        car.mesh.userData.policeLights.forEach((light, index) => { light.visible = Math.sin(performance.now() * 0.012 + index * Math.PI) > 0; });
        if (car.shadow) {
          const near = nearestTrack(car.pos, car.trackIndex);
          const groundHeight = car.onTrack ? near.sample.position.y : 0;
          car.shadow.position.set(car.pos.x, groundHeight + 0.025, car.pos.z);
          const height = Math.max(0, car.y - groundHeight);
          car.shadow.scale.setScalar(clamp(1 - height * 0.06, 0.45, 1));
          car.shadow.material.opacity = clamp(0.28 - height * 0.025, 0.06, 0.28);
        }
      }
    }
    updateCrowd(performance.now() * 0.001);
    updateParticles(dt);
    updateWeather(dt);
    if (settings.time === 'cycle' && gameState !== 'paused') { worldClock += dt * 0.32; updateLighting(); }
    if (toastTimer > 0) { toastTimer -= dt; if (toastTimer <= 0) $('#toast').classList.add('hidden'); }
    updateCamera(dt);
    updateHUD();
  }

  function animate(now) {
    const dt = Math.min((now - lastFrame) / 1000, 0.05);
    lastFrame = now;
    pollGamepad();
    if (gameState === 'menu') updateDemo(dt);
    if (gameState === 'countdown' && race) {
      race.countdown -= dt;
      const count = Math.ceil(race.countdown);
      const countdownElement = $('#countdown');
      if (race.countdown > 0) {
        countdownElement.querySelector('span').textContent = count;
        countdownElement.querySelector('small').textContent = 'PRÊTS ?';
      } else {
        countdownElement.querySelector('span').textContent = 'GO!';
        countdownElement.querySelector('small').textContent = 'SLIDE FIRST';
        gameState = 'racing';
        setTimeout(() => countdownElement.classList.add('hidden'), 650);
      }
    }
    if (gameState === 'racing') {
      accumulator += dt;
      while (accumulator >= FIXED_STEP) { stepGame(FIXED_STEP); accumulator -= FIXED_STEP; }
    }
    updateVisuals(dt);
    renderer.render(scene, camera);
    requestAnimationFrame(animate);
  }

  addEventListener('resize', () => {
    camera.aspect = innerWidth / innerHeight;
    camera.updateProjectionMatrix();
    renderer.setSize(innerWidth, innerHeight);
    renderer.setPixelRatio(Math.min(devicePixelRatio || 1, 2));
  });

  // Boot.
  syncSettingsUI();
  applyEnvironment();
  updateRecordLabel();
  setupDemo();
  updateCrowd(0);
  cameraModeIndex = ['chase', 'north', 'high'].indexOf(settings.camera);
  if (cameraModeIndex < 0) cameraModeIndex = 0;
  requestAnimationFrame(animate);
})();
