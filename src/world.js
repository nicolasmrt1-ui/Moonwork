import * as THREE from 'three';

const TAU = Math.PI * 2;

// ---------- real moon terrain: NASA CGI Moon Kit (LRO LOLA + LROC WAC) ----------
// equirectangular maps, north up, centered on 0° longitude:
//   moon_height.bin — uint16 DEM at 4px/degree, elevation = v*0.5 - 10000 m
//   moon_color.png  — LROC color mosaic
//   moon_normal.png — tangent-space normals derived from the DEM
const REAL_MOON_R = 1737400; // m, DEM reference radius
const DEM_W = 1440, DEM_H = 720;

let dem = null; // Uint16Array once loadMoonData() resolves
export async function loadMoonData() {
  const buf = await (await fetch('/assets/terrain/moon_height.bin')).arrayBuffer();
  dem = new Uint16Array(buf);
}

// ---------- Earth: real globe, same treatment as the moon ----------
// NASA-derived textures (three-globe asset set): Blue Marble color,
// grayscale elevation, ocean specular, night-lights. Radius from real
// proportions: Earth is 6378 km at 384,400 km -> 2800 * 6378/384400
// ≈ 46.4 world units (matches the old sprite's disk size).
const EARTH_R = 46.4;
const EARTH_EQ_R = 6378000;  // m
const EARTH_EXAG = 30;       // vertical exaggeration for visible relief

let earthDem = null; // {data,w,h} once loadEarthData() resolves
export async function loadEarthData() {
  const img = await createImageBitmap(
    await (await fetch('/assets/earth/earth-topology.png')).blob());
  const cv = document.createElement('canvas');
  cv.width = img.width; cv.height = img.height;
  const ctx = cv.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(img, 0, 0);
  const d = ctx.getImageData(0, 0, img.width, img.height);
  earthDem = { data: d.data, w: img.width, h: img.height };
}

// elevation in world units for a world-space direction; UVs match
// SphereGeometry (u=0 at local -X increasing toward +Z, v=0 at +Y pole,
// image row 0 = north)
function earthHeightAtDir(x, y, z) {
  if (!earthDem) return 0;
  const l = Math.hypot(x, y, z) || 1;
  const dx = x / l, dy = y / l, dz = z / l;
  const theta = Math.acos(THREE.MathUtils.clamp(dy, -1, 1));
  const phi = Math.atan2(dz, -dx);
  const u = ((phi / TAU) % 1 + 1) % 1;
  let fx = u * earthDem.w - 0.5;
  fx = ((fx % earthDem.w) + earthDem.w) % earthDem.w;
  const fy = THREE.MathUtils.clamp((theta / Math.PI) * earthDem.h - 0.5, 0, earthDem.h - 1.001);
  const x0 = Math.floor(fx), y0 = Math.floor(fy);
  const tx = fx - x0, ty = fy - y0;
  const x1 = (x0 + 1) % earthDem.w;
  const i = (xx, yy) => (yy * earthDem.w + xx) * 4; // R channel
  const hv = (earthDem.data[i(x0, y0)] * (1 - tx) + earthDem.data[i(x1, y0)] * tx) * (1 - ty)
           + (earthDem.data[i(x0, y0 + 1)] * (1 - tx) + earthDem.data[i(x1, y0 + 1)] * tx) * ty;
  // 8-bit land elevation -> meters (oceans are 0 = sea level)
  return hv * (9000 / 255) * (EARTH_R / EARTH_EQ_R) * EARTH_EXAG;
}
const texLoader = new THREE.TextureLoader();
// maps share the sphere's equirect UVs; repeat/offset align our lon
// convention (lon = atan2(z,x)) with the texture's (col0 = -180°)
function equirectTex(url, srgb) {
  const t = texLoader.load(url);
  t.wrapS = THREE.RepeatWrapping;
  t.wrapT = THREE.ClampToEdgeWrapping;
  t.repeat.set(-1, 1);
  t.offset.set(1, 0);
  t.anisotropy = 8;
  if (srgb) t.colorSpace = THREE.SRGBColorSpace;
  return t;
}
const MOON_COLOR = equirectTex('/assets/terrain/moon_color.png', true);
const MOON_NORMAL = equirectTex('/assets/terrain/moon_normal.png', false);

// ---------- orbital simulation ----------
// Real Sun-Earth-Moon relations, time-compressed. The world frame is the
// moon-centered frame that co-rotates with the orbit: +X always points at
// Earth (tidal lock), +Y is the lunar polar axis, +Z completes the frame.
const DAY_LEN = 7200 / 29.53;         // lunar day (synodic month) = 2 real hours
const SID_MONTH = 27.32;               // sidereal month, days
const YEAR = 365.25;                   // Earth year, days
const ORBIT_INC = 5.14 * Math.PI / 180; // moon orbit inclination to ecliptic
const NODE_PERIOD = 18.6 * YEAR;       // nodal regression period, days
const EM_RATIO = 0.00257;              // Earth-Moon / Earth-Sun distance

// Sun direction in the moon frame — mutated each frame by the ephemeris.
// Starts aligned with Earth (+X): t=0 is a total-eclipse full moon.
export const SUN_DIR = new THREE.Vector3(1, 0, 0);
const SUN_DIST = 7800; // within camera far plane; sprite sized for ~0.53 deg
const SKY_R = 8500;    // star sphere radius — inside camera far (9000)

// ---------- celestial orientation ----------
// The NASA map is in celestial coordinates (RA/Dec, J2000). Our world
// frame has the lunar equator as the XZ plane (+Y = lunar north pole,
// ≈ ecliptic north pole — the real 1.5 deg axial tilt is neglected).
// For the sky to be placed correctly, the north ecliptic pole
// (RA 18h, Dec +66.56 deg) must sit on world +Y.
// SphereGeometry UVs: u=0 at local -X increasing toward +Z, v=1 at +Y.
// The map is plate carrée: 0h RA at image center, RA increases leftward
// (decreasing u); Dec +90 at the top (v=1).
function celestialDir(raHours, decDeg) {
  const phi = (0.5 - raHours / 24) * TAU;
  const theta = (90 - decDeg) * Math.PI / 180;
  return new THREE.Vector3(
    -Math.cos(phi) * Math.sin(theta),
    Math.cos(theta),
    Math.sin(phi) * Math.sin(theta),
  );
}
const NEP_LOCAL = celestialDir(18, 66.56);          // north ecliptic pole, texture space
const WORLD_UP = new THREE.Vector3(0, 1, 0);
const Q_ALIGN = new THREE.Quaternion().setFromUnitVectors(NEP_LOCAL, WORLD_UP);
const Q_SPIN = new THREE.Quaternion();               // scratch
const AXIS_NEP = NEP_LOCAL.clone();                  // spin axis in texture space

// ---------- spherical moon terrain ----------
// the world is a globe of radius MOON_R centered on the origin; heightAtDir
// bilinear-samples the real LOLA DEM, shared by mesh + gameplay so
// collision always matches the rendered surface
// real proportions vs the Earth distance: 2800u ≈ 384,400 km, so the
// moon is 2800 * 1737.4/384400 ≈ 12.7u radius. Dialed up for gameplay:
// 12.66 true scale -> x10 (126.6) -> x4 (506.4), near the old 550.
export const MOON_R = 506.4;
const VERT_EXAG = 5; // vertical exaggeration vs true lunar proportions

// Libration: the moon's rotation isn't perfectly synchronous, so the
// surface wobbles ±7.9 deg in longitude / ±6.7 deg in latitude over the
// month. We rotate the terrain mesh (and the collision field with it)
// while Earth, the sun and stars stay fixed — so Earth visibly wanders
// in the lunar sky exactly like the real thing.
const libQ = new THREE.Quaternion();
const libQInv = new THREE.Quaternion();
const _qy = new THREE.Quaternion();
const _qz = new THREE.Quaternion();
const _YAXIS = new THREE.Vector3(0, 1, 0);
const _ZAXIS = new THREE.Vector3(0, 0, 1);
const _ld = new THREE.Vector3();
function applyLibration(u) {
  const libLon = 7.9 * Math.PI / 180 * Math.sin(u);
  const libLat = 6.7 * Math.PI / 180 * Math.sin(u * 0.93 + 1.1);
  _qy.setFromAxisAngle(_YAXIS, libLon);   // longitude: spin about pole
  _qz.setFromAxisAngle(_ZAXIS, libLat);   // latitude: tilt about equator
  libQ.copy(_qy).multiply(_qz);
  libQInv.copy(libQ).invert();
}
applyLibration(0);

function heightAtDirLocal(x, y, z) {
  if (!dem) return 0;
  const l = Math.hypot(x, y, z) || 1;
  const dx = x / l, dy = y / l, dz = z / l;
  const lat = Math.asin(THREE.MathUtils.clamp(dy, -1, 1));
  const lon = Math.atan2(dz, dx);
  // DEM row 0 = north pole, col 0 = lon -180; texel centers at +0.5
  let fx = ((lon + Math.PI) / (2 * Math.PI)) * DEM_W - 0.5;
  let fy = ((Math.PI / 2 - lat) / Math.PI) * DEM_H - 0.5;
  fx = ((fx % DEM_W) + DEM_W) % DEM_W;
  fy = THREE.MathUtils.clamp(fy, 0, DEM_H - 1.001);
  const x0 = Math.floor(fx), y0 = Math.floor(fy);
  const tx = fx - x0, ty = fy - y0;
  const x1 = x0 + 1 === DEM_W ? 0 : x0 + 1;
  const y1 = y0 + 1;
  const i00 = y0 * DEM_W + x0, i10 = y0 * DEM_W + x1;
  const i01 = y1 * DEM_W + x0, i11 = y1 * DEM_W + x1;
  const v = (dem[i00] * (1 - tx) + dem[i10] * tx) * (1 - ty)
          + (dem[i01] * (1 - tx) + dem[i11] * tx) * ty;
  // real meters -> world units, with vertical exaggeration for gameplay
  // (true scale is only ~+-3u of relief; 5x gives craters you can feel)
  return (v * 0.5 - 10000) * (MOON_R / REAL_MOON_R) * VERT_EXAG;
}

// world-space wrapper: un-rotate the libration before sampling the DEM,
// so collision matches the rotated mesh exactly
export function heightAtDir(x, y, z) {
  if (!dem) return 0;
  _ld.set(x, y, z).applyQuaternion(libQInv);
  return heightAtDirLocal(_ld.x, _ld.y, _ld.z);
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
  // real angular size: Earth is ~1.9 deg across from the moon; at our
  // 2800u distance the disk needs ~105u of sprite (disk = 88% of texture)
  earth.scale.set(105, 105, 1);
  earth.center.set(0.5, 0.5);
  earth.frustumCulled = false;

  // atmosphere glow: blurred copy of the Earth's own silhouette
  const glow = new THREE.Sprite(new THREE.SpriteMaterial({
    color: 0x9fd0ff, transparent: true, opacity: 0.55,
    blending: THREE.AdditiveBlending, depthWrite: false, fog: false,
  }));
  glow.scale.set(118, 118, 1);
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

// ---------- Earth mesh: real globe ----------
function buildEarth() {
  const geo = new THREE.SphereGeometry(EARTH_R, 320, 160);
  const pos = geo.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    const px = pos.getX(i), py = pos.getY(i), pz = pos.getZ(i);
    const l = Math.hypot(px, py, pz) || 1;
    const h = earthHeightAtDir(px / l, py / l, pz / l);
    pos.setXYZ(i, px / l * (EARTH_R + h), py / l * (EARTH_R + h), pz / l * (EARTH_R + h));
  }
  geo.computeVertexNormals();

  const load = (url, srgb) => {
    const t = texLoader.load(url);
    t.wrapS = THREE.RepeatWrapping;
    t.wrapT = THREE.ClampToEdgeWrapping;
    if (srgb) t.colorSpace = THREE.SRGBColorSpace;
    return t;
  };
  const mat = new THREE.MeshStandardMaterial({
    map: load('/assets/earth/earth-blue-marble.jpg', true),
    bumpMap: load('/assets/earth/earth-topology.png', false),
    bumpScale: 0.6,
    emissiveMap: load('/assets/earth/earth-night.jpg', true),
    emissive: new THREE.Color(0xffffff),
    emissiveIntensity: 0.9,
    roughness: 0.72, metalness: 0.0,
    fog: false, // scene fog would swallow Earth at 2800u
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.frustumCulled = false;

  // atmosphere rim
  const atmo = new THREE.Mesh(
    new THREE.SphereGeometry(EARTH_R * 1.06, 96, 48),
    new THREE.MeshBasicMaterial({
      color: 0x5599ff, transparent: true, opacity: 0.16,
      side: THREE.BackSide, blending: THREE.AdditiveBlending,
      depthWrite: false, fog: false,
    }),
  );
  atmo.frustumCulled = false;

  // axial tilt 23.44 deg to the ecliptic, spin on the tilted axis
  const tilt = new THREE.Group();
  tilt.rotation.z = THREE.MathUtils.degToRad(23.44);
  tilt.add(mesh, atmo);

  const group = new THREE.Group();
  group.position.set(2800, 0, 0);
  group.add(tilt);
  return { group, mesh, tilt };
}

// ---------- sky: real starfield, Earth, Sun ----------
function buildSky(scene) {
  const sky = new THREE.Group();
  sky.name = 'sky';

  // Real cosmic background: NASA SVS "Milkyway 2020" deep star map —
  // 1.7 billion stars (Hipparcos-2, Tycho-2, Gaia DR2) plus diffuse
  // galactic light, on an inside-out sphere so it can rotate with the
  // correct celestial orientation (Q_ALIGN puts the ecliptic plane on
  // the lunar equator; update() spins it once per sidereal month).
  const starTex = new THREE.TextureLoader().load('/assets/sky/milkyway_2020.jpg');
  starTex.colorSpace = THREE.SRGBColorSpace;
  starTex.wrapS = THREE.RepeatWrapping;
  const starMesh = new THREE.Mesh(
    new THREE.SphereGeometry(SKY_R, 96, 48),
    new THREE.MeshBasicMaterial({ map: starTex, side: THREE.BackSide, fog: false }),
  );
  starMesh.material.toneMapped = false;
  starMesh.frustumCulled = false;
  starMesh.quaternion.copy(Q_ALIGN);
  sky.add(starMesh);

  // Earth — real globe: Blue Marble + elevation + night lights, axial
  // tilt, rotating once per sidereal day (see update()). Sits on +X —
  // the lunar equator — like the real sub-Earth point.
  // The Artemis photo sprite (makeEarthSprite) is preserved below,
  // unused, in case we want it back.
  const earth = buildEarth();
  sky.add(earth.group);

  // Sun — real angular size (~0.53 deg) at eclipse-aligned direction,
  // plus a soft glare glow. Currently hidden behind Earth's disk, which
  // is exactly what a lunar eclipse looks like from the surface.
  const sunGroup = new THREE.Group();
  sunGroup.position.copy(SUN_DIR).multiplyScalar(SUN_DIST);
  const sunCv = document.createElement('canvas');
  sunCv.width = sunCv.height = 256;
  const sctx = sunCv.getContext('2d');
  const sg = sctx.createRadialGradient(128, 128, 0, 128, 128, 128);
  sg.addColorStop(0, 'rgba(255,252,240,1)');
  sg.addColorStop(0.12, 'rgba(255,244,214,0.95)');
  sg.addColorStop(0.35, 'rgba(255,214,140,0.28)');
  sg.addColorStop(1, 'rgba(255,200,110,0)');
  sctx.fillStyle = sg;
  sctx.fillRect(0, 0, 256, 256);
  const sunTex = new THREE.CanvasTexture(sunCv);
  sunTex.colorSpace = THREE.SRGBColorSpace;
  const sunGlow = new THREE.Sprite(new THREE.SpriteMaterial({
    map: sunTex, color: 0xffd9a0, transparent: true, opacity: 0.55,
    blending: THREE.AdditiveBlending, depthWrite: false, fog: false,
  }));
  sunGlow.scale.set(620, 620, 1);
  sunGlow.renderOrder = -1;
  sunGlow.frustumCulled = false;
  const sunCore = new THREE.Sprite(new THREE.SpriteMaterial({
    map: sunTex, transparent: true, depthWrite: false, fog: false,
  }));
  sunCore.scale.set(72, 72, 1); // ~0.53 deg at SUN_DIST — true solar scale
  sunCore.frustumCulled = false;
  sunGroup.add(sunGlow, sunCore);
  sky.add(sunGroup);

  scene.add(sky); // world-anchored, not camera-anchored — Earth parallaxes as you move
  return { sky, earth: earth.mesh, earthGroup: earth.group, earthMesh: earth.mesh, sun: sunGroup, starMesh };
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
  const earthshine = new THREE.DirectionalLight(0x5577ff, 0.3);
  earthshine.position.set(2800, 0, 0);
  scene.add(ambient, hemi, earthshine);
  return { sun, ambient, hemi, earthshine };
}

// ---------- terrain mesh: displaced sphere ----------
function buildTerrain() {
  // ~2.7u triangles vs the DEM's 2.4u/px — mesh resolves the data it displaces
  const geo = new THREE.SphereGeometry(MOON_R, 1280, 640);
  const posAttr = geo.attributes.position;
  for (let i = 0; i < posAttr.count; i++) {
    const px = posAttr.getX(i), py = posAttr.getY(i), pz = posAttr.getZ(i);
    const l = Math.hypot(px, py, pz) || 1;
    const dx = px / l, dy = py / l, dz = pz / l;
    const h = heightAtDirLocal(dx, dy, dz);
    posAttr.setXYZ(i, dx * (MOON_R + h), dy * (MOON_R + h), dz * (MOON_R + h));
  }
  geo.computeVertexNormals();
  const mat = new THREE.MeshStandardMaterial({
    map: MOON_COLOR, normalMap: MOON_NORMAL,
    normalScale: new THREE.Vector2(1.4, 1.4),
    roughness: 1.0, metalness: 0.0,
  });
  // Earth's shadow with real geometry: sunlight travels along -SUN_DIR
  // (parallel rays); a surface point is shadowed when its line to the
  // sun passes through Earth's disk. The umbral cone shrinks and the
  // penumbral cone grows at tan(solar angular radius) ≈ 0.26 deg.
  // Uniforms are driven per-frame by the ephemeris — the shadow sweeps
  // the terrain exactly when the real Sun-Earth-Moon geometry says so.
  const shadowU = {
    uSunDir: { value: new THREE.Vector3(1, 0, 0) },
    uEarthPos: { value: new THREE.Vector3(2800, 0, 0) },
    uEarthR: { value: 46 },     // Earth radius, world units (matches sprite)
    uConeK: { value: 0.00463 }, // tan(0.265 deg) — solar angular radius
  };
  mat.userData.shadowU = shadowU;
  mat.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, shadowU);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vWorldPos;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvWorldPos = position;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vWorldPos;\nuniform vec3 uSunDir;\nuniform vec3 uEarthPos;\nuniform float uEarthR;\nuniform float uConeK;')
      .replace('#include <lights_fragment_end>', `#include <lights_fragment_end>
        {
          vec3 _rel = vWorldPos - uEarthPos;
          vec3 _axis = -uSunDir;
          float _s = dot(_rel, _axis);
          float _rho = length(_rel - _s * _axis);
          float _ru = uEarthR - _s * uConeK;
          float _rp = uEarthR + _s * uConeK;
          float _back = step(0.0, _s);
          float _e = 2.0;
          float _umbra = _back * (1.0 - smoothstep(_ru - _e, _ru + _e, _rho));
          float _pen = _back * (1.0 - smoothstep(_rp - _e, _rp + _e, _rho));
          float _partial = max(_pen - _umbra, 0.0);
          reflectedLight.directDiffuse *= (1.0 - 0.93 * _umbra - 0.5 * _partial);
          // copper-red cast inside the umbra — real total lunar eclipses
          reflectedLight.directDiffuse += vec3(0.10, 0.03, 0.02) * _umbra * _back;
        }`);
  };
  const mesh = new THREE.Mesh(geo, mat);
  mesh.receiveShadow = true;
  return mesh;
}


// ---------- public API ----------
export function createWorld(scene) {
  const terrain = buildTerrain();
  terrain.quaternion.copy(libQ); // libration rotation (identity-ish at t=0)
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
      // ---------- ephemeris: real Sun-Earth-Moon geometry ----------
      // df = Earth days since epoch. The world frame co-rotates with the
      // moon's orbit: +X always points at Earth (tidal lock). t=0 is a
      // full moon with the sun near the Earth-Moon line (eclipse geometry).
      const df = t / DAY_LEN;
      const O = TAU * df / YEAR;        // Earth's heliocentric angle
      const u = TAU * df / SID_MONTH;   // moon's orbital angle (sidereal)
      const psi = -TAU * df / NODE_PERIOD; // ascending-node regression

      // Orbit plane: contains the precessing node axis n (in the ecliptic
      // XZ plane), tilted ORBIT_INC to the ecliptic pole +Y.
      const nx = Math.cos(psi), nz = -Math.sin(psi);
      const px = Math.sin(psi) * Math.sin(ORBIT_INC);
      const py = Math.cos(ORBIT_INC);
      const pz = Math.cos(psi) * Math.sin(ORBIT_INC);
      // second in-plane axis b = orbitPole x node
      const bx = py * nz;
      const by = pz * nx - px * nz;
      const bz = -py * nx;

      // moon's offset from Earth, in the orbit plane. Prograde: the -sin(u)
      // sense makes the moon orbit the same way Earth orbits the sun, so
      // the phase cycle comes out at the real synodic month (~29.5 days).
      const cu = Math.cos(u), su = Math.sin(u);
      const ox = cu * nx - su * bx;
      const oy = -su * by;
      const oz = cu * nz - su * bz;

      // Earth heliocentric position (ecliptic = XZ plane, RE = 1)
      const ex = Math.cos(O), ez = Math.sin(O);

      // moon position rel. sun (sun at origin); direction to sun inertial
      const mx = ex + EM_RATIO * ox;
      const my = EM_RATIO * oy;
      const mz = ez + EM_RATIO * oz;
      const ml = Math.hypot(mx, my, mz) || 1;
      const sx = -mx / ml, sy = -my / ml, sz = -mz / ml;

      // moon-centered frame: +X toward Earth = -offset dir (exact, since
      // Earth_pos - moon_pos = -EM*offset). Frame up = ecliptic pole
      // projected perpendicular to +X (≈ lunar polar axis, tilt ignored).
      const xm = -ox, ym = -oy, zm = -oz;
      let ux = -xm * ym, uy = 1 - ym * ym, uz = -zm * ym;
      const ul = Math.hypot(ux, uy, uz) || 1;
      ux /= ul; uy /= ul; uz /= ul;
      // z = x cross y
      const zx = ym * uz - zm * uy;
      const zy = zm * ux - xm * uz;
      const zz = xm * uy - ym * ux;

      SUN_DIR.set(
        sx * xm + sy * ym + sz * zm,
        sx * ux + sy * uy + sz * uz,
        sx * zx + sy * zy + sz * zz,
      ).normalize();

      // stars: the celestial sphere rotates once per sidereal month about
      // the lunar polar axis. In the co-rotating world frame that motion
      // is retrograde, so the spin angle is -u (u = orbital angle).
      Q_SPIN.setFromAxisAngle(AXIS_NEP, -u);
      sky.starMesh.quaternion.copy(Q_ALIGN).multiply(Q_SPIN);

      // libration: rotate the terrain (and collision field with it) —
      // Earth, sun and stars stay fixed, so Earth wanders in the sky
      // exactly like the real moon's wobble
      applyLibration(u);
      terrain.quaternion.copy(libQ);

      // sprites follow the ephemeris; Earth stays on the Earth-Moon line
      // (+X) — its apparent wobble comes from the rotating surface
      sky.sun.position.copy(SUN_DIR).multiplyScalar(SUN_DIST);
      // Earth rotates once per sidereal day, prograde about its tilted axis
      sky.earthMesh.rotation.y += TAU * dt / (23.9344696 * DAY_LEN / 24);

      // Earth's shadow follows the live ephemeris: sun direction plus
      // Earth's actual position (including libration wobble).
      const shU = terrain.material.userData.shadowU;
      shU.uSunDir.value.copy(SUN_DIR);
      shU.uEarthPos.value.copy(sky.earthGroup.position);

      // ---------- lighting follows the sun ----------
      const sunDir = SUN_DIR;
      const { sun, ambient, hemi } = lights;
      sun.position.copy(playerPos).addScaledVector(sunDir, 300);
      sun.target.position.copy(playerPos);
      sun.intensity = 2.6;
      ambient.intensity = 0.26;
      hemi.intensity = 0.33;
      sun.castShadow = true;
    },
  };
}
