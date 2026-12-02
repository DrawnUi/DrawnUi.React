// SkiaScroll.ScrollBy (C# e43b77083, ScrollByTests), checked in Node (`npm run check:scroll-by`): a delta from where the
// content is, kept inside it; calls frame after frame count as scrolling (IsScrolling true, so hover pauses and the scroll
// bar shows it), a frame without a call ends it; the ends clamp; a locked scroll (refreshing) ignores it.
import { Super, SKRect, Canvas, SkiaAccessibilityManager, HoverManager, SkiaScroll, SkiaShape, SkiaStack, type AnimatorBase } from "../src/index.ts";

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
  const W = 400, H = 400;
  /** A vertical scroll of 40 rows 50 tall (2,000 points of content in a 400 point viewport). */
  const make = () => {
    const scroll = new SkiaScroll(); scroll.Orientation = "Vertical"; scroll.HorizontalOptions = "Fill"; scroll.VerticalOptions = "Fill";
    const stack = new SkiaStack(); stack.Spacing = 0;
    for (let i = 0; i < 40; i++) { const r = new SkiaShape(); r.HeightRequest = 50; r.HorizontalOptions = "Fill"; r.BackgroundColor = i % 2 ? "#444" : "#888"; stack.AddSubView(r); }
    scroll.Content = stack;
    scroll._superview = new FakeCanvas() as unknown as Canvas;
    const frame = () => {
      const surface = CK.MakeSurface(W, H);
      scroll.Measure(W, H, 1); scroll.Arrange(new SKRect(0, 0, W, H), W, H, 1);
      scroll.Render({ Context: { Canvas: surface.getCanvas(), Surface: surface }, Destination: new SKRect(0, 0, W, H), Scale: 1 });
      surface.delete();
    };
    for (let i = 0; i < 3; i++) frame();
    return { scroll, frame };
  };

  {
    const { scroll, frame } = make();
    const before = scroll.IsScrolling;
    let always = true;
    for (let i = 0; i < 30; i++) { scroll.ScrollBy(0, 10); frame(); if (!scroll.IsScrolling) always = false; }
    check("calls every frame: scrolling all along", !before && always, `before ${before}`);
    check("... 30 calls of 10 move the content 300 points toward the end", Math.abs(scroll.ViewportOffsetY + 300) < 0.5, `${scroll.ViewportOffsetY}`);
    let frames = 0;
    for (; frames < 5 && scroll.IsScrolling; frames++) frame();
    check("... a frame without a call ends it", !scroll.IsScrolling && frames <= 2, `${frames} frames to rest`);
  }
  {
    const { scroll, frame } = make();
    scroll.ScrollBy(0, -100); frame(); // at the top already
    const top = scroll.ViewportOffsetY;
    scroll.ScrollBy(0, 100_000); frame();
    check("the ends clamp: up at the top stays 0, a huge step down stops at the end (-1,600)", Math.abs(top) < 0.5 && Math.abs(scroll.ViewportOffsetY + 1600) < 0.5, `top ${top}, end ${scroll.ViewportOffsetY}`);
    scroll.ScrollBy(5, 0); frame();
    check("a vertical scroll keeps x at 0", scroll.ViewportOffsetX === 0, `${scroll.ViewportOffsetX}`);
  }
  {
    const { scroll, frame } = make();
    (scroll as unknown as { scrollLocked: boolean }).scrollLocked = true; // refreshing
    scroll.ScrollBy(0, 50); frame();
    check("a locked scroll (refreshing) ignores it", scroll.ViewportOffsetY === 0 && !scroll.IsScrolling, `${scroll.ViewportOffsetY}`);
  }

  console.log(failures ? `FAIL: ${failures} checks` : "OK: ScrollBy moves inside the content and counts as scrolling while called");
  process.exit(failures ? 1 : 0);
})();
