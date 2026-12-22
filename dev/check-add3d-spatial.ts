// add3d objects in 3D (DrawnUi.Rust add3d-alpha 85da86c layer.rs attach test, .NET SkiaScene3D.Spatial), checked in
// Node (`npm run check:add3d-spatial`): a free camera, transforms, objects hanging from another object's node and
// following its pose, loops refused, a hidden parent hiding its child, removing or replacing a parent leaving the child
// where it was.
import { Super } from "../src/index.ts";
import { SkiaScene3D } from "../add3d/src/SkiaScene3D.ts";
import { Mesh3D, Model3D } from "../add3d/src/shapes.ts";

declare const CanvasKitInit: (o: { locateFile: () => string }) => Promise<any>;
const ROOT = process.cwd();
let failures = 0;
const check = (name: string, ok: boolean, detail = "") => { if (!ok) failures++; console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail ? ` (${detail})` : ""}`); };
const near = (a: number | undefined, b: number) => a !== undefined && Math.abs(a - b) < 1e-4;

(async () => {
  (Super as unknown as { CK: unknown }).CK = await CanvasKitInit({ locateFile: () => `${ROOT}/node_modules/canvaskit-wasm/bin/full/canvaskit.wasm` });
  const base = new Model3D().Part("case", Mesh3D.Cuboid(0.5, 0.5, 0.5), "#808080").Part("socket", Mesh3D.Sphere(0.05), "#808080").At(1, 0, 0).Inside("case");
  const strap = new Model3D().Part("link", Mesh3D.Cuboid(0.3, 0.3, 0.3), "#c04040");
  const m = new SkiaScene3D().Model("base", base).Model("strap", strap);
  (m as unknown as { SizeInPoints: () => { W: number; H: number } }).SizeInPoints = () => ({ W: 100, H: 100 });
  m.Camera = { Position: [0, 0, 10], LookAt: [0, 0, 0], FovDeg: 30, Near: 0.1, Far: 100 };

  check("AddXyz places objects", m.AddXyz("band", "strap", [0, 0, 0.5]) && m.AddXyz("watch", "base", [-1, 0, 0]));
  check("an unknown node is refused", !m.Attach("band", "watch", "unknown"));
  check("attach to a node", m.Attach("band", "watch", "socket"));
  check("a loop is refused", !m.Attach("watch", "band"));
  check("a scale of 0 is refused", !m.SetTransform("band", [0, 0, 0], [0, 0, 0], [0, 0, 0]));
  const t0 = m.WorldTransform("band");
  check("the child hangs from the parent's node", near(t0?.[12], 0) && near(t0?.[14], 0.5), `${t0?.[12]}, ${t0?.[14]}`);
  check("the camera sees the child in the middle", m.HitTest(50, 50)?.Object === "band", m.HitTest(50, 50)?.Object);
  m.SetVisible("watch", false);
  check("a hidden parent hides its child", m.HitTest(50, 50) === undefined);
  m.SetVisible("watch", true);
  check("a node pose moves the child", m.SetNodePose("watch", "socket", [2, 0, 0]) && near(m.WorldTransform("band")?.[12], 1));
  check("NodeWorldTransform includes the pose", near(m.NodeWorldTransform("watch", "socket")?.[12], 1));
  m.SetTransform("watch", [0, 0, 0], [0, 0, 90], [2, 2, 2]);
  const before = m.WorldTransform("band")!;
  check("the parent's turn and scale carry the child", near(before[13], 4), `${before[13]}`);
  check("removing the parent keeps the child where it was", m.Remove("watch") && [...m.WorldTransform("band")!].every((v, i) => near(v, before[i])));
  check("a free child cannot be detached", !m.Detach("band"));
  m.AddXyz("watch", "base", [0, 0, 0]);
  check("attach to the origin, detach", m.Attach("band", "watch") && m.Detach("band"));
  check("attach again", m.Attach("band", "watch", "socket"));
  m.AddXyz("watch", "strap", [0, 0, 0]);
  check("replacing the parent detaches the child", !m.Detach("band") && m.WorldTransform("band") !== undefined);
  check("SetNodePose(undefined, undefined) clears", m.SetNodePose("watch", "link", [1, 0, 0]) && m.SetNodePose("watch", "link"));

  console.log(failures ? `FAIL: ${failures} checks` : "OK: objects placed, attached and posed in 3D as DrawnUI for Rust and .NET");
  process.exit(failures ? 1 : 0);
})();
