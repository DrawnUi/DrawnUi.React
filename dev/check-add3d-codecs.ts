// Compressed glTF as DrawnUI for Rust (meshopt.rs, basis.rs): Meshopt views decoded through the app's decoder, KTX2
// images through the app's transcoder with the core image as fallback. Usage: node dev/check.mjs dev/check-add3d-codecs.ts
import { MeshoptDecoder, MeshoptEncoder } from "meshoptimizer";
import { Scene3D } from "../add3d/src/scene.ts";
import { Codecs3D } from "../add3d/src/codecs.ts";
import { Super } from "../src/index.ts";

declare const CanvasKitInit: (o: { locateFile: () => string }) => Promise<any>;

let failures = 0;
const check = (name: string, ok: boolean, detail = "") => { if (!ok) failures++; console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail ? ` (${detail})` : ""}`); };
const throws = (f: () => unknown, text: string) => { try { f(); return false; } catch (e) { return (e as Error).message.includes(text); } };
const b64 = (bytes: Uint8Array) => `data:application/octet-stream;base64,${Buffer.from(bytes).toString("base64")}`;
const json = (root: object) => new TextEncoder().encode(JSON.stringify(root));

async function Main() {
(Super as unknown as { CK: unknown }).CK = await CanvasKitInit({ locateFile: () => `${process.cwd()}/node_modules/canvaskit-wasm/bin/full/canvaskit.wasm` });
await MeshoptEncoder.ready;
await MeshoptDecoder.ready;

// one quad: 4 positions, 6 indices
const positions = new Float32Array([0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0]);
const indices = new Uint32Array([0, 1, 2, 0, 2, 3]);
const vb = MeshoptEncoder.encodeGltfBuffer(new Uint8Array(positions.buffer), 4, 12, "ATTRIBUTES");
const ib = MeshoptEncoder.encodeGltfBuffer(new Uint8Array(indices.buffer), 6, 4, "TRIANGLES");
const compressed = new Uint8Array(vb.length + ib.length);
compressed.set(vb); compressed.set(ib, vb.length);

const Quad = (ext = "EXT_meshopt_compression", fallbackUri = true) => ({
  asset: { version: "2.0" },
  extensionsUsed: [ext], extensionsRequired: [ext],
  buffers: [{ byteLength: compressed.length, uri: b64(compressed) }, { byteLength: 72, ...(fallbackUri ? {} : {}), extensions: { [ext]: { fallback: true } } }],
  bufferViews: [
    { buffer: 1, byteOffset: 0, byteLength: 48, byteStride: 12, extensions: { [ext]: { buffer: 0, byteOffset: 0, byteLength: vb.length, byteStride: 12, count: 4, mode: "ATTRIBUTES" } } },
    { buffer: 1, byteOffset: 48, byteLength: 24, extensions: { [ext]: { buffer: 0, byteOffset: vb.length, byteLength: ib.length, byteStride: 4, count: 6, mode: "TRIANGLES" } } },
  ],
  accessors: [
    { bufferView: 0, componentType: 5126, count: 4, type: "VEC3", min: [0, 0, 0], max: [1, 1, 0] },
    { bufferView: 1, componentType: 5125, count: 6, type: "SCALAR" },
  ],
  meshes: [{ primitives: [{ attributes: { POSITION: 0 }, indices: 1 }] }],
  nodes: [{ mesh: 0 }], scenes: [{ nodes: [0] }], scene: 0,
});

Codecs3D.Meshopt = undefined;
check("Meshopt without a decoder: fails naming the extension and the fix", throws(() => Scene3D.Load(json(Quad())), "Codecs3D.Meshopt"));

Codecs3D.Meshopt = MeshoptDecoder.decodeGltfBuffer;
for (const ext of ["EXT_meshopt_compression", "KHR_meshopt_compression"]) {
  const scene = Scene3D.Load(json(Quad(ext)));
  const p = scene.Meshes[0]?.[0];
  check(`${ext}: positions and indices decoded`, !!p && Array.from(p.Positions).join() === Array.from(positions).join() && Array.from(p.Indices).join() === Array.from(indices).join());
}

const bad = Quad();
(bad.bufferViews[0].extensions as any).EXT_meshopt_compression.count = 5;
check("Meshopt: count against the view length checked", throws(() => Scene3D.Load(json(bad)), "inconsistent stride or count"));
const truncated = Quad();
(truncated.bufferViews[1].extensions as any).EXT_meshopt_compression.byteLength = ib.length + 999;
check("Meshopt: truncated compressed data refused", throws(() => Scene3D.Load(json(truncated)), "truncated compressed data"));
const color = Quad();
(color.bufferViews[0].extensions as any).EXT_meshopt_compression.filter = "COLOR";
check("Meshopt: the COLOR filter only under KHR", throws(() => Scene3D.Load(json(color)), "invalid filter"));
const both = Quad();
(both.bufferViews[0].extensions as any).KHR_meshopt_compression = (both.bufferViews[0].extensions as any).EXT_meshopt_compression;
check("Meshopt: a view with both extensions refused", throws(() => Scene3D.Load(json(both)), "ambiguous meshopt view 0"));

// KTX2: one texture with a KTX2 source (image 1) and a core fallback (image 0)
const png1 = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==", "base64");
const fakeKtx = new Uint8Array([0xab, 0x4b, 0x54, 0x58, 1, 2, 3]);
let asked: string[] = [];
const Textured = (required: boolean) => ({
  asset: { version: "2.0" },
  extensionsUsed: ["KHR_texture_basisu"], ...(required ? { extensionsRequired: ["KHR_texture_basisu"] } : {}),
  images: required ? [{ uri: "tex.ktx2", mimeType: "image/ktx2" }] : [{ uri: "core.png" }, { uri: "tex.ktx2", mimeType: "image/ktx2" }],
  textures: [required ? { extensions: { KHR_texture_basisu: { source: 0 } } } : { source: 0, extensions: { KHR_texture_basisu: { source: 1 } } }],
  materials: [{ pbrMetallicRoughness: { baseColorTexture: { index: 0 } } }],
});
const resolve = (uri: string) => { asked.push(uri); return uri === "core.png" ? new Uint8Array(png1) : fakeKtx; };

Codecs3D.Ktx2 = undefined;
check("KTX2 required, no transcoder: fails naming the fix", throws(() => Scene3D.Load(json(Textured(true)), resolve), "Codecs3D.Ktx2"));

Codecs3D.Ktx2 = (bytes) => (bytes[0] === 0xab ? { Rgba: new Uint8Array([10, 20, 30, 255, 40, 50, 60, 255, 1, 2, 3, 255, 4, 5, 6, 255]), Width: 2, Height: 2 } : undefined);
asked = [];
let scene = Scene3D.Load(json(Textured(false)), resolve);
check("KTX2 with a transcoder: only the KTX2 image fetched, the fallback skipped", asked.join() === "tex.ktx2", asked.join());
check("KTX2 with a transcoder: the material shows the transcoded image", scene.Images[1]?.Width === 2 && scene.Images[1].Rgba[0] === 10 && scene.Materials[0]?.Texture === 1, `texture ${scene.Materials[0]?.Texture}`);
scene = Scene3D.Load(json(Textured(true)), resolve);
check("KTX2 required with a transcoder: loads", scene.Images[0]?.Height === 2);
Codecs3D.Ktx2 = () => undefined;
check("KTX2 the transcoder refuses: an error naming the image", throws(() => Scene3D.Load(json(Textured(true)), resolve), "tex.ktx2"));

Codecs3D.Ktx2 = undefined;
asked = [];
scene = Scene3D.Load(json(Textured(false)), resolve);
check("KTX2 optional, no transcoder: the core image used, the KTX2 never fetched", asked.join() === "core.png" && scene.Images[0]?.Width === 1, asked.join());

Codecs3D.Meshopt = undefined;
if (failures) { console.log(`${failures} FAILED`); process.exit(1); }
console.log("OK: compressed glTF as DrawnUI for Rust");
}
void Main();
