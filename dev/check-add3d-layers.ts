// add3d layer mixing (DrawnUi.Rust 3564d5d player.rs Mix tests, .NET eb200faad Player3DTests), checked in Node
// (`npm run check:add3d-layers`) on the gallery dragon flying idle with a punch layered over it at 0.4 s: a masked layer
// moves only its bones, half weight lands halfway, an additive layer equals below * (first^-1 * now) (+ for translation
// and scale), and at its first frame an additive layer changes nothing.
import { readFileSync } from "node:fs";
import { Super } from "../src/index.ts";
import { LOCAL, Scene3D } from "../add3d/src/scene.ts";
import { Player3D, type LayerMix } from "../add3d/src/player.ts";
import { QuatMul, QuatSlerp } from "../add3d/src/math.ts";
import { SkiaModel3D } from "../add3d/src/SkiaModel3D.ts";

declare const CanvasKitInit: (o: { locateFile: () => string }) => Promise<any>;
const ROOT = process.cwd();
let failures = 0;
const check = (name: string, ok: boolean, detail = "") => { if (!ok) failures++; console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail ? ` (${detail})` : ""}`); };
type Pose = { T: number[]; R: number[]; S: number[] }[];

(async () => {
  (Super as unknown as { CK: unknown }).CK = await CanvasKitInit({ locateFile: () => `${ROOT}/node_modules/canvaskit-wasm/bin/full/canvaskit.wasm` });
  const scene = Scene3D.Shared(new Uint8Array(readFileSync(`${ROOT}/samples/add3d/public/assets/dragon.glb`))).Scene!;
  const punch = scene.AnimationNamed("CharacterArmature|Punch"), idleAnim = scene.AnimationNamed("CharacterArmature|Flying_Idle");
  check("the dragon has the punch and the flying idle", punch >= 0 && idleAnim >= 0);
  const n = scene.Nodes.length;
  const split = (local: Float32Array): Pose => Array.from({ length: n }, (_, i) => { const at = i * LOCAL; return { T: [...local.subarray(at, at + 3)], R: [...local.subarray(at + 3, at + 7)], S: [...local.subarray(at + 7, at + 10)] }; });
  const posed = (mix?: Partial<LayerMix>, time = 0.4): Pose => {
    const p = new Player3D(scene);
    p.Play(idleAnim); p.FadeNow(); p.AddLayer(punch);
    if (mix) Object.assign(p.Mix(punch), mix);
    p.Advance(scene, time);
    const local = new Float32Array(n * LOCAL); p.Locals(scene, local);
    return split(local);
  };
  const close = (a: number[], b: number[], e = 1e-4) => a.every((v, i) => Math.abs(v - b[i]) <= e);
  const same = (a: Pose[number], b: Pose[number]) => close(a.T, b.T) && close(a.S, b.S) && Math.abs(a.R.reduce((s, v, i) => s + v * b.R[i], 0)) > 1 - 1e-5;
  const lerp = (a: number[], b: number[], t: number) => a.map((v, i) => v + (b[i] - v) * t);

  const idle = posed({ Weight: 0 }), full = posed();
  const moved = [...Array(n).keys()].filter((i) => !same(idle[i], full[i]));
  check("the punch moves bones over the idle", moved.length > 2, `${moved.length} moved`);

  // masked: an arm (a moved bone with a parent) and everything under it
  const arm = moved.find((i) => scene.Nodes[i].Parent >= 0 && scene.Nodes[i].Name.includes("Arm"));
  if (arm === undefined) check("an arm moves", false);
  else {
    const mask = new Array<boolean>(n).fill(false); mask[arm] = true;
    for (const i of scene.Order) { const p = scene.Nodes[i].Parent; if (p >= 0 && mask[p]) mask[i] = true; }
    const masked = posed({ Mask: mask });
    const wrong = [...Array(n).keys()].filter((i) => !same(masked[i], mask[i] ? full[i] : idle[i]));
    check("a masked layer moves its bones and leaves the rest to the main animation", wrong.length === 0 && moved.some((i) => !mask[i]), `${scene.Nodes[arm].Name}, ${mask.filter(Boolean).length} nodes under it, wrong ${wrong.length}`);
  }

  // half weight
  const half = posed({ Weight: 0.5 });
  const halfWrong = [...Array(n).keys()].filter((i) => !same(half[i], { T: lerp(idle[i].T, full[i].T, 0.5), R: QuatSlerp(idle[i].R as never, full[i].R as never, 0.5), S: lerp(idle[i].S, full[i].S, 0.5) }));
  check("a layer at half weight lands halfway", halfWrong.length === 0, `wrong ${halfWrong.length}`);

  // additive: below + (now - first), below * (first^-1 * now)
  const added = posed({ Additive: true });
  const first = new Float32Array(n * LOCAL), now = new Float32Array(n * LOCAL);
  scene.Rest(first); scene.Apply({ Animation: punch, Time: 0, Looped: false }, first);
  scene.Rest(now); scene.Apply({ Animation: punch, Time: 0.4, Looped: true }, now);
  const f = split(first), w = split(now);
  let changed = 0;
  const addWrong = [...Array(n).keys()].filter((i) => {
    const want = { T: idle[i].T.map((v, k) => v + w[i].T[k] - f[i].T[k]), R: QuatMul(idle[i].R as never, QuatMul([-f[i].R[0], -f[i].R[1], -f[i].R[2], f[i].R[3]], w[i].R as never)), S: idle[i].S.map((v, k) => v + w[i].S[k] - f[i].S[k]) };
    if (!same(added[i], idle[i])) changed++;
    return !same(added[i], want);
  });
  check("an additive layer adds its change from its first frame", addWrong.length === 0 && changed > 2, `wrong ${addWrong.length}, changed ${changed}`);

  // at its first frame an additive layer changes nothing
  const p = new Player3D(scene); p.Play(idleAnim); p.FadeNow();
  const base = new Float32Array(n * LOCAL); p.Locals(scene, base);
  p.AddLayer(punch); p.Mix(punch).Additive = true;
  const at0 = new Float32Array(n * LOCAL); p.Locals(scene, at0);
  const b = split(base), a = split(at0);
  check("at its first frame an additive layer changes nothing", [...Array(n).keys()].every((i) => same(a[i], b[i])));

  // the control's API: false for a missing animation or node, an empty list lifts the mask
  {
    const m = new SkiaModel3D(new Uint8Array(readFileSync(`${ROOT}/samples/add3d/public/assets/dragon.glb`)));
    const mix = () => (m as unknown as { player: Player3D }).player.Mix(punch);
    const ok = m.PlayLayer("CharacterArmature|Punch") && m.SetLayerMask("CharacterArmature|Punch", ["UpperArm.L"]);
    const under = mix().Mask?.filter(Boolean).length ?? 0;
    const lifted = m.SetLayerMask("CharacterArmature|Punch", []) && mix().Mask === undefined;
    const missing = !m.SetLayerMask("CharacterArmature|Punch", ["NoSuchBone"]) && !m.SetLayerMask("NoSuchAnimation", ["UpperArm.L"]) && !m.SetLayerWeight("NoSuchAnimation", 0.5) && !m.SetLayerAdditive("NoSuchAnimation", true);
    const set = m.SetLayerWeight("CharacterArmature|Punch", 2) && mix().Weight === 1 && m.SetLayerAdditive("CharacterArmature|Punch", true) && mix().Additive;
    check("SetLayerMask / SetLayerWeight / SetLayerAdditive: kept per animation, an empty mask lifts it, missing names give false", ok && under === 18 && lifted && missing && set, `under ${under}, lifted ${lifted}, missing ${missing}, set ${set}`);
    // NodePosition (DrawnUi.Net): a node's place in the scene's units, moved by SetNodeTranslation at the root
    const root = m.NodeNames[0], was = m.NodePosition(root);
    m.SetNodeTranslation(root, 3, 4, 5);
    const now = m.NodePosition(root);
    check("NodePosition: where a node is, undefined for none such", !!was && m.NodePosition("NoSuchNode") === undefined && !!now && now.every((v, i) => Math.abs(v - [3, 4, 5][i]) < 1e-4), JSON.stringify(now));
  }

  console.log(failures ? `FAIL: ${failures} checks` : "OK: add3d layers mix by mask, weight and as additive");
  process.exit(failures ? 1 : 0);
})();
