// Gesture owner (drawnui-cross 6n, C# a32a6aac GestureOwnershipTests), checked in Node (`npm run check:gesture-owner`)
// through the engine Canvas touch state machine (Pressed / Moved / Released -> Down / Panning / Up): the control that
// consumed the last event is offered the next one first, wherever the finger is. A horizontal strip dragged left and
// then down out of it keeps the gesture: a full-screen sibling under it gets no pans, and a vertical page scroll
// around it does not move.
import {
  Super, SKRect, SKPoint, Thickness, Canvas, SkiaAccessibilityManager, HoverManager, SkiaLayer, SkiaLayout, SkiaRow, SkiaShape,
  SkiaScroll, TouchActionEventArgs, MultitouchTracker, type SkiaControl, type AnimatorBase, type TouchActionType,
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

/** C# Strip(top): a horizontal scroll of 30 tiles, 100 tall, `top` points down the page. */
function strip(top: number): SkiaScroll {
  const s = new SkiaScroll(); s.Orientation = "Horizontal"; s.HeightRequest = 100; s.HorizontalOptions = "Fill"; s.VerticalOptions = "Start";
  s.Margin = new Thickness(0, top, 0, 0);
  const row = new SkiaRow(); row.Spacing = 4;
  for (let i = 0; i < 30; i++) { const t = new SkiaShape(); t.BackgroundColor = "#008080"; t.WidthRequest = 80; t.HeightRequest = 80; row.AddSubView(t); }
  s.Content = row;
  return s;
}

/** The engine Canvas without its DOM, fed raw pointer events: only its touch state machine and routing run. */
function robot(root: SkiaControl) {
  const fake = new FakeCanvas();
  root._superview = fake as unknown as Canvas;
  const layout = () => { root.Measure(W, H, 1); root.Arrange(new SKRect(0, 0, W, H), W, H, 1); };
  layout();
  const c = Object.create(Canvas.prototype) as Record<string, unknown>;
  Object.assign(c, {
    gestures: "Lock", gestureOwner: null, content: root, activeTouchIds: new Set(), pointerDownArgs: new Map(), previousTouchArgs: new Map(),
    pendingGestures: [], claimedTouches: new Set(), longPressTimers: new Map(), longPressed: new Set(), fingers: new MultitouchTracker(), dragStarted: new Set(), multiTouch: false, Update() {},
  });
  const canvas = c as unknown as Canvas & { ProcessPendingGestures(): void };
  let t = 1000;
  const send = (type: TouchActionType, x: number, y: number) => {
    const a = new TouchActionEventArgs(); a.Id = 1; a.Type = type; a.Location = new SKPoint(x, y); a.Scale = 1; a.Timestamp = (t += 16);
    canvas.OnTouchAction(a);
    canvas.ProcessPendingGestures();
    layout();
  };
  /** A long press reported now at (x, y), as the C# test does while the finger is over another row. */
  const longPress = (x: number, y: number) => {
    const a = new TouchActionEventArgs(); a.Id = 1; a.Type = "Moved"; a.Location = new SKPoint(x, y); a.StartingLocation = a.Location; a.Scale = 1; a.Timestamp = (t += 16);
    (canvas as unknown as { OnGestureEvent(a: TouchActionEventArgs, t: string): void }).OnGestureEvent(a, "LongPressing");
    canvas.ProcessPendingGestures();
  };
  /** The touch context menu of the press, raised now at (x, y) (it follows the long press on touch, 6cb). */
  const contextMenu = (x: number, y: number) => {
    Object.assign(c, { Element: { getBoundingClientRect: () => ({ left: 0, top: 0 }) }, tooltipController: { CloseOnInput() {} } });
    (globalThis as unknown as { MouseEvent: unknown }).MouseEvent ??= class {};
    return (canvas as unknown as { RaiseTouchContextMenu(x: number, y: number): boolean }).RaiseTouchContextMenu(x, y);
  };
  return { down: (x: number, y: number) => send("Pressed", x, y), move: (x: number, y: number) => send("Moved", x, y), up: (x: number, y: number) => send("Released", x, y), longPress, contextMenu };
}

(async () => {
  const CK = await CanvasKitInit({ locateFile: () => `${ROOT}/node_modules/canvaskit-wasm/bin/full/canvaskit.wasm` });
  (Super as unknown as { CK: unknown }).CK = CK;

  {
    // a horizontal strip over a full-screen sibling, in a page root that keeps gestures from the pages below
    const s = strip(300);
    let siblingPans = 0;
    const sibling = new SkiaLayout(); sibling.HorizontalOptions = "Fill"; sibling.VerticalOptions = "Fill";
    sibling.ConsumeGestures = (_, e) => { if (e.Args.Type === "Panning" && s.IsUserPanning) siblingPans++; };
    const root = new SkiaLayer(); root.WidthRequest = W; root.HeightRequest = H; root.BlockGesturesBelow = true;
    root.AddSubView(sibling); root.AddSubView(s);
    const r = robot(root);
    r.down(300, 350);
    for (let i = 1; i <= 10; i++) r.move(300 - i * 15, 350); // left: the strip scrolls
    const scrolled = Math.abs(s.ViewportOffsetX);
    for (let i = 1; i <= 8; i++) r.move(150, 350 + i * 15); // then down, out of the strip, without lifting
    r.up(150, 470);
    check("strip dragged left then down out of it: it keeps the gesture, the sibling below gets no pans", scrolled > 50 && siblingPans === 0,
      `strip offset ${scrolled.toFixed(0)}, sibling pans ${siblingPans}`);
  }

  {
    // the strip inside a vertical page scroll: dragged left, then up, the page does not move
    const s = strip(200);
    const content = new SkiaLayer(); content.HorizontalOptions = "Fill"; content.AddSubView(s);
    for (let i = 0; i < 12; i++) {
      const b = new SkiaShape(); b.BackgroundColor = "#483D8B"; b.HeightRequest = 80; b.HorizontalOptions = "Fill"; b.Margin = new Thickness(0, 320 + i * 90, 0, 0);
      content.AddSubView(b);
    }
    const page = new SkiaScroll(); page.Orientation = "Vertical"; page.WidthRequest = W; page.HeightRequest = H; page.Content = content;
    const r = robot(page);
    r.down(300, 250);
    for (let i = 1; i <= 10; i++) r.move(300 - i * 15, 250);
    const scrolled = Math.abs(s.ViewportOffsetX);
    let maxPage = 0;
    for (let i = 1; i <= 8; i++) { r.move(150, 250 - i * 15); maxPage = Math.max(maxPage, Math.abs(page.ViewportOffsetY)); }
    r.up(150, 130);
    check("strip in a vertical page scroll dragged left then up: the page stays", scrolled > 50 && maxPage < 1,
      `strip offset ${scrolled.toFixed(0)}, page moved ${maxPage.toFixed(1)}`);
  }

  {
    // drawnui-cross 6n-5: a row dragged slowly by its grip; the page root (BlockGesturesBelow) consumes the long press
    // reported on the way, while the finger is over another row: the drag stays with its row
    const pans = [0, 0];
    const root = new SkiaLayer(); root.WidthRequest = W; root.HeightRequest = H; root.BlockGesturesBelow = true;
    root.ConsumeGestures = (_, e) => { if (e.Args.Type === "LongPressing") e.Consumed = true; };
    let menus = 0;
    root.ContextMenu = () => { menus++; return true; };
    for (let i = 0; i < 2; i++) {
      const row = new SkiaLayout(); row.HorizontalOptions = "Fill"; row.HeightRequest = 100; row.Margin = new Thickness(0, 100 + i * 120, 0, 0);
      row.ConsumeGestures = (_, e) => { if (e.Args.Type === "Down" || e.Args.Type === "Panning") { if (e.Args.Type === "Panning") pans[i]++; e.Consumed = true; } };
      root.AddSubView(row);
    }
    const r = robot(root);
    r.down(200, 150);
    for (let i = 1; i <= 8; i++) r.move(200, 150 + i * 15); // slowly down onto the second row (220..320)
    r.longPress(200, 270);
    r.contextMenu(200, 270); // and its touch context menu, taken by the root too
    const before = [...pans];
    for (let i = 1; i <= 5; i++) r.move(200, 270 + i * 5);
    r.up(200, 295);
    check("a long press and a context menu consumed by the page root in the middle of a drag: the moves stay with the dragged row", menus === 1 && pans[0] > before[0] && pans[1] === 0,
      `menus ${menus}, first row ${before[0]} -> ${pans[0]} pans, second row ${pans[1]}`);
  }

  {
    // drawnui-cross 6n-5: the grip is pressed and held still until the long press fires, only then dragged; the page
    // root (BlockGesturesBelow) takes the long press and the touch context menu before the first move: the row follows
    const pans = [0, 0];
    const root = new SkiaLayer(); root.WidthRequest = W; root.HeightRequest = H; root.BlockGesturesBelow = true;
    root.ConsumeGestures = (_, e) => { if (e.Args.Type === "LongPressing") e.Consumed = true; };
    let menus = 0;
    root.ContextMenu = () => { menus++; return true; };
    for (let i = 0; i < 2; i++) {
      const row = new SkiaLayout(); row.HorizontalOptions = "Fill"; row.HeightRequest = 100; row.Margin = new Thickness(0, 100 + i * 120, 0, 0);
      row.ConsumeGestures = (_, e) => { if (e.Args.Type === "Down" || e.Args.Type === "Panning") { if (e.Args.Type === "Panning") pans[i]++; e.Consumed = true; } };
      root.AddSubView(row);
    }
    const r = robot(root);
    r.down(200, 150);
    r.longPress(200, 150); // held still past the long press
    r.contextMenu(200, 150);
    for (let i = 1; i <= 10; i++) r.move(200, 150 + i * 15); // then dragged down over the second row
    r.up(200, 300);
    check("held until the long press, taken by the page root with its context menu, then dragged: the row follows", menus === 1 && pans[0] > 3 && pans[1] === 0,
      `menus ${menus}, first row ${pans[0]} pans, second row ${pans[1]}`);
  }

  console.log(failures ? `FAIL: ${failures} checks` : "OK: the gesture stays with its owner");
  process.exit(failures ? 1 : 0);
})();
