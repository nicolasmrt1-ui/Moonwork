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


// ---------- public API ----------
export function createWorld(scene, camera, assets) {
  const terrain = buildTerrain();
  scene.add(terrain);
  const sky = buildSky(scene);
  const lights = buildLights(scene);

  return {
    heightAt,
    colliders: [],
    spawn: { x: 0, z: 5 },
    earth: sky.earth,
    clouds: sky.clouds,
    lights,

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
    },
  };
}
