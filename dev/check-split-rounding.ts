// A split Column and a split Wrap (Split columns sharing the width) never put a cell past the layout's width
// (`npm run check:split-rounding`), at widths where rounding the column width to the nearest pixel would overflow:
// 1000 px, 3 columns, spacing 16 (322.67), and 1001 px, 2 columns, spacing 0 (500.5); also at scale 1.75. Children and
// ItemsSource + ItemTemplate; every cell's drawn rect inside [0, width] and the columns as wide as the width allows.
import { Super, SKRect, Canvas, SkiaAccessibilityManager, HoverManager, SkiaLayout, SkiaShape, type AnimatorBase, type LayoutType } from "../src/index.ts";

declare const CanvasKitInit: (o: { locateFile: () => string }) => Promise<any>;
const ROOT = process.cwd();
let failures = 0;
const check = (name: string, ok: boolean, detail = "") => { if (!ok) failures++; console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail ? ` (${detail})` : ""}`); };

class FakeCanvas {
  readonly AccessibilityManager = new SkiaAccessibilityManager();
  readonly Hover = new HoverManager();
  readonly AnimatingControls = new Map<number, AnimatorBase>();
  RenderingScale = 1;
  GpuEpoch = 0;
  Update(): void {}
  DisposeObject(o: { Dispose(): void }): void { o.Dispose(); }
  RegisterAnimator(a: AnimatorBase): boolean { this.AnimatingControls.set(a.Uid, a); return true; }
  UnregisterAnimator(uid: number): void { this.AnimatingControls.delete(uid); }
}

(async () => {
  const CK = await CanvasKitInit({ locateFile: () => `${ROOT}/node_modules/canvaskit-wasm/bin/full/canvaskit.wasm` });
  (Super as unknown as { CK: unknown }).CK = CK;
  const cell = () => { const c = new SkiaShape(); c.BackgroundColor = "#483D8B"; c.HorizontalOptions = "Fill"; c.HeightRequest = 30; return c; };

  /** Lays out 7 cells (a short last row) in W pixels and returns their drawn rects, in pixels. */
  const run = (type: LayoutType, templated: boolean, W: number, split: number, spacing: number, scale: number) => {
    const l = new SkiaLayout(); l.Type = type; l.Split = split; l.Spacing = spacing; l.HorizontalOptions = "Fill";
    if (templated) { l.ItemTemplate = cell; l.ItemsSource = [0, 1, 2, 3, 4, 5, 6]; } else for (let i = 0; i < 7; i++) l.AddSubView(cell());
    l._superview = new FakeCanvas() as unknown as Canvas;
    l.Measure(W, 4000, scale); l.Arrange(new SKRect(0, 0, W, 4000), W, 4000, scale);
    const surface = CK.MakeSurface(Math.ceil(W), 400);
    l.Render({ Context: { Canvas: surface.getCanvas(), Surface: surface }, Destination: new SKRect(0, 0, W, 4000), Scale: scale });
    surface.delete();
    const views = templated ? [...Array(7).keys()].map((i) => l.ChildrenFactory.GetViewForIndex(i)).filter((v): v is NonNullable<typeof v> => !!v) : l.Views;
    return views.map((v) => v.DrawingRect);
  };

  const cases: [number, number, number, number][] = [[1000, 3, 16, 1], [1001, 2, 0, 1], [1750, 3, 16, 1.75], [999, 4, 10, 1]];
  for (const type of ["Column", "Wrap"] as LayoutType[]) for (const templated of [false, true]) for (const [W, split, spacing, scale] of cases) {
    const rects = run(type, templated, W, split, spacing, scale);
    const right = Math.max(...rects.map((r) => r.Right)), left = Math.min(...rects.map((r) => r.Left));
    const firstRow = rects.slice(0, split), last = firstRow[firstRow.length - 1];
    const gapPx = spacing * scale;
    // the row reaches the layout's right edge within a pixel per column: narrower only by the rounding
    const fills = !!last && W - last.Right <= split;
    check(`${type} ${templated ? "ItemsSource" : "children"} Split ${split}, ${W} px, spacing ${spacing}, scale ${scale}: every cell inside the width`,
      rects.length === 7 && left >= 0 && right <= W && fills,
      `${rects.length} cells, ${left.toFixed(2)}..${right.toFixed(2)} of ${W}, first row ${firstRow.map((r) => `${r.Left.toFixed(2)}-${r.Right.toFixed(2)}`).join(" ")}, gap ${gapPx}`);
  }

  console.log(failures ? `FAIL: ${failures} checks` : "OK: split columns stay inside the layout");
  process.exit(failures ? 1 : 0);
})();
