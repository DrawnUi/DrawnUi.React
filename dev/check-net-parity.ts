// Two .NET fixes of 2026-12, checked in Node (`npm run check:net-parity`): rows added at the top and at the end in one
// go, then ScrollToIndex to the last one, with frames drawn only when asked for; a Path shape's clip in place.
import { readFileSync } from "node:fs";
import { Super, SKRect, SkiaAccessibilityManager, HoverManager, SkiaScroll, SkiaStack, SkiaDynamicDrawnCell, SkiaShape, SkiaLayer, type AnimatorBase, type Canvas } from "../src/index.ts";

declare const CanvasKitInit: (o: { locateFile: () => string }) => Promise<any>;
const ROOT = process.cwd();
let failures = 0;
const check = (name: string, ok: boolean, detail = "") => { if (!ok) failures++; console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail ? ` (${detail})` : ""}`); };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
(globalThis as unknown as { window: unknown }).window = globalThis; // background measurement schedules with window.setTimeout

class FakeCanvas {
  readonly AccessibilityManager = new SkiaAccessibilityManager();
  readonly Hover = new HoverManager();
  readonly AnimatingControls = new Map<number, AnimatorBase>();
  RenderingScale = 1;
  GpuEpoch = 0;
  FrameTimeNanos = 0;
  Dirty = true;
  Update(): void { this.Dirty = true; }
  readonly disposeQueue: { Dispose(): void }[] = [];
  DisposeObject(o: { Dispose(): void }): void { this.disposeQueue.push(o); }
  RegisterAnimator(a: AnimatorBase): boolean { this.AnimatingControls.set(a.Uid, a); return true; }
  UnregisterAnimator(uid: number): void { this.AnimatingControls.delete(uid); }
}

/** A row as tall as its item says. */
class RowCell extends SkiaDynamicDrawnCell {
  constructor() { super(); this.HorizontalOptions = "Fill"; this.BackgroundColor = "#444444"; }
  protected override SetContent(ctx: unknown): void { this.HeightRequest = (ctx as { h: number }).h; }
}

(async () => {
  const CK = await CanvasKitInit({ locateFile: () => `${ROOT}/node_modules/canvaskit-wasm/bin/full/canvaskit.wasm` });
  (Super as unknown as { CK: unknown }).CK = CK;
  const face = CK.Typeface.MakeFreeTypeFaceFromData(readFileSync(`${ROOT}/samples/public/fonts/OpenSans-Regular.ttf`).buffer);
  Super.Fonts.set("FontText", new Map([[400, face]])); Super.DefaultTypeface = face; Super.DefaultFontAlias = "FontText";

  const W = 300, H = 400;
  const jump = async (strategy: "MeasureAll" | "MeasureVisible" | "MeasureFirst") => {
    const fake = new FakeCanvas();
    let items = Array.from({ length: 200 }, () => ({ h: 40 }));
    const list = new SkiaStack(); list.Spacing = 2; list.MeasureItemsStrategy = strategy; list.ItemTemplate = () => new RowCell(); list.ItemsSource = items;
    const scroll = new SkiaScroll(); scroll.Orientation = "Vertical"; scroll.Content = list;
    scroll._superview = fake as unknown as Canvas;
    const surface = CK.MakeSurface(W, H);
    /** Draws only the frames somebody asked for, as a page does. */
    const settle = async (ms: number) => {
      const end = performance.now() + ms;
      while (performance.now() < end) {
        if (fake.Dirty || fake.AnimatingControls.size > 0) {
          fake.Dirty = false;
          fake.FrameTimeNanos = performance.now() * 1e6;
          for (const a of [...fake.AnimatingControls.values()]) a.TickFrame(fake.FrameTimeNanos);
          scroll.Measure(W, H, 1); scroll.Arrange(new SKRect(0, 0, W, H), -1, -1, 1);
          scroll.Render({ Context: { Canvas: surface.getCanvas(), Surface: surface }, Destination: new SKRect(0, 0, W, H), Scale: 1 });
          for (const o of fake.disposeQueue.splice(0)) o.Dispose();
        }
        await sleep(10);
      }
    };
    await settle(400);
    items = [{ h: 40 }, ...items, { h: 40 }];
    list.ItemsSource = items;
    await settle(200);
    scroll.ScrollToIndex(201, false);
    await settle(2000);
    const open = !!(scroll as unknown as { indexOrder?: unknown }).indexOrder;
    const bottom = list.GetItemOffsetPixels(201) + 40 - list.Padding.Top + scroll.ViewportOffsetY;
    check(`${strategy}: a jump to a row added with one at the top arrives on a still list`, !open && Math.abs(bottom - H) <= 1, `open ${open}, last row's bottom at ${bottom.toFixed(1)} of ${H}`);
  };
  await Promise.all([jump("MeasureAll"), jump("MeasureVisible"), jump("MeasureFirst")]);

  for (const scale of [1, 2]) for (const stroke of [0, 5]) {
    const draw = (clipped: boolean) => {
      const w = 220 * scale, h = 180 * scale;
      const root = new SkiaLayer(); root.WidthRequest = 220; root.HeightRequest = 180;
      const shape = new SkiaShape(); shape.Type = "Path"; shape.PathData = "M95 0 L186 35 L186 130 Q186 182 95 224 Q4 182 4 130 L4 35 Z";
      shape.WidthRequest = 95; shape.HeightRequest = 112; shape.HorizontalOptions = "Center"; shape.VerticalOptions = "Center"; shape.UseCache = "None";
      shape.StrokeWidth = stroke; shape.StrokeColor = "#ffff00"; shape.IsClippedToBounds = true;
      if (clipped) { const fill = new SkiaLayer(); fill.BackgroundColor = "#ff0000"; fill.HorizontalOptions = "Fill"; fill.VerticalOptions = "Fill"; shape.AddSubView(fill); }
      else shape.BackgroundColor = "#ff0000";
      root.AddSubView(shape);
      root._superview = new FakeCanvas() as unknown as Canvas;
      const surface = CK.MakeSurface(w, h), canvas = surface.getCanvas();
      canvas.clear(CK.BLACK);
      root.Measure(w, h, scale); root.Arrange(new SKRect(0, 0, w, h), -1, -1, scale);
      root.Render({ Context: { Canvas: canvas, Surface: surface }, Destination: new SKRect(0, 0, w, h), Scale: scale });
      return canvas.readPixels(0, 0, { width: w, height: h, colorType: CK.ColorType.RGBA_8888, alphaType: CK.AlphaType.Unpremul, colorSpace: CK.ColorSpace.SRGB }) as Uint8Array;
    };
    const own = draw(false), child = draw(true);
    let filled = 0, different = 0;
    for (let i = 0; i < own.length; i += 4) {
      if (own[i] > 128) filled++;
      if (Math.abs(own[i] - child[i]) > 128 || Math.abs(own[i + 1] - child[i + 1]) > 128) different++;
    }
    check(`a Path shape clips its child to its outline, scale ${scale}, stroke ${stroke}`, filled > 5000 * scale * scale && different < filled / 50, `${different} of ${filled} pixels differ`);
  }

  console.log(failures ? `FAIL: ${failures} checks` : "OK: lists and Path clips behave as in .NET");
  process.exit(failures ? 1 : 0);
})();
