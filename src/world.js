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

// ---------- seeded RNG + value noise ----------
function mulberry32(seed) {
  return function () {
    seed |= 0; seed = (seed + 0x6D2B79F5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function makeNoise3D(seed = 1) {
  const rand = mulberry32(seed);
  const p = [...Array(256).keys()];
  for (let i = 255; i > 0; i--) {
    const j = (rand() * (i + 1)) | 0;
    [p[i], p[j]] = [p[j], p[i]];
  }
  const perm = new Uint8Array(512);
  for (let i = 0; i < 512; i++) perm[i] = p[i & 255];
  const val = (ix, iy, iz) => perm[(perm[(perm[ix & 255] + iy) & 255] + iz) & 255] / 255;
  const fade = (t) => t * t * t * (t * (t * 6 - 15) + 10);
  return function noise(x, y, z) {
    const X = Math.floor(x), Y = Math.floor(y), Z = Math.floor(z);
    const xf = x - X, yf = y - Y, zf = z - Z;
    const u = fade(xf), v = fade(yf), w = fade(zf);
    const c000 = val(X, Y, Z), c100 = val(X + 1, Y, Z);
    const c010 = val(X, Y + 1, Z), c110 = val(X + 1, Y + 1, Z);
    const c001 = val(X, Y, Z + 1), c101 = val(X + 1, Y, Z + 1);
    const c011 = val(X, Y + 1, Z + 1), c111 = val(X + 1, Y + 1, Z + 1);
    const x00 = c000 + (c100 - c000) * u, x10 = c010 + (c110 - c010) * u;
    const x01 = c001 + (c101 - c001) * u, x11 = c011 + (c111 - c011) * u;
    const y0 = x00 + (x10 - x00) * v, y1 = x01 + (x11 - x01) * v;
    return y0 + (y1 - y0) * w; // 0..1
  };
}

function fbm3(noise, x, y, z, octaves = 4, lac = 2, gain = 0.5) {
  let amp = 1, freq = 1, sum = 0, norm = 0;
  for (let i = 0; i < octaves; i++) {
    sum += noise(x * freq, y * freq, z * freq) * amp;
    norm += amp;
    amp *= gain; freq *= lac;
  }
  return sum / norm;
}

const n1 = makeNoise3D(1337);
const n2 = makeNoise3D(9001);
const n3 = makeNoise3D(4242);

// ---------- spherical moon terrain ----------
// the world is a globe of radius MOON_R centered on the origin; heightAtDir
// returns the radial offset for a unit direction, shared by mesh + gameplay
export const MOON_R = 550;

const CRATERS = [];
{
  const rand = mulberry32(77);
  for (let i = 0; i < 60; i++) {
    const u = rand() * 2 - 1, th = rand() * Math.PI * 2;
    const s = Math.sqrt(1 - u * u);
    const angR = 0.03 + rand() * 0.07; // angular radius (rad)
    CRATERS.push({
      x: s * Math.cos(th), y: u, z: s * Math.sin(th),
      cosR: Math.cos(angR), depth: 4 + rand() * 10,
    });
  }
}

export function heightAtDir(x, y, z) {
  let h = (fbm3(n1, x * 4, y * 4, z * 4) - 0.5) * 40;    // rolling dunes
  h += (fbm3(n2, x * 15, y * 15, z * 15) - 0.5) * 7;      // detail
  h += (fbm3(n3, x * 4.5, y * 4.5, z * 4.5) - 0.5) * 10;  // broad swells
  for (const c of CRATERS) {
    const dot = x * c.x + y * c.y + z * c.z;
    if (dot > c.cosR) {
      const t = (dot - c.cosR) / (1 - c.cosR);
      h -= c.depth * t * t * (3 - 2 * t); // smooth crater bowl
    }
  }
  return h;
}

export function surfaceRadius(x, y, z) {
  const l = Math.hypot(x, y, z) || 1;
  return MOON_R + heightAtDir(x / l, y / l, z / l);
}

// ---------- terrain queries for collision ----------
// sampleTerrain fills a shared result for a world-space direction:
//   h  — radial height offset (same as heightAtDir)
//   n  — unit surface normal (tilted by the local slope)
//   s  — unit uphill direction on the tangent plane
//   sl — slope magnitude dh/ds (tan of the slope angle; 0 = flat)
// Costs three heightAtDir evaluations — fine for per-frame gameplay use.
const _tq = { h: 0, nx: 0, ny: 0, nz: 1, sx: 0, sy: 0, sz: 0, sl: 0 };
export function sampleTerrain(x, y, z) {
  const l = Math.hypot(x, y, z) || 1;
  const dx = x / l, dy = y / l, dz = z / l;
  const q = _tq;
  q.h = heightAtDir(dx, dy, dz);
  // tangent basis at dir
  let tx = -dz, ty = 0, tz = dx;
  if (Math.abs(dy) > 0.9) { tx = 1; ty = 0; tz = 0; }
  const tl = Math.hypot(tx, ty, tz) || 1;
  tx /= tl; ty /= tl; tz /= tl;
  const ux = dy * tz - dz * ty, uy = dz * tx - dx * tz, uz = dx * ty - dy * tx;
  const e = 0.012;                  // radian probe ≈ 6.6 units of arc
  const k = 1 / (MOON_R * e);       // dh/ds per unit tangent step
  const gx = (heightAtDir(dx + tx * e, dy + ty * e, dz + tz * e) - q.h) * k;
  const gz = (heightAtDir(dx + ux * e, dy + uy * e, dz + uz * e) - q.h) * k;
  // for a radial graph r(dir): normal ≈ dir - gx*t - gz*u, uphill ≈ gx*t + gz*u
  let nx = dx - gx * tx - gz * ux;
  let ny = dy - gx * ty - gz * uy;
  let nz = dz - gx * tz - gz * uz;
  const nl = Math.hypot(nx, ny, nz) || 1;
  q.nx = nx / nl; q.ny = ny / nl; q.nz = nz / nl;
  let sx = gx * tx + gz * ux;
  let sy = gx * ty + gz * uy;
  let sz = gx * tz + gz * uz;
  const sl = Math.hypot(sx, sy, sz);
  if (sl > 1e-5) { q.sx = sx / sl; q.sy = sy / sl; q.sz = sz / sl; q.sl = sl; }
  else { q.sx = 0; q.sy = 0; q.sz = 0; q.sl = 0; }
  return q;
}

// ---------- NASA photo Earth (Artemis II, art002e023506) ----------
// real spacecraft photo as a camera-facing sprite. The photo shows roughly a
// half-disk of Earth; we fit a circle to its curved limb, keep the photo
// above the marked base line, and fill the rest of the disk with near-black
// (opaque night side — hides the stars behind it).
const EARTH_PHOTO = '/assets/sky/earth_art002e023506.jpg';
// smooth base cut (image px): photo content below this line is discarded
const EARTH_BASE = [[437, 1079], [1555, 409]];

function makeEarthSprite() {
  const group = new THREE.Group();

  const earth = new THREE.Sprite(new THREE.SpriteMaterial({
    alphaTest: 0.5, fog: false, depthWrite: true,
  }));
  earth.scale.set(1450, 1450, 1);
  earth.center.set(0.5, 0.5);
  earth.frustumCulled = false;

  // atmosphere glow: blurred copy of the Earth's own silhouette
  const glow = new THREE.Sprite(new THREE.SpriteMaterial({
    color: 0x9fd0ff, transparent: true, opacity: 0.55,
    blending: THREE.AdditiveBlending, depthWrite: false, fog: false,
  }));
  glow.scale.set(1500, 1500, 1);
  glow.center.set(0.5, 0.5);
  glow.renderOrder = -1;
  glow.frustumCulled = false;

  group.add(glow, earth);

  const img = new Image();
  img.src = EARTH_PHOTO;
  img.onload = () => {
    const W = img.width, H = img.height;
    const cv = document.createElement('canvas');
    cv.width = W; cv.height = H;
    const ctx = cv.getContext('2d');
    ctx.drawImage(img, 0, 0);
    const d = ctx.getImageData(0, 0, W, H);

    // space = dark pixels connected to the image border (flood fill at full
    // resolution). Everything else — incl. Earth's night side — stays opaque.
    const dark = new Uint8Array(W * H);
    for (let i = 0; i < W * H; i++) {
      const l = 0.3 * d.data[i * 4] + 0.5 * d.data[i * 4 + 1] + 0.2 * d.data[i * 4 + 2];
      dark[i] = l < 22 ? 1 : 0;
    }
    const space = new Uint8Array(W * H);
    const stack = [];
    const seed = (i) => { if (dark[i] && !space[i]) { space[i] = 1; stack.push(i); } };
    for (let x = 0; x < W; x++) { seed(x); seed((H - 1) * W + x); }
    for (let y = 0; y < H; y++) { seed(y * W); seed(y * W + W - 1); }
    while (stack.length) {
      const i = stack.pop();
      const x = i % W, y = (i / W) | 0;
      if (x > 0) seed(i - 1);
      if (x < W - 1) seed(i + 1);
      if (y > 0) seed(i - W);
      if (y < H - 1) seed(i + W);
    }
    // photo mask = non-space pixels above the base cut line
    const [b0, b1] = EARTH_BASE;
    const baseSlope = (b1[1] - b0[1]) / (b1[0] - b0[0]);
    const baseAt = (x) => b0[1] + (x - b0[0]) * baseSlope;
    const photo = new Uint8Array(W * H);
    let pSx = 0, pSy = 0, pN = 0;
    for (let y = 0; y < H; y++) {
      const row = y * W;
      for (let x = 0; x < W; x++) {
        if (!space[row + x] && y <= baseAt(x)) { photo[row + x] = 1; pSx += x; pSy += y; pN++; }
      }
    }

    // ---- circle = base line as diameter: center at the base segment's
    // midpoint, radius = mean distance to the dome's curved limb
    const limb = [];
    for (let y = 1; y < H - 1; y++) {
      for (let x = 1; x < W - 1; x++) {
        const i = y * W + x;
        if (photo[i] && (space[i - 1] || space[i + 1] || space[i - W] || space[i + W])) {
          limb.push(x, y);
        }
      }
    }
    const cx = (b0[0] + b1[0]) / 2, cy = (b0[1] + b1[1]) / 2;
    let rSum = 0;
    for (let i = 0; i < limb.length; i += 2) {
      rSum += Math.hypot(limb[i] - cx, limb[i + 1] - cy);
    }
    const rPhoto = rSum / (limb.length / 2);

    // unit normal of the base line, oriented toward the photo side, plus a
    // fade band (photo px) over which Earth blends into the night side
    const bdx = b1[0] - b0[0], bdy = b1[1] - b0[1];
    const blen = Math.hypot(bdx, bdy);
    let nx = -bdy / blen, ny = bdx / blen;
    const cenX = pSx / pN, cenY = pSy / pN;
    if ((cenX - b0[0]) * nx + (cenY - b0[1]) * ny < 0) { nx = -nx; ny = -ny; }
    const FADE = 110; // photo px wide terminator fade

    // ---- build the disk: photo where it exists, near-black night side elsewhere
    const S = Math.ceil((rPhoto * 2) / 0.88);
    const out = document.createElement('canvas');
    out.width = S; out.height = S;
    const octx = out.getContext('2d');
    const od = octx.createImageData(S, S);
    const od_ = od.data;
    const diskR = S * 0.44;
    const scale = rPhoto / diskR;
    const half = S / 2;

    const NIGHT = [14, 28, 56]; // night side at the baseline
    const NIGHT_FAR = [4, 8, 18]; // darkest at the far limb
    const samplePhoto = (fx, fy) => {
      const x0 = Math.floor(fx), y0 = Math.floor(fy);
      if (x0 < 0 || y0 < 0 || x0 >= W - 1 || y0 >= H - 1) return null;
      if (!photo[y0 * W + x0]) return null;
      const tx = fx - x0, ty = fy - y0;
      const i00 = (y0 * W + x0) * 4;
      const o = [0, 0, 0];
      for (let ch = 0; ch < 3; ch++) {
        const a = d.data[i00 + ch] * (1 - tx) + d.data[i00 + 4 + ch] * tx;
        const b = d.data[i00 + W * 4 + ch] * (1 - tx) + d.data[i00 + W * 4 + 4 + ch] * tx;
        o[ch] = a * (1 - ty) + b * ty;
      }
      return o;
    };

    for (let y = 0; y < S; y++) {
      for (let x = 0; x < S; x++) {
        const dx = x + 0.5 - half, dy = y + 0.5 - half;
        const rho = Math.sqrt(dx * dx + dy * dy);
        const oi = (y * S + x) * 4;
        const edge = diskR - rho;
        if (edge <= 0) { od_[oi + 3] = 0; continue; }
        od_[oi + 3] = Math.min(1, edge / 2) * 255;
        const fx = cx + dx * scale, fy = cy + dy * scale;
        const col = samplePhoto(fx, fy);
        if (col) {
          // fade photo -> night across the baseline (smoothstep over FADE)
          const dist = (fx - b0[0]) * nx + (fy - b0[1]) * ny;
          let t = dist / FADE; t = t < 0 ? 0 : t > 1 ? 1 : t;
          t = t * t * (3 - 2 * t);
          od_[oi] = NIGHT[0] + (col[0] - NIGHT[0]) * t;
          od_[oi + 1] = NIGHT[1] + (col[1] - NIGHT[1]) * t;
          od_[oi + 2] = NIGHT[2] + (col[2] - NIGHT[2]) * t;
        } else {
          // night side: darken with distance below the baseline
          const dist = (fx - b0[0]) * nx + (fy - b0[1]) * ny;
          let s = -dist / rPhoto; s = s < 0 ? 0 : s > 1 ? 1 : s;
          s = s * s * (3 - 2 * s);
          od_[oi] = NIGHT[0] + (NIGHT_FAR[0] - NIGHT[0]) * s;
          od_[oi + 1] = NIGHT[1] + (NIGHT_FAR[1] - NIGHT[1]) * s;
          od_[oi + 2] = NIGHT[2] + (NIGHT_FAR[2] - NIGHT[2]) * s;
        }
      }
    }
    octx.putImageData(od, 0, 0);

    const tex = new THREE.CanvasTexture(out);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 4;
    earth.material.map = tex;
    earth.material.needsUpdate = true;

    // glow texture: blurred disk silhouette, tinted blue
    const gv = document.createElement('canvas');
    gv.width = S; gv.height = S;
    const g = gv.getContext('2d');
    g.filter = 'blur(42px)';
    g.drawImage(out, 0, 0);
    g.filter = 'none';
    g.globalCompositeOperation = 'source-in';
    g.fillStyle = '#9fd0ff';
    g.fillRect(0, 0, gv.width, gv.height);
    const gtex = new THREE.CanvasTexture(gv);
    gtex.colorSpace = THREE.SRGBColorSpace;
    glow.material.map = gtex;
    glow.material.needsUpdate = true;
  };
  return group;
}

// ---------- sky: stars, Earth ----------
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

  // Earth — NASA Artemis II photograph as a camera-facing sprite
  const earthGroup = new THREE.Group();
  earthGroup.position.set(0, 1400, -2400);
  const earth = makeEarthSprite();
  earthGroup.add(earth);

  sky.add(earthGroup);
  scene.add(sky); // world-anchored, not camera-anchored — Earth parallaxes as you move
  return { sky, earth, stars };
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
  earthshine.position.set(0, 1400, -2400);
  scene.add(ambient, hemi, earthshine);
  return { sun, ambient, hemi, earthshine };
}

// ---------- terrain mesh: displaced sphere ----------
function buildTerrain() {
  const geo = new THREE.SphereGeometry(MOON_R, 180, 140);
  const posAttr = geo.attributes.position;
  const colors = new Float32Array(posAttr.count * 3);
  const cA = new THREE.Color(0x8a8a92), cB = new THREE.Color(0x6f6f78), cC = new THREE.Color(0x9a9aa2);
  const tmp = new THREE.Color();
  for (let i = 0; i < posAttr.count; i++) {
    const px = posAttr.getX(i), py = posAttr.getY(i), pz = posAttr.getZ(i);
    const l = Math.hypot(px, py, pz) || 1;
    const dx = px / l, dy = py / l, dz = pz / l;
    const h = heightAtDir(dx, dy, dz);
    posAttr.setXYZ(i, dx * (MOON_R + h), dy * (MOON_R + h), dz * (MOON_R + h));
    // grey variation + darker low spots
    const n = fbm3(n3, dx * 8, dy * 8, dz * 8, 3);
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
export function createWorld(scene) {
  const terrain = buildTerrain();
  scene.add(terrain);
  const sky = buildSky(scene);
  const lights = buildLights(scene);

  return {
    moonRadius: MOON_R,
    heightAtDir,
    surfaceRadius,
    sampleTerrain,
    // spawn on the dayside (~38 deg sun elevation), Earth ~35 deg up
    spawnDir: new THREE.Vector3(0.78, 0.52, -0.36).normalize(),
    earth: sky.earth,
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
