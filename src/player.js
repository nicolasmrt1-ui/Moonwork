import * as THREE from 'three';
import { clone as skeletonClone } from 'three/addons/utils/SkeletonUtils.js';

// 1 world unit = 1 meter. Real lunar gravity is 1.62 m/s^2 — jumps are
// properly floaty and falls are gentle, just like the Apollo footage.
const GRAVITY = -1.62;
const JUMP_VEL = 3.0;          // ~2.8 m apex at lunar g
const JUMP_COOLDOWN = 0.28;
const WALK_SPEED = 4.5;        // brisk jog in m/s; sprint x1.8 ≈ 8.1
const SPRINT_MULT = 1.8;
const EYE_HEIGHT = 1.62;       // eye line of a 1.80 m male
const MAX_SLOPE = Math.tan(THREE.MathUtils.degToRad(52)); // steepest walkable grade
const STEP_UP = 0.55;     // max ledge rise the walker can step onto
const SNAP_DOWN = 0.9;    // max drop snapped to before going airborne
const SUBSTEP_DIST = 0.45; // max units per collision substep

// ---- spherical surface frame ----
// the moon is a globe centered on the origin; "up" is the radial direction.
// camYaw rotates the heading around local up, with yaw=0 facing world -Z
// projected onto the tangent plane (matches the old flat-world camera).
const _bUp = new THREE.Vector3(), _bF0 = new THREE.Vector3(), _bHead = new THREE.Vector3();
const _bRight = new THREE.Vector3(), _bRef = new THREE.Vector3();
export function surfaceBasis(pos, camYaw) {
  const up = _bUp.copy(pos).normalize();
  // yaw-0 forward: world -Z projected onto the tangent plane
  _bRef.set(0, 0, -1).addScaledVector(up, up.z); // ref - up*(ref·up), ref·up=-up.z
  if (_bRef.lengthSq() < 1e-6) _bRef.set(1, 0, 0).addScaledVector(up, -up.x);
  const f0 = _bF0.copy(_bRef).normalize();
  const cy = Math.cos(camYaw), sy = Math.sin(camYaw);
  // heading = f0*cos + (up×f0)*sin  (rotation about up)
  _bHead.crossVectors(up, f0).multiplyScalar(sy).addScaledVector(f0, cy).normalize();
  _bRight.crossVectors(_bHead, up).normalize();
  return { up, heading: _bHead, right: _bRight };
}

// clip names in the Universal Animation Library are exact ('Idle_Loop',
// 'Sprint_Loop', 'Jump_Loop', 'Death01') — prefer exact match, substring fallback
const ANIM_PATTERNS = {
  idle:  ['idle_loop', 'idle'],
  walk:  ['walk_loop', 'walk'],
  run:   ['sprint_loop', 'jog_fwd_loop', 'run'],
  air:   ['jump_loop', 'fall', 'fly', 'air'],
  death: ['death01', 'death', 'die'],
};

function resolveClip(char, key) {
  const clips = char.animations || [];
  for (const p of ANIM_PATTERNS[key]) {
    const exact = clips.find((c) => c.name.toLowerCase() === p);
    if (exact) return exact.name;
  }
  for (const p of ANIM_PATTERNS[key]) {
    const sub = clips.find((c) => c.name.toLowerCase().includes(p));
    if (sub) return sub.name;
  }
  return null;
}

// clone + normalize a skin's body, attach hairstyle meshes to the Head bone
export function buildCharacterModel(char) {
  const model = skeletonClone(char.scene);
  // normalize: 1.80 m tall, feet at y=0, centered
  model.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(model);
  const h = box.max.y - box.min.y || 1;
  const s = 1.8 / h;
  model.scale.setScalar(s);
  model.position.sub(new THREE.Vector3(
    (box.min.x + box.max.x) / 2 * s,
    box.min.y * s,
    (box.min.z + box.max.z) / 2 * s
  ));
  model.traverse((o) => { if (o.isMesh) { o.castShadow = true; o.frustumCulled = false; } });

  // hairstyles: rigid meshes in model space — pin them to the Head bone so they
  // follow head animation; bone.attach preserves their authored world position
  if (char.hairs?.length) {
    let headBone = null;
    model.traverse((o) => { if (!headBone && o.isBone && /head/i.test(o.name)) headBone = o; });
    for (const hairScene of char.hairs) {
      const hair = skeletonClone(hairScene);
      hair.traverse((o) => {
        if (!o.isMesh) return;
        o.castShadow = true;
        o.frustumCulled = false;
        if (char.hairTint !== undefined && o.material) {
          const mats = Array.isArray(o.material) ? o.material : [o.material];
          const tinted = mats.map((m) => {
            const c = m.clone();
            if (c.color) c.color.multiply(new THREE.Color(char.hairTint));
            return c;
          });
          o.material = Array.isArray(o.material) ? tinted : tinted[0];
        }
      });
      model.add(hair);
      model.updateMatrixWorld(true);
      if (headBone) headBone.attach(hair);
    }
  }
  return model;
}

// ---------- procedural space suit (toggleable, pinned to bones) ----------
const SUIT_MATS = {
  white:  new THREE.MeshStandardMaterial({ color: 0xe8e8ec, roughness: 0.55, metalness: 0.05 }),
  orange: new THREE.MeshStandardMaterial({ color: 0xff7a1a, roughness: 0.5,  metalness: 0.1 }),
  visor:  new THREE.MeshStandardMaterial({ color: 0x0b1220, roughness: 0.15, metalness: 0.85 }),
  grey:   new THREE.MeshStandardMaterial({ color: 0x8a8f99, roughness: 0.5,  metalness: 0.35 }),
};

const _bm = new THREE.Matrix4();

// bone position in model-inner units (ancestors cancel — works detached or in-scene)
function bonePos(model, name) {
  const bone = model.getObjectByName(name);
  if (!bone) return null;
  model.updateMatrixWorld(true);
  _bm.copy(model.matrixWorld).invert().multiply(bone.matrixWorld);
  return new THREE.Vector3().setFromMatrixPosition(_bm);
}

function suitMesh(geo, mat, x, y, z, rx = 0, ry = 0, rz = 0) {
  const m = new THREE.Mesh(geo, mat);
  m.position.set(x, y, z);
  m.rotation.set(rx, ry, rz);
  m.castShadow = true;
  return m;
}

// builds all suit pieces attached to bones; returns the mesh list (start hidden)
export function buildSuit(model) {
  const meshes = [];
  const add = (boneName, offset, mesh) => {
    const bp = bonePos(model, boneName);
    if (!bp) return;
    mesh.position.add(bp).add(offset);
    model.add(mesh);
    const bone = model.getObjectByName(boneName);
    bone.attach(mesh);
    meshes.push(mesh);
  };
  const V = (x, y, z) => new THREE.Vector3(x, y, z);

  // helmet + visor (Head @ ~1.60)
  add('Head', V(0, 0.10, 0.005), suitMesh(new THREE.SphereGeometry(0.155, 20, 14), SUIT_MATS.white, 0, 0, 0));
  add('Head', V(0, 0.10, 0.095), suitMesh(new THREE.SphereGeometry(0.15, 20, 14), SUIT_MATS.visor, 0, 0, 0, 0, 0, 0));
  meshes[meshes.length - 1].scale.set(0.95, 0.5, 0.55);
  // neck collar
  add('neck_01', V(0, 0.03, 0), suitMesh(new THREE.CylinderGeometry(0.085, 0.10, 0.06, 14), SUIT_MATS.grey, 0, 0, 0));

  // chest unit + control box (spine_03 @ ~1.31)
  add('spine_03', V(0, 0.03, 0.01), suitMesh(new THREE.BoxGeometry(0.36, 0.34, 0.20), SUIT_MATS.white, 0, 0, 0));
  add('spine_03', V(0, -0.01, 0.115), suitMesh(new THREE.BoxGeometry(0.13, 0.17, 0.035), SUIT_MATS.orange, 0, 0, 0));
  // belt (spine_01 @ ~1.07)
  add('spine_01', V(0, 0.02, 0), suitMesh(new THREE.CylinderGeometry(0.145, 0.155, 0.07, 16), SUIT_MATS.grey, 0, 0, 0));

  // backpack + tanks + nozzles (spine_02 @ ~1.18, behind = -Z)
  add('spine_02', V(0, 0.03, -0.20), suitMesh(new THREE.BoxGeometry(0.32, 0.42, 0.18), SUIT_MATS.white, 0, 0, 0));
  add('spine_02', V(-0.09, 0.03, -0.26), suitMesh(new THREE.CylinderGeometry(0.045, 0.045, 0.34, 10), SUIT_MATS.orange, 0, 0, 0));
  add('spine_02', V(0.09, 0.03, -0.26), suitMesh(new THREE.CylinderGeometry(0.045, 0.045, 0.34, 10), SUIT_MATS.orange, 0, 0, 0));
  add('spine_02', V(-0.09, -0.22, -0.20), suitMesh(new THREE.CylinderGeometry(0.028, 0.035, 0.09, 10), SUIT_MATS.grey, 0, 0, 0));
  add('spine_02', V(0.09, -0.22, -0.20), suitMesh(new THREE.CylinderGeometry(0.028, 0.035, 0.09, 10), SUIT_MATS.grey, 0, 0, 0));
  add('spine_02', V(0, -0.22, -0.20), suitMesh(new THREE.CylinderGeometry(0.028, 0.035, 0.09, 10), SUIT_MATS.grey, 0, 0, 0));

  // pauldrons (upperarm_l/r @ ~±0.21,1.46)
  add('upperarm_l', V(0.07, 0.09, 0), suitMesh(new THREE.SphereGeometry(0.095, 14, 10), SUIT_MATS.white, 0, 0, 0));
  add('upperarm_r', V(-0.07, 0.09, 0), suitMesh(new THREE.SphereGeometry(0.095, 14, 10), SUIT_MATS.white, 0, 0, 0));

  // gloves (hand_l/r @ ~±0.71,1.46)
  add('hand_l', V(0.02, -0.02, 0.01), suitMesh(new THREE.BoxGeometry(0.12, 0.13, 0.14), SUIT_MATS.white, 0, 0, 0));
  add('hand_r', V(-0.02, -0.02, 0.01), suitMesh(new THREE.BoxGeometry(0.12, 0.13, 0.14), SUIT_MATS.white, 0, 0, 0));

  // boots (foot_l/r @ ~±0.11,0.09,-0.09; toes point +Z)
  add('foot_l', V(0, -0.02, 0.07), suitMesh(new THREE.BoxGeometry(0.14, 0.13, 0.26), SUIT_MATS.white, 0, 0, 0));
  add('foot_r', V(0, -0.02, 0.07), suitMesh(new THREE.BoxGeometry(0.14, 0.13, 0.26), SUIT_MATS.white, 0, 0, 0));

  // thigh guards (thigh_l/r @ ~±0.11,0.97)
  add('thigh_l', V(0, -0.04, 0), suitMesh(new THREE.CylinderGeometry(0.09, 0.095, 0.20, 12), SUIT_MATS.white, 0, 0, 0));
  add('thigh_r', V(0, -0.04, 0), suitMesh(new THREE.CylinderGeometry(0.09, 0.095, 0.20, 12), SUIT_MATS.white, 0, 0, 0));

  for (const m of meshes) m.visible = false;
  return meshes;
}

export function createPlayer(scene, world, spawnDir, character = null) {
  const group = new THREE.Group();
  scene.add(group);
  const R = world.moonRadius;

  // ---- rigged character model (GLB/FBX) — swappable skins ----
  let model = null, mixer = null, actions = {};
  let suitMeshes = [];
  let suitOn = false;
  const resolved = {};
  let currentAnim = null;

  function setCharacter(char) {
    // NB: clones share geometry/materials with the source GLBs — never dispose
    if (model) group.remove(model);
    model = null; mixer = null; actions = {};
    for (const k of Object.keys(resolved)) delete resolved[k];
    currentAnim = null;
    if (!char || !char.scene) return;

    model = buildCharacterModel(char);
    group.add(model);
    group.updateMatrixWorld(true);
    suitMeshes = buildSuit(model);

    mixer = new THREE.AnimationMixer(model);
    for (const clip of char.animations || []) {
      actions[clip.name] = mixer.clipAction(clip);
    }
    // resolve state names to whatever clips this rig actually has
    for (const key of Object.keys(ANIM_PATTERNS)) {
      const name = resolveClip(char, key);
      if (name) resolved[key] = name;
    }
    for (const name of Object.values(resolved)) {
      const a = actions[name];
      if (a) a.setLoop(THREE.LoopRepeat);
    }
    playAnim(resolved.idle);
  }
  setCharacter(character);

  const spawnPos = (dir) => {
    const h = world.heightAtDir(dir.x, dir.y, dir.z);
    return dir.clone().multiplyScalar(R + h + EYE_HEIGHT);
  };
  const state = {
    pos: spawnPos(spawnDir.clone().normalize()),
    vel: new THREE.Vector3(),
    grounded: true,
    dead: false,
    impact: 0,   // landing impact speed, consumed by main each frame
  };
  const surfUp = new THREE.Vector3(); // terrain normal underfoot while grounded
  surfUp.copy(state.pos).normalize();
  let lastJump = -1;
  const faceDir = new THREE.Vector3(0, 0, -1);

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
    if (actions[resolved.death]) {
      const d = actions[resolved.death];
      d.reset().setLoop(THREE.LoopOnce).play();
      currentAnim = d;
    }
  }

  function respawn() {
    state.pos.copy(spawnPos(spawnDir.clone().normalize()));
    state.vel.set(0, 0, 0);
    state.dead = false;
    surfUp.copy(state.pos).normalize();
    if (actions[resolved.idle]) playAnim(resolved.idle);
    if (currentAnim) { currentAnim.time = 0; }
  }

  const _up = new THREE.Vector3(), _tan = new THREE.Vector3(), _rad = new THREE.Vector3();
  const _des = new THREE.Vector3(), _dir = new THREE.Vector3(), _feet = new THREE.Vector3();
  const _slope = new THREE.Vector3();

  // camYaw: camera yaw; moveX/moveZ: -1..1; spaceHeld: jump; sprint
  function update(dt, camYaw, moveX, moveZ, spaceHeld, sprint) {
    if (mixer) mixer.update(dt);

    const { up, heading, right } = surfaceBasis(state.pos, camYaw);
    _up.copy(up);

    if (state.dead) {
      _feet.copy(state.pos).addScaledVector(_up, -EYE_HEIGHT);
      group.position.copy(_feet);
      group.up.copy(_up);
      return;
    }

    // desired velocity on the tangent plane
    const speed = WALK_SPEED * (sprint ? SPRINT_MULT : 1);
    _des.set(0, 0, 0)
      .addScaledVector(heading, moveZ * speed)
      .addScaledVector(right, moveX * speed);
    if (moveX !== 0 || moveZ !== 0) _des.normalize().multiplyScalar(speed);

    // split velocity into tangent + radial (gravity acts along -up)
    const radial = state.vel.dot(_up);
    _tan.copy(state.vel).addScaledVector(_up, -radial);
    const k = 1 - Math.exp(-10 * dt);
    _tan.lerp(_des, k);

    const jumped = spaceHeld && state.grounded && elapsedSince(lastJump) > JUMP_COOLDOWN;
    if (jumped) lastJump = performance.now() / 1000;

    if (state.grounded && !jumped) {
      // ---- grounded: substepped walk with slope/step collision ----
      state.vel.copy(_tan);
      let remaining = dt, guard = 0;
      while (remaining > 1e-4 && guard++ < 12) {
        const sp = state.vel.length();
        const dtSub = Math.min(remaining, sp > 0.01 ? SUBSTEP_DIST / sp : remaining);
        remaining -= dtSub;
        _dir.copy(state.pos).addScaledVector(state.vel, dtSub).normalize();
        const q = world.sampleTerrain(_dir.x, _dir.y, _dir.z);
        const feetR = state.pos.length() - EYE_HEIGHT;
        const surfR = R + q.h;
        const rise = surfR - feetR;
        if (rise > STEP_UP || (rise > 0.02 && q.sl > MAX_SLOPE)) {
          // wall or unclimbable grade — kill the uphill velocity, slide the rest
          const into = state.vel.x * q.sx + state.vel.y * q.sy + state.vel.z * q.sz;
          if (into > 0) state.vel.addScaledVector(_slope.set(q.sx, q.sy, q.sz), -into);
          continue;
        }
        if (feetR - surfR > SNAP_DOWN) {
          // walked off a ledge — go airborne keeping current velocity
          state.grounded = false;
          state.pos.addScaledVector(state.vel, dtSub);
          break;
        }
        // accept: snap feet onto the surface (climbs or descends within limits)
        state.pos.copy(_dir).multiplyScalar(surfR + EYE_HEIGHT);
        surfUp.set(q.nx, q.ny, q.nz);
      }
    } else {
      // ---- airborne: ballistic arc + landing ----
      state.grounded = false;
      let rad = radial + GRAVITY * dt;
      if (jumped) rad = JUMP_VEL;
      state.vel.copy(_tan).addScaledVector(_up, rad);
      state.pos.addScaledVector(state.vel, dt);

      _dir.copy(state.pos).normalize();
      const surfR = R + world.heightAtDir(_dir.x, _dir.y, _dir.z);
      const r = state.pos.length();
      if (r <= surfR + EYE_HEIGHT) {
        const fallSpeed = -state.vel.dot(_dir);
        if (fallSpeed > 6) state.impact = Math.max(state.impact, fallSpeed);
        state.pos.copy(_dir).multiplyScalar(surfR + EYE_HEIGHT);
        const vn = state.vel.dot(_dir);
        if (vn < 0) state.vel.addScaledVector(_dir, -vn); // keep tangential momentum
        state.grounded = true;
        const q = world.sampleTerrain(_dir.x, _dir.y, _dir.z);
        surfUp.set(q.nx, q.ny, q.nz);
      }
    }

    // actual horizontal velocity for facing + animation
    _tan.copy(state.vel).addScaledVector(_up, -state.vel.dot(_up));
    const hSpeed = _tan.length();

    // face movement direction (smoothed)
    if (hSpeed > 0.5) {
      _rad.copy(_tan).normalize();
      faceDir.lerp(_rad, Math.min(1, 12 * dt)).normalize();
      _feet.copy(state.pos).addScaledVector(state.grounded ? surfUp : _up, -EYE_HEIGHT);
      group.up.copy(state.grounded ? surfUp : _up);
      group.lookAt(_feet.addScaledVector(faceDir, 10));
    }

    // ---- animation state — freefall pose for all airborne movement ----
    if (!state.grounded) playAnim(resolved.air);
    else if (hSpeed > 5.5) playAnim(resolved.run);
    else if (hSpeed > 0.5) playAnim(resolved.walk);
    else playAnim(resolved.idle);

    const effUp = state.grounded ? surfUp : _up;
    _feet.copy(state.pos).addScaledVector(effUp, -EYE_HEIGHT);
    group.position.copy(_feet);
    group.up.copy(effUp);
  }

  function toggleSuit() {
    suitOn = !suitOn;
    for (const m of suitMeshes) m.visible = suitOn;
    return suitOn;
  }

  function elapsedSince(t) { return t < 0 ? 999 : performance.now() / 1000 - t; }

  return { group, state, update, respawn, die, setCharacter, toggleSuit, EYE_HEIGHT, get model() { return model; }, get suitOn() { return suitOn; } };
}
