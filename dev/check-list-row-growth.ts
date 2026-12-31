// The length of a templated list (MeasureVisible and MeasureAll) follows a row that takes a new size on screen (drawnui-cross 6n-5, C#
// ListRowGrowthTests), checked in Node (`npm run check:list-row-growth`): a visible row grows, then shrinks; the rows
// after it move, the content length changes by the same amount, and ScrollToBottom reaches the true end.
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

  const items = Array.from({ length: 200 }, () => ({ h: 60 }));
  const W = 360, H = 640;
  const host = (strategy: "MeasureVisible" | "MeasureAll") => {
    const fake = new FakeCanvas();
    const list = new SkiaStack(); list.Spacing = 0; list.MeasureItemsStrategy = strategy; list.ItemTemplate = () => new RowCell(); list.ItemsSource = items;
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

  for (const strategy of ["MeasureVisible", "MeasureAll"] as const) {
  const h = host(strategy);
  await run(h, 2500); // every row measured
  const len0 = h.list.MeasuredSize.Pixels.Height, after0 = h.list.GetItemOffsetPixels(4);
  const cell = h.list.ChildrenFactory.GetViewForIndex(3)!;
  cell.HeightRequest = 200; cell.InvalidateMeasure(); // a row on screen grows by 140
  await run(h, 300);
  const len1 = h.list.MeasuredSize.Pixels.Height, after1 = h.list.GetItemOffsetPixels(4);
  check(`${strategy}: ` + "a row on screen grows: the rows after it move down by as much", Math.abs(after1 - after0 - 140) < 1, `${after0} -> ${after1}`);
  check(`${strategy}: ` + "a row on screen grows: the list is longer by as much", Math.abs(len1 - len0 - 140) < 1, `${len0} -> ${len1}`);
  cell.HeightRequest = 20; cell.InvalidateMeasure();
  await run(h, 300);
  const len2 = h.list.MeasuredSize.Pixels.Height;
  check(`${strategy}: ` + "then shrinks: the list is shorter by as much", Math.abs(len2 - len0 + 40) < 1, `${len0} -> ${len2}`);
  h.scroll.ScrollToBottom(0);
  await run(h, 1000);
  const lastEnd = h.list.GetItemOffsetPixels(199) - h.list.Padding.Top + h.scroll.ViewportOffsetY + 60 - H;
  check(`${strategy}: ` + "ScrollToBottom reaches the true end", Math.abs(lastEnd) <= 1, `last row ends ${lastEnd.toFixed(1)} px past the viewport end`);

  }

  console.log(failures ? `FAIL: ${failures} checks` : "OK: list row growth");
  process.exit(failures ? 1 : 0);
})();
