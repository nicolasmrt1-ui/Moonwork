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

// ---------- habitat base (open-air — dome removed) ----------
function buildHabitat(scene, pickups, assets) {
  const cx = 0, cz = 0;
  const gy = heightAt(cx, cz);
  const R = 18; // pressurized base radius — gameplay zone, not a physical wall
  const DOOR_HALF = 0.17; // radians — airlock faces -Z (toward Earth)
  const colliders = [];

  const g = new THREE.Group();
  g.position.set(cx, gy, cz);
  scene.add(g);

  const frameMat = new THREE.MeshStandardMaterial({ color: 0xd8622a, roughness: 0.45, metalness: 0.75 });
  const darkMat = new THREE.MeshStandardMaterial({ color: 0x3a3f4a, roughness: 0.6, metalness: 0.5 });
  const glowMat = new THREE.MeshStandardMaterial({ color: 0x66eeff, emissive: 0x33ccff, emissiveIntensity: 2.2 });

  // airlock gate — posts + lintel + glow strips at a = PI -> (0, -R) i.e. -Z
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

  const rand = mulberry32(999);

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


// ---------- public API ----------
export function createWorld(scene, camera, assets) {
  const terrain = buildTerrain();
  scene.add(terrain);
  const stations = [];   // surface is empty — no stations
  const pickups = [];    // habitat adds its interior canisters below
  const habitat = buildHabitat(scene, pickups, assets);
  const refuel = null;

  const colliders = [
    ...habitat.colliders,
  ];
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
