# Models

`businessman.glb` — "Business Man" by Quaternius, from Poly Pizza
(https://poly.pizza/m/JFrLIKqvCH), licensed CC0 1.0 (public domain). A rigged
man in a suit with 24 animations. Used by Trenches (`../man.ts`), which hides
his head and puts the character's own (`../heads.ts`) on his head bone.

`anims.json` — clips from Quaternius's Universal Animation Library, Standard
(https://opengameart.org/content/universal-animation-library), CC0 1.0: a
crouch and a crouched walk, a sprint, a jump loop, two flinches and a death,
moved onto the Business Man's skeleton by `scripts/bake-anims.ts` and stored as
three.js clip JSON. Re-bake with the library's Godot `.glb`:

    node --experimental-strip-types scripts/bake-anims.ts <AnimationLibrary_Godot_Standard.glb>

Both are copied into the build only with `VITE_TRENCHES=1`.
