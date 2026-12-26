// add3d objects in 3D (DrawnUi.Rust add3d-alpha 85da86c layer.rs attach test, .NET SkiaScene3D.Spatial), checked in
// Node (`npm run check:add3d-spatial`): a free camera, transforms, objects hanging from another object's node and
// following its pose, loops refused, a hidden parent hiding its child, removing or replacing a parent leaving the child
// where it was.
import { Super } from "../src/index.ts";
import { SkiaScene3D } from "../add3d/src/SkiaScene3D.ts";
import { Mesh3D, Model3D } from "../add3d/src/shapes.ts";
import { Scene3D } from "../add3d/src/scene.ts";
import { WorldInstance } from "../add3d/src/instances.ts";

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
  check("selection outline: an object and a mesh node of it", m.SetSelectionOutline({ Object: "watch", Node: "socket" }, 2) && m.SetSelectionOutline({ Object: "band" }, 2));
  check("selection outline: unknown object, unknown node or no width refused", !m.SetSelectionOutline({ Object: "nope" }) && !m.SetSelectionOutline({ Object: "watch", Node: "nope" }) && !m.SetSelectionOutline({ Object: "watch" }, 0));
  check("selection outline: undefined puts back the layer's outline", m.SetSelectionOutline(undefined));
  check("attach to a node", m.Attach("band", "watch", "socket"));
  check("a loop is refused", !m.Attach("watch", "band"));
  check("a scale of 0 is refused", !m.SetTransform("band", [0, 0, 0], [0, 0, 0], [0, 0, 0]));
  const t0 = m.WorldTransform("band");
  check("the child hangs from the parent's node", near(t0?.[12], 0) && near(t0?.[14], 0.5), `${t0?.[12]}, ${t0?.[14]}`);
  check("the camera sees the child in the middle", m.HitTest(50, 50)?.Object === "band", m.HitTest(50, 50)?.Object);
  {
    // a hit's texture coordinate (iMouse of the shader slots): what the surface has at that very point
    const s = new Scene3D(), n = { Name: "n", Mesh: 0, Skin: -1 } as any;
    s.Nodes = [n]; s.Meshes = [[{ Material: -1, Skinned: false, VertexCount: 4, Positions: new Float32Array([0, 0, 0, 2, 0, 0, 2, 4, 0, 0, 4, 0]), Uvs: new Float32Array([0, 1, 1, 1, 1, 0, 0, 0]), Indices: new Uint32Array([0, 1, 2, 0, 2, 3]) } as any]];
    const pose = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 10, 0, 0, 1]);
    const at = (x: number, y: number) => s.UvAt(0, 0, pose, [10 + x, y, 5], [0, 0, -1]);
    const [a, b] = [at(1.5, 1), at(0.5, 3)];
    check("a hit's texture coordinate, in both triangles of a moved quad", near(a[0], 0.75) && near(a[1], 0.75) && near(b[0], 0.25) && near(b[1], 0.25), `${a} | ${b}`);
  }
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


  // instanced batches (DrawnUi.Net InstancedMesh3D): rules for what can be instanced and how a batch is moved
  const throws = (f: () => unknown) => { try { f(); return false; } catch { return true; } };
  check("a model with two nodes cannot be instanced", throws(() => m.AddInstances("x", "base", [{ X: 0, Y: 0, Size: 1 }])));
  check("an unknown model cannot be instanced", throws(() => m.AddInstances("x", "nope", [{ X: 0, Y: 0, Size: 1 }])));
  check("no copies is refused", throws(() => m.AddInstances("x", "strap", [])));
  check("a height of 0 is refused", throws(() => m.AddInstances("x", "strap", [{ X: 0, Y: 0, Size: 0 }])));
  const id = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 2, 0, 0, 1]);
  check("field and world copies are not mixed", throws(() => m.AddInstances("x", "strap", [{ X: 0, Y: 0, Size: 1 }, WorldInstance(id)])));
  check("a mirrored matrix is refused", throws(() => WorldInstance(new Float32Array([-1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]))));
  const batch = m.AddInstances("crowd", "strap", [{ X: 10, Y: 20, Size: 30 }, { X: 40, Y: 20, Size: 30, Color: "#ff0000" }]);
  check("a batch is an object by its name", batch.Count === 2 && m.ObjectNames.includes("crowd"));
  check("a batch moves through its copies only", !m.SetPosition("crowd", 1, 1) && !m.SetTransform("crowd", [0, 0, 0], [0, 0, 0], [1, 1, 1]) && !m.Attach("crowd", "band"));
  check("a field copy cannot become a world copy", throws(() => batch.Set(0, WorldInstance(id))));
  check("a negative wrap width is refused", throws(() => batch.PanX(1, 0, -1)));
  check("a batch is removed by its name", m.Remove("crowd"));

  console.log(failures ? `FAIL: ${failures} checks` : "OK: objects placed, attached and posed in 3D as DrawnUI for Rust and .NET");
  process.exit(failures ? 1 : 0);
})();
