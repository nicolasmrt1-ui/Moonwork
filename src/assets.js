import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';

const loader = new GLTFLoader();
const load = (url) => new Promise((res, rej) => loader.load(url, res, undefined, rej));

// playable character skins (Quaternius Ultimate Modular Men — CC0)
const CHAR_FILES = [
  'astronaut', 'swat', 'business', 'king',
  'punk', 'hoodie', 'casual', 'adventurer',
];

export async function loadAssets() {
  const charGltfs = await Promise.all(
    CHAR_FILES.map((f) => load(`/assets/characters/${f}.glb`).catch(() => null))
  );

  const characters = CHAR_FILES.map((name, i) => {
    const g = charGltfs[i];
    return g ? { name, scene: g.scene, animations: g.animations || [] } : null;
  }).filter(Boolean);

  return {
    characters,
    character: characters[0],
  };
}
