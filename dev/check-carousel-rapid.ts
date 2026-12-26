// Swipes that arrive while a carousel still animates (`npm run check:carousel-rapid`, C# CarouselSwipeDuringSnapTests):
// each moves one slide, counted from the slide the running animation goes to; a flick against the finger's own drag goes
// back to the slide the drag started on.
import { VelocityAccumulator } from "../src/core/ScrollAnimators.ts";
import {
  Super, SKRect, SKPoint, Canvas, SkiaAccessibilityManager, HoverManager, SkiaLayer, SkiaShape, SkiaCarousel, SkiaShaderCarousel, SkiaStack, SkiaLabel, SkiaScroll,
  TouchActionEventArgs, MultitouchTracker, type SkiaControl, type AnimatorBase, type TouchActionType,
} from "../src/index.ts";

declare const CanvasKitInit: (o: { locateFile: () => string }) => Promise<any>;
const ROOT = process.cwd();
const W = 400, H = 300, Y = 125;
let failures = 0;
const check = (name: string, ok: boolean, detail = "") => { if (!ok) failures++; console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail ? ` (${detail})` : ""}`); };
let record: ((c: SkiaCarousel) => void) | undefined;

class FakeCanvas {
  readonly AccessibilityManager = new SkiaAccessibilityManager();
  readonly Hover = new HoverManager();
  readonly AnimatingControls = new Map<number, AnimatorBase>();
  RenderingScale = 1;
  GpuEpoch = 0;
  FrameTimeNanos = 0;
  Update(): void {}
  DisposeObject(o: { Dispose(): void }): void { o.Dispose(); }
  RegisterAnimator(a: AnimatorBase): boolean { this.AnimatingControls.set(a.Uid, a); return true; }
  UnregisterAnimator(uid: number): void { this.AnimatingControls.delete(uid); }
  ControlLeft(): void {}
}

(async () => {
  const CK = await CanvasKitInit({ locateFile: () => `${ROOT}/node_modules/canvaskit-wasm/bin/full/canvaskit.wasm` });
  (Super as unknown as { CK: unknown }).CK = CK;

  /** C# Create: 6 slides, Bounces off, LinearSpeedMs 420, in a 400 x 300 canvas; a clock that frames and touches share. */
  const create = (looped: boolean, build?: (carousel: SkiaCarousel) => SkiaControl, shader = false) => {
    const carousel = shader ? new SkiaShaderCarousel() : new SkiaCarousel(); carousel.HeightRequest = 250; carousel.HorizontalOptions = "Fill";
    carousel.Bounces = false; carousel.IsLooped = looped; carousel.LinearSpeedMs = 420;
    for (let i = 0; i < 6; i++) { const s = new SkiaShape(); s.BackgroundColor = "#483D8B"; s.HorizontalOptions = "Fill"; s.VerticalOptions = "Fill"; carousel.AddSubView(s); }
    const root = new SkiaLayer(); root.WidthRequest = W; root.HeightRequest = H; root.VerticalOptions = "Fill"; root.AddSubView(build ? build(carousel) : carousel);
    const fake = new FakeCanvas();
    root._superview = fake as unknown as Canvas;
    let ms = 1000;
    VelocityAccumulator.Clock = () => ms; // releases are judged on the clock the touches carry
    // one surface for the carousel's life, as a real canvas has: a surface per frame grew the wasm heap without end
    const surface = CK.MakeSurface(W, H);
    const frame = () => {
      fake.FrameTimeNanos = Math.round(ms * 1_000_000);
      for (const a of [...fake.AnimatingControls.values()]) if (!a.IsPaused) a.TickFrame(fake.FrameTimeNanos);
      root.Measure(W, H, 1); root.Arrange(new SKRect(0, 0, W, H), W, H, 1);
      root.Render({ Context: { Canvas: surface.getCanvas(), Surface: surface }, Destination: new SKRect(0, 0, W, H), Scale: 1 });
      if (record) record(carousel);
    };
    const frames = (n: number) => { for (let i = 0; i < n; i++) { ms += 16; frame(); } };
    const c = Object.create(Canvas.prototype) as Record<string, unknown>;
    Object.assign(c, {
      gestures: "Lock", gestureOwner: null, content: root, activeTouchIds: new Set(), pointerDownArgs: new Map(), previousTouchArgs: new Map(),
      pendingGestures: [], claimedTouches: new Set(), longPressTimers: new Map(), longPressed: new Set(), fingers: new MultitouchTracker(), dragStarted: new Set(), multiTouch: false, Update() {},
    });
    const cv = c as unknown as Canvas & { ProcessPendingGestures(): void };
    /** One raw pointer event `dt` ms after the previous one; the frame clock moves with it. */
    const send = (type: TouchActionType, x: number, dt: number) => {
      ms += dt;
      const a = new TouchActionEventArgs(); a.Id = 1; a.Type = type; a.Location = new SKPoint(x, Y); a.Scale = 1; a.Timestamp = ms;
      cv.OnTouchAction(a); cv.ProcessPendingGestures(); frame();
    };
    frames(8);
    return { carousel, frames, send };
  };

  for (const looped of [false, true]) {
    const name = looped ? "looped" : "not looped";
    for (const between of [2, 6, 12]) {
      const t = create(looped);
      const swipe = (from: number, to: number) => { t.send("Pressed", from, 0); for (let i = 1; i <= 3; i++) t.send("Moved", from + ((to - from) * i) / 3, 11); t.send("Released", to, 2); t.frames(between); };
      for (let i = 0; i < 3; i++) swipe(360, 285);
      t.frames(80);
      const there = t.carousel.SelectedIndex;
      for (let i = 0; i < 2; i++) swipe(40, 115);
      t.frames(80);
      check(`${name}, ${between} frames apart: three swipes on, two back`, there === 3 && t.carousel.SelectedIndex === 1, `slide ${there}, then ${t.carousel.SelectedIndex}`);
      t.carousel.Parent?.Dispose();
    }
    {
      const t = create(looped);
      t.carousel.GoNext(); t.frames(2);
      t.send("Pressed", 360, 0); for (let i = 1; i <= 3; i++) t.send("Moved", 360 - 25 * i, 11); t.send("Released", 285, 2);
      t.frames(80);
      check(`${name}: a swipe right after GoNext counts from its target`, t.carousel.SelectedIndex === 2, `slide ${t.carousel.SelectedIndex}`);
      t.carousel.Parent?.Dispose();
    }
    for (const shader of [false, true]) {
      const t = create(looped, undefined, shader);
      t.carousel.ScrollTo(2, false); t.frames(4);
      t.send("Pressed", 380, 0); for (let x = 368; x >= 128; x -= 12) t.send("Moved", x, 16);
      for (let x = 140; x <= 164; x += 12) t.send("Moved", x, 8);
      t.send("Released", 164, 2);
      t.frames(80);
      check(`${name}${shader ? ", shader carousel" : ""}: a flick back after a drag past the middle returns to the start`, t.carousel.SelectedIndex === 2, `slide ${t.carousel.SelectedIndex}`);
      t.carousel.Parent?.Dispose();
    }
  }

  console.log(failures ? `FAIL: ${failures} checks` : "OK: swipes during the snap animation");
  process.exit(failures ? 1 : 0);
})();
