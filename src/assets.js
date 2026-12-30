import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';

const loader = new GLTFLoader();
const load = (url) => new Promise((res, rej) => loader.load(url, res, undefined, rej));

// Universal Base Characters (Quaternius, CC0) — superhero bodies, merged with
// the Universal Animation Library (86 clips each). Hairstyles are rigid meshes
// authored in model space; player.js attaches them to the Head bone.
const BODIES = { male: 'human_male', female: 'human_female' };

const HAIR_FILES = [
  'Hair_Buns', 'Hair_Buzzed', 'Hair_BuzzedFemale', 'Hair_Long',
  'Hair_SimpleParted', 'Hair_Beard', 'Eyebrows_Female', 'Eyebrows_Regular',
];

// 4 male + 4 female — names match the picker order
const SKINS = [
  { name: 'KAEL VOSS',   g: 0, body: 'male',   hairs: ['Hair_SimpleParted', 'Eyebrows_Regular'],              tint: 0x4a3220 },
  { name: 'JAXEN RHO',   g: 0, body: 'male',   hairs: ['Hair_Buzzed', 'Eyebrows_Regular'],                   tint: 0x1a1a1a },
  { name: 'ORION KADE',  g: 0, body: 'male',   hairs: ['Hair_Long', 'Eyebrows_Regular'],                     tint: 0x8a4a26 },
  { name: 'DAXEN COLE',  g: 0, body: 'male',   hairs: ['Hair_Buzzed', 'Hair_Beard', 'Eyebrows_Regular'],     tint: 0x8f8f8f },
  { name: 'LYRA VOSS',   g: 1, body: 'female', hairs: ['Hair_Buns', 'Eyebrows_Female'],                      tint: 0x2e2018 },
  { name: 'NYX SOLARI',  g: 1, body: 'female', hairs: ['Hair_BuzzedFemale', 'Eyebrows_Female'],              tint: 0xcfc9bd },
  { name: 'ZARA KAEL',   g: 1, body: 'female', hairs: ['Hair_Long', 'Eyebrows_Female'],                      tint: 0xa86a3c },
  { name: 'ELARA QUINN', g: 1, body: 'female', hairs: ['Hair_SimpleParted', 'Eyebrows_Female'],              tint: 0x5f3d24 },
];

export async function loadAssets() {
  const [bodies, hairs] = await Promise.all([
    Promise.all(Object.values(BODIES).map((f) => load(`/assets/characters/${f}.glb`))),
    Promise.all(HAIR_FILES.map((f) => load(`/assets/characters/hair/${f}.gltf`).catch(() => null))),
  ]);

  const bodyMap = Object.fromEntries(Object.keys(BODIES).map((k, i) => [k, bodies[i]]));
  const hairMap = Object.fromEntries(HAIR_FILES.map((f, i) => [f, hairs[i]]));

  const characters = SKINS.map((s) => {
    const b = bodyMap[s.body];
    if (!b) return null;
    return {
      name: s.name,
      gender: s.g,
      scene: b.scene,
      animations: b.animations || [],
      hairs: (s.hairs || []).map((h) => hairMap[h]?.scene).filter(Boolean),
      hairTint: s.tint,
    };
  }).filter(Boolean);

  return { characters, character: characters[0] };
}
