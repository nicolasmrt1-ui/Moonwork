import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';

const loader = new GLTFLoader();
const load = (url) => new Promise((res, rej) => loader.load(url, res, undefined, rej));
const PH = (m) => `/assets/polyhaven/${m}/${m}_1k.gltf`;

// lunar surface — Polyhaven "moon" collection photoscans
const ROCK_FILES = [
  'moon_rock_01', 'moon_rock_02', 'moon_rock_03', 'moon_rock_04',
  'moon_rock_05', 'moon_rock_06', 'moon_rock_07',
];
const FORMATION_FILES = ['rock_face_01', 'rock_face_02', 'coastal_cliff_01', 'boulder_01'];

// pine forest collection — vegetation
const FLORA_FILES = [
  'pine_tree_01',
  'fir_sapling', 'pine_sapling_small',
  'fern_02', 'grass_medium_01', 'moss_01',
  'pine_roots', 'tree_stump_01', 'tree_stump_02',
  'dead_tree_trunk', 'dry_branches_medium_01', 'rock_moss_set_01',
];
const PROP_FILES = ['planter_box_01', 'potted_plant_01', 'shrub_01', 'periwinkle_plant'];

// playable character skins (OpenGame character DB — rigged + animated GLBs)
const CHAR_FILES = [
  'ivo_reed', 'venn_echo', 'joonho_paik', 'calvin_greaves',
  'vex_takeda', 'svetlana_sokolova', 'beatriz_costa', 'vashka_soryx',
];

export async function loadAssets() {
  const rest = await Promise.all([
    ...ROCK_FILES.map((f) => load(PH(f)).catch(() => null)),
    ...FORMATION_FILES.map((f) => load(PH(f)).catch(() => null)),
    ...FLORA_FILES.map((f) => load(PH(f)).catch(() => null)),
    ...PROP_FILES.map((f) => load(PH(f)).catch(() => null)),
    ...CHAR_FILES.map((f) => load(`/assets/characters/${f}.glb`).catch(() => null)),
  ]);

  const at = (i) => rest[i] ? rest[i].scene : null;
  const slice = (start, n) => rest.slice(start, start + n).map((g) => (g ? g.scene : null)).filter(Boolean);

  const rocks = slice(0, ROCK_FILES.length);
  const formations = slice(ROCK_FILES.length, FORMATION_FILES.length);
  const floraStart = ROCK_FILES.length + FORMATION_FILES.length;
  const floraRaw = rest.slice(floraStart, floraStart + FLORA_FILES.length);
  const flora = floraRaw.map((g) => (g ? g.scene : null)).filter(Boolean);
  const floraNames = FLORA_FILES.filter((_, i) => floraRaw[i]);
  const propsStart = floraStart + FLORA_FILES.length;
  const props = rest.slice(propsStart, propsStart + PROP_FILES.length).map((g) => (g ? g.scene : null)).filter(Boolean);
  const charGltfs = rest.slice(propsStart + PROP_FILES.length);

  // character skins — OpenGame GLBs
  const characters = CHAR_FILES.map((name, i) => {
    const g = charGltfs[i];
    return g ? { name, scene: g.scene, animations: g.animations || [] } : null;
  }).filter(Boolean);

  return {
    characters,
    character: characters[0],
    rocks,
    formations,
    flora,
    floraNames,
    props,
  };
}
