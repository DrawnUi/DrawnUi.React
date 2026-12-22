# Add3D for React: parity with .NET and Rust (SkiaModel3D / SkiaScene3D, not SkiaWorld3D)

Reference: DrawnUi.Rust add3d-alpha 85da86c (shaders, logic), DrawnUi.Net-alpha 571f79194 (API names). Feature list:
DrawnUi.Net-alpha dev/Add3d-features.md, "Model and Scene".

## Plan (order: what apps use most first)

1. done 800a8f1: SkiaScene3D Camera, AddXyz, SetTransform, Attach / Detach, WorldTransform, NodeWorldTransform, SetNodePose
2. done: AddInstances / InstancedMesh3D (field and world copies, PanX wrap), one instanced draw
3. done: morph targets (shape keys: rest weights baked, animated weights in the vertex shader, picking on the morphed surface) and PoseAt
4. done: external glTF resources (FromGltf / ModelFromGltf), KHR_materials_variants (VariantNames, variant on Model / constructor), KHR_texture_transform on base color, sparse accessors
5. done: React draws with DrawnUI for Rust's own shader texts (dev/sync-add3d-shaders.mjs, as DrawnUi.Net); metallic, normal / metallic-roughness / emissive / occlusion maps, tangents, alpha mask, clear coat, anisotropy, thin glass (SetMaterialClearcoat / Anisotropy / Transmission)
6. done: Bloom, ToneMapping (AcesFilmic), Exposure, DepthOfField and PostChain (PostChain3D of SkSL passes, SetShaderUniform, SetShaderImage, iTime frames) on both controls, through DrawnUI for Rust's post shaders and its SkSL text handling (add3d/src/sksl.ts, check-add3d-sksl).
7. done: SkSL slots (GlowShader, ColorShader, NormalShader, MovementShader, AlphaShader, ShaderWidth / ShaderHeight, ShaderError, SetMaterial*Shader) on both controls, Rust's slot programs (compiled in the GPU process, surfaces wait, a failed slot draws plain). Not ported: the app lights slot (lights are not in React yet).
8. done: Meshopt (EXT_ / KHR_meshopt_compression) and KTX2 (KHR_texture_basisu) through decoders the app gives (`Codecs3D.Meshopt` = meshoptimizer's decodeGltfBuffer, `Codecs3D.Ktx2` = a Basis transcoder), as Rust's optional ktx2 / meshopt features; same checks and errors as Rust meshopt.rs / basis.rs. The package ships no decoder.
9. done: SkiaScene3D.SetSelectionOutline({ Object, Node? }, width, color): the outline pass limited to one object or one mesh node of it, as Rust set_selection_outline (Rust only; .NET has none yet).
10. done: Fog (Linear / Exp2, after tone mapping) on both controls, Rust's fog uniforms.
11. done: shadow maps of the key light on both controls (Shadows, GroundShadow, ShadowSoftness, ShadowReach): Rust's casters, field spaces, depth pass, shadow floor and map reuse while nothing moves. ShadowQuality3D (Off / Blob / Maps), Add3dSettings.Shadows and SetBlobShadow on SkiaScene3D (blob discs as Rust blobs_of). Not yet: casters of app lights (no app lights in React yet); not compared pixel for pixel with Rust.
12. done: AmbientOcclusion (Radius, Intensity) on both controls: Rust's half-size AO pass and its row / column blur, read by the last pass. Light shafts wait for app lights (their sun is the first directional app light).
13. done: Environment (EnvironmentImage.FromHdr: Radiance .hdr read off the frame, levels, diffuse harmonics; blurred levels and rough bands drawn on the GPU with env_prefilter_fs as DrawnUi.Net in the browser; Intensity, Rotation, Background). Not yet: the CPU filter fallback for GPUs without float targets (environment stays off there, logged once).
14. done: Lights (Light.Directional / Point / Spot / Sky, the shared LIGHTS_SKSL library compiled into the surface program, sky left out under an environment) and shadow maps for the first sun and the first spot. Not yet: UseAppLights (needs canvas-wide lights in core, as DrawnView.SetLights), lights for 2D effects (ShaderLights).
15. done: LightShafts (Strength, Length, SunSize): Rust's quarter-size shafts pass from the depth, the sun = first Directional light.
16. done: MirrorFloor (Strength, Fade) on both controls: Rust mirror_of, the mirrored pass first with the fade program variant, the environment background under it.
17. done: MotionBlur (Shutter, Samples) on both controls: the move since the frame before written with the scene (Rust u_before, second target RG16F or RGBA16F with the depth in .ba), Rust's tiles / near / gather passes, one more frame once a move stops. Batch copies: the camera's move only (copies moved by a new revision count as still).
18. done: SkiaModel3D.NodePosition.
19. done: Particles (Particles3D Snow / Rain / Confetti / Fire / Smoke, And, Area, Speed, Wind, Size, Color, Opacity) on both controls: Rust's particles.rs, its movement / alpha / color / glow slots verbatim, one mesh per kind, faced per frame (dev/check-add3d-particles.ts ports its tests).

## Found on the way (not chased)

- Levels of detail (Rust lod.rs, .NET Lod3D): simpler index lists from meshoptimizer's simplifier when a model is small on screen. Needs a simplifier the app gives (as Codecs3D.Meshopt); not ported.

- Rust hides an attached child when its parent is hidden (layer.rs effective_visibility); .NET SkiaScene3D does not.
  React follows Rust. Tell drawnui-smart.
- 3D gallery, WebKit: the "London" button wraps inside the word ("Londo / n") at 820 px width.
- Probe page built on the core API (no React Canvas component) draws 2D but no 3D in Playwright WebKit, master too;
  the gallery draws 3D there. Find what the probe misses.
- done: JSX props come from DrawnProps (every property); react.tsx now also exports the value types (Fog, Light, EnvironmentImage, ShadowQuality3D, ...).
- KHR_texture_transform is applied to the base color UVs only; React draws no normal / roughness / emissive / occlusion maps yet (Rust keeps a UV set per map). Comes with step 5 (Rust PBR shader).
- glTF morph fixture `dev/fixtures/add3d/strap.*` is the Rust atelier strap (generated by its strap.py); no in-browser check of morph drawing yet, only Node checks of data, weights and picking.
- Scope found while porting step 5 (missing from the first list): .NET SkiaModel3D also has Environment (HDR panorama light), ToneMapping / Exposure, Fog, Shadows / GroundShadow / ShadowReach / ShadowSoftness, app Lights (UseAppLights), Bloom, AmbientOcclusion, MotionBlur, LightShafts, MirrorFloor, Daylight, NodePosition. The shared shader already reads most of them (u_env_*, u_tone, u_fog, shadows, u_mirror); React sets them to off. Each needs its renderer part (env prefilter, shadow maps, post chain).
- glTF COLOR_0 vertex colors: Rust's GL program draws everything instanced, where a_color is not declared; React follows (no vertex colors). Rust 7c872f9 adds them for GL / WebGL2: sync the newer shader texts when porting it.
- KHR_texture_transform on normal / other maps: React has one UV set (base color's); Rust's instanced GL program has the same limit (DUI_MAP_UV only in the non-instanced program).
