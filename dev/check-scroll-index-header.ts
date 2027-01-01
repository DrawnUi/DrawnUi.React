// ScrollToIndex in a SkiaScroll with a Header (C# ScrollToIndexHeaderTests), checked in Node (`npm run check:scroll-index-header`):
// Center puts the row in the middle of the viewport and End at its end, with a header that scrolls, a sticky one and
// one behind the content, vertical and horizontal; Start keeps the header before the row.
import { readFileSync } from "node:fs";
import { Super, SKRect, SkiaAccessibilityManager, HoverManager, SkiaScroll, SkiaStack, SkiaDynamicDrawnCell, SkiaLayer, type AnimatorBase, type Canvas } from "../src/index.ts";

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
  const items = Array.from({ length: 100 }, () => ({ h: 60 }));
  const W = 360, H = 640, HEADER = 100, GAP = 20;
  for (const horizontal of [false, true]) for (const kind of ["scrolls", "sticky", "behind"] as const) {
    const fake = new FakeCanvas();
    const list = new SkiaStack(); list.Spacing = 0; list.ItemTemplate = () => new RowCell(); list.ItemsSource = items;
    if (horizontal) { list.Type = "Row"; list.ItemTemplate = () => { const c = new RowCell(); c.HorizontalOptions = "Start"; c.WidthRequest = 60; c.VerticalOptions = "Fill"; return c; }; }
    const scroll = new SkiaScroll(); scroll.Orientation = horizontal ? "Horizontal" : "Vertical"; scroll.Content = list;
    const header = new SkiaLayer(); if (horizontal) { header.WidthRequest = HEADER; header.VerticalOptions = "Fill"; } else { header.HeightRequest = HEADER; header.HorizontalOptions = "Fill"; }
    header.BackgroundColor = "#884444"; scroll.Header = header;
    if (kind === "sticky") { scroll.HeaderSticky = true; scroll.ContentOffset = GAP; }
    if (kind === "behind") { scroll.HeaderBehind = true; scroll.ContentOffset = GAP; }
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
    await run(400);
    const view = horizontal ? W : H;
    for (const option of ["Start", "Center", "End"] as const) {
      scroll.ScrollToIndex(40, false, option); await run(500);
      const cell = list.ChildrenFactory.GetViewForIndex(40);
      if (!cell || cell.ContextIndex !== 40) { check(`${horizontal ? "horizontal" : "vertical"}, header that ${kind}: ScrollToIndex ${option} puts the row where asked`, false, "row not drawn"); continue; }
      const r = cell.DrawingRect, start = horizontal ? r.Left : r.Top, end = horizontal ? r.Right : r.Bottom;
      const want = option === "Start" ? null : option === "Center" ? (view - 60) / 2 : view - 60;
      const ok = want === null ? start >= 0 && end <= view : Math.abs(start - want) <= 1;
      check(`${horizontal ? "horizontal" : "vertical"}, header that ${kind}: ScrollToIndex ${option} puts the row where asked`, ok, `row at ${start.toFixed(0)}..${end.toFixed(0)}${want === null ? "" : `, wanted ${want}`}`);
    }
  }
  console.log(failures ? `FAIL: ${failures} checks` : "OK: ScrollToIndex counts the header");
  process.exit(failures ? 1 : 0);
})();
