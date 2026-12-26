// SkiaScroll.VelocityImageLoaderLock (C#, DrawnUi.Rust tests/image_fling_lock.rs), checked in Node
// (`npm run check:image-fling-lock`) on a recycled list of 400 image rows 50 tall in a 200 x 400 canvas fed raw pointer and
// wheel events: while a fling, or the wheel, moves the content faster than 2500 points per second no new picture load
// starts (the rows flying by start no downloads); when it slows or stops the rows shown then load. A slow finger drag never
// holds them, and the app's own IsLoadingLocked stays the app's.
import {
  Super, SKRect, SKPoint, Canvas, SkiaAccessibilityManager, HoverManager, SkiaImage, SkiaStack, SkiaScroll, SkiaImageManager,
  SkiaGesturesParameters, TouchActionEventArgs, MultitouchTracker, type SkiaControl, type AnimatorBase, type TouchActionType,
} from "../src/index.ts";

declare const CanvasKitInit: (o: { locateFile: () => string }) => Promise<any>;
const ROOT = process.cwd();
const W = 200, H = 400;
let failures = 0;
const check = (name: string, ok: boolean, detail = "") => { if (!ok) failures++; console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail ? ` (${detail})` : ""}`); };
// The page clock moves with the test: 16 ms a frame and what each sleep asks for. A frame that is slow to draw on a busy
// machine would else let a whole fling pass between two frames.
let clock = performance.now();
performance.now = () => clock;
const sleep = (ms: number) => { clock += ms; return new Promise((r) => setTimeout(r, ms)); };

class FakeCanvas {
  readonly AccessibilityManager = new SkiaAccessibilityManager();
  readonly Hover = new HoverManager();
  readonly AnimatingControls = new Map<number, AnimatorBase>();
  RenderingScale = 1;
  GpuEpoch = 0;
  WheelDeltaPerNotch = 100;
  FrameTimeNanos = 0;
  Update(): void {}
  ControlLeft(): void {}
  DisposeObject(o: { Dispose(): void }): void { o.Dispose(); }
  RegisterAnimator(a: AnimatorBase): boolean { this.AnimatingControls.set(a.Uid, a); return true; }
  UnregisterAnimator(uid: number): void { this.AnimatingControls.delete(uid); }
}

/** A row: an image whose source is its item, set when the row is bound (a recycled cell). */
class ImageRow extends SkiaImage {
  constructor() { super(); this.HeightRequest = 50; this.HorizontalOptions = "Fill"; }
  protected override OnBindingContextChanged(): void { this.Source = this.BindingContext ? String(this.BindingContext) : ""; }
}

(async () => {
  const CK = await CanvasKitInit({ locateFile: () => `${ROOT}/node_modules/canvaskit-wasm/bin/full/canvaskit.wasm` });
  (Super as unknown as { CK: unknown }).CK = CK;
  const surface0 = CK.MakeSurface(8, 8); surface0.getCanvas().clear(CK.RED);
  const snap = surface0.makeImageSnapshot(); const png: Uint8Array = snap.encodeToBytes(); snap.delete(); surface0.delete();
  const M = SkiaImageManager.Instance;
  // every fetch takes 60 ms; record each start and whether loads were held then
  const starts: { url: string; held: boolean }[] = [];
  (globalThis as { fetch: unknown }).fetch = async (url: string, init?: { signal?: AbortSignal }) => {
    starts.push({ url: String(url), held: M.IsLoadingHeld });
    await new Promise<void>((done, fail) => { const t = setTimeout(done, 60); init?.signal?.addEventListener("abort", () => { clearTimeout(t); fail(new DOMException("aborted", "AbortError")); }); });
    return new Response(png.slice(), { status: 200 });
  };

  const scene = () => {
    M.ClearCache();
    const fake = new FakeCanvas();
    const scroll = new SkiaScroll(); scroll.Orientation = "Vertical"; scroll.HorizontalOptions = "Fill"; scroll.VerticalOptions = "Fill";
    const stack = new SkiaStack(); stack.Spacing = 0; stack.RecyclingTemplate = "Enabled";
    stack.ItemTemplate = () => new ImageRow();
    stack.ItemsSource = Array.from({ length: 400 }, (_, i) => `rows/${i}.png`);
    scroll.Content = stack;
    scroll._superview = fake as unknown as Canvas;
    let ms = clock;
    const frame = () => {
      ms = clock += 16; fake.FrameTimeNanos = Math.round(ms * 1_000_000);
      for (const a of [...fake.AnimatingControls.values()]) if (!a.IsPaused) a.TickFrame(Math.round(ms * 1_000_000));
      const surface = CK.MakeSurface(W, H);
      scroll.Measure(W, H, 1); scroll.Arrange(new SKRect(0, 0, W, H), W, H, 1);
      scroll.Render({ Context: { Canvas: surface.getCanvas(), Surface: surface }, Destination: new SKRect(0, 0, W, H), Scale: 1 });
      surface.delete();
    };
    const c = Object.create(Canvas.prototype) as Record<string, unknown>;
    Object.assign(c, {
      gestures: "Lock", gestureOwner: null, content: scroll, activeTouchIds: new Set(), pointerDownArgs: new Map(), previousTouchArgs: new Map(),
      pendingGestures: [], claimedTouches: new Set(), longPressTimers: new Map(), longPressed: new Set(), fingers: new MultitouchTracker(), dragStarted: new Set(), multiTouch: false, RenderingScale: 1, Update() {},
    });
    const canvas = c as unknown as Canvas & { ProcessPendingGestures(): void; ProcessGestures(r: SkiaControl, p: SkiaGesturesParameters): SkiaControl | null };
    const send = (type: TouchActionType, x: number, y: number) => {
      const a = new TouchActionEventArgs(); a.Id = 1; a.Type = type; a.Location = new SKPoint(x, y); a.Scale = 1; a.Timestamp = ms;
      canvas.OnTouchAction(a); canvas.ProcessPendingGestures(); frame();
    };
    const wheel = (delta: number) => {
      const a = new TouchActionEventArgs(); a.Type = "Wheel"; a.Location = new SKPoint(100, 200); a.StartingLocation = a.Location; a.Wheel = { Delta: delta, IsHorizontal: false };
      canvas.ProcessGestures(scroll, SkiaGesturesParameters.Create("Wheel", a));
    };
    const pan = async (y0: number, y1: number, ms: number, steps: number) => {
      send("Pressed", 100, y0);
      for (let i = 1; i <= steps; i++) { await sleep(ms / steps); send("Moved", 100, y0 + ((y1 - y0) * i) / steps); }
      send("Released", 100, y1);
    };
    return { scroll, frame, send, wheel, pan };
  };
  const settle = async (s: ReturnType<typeof scene>) => { for (let i = 0; i < 4; i++) { s.frame(); await sleep(70); } };

  // a hard flick: no load starts while the fling is fast; released when it slows and stops, the rows there load
  {
    const s = scene(); await settle(s);
    check("the first rows load at once", starts.length > 0 && starts.length <= 12, `${starts.length} starts`);
    starts.length = 0;
    // a hard flick up: 75 points a frame, far faster than 2500 points per second
    s.send("Pressed", 100, 390);
    for (let step = 1; step <= 5; step++) s.send("Moved", 100, 390 - step * 75);
    s.send("Released", 100, 15);
    let held = 0, startedHeld = 0;
    for (let i = 0; i < 600; i++) {
      s.frame();
      if (M.IsLoadingHeld) held++;
      if (i % 20 === 0) await sleep(1); // let fetches answer
    }
    startedHeld = starts.filter((x) => x.held).length;
    await sleep(80); s.frame(); await sleep(80);
    const offset = s.scroll.ViewportOffsetY, firstShown = Math.floor(-offset / 50);
    const loadedThere = starts.some((x) => { const n = Number(/rows\/(\d+)/.exec(x.url)?.[1]); return n >= firstShown && n < firstShown + 8; });
    check("a fast fling holds new loads (its fast part), and none starts while held", held > 5 && startedHeld === 0, `${held} frames held, ${startedHeld} starts while held`);
    check("... released when it slowed and stopped, the rows where it stopped load", !M.IsLoadingHeld && loadedThere, `offset ${offset.toFixed(0)}, row ${firstShown}, ${starts.length} starts`);
    s.scroll.Dispose();
  }
  // a slow finger drag holds nothing; the app's own lock stays the app's
  {
    const s = scene(); await settle(s); starts.length = 0;
    let everHeld = false;
    const watch = setInterval(() => { if (M.IsLoadingHeld) everHeld = true; }, 2);
    await s.pan(350, 150, 1500, 60);
    clearInterval(watch);
    check("a slow drag never holds loads", !everHeld && !M.IsLoadingHeld);
    M.IsLoadingLocked = true;
    starts.length = 0;
    s.send("Pressed", 100, 350); for (let step = 1; step <= 5; step++) s.send("Moved", 100, 350 - step * 60); s.send("Released", 100, 50);
    for (let i = 0; i < 400; i++) s.frame();
    await sleep(80);
    check("the app's IsLoadingLocked holds everything through a fling and stays set", M.IsLoadingLocked && starts.length === 0, `${starts.length} starts`);
    M.IsLoadingLocked = false; await sleep(100);
    check("... the app lifts it: loads start", starts.length > 0);
    s.scroll.Dispose();
  }
  // a fast wheel (a notch every frame) holds loads; when it stops the rows shown then load
  {
    const s = scene(); await settle(s); starts.length = 0;
    let held = 0;
    for (let i = 0; i < 40; i++) { s.wheel(100); s.frame(); await sleep(16); if (M.IsLoadingHeld) held++; }
    const startedHeld = starts.filter((x) => x.held).length;
    check("a fast wheel holds new loads, and none starts while held", held > 20 && startedHeld === 0, `${held} of 40 frames held, ${startedHeld} starts while held`);
    for (let i = 0; i < 25; i++) { s.frame(); await sleep(16); }
    check("... released after it stopped, the rows shown then load", !M.IsLoadingHeld && starts.some((x) => !x.held), `${starts.length} starts`);
    s.scroll.Dispose();
  }
  // three notches at once every 120 ms (a fast-spun wheel in a busy browser): no load starts between them from the second on
  {
    const s = scene(); await settle(s); starts.length = 0;
    let between = 0;
    for (let notch = 0; notch < 12; notch++) {
      const tN = performance.now();
      s.wheel(300);
      const before = starts.length;
      while (performance.now() - tN < 120) { s.frame(); await sleep(4); } // frames until the next notch, 120 ms on the clock
      if (notch > 0) between += starts.length - before;
    }
    check("notches 120 ms apart: no load starts between them from the second notch on", between === 0, `${between} starts`);
    for (let i = 0; i < 25; i++) { s.frame(); await sleep(16); }
    check("... released after the last one, the rows shown then load", !M.IsLoadingHeld && starts.length > 0);
    s.scroll.Dispose();
  }
  check("no scroll holds loads once they are gone", !M.IsLoadingHeld);

  console.log(failures ? `FAIL: ${failures} checks` : "OK: a fast scroll holds new picture loads until it slows");
  process.exit(failures ? 1 : 0);
})();
