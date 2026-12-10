// LoadMore fires from where a fling will stop (DrawnUi.Rust tests/fling_load_more.rs, 440aa27), checked in Node
// (`npm run check:fling-load-more`): 30 rows 50 tall in a 400 tall scroll, LoadMoreOffset 300. A flick whose fling will end
// in the zone calls LoadMore right after it starts, far from the zone, so the next page loads while the list still flies;
// a slow drag that stops short of the zone calls nothing. With a page that takes time (LoadMoreLatencyMs, or measured from
// the last page) a fling also counts how far a fling as fast goes in that time (DrawnUi.Rust a8a795f).
import {
  Super, SKRect, SKPoint, Canvas, SkiaAccessibilityManager, HoverManager, SkiaShape, SkiaStack, SkiaScroll,
  TouchActionEventArgs, MultitouchTracker, type AnimatorBase, type TouchActionType,
} from "../src/index.ts";

declare const CanvasKitInit: (o: { locateFile: () => string }) => Promise<any>;
const ROOT = process.cwd();
const W = 200, H = 400;
let failures = 0;
const check = (name: string, ok: boolean, detail = "") => { if (!ok) failures++; console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail ? ` (${detail})` : ""}`); };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

class FakeCanvas {
  readonly AccessibilityManager = new SkiaAccessibilityManager();
  readonly Hover = new HoverManager();
  readonly AnimatingControls = new Map<number, AnimatorBase>();
  RenderingScale = 1;
  GpuEpoch = 0;
  FrameTimeNanos = 0;
  Update(): void {}
  ControlLeft(): void {}
  DisposeObject(o: { Dispose(): void }): void { o.Dispose(); }
  RegisterAnimator(a: AnimatorBase): boolean { this.AnimatingControls.set(a.Uid, a); return true; }
  UnregisterAnimator(uid: number): void { this.AnimatingControls.delete(uid); }
}

(async () => {
  const CK = await CanvasKitInit({ locateFile: () => `${ROOT}/node_modules/canvaskit-wasm/bin/full/canvaskit.wasm` });
  (Super as unknown as { CK: unknown }).CK = CK;

  const scene = (rows = 30, latencyMs = 0) => {
    const fake = new FakeCanvas();
    const scroll = new SkiaScroll(); scroll.Orientation = "Vertical"; scroll.HorizontalOptions = "Fill"; scroll.VerticalOptions = "Fill";
    const stack = new SkiaStack(); stack.Spacing = 0;
    const add = (n: number) => { for (let i = 0; i < n; i++) { const r = new SkiaShape(); r.HeightRequest = 50; r.HorizontalOptions = "Fill"; r.BackgroundColor = i % 2 ? "#333" : "#555"; stack.AddSubView(r); } };
    add(rows);
    scroll.Content = stack;
    scroll.LoadMoreOffset = 300;
    scroll.LoadMoreLatencyMs = latencyMs;
    const calls: number[] = [];
    scroll.LoadMoreCommand = (s) => calls.push(s.ViewportOffsetY);
    scroll._superview = fake as unknown as Canvas;
    let ms = performance.now();
    const surface = CK.MakeSurface(W, H);
    const frame = () => {
      ms = Math.max(ms + 16, performance.now()); fake.FrameTimeNanos = Math.round(ms * 1_000_000);
      for (const a of [...fake.AnimatingControls.values()]) if (!a.IsPaused) a.TickFrame(Math.round(ms * 1_000_000));
      scroll.Measure(W, H, 1); scroll.Arrange(new SKRect(0, 0, W, H), W, H, 1);
      scroll.Render({ Context: { Canvas: surface.getCanvas(), Surface: surface }, Destination: new SKRect(0, 0, W, H), Scale: 1 });
    };
    const c = Object.create(Canvas.prototype) as Record<string, unknown>;
    Object.assign(c, {
      gestures: "Lock", gestureOwner: null, content: scroll, activeTouchIds: new Set(), pointerDownArgs: new Map(), previousTouchArgs: new Map(),
      pendingGestures: [], claimedTouches: new Set(), longPressTimers: new Map(), longPressed: new Set(), fingers: new MultitouchTracker(), dragStarted: new Set(), multiTouch: false, RenderingScale: 1, Update() {},
    });
    const canvas = c as unknown as Canvas & { ProcessPendingGestures(): void };
    const send = (type: TouchActionType, y: number) => {
      const a = new TouchActionEventArgs(); a.Id = 1; a.Type = type; a.Location = new SKPoint(100, y); a.Scale = 1; a.Timestamp = ms;
      canvas.OnTouchAction(a); canvas.ProcessPendingGestures(); frame();
    };
    const done = () => { scroll.Dispose(); surface.delete(); };
    const flick = () => { send("Pressed", 390); for (let step = 1; step <= 5; step++) send("Moved", 390 - step * 60); send("Released", 90); };
    return { scroll, frame, send, calls, done, add, flick };
  };

  // a flick: the fling will end in the zone (offset <= -800 of -1100), LoadMore fires right after it starts
  {
    const s = scene(); for (let i = 0; i < 3; i++) s.frame();
    check("at rest at the top: no call", s.calls.length === 0);
    s.send("Pressed", 390);
    for (let step = 1; step <= 5; step++) s.send("Moved", 390 - step * 60);
    s.send("Released", 90);
    s.frame(); s.frame();
    const early = s.calls.length, at = s.calls[0];
    check("a flick into the zone calls LoadMore right after it starts, far from the zone", early === 1 && at > -800 + 300, `calls ${early}, at offset ${at?.toFixed(0)}`);
    for (let i = 0; i < 400; i++) s.frame();
    check("... once for the content, wherever the fling then goes", s.calls.length === 1, `calls ${s.calls.length}, offset ${s.scroll.ViewportOffsetY.toFixed(0)}`);
    s.done();
  }
  // a slow drag short of the zone: nothing
  {
    const s = scene(); for (let i = 0; i < 3; i++) s.frame();
    s.send("Pressed", 350);
    for (let i = 1; i <= 40; i++) { await sleep(25); s.send("Moved", 350 - i * 5); }
    s.send("Released", 150);
    for (let i = 0; i < 200; i++) s.frame();
    check("a slow drag that stops short of the zone calls nothing", s.calls.length === 0 && s.scroll.ViewportOffsetY > -800, `calls ${s.calls.length}, offset ${s.scroll.ViewportOffsetY.toFixed(0)}`);
    s.done();
  }

  // a slow page: 50 rows (zone from -1800), a flick whose fling stops short of the zone
  const flung = async (s: ReturnType<typeof scene>) => { s.flick(); const stop = s.scroll.ViewportOffsetY; for (let i = 0; i < 400; i++) s.frame(); return `${s.calls.length} calls (last at ${s.calls.at(-1)?.toFixed(0)}), stopped at ${s.scroll.ViewportOffsetY.toFixed(0)} (${stop.toFixed(0)} at release)`; };
  {
    const s = scene(50); for (let i = 0; i < 3; i++) s.frame();
    const d = await flung(s);
    check("no page time: a fling that stops short of the zone calls nothing", s.calls.length === 0 && s.scroll.ViewportOffsetY > -1800, d);
    s.done();
  }
  {
    const s = scene(50, 800); for (let i = 0; i < 3; i++) s.frame();
    const d = await flung(s);
    check("LoadMoreLatencyMs 800: the same fling asks once, during the fling", s.calls.length === 1 && s.calls[0] > s.scroll.ViewportOffsetY + 50 && s.scroll.ViewportOffsetY > -1800, d);
    s.done();
  }
  for (const [afterMs, early] of [[0, false], [800, true]] as const) {
    const s = scene(8); s.frame();
    const first = s.calls.length;
    await sleep(afterMs); s.add(42); for (let i = 0; i < 3; i++) s.frame();
    const d = await flung(s);
    check(`measured: after a page that took ${afterMs} ms the fling ${early ? "asks once more" : "asks nothing"}`, first === 1 && s.calls.length === (early ? 2 : 1), d);
    s.done();
  }

  console.log(failures ? `FAIL: ${failures} checks` : "OK: LoadMore fires from where a fling will stop");
  process.exit(failures ? 1 : 0);
})();
