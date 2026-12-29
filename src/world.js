import * as THREE from 'three';

// ---------- Polyhaven CC0 textures ----------
const texLoader = new THREE.TextureLoader();
function loadTex(url, repeat) {
  const t = texLoader.load(url);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.repeat.set(repeat, repeat);
  t.anisotropy = 8;
  return t;
}
const TERRAIN_DIFF = loadTex('/assets/textures/terrain_diff.jpg', 200);   // ~12m tiles over 2400m
const TERRAIN_NOR = loadTex('/assets/textures/terrain_nor.jpg', 200);
const TERRAIN_ROUGH = loadTex('/assets/textures/terrain_rough.jpg', 200);
const SOIL_DIFF = loadTex('/assets/textures/soil_diff.jpg', 2);

// ---------- seeded RNG + value noise ----------
function mulberry32(seed) {
  return function () {
    seed |= 0; seed = (seed + 0x6D2B79F5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function makeNoise2D(seed = 1) {
  const rand = mulberry32(seed);
  const p = [...Array(256).keys()];
  for (let i = 255; i > 0; i--) {
    const j = (rand() * (i + 1)) | 0;
    [p[i], p[j]] = [p[j], p[i]];
  }
  const perm = new Uint8Array(512);
  for (let i = 0; i < 512; i++) perm[i] = p[i & 255];
  const val = (ix, iy) => perm[(perm[ix & 255] + iy) & 255] / 255;
  const fade = (t) => t * t * t * (t * (t * 6 - 15) + 10);
  return function noise(x, y) {
    const X = Math.floor(x), Y = Math.floor(y);
    const xf = x - X, yf = y - Y;
    const u = fade(xf), v = fade(yf);
    const a = val(X, Y), b = val(X + 1, Y), c = val(X, Y + 1), d = val(X + 1, Y + 1);
    return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v; // 0..1
  };
}

function fbm(noise, x, y, octaves = 4, lac = 2, gain = 0.5) {
  let amp = 1, freq = 1, sum = 0, norm = 0;
  for (let i = 0; i < octaves; i++) {
    sum += noise(x * freq, y * freq) * amp;
    norm += amp;
    amp *= gain; freq *= lac;
  }
  return sum / norm;
}

const n1 = makeNoise2D(1337);
const n2 = makeNoise2D(9001);
const n3 = makeNoise2D(4242);

// ---------- terrain height function (shared by mesh + gameplay) ----------
const CRATERS = [];
{
  const rand = mulberry32(77);
  for (let i = 0; i < 45; i++) {
    const a = rand() * Math.PI * 2, r = Math.sqrt(rand()) * 950;
    CRATERS.push({
      x: Math.cos(a) * r, z: Math.sin(a) * r,
      radius: 14 + rand() * 55,
      depth: 3 + rand() * 9,
    });
  }
}

function heightRaw(x, z) {
  let h = (fbm(n1, x * 0.004, z * 0.004) - 0.5) * 46;      // rolling dunes
  h += (fbm(n2, x * 0.02, z * 0.02) - 0.5) * 7;             // detail
  h += Math.sin(x * 0.0015) * Math.cos(z * 0.0018) * 8;     // broad swells
  for (const c of CRATERS) {
    const dx = x - c.x, dz = z - c.z;
    const d2 = dx * dx + dz * dz;
    if (d2 < c.radius * c.radius) {
      const t = 1 - Math.sqrt(d2) / c.radius;
      h -= c.depth * t * t * (3 - 2 * t); // smooth crater bowl
    }
  }
  return h;
}

// flatten a pad under the habitat dome (inner 16u flat, blend out to 26u)
const HAB_PAD_H = heightRaw(0, 0);
export function heightAt(x, z) {
  const h = heightRaw(x, z);
  const d = Math.hypot(x, z);
  if (d >= 26) return h;
  const t = Math.min(1, Math.max(0, (d - 16) / 10));
  const w = 1 - t * t * (3 - 2 * t);
  return h * (1 - w) + HAB_PAD_H * w;
}

// ---------- procedural Earth texture ----------
function makeEarthTexture() {
  const W = 512, H = 256;
  const cv = document.createElement('canvas');
  cv.width = W; cv.height = H;
  const ctx = cv.getContext('2d');
  const img = ctx.createImageData(W, H);
  const cont = makeNoise2D(555);
  const det = makeNoise2D(556);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const u = x / W, v = y / H;
      const e = fbm(cont, u * 6, v * 6, 5);
      const d = fbm(det, u * 18, v * 18, 3);
      const i = (y * W + x) * 4;
      const polar = Math.abs(v - 0.5) * 2;
      if (polar > 0.86 || e < 0.46) {
        // ocean, deeper = darker
        const depth = Math.min(1, (0.46 - e) * 6);
        img.data[i] = 10 + depth * 10;
        img.data[i + 1] = 40 + depth * 20;
        img.data[i + 2] = 110 + depth * 60;
      } else {
        // land: greens/tans/browns by detail noise
        const g = Math.min(1, Math.max(0, (e - 0.46) * 4));
        img.data[i] = 60 + d * 80 + g * 40;
        img.data[i + 1] = 110 + d * 60;
        img.data[i + 2] = 50 + d * 30;
      }
      if (polar > 0.8) { // ice caps blend
        const k = Math.min(1, (polar - 0.8) / 0.08);
        img.data[i] = img.data[i] * (1 - k) + 235 * k;
        img.data[i + 1] = img.data[i + 1] * (1 - k) + 240 * k;
        img.data[i + 2] = img.data[i + 2] * (1 - k) + 245 * k;
      }
      img.data[i + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

function makeCloudTexture() {
  const W = 512, H = 256;
  const cv = document.createElement('canvas');
  cv.width = W; cv.height = H;
  const ctx = cv.getContext('2d');
  const img = ctx.createImageData(W, H);
  const cl = makeNoise2D(777);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const u = x / W, v = y / H;
      const c = fbm(cl, u * 8, v * 8, 4);
      const i = (y * W + x) * 4;
      const a = c > 0.58 ? Math.min(1, (c - 0.58) * 6) : 0;
      img.data[i] = 255; img.data[i + 1] = 255; img.data[i + 2] = 255;
      img.data[i + 3] = a * 200;
    }
  }
  ctx.putImageData(img, 0, 0);
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

// ---------- sky: stars, Earth, atmosphere ----------
function buildSky(scene) {
  const sky = new THREE.Group();
  sky.name = 'sky';

  // stars
  const starCount = 2500;
  const pos = new Float32Array(starCount * 3);
  const col = new Float32Array(starCount * 3);
  const rand = mulberry32(2024);
  for (let i = 0; i < starCount; i++) {
    // random point on sphere shell
    const u = rand() * 2 - 1, th = rand() * Math.PI * 2;
    const s = Math.sqrt(1 - u * u), r = 3800;
    pos[i * 3] = s * Math.cos(th) * r;
    pos[i * 3 + 1] = u * r;
    pos[i * 3 + 2] = s * Math.sin(th) * r;
    const b = 0.5 + rand() * 0.5;
    const warm = rand() * 0.3;
    col[i * 3] = b; col[i * 3 + 1] = b * (1 - warm * 0.4); col[i * 3 + 2] = b * (1 - warm);
  }
  const starGeo = new THREE.BufferGeometry();
  starGeo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  starGeo.setAttribute('color', new THREE.BufferAttribute(col, 3));
  const stars = new THREE.Points(starGeo, new THREE.PointsMaterial({
    size: 2.2, vertexColors: true, sizeAttenuation: false,
    transparent: true, opacity: 0.16, depthWrite: false, fog: false,
  }));
  stars.frustumCulled = false;
  sky.add(stars);

  // Earth — big in the sky, positioned so exiting the habitat door (-Z) frames it
  const earthGroup = new THREE.Group();
  earthGroup.position.set(0, 430, -2400);
  earthGroup.rotation.z = 0.25;
  const earth = new THREE.Mesh(
    new THREE.SphereGeometry(460, 48, 32),
    new THREE.MeshStandardMaterial({
      map: makeEarthTexture(), roughness: 0.9, metalness: 0,
      fog: false,
      emissive: 0x0a1a33, emissiveIntensity: 0.7, // keep night side visible
    })
  );
  earth.frustumCulled = false;
  earthGroup.add(earth);

  const clouds = new THREE.Mesh(
    new THREE.SphereGeometry(478, 48, 32),
    new THREE.MeshLambertMaterial({
      map: makeCloudTexture(), transparent: true, depthWrite: false, fog: false,
    })
  );
  clouds.frustumCulled = false;
  earthGroup.add(clouds);

  // atmosphere rim
  const atmo = new THREE.Mesh(
    new THREE.SphereGeometry(514, 32, 24),
    new THREE.ShaderMaterial({
      transparent: true, side: THREE.BackSide, depthWrite: false,
      blending: THREE.AdditiveBlending,
      vertexShader: `
        varying vec3 vN; varying vec3 vP;
        void main(){ vN = normalize(normalMatrix * normal); vP = (modelViewMatrix * vec4(position,1.)).xyz; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.); }`,
      fragmentShader: `
        varying vec3 vN; varying vec3 vP;
        void main(){ float f = pow(1.0 - abs(dot(normalize(vN), normalize(-vP))), 2.5); gl_FragColor = vec4(0.35, 0.65, 1.0, 1.0) * f * 1.4; }`,
    })
  );
  atmo.frustumCulled = false;
  earthGroup.add(atmo);

  sky.add(earthGroup);
  scene.add(sky); // world-anchored, not camera-anchored — Earth parallaxes as you move
  return { sky, earth, clouds, stars };
}

// ---------- lights ----------
function buildLights(scene, playerPos) {
  const sun = new THREE.DirectionalLight(0xfff2dd, 2.4);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  sun.shadow.camera.near = 10;
  sun.shadow.camera.far = 800;
  const S = 70;
  sun.shadow.camera.left = -S; sun.shadow.camera.right = S;
  sun.shadow.camera.top = S; sun.shadow.camera.bottom = -S;
  sun.shadow.bias = -0.0004;
  scene.add(sun, sun.target);

  const ambient = new THREE.AmbientLight(0x334466, 0.25);
  const hemi = new THREE.HemisphereLight(0x8899bb, 0x221133, 0.3);
  // earthshine: faint blue fill from the Earth direction
  const earthshine = new THREE.DirectionalLight(0x5577ff, 0.18);
  earthshine.position.set(0, 430, -2400);
  scene.add(ambient, hemi, earthshine);
  return { sun, ambient, hemi, earthshine };
}

// ---------- terrain mesh ----------
function buildTerrain() {
  const SIZE = 2400, SEG = 300;
  const geo = new THREE.PlaneGeometry(SIZE, SIZE, SEG, SEG);
  geo.rotateX(-Math.PI / 2);
  const posAttr = geo.attributes.position;
  const colors = new Float32Array(posAttr.count * 3);
  const cA = new THREE.Color(0x8a8a92), cB = new THREE.Color(0x6f6f78), cC = new THREE.Color(0x9a9aa2);
  const tmp = new THREE.Color();
  for (let i = 0; i < posAttr.count; i++) {
    const x = posAttr.getX(i), z = posAttr.getZ(i);
    const h = heightAt(x, z);
    posAttr.setY(i, h);
    // grey variation + darker low spots
    const n = fbm(n3, x * 0.01, z * 0.01, 3);
    tmp.copy(cA).lerp(cB, n).lerp(cC, Math.min(1, Math.max(0, (h + 20) / 60)));
    // vertex colors act as a tint over the Polyhaven regolith texture — brighten to compensate
    colors[i * 3] = tmp.r * 1.7; colors[i * 3 + 1] = tmp.g * 1.7; colors[i * 3 + 2] = tmp.b * 1.7;
  }
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  geo.computeVertexNormals();
  const mesh = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({
    map: TERRAIN_DIFF, normalMap: TERRAIN_NOR, roughnessMap: TERRAIN_ROUGH,
    vertexColors: true, roughness: 1.0, metalness: 0.02,
  }));
  mesh.receiveShadow = true;
  return mesh;
}

// ---------- scattered GLB rocks, trees, base props ----------
function prepModel(scene, { shadow = true } = {}) {
  scene.traverse((o) => {
    if (o.isMesh) {
      o.castShadow = shadow;
      o.receiveShadow = true;
    }
  });
  return scene;
}

function scatterModels(scene, templates, count, opts, colliders, avoid) {
  const rand = mulberry32(opts.seed);
  const up = new THREE.Vector3(0, 1, 0);
  const q = new THREE.Quaternion();
  let placed = 0, guard = 0;
  while (placed < count && guard++ < count * 30) {
    const a = rand() * Math.PI * 2;
    const r = opts.minR + Math.sqrt(rand()) * (opts.maxR - opts.minR);
    const x = Math.cos(a) * r, z = Math.sin(a) * r;
    if (avoid && avoid(x, z)) continue;
    const tpl = templates[(rand() * templates.length) | 0];
    const inst = tpl.clone(true);
    prepModel(inst);
    const s = opts.scale[0] + rand() * (opts.scale[1] - opts.scale[0]);
    inst.scale.setScalar(s);
    q.setFromAxisAngle(up, rand() * Math.PI * 2);
    inst.quaternion.copy(q);
    inst.position.set(x, heightAt(x, z) - opts.sink * s, z);
    scene.add(inst);
    if (opts.colliderR) colliders.push({ x, z, r: opts.colliderR * s });
    placed++;
  }
  return placed;
}

function buildScatter(scene, assets, colliders) {
  const avoidHabitat = (x, z) => {
    const d = Math.hypot(x, z);
    if (d < 24) return true;
    // keep the door corridor (-Z) clear
    if (Math.abs(x) < 5 && z < -10) return true;
    return false;
  };
  const avoidStations = (x, z) =>
    colliders.some((c) => c.station && Math.hypot(x - c.x, z - c.z) < 18);

  // rocks — two passes: singles + clusters
  scatterModels(scene, assets.rocks.slice(0, 2), 70, {
    seed: 11, minR: 22, maxR: 1050, scale: [0.7, 2.6], sink: 0.15, colliderR: 0.9,
  }, colliders, avoidHabitat);
  scatterModels(scene, assets.rocks.slice(2), 26, {
    seed: 22, minR: 22, maxR: 1000, scale: [1.2, 3.2], sink: 0.2, colliderR: 1.6,
  }, colliders, (x, z) => avoidHabitat(x, z) || avoidStations(x, z));

  // no vegetation outside — trees live inside the dome only

  // ---- moon base outpost (KayKit Space Base Bits) ----
  // door corridor (-Z, |x| < ~6) stays clear for the Earth reveal
  const outpost = new THREE.Group();
  scene.add(outpost);
  const faceCenter = (x, z) => Math.atan2(-x, -z);
  const put = (name, x, z, { ry, s = 1, cr = 0, flat = false } = {}) => {
    const model = (assets.base && assets.base[name]) ||
      (name === 'lander_A' ? assets.props?.lander : name === 'solarpanel' ? assets.props?.solar : name === 'windturbine_tall' ? assets.props?.turbine : null);
    if (!model) return;
    const inst = model.clone(true);
    prepModel(inst);
    inst.position.set(x, heightAt(x, z) - (flat ? 0.35 : 0.1), z);
    inst.rotation.y = ry ?? faceCenter(x, z);
    inst.scale.setScalar(s);
    outpost.add(inst);
    if (cr) colliders.push({ x, z, r: cr });
    return inst;
  };

  // landing pad + vehicles (east)
  put('landingpad_large', 36, -36, { s: 1.6, cr: 7, flat: true });
  put('lander_A', 34.5, -35, { s: 1.4, cr: 3 });
  put('lander_B', 38.5, -33, { s: 1.2, cr: 2.5 });
  put('spacetruck', 14, 34, { s: 1.3, cr: 2.6 });
  put('spacetruck_trailer', 17.5, 35.5, { s: 1.3, cr: 2.2 });

  // habitat modules ringing the dome
  put('basemodule_A', -27, -18, { s: 1.5, cr: 4 });
  put('basemodule_B', -31, 6, { s: 1.4, cr: 4 });
  put('basemodule_C', 25, 24, { s: 1.5, cr: 4 });
  put('basemodule_D', 30, -12, { s: 1.3, cr: 4 });
  put('basemodule_garage', -22, 26, { s: 1.4, cr: 4 });
  put('tunnel_straight_A', -24.5, -6, { s: 1.4, ry: 0.5, cr: 2 });
  put('tunnel_straight_B', 27.5, 6, { s: 1.4, ry: -0.9, cr: 2 });

  // cargo & containers (south-east)
  put('cargodepot_A', 17, -27, { s: 1.3, cr: 3.2 });
  put('cargodepot_B', 21, -24, { s: 1.2, cr: 3 });
  put('containers_A', 15, -22, { s: 1.2, cr: 2 });
  put('containers_B', 18.5, -20, { s: 1.1, cr: 2 });

  // drilling rig (far west)
  put('drill_structure', -46, -38, { s: 1.6, cr: 4 });

  // power: solar array + wind turbines
  put('solarpanel', -19, -27, { s: 1.5, ry: 0.4, cr: 2 });
  put('solarpanel', -15.5, -28.5, { s: 1.5, ry: 0.9, cr: 2 });
  put('solarpanel', -22, -23.5, { s: 1.5, ry: -0.2, cr: 2 });
  put('windturbine_tall', 33, 6, { s: 1.4, cr: 2 });
  put('windturbine_tall', -30, -10, { s: 1.2, cr: 2 });
}

// ---------- oxygen stations ----------
function buildStations(scene) {
  const stations = [];
  const rand = mulberry32(808);
  const spots = [];
  // spread 3 stations across the map, away from spawn
  for (let i = 0; i < 3; i++) {
    const a = (i / 3) * Math.PI * 2 + 0.7;
    const r = 350 + i * 220;
    spots.push({ x: Math.cos(a) * r, z: Math.sin(a) * r });
  }
  for (const p of spots) {
    const g = new THREE.Group();
    const y = heightAt(p.x, p.z);
    g.position.set(p.x, y, p.z);

    const dome = new THREE.Mesh(
      new THREE.SphereGeometry(4, 24, 16, 0, Math.PI * 2, 0, Math.PI / 2),
      new THREE.MeshStandardMaterial({ color: 0xb8c4d0, roughness: 0.4, metalness: 0.6 })
    );
    dome.castShadow = true;
    g.add(dome);

    const ring = new THREE.Mesh(
      new THREE.TorusGeometry(4.3, 0.18, 8, 40),
      new THREE.MeshStandardMaterial({ color: 0x33ccff, emissive: 0x22aaff, emissiveIntensity: 1.6 })
    );
    ring.rotation.x = Math.PI / 2;
    ring.position.y = 0.15;
    g.add(ring);

    const beacon = new THREE.Mesh(
      new THREE.SphereGeometry(0.35, 12, 8),
      new THREE.MeshStandardMaterial({ color: 0x66ddff, emissive: 0x33ccff, emissiveIntensity: 3 })
    );
    beacon.position.y = 5.2;
    g.add(beacon);

    const light = new THREE.PointLight(0x44ccff, 12, 30, 1.8);
    light.position.y = 3;
    g.add(light);

    scene.add(g);
    stations.push({ pos: new THREE.Vector3(p.x, y, p.z), group: g, ring, beacon, light });
  }
  return stations;
}

// ---------- collectibles ----------
function makePickup(kind, x, z) {
  const group = new THREE.Group();
  let mesh;
  if (kind === 'crystal') {
    mesh = new THREE.Mesh(
      new THREE.OctahedronGeometry(0.55, 0),
      new THREE.MeshStandardMaterial({ color: 0xcc66ff, emissive: 0x9933ff, emissiveIntensity: 1.8, roughness: 0.2 })
    );
  } else if (kind === 'medkit') {
    mesh = new THREE.Mesh(
      new THREE.BoxGeometry(0.6, 0.45, 0.6),
      new THREE.MeshStandardMaterial({ color: 0xf2f4f8, roughness: 0.5 })
    );
    const crossMat = new THREE.MeshStandardMaterial({ color: 0xff3333, emissive: 0xcc0000, emissiveIntensity: 1.2 });
    const c1 = new THREE.Mesh(new THREE.BoxGeometry(0.4, 0.1, 0.12), crossMat);
    const c2 = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.1, 0.4), crossMat);
    c1.position.y = 0.26; c2.position.y = 0.26;
    mesh.add(c1, c2);
  } else if (kind === 'fuel') {
    mesh = new THREE.Mesh(
      new THREE.BoxGeometry(0.55, 0.7, 0.35),
      new THREE.MeshStandardMaterial({ color: 0xffaa33, emissive: 0xff8800, emissiveIntensity: 1.6, roughness: 0.4, metalness: 0.3 })
    );
    const cap = new THREE.Mesh(
      new THREE.CylinderGeometry(0.08, 0.08, 0.15, 8),
      new THREE.MeshStandardMaterial({ color: 0x554433, roughness: 0.6 })
    );
    cap.position.y = 0.42;
    mesh.add(cap);
  } else {
    mesh = new THREE.Mesh(
      new THREE.CylinderGeometry(0.35, 0.35, 0.9, 10),
      new THREE.MeshStandardMaterial({ color: 0x66eeff, emissive: 0x22ccff, emissiveIntensity: 1.8, roughness: 0.3 })
    );
  }
  mesh.castShadow = true;
  group.add(mesh);
  group.position.set(x, heightAt(x, z) + 1.1, z);
  return group;
}

function buildPickups(scene) {
  const rand = mulberry32(60606);
  const pickups = [];
  const place = (kind, count) => {
    for (let i = 0; i < count; i++) {
      const a = rand() * Math.PI * 2, r = 20 + Math.sqrt(rand()) * 1000;
      const x = Math.cos(a) * r, z = Math.sin(a) * r;
      const g = makePickup(kind, x, z);
      scene.add(g);
      pickups.push({ kind, mesh: g, active: true, timer: 0, baseY: g.position.y });
    }
  };
  place('crystal', 40);
  place('o2', 25);
  place('fuel', 22);
  place('medkit', 15);
  return pickups;
}

// ---------- habitat biodome ----------
function buildHabitat(scene, pickups, assets) {
  const cx = 0, cz = 0;
  const gy = heightAt(cx, cz);
  const R = 18;
  const DOOR_HALF = 0.17; // radians — door faces -Z (toward Earth)
  const colliders = [];

  const g = new THREE.Group();
  g.position.set(cx, gy, cz);
  scene.add(g);

  // glass dome — unlit material: lit materials shade the backfaces black (curtain artifacts)
  const glass = new THREE.Mesh(
    new THREE.SphereGeometry(R, 48, 24, 0, Math.PI * 2, 0, Math.PI / 2),
    new THREE.MeshBasicMaterial({
      color: 0xa8dcff, transparent: true, opacity: 0.10,
      side: THREE.DoubleSide, depthWrite: false,
    })
  );
  glass.renderOrder = 3;
  g.add(glass);

  const frameMat = new THREE.MeshStandardMaterial({ color: 0xd8622a, roughness: 0.45, metalness: 0.75 });
  const darkMat = new THREE.MeshStandardMaterial({ color: 0x3a3f4a, roughness: 0.6, metalness: 0.5 });
  const glowMat = new THREE.MeshStandardMaterial({ color: 0x66eeff, emissive: 0x33ccff, emissiveIntensity: 2.2 });

  // vertical ribs only — no horizontal rings (they read as floors)

  // vertical ribs — skip the door sector
  const ribGeo = new THREE.TorusGeometry(R - 0.05, 0.14, 8, 48, Math.PI);
  const up = new THREE.Vector3(0, 1, 0);
  for (let k = 0; k < 12; k++) {
    const a = (k / 12) * Math.PI * 2;
    let da = Math.abs(a - Math.PI) % (Math.PI * 2);
    if (da > Math.PI) da = Math.PI * 2 - da;
    if (da < DOOR_HALF + 0.05) continue;
    const rib = new THREE.Mesh(ribGeo, frameMat);
    const d = new THREE.Vector3(Math.sin(a), 0, Math.cos(a));
    const m = new THREE.Matrix4().makeBasis(d, up, new THREE.Vector3().crossVectors(d, up));
    rib.quaternion.setFromRotationMatrix(m);
    g.add(rib);
  }

  // ground curb — structural base ring (low enough to read as a curb, not a floor)
  const curb = new THREE.Mesh(new THREE.TorusGeometry(R - 0.15, 0.3, 10, 72), darkMat);
  curb.rotation.x = Math.PI / 2;
  curb.position.y = 0.3;
  curb.castShadow = true;
  curb.receiveShadow = true;
  g.add(curb);

  // structural latitude rings high on the dome + apex beacon
  for (const [ry, rr] of [[9.5, Math.sqrt(R * R - 9.5 * 9.5)], [12.4, Math.sqrt(R * R - 12.4 * 12.4)]]) {
    const ring = new THREE.Mesh(new THREE.TorusGeometry(rr, 0.09, 8, 72), frameMat);
    ring.rotation.x = Math.PI / 2;
    ring.position.y = ry;
    g.add(ring);
  }
  const mast = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.1, 1.2, 8), darkMat);
  mast.position.set(0, R + 0.4, 0);
  g.add(mast);
  const beacon = new THREE.Mesh(new THREE.SphereGeometry(0.28, 12, 10), glowMat);
  beacon.position.set(0, R + 1.1, 0);
  g.add(beacon);
  // cyan light strip tracing the curb
  const stripRing = new THREE.Mesh(new THREE.TorusGeometry(R - 0.15, 0.045, 6, 72), glowMat);
  stripRing.rotation.x = Math.PI / 2;
  stripRing.position.y = 0.62;
  g.add(stripRing);

  // door frame (posts + lintel + glow strips) at a = PI -> (0, -R) i.e. -Z
  for (const s of [-1, 1]) {
    const a = Math.PI + s * DOOR_HALF;
    const px = Math.sin(a) * (R - 0.4), pz = Math.cos(a) * (R - 0.4);
    const post = new THREE.Mesh(new THREE.CylinderGeometry(0.24, 0.32, 4.2, 10), frameMat);
    post.position.set(px, 2.1, pz);
    post.castShadow = true;
    g.add(post);
    const strip = new THREE.Mesh(new THREE.BoxGeometry(0.08, 3.8, 0.08), glowMat);
    strip.position.set(px * 1.015, 2.0, pz * 1.015);
    g.add(strip);
    colliders.push({ x: cx + px, z: cz + pz, r: 0.55 });
  }
  const lintel = new THREE.Mesh(new THREE.BoxGeometry(6.6, 0.5, 0.65), frameMat);
  lintel.position.set(0, 4.25, -R + 0.45);
  lintel.castShadow = true;
  g.add(lintel);
  const lintelGlow = new THREE.Mesh(new THREE.BoxGeometry(6.2, 0.09, 0.07), glowMat);
  lintelGlow.position.set(0, 3.95, -R + 0.16);
  g.add(lintelGlow);

  // sliding airlock door (animates open when player approaches)
  const door = new THREE.Mesh(
    new THREE.BoxGeometry(5.6, 3.5, 0.16),
    new THREE.MeshStandardMaterial({ color: 0x9fb4c8, roughness: 0.35, metalness: 0.8 })
  );
  door.position.set(0, 1.75, -R + 0.5);
  door.castShadow = true;
  g.add(door);
  const doorStripe = new THREE.Mesh(new THREE.BoxGeometry(5.6, 0.14, 0.18), glowMat);
  doorStripe.position.set(0, 2.7, 0);
  door.add(doorStripe);

  // interior floor is the regolith itself — no deck

  // hanging light fixtures
  const fixtureMat = new THREE.MeshStandardMaterial({ color: 0xfff2cc, emissive: 0xffe0a0, emissiveIntensity: 2.4 });
  for (const [fx, fz] of [[0, 0], [-7, 5], [7, -4], [-4, -9]]) {
    const cable = new THREE.Mesh(new THREE.CylinderGeometry(0.02, 0.02, 4.6, 6), darkMat);
    cable.position.set(fx, 10.7, fz);
    g.add(cable);
    const lamp = new THREE.Mesh(new THREE.CylinderGeometry(0.5, 0.65, 0.25, 12), fixtureMat);
    lamp.position.set(fx, 9.4, fz);
    g.add(lamp);
  }

  // mission console
  const console_ = new THREE.Mesh(new THREE.BoxGeometry(2.2, 0.9, 0.7), darkMat);
  console_.position.set(-6.5, 0.53, -4);
  console_.rotation.y = 0.5;
  console_.castShadow = true;
  g.add(console_);
  const screen = new THREE.Mesh(
    new THREE.PlaneGeometry(1.8, 0.9),
    new THREE.MeshStandardMaterial({ color: 0x0a2a3a, emissive: 0x1899cc, emissiveIntensity: 1.2, roughness: 0.2 })
  );
  screen.position.set(-6.1, 1.35, -3.7);
  screen.rotation.set(-0.4, 0.5, 0);
  g.add(screen);
  colliders.push({ x: -6.5, z: -4, r: 1.3 });

  // warm interior light (life support)
  const innerLight = new THREE.PointLight(0xffd9a0, 35, 55, 1.7);
  innerLight.position.set(0, 7, 0);
  g.add(innerLight);

  // ---- planters + instanced flora (grass tufts, flowers, alien bulbs) ----
  const rand = mulberry32(999);
  const spots = [];
  let guard = 0;
  while (spots.length < 16 && guard++ < 800) {
    const a = rand() * Math.PI * 2, r = 4 + rand() * 12;
    const x = Math.cos(a) * r, z = Math.sin(a) * r;
    if (Math.abs(x) < 2.6 && z < -1) continue;          // keep door path clear
    if (Math.hypot(x, z) > 16.4) continue;               // stay inside the dome
    if (spots.every((s) => Math.hypot(s.x - x, s.z - z) > 2.6)) spots.push({ x, z });
  }
  const potGeo = new THREE.CylinderGeometry(0.55, 0.42, 0.55, 10);
  const potMat = new THREE.MeshStandardMaterial({ color: 0x8a5a35, roughness: 0.85 });
  const potInst = new THREE.InstancedMesh(potGeo, potMat, spots.length);
  potInst.castShadow = true;

  // soil surface in each pot — Polyhaven dirt_floor
  const soilGeo = new THREE.CircleGeometry(0.5, 20);
  const soilMat = new THREE.MeshStandardMaterial({ map: SOIL_DIFF, roughness: 1 });
  const soilInst = new THREE.InstancedMesh(soilGeo, soilMat, spots.length);
  soilInst.receiveShadow = true;

  const plantsPer = 5;
  const MAXP = spots.length * plantsPer;
  const stemGeo = new THREE.CylinderGeometry(0.025, 0.05, 1, 5);
  const leafGeo = new THREE.ConeGeometry(0.2, 0.65, 5);
  const headGeo = new THREE.SphereGeometry(0.13, 8, 6);
  const bulbGeo = new THREE.IcosahedronGeometry(0.17, 0);
  const stemMat = new THREE.MeshStandardMaterial({ color: 0x4a6b35, roughness: 0.9 });
  const leafMat = new THREE.MeshStandardMaterial({ color: 0x54a844, roughness: 0.8 });
  const headMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.6 });
  const bulbMat = new THREE.MeshStandardMaterial({
    color: 0xffffff, roughness: 0.4,
    emissive: 0x8833ff, emissiveIntensity: 0.9,
  });
  const stemInst = new THREE.InstancedMesh(stemGeo, stemMat, MAXP);
  const leafInst = new THREE.InstancedMesh(leafGeo, leafMat, MAXP * 3);
  const headInst = new THREE.InstancedMesh(headGeo, headMat, MAXP);
  const bulbInst = new THREE.InstancedMesh(bulbGeo, bulbMat, MAXP);
  stemInst.castShadow = true; leafInst.castShadow = true;

  const m = new THREE.Matrix4(), q = new THREE.Quaternion(), e = new THREE.Euler();
  const v = new THREE.Vector3(), one = new THREE.Vector3(1, 1, 1);
  const cCol = new THREE.Color();
  let si = 0, li = 0, hi = 0, bi = 0;
  const flowerHues = [0.0, 0.08, 0.55, 0.75, 0.9]; // red, orange, blue, purple, pink

  const place = (mesh, idx, x, y, z, rx, ry, rz, sx, sy, sz, color) => {
    e.set(rx, ry, rz); q.setFromEuler(e);
    v.set(x, y, z); const s = new THREE.Vector3(sx, sy, sz);
    m.compose(v, q, s); mesh.setMatrixAt(idx, m);
    if (color) mesh.setColorAt(idx, color);
  };

  spots.forEach((s, i) => {
    const px = s.x, pz = s.z, py = 0.33;
    e.set(0, rand() * Math.PI, 0); q.setFromEuler(e);
    v.set(px, py, pz); m.compose(v, q, one); potInst.setMatrixAt(i, m);
    place(soilInst, i, px, 0.605, pz, -Math.PI / 2, 0, 0, 1, 1, 1);

    for (let j = 0; j < plantsPer; j++) {
      const ox = (rand() - 0.5) * 0.75, oz = (rand() - 0.5) * 0.75;
      const bx = px + ox, bz = pz + oz;
      const h = 0.45 + rand() * 0.55;
      const type = rand();
      const tilt = (rand() - 0.5) * 0.3;
      const ry = rand() * Math.PI * 2;

      place(stemInst, si, bx, py + 0.3 + h / 2, bz, tilt, ry, tilt * 0.6, 1, h, 1,
        cCol.setHSL(0.26 + rand() * 0.05, 0.4, 0.28 + rand() * 0.12));
      si++;

      const leafN = type < 0.45 ? 3 : 2; // grass gets extra blades
      for (let l = 0; l < leafN; l++) {
        const la = rand() * Math.PI * 2;
        const spread = 0.12 + rand() * 0.2;
        const ly = py + 0.3 + h * (0.45 + rand() * 0.5);
        const ls = 0.7 + rand() * 0.9;
        place(leafInst, li,
          bx + Math.cos(la) * spread, ly, bz + Math.sin(la) * spread,
          0.7 + rand() * 0.5, la, (rand() - 0.5) * 0.4,
          ls, ls * (0.8 + rand() * 0.6), ls,
          cCol.setHSL(0.29 + rand() * 0.09, 0.5 + rand() * 0.2, 0.28 + rand() * 0.18));
        li++;
      }

      if (type >= 0.45 && type < 0.78) {
        // flower — colored head on top of the stem
        place(headInst, hi, bx, py + 0.3 + h + 0.08, bz, 0, ry, 0, 1, 0.8 + rand() * 0.5, 1,
          cCol.setHSL(flowerHues[Math.floor(rand() * flowerHues.length)], 0.75, 0.6));
        hi++;
      } else if (type >= 0.78) {
        // alien bulb — glowing violet icosahedron
        place(bulbInst, bi, bx, py + 0.3 + h + 0.12, bz, rand() * 0.6, ry, rand() * 0.6,
          0.8 + rand() * 0.7, 0.8 + rand() * 0.7, 0.8 + rand() * 0.7,
          cCol.setHSL(0.72 + rand() * 0.12, 0.7, 0.55 + rand() * 0.2));
        bi++;
      }
    }

    colliders.push({ x: cx + px, z: cz + pz, r: 0.95 });
  });
  for (const inst of [potInst, soilInst, stemInst, leafInst, headInst, bulbInst]) {
    inst.instanceMatrix.needsUpdate = true;
    if (inst.instanceColor) inst.instanceColor.needsUpdate = true;
    g.add(inst);
  }

  // interior grove — small trees inside the dome
  if (assets && assets.trees.length) {
    const treeSpots = [
      [-13, 8], [11, 11], [-13, -7], [12, -5], [5, 14], [-4, 14],
      [-11, -13], [13, -11], [0, 6], [-6, 2], [15, 2], [-15, -1],
      [7, -13], [-8, -14],
    ];
    treeSpots.forEach(([x, z], i) => {
      const t = assets.trees[i % assets.trees.length].clone(true);
      prepModel(t);
      t.scale.setScalar(0.9 + rand() * 0.4);
      t.position.set(x, 0.05, z);
      t.rotation.y = rand() * Math.PI * 2;
      g.add(t);
      colliders.push({ x: cx + x, z: cz + z, r: 0.7 });
    });
  }

  // ---- med bay (SE interior) ----
  const med = { x: 7, z: -6.5 };
  const medX = cx + med.x, medZ = cz + med.z;
  const medMat = new THREE.MeshStandardMaterial({ color: 0xe8ecf2, roughness: 0.35, metalness: 0.4 });
  const medAccent = new THREE.MeshStandardMaterial({ color: 0xff4455, emissive: 0xff2233, emissiveIntensity: 1.8 });
  const medDark = new THREE.MeshStandardMaterial({ color: 0x2a3140, roughness: 0.6, metalness: 0.5 });

  // floor pad + glowing border
  const pad = new THREE.Mesh(new THREE.BoxGeometry(5, 0.1, 5), medMat);
  pad.position.set(med.x, 0.05, med.z);
  pad.receiveShadow = true;
  g.add(pad);
  const padEdge = new THREE.Mesh(new THREE.BoxGeometry(5.2, 0.04, 5.2), glowMat);
  padEdge.position.set(med.x, 0.02, med.z);
  g.add(padEdge);
  const padTop = new THREE.Mesh(new THREE.BoxGeometry(4.8, 0.02, 4.8), medMat);
  padTop.position.set(med.x, 0.11, med.z);
  g.add(padTop);

  // med bed
  const bedG = new THREE.Group();
  bedG.position.set(med.x - 1.1, 0, med.z - 1.2);
  bedG.rotation.y = 0.35;
  const bedFrame = new THREE.Mesh(new THREE.BoxGeometry(0.95, 0.35, 2.2), medDark);
  bedFrame.position.y = 0.35;
  bedFrame.castShadow = true;
  const mattress = new THREE.Mesh(new THREE.BoxGeometry(0.85, 0.18, 2.05), new THREE.MeshStandardMaterial({ color: 0xf4f6f8, roughness: 0.9 }));
  mattress.position.y = 0.6;
  const pillow = new THREE.Mesh(new THREE.BoxGeometry(0.6, 0.1, 0.4), mattress.material);
  pillow.position.set(0, 0.72, -0.75);
  bedG.add(bedFrame, mattress, pillow);
  g.add(bedG);
  colliders.push({ x: medX - 1.0, z: medZ - 1.0, r: 1.2 });

  // med cabinet with red-cross emblem
  const cab = new THREE.Mesh(new THREE.BoxGeometry(0.9, 1.7, 0.55), medMat);
  cab.position.set(med.x + 1.5, 0.85, med.z - 1.3);
  cab.castShadow = true;
  g.add(cab);
  const crossV = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.5, 0.03), medAccent);
  crossV.position.set(med.x + 1.5, 1.15, med.z - 1.01);
  const crossH = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.16, 0.03), medAccent);
  crossH.position.set(med.x + 1.5, 1.15, med.z - 1.01);
  g.add(crossV, crossH);
  colliders.push({ x: medX + 1.5, z: medZ - 1.3, r: 0.8 });

  // IV stand
  const ivPole = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.03, 1.9, 8), darkMat);
  ivPole.position.set(med.x + 0.2, 0.95, med.z - 1.9);
  const ivBag = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.28, 0.1), new THREE.MeshStandardMaterial({ color: 0xaaddff, transparent: true, opacity: 0.6 }));
  ivBag.position.set(med.x + 0.2, 1.85, med.z - 1.9);
  g.add(ivPole, ivBag);

  // status screen
  const medScreen = new THREE.Mesh(
    new THREE.PlaneGeometry(1.1, 0.6),
    new THREE.MeshStandardMaterial({ color: 0x0a2018, emissive: 0x2affa0, emissiveIntensity: 1.4, roughness: 0.2 })
  );
  medScreen.position.set(med.x - 1.6, 1.9, med.z + 0.6);
  medScreen.rotation.y = Math.PI * 0.82;
  medScreen.rotation.x = -0.25;
  g.add(medScreen);
  const medPost = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.07, 1.9, 8), darkMat);
  medPost.position.set(med.x - 1.6, 0.95, med.z + 0.6);
  g.add(medPost);

  // soft clinical light
  const medLight = new THREE.PointLight(0xcfe8ff, 14, 14, 1.8);
  medLight.position.set(med.x, 3.4, med.z);
  g.add(medLight);

  // supply crates
  const crateSpots = [[-5.5, 4.5], [5.8, 3.2], [-4.2, -6.5]];
  for (const [x, z] of crateSpots) {
    const crate = new THREE.Mesh(new THREE.BoxGeometry(1.3, 1.3, 1.3), darkMat);
    crate.position.set(x, 0.72, z);
    crate.rotation.y = rand() * Math.PI;
    crate.castShadow = true;
    g.add(crate);
    colliders.push({ x: cx + x, z: cz + z, r: 1.0 });
  }

  // starter O2 canisters inside the habitat
  for (const [x, z] of [[-2.4, 4.8], [2.6, 4.2]]) {
    const pk = makePickup('o2', x, z);
    // makePickup uses world-space heightAt — but g is offset by gy; positions inside
    // the flattened pad equal HAB_PAD_H anyway, and makePickup adds +1.1 — but it
    // returns a group positioned in WORLD coords; habitat group children use LOCAL.
    // These pickups go to the scene via `pickups`, not `g`, so keep world coords:
    pk.position.y = heightAt(x, z) + 1.1;
    scene.add(pk);
    pickups.push({ kind: 'o2', mesh: pk, active: true, timer: 0, baseY: pk.position.y });
  }

  return {
    group: g,
    R, cx, cz,
    doorHalf: DOOR_HALF,
    door,
    doorT: 0,
    colliders,
    spawn: { x: 0, z: 5 },
    medbay: { x: medX, z: medZ, r: 3.4 },
  };
}

// ---------- fuel station (just outside the airlock) ----------
function buildRefuel(scene) {
  const x = 8, z = -22.5;
  const y = heightAt(x, z);
  const g = new THREE.Group();
  g.position.set(x, y, z);
  g.rotation.y = -0.5;
  scene.add(g);

  const darkMat = new THREE.MeshStandardMaterial({ color: 0x3a3f4a, roughness: 0.6, metalness: 0.5 });
  const tankMat = new THREE.MeshStandardMaterial({ color: 0xd8a03a, roughness: 0.45, metalness: 0.7 });
  const amberGlow = new THREE.MeshStandardMaterial({ color: 0xffaa33, emissive: 0xff8800, emissiveIntensity: 2.2 });

  // concrete pad
  const pad = new THREE.Mesh(new THREE.CylinderGeometry(3.2, 3.4, 0.18, 24), darkMat);
  pad.position.y = 0.09;
  pad.receiveShadow = true;
  g.add(pad);

  // horizontal fuel tank
  const tank = new THREE.Mesh(new THREE.CylinderGeometry(0.85, 0.85, 3.2, 16), tankMat);
  tank.rotation.z = Math.PI / 2;
  tank.position.set(-0.6, 1.05, -1.4);
  tank.castShadow = true;
  g.add(tank);
  for (const sx of [-1.9, -0.6, 0.7]) {
    const saddle = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.5, 1.1), darkMat);
    saddle.position.set(sx, 0.4, -1.4);
    g.add(saddle);
  }

  // pump kiosk
  const kiosk = new THREE.Mesh(new THREE.BoxGeometry(0.9, 1.5, 0.6), darkMat);
  kiosk.position.set(1.1, 0.75, 0.6);
  kiosk.castShadow = true;
  g.add(kiosk);
  const screen = new THREE.Mesh(
    new THREE.PlaneGeometry(0.6, 0.4),
    new THREE.MeshStandardMaterial({ color: 0x201404, emissive: 0xffaa33, emissiveIntensity: 1.6, roughness: 0.3 })
  );
  screen.position.set(1.1, 1.15, 0.92);
  screen.rotation.y = Math.PI;
  g.add(screen);
  const nozzle = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.5, 0.1), amberGlow);
  nozzle.position.set(0.75, 1.0, 0.85);
  nozzle.rotation.z = 0.4;
  g.add(nozzle);

  // amber light strip on tank + beacon
  const strip = new THREE.Mesh(new THREE.BoxGeometry(3.0, 0.08, 0.08), amberGlow);
  strip.position.set(-0.6, 1.75, -1.4);
  g.add(strip);
  const beacon = new THREE.Mesh(new THREE.SphereGeometry(0.16, 10, 8), amberGlow);
  beacon.position.set(1.1, 1.85, 0.6);
  g.add(beacon);
  const light = new THREE.PointLight(0xff9944, 12, 12, 1.8);
  light.position.set(0, 2.6, 0);
  g.add(light);

  return { group: g, x, z, r: 4.2, collider: { x, z: z - 1.2, r: 1.6 } };
}

// ---------- public API ----------
export function createWorld(scene, camera, assets) {
  const terrain = buildTerrain();
  scene.add(terrain);
  const stations = buildStations(scene);
  const pickups = buildPickups(scene);
  const habitat = buildHabitat(scene, pickups, assets);
  const refuel = buildRefuel(scene);

  const colliders = [
    ...stations.map((s) => ({ x: s.pos.x, z: s.pos.z, r: 4.6, station: true })),
    ...habitat.colliders,
    refuel.collider,
  ];
  buildScatter(scene, assets, colliders);
  const sky = buildSky(scene);
  const lights = buildLights(scene);

  let doorUnlocked = false;

  return {
    heightAt,
    stations,
    pickups,
    habitat,
    refuel,
    colliders,
    spawn: habitat.spawn,
    earth: sky.earth,
    clouds: sky.clouds,
    lights,
    setDoorUnlocked(v) { doorUnlocked = v; },
    isDoorUnlocked() { return doorUnlocked; },

    update(dt, t, playerPos) {
      // fixed high sun — no day/night cycle
      const sunDir = new THREE.Vector3(0.35, 0.85, 0.3).normalize();
      const { sun, ambient, hemi } = lights;
      sun.position.copy(playerPos).addScaledVector(sunDir, 300);
      sun.target.position.copy(playerPos);
      sun.intensity = 2.6;
      ambient.intensity = 0.26;
      hemi.intensity = 0.33;
      sun.castShadow = true;

      // sky is static — Earth, clouds and stars hold their positions

      // station beacons pulse
      for (const s of stations) {
        const p = 1.5 + Math.sin(t * 3 + s.pos.x) * 0.8;
        s.beacon.material.emissiveIntensity = p * 2;
        s.light.intensity = 8 + Math.sin(t * 3 + s.pos.z) * 5;
      }

      // sliding airlock door opens when player is near
      {
        const doorWorld = new THREE.Vector3(habitat.cx, habitat.group.position.y + 1.5, habitat.cz - habitat.R + 0.4);
        const dd = playerPos.distanceTo(doorWorld);
        const target = (dd < 5.5 && doorUnlocked) ? 1 : 0;
        habitat.doorT += (target - habitat.doorT) * Math.min(1, dt * 4);
        habitat.door.position.x = habitat.doorT * 3.4;
      }

      // pickups bob & spin; respawn logic handled in main via timer
      for (const p of pickups) {
        if (!p.active) continue;
        p.mesh.rotation.y += dt * (p.kind === 'crystal' ? 1.8 : 0.9);
        p.mesh.position.y = p.baseY + Math.sin(t * 2.2 + p.mesh.position.x) * 0.25;
      }
    },
  };
}
