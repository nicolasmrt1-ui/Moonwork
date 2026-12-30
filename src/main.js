import * as THREE from 'three';
import './style.css';
import { loadAssets } from './assets.js';
import { createWorld } from './world.js';
import { createPlayer, buildCharacterModel, surfaceBasis } from './player.js';

function fatal(msg) {
  console.error('[Moonwork]', msg);
  const o = document.getElementById('overlay-msg');
  const b = document.getElementById('start-btn');
  if (o) { o.textContent = 'Failed to start: ' + msg; o.classList.add('dead'); }
  if (b) b.style.display = 'none';
}

let assets;
try {
  assets = await loadAssets();
} catch (e) {
  fatal('asset load failed — ' + (e?.message || e));
  throw e;
}

// ---------- renderer / scene ----------
const app = document.getElementById('app');
let renderer;
try {
  renderer = new THREE.WebGLRenderer({ antialias: true });
} catch (e) {
  fatal('WebGL unavailable — ' + e.message);
  throw e;
}
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.setSize(innerWidth, innerHeight);
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFShadowMap;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.05;
app.appendChild(renderer.domElement);

const scene = new THREE.Scene();
scene.background = new THREE.Color(0x000005);
scene.fog = new THREE.FogExp2(0x000005, 0.0009);

const camera = new THREE.PerspectiveCamera(70, innerWidth / innerHeight, 0.1, 9000);
scene.add(camera);

const world = createWorld(scene);
const player = createPlayer(scene, world, world.spawnDir, assets.characters?.[0] || assets.character);

// ---------- DOM ----------
const hud = document.getElementById('hud');
const overlay = document.getElementById('overlay');
const overlayMsg = document.getElementById('overlay-msg');
const startBtn = document.getElementById('start-btn');
const hpfill = document.getElementById('hpfill');
const dmgflash = document.getElementById('dmgflash');
const hint = document.getElementById('hint');
const cdBlinkEl = document.getElementById('cd-blink');
const cdHackEl = document.getElementById('cd-hack');
const abilBlinkEl = document.getElementById('abil-blink');
const abilCamoEl = document.getElementById('abil-camo');
const abilHackEl = document.getElementById('abil-hack');

// ---------- game state ----------
let state = 'menu'; // menu | playing | paused | dead
let camYaw = 0, camPitch = -0.15, camDist = 7.2;
let hp = 100, hpMax = 100;
const keys = new Set();
let hintTimer = 0;
let currentChar = assets.characters?.[0] || assets.character;

// ---------- character skins ----------
const skinEls = [...document.querySelectorAll('#skins .skin')];
const signEls = [...document.querySelectorAll('#signs .sign')];
let skinIndex = 0, signIndex = 0;
function selectSkin(i) {
  skinIndex = i;
  skinEls.forEach((el, j) => el.classList.toggle('sel', j === i));
}
function selectSign(g) {
  signIndex = g;
  signEls.forEach((el, j) => el.classList.toggle('sel', j === g));
  skinEls.forEach((el) => el.classList.toggle('hidden', Number(el.dataset.g) !== g));
  if (Number(skinEls[skinIndex].dataset.g) !== g) selectSkin(g * 4);
}
signEls.forEach((el) => el.addEventListener('click', (e) => { e.stopPropagation(); selectSign(Number(el.dataset.g)); }));
skinEls.forEach((el) => el.addEventListener('click', (e) => { e.stopPropagation(); selectSkin(Number(el.dataset.i)); }));

// ---------- picker portraits — render each skin offscreen ----------
function renderPortraits() {
  const pScene = new THREE.Scene();
  pScene.background = new THREE.Color(0x0b0f1a);
  pScene.add(new THREE.HemisphereLight(0xcfe0ff, 0x14141c, 1.4));
  const key = new THREE.DirectionalLight(0xffffff, 2.4); key.position.set(2, 3, 3); pScene.add(key);
  const rim = new THREE.DirectionalLight(0x66aaff, 1.2); rim.position.set(-2, 2, -2); pScene.add(rim);
  const pc = new THREE.PerspectiveCamera(30, 1, 0.1, 20);
  pc.position.set(0, 1.3, 3.1);
  pc.lookAt(0, 0.85, 0);

  const prevSize = renderer.getSize(new THREE.Vector2());
  renderer.setSize(256, 256, false);
  for (let i = 0; i < assets.characters.length && i < skinEls.length; i++) {
    const skin = assets.characters[i];
    const m = buildCharacterModel(skin);
    // pose in idle so portraits don't show the bind pose
    const clips = skin.animations || [];
    const idle = clips.find((c) => c.name === 'Idle_Loop') || clips[0];
    if (idle) {
      const mx = new THREE.AnimationMixer(m);
      mx.clipAction(idle).play();
      mx.update(0.6);
    }
    pScene.add(m);
    renderer.render(pScene, pc);
    const url = renderer.domElement.toDataURL('image/png');
    const img = skinEls[i].querySelector('img');
    if (img) img.src = url;
    pScene.remove(m);
  }
  renderer.setSize(prevSize.x, prevSize.y, false);
}
renderPortraits();

// ---------- KAEL "RIFT" VOSS — phase blink / optical camo / neural hack ----------
const ABIL = {
  blink: { left: 0, max: 4 },
  camo: { on: false },
  hack:  { left: 0, max: 9 },
};
let fovKick = 0, blinkHide = 0;
const camoShield = new THREE.Mesh(
  new THREE.SphereGeometry(0.95, 18, 12),
  new THREE.MeshBasicMaterial({
    color: 0x55ddff, transparent: true, opacity: 0.10,
    blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.BackSide,
  })
);
camoShield.position.y = 0.9;
player.group.add(camoShield);
camoShield.visible = false;
const camoMats = new Map();
const fxRings = [];

function spawnRing(x, y, z, maxScale, dur, color = 0x55eeff, up = null) {
  const ring = new THREE.Mesh(
    new THREE.RingGeometry(0.35, 0.5, 40),
    new THREE.MeshBasicMaterial({
      color, transparent: true, opacity: 0.85, side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending, depthWrite: false,
    })
  );
  if (up) ring.quaternion.setFromUnitVectors(_ringFwd, up);
  else ring.rotation.x = -Math.PI / 2;
  ring.position.set(x, y, z);
  scene.add(ring);
  fxRings.push({ mesh: ring, t: 0, dur, maxScale });
}
const _ringFwd = new THREE.Vector3(0, 0, 1);

function abilitiesReady() {
  return state === 'playing';
}

function tryBlink() {
  if (!abilitiesReady() || ABIL.blink.left > 0) return;
  ABIL.blink.left = ABIL.blink.max;
  const p = player.state.pos;
  const { up, heading, right } = surfaceBasis(p, camYaw);
  const mx = (keys.has('KeyD') ? 1 : 0) - (keys.has('KeyA') ? 1 : 0);
  const mz = (keys.has('KeyW') ? 1 : 0) - (keys.has('KeyS') ? 1 : 0);
  const dir = new THREE.Vector3()
    .addScaledVector(heading, mz)
    .addScaledVector(right, mx);
  if (dir.lengthSq() < 1e-6) dir.copy(heading);
  dir.normalize();
  // teleport along the tangent, then re-seat on the surface
  p.addScaledVector(dir, 4.5);
  const d = p.clone().normalize();
  const h = world.heightAtDir(d.x, d.y, d.z);
  p.copy(d).multiplyScalar(world.moonRadius + h + player.EYE_HEIGHT);
  player.state.vel.set(0, 0, 0);
  blinkHide = 0.16;
  fovKick = 9;
  const ringPos = p.clone().addScaledVector(up, -(player.EYE_HEIGHT - 0.15));
  spawnRing(ringPos.x, ringPos.y, ringPos.z, 7, 0.45, 0x55eeff, up);
}

function setCamo(on) {
  ABIL.camo.on = on;
  const root = player.group;
  root.traverse((o) => {
    if (!o.isMesh || !o.material) return;
    for (const m of Array.isArray(o.material) ? o.material : [o.material]) {
      if (!m || typeof m.opacity !== 'number') continue;
      if (!camoMats.has(m)) camoMats.set(m, { opacity: m.opacity, transparent: m.transparent, depthWrite: m.depthWrite });
      const orig = camoMats.get(m);
      m.transparent = true;
      m.opacity = on ? Math.min(orig.opacity, 0.3) : orig.opacity;
      m.depthWrite = !on;
    }
  });
  camoShield.visible = on;
}

function tryHack() {
  if (!abilitiesReady() || ABIL.hack.left > 0) return;
  ABIL.hack.left = ABIL.hack.max;
  const p = player.state.pos;
  // neural surge — restores a burst of integrity
  hp = Math.min(hpMax, hp + 15);
  const up = p.clone().normalize();
  const ringPos = p.clone().addScaledVector(up, -(player.EYE_HEIGHT - 0.3));
  spawnRing(ringPos.x, ringPos.y, ringPos.z, 12, 0.7, 0x55eeff, up);
}

// ---------- input ----------
addEventListener('keydown', (e) => {
  if (e.code === 'Space') e.preventDefault();
  keys.add(e.code);
  if (state === 'menu' && /^Digit[1-4]$/.test(e.code)) selectSkin(signIndex * 4 + Number(e.code.slice(-1)) - 1);
  if (e.code === 'KeyR' && state === 'dead') restart();
  if (e.code === 'KeyX' && state === 'playing') player.toggleSuit();
  if (e.code === 'KeyE' && !e.repeat && state === 'playing' && abilitiesReady()) {
    setCamo(!ABIL.camo.on);
  }
  if (abilitiesReady()) {
    if (e.code === 'KeyQ') tryBlink();
    else if (e.code === 'KeyF') tryHack();
    else if (e.code === 'KeyC') setCamo(!ABIL.camo.on);
  }
});
addEventListener('keyup', (e) => keys.delete(e.code));
addEventListener('blur', () => keys.clear());

document.addEventListener('mousemove', (e) => {
  if (state !== 'playing' || document.pointerLockElement !== renderer.domElement) return;
  camYaw -= e.movementX * 0.0022;
  camPitch -= e.movementY * 0.0022;
  camPitch = THREE.MathUtils.clamp(camPitch, -1.15, 1.15);
});

addEventListener('wheel', (e) => {
  if (state !== 'playing') return;
  camDist = THREE.MathUtils.clamp(camDist + e.deltaY * 0.01, 2.8, 14);
}, { passive: true });

document.addEventListener('pointerlockchange', () => {
  if (document.pointerLockElement !== renderer.domElement && state === 'playing') {
    pause();
  }
});

function start() {
  const char = assets.characters?.[skinIndex];
  if (char && char !== currentChar) {
    currentChar = char;
    player.setCharacter(char);
  }
  state = 'playing';
  overlay.classList.add('hidden');
  hud.classList.remove('hidden');
  hintTimer = 12;
  renderer.domElement.requestPointerLock();
}

function pause() {
  state = 'paused';
  overlay.classList.remove('hidden');
  overlayMsg.textContent = 'Paused — click to resume';
  overlayMsg.classList.remove('dead');
  startBtn.textContent = 'RESUME';
}

function die() {
  state = 'dead';
  player.die();
  document.exitPointerLock?.();
  overlay.classList.remove('hidden');
  overlayMsg.textContent = "VITALS CRITICAL — you're dead";
  overlayMsg.classList.add('dead');
  startBtn.textContent = 'RETRY';
}


function restart() {
  setCamo(false);
  ABIL.blink.left = 0;
  ABIL.hack.left = 0;
  player.respawn();
  hp = hpMax;
  state = 'playing';
  overlay.classList.add('hidden');
  hud.classList.remove('hidden');
  renderer.domElement.requestPointerLock();
}

overlay.addEventListener('click', () => {
  if (state === 'menu') start();
  else if (state === 'paused') start();
  else if (state === 'dead') restart();
});
startBtn.addEventListener('click', (e) => {
  e.stopPropagation();
  if (state === 'dead') restart(); else start();
});

// ---------- helpers ----------
const _camTarget = new THREE.Vector3();
const _camPos = new THREE.Vector3();
const _camDir = new THREE.Vector3();
const _fwd = new THREE.Vector3();
const _WORLD_UP = new THREE.Vector3(0, 1, 0);

function updateCamera(dt) {
  const head = player.state.pos;
  const dist = camDist, shoulder = 0.9;
  const { up, heading, right } = surfaceBasis(head, camYaw);
  const cp = Math.cos(camPitch), sp = Math.sin(camPitch);

  // camera forward = heading pitched around the local right axis
  _fwd.copy(heading).multiplyScalar(cp).addScaledVector(up, sp).normalize();
  _camPos.copy(head)
    .addScaledVector(_fwd, -dist)
    .addScaledVector(right, shoulder)
    .addScaledVector(up, 0.4);

  // keep camera above terrain (radial clamp)
  _camDir.copy(_camPos).normalize();
  const camSurf = world.surfaceRadius(_camDir.x, _camDir.y, _camDir.z) + 0.6;
  if (_camPos.length() < camSurf) _camPos.copy(_camDir).multiplyScalar(camSurf);

  // smooth follow
  camera.position.lerp(_camPos, 1 - Math.exp(-14 * dt));
  _camTarget.copy(head).addScaledVector(_fwd, 8);
  camera.up.copy(up);
  camera.lookAt(_camTarget);
}

// menu cinematic: slow orbit around spawn on the sphere
const _menuDir = new THREE.Vector3(), _menuPerp = new THREE.Vector3();
function menuCamera(t) {
  const sd = world.spawnDir;
  _menuPerp.crossVectors(_WORLD_UP, sd).normalize();
  const a = t * 0.08;
  _menuDir.copy(sd).multiplyScalar(Math.cos(a)).addScaledVector(_menuPerp, Math.sin(a)).normalize();
  const surf = world.surfaceRadius(_menuDir.x, _menuDir.y, _menuDir.z);
  camera.position.copy(_menuDir).multiplyScalar(surf + 22);
  const lookDir = sd.clone().multiplyScalar(surf);
  camera.up.copy(sd);
  camera.lookAt(lookDir.x, lookDir.y, lookDir.z);
}

// ---------- survival: fall damage only — open moon, no resources ----------
function updateGameplay(dt) {
  // fall damage — impact > 7 m/s hurts, scaled and capped
  if (player.state.impact > 0) {
    const impact = player.state.impact;
    player.state.impact = 0;
    if (impact > 7) {
      const dmg = Math.min(60, (impact - 7) * 7);
      hp -= dmg;
      dmgflash.style.opacity = Math.min(1, dmg / 50 + 0.3);
    }
  }
  if (hp <= 0) { hp = 0; die(); return; }

  // HUD
  hpfill.style.width = `${(hp / hpMax) * 100}%`;
  hpfill.classList.toggle('low', hp < 30);
  dmgflash.style.opacity = Math.max(0, parseFloat(dmgflash.style.opacity || 0) - dt * 1.6);
  if (hintTimer > 0) {
    hintTimer -= dt;
    if (hintTimer <= 0) hint.style.opacity = 0;
  }
}

// ---------- collision ----------
function resolveCollisions() {
  const p = player.state.pos;
  const PR = 0.45; // player radius

  for (const c of world.colliders) {
    const dx = p.x - c.x, dz = p.z - c.z;
    const rr = c.r + PR;
    const d2 = dx * dx + dz * dz;
    if (d2 < rr * rr && d2 > 1e-6) {
      const d = Math.sqrt(d2), s = rr / d;
      p.x = c.x + dx * s;
      p.z = c.z + dz * s;
    }
  }

  // no dome wall — the base is open-air; R is only the pressurized gameplay zone
}

// ---------- ability cooldowns / effects ----------
function updateAbilities(dt) {
  ABIL.blink.left = Math.max(0, ABIL.blink.left - dt);
  ABIL.hack.left = Math.max(0, ABIL.hack.left - dt);

  // phase blink: hide model briefly + FOV kick
  blinkHide = Math.max(0, blinkHide - dt);
  if (player.model) player.model.visible = blinkHide <= 0;
  fovKick = Math.max(0, fovKick - dt * 30);
  const targetFov = 70 + fovKick;
  if (Math.abs(camera.fov - targetFov) > 0.01) {
    camera.fov = targetFov;
    camera.updateProjectionMatrix();
  }

  // expanding fx rings
  for (let i = fxRings.length - 1; i >= 0; i--) {
    const r = fxRings[i];
    r.t += dt;
    const k = r.t / r.dur;
    if (k >= 1) {
      scene.remove(r.mesh);
      r.mesh.material.dispose();
      fxRings.splice(i, 1);
      continue;
    }
    const s = 1 + k * r.maxScale;
    r.mesh.scale.setScalar(s);
    r.mesh.material.opacity = 0.85 * (1 - k);
  }

  // HUD chips
  cdBlinkEl.style.height = `${(ABIL.blink.left / ABIL.blink.max) * 100}%`;
  cdHackEl.style.height = `${(ABIL.hack.left / ABIL.hack.max) * 100}%`;
  abilBlinkEl.classList.toggle('on-cd', ABIL.blink.left > 0);
  abilHackEl.classList.toggle('on-cd', ABIL.hack.left > 0);
  abilCamoEl.classList.toggle('active', ABIL.camo.on);
}

// ---------- main loop ----------
const clock = new THREE.Clock();
let elapsed = 0;

function tick() {
  requestAnimationFrame(tick);
  const dt = Math.min(clock.getDelta(), 0.05);
  elapsed += dt;
  const t = elapsed;

  if (state === 'menu') {
    menuCamera(t);
    world.update(dt, t, camera.position);
  } else {
    if (state === 'playing') {
      const moveX = (keys.has('KeyD') ? 1 : 0) - (keys.has('KeyA') ? 1 : 0);
      const moveZ = (keys.has('KeyW') ? 1 : 0) - (keys.has('KeyS') ? 1 : 0);
      const spaceHeld = keys.has('Space');
      const sprint = keys.has('ShiftLeft') || keys.has('ShiftRight');
      player.update(dt, camYaw, moveX, moveZ, spaceHeld, sprint);
      resolveCollisions();
      updateCamera(dt);
      updateGameplay(dt);
      updateAbilities(dt);
    } else {
      // paused/dead: still render world, camera static-ish
      updateCamera(dt);
    }
    world.update(dt, t, player.state.pos);
  }

  renderer.render(scene, camera);
}
tick();

// debug hook (dev only)
window.__game = { scene, camera, player, world, renderer, THREE };

addEventListener('resize', () => {
  camera.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(innerWidth, innerHeight);
});
