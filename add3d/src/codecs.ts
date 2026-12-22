// Optional decoders for compressed glTF, given by the app: the add-on ships none, so apps that load plain files pay
// nothing (DrawnUI for Rust: the ktx2 / meshopt features; DrawnUi.Net: the drawnui_codecs native library).
import type { Image3D } from "./scene";

/**
 * Decoders for compressed glTF files. Set once before loading such files:
 * - Meshopt (EXT_ / KHR_meshopt_compression): meshoptimizer's decoder, `Codecs3D.Meshopt = MeshoptDecoder.decodeGltfBuffer`
 *   after `await MeshoptDecoder.ready` (npm `meshoptimizer`). Without it such files fail to load, naming the extension.
 * - Simplifier (levels of detail): meshoptimizer's simplifier, `Codecs3D.Simplifier = MeshoptSimplifier` after
 *   `await MeshoptSimplifier.ready` (npm `meshoptimizer`). Each model's surfaces then get simpler versions, made between
 *   frames after it loads, drawn when the model is small on screen. Without it every surface draws in full.
 * - Ktx2 (KHR_texture_basisu): a KTX2 / Basis Universal image to RGBA8 (level 0, rows top down, unpremultiplied), for
 *   example through the Basis Universal transcoder. Without it the file's fallback image is used where it has one.
 */
export const Codecs3D: {
  Meshopt?: (target: Uint8Array, count: number, stride: number, source: Uint8Array, mode: string, filter: string) => void;
  Ktx2?: (bytes: Uint8Array) => Image3D | undefined;
  Simplifier?: {
    simplifyWithAttributes(indices: Uint32Array, positions: Float32Array, positionsStride: number, attributes: Float32Array, attributesStride: number,
      weights: number[], lock: Uint8Array | null, targetIndexCount: number, targetError: number): [Uint32Array, number];
    getScale(positions: Float32Array, stride: number): number;
  };
} = {};
