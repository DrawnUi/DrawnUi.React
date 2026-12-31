// SkiaGrid star tracks share the space the grid gets, as in DrawnUi.Net (`node dev/check.mjs dev/check-grid-stars.ts`,
// Node + CanvasKit). Reference numbers measured on DrawnUi.Net 1.11.0.13: canvas 300x300, no spacing, plain labels
// "08:15", "Naples", "Pier 2" (Auto tracks depend on the font, so they are checked as the rest of the space). Every case
// is checked with the labels at their default options and with the labels set to Fill. Also: a grid on an unbounded
// axis (inside a scroll) gives its stars the largest star cell's size, and a grid that is not Fill inside a wider parent
// still spreads its stars over the space it gets.
import { readFileSync } from "node:fs";
import { Super, SkiaGrid, SkiaLabel } from "../src/index.ts";

declare const CanvasKitInit: (o: { locateFile: () => string }) => Promise<any>;
const ROOT = process.cwd();
let failures = 0;
const check = (name: string, ok: boolean, detail = "") => { if (!ok) failures++; console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail ? ` (${detail})` : ""}`); };
const TEXTS = ["08:15", "Naples", "Pier 2"];

(async () => {
  const CK = await CanvasKitInit({ locateFile: () => `${ROOT}/node_modules/canvaskit-wasm/bin/full/canvaskit.wasm` });
  (Super as any).CK = CK;
  const face = CK.Typeface.MakeFreeTypeFaceFromData(readFileSync(`${ROOT}/samples/public/fonts/OpenSans-Regular.ttf`).buffer);
  Super.Fonts.set("FontText", new Map([[400, face]])); Super.DefaultTypeface = face; Super.DefaultFontAlias = "FontText";

  /** Track sizes of a grid with `defs` on one axis, measured in 300 x 300 (or `w` x `h`). */
  const tracks = (axis: "Columns" | "Rows", defs: string, fillLabels: boolean, gridFill: boolean, w = 300, h = 300) => {
    const g = new SkiaGrid(); g.ColumnSpacing = 0; g.RowSpacing = 0;
    if (axis === "Columns") { g.ColumnDefinitions = defs; if (gridFill) g.HorizontalOptions = "Fill"; }
    else { g.RowDefinitions = defs; if (gridFill) g.VerticalOptions = "Fill"; }
    defs.split(",").forEach((_, i) => {
      const l = new SkiaLabel(); l.Text = TEXTS[i];
      if (axis === "Columns") l.Column = i; else l.Row = i;
      if (fillLabels) { l.HorizontalOptions = "Fill"; l.VerticalOptions = "Fill"; }
      g.AddSubView(l);
    });
    g.Measure(w, h, 1);
    return ((g as any).GridStructure[axis] as { Size: number }[]).map((t) => Math.round(t.Size * 10) / 10);
  };
  const near = (a: number, b: number) => Math.abs(a - b) <= 0.5;
  type Want = (s: number[]) => boolean;
  const cases: [axis: "Columns" | "Rows", defs: string, gridFill: boolean, want: Want, net: string][] = [
    ["Columns", "78,*,Auto", true, (s) => near(s[0], 78) && s[2] > 0 && near(s[0] + s[1] + s[2], 300) && s[1] > 150, "78 | 192 | 30"],
    ["Columns", "*,*", true, (s) => near(s[0], 150) && near(s[1], 150), "150 | 150"],
    ["Columns", "*,2*,*", true, (s) => near(s[0], 75) && near(s[1], 150) && near(s[2], 75), "75 | 150 | 75"],
    ["Columns", "2*,*", true, (s) => near(s[0], 200) && near(s[1], 100), "200 | 100"],
    ["Columns", "2*,*", false, (s) => near(s[0], 200) && near(s[1], 100), "200 | 100, grid not Fill"],
    ["Columns", "Auto,*", true, (s) => s[0] > 0 && near(s[0] + s[1], 300) && s[1] > 250, "28 | 272"],
    ["Rows", "*,*", true, (s) => near(s[0], 150) && near(s[1], 150), "150 | 150"],
    ["Rows", "78,*,Auto", true, (s) => near(s[0], 78) && s[2] > 0 && near(s[0] + s[1] + s[2], 300) && s[1] > 180, "78 | 206 | 16"],
  ];
  for (const fillLabels of [false, true]) {
    for (const [axis, defs, gridFill, want, net] of cases) {
      const s = tracks(axis, defs, fillLabels, gridFill);
      check(`${axis} "${defs}"${gridFill ? "" : " (grid not Fill)"}, labels ${fillLabels ? "Fill" : "default"}`, want(s), `got ${s.join(" | ")}, .NET ${net}`);
    }
  }

  // unbounded axis (a grid inside a horizontal scroll): stars take the largest star cell's width, all alike
  for (const fillLabels of [false, true]) {
    const s = tracks("Columns", "*,*", fillLabels, true, Infinity, 300);
    check(`Columns "*,*" on an unbounded width, labels ${fillLabels ? "Fill" : "default"}: both stars = the widest star cell`, s[0] > 0 && isFinite(s[0]) && near(s[0], s[1]), `got ${s.join(" | ")}`);
  }
  console.log(failures ? `FAIL ${failures}` : "OK");
  process.exit(failures ? 1 : 0);
})();
