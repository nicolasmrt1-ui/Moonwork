import * as THREE from 'three';
import { clone as skeletonClone } from 'three/addons/utils/SkeletonUtils.js';

const GRAVITY = -7.5;          // moon-ish gravity (arcade feel)
const JUMP_VEL = 4.2;
const JUMP_COOLDOWN = 0.28;
const WALK_SPEED = 7;
const SPRINT_MULT = 1.8;
const JETPACK_THRUST = 24;
const JETPACK_MAX_VY = 6.5;
const EYE_HEIGHT = 1.55;
const BOUND_RADIUS = 1050;

// fuzzy clip-name patterns — works across KayKit & Quaternius naming
const ANIM_PATTERNS = {
  idle:  ['idle'],
  walk:  ['walk'],
  run:   ['run'],
  air:   ['jump', 'fly', 'air', 'fall'],
  death: ['death', 'die'],
};

function buildJetpack() {
  const g = new THREE.Group();
  const bodyMat = new THREE.MeshStandardMaterial({ color: 0x8899aa, roughness: 0.4, metalness: 0.8 });
  const flameMat = new THREE.MeshBasicMaterial({
    color: 0xff8833, transparent: true, opacity: 0.9,
    blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide,
  });
  const flames = [];
  for (const sx of [-0.14, 0.14]) {
    const nozzle = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.08, 0.22, 8), bodyMat);
    nozzle.position.set(sx, 0, 0);
    const flame = new THREE.Mesh(new THREE.ConeGeometry(0.075, 0.65, 8), flameMat);
    flame.rotation.x = Math.PI;           // point downward
    flame.position.set(sx, -0.42, 0);
    g.add(nozzle, flame);
    flames.push(flame);
  }
  const glow = new THREE.Mesh(
    new THREE.SphereGeometry(0.22, 10, 8),
    new THREE.MeshBasicMaterial({ color: 0xff6622, transparent: true, opacity: 0.35, blending: THREE.AdditiveBlending, depthWrite: false })
  );
  glow.position.y = -0.15;
  g.add(glow);
  g.visible = false;
  return { group: g, flames, glow, bodyMat };
}

export function createPlayer(scene, heightAt, spawn = { x: 0, z: 0 }, character = null) {
  const group = new THREE.Group();
  scene.add(group);

  // ---- rigged character model (GLB/FBX) — swappable skins ----
  let model = null, mixer = null, actions = {};
  const resolved = {};
  let currentAnim = null;

  function setCharacter(char) {
    if (model) { group.remove(model); model.traverse((o) => { o.geometry?.dispose?.(); }); }
    model = null; mixer = null; actions = {};
    for (const k of Object.keys(resolved)) delete resolved[k];
    currentAnim = null;
    if (!char || !char.scene) return;

    model = skeletonClone(char.scene);
    // normalize: ~1.7m tall, feet at y=0, centered
    const box = new THREE.Box3().setFromObject(model);
    const h = box.max.y - box.min.y || 1;
    const s = 1.7 / h;
    model.scale.setScalar(s);
    model.position.sub(new THREE.Vector3(
      (box.min.x + box.max.x) / 2 * s,
      box.min.y * s,
      (box.min.z + box.max.z) / 2 * s
    ));
    model.traverse((o) => { if (o.isMesh) { o.castShadow = true; o.frustumCulled = false; } });

    // Kael "Rift" Voss reskin — only for the fallback robot, real skins keep their look
    if (char.kael) {
      const kaelMats = new Set();
      model.traverse((o) => {
        if (!o.isMesh || !o.material) return;
        for (const mt of Array.isArray(o.material) ? o.material : [o.material]) {
          if (!mt || kaelMats.has(mt)) continue;
          kaelMats.add(mt);
          if (mt.color) mt.color.multiplyScalar(0.3);
          if (mt.emissive && mt.emissive.setHex) mt.emissive.setHex(0x0a1e3d);
        }
      });
      const neonMat = new THREE.MeshStandardMaterial({
        color: 0x66eeff, emissive: 0x33ccff, emissiveIntensity: 3.2,
      });
      const visor = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.05, 0.02), neonMat);
      visor.position.set(0, 1.52, 0.18);
      const chestCore = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.18, 0.02), neonMat);
      chestCore.position.set(0, 1.12, 0.19);
      model.add(visor, chestCore);
    }
    group.add(model);

    mixer = new THREE.AnimationMixer(model);
    for (const clip of char.animations || []) {
      actions[clip.name] = mixer.clipAction(clip);
    }
    // resolve state names to whatever clips this rig actually has
    for (const [key, pats] of Object.entries(ANIM_PATTERNS)) {
      for (const p of pats) {
        const clip = (char.animations || []).find((c) => c.name.toLowerCase().includes(p));
        if (clip) { resolved[key] = clip.name; break; }
      }
    }
    for (const name of Object.values(resolved)) {
      const a = actions[name];
      if (a) a.setLoop(THREE.LoopRepeat);
    }
    playAnim(resolved.idle);
  }
  setCharacter(character);

  // jetpack rig (attached to group, behind character)
  const jet = buildJetpack();
  jet.group.position.set(0, 0.9, -0.3);
  group.add(jet.group);

  // suit shoulder pads (revealed when a suit is chosen)
  const suitPads = new THREE.Group();
  const padMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.4, metalness: 0.5 });
  for (const sx of [-1, 1]) {
    const pad = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.14, 0.3), padMat.clone());
    pad.position.set(sx * 0.36, 1.5, 0);
    pad.castShadow = true;
    suitPads.add(pad);
  }
  suitPads.visible = false;
  group.add(suitPads);

  let suit = null;
  const skillMult = { speed: 1, jump: 1, sprint: 1 };
  function setSkillMults(speed, jump, sprint) {
    skillMult.speed = speed; skillMult.jump = jump; skillMult.sprint = sprint;
  }
  const origColors = new Map();
  function applySuit(s) {
    suit = s;
    suitPads.visible = true;
    const sc = new THREE.Color(s.color);
    for (const p of suitPads.children) p.material.color.copy(sc);
    jet.bodyMat.color.copy(sc).multiplyScalar(0.7);
    if (model) {
      model.traverse((o) => {
        if (o.isMesh && o.material && o.material.color) {
          if (!origColors.has(o.material)) origColors.set(o.material, o.material.color.clone());
          o.material.color.copy(origColors.get(o.material)).lerp(sc, 0.4);
        }
      });
    }
  }

  const state = {
    pos: new THREE.Vector3(spawn.x, heightAt(spawn.x, spawn.z) + EYE_HEIGHT, spawn.z),
    vel: new THREE.Vector3(),
    grounded: true,
    dead: false,
    jetpack: false,
    impact: 0,   // landing impact speed, consumed by main each frame
  };
  let lastJump = -1;

  function playAnim(name, fade = 0.18) {
    const next = actions[name];
    if (!next || currentAnim === next) return;
    next.reset();
    if (currentAnim) next.crossFadeFrom(currentAnim, fade, false);
    next.play();
    currentAnim = next;
  }

  function die() {
    state.dead = true;
    state.jetpack = false;
    jet.group.visible = false;
    if (actions[resolved.death]) {
      const d = actions[resolved.death];
      d.reset().setLoop(THREE.LoopOnce).play();
      currentAnim = d;
    }
  }

  function respawn() {
    state.pos.set(spawn.x, heightAt(spawn.x, spawn.z) + EYE_HEIGHT + 1, spawn.z);
    state.vel.set(0, 0, 0);
    state.dead = false;
    state.jetpack = false;
    if (actions[resolved.idle]) playAnim(resolved.idle);
    if (currentAnim) { currentAnim.time = 0; }
  }

  // camYaw: camera yaw; moveX/moveZ: -1..1; spaceHeld: jump/jetpack; sprint; jetpackFuel: can thrust
  function update(dt, camYaw, moveX, moveZ, spaceHeld, sprint, jetpackFuel = true) {
    if (mixer) mixer.update(dt);

    if (state.dead) {
      group.position.copy(state.pos);
      group.position.y -= EYE_HEIGHT;
      return;
    }

    const sin = Math.sin(camYaw), cos = Math.cos(camYaw);
    let dx = 0, dz = 0;
    if (moveX !== 0 || moveZ !== 0) {
      dx = -sin * moveZ + cos * moveX;
      dz = -cos * moveZ - sin * moveX;
      const len = Math.hypot(dx, dz) || 1;
      dx /= len; dz /= len;
    }

    const speed = WALK_SPEED * (suit ? suit.speed : 1) * skillMult.speed * (sprint ? SPRINT_MULT * skillMult.sprint : 1);
    const tx = dx * speed, tz = dz * speed;
    const k = 1 - Math.exp(-10 * dt);
    state.vel.x += (tx - state.vel.x) * k;
    state.vel.z += (tz - state.vel.z) * k;

    // jump (on press, ground only) + jetpack (hold space in air)
    state.jetpack = false;
    state.vel.y += GRAVITY * dt;
    if (spaceHeld) {
      if (state.grounded) {
        if (elapsedSince(lastJump) > JUMP_COOLDOWN) {
          state.vel.y = JUMP_VEL * (suit ? suit.jump : 1) * skillMult.jump;
          state.grounded = false;
          lastJump = performance.now() / 1000;
        }
      } else if (jetpackFuel) {
        state.vel.y += JETPACK_THRUST * dt;
        if (state.vel.y > JETPACK_MAX_VY) state.vel.y = JETPACK_MAX_VY;
        // slight horizontal boost along input
        if (dx !== 0 || dz !== 0) {
          state.vel.x += dx * 6 * dt;
          state.vel.z += dz * 6 * dt;
        }
        state.jetpack = true;
      }
    }

    state.pos.x += state.vel.x * dt;
    state.pos.z += state.vel.z * dt;
    state.pos.y += state.vel.y * dt;

    const r = Math.hypot(state.pos.x, state.pos.z);
    if (r > BOUND_RADIUS) {
      const s = BOUND_RADIUS / r;
      state.pos.x *= s; state.pos.z *= s;
      state.vel.x *= -0.3; state.vel.z *= -0.3;
    }

    const groundY = heightAt(state.pos.x, state.pos.z) + EYE_HEIGHT;
    if (state.pos.y <= groundY) {
      if (state.vel.y < -6) state.impact = Math.max(state.impact, -state.vel.y);
      state.pos.y = groundY;
      state.vel.y = 0;
      state.grounded = true;
    } else {
      state.grounded = state.pos.y - groundY < 0.05;
    }

    // face movement direction
    const hSpeed = Math.hypot(state.vel.x, state.vel.z);
    if (hSpeed > 0.5) {
      const targetYaw = Math.atan2(state.vel.x, state.vel.z);
      let d = targetYaw - group.rotation.y;
      while (d > Math.PI) d -= Math.PI * 2;
      while (d < -Math.PI) d += Math.PI * 2;
      group.rotation.y += d * Math.min(1, 12 * dt);
    }

    // ---- animation state ----
    if (state.jetpack || !state.grounded) playAnim(resolved.air);
    else if (hSpeed > 5.5) playAnim(resolved.run);
    else if (hSpeed > 0.5) playAnim(resolved.walk);
    else playAnim(resolved.idle);

    // jetpack flames flicker
    jet.group.visible = state.jetpack;
    if (state.jetpack) {
      const f = 0.7 + Math.random() * 0.7;
      for (const fl of jet.flames) fl.scale.set(1, f, 1);
      jet.glow.material.opacity = 0.25 + Math.random() * 0.2;
    }

    group.position.copy(state.pos);
    group.position.y -= EYE_HEIGHT;
  }

  function elapsedSince(t) { return t < 0 ? 999 : performance.now() / 1000 - t; }

  return { group, state, update, respawn, die, applySuit, setSkillMults, setCharacter, EYE_HEIGHT, get model() { return model; } };
}
