// add3d glTF reading and shape keys (DrawnUi.Rust add3d-alpha 85da86c asset.rs, finishes.rs, morph.rs tests), checked in
// Node (`npm run check:add3d-gltf`): external buffers and images from the app's resolver, range checks before reading,
// sparse accessors, finishes (KHR_materials_variants) with KHR_texture_transform, rest weights baked into shared meshes,
// animated morph weights through the player (fades, PoseAt), and rays that hit the morphed surface.
import { readFileSync } from "node:fs";
import { Super } from "../src/index.ts";
import { Scene3D, Sample, ChannelPath } from "../add3d/src/scene.ts";
import { Player3D } from "../add3d/src/player.ts";
import { ProgramTexts } from "../add3d/src/renderer.ts";

declare const CanvasKitInit: (o: { locateFile: () => string }) => Promise<any>;
const ROOT = process.cwd();
let failures = 0;
const check = (name: string, ok: boolean, detail = "") => { if (!ok) failures++; console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail ? ` (${detail})` : ""}`); };
const text = (s: string) => new TextEncoder().encode(s);
const floats = (v: number[]) => new Uint8Array(new Float32Array(v).buffer);
const error = (f: () => unknown) => { try { f(); return ""; } catch (e) { return e instanceof Error ? e.message : String(e); } };

(async () => {
  (Super as unknown as { CK: unknown }).CK = await CanvasKitInit({ locateFile: () => `${ROOT}/node_modules/canvaskit-wasm/bin/full/canvaskit.wasm` });

  // ---- asset.rs ----
  const DOC = `{"asset":{"version":"2.0"},"buffers":[{"uri":"body.bin","byteLength":36}],"bufferViews":[{"buffer":0,"byteLength":36}],"accessors":[{"bufferView":0,"componentType":5126,"count":3,"type":"VEC3","min":[0,0,0],"max":[2,1,0]}],"meshes":[{"primitives":[{"attributes":{"POSITION":0}}]}],"nodes":[{"mesh":0}],"scenes":[{"nodes":[0]}],"scene":0}`;
  const bad = error(() => Scene3D.Load(text(DOC.replace(`"count":3`, `"count":4`)), () => new Uint8Array(36)));
  check("an accessor outside its view is refused before reading", bad.includes("accessor 0 outside view 0"), bad);
  const make = (x: number) => Scene3D.Load(text(DOC), (name) => (name === "body.bin" ? floats([0, 0, 0, x, 0, 0, 0, 1, 0]) : undefined));
  check("resources belong to each asset", make(1).Meshes[0][0].Positions[3] === 1 && make(2).Meshes[0][0].Positions[3] === 2);
  check("a missing resource names it", error(() => Scene3D.Load(text(DOC), () => undefined)).includes("body.bin"));
  check("a short resource says the bytes", error(() => Scene3D.Load(text(DOC), () => new Uint8Array(12))).includes("36 bytes"));
  const image = `{"asset":{"version":"2.0"},"images":[{"uri":"grain.jpg"}]}`;
  check("an image that does not decode says so", error(() => Scene3D.Load(text(image), () => text("broken"))).includes("cannot decode"));
  check("a missing image names it", error(() => Scene3D.Load(text(image), () => undefined)).includes("grain.jpg"));
  const sparseDoc = `{"asset":{"version":"2.0"},"buffers":[{"uri":"s.bin","byteLength":28}],"bufferViews":[{"buffer":0,"byteLength":2},{"buffer":0,"byteOffset":4,"byteLength":24}],"accessors":[{"componentType":5126,"count":3,"type":"VEC3","min":[0,0,0],"max":[2,1,0],"sparse":{"count":2,"indices":{"bufferView":0,"componentType":5121},"values":{"bufferView":1}}}],"meshes":[{"primitives":[{"attributes":{"POSITION":0}}]}],"nodes":[{"mesh":0}],"scenes":[{"nodes":[0]}],"scene":0}`;
  const sparseBytes = new Uint8Array(28); sparseBytes.set([1, 2], 0); sparseBytes.set(floats([2, 0, 0, 0, 1, 0]), 4);
  const sparse = [...Scene3D.Load(text(sparseDoc), () => sparseBytes).Meshes[0][0].Positions];
  check("sparse positions start at zero and take the substitutions", sparse.join() === [0, 0, 0, 2, 0, 0, 0, 1, 0].join(), sparse.join());

  // ---- finishes.rs ----
  const file = `{"asset":{"version":"2.0"},"extensionsUsed":["KHR_materials_variants","KHR_texture_transform"],"extensionsRequired":["KHR_materials_variants","KHR_texture_transform"],"extensions":{"KHR_materials_variants":{"variants":[{"name":"Cobalt"},{"name":"Gold"}]}},"buffers":[{"uri":"data:application/octet-stream;base64,AAAAAAAAAAAAAAAAAACAPwAAAAAAAAAAAAAAAAAAgD8AAAAAAAAAAAAAAAAAAIA/AAAAAAAAAAAAAIA/","byteLength":60}],"bufferViews":[{"buffer":0,"byteLength":36},{"buffer":0,"byteOffset":36,"byteLength":24}],"accessors":[{"bufferView":0,"componentType":5126,"type":"VEC3","count":3,"min":[0,0,0],"max":[1,1,0]},{"bufferView":1,"componentType":5126,"type":"VEC2","count":3}],"nodes":[{"mesh":0}],"scenes":[{"nodes":[0]}],"scene":0,"images":[{"uri":"data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFgAI/ScL6WQAAAABJRU5ErkJggg=="}],"textures":[{"source":0}],"materials":[{"name":"Original"},{"name":"Blue","pbrMetallicRoughness":{"baseColorTexture":{"index":0,"extensions":{"KHR_texture_transform":{"texCoord":1,"rotation":1.5707963,"offset":[0.2,0.3],"scale":[0.5,0.25]}}}}}],"meshes":[{"primitives":[{"attributes":{"POSITION":0,"TEXCOORD_1":1},"material":0,"extensions":{"KHR_materials_variants":{"mappings":[{"material":1,"variants":[0]}]}}},{"attributes":{"POSITION":0},"material":0}]}]}`;
  check("finish names in the author's order", Scene3D.VariantNames(text(file)).join() === "Cobalt,Gold");
  const blue = Scene3D.Load(text(file), undefined, "Cobalt"), gold = Scene3D.Load(text(file), undefined, "Gold");
  check("a finish swaps a primitive's material", blue.Meshes[0][0].Material === 1 && blue.Meshes[0][1].Material === 0 && gold.Meshes[0][0].Material === 0);
  const uv = [...blue.Meshes[0][0].Uvs], want = [0.2, 0.3, 0.2, 0.8, -0.05, 0.3];
  check("the finish's texture transform moves its UVs", uv.every((v, i) => Math.abs(v - want[i]) < 1e-5), uv.map((v) => v.toFixed(3)).join());
  check("an unknown finish is refused", error(() => Scene3D.Load(text(file), undefined, "unknown")).includes("unknown variant"));

  // ---- scene.rs material tests ----
  const mat = (ext: string, body: string) => Scene3D.Load(text(`{"asset":{"version":"2.0"},"extensionsUsed":["${ext}"],"materials":[{"extensions":{${body}}},{}]}`)).Materials;
  const coat = mat("KHR_materials_clearcoat", `"KHR_materials_clearcoat":{"clearcoatFactor":0.8,"clearcoatRoughnessFactor":0.1}`);
  check("a clear-coat material keeps its lacquer", coat[0].Maps!.Clearcoat.join() === "0.8,0.1" && coat[1].Maps!.Clearcoat.join() === "0,0");
  const brushed = mat("KHR_materials_anisotropy", `"KHR_materials_anisotropy":{"anisotropyStrength":0.6,"anisotropyRotation":1.5}`);
  check("a brushed material keeps its anisotropy", brushed[0].Maps!.Anisotropy.join() === "0.6,1.5" && brushed[1].Maps!.Anisotropy.join() === "0,0");
  const glass = Scene3D.Load(text(`{"asset":{"version":"2.0"},"materials":[{"extensions":{"KHR_materials_transmission":{"transmissionFactor":1.0},"KHR_materials_ior":{"ior":1.77},"KHR_materials_volume":{"thicknessFactor":0.002}}},{}]}`)).Materials;
  check("glass keeps transmission, ior and thickness, and draws blended", glass[0].Maps!.Transmission.join() === "1,1.77,0.002" && glass[0].Blend && glass[1].Maps!.Transmission.join() === "0,1.5,0" && !glass[1].Blend);
  const plain = Scene3D.Load(text(`{"asset":{"version":"2.0"},"materials":[{"alphaMode":"MASK","pbrMetallicRoughness":{"metallicFactor":0.25},"emissiveFactor":[1,0.5,0],"extensions":{"KHR_materials_emissive_strength":{"emissiveStrength":2}}},{}]}`)).Materials;
  check("metallic, emissive strength and mask as glTF says", plain[0].Maps!.Metallic === 0.25 && plain[0].Maps!.Emissive.join() === "2,1,0" && plain[0].Mask === 0.5 && plain[1].Maps!.Metallic === 1 && plain[1].Mask === undefined);
  const texts = ProgramTexts(64, true, true);
  check("programs take Rust's texts with skin, cut, morphs, instancing and the pan", texts.Vs.includes("#define DUI_SKINNED") && texts.Fs.includes("#define DUI_CUT") && texts.Vs.includes("#define DUI_MORPH") && texts.Vs.includes("dui_batch") && texts.Fs.includes("if (false)") && !texts.Vs.includes("//DUI_SLOTS"));

  // ---- morph.rs ----
  const c = { Node: 0, Path: ChannelPath.Weights, Step: false, Times: new Float32Array([0, 1]), Values: new Float32Array([0, 0, 0, 0, 1, 2, 3, 4]) };
  const four = new Float32Array(4); Sample(c, 0.5, 4, four, 0);
  check("four weights are not quaternions", [...four].join() === "0.5,1,1.5,2", [...four].join());
  const morphDoc = `{"asset":{"version":"2.0"},"buffers":[{"uri":"p.bin","byteLength":36}],"bufferViews":[{"buffer":0,"byteLength":36}],"accessors":[{"bufferView":0,"componentType":5126,"count":3,"type":"VEC3","min":[0,0,0],"max":[1,1,0]}],"meshes":[{"weights":[0.5],"primitives":[{"attributes":{"POSITION":0},"targets":[{"POSITION":0}]}]}],"nodes":[{"mesh":0},{"mesh":0,"weights":[0]},{"mesh":0,"weights":[-0.25]},{"mesh":0,"weights":[0.5]}],"scenes":[{"nodes":[0,1,2,3]}],"scene":0}`;
  const tri = floats([0, 0, 0, 1, 0, 0, 0, 1, 0]);
  const a = Scene3D.Load(text(morphDoc), () => tri);
  const x = (i: number) => a.Meshes[a.Nodes[i].Mesh][0].Positions[3];
  check("rest weights bake into the mesh, per node", [x(0), x(1), x(2), x(3)].join() === "1.5,1,0.75,1.5", [x(0), x(1), x(2), x(3)].join());
  check("nodes with the same weights share one mesh", a.Nodes[0].Mesh === a.Nodes[3].Mesh);
  check("the box counts the baked shape", a.BoundsMax[0] === 1.5, `${a.BoundsMax[0]}`);
  check("weights that do not match the targets are refused", error(() => Scene3D.Load(text(morphDoc.replace("[0.5]", "[0.5,1]")), () => tri)) !== "");

  const dir = `${ROOT}/dev/fixtures/add3d`;
  const strap = Scene3D.Load(new Uint8Array(readFileSync(`${dir}/strap.gltf`)), (name) => (name === "strap.bin" ? new Uint8Array(readFileSync(`${dir}/strap.bin`)) : name === "leather.jpg" ? new Uint8Array(readFileSync(`${ROOT}/samples/add3d/public/assets/leather.jpg`)) : undefined));
  const flex = strap.AnimationNamed("Flex");
  check("the strap has its animated shape keys", flex >= 0 && strap.MorphSurfaces.size > 0, `${strap.MorphSurfaces.size} surfaces`);
  const p = new Player3D(strap);
  p.PoseAt(flex, 0.42); const r1 = p.Morphs(strap);
  p.PoseAt(flex, 0.96); const r2 = p.Morphs(strap);
  check("at rest a pose has no weights, flexed it has", r1 === undefined && Math.abs((r2?.get(0)?.[0] ?? 0) + 1) < 1e-5, `${r2?.get(0)?.[0]}`);
  p.PoseAt(flex, 1.32); const r3 = p.Morphs(strap);
  p.PoseAt(flex, 1.6); const r4 = p.Morphs(strap);
  check("between keys the weight is sampled; back at rest none", (r3?.get(1)?.[0] ?? 0) > 0 && r4 === undefined);
  p.PoseAt(flex, 0.96); p.Hold(flex); p.Advance(strap, 0.125);
  const fading = p.Morphs(strap);
  check("a cross-fade from a flexed pose still has its in-between shape", (fading?.get(0)?.[0] ?? 0) < 0, `${fading?.get(0)?.[0]}`);

  // rays meet the morphed surface (different players keep their own shapes)
  const hitAt = (seconds: number) => {
    const q = new Player3D(strap); q.PoseAt(flex, seconds);
    const local = new Float32Array(strap.Nodes.length * 10); q.Locals(strap, local);
    const pose = new Float32Array(strap.Nodes.length * 16); strap.World(local, pose, new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]));
    const m = pose.subarray(16, 32);
    const from: [number, number, number] = [m[0] * 0.2 + m[8] + m[12], m[1] * 0.2 + m[9] + m[13], m[2] * 0.2 + m[10] + m[14]];
    const d: [number, number, number] = [-m[8], -m[9], -m[10]];
    return strap.RayHit(pose, [false, false], [], from, d, q.Morphs(strap))?.Distance ?? NaN;
  };
  const rest = hitAt(0.42), flexed = hitAt(0.96);
  check("a ray meets the morphed surface", Math.abs(rest - flexed) > 1e-3, `rest ${rest.toFixed(4)}, flexed ${flexed.toFixed(4)}`);

  // ---- COLOR_0 (DrawnUI for Rust 7c872f9): bytes as parts of their range, RGB with alpha 1; a program without instancing draws them ----
  {
    const colored = (type: string, count: number, componentType: number, data: Uint8Array, normalized = true) => {
      const body = new Uint8Array(36 + data.length);
      body.set(floats([0, 0, 0, 1, 0, 0, 0, 1, 0]));
      body.set(data, 36);
      const doc = DOC.replace(`"byteLength":36}],"bufferViews":[{"buffer":0,"byteLength":36}]`, `"byteLength":${body.length}}],"bufferViews":[{"buffer":0,"byteLength":36},{"buffer":0,"byteOffset":36,"byteLength":${data.length}}]`)
        .replace(`"max":[2,1,0]}]`, `"max":[2,1,0]},{"bufferView":1,"componentType":${componentType},"count":${count},"type":"${type}"${normalized ? `,"normalized":true` : ""}}]`)
        .replace(`{"POSITION":0}`, `{"POSITION":0,"COLOR_0":1}`);
      return Scene3D.Load(text(doc), () => body).Meshes[0][0].Colors;
    };
    const rgb = colored("VEC3", 3, 5121, new Uint8Array([255, 0, 0, 0, 255, 0, 0, 0, 255, 0, 0, 0]));
    check("COLOR_0 bytes read as parts of their range, RGB with alpha 1", Array.from(rgb).join(",") === "1,0,0,1,0,1,0,1,0,0,1,1", Array.from(rgb).join(","));
    const rgba = colored("VEC4", 3, 5126, floats([0.5, 0.5, 0.5, 0.25, 1, 1, 1, 1, 0, 0, 0, 1]));
    check("COLOR_0 floats kept with their alpha", Math.abs(rgba[3] - 0.25) < 1e-6 && rgba[4] === 1);
    check("a wrong COLOR_0 count is refused", error(() => colored("VEC3", 2, 5121, new Uint8Array(8))).includes("COLOR_0"));
    const one = ProgramTexts(64, false, false, undefined, 0, false, false, true).Vs;
    check("vertex colors draw with the program for one surface", !one.includes("#define DUI_INSTANCING") && one.includes("v_color = a_color") && ProgramTexts(64, false, false).Vs.includes("#define DUI_INSTANCING"));
  }

  console.log(failures ? `FAIL: ${failures} checks` : "OK: glTF resources, finishes and shape keys as DrawnUI for Rust");
  process.exit(failures ? 1 : 0);
})();
