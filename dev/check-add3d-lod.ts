// Levels of detail as DrawnUi.Net Lod3D and DrawnUI for Rust lod.rs: which level a surface draws, and levels made by
// meshoptimizer's simplifier (given by the app as Codecs3D.Simplifier). Run: node dev/check.mjs dev/check-add3d-lod.ts
import { MeshoptSimplifier } from "meshoptimizer";
import { Codecs3D } from "../add3d/src/codecs.ts";
import { ChooseLevel, LevelOf, MakeLevels, type Level3D } from "../add3d/src/lod.ts";
import { Primitive3D } from "../add3d/src/scene.ts";
import { Mesh3D } from "../add3d/src/shapes.ts";

let failures = 0;
const check = (name: string, ok: boolean, detail = "") => { if (!ok) failures++; console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail ? ` (${detail})` : ""}`); };

(async () => {
  // ---- lod.rs the_simplest_level_under_a_pixel_is_drawn_and_kept_near_the_boundary ----
  const level = (Error: number): Level3D => ({ Indices: new Uint32Array(0), Error });
  const levels = [level(0.01), level(0.02), level(0.04)];
  check("0.5 px: level 1", ChooseLevel(levels, 50, 0) === 1);
  check("far away: the simplest", ChooseLevel(levels, 10, 0) === 3);
  check("close: the original", ChooseLevel(levels, 200, 3) === 0);
  check("level 2 at 0.9 px kept when drawn", ChooseLevel(levels, 45, 2) === 2);
  check("level 2 at 0.9 px not taken from level 1", ChooseLevel(levels, 45, 1) === 1);

  // ---- lod.rs the_barrel_gets_levels_each_about_half_the_last (a fine sphere made in code) ----
  await MeshoptSimplifier.ready;
  Codecs3D.Simplifier = MeshoptSimplifier;
  const mesh = Mesh3D.Sphere(1, 96, 64);
  const p = new Primitive3D();
  p.Positions = new Float32Array(mesh.Positions);
  p.Normals = new Float32Array(mesh.Normals);
  p.Uvs = new Float32Array(mesh.Uvs);
  p.Indices = new Uint32Array(mesh.Indices);
  const made = (p.Levels = MakeLevels(p));
  check("a fine mesh gets at least two levels", made.length >= 2, `${made.length} levels of ${p.Indices.length / 3} triangles`);
  let last = p.Indices.length, rising = true, inside = true;
  for (const l of made) {
    rising &&= l.Indices.length * 4 <= last * 3 && l.Error > 0;
    inside &&= l.Indices.every((i) => i < p.Positions.length / 3);
    last = l.Indices.length;
  }
  check("each level under three quarters of the last, with an error", rising, made.map((l) => `${l.Indices.length / 3} tris, ${l.Error.toExponential(2)}`).join("; "));
  check("levels use the primitive's own vertices", inside);
  for (let i = 1; i < made.length; i++) if (made[i].Error < made[i - 1].Error) { check("errors never fall level to level", false); break; }

  // ---- the camera picks the level: close = in full, far = simpler, a shadow map one simpler ----
  const pose = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
  // a perspective camera looking down -z at distance d (column-major, as WebGL takes it)
  const camera = (d: number) => { const f = 1 / Math.tan(Math.PI / 8); return new Float32Array([f, 0, 0, 0, 0, f, 0, 0, 0, 0, -1, -1, 0, 0, d - 0.2, d]); };
  const held = new Map<number, number>();
  const near = LevelOf(p, pose, 0, camera(2), 800, 600, false, held, 0);
  const far = LevelOf(p, pose, 0, camera(400), 800, 600, false, new Map(), 0);
  check("close to the camera: in full", near === 0, `level ${near}`);
  check("far from the camera: simpler", far > 0, `level ${far}`);
  const shadow = LevelOf(p, pose, 0, camera(2), 800, 600, true, held, 0);
  check("a shadow map takes one simpler", shadow === Math.min(near + 1, made.length), `level ${shadow}`);

  console.log(failures ? `FAIL: ${failures} checks` : "OK: levels of detail as DrawnUi.Net and DrawnUI for Rust");
  process.exit(failures ? 1 : 0);
})();
