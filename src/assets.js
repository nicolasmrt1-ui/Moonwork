import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';

const loader = new GLTFLoader();
const load = (url) => new Promise((res, rej) => loader.load(url, res, undefined, rej));

// playable character skins (OpenGame character DB — rigged + animated GLBs)
const CHAR_FILES = [
  'ivo_reed', 'venn_echo', 'joonho_paik', 'calvin_greaves',
  'vex_takeda', 'svetlana_sokolova', 'beatriz_costa', 'vashka_soryx',
];

export async function loadAssets() {
  const [charGltfs, jetpack] = await Promise.all([
    Promise.all(CHAR_FILES.map((f) => load(`/assets/characters/${f}.glb`).catch(() => null))),
    load('/assets/jetpack/jetpack.glb').catch(() => null),
  ]);

  const characters = CHAR_FILES.map((name, i) => {
    const g = charGltfs[i];
    return g ? { name, scene: g.scene, animations: g.animations || [] } : null;
  }).filter(Boolean);

  return {
    characters,
    character: characters[0],
    jetpack: jetpack ? jetpack.scene : null,
  };
}
