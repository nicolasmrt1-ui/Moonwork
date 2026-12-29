import * as THREE from 'three';
import './style.css';
import { loadAssets } from './assets.js';
import { createWorld } from './world.js';
import { createPlayer } from './player.js';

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
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.05;
app.appendChild(renderer.domElement);

const scene = new THREE.Scene();
scene.background = new THREE.Color(0x000005);
scene.fog = new THREE.FogExp2(0x000005, 0.0009);

const camera = new THREE.PerspectiveCamera(70, innerWidth / innerHeight, 0.1, 9000);
scene.add(camera);

const world = createWorld(scene, camera, assets);
const player = createPlayer(scene, world.heightAt, world.spawn, assets.characters?.[0] || assets.character);

// ---------- DOM ----------
const hud = document.getElementById('hud');
const overlay = document.getElementById('overlay');
const overlayMsg = document.getElementById('overlay-msg');
const startBtn = document.getElementById('start-btn');
const o2fill = document.getElementById('o2fill');
const fuelfill = document.getElementById('fuelfill');
const suitname = document.getElementById('suitname');
const hpfill = document.getElementById('hpfill');
const dmgflash = document.getElementById('dmgflash');
const promptEl = document.getElementById('prompt');
const suitpanel = document.getElementById('suitpanel');
const skillpanel = document.getElementById('skillpanel');
const skillnodes = document.getElementById('skillnodes');
const crystalsEl = document.getElementById('crystals');
const vignette = document.getElementById('vignette');
const hint = document.getElementById('hint');
const jetpackEl = document.getElementById('jetpack');
const cdBlinkEl = document.getElementById('cd-blink');
const cdHackEl = document.getElementById('cd-hack');
const abilBlinkEl = document.getElementById('abil-blink');
const abilCamoEl = document.getElementById('abil-camo');
const abilHackEl = document.getElementById('abil-hack');

// ---------- game state ----------
let state = 'menu'; // menu | playing | paused | dead
let camYaw = 0, camPitch = -0.15;
let crystals = 0;
let o2 = 100;
const keys = new Set();
let hintTimer = 0;

let o2Max = 100;
let hp = 100, hpMax = 100;
const O2_DRAIN = 100 / 160;      // ~160s of air
const O2_DRAIN_SPRINT = O2_DRAIN * 2.4;
const O2_REGEN_STATION = 30;
const FUEL_DRAIN = 28;          // per second while thrusting (× suit.fuelMult)
const FUEL_CANISTER = 40;
const FUEL_STATION_REGEN = 22;

const SUITS = [
  { name: 'SCOUT MK-I', color: 0x66ccff, speed: 1.0,  fuelMax: 100, fuelMult: 1.0,  o2Mult: 1.0,  jump: 1.0  },
  { name: 'HAULER-9',   color: 0xff9944, speed: 0.8,  fuelMax: 160, fuelMult: 0.7,  o2Mult: 0.8,  jump: 0.9  },
  { name: 'DARTER-X',   color: 0xff5577, speed: 1.18, fuelMax: 70,  fuelMult: 1.35, o2Mult: 1.25, jump: 1.1  },
];
let suit = null;
let fuel = 100, fuelMax = 100;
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
let suitMenuOpen = false;
let skillMenuOpen = false;
let autoSuitPrompted = false;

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

function spawnRing(x, y, z, maxScale, dur, color = 0x55eeff) {
  const ring = new THREE.Mesh(
    new THREE.RingGeometry(0.35, 0.5, 40),
    new THREE.MeshBasicMaterial({
      color, transparent: true, opacity: 0.85, side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending, depthWrite: false,
    })
  );
  ring.rotation.x = -Math.PI / 2;
  ring.position.set(x, y, z);
  scene.add(ring);
  fxRings.push({ mesh: ring, t: 0, dur, maxScale });
}

function abilitiesReady() {
  return state === 'playing' && !suitMenuOpen && !skillMenuOpen;
}

function tryBlink() {
  if (!abilitiesReady() || ABIL.blink.left > 0) return;
  ABIL.blink.left = ABIL.blink.max;
  const p = player.state.pos;
  const mx = (keys.has('KeyD') ? 1 : 0) - (keys.has('KeyA') ? 1 : 0);
  const mz = (keys.has('KeyW') ? 1 : 0) - (keys.has('KeyS') ? 1 : 0);
  let dx, dz;
  if (mx || mz) {
    const sin = Math.sin(camYaw), cos = Math.cos(camYaw);
    dx = -sin * mz + cos * mx;
    dz = -cos * mz - sin * mx;
  } else {
    dx = -Math.sin(camYaw); dz = -cos(camYaw);
  }
  const len = Math.hypot(dx, dz) || 1;
  const dist = 4.5;
  p.x += (dx / len) * dist;
  p.z += (dz / len) * dist;
  p.y = world.heightAt(p.x, p.z) + player.EYE_HEIGHT;
  player.state.vel.set(0, 0, 0);
  blinkHide = 0.16;
  fovKick = 9;
  spawnRing(p.x, world.heightAt(p.x, p.z) + 0.15, p.z, 7, 0.45);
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
  // overclock nearby station electronics
  for (const s of world.stations) {
    if (Math.hypot(p.x - s.pos.x, p.z - s.pos.z) < 15) {
      o2 = Math.min(o2Max, o2 + 25);
      fuel = Math.min(fuelMax, fuel + 25);
      hp = Math.min(hpMax, hp + 10);
    }
  }
  // decrypt nearby pickups
  for (const pk of world.pickups) {
    if (!pk.active && Math.hypot(p.x - pk.mesh.position.x, p.z - pk.mesh.position.z) < 20) {
      pk.active = true;
      pk.mesh.visible = true;
      pk.baseY = world.heightAt(pk.mesh.position.x, pk.mesh.position.z) + 1.1;
    }
  }
  spawnRing(p.x, p.y - player.EYE_HEIGHT + 0.3, p.z, 12, 0.7);
}

// ---------- skill tree ----------
const SKILLS = [
  { id: 'o2a', name: 'O₂ Tank+',        desc: '+25 max O₂',              cost: 3, req: null,  branch: 'O₂'   },
  { id: 'o2b', name: 'Scrubber Mk-II',  desc: '−15% O₂ drain',           cost: 5, req: 'o2a', branch: 'O₂'   },
  { id: 'o2c', name: 'Life Support+',   desc: '+50 max O₂',              cost: 8, req: 'o2b', branch: 'O₂'   },
  { id: 'fa',  name: 'Fuel Cell+',      desc: '+30 max fuel',            cost: 3, req: null,  branch: 'FUEL' },
  { id: 'fb',  name: 'Thruster Tuning', desc: '−15% fuel drain',        cost: 5, req: 'fa',  branch: 'FUEL' },
  { id: 'fc',  name: 'Fuel Reserve+',   desc: '+50 max fuel',            cost: 8, req: 'fb',  branch: 'FUEL' },
  { id: 'sa',  name: 'Light Boots',     desc: '+8% move speed',          cost: 3, req: null,  branch: 'MOVE' },
  { id: 'sb',  name: 'Servo Legs',      desc: '+10% jump height',        cost: 5, req: 'sa',  branch: 'MOVE' },
  { id: 'sc',  name: 'Sprint Servos',   desc: '+10% sprint speed',       cost: 8, req: 'sb',  branch: 'MOVE' },
];
const ownedSkills = new Set();
let o2DrainMult = 1, fuelDrainMult = 1;
let speedSkillMult = 1, jumpSkillMult = 1, sprintSkillMult = 1, fuelMaxBonus = 0;

function recomputeFuelMax() {
  fuelMax = (suit ? suit.fuelMax : 100) + fuelMaxBonus;
  fuel = Math.min(fuel, fuelMax);
}

function syncSkillMults() {
  player.setSkillMults(speedSkillMult, jumpSkillMult, sprintSkillMult);
}

function applySkill(id) {
  switch (id) {
    case 'o2a': o2Max += 25; o2 = Math.min(o2Max, o2 + 25); break;
    case 'o2b': o2DrainMult *= 0.85; break;
    case 'o2c': o2Max += 50; o2 = o2Max; break;
    case 'fa':  fuelMaxBonus += 30; recomputeFuelMax(); fuel = Math.min(fuelMax, fuel + 30); break;
    case 'fb':  fuelDrainMult *= 0.85; break;
    case 'fc':  fuelMaxBonus += 50; recomputeFuelMax(); fuel = Math.min(fuelMax, fuel + 50); break;
    case 'sa':  speedSkillMult *= 1.08; break;
    case 'sb':  jumpSkillMult *= 1.10; break;
    case 'sc':  sprintSkillMult *= 1.10; break;
  }
  if (['sa', 'sb', 'sc'].includes(id)) syncSkillMults();
}

function renderSkillPanel() {
  const isOwned = (s) => ownedSkills.has(s.id);
  const isUnlocked = (s) => !s.req || ownedSkills.has(s.req);
  skillnodes.innerHTML = SKILLS.map((s, i) => {
    const owned = isOwned(s), unlocked = isUnlocked(s), afford = unlocked && !owned && crystals >= s.cost;
    const cls = owned ? 'owned' : !unlocked ? 'locked' : afford ? 'avail' : 'locked-cost';
    return `<div class="skill ${cls}" data-i="${i}">
      <span class="key">${i + 1}</span>
      <div><b>${s.branch} · ${s.name}</b><small>${s.desc}</small>
      <small class="cost">${owned ? 'OWNED' : s.cost + ' ◆'}</small></div>
    </div>`;
  }).join('');
}

function tryBuySkill(i) {
  const s = SKILLS[i];
  if (!s || ownedSkills.has(s.id)) return;
  if (s.req && !ownedSkills.has(s.req)) return;
  if (crystals < s.cost) return;
  crystals -= s.cost;
  crystalsEl.textContent = `◆ ${crystals}`;
  ownedSkills.add(s.id);
  applySkill(s.id);
  renderSkillPanel();
}

function openSkillMenu() {
  skillMenuOpen = true;
  renderSkillPanel();
  skillpanel.classList.remove('hidden');
}

function closeSkillMenu() {
  skillMenuOpen = false;
  skillpanel.classList.add('hidden');
}

// ---------- input ----------
addEventListener('keydown', (e) => {
  if (e.code === 'Space') e.preventDefault();
  keys.add(e.code);
  if (state === 'menu' && /^Digit[1-4]$/.test(e.code)) selectSkin(signIndex * 4 + Number(e.code.slice(-1)) - 1);
  if (e.code === 'KeyR' && state === 'dead') restart();
  if (suitMenuOpen && ['Digit1', 'Digit2', 'Digit3'].includes(e.code)) {
    chooseSuit(Number(e.code.slice(-1)) - 1);
  }
  if (skillMenuOpen && /^Digit[1-9]$/.test(e.code)) {
    tryBuySkill(Number(e.code.slice(-1)) - 1);
  }
  if (e.code === 'KeyE' && !e.repeat && state === 'playing') {
    if (suitMenuOpen) closeSuitMenu();
    else if (skillMenuOpen) closeSkillMenu();
    else if (!suit && nearAirlock()) { autoSuitPrompted = true; openSuitMenu(); }
    else if (nearConsole()) openSkillMenu();
    else if (abilitiesReady()) setCamo(!ABIL.camo.on);
  }
  if (e.code === 'Escape') {
    if (suitMenuOpen) closeSuitMenu();
    if (skillMenuOpen) closeSkillMenu();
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

function die(reason = 'air') {
  state = 'dead';
  player.die();
  document.exitPointerLock?.();
  overlay.classList.remove('hidden');
  overlayMsg.textContent = reason === 'health' ? "VITALS CRITICAL — you're dead" : "AIR DEPLETED — you're dead";
  overlayMsg.classList.add('dead');
  startBtn.textContent = 'RETRY';
}

// ---------- airlock / suit selection ----------
function nearAirlock() {
  const p = player.state.pos, h = world.habitat;
  const inside = Math.hypot(p.x - h.cx, p.z - h.cz) < h.R - 0.5;
  const dDoor = Math.hypot(p.x - h.cx, p.z - (h.cz - h.R + 0.6));
  return inside && dDoor < 5.5;
}

function nearConsole() {
  const p = player.state.pos, h = world.habitat;
  const inside = Math.hypot(p.x - h.cx, p.z - h.cz) < h.R - 0.5;
  return inside && Math.hypot(p.x - (-6.5), p.z - (-4)) < 3.2;
}

function nearRefuel() {
  const p = player.state.pos, r = world.refuel;
  return Math.hypot(p.x - r.x, p.z - r.z) < r.r;
}

function openSuitMenu() {
  suitMenuOpen = true;
  suitpanel.classList.remove('hidden');
}

function closeSuitMenu() {
  suitMenuOpen = false;
  suitpanel.classList.add('hidden');
}

function chooseSuit(i) {
  suit = SUITS[i];
  recomputeFuelMax();
  fuel = fuelMax;
  player.applySuit(suit);
  world.setDoorUnlocked(true);
  closeSuitMenu();
  suitname.textContent = 'SUIT: ' + suit.name;
}
document.querySelectorAll('#suitpanel .suit').forEach((el) =>
  el.addEventListener('click', (e) => { e.stopPropagation(); chooseSuit(Number(el.dataset.i)); })
);

function restart() {
  setCamo(false);
  ABIL.blink.left = 0;
  ABIL.hack.left = 0;
  player.respawn();
  o2 = o2Max;
  hp = hpMax;
  fuel = fuelMax;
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
const _fwd = new THREE.Vector3();

function updateCamera(dt) {
  const head = player.state.pos;
  const dist = 7.2, shoulder = 0.9;

  // camera offset from yaw/pitch
  const cp = Math.cos(camPitch), sp = Math.sin(camPitch);
  _fwd.set(-Math.sin(camYaw) * cp, sp, -Math.cos(camYaw) * cp).normalize();
  _camPos.copy(head)
    .addScaledVector(_fwd, -dist)
    .add(new THREE.Vector3(Math.cos(camYaw) * shoulder, 0.4, -Math.sin(camYaw) * shoulder));

  // keep camera above terrain
  const minY = world.heightAt(_camPos.x, _camPos.z) + 0.6;
  if (_camPos.y < minY) _camPos.y = minY;

  // smooth follow
  camera.position.lerp(_camPos, 1 - Math.exp(-14 * dt));
  _camTarget.copy(head).addScaledVector(_fwd, 8);
  camera.lookAt(_camTarget);
}

// menu cinematic: slow orbit around spawn
function menuCamera(t) {
  const r = 60;
  camera.position.set(Math.cos(t * 0.08) * r, world.heightAt(Math.cos(t * 0.08) * r, Math.sin(t * 0.08) * r) + 18, Math.sin(t * 0.08) * r);
  camera.lookAt(0, world.heightAt(0, 0) + 2, 0);
}

// ---------- pickups / stations interaction ----------
function updateGameplay(dt, t) {
  const p = player.state.pos;

  // oxygen drain / regen
  const sprinting = keys.has('ShiftLeft') || keys.has('ShiftRight');
  const moving = keys.has('KeyW') || keys.has('KeyA') || keys.has('KeyS') || keys.has('KeyD');
  // dome interior is pressurized — no O2 drain inside
  const h = world.habitat;
  const insideDome = Math.hypot(p.x - h.cx, p.z - h.cz) < h.R - 0.5;
  if (!insideDome) {
    o2 -= (sprinting && moving ? O2_DRAIN_SPRINT : O2_DRAIN) * (suit ? suit.o2Mult : 1) * o2DrainMult * dt;
  }
  if (player.state.jetpack) fuel = Math.max(0, fuel - FUEL_DRAIN * (suit ? suit.fuelMult : 1) * fuelDrainMult * dt);

  // auto-open the suit menu the first time the player reaches the airlock
  if (!suit && !autoSuitPrompted && !suitMenuOpen && nearAirlock()) {
    autoSuitPrompted = true;
    openSuitMenu();
  }

  // stations refill
  for (const s of world.stations) {
    const d = Math.hypot(p.x - s.pos.x, p.z - s.pos.z);
    if (d < 9) {
      o2 = Math.min(o2Max, o2 + O2_REGEN_STATION * dt);
      fuel = Math.min(fuelMax, fuel + FUEL_STATION_REGEN * dt);
      hp = Math.min(hpMax, hp + 2 * dt);
    }
  }

  // fuel station just outside the airlock refills the tank
  if (nearRefuel() && fuel < fuelMax) {
    fuel = Math.min(fuelMax, fuel + 35 * dt);
  }

  // med bay inside the dome regenerates HP
  const mb = world.habitat.medbay;
  if (mb && hp < hpMax && Math.hypot(p.x - mb.x, p.z - mb.z) < mb.r) {
    hp = Math.min(hpMax, hp + 12 * dt);
  }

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
  if (hp <= 0) { hp = 0; die('health'); return; }
  if (o2 <= 0) { o2 = 0; die(); return; }

  // pickups
  for (const pk of world.pickups) {
    if (!pk.active) {
      pk.timer -= dt;
      if (pk.timer <= 0) {
        pk.active = true;
        pk.mesh.visible = true;
        pk.baseY = world.heightAt(pk.mesh.position.x, pk.mesh.position.z) + 1.1;
      }
      continue;
    }
    const dx = p.x - pk.mesh.position.x;
    const dy = (p.y - EYE) - pk.mesh.position.y;
    const dz = p.z - pk.mesh.position.z;
    if (dx * dx + dz * dz < 2.6 && Math.abs(dy) < 2.2) {
      pk.active = false;
      pk.mesh.visible = false;
      pk.timer = pk.kind === 'o2' ? 25 : pk.kind === 'medkit' ? 30 : 20;
      if (pk.kind === 'o2') {
        o2 = Math.min(o2Max, o2 + 40);
      } else if (pk.kind === 'fuel') {
        fuel = Math.min(fuelMax, fuel + FUEL_CANISTER);
      } else if (pk.kind === 'medkit') {
        hp = Math.min(hpMax, hp + 35);
      } else {
        crystals++;
        crystalsEl.textContent = `◆ ${crystals}`;
      }
    }
  }

  // HUD
  o2fill.style.width = `${(o2 / o2Max) * 100}%`;
  o2fill.classList.toggle('low', o2 < 25);
  fuelfill.style.width = `${(fuel / fuelMax) * 100}%`;
  fuelfill.classList.toggle('low', fuel < fuelMax * 0.25);
  hpfill.style.width = `${(hp / hpMax) * 100}%`;
  hpfill.classList.toggle('low', hp < 30);
  dmgflash.style.opacity = Math.max(0, parseFloat(dmgflash.style.opacity || 0) - dt * 1.6);
  vignette.style.opacity = o2 < 25 ? (1 - o2 / 25) * 0.9 : 0;
  jetpackEl.style.opacity = player.state.jetpack ? 1 : 0;
  const showPrompt = state === 'playing' && !suitMenuOpen && !skillMenuOpen;
  const refueling = nearRefuel() && fuel < fuelMax;
  promptEl.classList.toggle('show', showPrompt && ((!suit && nearAirlock()) || nearConsole() || refueling));
  if (refueling) promptEl.textContent = '⛽ Refueling…';
  else if (!suit && nearAirlock()) promptEl.textContent = 'Press E — choose suit at airlock';
  else if (nearConsole()) promptEl.textContent = `Press E — skill tree (${crystals} ◆)`;
  if (hintTimer > 0) {
    hintTimer -= dt;
    if (hintTimer <= 0) hint.style.opacity = 0;
  }
}

const EYE = player.EYE_HEIGHT;

// ---------- collision: circle colliders + dome wall ----------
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

  // dome wall: keep player on whichever side they're on, except through the door
  const h = world.habitat;
  const dx = p.x - h.cx, dz = p.z - h.cz;
  const d = Math.hypot(dx, dz);
  const inner = h.R - 0.8, outer = h.R + 0.8;
  if (d > inner && d < outer + 0.4 && d > 1e-4) {
    // door direction from center is (0,-1); angle between position and door dir
    const cosA = -dz / d;
    const inDoor = world.isDoorUnlocked() && cosA > Math.cos(h.doorHalf + 0.08);
    if (!inDoor) {
      const target = d < h.R ? inner : outer;
      const s = target / d;
      p.x = h.cx + dx * s;
      p.z = h.cz + dz * s;
    }
  }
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
    if (state === 'playing' && !suitMenuOpen && !skillMenuOpen) {
      const moveX = (keys.has('KeyD') ? 1 : 0) - (keys.has('KeyA') ? 1 : 0);
      const moveZ = (keys.has('KeyW') ? 1 : 0) - (keys.has('KeyS') ? 1 : 0);
      const spaceHeld = keys.has('Space');
      const sprint = keys.has('ShiftLeft') || keys.has('ShiftRight');
      // no jetpack inside the dome — suit isn't equipped indoors
      const h = world.habitat;
      const pp = player.state.pos;
      const insideDome = Math.hypot(pp.x - h.cx, pp.z - h.cz) < h.R - 0.5;
      player.update(dt, camYaw, moveX, moveZ, spaceHeld, sprint, fuel > 0 && !insideDome);
      resolveCollisions();
      updateCamera(dt);
      updateGameplay(dt, t);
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

addEventListener('resize', () => {
  camera.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(innerWidth, innerHeight);
});
