// A recycled row of a MeasureVisible list is read by screen readers where it is drawn, also right after a scroll stops
// (a row just above the view once kept a place from earlier in the scroll), checked in Node (`npm run check:recycled-a11y-place`):
// 500 chat rows of one to three lines, Spacing 6, 360 and 800 wide, wheel down, then ScrollToBottom animated.
import { readFileSync } from "node:fs";
import { Super, SKRect, SkiaAccessibilityManager, HoverManager, SkiaScroll, SkiaStack, SkiaDynamicDrawnCell, SkiaLabel, Thickness, type AnimatorBase, type Canvas } from "../src/index.ts";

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
  WheelDeltaPerNotch = 100;
  FrameTimeNanos = 0;
  Update(): void {}
  readonly disposeQueue: { Dispose(): void }[] = [];
  DisposeObject(o: { Dispose(): void }): void { this.disposeQueue.push(o); }
  RegisterAnimator(a: AnimatorBase): boolean { this.AnimatingControls.set(a.Uid, a); return true; }
  UnregisterAnimator(uid: number): void { this.AnimatingControls.delete(uid); }
}

/** A chat row: a label of one to three lines, read by screen readers. */
class RowCell extends SkiaDynamicDrawnCell {
  readonly Text = new SkiaLabel();
  constructor() { super(); this.Type = "Absolute"; this.Padding = new Thickness(16, 12); this.HorizontalOptions = "Fill"; this.Text.FontSize = 16; this.Text.HorizontalOptions = "Fill"; this.Text.AccessibilityRole = "text"; this.AddSubView(this.Text); }
  protected override SetContent(ctx: unknown): void { super.SetContent(ctx); this.Text.Text = (ctx as { t: string }).t; }
}

(async () => {
  const CK = await CanvasKitInit({ locateFile: () => `${ROOT}/node_modules/canvaskit-wasm/bin/full/canvaskit.wasm` });
  (Super as unknown as { CK: unknown }).CK = CK;
  const face = CK.Typeface.MakeFreeTypeFaceFromData(readFileSync(`${ROOT}/samples/public/fonts/OpenSans-Regular.ttf`).buffer);
  Super.Fonts.set("FontText", new Map([[400, face]])); Super.DefaultTypeface = face; Super.DefaultFontAlias = "FontText";

  const items = Array.from({ length: 500 }, (_, i) => ({ t: i % 3 === 0 ? `${i} · Message ${i} is a longer one that needs a second line, and on a narrow window even a third one` : `${i} · Message ${i}` }));
  for (const W of [360, 800]) {
    const H = 720;
    const fake = new FakeCanvas();
    const list = new SkiaStack(); list.Spacing = 6; list.MeasureItemsStrategy = "MeasureVisible"; list.RecyclingTemplate = "Enabled";
    list.ItemTemplate = () => new RowCell(); list.ItemsSource = items;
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
    const run = async (ms: number) => { const end = performance.now() + ms; while (performance.now() < end) { frame(); await sleep(16); } };
    await run(300);
    const wheel = (d: number) => (scroll as unknown as { ApplyWheelScroll(d: number): boolean }).ApplyWheelScroll(d);
    const wrong: string[] = [];
    let rows = 0;
    // as the report: wheel down fast in 25, 12 and 7 events, stop, ScrollToBottom animated, then wheel back up
    for (const n of [25, 12, 7]) {
      for (let i = 0; i < n; i++) { wheel(600); frame(); await sleep(40); }
      await run(900);
      scroll.ScrollToBottom(0.25);
      await run(2500);
      // every row label still attached (so in the accessibility tree) stands where its row is now drawn
      for (let i = 0; i < items.length; i++) {
        const cell = list.ChildrenFactory.GetViewForIndex(i) as RowCell | undefined;
        if (!cell || !cell.Text.Superview) continue;
        rows++;
        const top = list.GetItemOffsetPixels(i) + scroll.ViewportOffsetY;
        const h = (list as unknown as { ItemHeightPixels(i: number): number }).ItemHeightPixels(i);
        const r = cell.Text.GetAccessibilityPixelRect();
        if (Math.abs(r.Top - top - 12) > 1 || top + h < 0) wrong.push(`after ${n}: row ${i} label read at ${r.Top.toFixed(0)}, row drawn at ${top.toFixed(0)}..${(top + h).toFixed(0)} (view starts at 0)`);
      }
      // then 3 points at a time, so row after row leaves at the top and some stop lies in the gap after a row
      if (n === 7) { scroll.ViewportOffsetY = scroll.ViewportOffsetY + 200; await run(300); }
      if (n === 7) for (let k = 0; k < 40; k++) {
        scroll.ViewportOffsetY = scroll.ViewportOffsetY - 3; await run(40);
        for (let i = 0; i < items.length; i++) {
          const cell = list.ChildrenFactory.GetViewForIndex(i) as RowCell | undefined;
          if (!cell || !cell.Text.Superview) continue;
          rows++;
          const top = list.GetItemOffsetPixels(i) + scroll.ViewportOffsetY;
          const h = (list as unknown as { ItemHeightPixels(i: number): number }).ItemHeightPixels(i);
          const r = cell.Text.GetAccessibilityPixelRect();
          if (Math.abs(r.Top - top - 12) > 1 || top + h < 0) wrong.push(`3-point step ${k}: row ${i} label read at ${r.Top.toFixed(0)}, row drawn at ${top.toFixed(0)}..${(top + h).toFixed(0)} (view starts at 0)`);
        }
      }
      for (let i = 0; i < 30; i++) { wheel(-900); frame(); await sleep(20); }
      await run(700);
    }
    check(`${W} wide: after a wheel scroll and ScrollToBottom, every row in the accessibility tree is read where it is drawn`, rows > 0 && wrong.length === 0, `${rows} rows${wrong.length ? ", wrong: " + wrong.join("; ") : ""}`);
  }

  console.log(failures ? `FAIL: ${failures} checks` : "OK: recycled rows are read where they are drawn");
  process.exit(failures ? 1 : 0);
})();
