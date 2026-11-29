// A stroked SkiaShape sized by its content adds its stroke (C# GetContentSizeForAutosizeInPixels / CalculateContentSizeForStroke),
// checked in Node (`npm run check:shape-stroke`): the shape is its content plus half the stroke rounded up (at least 1 px) on
// each side, and the child is arranged at the size it measured (a scroll inside a bordered panel is as tall as its lines, so
// nothing scrolls when a line gets the focus). A shape given its size keeps it and lays the child out inside the stroke.
import { Super, SKRect, Canvas, SkiaAccessibilityManager, HoverManager, SkiaShape, type AnimatorBase } from "../src/index.ts";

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
  const run = (stroke: number, scale: number, sized: boolean) => {
    const shape = new SkiaShape(); shape.StrokeWidth = stroke; shape.StrokeColor = "#3B4256"; shape.BackgroundColor = "#262B3B";
    shape.HorizontalOptions = "Start"; shape.VerticalOptions = "Start";
    if (sized) { shape.WidthRequest = 100; shape.HeightRequest = 50; }
    const child = new SkiaShape(); child.WidthRequest = 80; child.HeightRequest = 30; child.BackgroundColor = "#FFFFFF";
    if (sized) { child.WidthRequest = -1; child.HeightRequest = -1; child.HorizontalOptions = "Fill"; child.VerticalOptions = "Fill"; }
    shape.AddSubView(child);
    shape._superview = new FakeCanvas() as unknown as Canvas;
    const W = 400 * scale, H = 400 * scale;
    shape.Measure(W, H, scale); shape.Arrange(new SKRect(0, 0, W, H), W, H, scale);
    return { shape: shape.MeasuredSize.Pixels, child: child.DrawingRect };
  };
  for (const [stroke, scale, inset] of [[1, 1, 1], [1, 2, 1], [1.5, 1, 1], [2, 1, 1], [4, 1, 2], [3, 2, 3]] as const) {
    const r = run(stroke, scale, false);
    const w = 80 * scale + 2 * inset, h = 30 * scale + 2 * inset;
    check(`autosized, stroke ${stroke} at scale ${scale}: shape = content + ${inset} px a side, the child keeps its size`,
      Math.abs(r.shape.Width - w) < 0.5 && Math.abs(r.shape.Height - h) < 0.5 && Math.abs(r.child.Width - 80 * scale) < 0.5 && Math.abs(r.child.Height - 30 * scale) < 0.5,
      `shape ${r.shape.Width}x${r.shape.Height} (want ${w}x${h}), child ${r.child.Width}x${r.child.Height} at ${r.child.Left},${r.child.Top}`);
  }
  {
    const r = run(1, 1, true);
    check("a shape given its size keeps it, the child fills inside the stroke", r.shape.Width === 100 && r.shape.Height === 50 && r.child.Width === 98 && r.child.Height === 48 && r.child.Left === 1,
      `shape ${r.shape.Width}x${r.shape.Height}, child ${r.child.Width}x${r.child.Height} at ${r.child.Left}`);
  }
  {
    const r = run(0, 1, false);
    check("no stroke: the shape is its content", r.shape.Width === 80 && r.shape.Height === 30, `${r.shape.Width}x${r.shape.Height}`);
  }
  console.log(failures ? `FAIL: ${failures} checks` : "OK: a stroked shape adds its stroke to its size");
  process.exit(failures ? 1 : 0);
})();
