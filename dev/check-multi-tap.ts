// Multi-tap (C# OnTapped(numberOfTaps, ...), MultiTapCounter, MultiTapTests), checked in Node (`npm run check:multi-tap`)
// through the engine Canvas touch state machine: MultiTapped runs on the last tap of a series and counting starts over
// (four quick taps = two doubles); the gap is the longest pause between two taps, by the time of the touch events; taps
// more than 40 points apart or on another item (a recycled cell) start a new series; Tapped still runs on every tap; a
// count below 1 is refused.
import { Super, SKRect, SKPoint, Canvas, SkiaAccessibilityManager, HoverManager, SkiaShape, SkiaLayer, TouchActionEventArgs, MultitouchTracker, SkiaControl, type AnimatorBase, type TouchActionType } from "../src/index.ts";

declare const CanvasKitInit: (o: { locateFile: () => string }) => Promise<any>;
const ROOT = process.cwd();
const W = 400, H = 400;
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
  const surface = CK.MakeSurface(W, H);

  const scene = (taps: number, gapMs = -1) => {
    const log = { taps: 0, multi: 0 };
    const box = new SkiaShape(); box.WidthRequest = 300; box.HeightRequest = 300; box.BackgroundColor = "#555";
    box.NumberOfTaps = taps; box.MultiTapGapMs = gapMs;
    box.Tapped = () => { log.taps++; }; box.MultiTapped = () => { log.multi++; };
    const root = new SkiaLayer(); root.WidthRequest = W; root.HeightRequest = H; root.AddSubView(box);
    const fake = new FakeCanvas(); root._superview = fake as unknown as Canvas;
    let ms = 1000;
    const frame = () => { root.Measure(W, H, 1); root.Arrange(new SKRect(0, 0, W, H), W, H, 1); root.Render({ Context: { Canvas: surface.getCanvas(), Surface: surface }, Destination: new SKRect(0, 0, W, H), Scale: 1 }); };
    frame();
    const c = Object.create(Canvas.prototype) as Record<string, unknown>;
    Object.assign(c, {
      gestures: "Lock", gestureOwner: null, content: root, activeTouchIds: new Set(), pointerDownArgs: new Map(), previousTouchArgs: new Map(),
      pendingGestures: [], claimedTouches: new Set(), longPressTimers: new Map(), longPressed: new Set(), fingers: new MultitouchTracker(), dragStarted: new Set(), multiTouch: false, RenderingScale: 1, Update() {},
    });
    const canvas = c as unknown as Canvas & { ProcessPendingGestures(): void };
    const send = (type: TouchActionType, x: number, y: number) => {
      const a = new TouchActionEventArgs(); a.Id = 1; a.Type = type; a.Location = new SKPoint(x, y); a.Scale = 1; a.Timestamp = ms;
      canvas.OnTouchAction(a); canvas.ProcessPendingGestures(); frame();
    };
    /** One tap at (x, y), `after` ms after the previous one. */
    const tap = (after: number, x = 150, y = 150) => { ms += after; send("Pressed", x, y); ms += 40; send("Released", x, y); };
    return { box, log, tap };
  };

  {
    const { log, tap } = scene(2);
    tap(500); tap(200);
    check("two quick taps: one double, Tapped twice", log.multi === 1 && log.taps === 2, `multi ${log.multi}, taps ${log.taps}`);
    tap(200); tap(200);
    check("four quick taps: two doubles", log.multi === 2 && log.taps === 4, `multi ${log.multi}, taps ${log.taps}`);
    tap(200);
    check("a fifth tap starts a new series", log.multi === 2, `multi ${log.multi}`);
  }
  {
    const { log, tap } = scene(2);
    tap(500); tap(400); // 360 ms between the release and the next press: more than the default 350
    check("a pause longer than MultiTapGapMsDefault (350) is no double", log.multi === 0 && log.taps === 2, `multi ${log.multi}`);
  }
  {
    const { log, tap } = scene(2, 600);
    tap(500); tap(500);
    check("MultiTapGapMs 600 counts a pause of 460 ms", log.multi === 1, `multi ${log.multi}`);
  }
  {
    const { log, tap } = scene(2);
    tap(500, 50, 50); tap(100, 120, 50);
    check("taps 70 points apart are no double", log.multi === 0, `multi ${log.multi}`);
    tap(100, 140, 70);
    check("taps 28 points apart are a double", log.multi === 1, `multi ${log.multi}`);
  }
  {
    const { box, log, tap } = scene(2);
    box.BindingContext = "item 1"; tap(500);
    box.BindingContext = "item 2"; tap(100);
    check("a recycled cell bound to another item between the taps: no double", log.multi === 0, `multi ${log.multi}`);
    tap(100);
    check("two taps on the same item: a double", log.multi === 1, `multi ${log.multi}`);
  }
  {
    const { log, tap } = scene(3);
    tap(500); tap(100);
    check("NumberOfTaps 3: two taps run nothing", log.multi === 0, `multi ${log.multi}`);
    tap(100);
    check("NumberOfTaps 3: the third tap runs it", log.multi === 1, `multi ${log.multi}`);
  }
  {
    const { box, log, tap } = scene(2);
    box.Tapped = undefined;
    tap(500); tap(100);
    check("MultiTapped alone, without Tapped, still counts", log.multi === 1, `multi ${log.multi}`);
  }
  {
    // Enter, Space or a screen reader press the control (OnAccessibilityActivated): a tap at the current time
    const { box, log } = scene(2);
    box.OnAccessibilityActivated(); await new Promise((r) => setTimeout(r, 100)); box.OnAccessibilityActivated();
    check("two quick keyboard / screen-reader presses: a double", log.multi === 1 && log.taps === 2, `multi ${log.multi}, taps ${log.taps}`);
    await new Promise((r) => setTimeout(r, 450)); box.OnAccessibilityActivated();
    check("a press 450 ms later starts a new series", log.multi === 1, `multi ${log.multi}`);
  }
  let refused = false; try { new SkiaControl().NumberOfTaps = 0; } catch { refused = true; }
  check("a count below 1 is refused", refused);

  console.log(failures === 0 ? "OK: multi-tap" : `FAIL: ${failures} checks`);
  process.exit(failures === 0 ? 0 : 1);
})();
