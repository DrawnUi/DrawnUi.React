// Levels of detail: simpler index lists of a model's primitives for when it is small on screen, made between frames
// after the model loads (DrawnUi.Net Lod3D.cs, DrawnUI for Rust lod.rs). A level keeps the primitive's vertices and
// drops triangles (meshoptimizer's simplifier, given by the app as Codecs3D.Simplifier), so it draws from the same
// vertex buffers with its own indices.
import { Codecs3D } from "./codecs";
import type { Primitive3D, Scene3D } from "./scene";

/** One simpler version of a primitive: its triangles and how far, at most, its surface moved, in mesh units. */
export interface Level3D { Indices: Uint32Array; Error: number }

/** Levels per primitive, each about half the triangles of the one before. */
const LEVELS = 3;
/** Primitives with fewer triangles get no levels (they cost little as they are). */
const MIN_TRIANGLES = 256;
/** How much the shading inputs count against moving the surface: normals, texture coordinates. */
const WEIGHTS = [0.5, 0.5, 0.5, 1, 1];

const started = new WeakSet<Scene3D>();

/**
 * Starts making the levels of the scene's primitives, once per scene, one primitive per task so frames run between
 * them. Skinned and morphed primitives get none: their vertices move where the simplifier does not see.
 */
export function StartLevels(scene: Scene3D): void {
  const simplifier = Codecs3D.Simplifier;
  if (!simplifier || started.has(scene)) return;
  started.add(scene);
  const jobs: Primitive3D[] = [];
  scene.Meshes.forEach((mesh, m) => mesh.forEach((p, k) => {
    if (!p.Skinned && !scene.MorphSurfaces.has(`${m}:${k}`) && p.Indices.length / 3 >= MIN_TRIANGLES && p.Normals.length === p.Positions.length) jobs.push(p);
  }));
  const next = () => {
    const p = jobs.shift();
    if (!p) return;
    try { p.Levels = MakeLevels(p); } catch (e) { console.warn(`add3d: levels of detail failed: ${(e as Error).message}`); }
    setTimeout(next, 0);
  };
  if (jobs.length) setTimeout(next, 0);
}

/** A primitive's levels, each simplified from the original to about half the triangles of the one before. */
export function MakeLevels(p: Primitive3D): Level3D[] {
  const s = Codecs3D.Simplifier!;
  const n = p.Positions.length / 3;
  const attributes = new Float32Array(n * 5);
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < n; i++) {
    attributes.set(p.Normals.subarray(i * 3, i * 3 + 3), i * 5);
    if (p.Uvs.length >= (i + 1) * 2) { attributes[i * 5 + 3] = p.Uvs[i * 2]; attributes[i * 5 + 4] = p.Uvs[i * 2 + 1]; }
    for (let c = 0; c < 3; c++) { const v = p.Positions[i * 3 + c]; lo[c] = Math.min(lo[c], v); hi[c] = Math.max(hi[c], v); }
  }
  p.Center = [(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2, (lo[2] + hi[2]) / 2];
  const scale = s.getScale(p.Positions, 3);
  const made: Level3D[] = [];
  let from = p.Indices.length;
  while (made.length < LEVELS) {
    // half the last level's triangles, simplified from the original (its quadrics kept; DrawnUi.Net)
    const target = Math.floor(from / 2 / 3) * 3;
    if (target / 3 < MIN_TRIANGLES / 2) break;
    const [indices, error] = s.simplifyWithAttributes(p.Indices, p.Positions, 3, attributes, 5, WEIGHTS, null, target, 1);
    // the simplifier stopped early (borders, seams): under a quarter fewer triangles
    if (indices.length * 4 > from * 3) break;
    made.push({ Indices: indices, Error: Math.max(made.length ? made[made.length - 1].Error : 0, error * scale) });
    from = indices.length;
  }
  return made;
}

/**
 * Which of `levels` a surface draws (0 = the original, k = levels[k - 1]): the simplest whose error stays under a pixel
 * on screen. `pixels` turns mesh units into pixels where the surface is; `held` is the level it drew last, kept until
 * the next one is clearly fine or this one no longer is (no flicker at the boundary).
 */
export function ChooseLevel(levels: readonly Level3D[], pixels: number, held: number): number {
  const px = (l: number) => (l === 0 ? 0 : levels[l - 1].Error * pixels);
  let l = Math.min(held, levels.length);
  while (l > 0 && px(l) >= 1) l--;
  while (l < levels.length && px(l + 1) < 0.8) l++;
  return l;
}

/**
 * The level a surface draws in a pass (0 = in full), measured with the frame's camera `vp` (column-major) and size in
 * pixels in every pass; a shadow map takes one level simpler. `held` keeps each surface's last level.
 */
export function LevelOf(p: Primitive3D, pose: Float32Array, at: number, vp: Float32Array, w: number, h: number, shadow: boolean, held: Map<number, number>, key: number): number {
  const levels = p.Levels, c = p.Center;
  if (!levels?.length || !c) return 0;
  const o = at * 16;
  const x = pose[o] * c[0] + pose[o + 4] * c[1] + pose[o + 8] * c[2] + pose[o + 12];
  const y = pose[o + 1] * c[0] + pose[o + 5] * c[1] + pose[o + 9] * c[2] + pose[o + 13];
  const z = pose[o + 2] * c[0] + pose[o + 6] * c[1] + pose[o + 10] * c[2] + pose[o + 14];
  const clipW = vp[3] * x + vp[7] * y + vp[11] * z + vp[15];
  const scale = Math.max(Math.hypot(pose[o], pose[o + 1], pose[o + 2]), Math.hypot(pose[o + 4], pose[o + 5], pose[o + 6]), Math.hypot(pose[o + 8], pose[o + 9], pose[o + 10]));
  const perUnit = 0.5 * Math.max(w * Math.hypot(vp[0], vp[4], vp[8]), h * Math.hypot(vp[1], vp[5], vp[9])) / Math.max(Math.abs(clipW), 1e-6);
  const level = ChooseLevel(levels, perUnit * scale, held.get(key) ?? 0);
  if (!shadow) held.set(key, level);
  return shadow ? Math.min(level + 1, levels.length) : level;
}
