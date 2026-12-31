// Warmed pool and prepared rows of a recycled MeasureVisible list (DrawnUi FillPoolInBackgroundAsync and prepared views,
// as on single-threaded WebAssembly), checked in Node (`npm run check:prepared-views`): a moment after the first paint
// the pool holds the visible rows plus ReserveTemplates; while the list scrolls steadily, rows entering the screen were
// bound and measured between frames, so the frames themselves create no cell and bind (SetContent) next to none.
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

let inFrame = false, frameBinds = 0, frameCreates = 0;

/** A row as tall as its item says. */
class RowCell extends SkiaDynamicDrawnCell {
  constructor() { super(); this.HorizontalOptions = "Fill"; this.BackgroundColor = "#444444"; if (inFrame) frameCreates++; }
  protected override SetContent(ctx: unknown): void { if (inFrame) frameBinds++; this.HeightRequest = (ctx as { h: number }).h; this.InvalidateMeasure(); }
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
      inFrame = true;
      fake.FrameTimeNanos = performance.now() * 1e6;
      for (const a of [...fake.AnimatingControls.values()]) a.TickFrame(fake.FrameTimeNanos);
      scroll.Measure(W, H, 1); scroll.Arrange(new SKRect(0, 0, W, H), -1, -1, 1);
      scroll.Render({ Context: { Canvas: surface.getCanvas(), Surface: surface }, Destination: new SKRect(0, 0, W, H), Scale: 1 });
      for (const o of fake.disposeQueue.splice(0)) o.Dispose();
      inFrame = false;
    };
    const open = () => !!(scroll as unknown as { indexOrder?: unknown }).indexOrder;
    /** Pixels between the row's real top and the viewport start (0 = the row stands at the start). */
    const miss = (index: number) => list.GetItemOffsetPixels(index) - list.Padding.Top + scroll.ViewportOffsetY;
    return { scroll, list, frame, open, miss };
  };
  const run = async (h: ReturnType<typeof host>, ms: number, each?: () => void) => { const end = performance.now() + ms; while (performance.now() < end) { h.frame(); each?.(); await sleep(16); } };

  {
    const h = host();
    h.frame();
    const visible = h.list.LastVisibleIndex - h.list.FirstVisibleIndex + 1;
    await run(h, 400);
    const pool = h.list.ChildrenFactory.PoolSize;
    check("a moment after the first paint the pool holds the visible rows plus ReserveTemplates", pool >= visible + h.list.ReserveTemplates, `${pool} free, ${visible} visible`);
    frameBinds = frameCreates = 0;
    let entered = 0, prev = h.list.LastVisibleIndex;
    // a steady scroll, 12 px per 16 ms frame (about 750 points/s), for 3 s
    for (let k = 0; k < 190; k++) {
      h.scroll.ViewportOffsetY -= 12;
      h.frame();
      entered += Math.max(0, h.list.LastVisibleIndex - prev); prev = h.list.LastVisibleIndex;
      await sleep(16);
    }
    check("the frames of a steady scroll create no cell", frameCreates === 0, `${frameCreates} created in frames`);
    check("rows entering the screen were bound ahead, not in the frame", entered >= 15 && frameBinds <= 2, `${frameBinds} binds in frames for ${entered} rows entering`);
  }

  console.log(failures ? `FAIL: ${failures} checks` : "OK: prepared views");
  process.exit(failures ? 1 : 0);
})();
