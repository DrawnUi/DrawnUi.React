// Mesh3D.Extrude cuts holes as the path's fill type says (DrawnUi.Rust d9d6fd6 an_o_is_cut_through_by_either_fill_rule,
// the_drawnui_wordmark_keeps_its_letters_open; DrawnUi.Net Shapes3DTests), checked in Node (`npm run check:add3d-extrude`):
// the front face covers exactly what Skia fills (Path.contains on a 120 x 120 grid, points near an edge skipped), every
// triangle faces the way its normals say, and a hole has its own walls facing into it.
import { readFileSync } from "node:fs";
import { Super } from "../src/index.ts";
import { Mesh3D } from "../add3d/src/shapes.ts";

declare const CanvasKitInit: (o: { locateFile: () => string }) => Promise<any>;
const ROOT = process.cwd();
let failures = 0;
const check = (name: string, ok: boolean, detail = "") => { if (!ok) failures++; console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail ? ` (${detail})` : ""}`); };

/** Every triangle faces the way its first vertex's normal says (outward, seen from outside). */
function facesOutward(m: Mesh3D): boolean {
  const P = (i: number) => [m.Positions[i * 3], m.Positions[i * 3 + 1], m.Positions[i * 3 + 2]];
  for (let t = 0; t < m.Indices.length; t += 3) {
    const a = P(m.Indices[t]), b = P(m.Indices[t + 1]), c = P(m.Indices[t + 2]);
    const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
    const f = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
    const len = Math.hypot(f[0], f[1], f[2]), n = m.Indices[t] * 3;
    if (len >= 1e-9 && f[0] * m.Normals[n] + f[1] * m.Normals[n + 1] + f[2] * m.Normals[n + 2] <= 0) return false;
  }
  return true;
}

(async () => {
  const CK = await CanvasKitInit({ locateFile: () => `${ROOT}/node_modules/canvaskit-wasm/bin/full/canvaskit.wasm` });
  (Super as unknown as { CK: unknown }).CK = CK;

  /** The front face covers exactly what Skia fills: grid points away from the edges are under a front triangle when the path contains them, and only then. */
  const frontMatchesFill = (path: any, depth: number): string | null => {
    const mesh = Mesh3D.Extrude(path, depth);
    const b = path.getBounds(), cx = (b[0] + b[2]) / 2, cy = (b[1] + b[3]) / 2, w = b[2] - b[0], h = b[3] - b[1];
    const front: number[][][] = [];
    for (let t = 0; t < mesh.Indices.length; t += 3) {
      const tri = [0, 1, 2].map((k) => { const i = mesh.Indices[t + k] * 3; return [mesh.Positions[i], mesh.Positions[i + 1], mesh.Positions[i + 2]]; });
      if (tri.every((p) => Math.abs(p[2] - depth / 2) < 1e-5)) front.push(tri.map((p) => [p[0], p[1]]));
    }
    const covered = (q: number[]) => front.some(([a, bb, c]) => {
      const d = (o: number[], x: number[]) => (x[0] - o[0]) * (q[1] - o[1]) - (x[1] - o[1]) * (q[0] - o[0]);
      const s1 = d(a, bb), s2 = d(bb, c), s3 = d(c, a);
      return (s1 >= 0 && s2 >= 0 && s3 >= 0) || (s1 <= 0 && s2 <= 0 && s3 <= 0);
    });
    let bad = 0, solid = 0, first = "";
    const e = 0.012 * Math.max(w, h);
    for (let i = 0; i < 120; i++) for (let j = 0; j < 120; j++) {
      const x = b[0] + w * (i + 0.5) / 120, y = b[1] + h * (j + 0.5) / 120;
      const want = path.contains(x, y);
      // points near an edge differ by the curves' steps: skipped
      if ([[-e, 0], [e, 0], [0, -e], [0, e]].some(([dx, dy]) => path.contains(x + dx, y + dy) !== want)) continue;
      if (want) solid++;
      if (covered([x - cx, cy - y]) !== want) { if (!bad) first = `${x.toFixed(1)},${y.toFixed(1)} filled ${want}`; bad++; }
    }
    return solid === 0 || bad ? `${bad} of the grid points differ (first ${first}), ${solid} solid` : null;
  };

  /** A circle of 48 corners around (50, 50), turning counter-clockwise on screen or not. */
  const ring = (pb: any, r: number, ccw: boolean) => {
    for (let i = 0; i < 48; i++) {
      const a = i * 2 * Math.PI / 48 * (ccw ? -1 : 1), x = 50 + r * Math.cos(a), y = 50 + r * Math.sin(a);
      if (i === 0) pb.moveTo(x, y); else pb.lineTo(x, y);
    }
    pb.close();
  };

  // an O: nonzero with the inner circle turning the other way; even-odd either way
  for (const [fill, innerCcw] of [[CK.FillType.Winding, true], [CK.FillType.EvenOdd, false], [CK.FillType.EvenOdd, true]] as [any, boolean][]) {
    const pb = new CK.PathBuilder(); ring(pb, 40, false); ring(pb, 22, innerCcw); pb.setFillType(fill); const path = pb.detachAndDelete();
    const name = `an O, ${fill === CK.FillType.EvenOdd ? "even-odd" : "nonzero"}, inner circle ${innerCcw ? "counter-clockwise" : "clockwise"}`;
    const error = frontMatchesFill(path, 10);
    check(`${name}: the front covers exactly what Skia fills (the hole cut through)`, !error, error ?? "");
    const mesh = Mesh3D.Extrude(path, 10);
    check(`${name}: every triangle faces outward`, facesOutward(mesh));
    // walls inside the hole face its middle
    let inner = 0, inward = true;
    for (let v = 0; v < mesh.Positions.length / 3; v++) {
      if (mesh.Normals[v * 3 + 2] !== 0) continue;
      const x = mesh.Positions[v * 3], y = mesh.Positions[v * 3 + 1];
      if (Math.hypot(x, y) >= 30) continue;
      inner++;
      if (x * mesh.Normals[v * 3] + y * mesh.Normals[v * 3 + 1] >= 0) inward = false;
    }
    check(`${name}: the hole has its own walls, facing into it`, inner >= 48 * 4 && inward, `${inner} wall vertices`);
    path.delete();
  }
  // nonzero with both circles turning the same way: one filled disc, no inner walls
  {
    const pb = new CK.PathBuilder(); ring(pb, 40, false); ring(pb, 22, false); const path = pb.detachAndDelete();
    const error = frontMatchesFill(path, 10);
    const tris = Mesh3D.Extrude(path, 10).TriangleCount;
    check("nonzero, both circles the same way: one filled disc, the inner contour adds nothing", !error && tris === 2 * 46 + 48 * 2, error ?? `${tris} triangles`);
    path.delete();
  }
  // the DrawnUI wordmark keeps its letters open
  {
    const path = CK.Path.MakeFromSVGString(readFileSync(`${ROOT}/dev/fixtures/drawnui_wordmark.svgpath`, "utf8").trim());
    const error = frontMatchesFill(path, 4);
    check("the DrawnUI wordmark: the front covers exactly what Skia fills (D, a, n, U, I open where they are)", !error, error ?? "");
    check("the DrawnUI wordmark: every triangle faces outward", facesOutward(Mesh3D.Extrude(path, 4)));
    path.delete();
  }
  // a star (no holes) still extrudes into two caps of n - 2 triangles and its walls
  {
    const pb = new CK.PathBuilder();
    for (let i = 0; i < 10; i++) { const a = i * Math.PI / 5 - Math.PI / 2, r = i % 2 ? 20 : 50, x = 50 + r * Math.cos(a), y = 50 + r * Math.sin(a); if (i) pb.lineTo(x, y); else pb.moveTo(x, y); }
    pb.close(); const path = pb.detachAndDelete();
    const m = Mesh3D.Extrude(path, 10);
    check("a star: two caps of 8 triangles, ten walls of two, facing outward", m.TriangleCount === 2 * 8 + 10 * 2 && facesOutward(m) && !frontMatchesFill(path, 10), `${m.TriangleCount} triangles`);
    path.delete();
  }

  console.log(failures ? `FAIL: ${failures} checks` : "OK: extrude cuts holes as Skia fills the path");
  process.exit(failures ? 1 : 0);
})();
