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

export const heightAt = heightRaw;

// ---------- NASA photo Earth (Artemis II, art002e042281) ----------
// real spacecraft photo as a camera-facing sprite. The photo's Earth disk is
// larger than the frame, so we fit a circle to the visible limb and complete
// the missing wedge by rotating Earth pixels 180° around the disk center —
// yielding a full, smooth circle with a hard anti-aliased edge.
const EARTH_PHOTO = '/assets/sky/earth_art002e042281.jpg';

function makeEarthSprite() {
  const group = new THREE.Group();

  const earth = new THREE.Sprite(new THREE.SpriteMaterial({
    alphaTest: 0.5, fog: false, depthWrite: true,
  }));
  earth.scale.set(1150, 1150, 1);
  earth.center.set(0.5, 0.5);
  earth.frustumCulled = false;

  // atmosphere glow: blurred copy of the Earth's own silhouette, so the halo
  // hugs whatever phase/shape the photo actually shows (crescent, gibbous…)
  const glow = new THREE.Sprite(new THREE.SpriteMaterial({
    color: 0x9fd0ff, transparent: true, opacity: 0.55,
    blending: THREE.AdditiveBlending, depthWrite: false, fog: false,
  }));
  glow.scale.set(1450, 1450, 1);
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
    const src = ctx.getImageData(0, 0, W, H);

    // ---- Earth mask: dark pixels connected to the border are space; the rest
    // (incl. Earth's night side) is planet. Largest connected region wins.
    const dark = new Uint8Array(W * H);
    for (let i = 0; i < W * H; i++) {
      const l = 0.3 * src.data[i * 4] + 0.5 * src.data[i * 4 + 1] + 0.2 * src.data[i * 4 + 2];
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
    // keep only the largest non-space connected component (the Earth disk)
    const seen = new Uint8Array(W * H);
    const earthMask = new Uint8Array(W * H);
    let best = null;
    for (let i = 0; i < W * H; i++) {
      if (space[i] || seen[i]) continue;
      const comp = [];
      const q = [i]; seen[i] = 1;
      while (q.length) {
        const j = q.pop(); comp.push(j);
        const x = j % W, y = (j / W) | 0;
        for (const k of [j - 1, j + 1, j - W, j + W]) {
          const kx = k % W, ky = (k / W) | 0;
          if (kx >= 0 && ky >= 0 && kx < W && ky < H && !space[k] && !seen[k]) {
            // guard against row-wrap neighbors
            if ((k === j - 1 && x === 0) || (k === j + 1 && x === W - 1)) continue;
            seen[k] = 1; q.push(k);
          }
        }
      }
      if (!best || comp.length > best.length) best = comp;
    }
    if (best) for (const i of best) earthMask[i] = 1;

    // ---- fit a circle to the limb: earth pixels adjacent to space
    const limb = [];
    for (let y = 1; y < H - 1; y++) {
      for (let x = 1; x < W - 1; x++) {
        const i = y * W + x;
        if (earthMask[i] && (space[i - 1] || space[i + 1] || space[i - W] || space[i + W])) {
          limb.push(x, y);
        }
      }
    }
    // Kasa algebraic circle fit on limb points
    let n = limb.length / 2, sx = 0, sy = 0, sxx = 0, sxy = 0, syy = 0, sxz = 0, syz = 0, sz = 0;
    for (let i = 0; i < limb.length; i += 2) {
      const px = limb[i], py = limb[i + 1], z = px * px + py * py;
      sx += px; sy += py; sxx += px * px; sxy += px * py; syy += py * py;
      sxz += px * z; syz += py * z; sz += z;
    }
    const Am = [[sxx, sxy, sx], [sxy, syy, sy], [sx, sy, n]], Bv = [sxz, syz, sz];
    for (let c = 0; c < 3; c++) {
      let p = c;
      for (let r = c + 1; r < 3; r++) if (Math.abs(Am[r][c]) > Math.abs(Am[p][c])) p = r;
      [Am[c], Am[p]] = [Am[p], Am[c]]; [Bv[c], Bv[p]] = [Bv[p], Bv[c]];
      for (let r = 0; r < 3; r++) {
        if (r === c) continue;
        const f = Am[r][c] / Am[c][c];
        for (let k = c; k < 3; k++) Am[r][k] -= f * Am[c][k];
        Bv[r] -= f * Bv[c];
      }
    }
    const sol = Bv.map((b, i) => b / Am[i][i]);
    const cx = sol[0] / 2, cy = sol[1] / 2;
    const rPhoto = Math.sqrt(Math.max(1, sol[2] + cx * cx + cy * cy));

    // average Earth color as fallback for unfillable wedge pixels
    let ar = 0, ag = 0, ab = 0, an = 0;
    for (let i = 0; i < W * H; i += 7) {
      if (earthMask[i]) { ar += src.data[i * 4]; ag += src.data[i * 4 + 1]; ab += src.data[i * 4 + 2]; an++; }
    }
    ar = an ? ar / an : 20; ag = an ? ag / an : 50; ab = an ? ab / an : 120;

    // ---- build completed-disk canvas: disk fills ~85% of a square texture
    const S = Math.ceil((rPhoto * 2) / 0.85);
    const out = document.createElement('canvas');
    out.width = S; out.height = S;
    const octx = out.getContext('2d');
    const od = octx.createImageData(S, S);
    const od_ = od.data;
    const diskR = S * 0.425;           // output disk radius in px
    const scale = rPhoto / diskR;      // output px -> photo px
    const half = S / 2;

    const sample = (fx, fy) => {
      // bilinear sample of src ImageData at float coords; -1 if outside/space
      const x0 = Math.floor(fx), y0 = Math.floor(fy);
      if (x0 < 0 || y0 < 0 || x0 >= W - 1 || y0 >= H - 1) return -1;
      const tx = fx - x0, ty = fy - y0;
      const i00 = (y0 * W + x0) * 4, i10 = i00 + 4, i01 = i00 + W * 4, i11 = i01 + 4;
      // require all 4 taps to be Earth, else treat as missing
      if (!(earthMask[y0 * W + x0] && earthMask[y0 * W + x0 + 1] &&
            earthMask[(y0 + 1) * W + x0] && earthMask[(y0 + 1) * W + x0 + 1])) return -1;
      const o = [0, 0, 0];
      for (let ch = 0; ch < 3; ch++) {
        const a = src.data[i00 + ch] * (1 - tx) + src.data[i10 + ch] * tx;
        const b = src.data[i01 + ch] * (1 - tx) + src.data[i11 + ch] * tx;
        o[ch] = a * (1 - ty) + b * ty;
      }
      return o;
    };

    for (let y = 0; y < S; y++) {
      for (let x = 0; x < S; x++) {
        const dx = x + 0.5 - half, dy = y + 0.5 - half;
        const rho = Math.sqrt(dx * dx + dy * dy);
        const oi = (y * S + x) * 4;
        // smooth ~2px anti-aliased circular edge — no jagged silhouette
        const edge = diskR - rho;
        if (edge <= 0) { od_[oi + 3] = 0; continue; }
        const alpha = Math.min(1, edge / 2);
        const fx = cx + dx * scale, fy = cy + dy * scale;
        let col = sample(fx, fy);
        if (col < 0) col = sample(2 * cx - fx, 2 * cy - fy); // 180° rotation fill
        if (col < 0) col = sample(fx, 2 * cy - fy);          // vertical mirror
        if (col < 0) col = sample(2 * cx - fx, fy);          // horizontal mirror
        if (col < 0) { od_[oi] = ar; od_[oi + 1] = ag; od_[oi + 2] = ab; }
        else { od_[oi] = col[0]; od_[oi + 1] = col[1]; od_[oi + 2] = col[2]; }
        od_[oi + 3] = alpha * 255;
      }
    }
    octx.putImageData(od, 0, 0);

    const tex = new THREE.CanvasTexture(out);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 4;
    earth.material.map = tex;
    earth.material.needsUpdate = true;

    // glow texture: alpha silhouette, blurred, tinted blue
    const gv = document.createElement('canvas');
    gv.width = out.width; gv.height = out.height;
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
  earthGroup.position.set(0, 780, -2400);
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
  earthshine.position.set(0, 780, -2400);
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
export function createWorld(scene) {
  const terrain = buildTerrain();
  scene.add(terrain);
  const sky = buildSky(scene);
  const lights = buildLights(scene);

  return {
    heightAt,
    colliders: [],
    spawn: { x: 0, z: 5 },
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
