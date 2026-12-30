# Moonwork — agent notes

Three.js/Vite lunar sandbox. Dev server: `npm run dev` (Vite, port 5173). Build: `npm run build`.

## Asset hygiene (user requirement)

**Whenever assets become obsolete or unused, delete them.** After any change that
removes or replaces a feature, model, texture, or UI element:

1. Grep `src/` and `index.html` for every reference to the asset path
   (e.g. `/assets/...`) before deleting — only remove files with zero references.
2. Delete the files from `public/assets/` (and their loader entries in
   `src/assets.js` / `src/world.js`).
3. Also remove now-dead code: unused exports, unreachable branches, orphaned
   CSS classes in `src/style.css`, unused DOM in `index.html`.
4. Verify with `npm run build` and commit the deletions in the same commit.

Do not keep "just in case" assets — they can be re-downloaded (all current
assets are CC0: Quaternius characters, Polyhaven textures).

## Gotchas

- `SkeletonUtils.clone()` subtrees have stale `matrixWorld` — call
  `updateMatrixWorld(true)` before `Box3.setFromObject` or bounds are garbage.
- The 8 skins share 2 body GLBs; clones share geometry/materials — never call
  `geometry.dispose()`/`material.dispose()` on cloned models.
- Hair/eyebrow meshes are rigid, authored in model space — attach to the
  `Head` bone via `bone.attach()` in `buildCharacterModel` (player.js).
- Windows: `npm`/`node` are unreliable in bash — use PowerShell or full paths.
