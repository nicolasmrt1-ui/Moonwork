import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';

const loader = new GLTFLoader();
const load = (url) => new Promise((res, rej) => loader.load(url, res, undefined, rej));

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
  const rest = await Promise.all([
    ...ROCK_FILES.map((f) => load(`/assets/rocks/${f}.gltf`)),
    load('/assets/props/lander_A.gltf'),
    load('/assets/props/solarpanel.gltf'),
    load('/assets/props/windturbine_tall.gltf'),
    ...BASE_FILES.map((f) => load(`/assets/spacebase/${f}.gltf`).catch(() => null)),
    ...CHAR_FILES.map((f) => load(`/assets/characters/${f}.glb`).catch(() => null)),
  ]);

  const rockGltfs = rest.slice(0, ROCK_FILES.length);
  const propsStart = ROCK_FILES.length;
  const [lander, solar, turbine] = rest.slice(propsStart, propsStart + 3);
  const baseGltfs = rest.slice(propsStart + 3, propsStart + 3 + BASE_FILES.length);
  const charGltfs = rest.slice(propsStart + 3 + BASE_FILES.length);
  const base = {};
  BASE_FILES.forEach((f, i) => { if (baseGltfs[i]) base[f] = baseGltfs[i].scene; });

  // character skins — OpenGame GLBs
  const characters = CHAR_FILES.map((name, i) => {
    const g = charGltfs[i];
    return g ? { name, scene: g.scene, animations: g.animations || [] } : null;
  }).filter(Boolean);

  return {
    characters,
    character: characters[0],
    rocks: rockGltfs.map((g) => g.scene),
    props: { lander: lander.scene, solar: solar.scene, turbine: turbine.scene },
    base,
  };
}
