// A list pulled past its edge springs back also when it is measured again on the way (drawnui-cross 6n-5, C#
// ScrollBounceRemeasureTests), checked in Node (`npm run check:scroll-bounce-remeasure`): a vertical scroll in a grid row
// beside a label whose text changes every frame while the list springs back, pulled past its top and past its end.
import { readFileSync } from "node:fs";
import {
  Super, SKRect, SKPoint, Canvas, SkiaAccessibilityManager, HoverManager, SkiaScroll, SkiaStack, SkiaGrid, SkiaShape, SkiaLabel,
  TouchActionEventArgs, MultitouchTracker, type AnimatorBase, type TouchActionType,
} from "../src/index.ts";

declare const CanvasKitInit: (o: { locateFile: () => string }) => Promise<any>;
const ROOT = process.cwd();
const W = 400, H = 600;
let failures = 0;
const check = (name: string, ok: boolean, detail = "") => { if (!ok) failures++; console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail ? ` (${detail})` : ""}`); };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
(globalThis as unknown as { window: unknown }).window = globalThis;

class FakeCanvas {
  readonly AccessibilityManager = new SkiaAccessibilityManager();
  readonly Hover = new HoverManager();
  readonly AnimatingControls = new Map<number, AnimatorBase>();
  RenderingScale = 1;
  GpuEpoch = 0;
  FrameTimeNanos = 0;
  Update(): void {}
  DisposeObject(o: { Dispose(): void }): void { o.Dispose(); }
  ControlLeft(): void {}
  RegisterAnimator(a: AnimatorBase): boolean { this.AnimatingControls.set(a.Uid, a); return true; }
  UnregisterAnimator(uid: number): void { this.AnimatingControls.delete(uid); }
}

(async () => {
  const CK = await CanvasKitInit({ locateFile: () => `${ROOT}/node_modules/canvaskit-wasm/bin/full/canvaskit.wasm` });
  (Super as unknown as { CK: unknown }).CK = CK;
  const face = CK.Typeface.MakeFreeTypeFaceFromData(readFileSync(`${ROOT}/samples/public/fonts/OpenSans-Regular.ttf`).buffer);
  Super.Fonts.set("FontText", new Map([[400, face]])); Super.DefaultTypeface = face; Super.DefaultFontAlias = "FontText";

  for (const [end, change] of [[false, 0], [true, 0], [true, -10], [true, 10]] as const) {
    const fake = new FakeCanvas();
    const label = new SkiaLabel(); label.Text = "0"; label.FontSize = 16;
    const list = new SkiaStack(); list.Spacing = 4;
    for (let i = 0; i < 30; i++) { const r = new SkiaShape(); r.HeightRequest = 60; r.HorizontalOptions = "Fill"; r.BackgroundColor = "#444"; list.AddSubView(r); }
    const scroll = new SkiaScroll(); scroll.Orientation = "Vertical"; scroll.VerticalOptions = "Fill"; scroll.HorizontalOptions = "Fill"; scroll.Content = list;
    const grid = new SkiaGrid(); grid.WidthRequest = W; grid.HeightRequest = H; grid.ColumnDefinitions = "Auto,*"; grid.RowDefinitions = "*";
    label.Column = 0; scroll.Column = 1;
    grid.AddSubView(label); grid.AddSubView(scroll);
    grid._superview = fake as unknown as Canvas;
    const surface = CK.MakeSurface(W, H);
    const frame = () => {
      fake.FrameTimeNanos = performance.now() * 1e6;
      for (const a of [...fake.AnimatingControls.values()]) a.TickFrame(fake.FrameTimeNanos);
      grid.Measure(W, H, 1); grid.Arrange(new SKRect(0, 0, W, H), W, H, 1);
      grid.Render({ Context: { Canvas: surface.getCanvas(), Surface: surface }, Destination: new SKRect(0, 0, W, H), Scale: 1 });
    };
    frame();
    if (end) { scroll.ScrollToBottom(0); for (let i = 0; i < 5; i++) frame(); }
    const edge = scroll.ViewportOffsetY;
    const c = Object.create(Canvas.prototype) as Record<string, unknown>;
    Object.assign(c, {
      gestures: "Lock", gestureOwner: null, content: grid, activeTouchIds: new Set(), pointerDownArgs: new Map(), previousTouchArgs: new Map(),
      pendingGestures: [], claimedTouches: new Set(), longPressTimers: new Map(), longPressed: new Set(), fingers: new MultitouchTracker(), dragStarted: new Set(), multiTouch: false, Update() {},
    });
    const canvas = c as unknown as Canvas & { ProcessPendingGestures(): void };
    const send = (type: TouchActionType, y: number) => {
      const a = new TouchActionEventArgs(); a.Id = 1; a.Type = type; a.Location = new SKPoint(300, y); a.Scale = 1; a.Timestamp = performance.now();
      canvas.OnTouchAction(a); canvas.ProcessPendingGestures(); frame();
    };
    const dir = end ? -1 : 1;
    send("Pressed", 300);
    for (let i = 1; i <= 10; i++) { await sleep(16); send("Moved", 300 + dir * i * 15); }
    const pulled = scroll.ViewportOffsetY - edge;
    await sleep(16);
    send("Released", 300 + dir * 150);
    // springing back, the text beside the list changes every frame: the grid measures the list again
    for (let k = 0; k < 120; k++) {
      if (change === 0) label.Text = `${k} ${"x".repeat(k % 5)}`;
      // the end itself moves while it springs back: rows removed or added
      if (k === 3 && change < 0) for (let i = 0; i < -change; i++) list.RemoveSubView(list.Children[list.Children.length - 1]);
      if (k === 3 && change > 0) for (let i = 0; i < change; i++) { const r = new SkiaShape(); r.HeightRequest = 60; r.HorizontalOptions = "Fill"; list.AddSubView(r); }
      frame(); await sleep(16);
    }
    const now = scroll.ViewportOffsetY, bounds = scroll.ContentOffsetBounds;
    // the old end lies past a shorter list: the new end; inside a longer one: it stays at the old end
    const target = !end ? 0 : change > 0 ? edge : bounds.Top;
    const what = change < 0 ? "10 rows removed on the way: it ends at the new end" : change > 0 ? "10 rows added on the way: it ends where it was, inside the content" : "measured again on the way: it springs back";
    check(`pulled past its ${end ? "end" : "top"}, ${what}`, Math.abs(pulled) > 10 && Math.abs(now - target) < 1 && now >= bounds.Top - 0.5 && now <= 0.5,
      `pulled ${pulled.toFixed(0)}, now ${now.toFixed(1)}, expected ${target.toFixed(1)}, bounds ${bounds.Top.toFixed(0)}..0`);
  }

  console.log(failures ? `FAIL: ${failures} checks` : "OK: spring-back survives a measure");
  process.exit(failures ? 1 : 0);
})();
