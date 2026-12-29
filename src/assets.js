import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { FBXLoader } from 'three/addons/loaders/FBXLoader.js';

const loader = new GLTFLoader();
const fbxLoader = new FBXLoader();
const load = (url) => new Promise((res, rej) => loader.load(url, res, undefined, rej));
const loadFBX = (url) => new Promise((res, rej) => fbxLoader.load(url, res, undefined, rej));

const TREE_FILES = [
  'tree_single_A', 'tree_single_B',
  'trees_A_medium', 'trees_A_large',
  'trees_B_medium', 'trees_B_large',
];
const ROCK_FILES = ['rock_A', 'rock_B', 'rocks_A', 'rocks_B'];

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
    ...TREE_FILES.map((f) => load(`/assets/trees/${f}.gltf`)),
    ...ROCK_FILES.map((f) => load(`/assets/rocks/${f}.gltf`)),
    load('/assets/props/lander_A.gltf'),
    load('/assets/props/solarpanel.gltf'),
    load('/assets/props/windturbine_tall.gltf'),
    ...BASE_FILES.map((f) => load(`/assets/spacebase/${f}.gltf`).catch(() => null)),
  ]);

  const [treeGltfs, rockGltfs, propsGltfs, ...baseGltfs] = [
    rest.slice(0, TREE_FILES.length),
    rest.slice(TREE_FILES.length, TREE_FILES.length + ROCK_FILES.length),
    rest.slice(TREE_FILES.length + ROCK_FILES.length, TREE_FILES.length + ROCK_FILES.length + 3),
    rest.slice(TREE_FILES.length + ROCK_FILES.length + 3),
  ];
  const [lander, solar, turbine] = propsGltfs;
  const base = {};
  BASE_FILES.forEach((f, i) => { if (baseGltfs[i]) base[f] = baseGltfs[i].scene; });

  // robot FBX is the primary character; fall back to the rogue GLB
  const character = robot
    ? { scene: robot, animations: robot.animations || [] }
    : { scene: rogue.scene, animations: rogue.animations || [] };

  return {
    character,
    trees: treeGltfs.map((g) => g.scene),
    rocks: rockGltfs.map((g) => g.scene),
    props: { lander: lander.scene, solar: solar.scene, turbine: turbine.scene },
    base,
  };
}
