// An ImageComposite whose place changed (content above it resized) keeps its pictures; a shape deep inside a cell changed
// after that is still redrawn where it is (DrawnUi.Net CompositeMovedTests), checked in Node (`npm run check:composite-moved`).
import { Super, SKRect, SkiaAccessibilityManager, HoverManager, SkiaLayer, SkiaShape, SkiaStack, Thickness, type AnimatorBase, type Canvas, type SkiaCacheType } from "../src/index.ts";

declare const CanvasKitInit: (o: { locateFile: () => string }) => Promise<any>;
const ROOT = process.cwd();
const W = 300, H = 200;
let failures = 0;
const check = (name: string, ok: boolean, detail = "") => { if (!ok) failures++; console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail ? ` (${detail})` : ""}`); };

class FakeCanvas {
  readonly AccessibilityManager = new SkiaAccessibilityManager();
  readonly Hover = new HoverManager();
  readonly AnimatingControls = new Map<number, AnimatorBase>();
  RenderingScale = 1;
  GpuEpoch = 0;
  readonly queue: { Dispose(): void }[] = [];
  Update(): void {}
  DisposeObject(o: { Dispose(): void }): void { this.queue.push(o); }
  RegisterAnimator(a: AnimatorBase): boolean { this.AnimatingControls.set(a.Uid, a); return true; }
  UnregisterAnimator(uid: number): void { this.AnimatingControls.delete(uid); }
  ControlLeft(): void {}
}

(async () => {
  const CK = await CanvasKitInit({ locateFile: () => `${ROOT}/node_modules/canvaskit-wasm/bin/full/canvaskit.wasm` });
  (Super as unknown as { CK: unknown }).CK = CK;


  const scene = (cache: SkiaCacheType, cell: SkiaCacheType) => {
    const fake = new FakeCanvas();
    const root = new SkiaStack(); root.WidthRequest = W; root.HeightRequest = H; root.Spacing = 0; root.BackgroundColor = "#000000";
    const above = new SkiaLayer(); above.WidthRequest = W; above.HeightRequest = 10;
    const list = new SkiaStack(); list.WidthRequest = W; list.Spacing = 2; list.UseCache = cache;
    const values: SkiaShape[] = [];
    for (let i = 0; i < 3; i++) {
      const c = new SkiaLayer(); c.WidthRequest = W; c.HeightRequest = 30; c.UseCache = cell;
      const v = new SkiaShape(); v.WidthRequest = 40; v.HeightRequest = 14; v.BackgroundColor = "#FFFFFF"; v.Margin = new Thickness(20, 8, 0, 0);
      c.AddSubView(v); list.AddSubView(c); values.push(v);
    }
    root.AddSubView(above); root.AddSubView(list);
    root._superview = fake as unknown as Canvas;
    const surface = CK.MakeSurface(W, H);
    const frame = () => {
      surface.getCanvas().clear(CK.BLACK);
      root.Measure(W, H, 1); root.Arrange(new SKRect(0, 0, W, H), W, H, 1);
      root.Render({ Context: { Canvas: surface.getCanvas(), Surface: surface }, Destination: new SKRect(0, 0, W, H), Scale: 1 });
      for (const o of fake.queue.splice(0)) o.Dispose();
      return surface.makeImageSnapshot().readPixels(0, 0, { width: W, height: H, colorType: CK.ColorType.RGBA_8888, alphaType: CK.AlphaType.Unpremul, colorSpace: CK.ColorSpace.SRGB }) as Uint8Array;
    };
    return { above, list, values, frame };
  };
  for (const cache of ["ImageComposite", "Image"] as SkiaCacheType[]) for (const cell of ["None", "Operations", "Image", "ImageComposite"] as SkiaCacheType[]) for (const [from, to] of [[10, 50], [50, 10]]) for (const how of ["Update", "UpdateDraw", "width"]) {
    const run = (c: SkiaCacheType, k: SkiaCacheType) => {
      const s = scene(c, k);
      s.above.HeightRequest = from; s.above.InvalidateMeasure();
      s.frame(); s.frame(); s.above.HeightRequest = to; s.above.InvalidateMeasure(); s.frame(); s.frame();
      const v = s.values[1];
      if (how === "width") { v.WidthRequest = 90; v.InvalidateMeasure(); } else { v.BackgroundColor = "#FF0000"; how === "Update" ? v.Update() : v.UpdateDraw(); }
      s.frame(); return s.frame();
    };
    const a = run(cache, cell), b = run("None", "None");
    let d = 0; for (let i = 0; i < a.length; i += 4) if (Math.abs(a[i] - b[i]) > 2 || Math.abs(a[i + 1] - b[i + 1]) > 2) d++;
    check(`${cache}, cells ${cell}, ${from} -> ${to}, ${how}: equals a fresh render`, d === 0, `${d} px differ`);
  }
  console.log(failures ? `FAIL: ${failures} checks` : "OK: a moved composite redraws changes where it shows them");
  process.exit(failures ? 1 : 0);
})();
