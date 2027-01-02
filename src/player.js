import * as THREE from 'three';
import { clone as skeletonClone } from 'three/addons/utils/SkeletonUtils.js';

// 1 world unit = 1 meter. Real lunar gravity is 1.62 m/s^2 — jumps are
// properly floaty and falls are gentle, just like the Apollo footage.
// CHAR_SCALE shrinks the whole human frame (~1.0 m) so the character reads
// right against moon-sized terrain; speeds/steps/eye scale with it.
export const CHAR_SCALE = 0.55;
const GRAVITY = -1.62;
const JUMP_VEL = 3.0 * Math.sqrt(CHAR_SCALE); // apex ∝ height — stays floaty
const JUMP_COOLDOWN = 0.28;
const WALK_SPEED = 4.5 * CHAR_SCALE;   // ~2.5 body-lengths/s, like before
const SPRINT_MULT = 1.8;
const EYE_HEIGHT = 1.62 * CHAR_SCALE;  // eye line of a ~1.0 m character
const MAX_SLOPE = Math.tan(THREE.MathUtils.degToRad(52)); // steepest walkable grade
const STEP_UP = 0.55 * CHAR_SCALE;     // max ledge rise the walker can step onto
const SNAP_DOWN = 0.9 * CHAR_SCALE;    // max drop snapped to before going airborne
const SUBSTEP_DIST = 0.45 * CHAR_SCALE; // max units per collision substep
const SPEED_CAP = WALK_SPEED * SPRINT_MULT * 1.35; // no downhill slingshots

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
  // normalize: ~1.0 m tall, feet at y=0, centered
  model.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(model);
  const h = box.max.y - box.min.y || 1;
  const s = 1.8 * CHAR_SCALE / h;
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

export function createPlayer(scene, world, spawnDir, character = null) {
  const group = new THREE.Group();
  scene.add(group);
  const R = world.moonRadius;

  // ---- rigged character model (GLB/FBX) — swappable skins ----
  let model = null, mixer = null, actions = {};
  const resolved = {};
  const modelBaseY = { y: 0 };
  const skinned = [];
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
    modelBaseY.y = model.position.y;
    skinned.length = 0;
    model.traverse((o) => { if (o.isSkinnedMesh) skinned.push(o); });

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

  // eye position = surface point + EYE_HEIGHT along the terrain normal,
  // so feet sit exactly on the ground even on slopes
  const spawnPos = (dir) => {
    const d = dir.clone().normalize();
    const q = world.sampleTerrain(d.x, d.y, d.z);
    return d.multiplyScalar(R + q.h)
      .add(new THREE.Vector3(q.nx, q.ny, q.nz).multiplyScalar(EYE_HEIGHT));
  };
  const state = {
    pos: spawnPos(spawnDir.clone().normalize()),
    vel: new THREE.Vector3(),
    grounded: true,
    dead: false,
    impact: 0,   // landing impact speed, consumed by main each frame
  };
  const surfUp = new THREE.Vector3(); // terrain normal underfoot
  const bodyUp = new THREE.Vector3();  // smoothed body up — blends terrain→radial on steep slopes
  {
    const q = world.sampleTerrain(state.pos.x, state.pos.y, state.pos.z);
    surfUp.set(q.nx, q.ny, q.nz);
    bodyUp.copy(surfUp);
  }
  const _sDir = new THREE.Vector3(0, 0, 1); // uphill direction on the tangent plane
  let lastSl = 0;                            // slope grade |dh/ds| underfoot
  const _bodyT = new THREE.Vector3();       // upright blend target
  let pitchCur = 0, plantCur = 0;           // smoothed lean + foot-plant offsets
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
    const q = world.sampleTerrain(state.pos.x, state.pos.y, state.pos.z);
    surfUp.set(q.nx, q.ny, q.nz);
    bodyUp.copy(surfUp);
    lastSl = q.sl;
    _sDir.set(q.sx, q.sy, q.sz);
    pitchCur = 0;
    plantCur = 0;
    if (actions[resolved.idle]) playAnim(resolved.idle);
    if (currentAnim) { currentAnim.time = 0; }
  }

  const _up = new THREE.Vector3(), _tan = new THREE.Vector3(), _rad = new THREE.Vector3();
  const _des = new THREE.Vector3(), _dir = new THREE.Vector3(), _feet = new THREE.Vector3();
  const _slope = new THREE.Vector3();
  const _corner = new THREE.Vector3();

  // camYaw: camera yaw; moveX/moveZ: -1..1; spaceHeld: jump; sprint
  function update(dt, camYaw, moveX, moveZ, spaceHeld, sprint) {
    if (mixer) mixer.update(dt);

    const { up, heading, right } = surfaceBasis(state.pos, camYaw);
    _up.copy(up);

    // posture: lie along the terrain on gentle slopes, stand upright (radial)
    // on steep ones — like a real person who doesn't recline on a cliff face.
    // Runs before physics so feet seating and body orientation share bodyUp.
    if (state.grounded) {
      const t = THREE.MathUtils.clamp((lastSl - 0.12) / 0.7, 0, 0.7);
      _bodyT.copy(surfUp).multiplyScalar(1 - t).addScaledVector(_up, t).normalize();
      bodyUp.lerp(_bodyT, Math.min(1, 6 * dt)).normalize();
    }

    if (state.dead) {
      _feet.copy(state.pos).addScaledVector(bodyUp, -EYE_HEIGHT);
      group.position.copy(_feet);
      group.up.copy(_up);
      return;
    }

    // desired velocity on the tangent plane — grade along the move direction
    // changes how fast you can actually go (real uphill cost / downhill pull)
    const speed = WALK_SPEED * (sprint ? SPRINT_MULT : 1);
    _des.set(0, 0, 0)
      .addScaledVector(heading, moveZ)
      .addScaledVector(right, moveX);
    if (moveX !== 0 || moveZ !== 0) {
      _des.normalize();
      const gA = lastSl * (_des.x * _sDir.x + _des.y * _sDir.y + _des.z * _sDir.z);
      const mod = gA > 0 ? 1 - Math.min(0.3, gA * 0.6) : 1 + Math.min(0.35, -gA * 0.5);
      _des.multiplyScalar(speed * mod);
    }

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
        // lunar gravity's component tangent to the slope, damped — you feel
        // uphill cost and downhill pull without uncontrollable sliding
        const dnc = _dir.x * q.nx + _dir.y * q.ny + _dir.z * q.nz;
        const gk = GRAVITY * 0.12 * dtSub;
        state.vel.x += gk * (_dir.x - q.nx * dnc);
        state.vel.y += gk * (_dir.y - q.ny * dnc);
        state.vel.z += gk * (_dir.z - q.nz * dnc);
        // feet = eye pos - EYE_HEIGHT along body up; exact radius
        _feet.copy(state.pos).addScaledVector(bodyUp, -EYE_HEIGHT);
        const feetR = _feet.length();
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
        // accept: feet exactly on the surface, eye EYE_HEIGHT along body up
        state.pos.copy(_dir).multiplyScalar(surfR)
          .add(_slope.copy(bodyUp).multiplyScalar(EYE_HEIGHT));
        surfUp.set(q.nx, q.ny, q.nz);
        lastSl = q.sl;
        _sDir.set(q.sx, q.sy, q.sz);
      }
      // cap ground speed — slope pull can't build sling-shot momentum
      const sp = state.vel.length();
      if (sp > SPEED_CAP) state.vel.multiplyScalar(SPEED_CAP / sp);
    } else {
      // ---- airborne: ballistic arc + landing ----
      state.grounded = false;
      let rad = radial + GRAVITY * dt;
      if (jumped) rad = JUMP_VEL;
      state.vel.copy(_tan).addScaledVector(_up, rad);
      state.pos.addScaledVector(state.vel, dt);

      // feet = eye - EYE_HEIGHT along the (frozen) body up — rigid through
      // jumps/falls with no re-seat pop
      _feet.copy(state.pos).addScaledVector(bodyUp, -EYE_HEIGHT);
      _dir.copy(_feet).normalize();
      const surfR = R + world.heightAtDir(_dir.x, _dir.y, _dir.z);
      if (_feet.length() <= surfR) {
        const fallSpeed = -state.vel.dot(_dir);
        if (fallSpeed > 6) state.impact = Math.max(state.impact, fallSpeed);
        const q = world.sampleTerrain(_dir.x, _dir.y, _dir.z);
        state.pos.copy(_dir).multiplyScalar(surfR)
          .add(_slope.copy(bodyUp).multiplyScalar(EYE_HEIGHT));
        const vn = state.vel.dot(_dir);
        if (vn < 0) state.vel.addScaledVector(_dir, -vn); // keep tangential momentum
        state.grounded = true;
        surfUp.set(q.nx, q.ny, q.nz);
        lastSl = q.sl;
        _sDir.set(q.sx, q.sy, q.sz);
      }
    }

    // actual horizontal velocity for facing + animation
    _tan.copy(state.vel).addScaledVector(_up, -state.vel.dot(_up));
    const hSpeed = _tan.length();

    // lean into slopes like a real walker: pitch forward uphill, back downhill
    const moveDir = hSpeed > 0.5 ? _rad.copy(_tan).normalize() : faceDir;
    const gradeAlong = lastSl * (moveDir.x * _sDir.x + moveDir.y * _sDir.y + moveDir.z * _sDir.z);
    const pitchT = THREE.MathUtils.clamp(Math.atan(gradeAlong) * 0.7, -0.45, 0.45);
    pitchCur += (pitchT - pitchCur) * Math.min(1, 8 * dt);
    if (model) model.rotation.x = pitchCur;

    // face movement direction (smoothed)
    if (hSpeed > 0.5) {
      _rad.copy(_tan).normalize();
      faceDir.lerp(_rad, Math.min(1, 12 * dt)).normalize();
      _feet.copy(state.pos).addScaledVector(bodyUp, -EYE_HEIGHT);
      group.up.copy(bodyUp);
      group.lookAt(_feet.addScaledVector(faceDir, 10));
    }

    // ---- animation state — freefall pose for all airborne movement ----
    if (!state.grounded) playAnim(resolved.air);
    else if (hSpeed > 5.5) playAnim(resolved.run);
    else if (hSpeed > 0.5) playAnim(resolved.walk);
    else playAnim(resolved.idle);

    _feet.copy(state.pos).addScaledVector(bodyUp, -EYE_HEIGHT);
    group.position.copy(_feet);
    group.up.copy(bodyUp);

    // foot planting: settle the model so its lowest animated vertex touches
    // the sole plane — kills both hover and clip from the walk cycle
    if (model && skinned.length) {
      group.updateMatrixWorld(true);
      let low = Infinity;
      for (const m of skinned) {
        m.computeBoundingBox();
        const b = m.boundingBox;
        if (!b) continue;
        m.updateWorldMatrix(true, false);
        for (let i = 0; i < 8; i++) {
          _corner.set(
            i & 1 ? b.max.x : b.min.x,
            i & 2 ? b.max.y : b.min.y,
            i & 4 ? b.max.z : b.min.z).applyMatrix4(m.matrixWorld);
          const hh = (_corner.x - group.position.x) * bodyUp.x +
                     (_corner.y - group.position.y) * bodyUp.y +
                     (_corner.z - group.position.z) * bodyUp.z;
          if (hh < low) low = hh;
        }
      }
      if (low < Infinity) {
        plantCur += (THREE.MathUtils.clamp(-low, -0.12 * CHAR_SCALE, 0.12 * CHAR_SCALE) - plantCur) * Math.min(1, 10 * dt);
        model.position.y = modelBaseY.y + plantCur;
      }
    }
  }

  function elapsedSince(t) { return t < 0 ? 999 : performance.now() / 1000 - t; }

  return { group, state, update, respawn, die, setCharacter, EYE_HEIGHT, get model() { return model; } };
}
