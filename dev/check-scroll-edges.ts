// ScrollToTop / ScrollToBottom on a 1000-item MeasureVisible list (DrawnUi.Net ScrollToEdgesTests), checked in Node
// (`npm run check:scroll-edges`): to the end, then to the top, with fixed and uneven row heights, animated and not; the
// last row ends at the viewport end, then the first row stands at the viewport start.
import { readFileSync } from "node:fs";
import { Super, SKRect, SkiaAccessibilityManager, HoverManager, SkiaScroll, SkiaStack, SkiaDynamicDrawnCell, type AnimatorBase, type Canvas } from "../src/index.ts";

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
  Update(): void {}
  readonly disposeQueue: { Dispose(): void }[] = [];
  DisposeObject(o: { Dispose(): void }): void { this.disposeQueue.push(o); }
  RegisterAnimator(a: AnimatorBase): boolean { this.AnimatingControls.set(a.Uid, a); return true; }
  UnregisterAnimator(uid: number): void { this.AnimatingControls.delete(uid); }
}

/** A row as tall as its item says. */
class RowCell extends SkiaDynamicDrawnCell {
  constructor() { super(); this.HorizontalOptions = "Fill"; this.BackgroundColor = "#444444"; }
  protected override SetContent(ctx: unknown): void { this.HeightRequest = (ctx as { h: number }).h; this.InvalidateMeasure(); }
}

(async () => {
  const CK = await CanvasKitInit({ locateFile: () => `${ROOT}/node_modules/canvaskit-wasm/bin/full/canvaskit.wasm` });
  (Super as unknown as { CK: unknown }).CK = CK;
  const face = CK.Typeface.MakeFreeTypeFaceFromData(readFileSync(`${ROOT}/samples/public/fonts/OpenSans-Regular.ttf`).buffer);
  Super.Fonts.set("FontText", new Map([[400, face]])); Super.DefaultTypeface = face; Super.DefaultFontAlias = "FontText";

  let items = [] as { h: number }[];
  const W = 360, H = 640;
  const host = () => {
    const fake = new FakeCanvas();
    const list = new SkiaStack(); list.Spacing = 0; list.MeasureItemsStrategy = "MeasureVisible"; list.ItemTemplate = () => new RowCell(); list.ItemsSource = items;
    const scroll = new SkiaScroll(); scroll.Orientation = "Vertical"; scroll.Content = list;
    scroll._superview = fake as unknown as Canvas;
    const surface = CK.MakeSurface(W, H);
    const frame = () => {
      fake.FrameTimeNanos = performance.now() * 1e6;
      for (const a of [...fake.AnimatingControls.values()]) a.TickFrame(fake.FrameTimeNanos);
      scroll.Measure(W, H, 1); scroll.Arrange(new SKRect(0, 0, W, H), -1, -1, 1);
      scroll.Render({ Context: { Canvas: surface.getCanvas(), Surface: surface }, Destination: new SKRect(0, 0, W, H), Scale: 1 });
      for (const o of fake.disposeQueue.splice(0)) o.Dispose();
    };
    const open = () => !!(scroll as unknown as { indexOrder?: unknown }).indexOrder;
    /** Pixels between the row's real top and the viewport start (0 = the row stands at the start). */
    const miss = (index: number) => list.GetItemOffsetPixels(index) - list.Padding.Top + scroll.ViewportOffsetY;
    return { scroll, list, frame, open, miss };
  };
  const run = async (h: ReturnType<typeof host>, ms: number, each?: () => void) => { const end = performance.now() + ms; while (performance.now() < end) { h.frame(); each?.(); await sleep(16); } };

  for (const uneven of [false, true]) for (const animate of [false, true]) {
    items = Array.from({ length: 1000 }, (_, i) => ({ h: uneven ? 40 + ((i * 37) % 7) * 20 : 60 }));
    const h = host();
    const name = `${uneven ? "uneven" : "fixed"} heights, ${animate ? "animated" : "not animated"}`;
    await run(h, 200);
    h.scroll.ScrollToBottom(animate ? 0.3 : 0);
    await run(h, 3000);
    const last = h.list.GetItemOffsetPixels(999) - h.list.Padding.Top + h.scroll.ViewportOffsetY + items[999].h - H;
    check(`${name}: ScrollToBottom ends at the last row`, h.list.IsItemMeasured(999) && Math.abs(last) <= 1, `last row ends ${last.toFixed(1)} px past the viewport end, measured up to ${h.list.LastMeasuredIndex}`);
    h.scroll.ScrollToTop(animate ? 0.3 : 0);
    await run(h, 3000);
    check(`${name}: then ScrollToTop is at the first row`, Math.abs(h.miss(0)) <= 1 && Math.abs(h.scroll.ViewportOffsetY) <= 1, `${h.miss(0).toFixed(1)} px off, offset ${h.scroll.ViewportOffsetY.toFixed(1)}`);
  }

  console.log(failures ? `FAIL: ${failures} checks` : "OK: scroll edges");
  process.exit(failures ? 1 : 0);
})();
