// SkiaScroll taps after a pan or on a fling (C# SwipeTapOrderTests, SkiaScroll.Gestures.cs _pannedThisPress), checked in
// Node (`npm run check:swipe-tap`) through the engine Canvas touch state machine (Pressed / Moved / Released):
// 1. a press during which the scroll panned taps NO row, whatever order Tapped and Up arrive in (a host can send its own
//    Tapped after Up for a press it saw as a micro-pan), and the list still flings;
// 2. a press without a pan taps its row, and so does a press that wobbled a pixel or two and was let go slowly
//    (released under SkiaScroll.TapMaxVelocity, C# DesktopTapWobbleTests): it neither flings nor keeps panning;
// 3. a press on a list still flinging stops the fling and taps no row, as Android and iOS lists; the next press taps.
import {
  Super, SKRect, SKPoint, Canvas, SkiaAccessibilityManager, HoverManager, SkiaShape, SkiaStack, SkiaScroll, SkiaGesturesParameters,
  TouchActionEventArgs, MultitouchTracker, type SkiaControl, type AnimatorBase, type TouchActionType,
} from "../src/index.ts";

declare const CanvasKitInit: (o: { locateFile: () => string }) => Promise<any>;
const ROOT = process.cwd();
const W = 400, H = 700;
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

  /** A vertical list of 200 rows 60 tall that count their taps, in a 400 x 700 canvas fed raw pointer events. */
  const scene = () => {
    const taps: number[] = [];
    const scroll = new SkiaScroll(); scroll.Orientation = "Vertical"; scroll.HorizontalOptions = "Fill"; scroll.VerticalOptions = "Fill";
    const stack = new SkiaStack(); stack.Spacing = 0; stack.HorizontalOptions = "Fill";
    for (let i = 0; i < 200; i++) { const r = new SkiaShape(); r.HorizontalOptions = "Fill"; r.HeightRequest = 60; r.BackgroundColor = i % 2 ? "#333" : "#555"; r.Tapped = () => { taps.push(i); }; stack.AddSubView(r); }
    scroll.Content = stack;
    const fake = new FakeCanvas();
    scroll._superview = fake as unknown as Canvas;
    let ms = 1000;
    const frame = () => {
      ms += 16;
      for (const a of [...fake.AnimatingControls.values()]) if (!a.IsPaused) a.TickFrame(Math.round(ms * 1_000_000));
      const surface = CK.MakeSurface(W, H);
      scroll.Measure(W, H, 1); scroll.Arrange(new SKRect(0, 0, W, H), W, H, 1);
      scroll.Render({ Context: { Canvas: surface.getCanvas(), Surface: surface }, Destination: new SKRect(0, 0, W, H), Scale: 1 });
      surface.delete();
    };
    frame();
    const c = Object.create(Canvas.prototype) as Record<string, unknown>;
    Object.assign(c, {
      gestures: "Lock", gestureOwner: null, content: scroll, activeTouchIds: new Set(), pointerDownArgs: new Map(), previousTouchArgs: new Map(),
      pendingGestures: [], claimedTouches: new Set(), longPressTimers: new Map(), longPressed: new Set(), fingers: new MultitouchTracker(), multiTouch: false, Update() {},
    });
    const canvas = c as unknown as Canvas & { ProcessPendingGestures(): void; ProcessGestures(r: SkiaControl, p: SkiaGesturesParameters): SkiaControl | null };
    const send = (type: TouchActionType, x: number, y: number) => {
      const a = new TouchActionEventArgs(); a.Id = 1; a.Type = type; a.Location = new SKPoint(x, y); a.Scale = 1; a.Timestamp = ms;
      canvas.OnTouchAction(a);
      canvas.ProcessPendingGestures();
      frame();
    };
    /** A Tapped the host sends by itself (a host's own tap after Up, or one before it). */
    const tapEvent = (x: number, y: number) => {
      const a = new TouchActionEventArgs(); a.Id = 1; a.Location = new SKPoint(x, y); a.StartingLocation = a.Location; a.Scale = 1;
      canvas.ProcessGestures(scroll, SkiaGesturesParameters.Create("Tapped", a));
    };
    const flick = (tap: "after" | "before" | "none") => {
      send("Pressed", 200, 600);
      for (let y = 560; y >= 300; y -= 40) send("Moved", 200, y);
      if (tap === "before") tapEvent(200, 300);
      send("Released", 200, 300);
      if (tap === "after") tapEvent(200, 300);
    };
    /** A press that wobbles 3 points over 300 ms and is let go slowly (a mouse click with a slight move). */
    const wobble = (tap: "after" | "before") => {
      send("Pressed", 200, 300);
      for (const y of [299, 298, 297]) { ms += 84; send("Moved", 200, y); }
      ms += 84;
      if (tap === "before") tapEvent(200, 297);
      send("Released", 200, 297);
      if (tap === "after") tapEvent(200, 297);
    };
    const press = (x: number, y: number) => { send("Pressed", x, y); send("Released", x, y); tapEvent(x, y); frame(); };
    const flinging = () => scroll.IsScrolling;
    return { scroll, taps, frame, flick, wobble, press, flinging, panned: () => scroll.ViewportOffsetY };
  };

  for (const order of ["after", "before"] as const) {
    const s = scene();
    s.flick(order);
    const flung = s.flinging();
    for (let i = 0; i < 3; i++) s.frame();
    check(`a pan, then Tapped ${order} Up: no row tapped, the list flings`, s.taps.length === 0 && flung, `taps ${JSON.stringify(s.taps)}, flinging ${flung}, offset ${s.scroll.ViewportOffsetY.toFixed(0)}`);
  }
  for (const order of ["after", "before"] as const) {
    const s = scene();
    s.wobble(order);
    const flung = s.flinging();
    for (let i = 0; i < 4; i++) s.frame();
    check(`a press that wobbled 3 points and was let go slowly, Tapped ${order} Up: taps its row, no fling`, JSON.stringify(s.taps) === "[5]" && !flung && !s.flinging(),
      `taps ${JSON.stringify(s.taps)}, flinging ${flung}, offset ${s.panned().toFixed(1)}`);
  }
  {
    const s = scene();
    s.press(200, 130);
    check("a press without a pan taps its row", JSON.stringify(s.taps) === "[2]", `taps ${JSON.stringify(s.taps)}`);
  }
  {
    const s = scene();
    s.flick("none");
    for (let i = 0; i < 2; i++) s.frame();
    const before = s.flinging(), offset = s.scroll.ViewportOffsetY;
    s.press(200, 300);
    for (let i = 0; i < 4; i++) s.frame();
    const stopped = !s.flinging() && Math.abs(s.scroll.ViewportOffsetY - offset) < 120;
    check("a press on a flinging list stops it and taps no row", before && stopped && s.taps.length === 0, `flinging before ${before}, after ${s.flinging()}, taps ${JSON.stringify(s.taps)}`);
    s.press(200, 300);
    check("... and the next press taps its row", s.taps.length === 1, `taps ${JSON.stringify(s.taps)}`);
  }

  console.log(failures ? `FAIL: ${failures} checks` : "OK: a press that panned or stopped a fling taps no row");
  process.exit(failures ? 1 : 0);
})();
