# Add3D for React: parity with .NET and Rust (SkiaModel3D / SkiaScene3D, not SkiaWorld3D)

Reference: DrawnUi.Rust add3d-alpha 85da86c (shaders, logic), DrawnUi.Net-alpha 571f79194 (API names). Feature list:
DrawnUi.Net-alpha dev/Add3d-features.md, "Model and Scene".

## Plan (order: what apps use most first)

1. done 800a8f1: SkiaScene3D Camera, AddXyz, SetTransform, Attach / Detach, WorldTransform, NodeWorldTransform, SetNodePose
2. done: AddInstances / InstancedMesh3D (field and world copies, PanX wrap), one instanced draw
3. morph targets (shape keys) and PoseAt
4. external glTF resources (FromGltf / ModelFromGltf) and KHR_materials_variants (VariantNames)
5. clear coat, anisotropy, thin transmission (needs the Rust standard shader's PBR terms)
6. depth of field and custom post passes (PostChain3D)
7. material shaders (SetMaterialColorShader and the other slots)
8. Meshopt and Basis decoding
9. selection outline (Rust only so far)

## Found on the way (not chased)

- Rust hides an attached child when its parent is hidden (layer.rs effective_visibility); .NET SkiaScene3D does not.
  React follows Rust. Tell drawnui-smart.
- 3D gallery, WebKit: the "London" button wraps inside the word ("Londo / n") at 820 px width.
- Probe page built on the core API (no React Canvas component) draws 2D but no 3D in Playwright WebKit, master too;
  the gallery draws 3D there. Find what the probe misses.
- React JSX props for the new SkiaScene3D Camera (react.tsx) not added yet.
