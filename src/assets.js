import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { FBXLoader } from 'three/addons/loaders/FBXLoader.js';

const loader = new GLTFLoader();
const fbxLoader = new FBXLoader();
const load = (url) => new Promise((res, rej) => loader.load(url, res, undefined, rej));
const loadFBX = (url) => new Promise((res, rej) => fbxLoader.load(url, res, undefined, rej));

// dome vegetation — Skywolf CC0Tree FBX trees
const NATURE_FILES = ['SM_DeadPineTree', 'SM_Pine_Tree', 'SM_Tree_Rounded'];

const ROCK_FILES = ['rock_A', 'rock_B', 'rocks_A', 'rocks_B'];

// playable character skins (OpenGame character DB — rigged + animated GLBs)
const CHAR_FILES = [
  'ivo_reed', 'venn_echo', 'joonho_paik', 'calvin_greaves',
  'vex_takeda', 'svetlana_sokolova', 'beatriz_costa', 'vashka_soryx',
];

// KayKit Space Base Bits — moon outpost kit
const BASE_FILES = [
  'basemodule_A', 'basemodule_B', 'basemodule_C', 'basemodule_D', 'basemodule_E',
  'basemodule_garage', 'cargodepot_A', 'cargodepot_B',
  'containers_A', 'containers_B',
  'lander_A', 'lander_B', 'landingpad_large',
  'spacetruck', 'spacetruck_trailer',
  'drill_structure', 'solarpanel', 'windturbine_tall',
  'tunnel_straight_A', 'tunnel_straight_B',
];

export async function loadAssets() {
  const [robot, rogue, ...rest] = await Promise.all([
    loadFBX('/assets/characters/Robot.fbx').catch(() => null),
    load('/assets/characters/Rogue_Hooded.glb'),
    ...NATURE_FILES.map((f) => loadFBX(`/assets/nature/${f}.fbx`).catch(() => null)),
    ...ROCK_FILES.map((f) => load(`/assets/rocks/${f}.gltf`)),
    load('/assets/props/lander_A.gltf'),
    load('/assets/props/solarpanel.gltf'),
    load('/assets/props/windturbine_tall.gltf'),
    ...BASE_FILES.map((f) => load(`/assets/spacebase/${f}.gltf`).catch(() => null)),
    ...CHAR_FILES.map((f) => load(`/assets/characters/${f}.glb`).catch(() => null)),
  ]);

  const nature = rest.slice(0, NATURE_FILES.length).filter(Boolean);
  const rocksStart = NATURE_FILES.length;
  const rockGltfs = rest.slice(rocksStart, rocksStart + ROCK_FILES.length);
  const propsStart = rocksStart + ROCK_FILES.length;
  const [lander, solar, turbine] = rest.slice(propsStart, propsStart + 3);
  const baseGltfs = rest.slice(propsStart + 3, propsStart + 3 + BASE_FILES.length);
  const charGltfs = rest.slice(propsStart + 3 + BASE_FILES.length);
  const base = {};
  BASE_FILES.forEach((f, i) => { if (baseGltfs[i]) base[f] = baseGltfs[i].scene; });

  // character skins — the 4 OpenGame GLBs; robot FBX / rogue GLB as fallbacks
  const characters = CHAR_FILES.map((name, i) => {
    const g = charGltfs[i];
    return g ? { name, scene: g.scene, animations: g.animations || [] } : null;
  }).filter(Boolean);
  if (!characters.length) {
    characters.push(robot
      ? { name: 'Unit-7', scene: robot, animations: robot.animations || [], kael: true }
      : { name: 'Rogue', scene: rogue.scene, animations: rogue.animations || [] });
  }

  // normalize CC0Tree FBX trees: ~3m tall, base at y=0, centered on x/z
  const trees = nature.map((fbx) => {
    fbx.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(fbx);
    const size = box.getSize(new THREE.Vector3());
    const s = 3 / Math.max(size.y, 0.001);
    const cx = (box.min.x + box.max.x) / 2;
    const cz = (box.min.z + box.max.z) / 2;
    fbx.scale.multiplyScalar(s);
    fbx.position.set(-cx * s, -box.min.y * s, -cz * s);
    return fbx;
  });

  return {
    characters,
    character: characters[0],
    trees,
    rocks: rockGltfs.map((g) => g.scene),
    props: { lander: lander.scene, solar: solar.scene, turbine: turbine.scene },
    base,
  };
}
