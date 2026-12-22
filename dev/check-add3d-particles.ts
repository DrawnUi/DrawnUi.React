// Particles3D as DrawnUI for Rust's particles.rs tests, checked in Node (`npm run check:add3d-particles`): the mesh is kept
// while only motion changes, quads face the camera (a drop along its fall), confetti and fire get their own slots, fire
// rises from a column on the scene's floor, joined kinds read inputs of their own, at most MAX_PARTICLE_KINDS sets.
import { Super } from "../src/index.ts";
import { BuildParticleSets, FaceParticles, MAX_PARTICLE_KINDS, MergedParticleUniforms, ParticleKind, ParticleMaterials, Particles3D } from "../add3d/src/particles.ts";
import { Slot } from "../add3d/src/sksl.ts";

declare const CanvasKitInit: (o: { locateFile: () => string }) => Promise<any>;
let failures = 0;
const check = (name: string, ok: boolean, detail = "") => { if (!ok) failures++; console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail ? ` (${detail})` : ""}`); };
const ID = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);

(async () => {
  (Super as unknown as { CK: unknown }).CK = await CanvasKitInit({ locateFile: () => `${process.cwd()}/node_modules/canvaskit-wasm/bin/full/canvaskit.wasm` });
  const lo: [number, number, number] = [0, 0, 0], hi: [number, number, number] = [100, 50, 100];

  const a = Particles3D.Snow(10).Build(lo, hi, undefined, 0);
  const b = Particles3D.Snow(10).Wind(5, 0).Build(lo, hi, a, 0);
  const c = Particles3D.Rain(10).Build(lo, hi, b, 0);
  check("the mesh is kept while only motion changes", a.Scene === b.Scene && b.Uniforms[2][1][1] === 5 && c.Scene !== a.Scene);
  FaceParticles(c, ID);
  check("a drop straight down, seen from the front: across the screen and up it", c.Uniforms[5][1][0] > 0 && c.Uniforms[6][1][1] > 0, JSON.stringify([c.Uniforms[5][1], c.Uniforms[6][1]]));
  const s = Particles3D.Snow(10).Size(2).Build(lo, hi, undefined, 0);
  FaceParticles(s, ID);
  check("a flake faces the camera", JSON.stringify([s.Uniforms[5][1], s.Uniforms[6][1]]) === "[[1,0,0],[0,1,0]]", JSON.stringify([s.Uniforms[5][1], s.Uniforms[6][1]]));
  check("10 particles on a 4 x 4 grid", c.Uniforms[3][1][2] === 4);

  const conf = Particles3D.Confetti(10).Build(lo, hi, a, 0);
  FaceParticles(conf, ID);
  check("confetti: own mesh, color slot, flat strips", conf.Scene !== a.Scene && !!conf.Materials[0].Slots![Slot.Color] && !ParticleMaterials(ParticleKind.Snow, 0)[0].Slots![Slot.Color]
    && conf.Uniforms[4][1][1] === 2 && conf.Uniforms[5][1][0] > conf.Uniforms[6][1][1] * 2);

  const f = Particles3D.Fire(10).Build(lo, hi, undefined, 0);
  const sm = ParticleMaterials(ParticleKind.Smoke, 0)[0].Slots!;
  check("fire rises from a column on the floor and glows", JSON.stringify(f.Uniforms[0][1]) === "[40,0,40]" && f.Uniforms[1][1][0] === 20 && f.Uniforms[4][1][1] === ParticleKind.Fire
    && !!f.Materials[0].Slots![Slot.Glow] && !f.Materials[0].Slots![Slot.Color] && !sm[Slot.Glow] && !sm[Slot.Color], JSON.stringify(f.Uniforms[0][1]));

  const app = new Map([["iTint", [1]]]), cache = {};
  const one = [Particles3D.Snow(10).Opacity(0.5).Build(lo, hi, undefined, 0)];
  const m1 = MergedParticleUniforms(cache, app, one);
  const two = [Particles3D.Snow(10).Opacity(0.7).Build(lo, hi, undefined, 0)];
  const m2 = MergedParticleUniforms(cache, app, two);
  check("merged uniforms update in place", m1 === m2 && m2.size === 8 && JSON.stringify(m2.get("iParticleLook")) === "[0.7,0]");

  const p = Particles3D.Fire(30).Wind(1, 0).And(Particles3D.Smoke(20).And(Particles3D.Rain(10)));
  const sets = p.Sets().map((x) => `${ParticleKind[x.Kind]}:${x.Count}`).join(",");
  const built: ReturnType<Particles3D["Build"]>[] = [];
  BuildParticleSets(built, p, lo, hi, () => {});
  const text = (i: number) => built[i].Materials[0].Slots![Slot.Movement]!;
  const merged = MergedParticleUniforms({}, undefined, built);
  const many = Array.from({ length: 10 }).reduce<Particles3D>((q) => q.And(Particles3D.Rain(1)), Particles3D.Snow(1));
  check("joined kinds keep their settings and read their own inputs", sets === "Fire:30,Smoke:20,Rain:10" && built[0].Uniforms[0][0] === "iParticleLow" && built[1].Uniforms[2][0] === "iParticle2Motion"
    && built[2].Uniforms[6][0] === "iParticle3Up" && text(0).includes("iParticleLow") && !text(0).includes("iParticle2") && text(1).includes("iParticle2Low") && !text(1).includes("iParticleLow")
    && merged.size === 21 && many.Sets().length === MAX_PARTICLE_KINDS, sets);

  console.log(failures ? `FAIL: ${failures} checks` : "OK: add3d particles build, face the camera and join as DrawnUI for Rust's");
  process.exit(failures ? 1 : 0);
})();
