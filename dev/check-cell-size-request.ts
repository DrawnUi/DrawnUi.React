// A recycled cell that sets its own HeightRequest in SetContent (no InvalidateMeasure) is measured with it, as in C#
// where the size properties measure the control again (`npm run check:cell-size-request`): a MeasureVisible list of
// uneven rows, on the first screen and after scrolling far down; Margin and Padding set the same way.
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
  protected override SetContent(ctx: unknown): void { this.HeightRequest = (ctx as { h: number }).h; }
}

(async () => {
  const CK = await CanvasKitInit({ locateFile: () => `${ROOT}/node_modules/canvaskit-wasm/bin/full/canvaskit.wasm` });
  (Super as unknown as { CK: unknown }).CK = CK;
  const face = CK.Typeface.MakeFreeTypeFaceFromData(readFileSync(`${ROOT}/samples/public/fonts/OpenSans-Regular.ttf`).buffer);
  Super.Fonts.set("FontText", new Map([[400, face]])); Super.DefaultTypeface = face; Super.DefaultFontAlias = "FontText";

  const items = Array.from({ length: 1000 }, (_, i) => ({ h: 40 + ((i * 37) % 7) * 20 }));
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

  const wrong = (h: ReturnType<typeof host>, from: number, to: number) => {
    const bad: string[] = [];
    for (let i = from; i < to; i++) {
      const got = h.list.GetItemOffsetPixels(i + 1) - h.list.GetItemOffsetPixels(i);
      if (h.list.IsItemMeasured(i + 1) && got !== items[i].h) bad.push(`row ${i}: ${got} not ${items[i].h}`);
    }
    return bad;
  };
  {
    const h = host();
    await run(h, 300);
    const first = wrong(h, 0, 12);
    check("the first screen: every row has the height its cell set", first.length === 0, first.slice(0, 3).join(", "));
    h.scroll.ScrollToIndex(600, false);
    await run(h, 3000);
    const far = wrong(h, 595, 615);
    check("after scrolling to row 600: every row has the height its cell set", far.length === 0, far.slice(0, 3).join(", "));
    const all = wrong(h, 0, 999);
    check("every measured row of the list", all.length === 0, `${all.length} wrong`);
  }
  {
    // the setters measure again only when the value changes
    const cell = new RowCell();
    cell.Measure(360, Infinity, 1);
    cell.HeightRequest = cell.HeightRequest;
    cell.Margin = 0;
    check("the same value does not measure again", !cell.NeedMeasure);
    cell.Margin = 4;
    check("a new Margin measures again", cell.NeedMeasure);
    cell.Measure(360, Infinity, 1);
    cell.Padding = 3;
    check("a new Padding measures again", cell.NeedMeasure);
  }

  console.log(failures ? `FAIL: ${failures} checks` : "OK: cell size request");
  process.exit(failures ? 1 : 0);
})();
