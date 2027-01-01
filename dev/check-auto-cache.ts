// AutoCache of SkiaScroll and SkiaDrawer (C# SkiaScroll / SkiaDrawer ApplyAutoCache), checked in Node
// (`npm run check:auto-cache`): a resting scroll draws from one picture of its viewport (Operations), a moving one with
// the app's UseCache; a drawer the other way round. AutoCache off gives the app's type back, also when switched off after
// the content was set. At rest the picture follows what changes inside: a row, an animated child, added items, an offset
// set by code.
import {
  Super, SKRect, SKPoint, Canvas, SkiaAccessibilityManager, HoverManager, SkiaShape, SkiaStack, SkiaScroll, SkiaDrawer, SkiaLayer,
  TouchActionEventArgs, MultitouchTracker, SkiaDynamicDrawnCell, type AnimatorBase, type TouchActionType,
} from "../src/index.ts";

declare const CanvasKitInit: (o: { locateFile: () => string }) => Promise<any>;
const ROOT = process.cwd();
const W = 200, H = 300;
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

  const host = (root: SkiaLayer) => {
    const fake = new FakeCanvas(); root._superview = fake as unknown as Canvas;
    let ms = 1000;
    const frame = () => {
      ms += 16;
      for (const a of [...fake.AnimatingControls.values()]) if (!a.IsPaused) a.TickFrame(Math.round(ms * 1_000_000));
      surface.getCanvas().clear(CK.BLACK);
      root.Measure(W, H, 1); root.Arrange(new SKRect(0, 0, W, H), W, H, 1);
      root.Render({ Context: { Canvas: surface.getCanvas(), Surface: surface }, Destination: new SKRect(0, 0, W, H), Scale: 1 });
    };
    const frames = (n: number) => { for (let i = 0; i < n; i++) frame(); };
    const c = Object.create(Canvas.prototype) as Record<string, unknown>;
    Object.assign(c, {
      gestures: "Lock", gestureOwner: null, content: root, activeTouchIds: new Set(), pointerDownArgs: new Map(), previousTouchArgs: new Map(),
      pendingGestures: [], claimedTouches: new Set(), longPressTimers: new Map(), longPressed: new Set(), fingers: new MultitouchTracker(), dragStarted: new Set(), multiTouch: false, RenderingScale: 1, Update() {},
    });
    const canvas = c as unknown as Canvas & { ProcessPendingGestures(): void };
    const send = (type: TouchActionType, x: number, y: number) => {
      const a = new TouchActionEventArgs(); a.Id = 1; a.Type = type; a.Location = new SKPoint(x, y); a.Scale = 1; a.Timestamp = ms;
      canvas.OnTouchAction(a); canvas.ProcessPendingGestures(); ms += 16; frame();
    };
    /** The color at (x, y) as "r,g,b". */
    const at = (x: number, y: number) => { const p = surface.makeImageSnapshot().readPixels(x, y, { width: 1, height: 1, colorType: CK.ColorType.RGBA_8888, alphaType: CK.AlphaType.Unpremul, colorSpace: CK.ColorSpace.SRGB }); return `${p[0]},${p[1]},${p[2]}`; };
    return { frames, send, at };
  };

  /** A scroll of 20 rows 60 high, row i colored by i. */
  const scrollScene = () => {
    const scroll = new SkiaScroll(); scroll.HorizontalOptions = "Fill"; scroll.VerticalOptions = "Fill";
    const stack = new SkiaStack(); stack.Spacing = 0; stack.HorizontalOptions = "Fill";
    const rows: SkiaShape[] = [];
    for (let i = 0; i < 20; i++) { const r = new SkiaShape(); r.HorizontalOptions = "Fill"; r.HeightRequest = 60; r.BackgroundColor = i % 2 ? "#0000FF" : "#00FF00"; rows.push(r); stack.AddSubView(r); }
    scroll.Content = stack;
    const root = new SkiaLayer(); root.WidthRequest = W; root.HeightRequest = H; root.AddSubView(scroll);
    return { scroll, stack, rows, root, ...host(root) };
  };

  {
    const { scroll, frames, send } = scrollScene();
    frames(3);
    check("a resting scroll draws from a picture (Operations)", scroll.UsingCacheType === "Operations" && !!scroll.RenderObject, scroll.UsingCacheType);
    send("Pressed", 100, 250); for (let y = 230; y >= 100; y -= 20) send("Moved", 100, y);
    check("while it moves, the app's UseCache (None)", scroll.UsingCacheType === "None", scroll.UsingCacheType);
    send("Released", 100, 100); frames(200);
    check("at rest again, Operations", scroll.UsingCacheType === "Operations", scroll.UsingCacheType);
    scroll.UseCache = "Image";
    send("Pressed", 100, 250); send("Moved", 100, 200); send("Moved", 100, 150);
    check("moving with the app's UseCache Image: Image", scroll.UsingCacheType === "Image", scroll.UsingCacheType);
    send("Released", 100, 150); frames(200);
    scroll.AutoCache = false;
    check("AutoCache switched off after the content was set: the app's Image", scroll.UsingCacheType === "Image", scroll.UsingCacheType);
    scroll.UseCache = "None";
    check("AutoCache off and the app's None: None", scroll.UsingCacheType === "None", scroll.UsingCacheType);
  }
  {
    const { scroll, rows, at, frames } = scrollScene();
    frames(3);
    check("row 0 is green", at(100, 30) === "0,255,0", at(100, 30));
    rows[0].BackgroundColor = "#FF0000"; rows[0].Update(); frames(1);
    check("a row changed at rest shows at once", at(100, 30) === "255,0,0", at(100, 30));
    rows[0].Opacity = 0.0; rows[0].RepaintComposition(); frames(1);
    check("a row faded at rest (composition only) shows at once", at(100, 30) === "0,0,0", at(100, 30));
    scroll.ScrollTo(0, -60, 0, true); frames(2);
    check("an offset set by code at rest shows at once (row 1 at the top)", at(100, 30) === "0,0,255", `${at(100, 30)}, ${scroll.ViewportOffsetY}`);
    scroll.ViewportOffsetY = -120; frames(1);
    check("an offset set each frame records each frame (row 2 at the top)", at(100, 30) === "0,255,0", at(100, 30));
  }
  {
    // an animated child at rest stays live: it changes every frame through its own invalidation
    const { rows, at, frames } = scrollScene();
    frames(3);
    const colors = ["#FF0000", "#00FFFF", "#FFFF00"], seen: string[] = [];
    for (const c of colors) { rows[0].BackgroundColor = c; rows[0].Update(); frames(1); seen.push(at(100, 30)); }
    check("a child changing every frame at rest stays live", seen.join(" ") === "255,0,0 0,255,255 255,255,0", seen.join(" "));
  }
  {
    // items added to a templated list at rest
    class Row extends SkiaDynamicDrawnCell {
      constructor() { super(); this.Type = "Absolute"; this.HorizontalOptions = "Fill"; this.HeightRequest = 60; }
      protected override SetContent(ctx: unknown): void { if (ctx != null) this.BackgroundColor = (ctx as { c: string }).c; }
    }
    const scroll = new SkiaScroll(); scroll.HorizontalOptions = "Fill"; scroll.VerticalOptions = "Fill";
    const list = new SkiaStack(); list.HorizontalOptions = "Fill"; list.Spacing = 0; list.RecyclingTemplate = "Enabled"; list.MeasureItemsStrategy = "MeasureVisible";
    list.ItemTemplate = () => new Row(); list.ItemsSource = [{ c: "#00FF00" }];
    scroll.Content = list;
    const root = new SkiaLayer(); root.WidthRequest = W; root.HeightRequest = H; root.AddSubView(scroll);
    const { frames, at } = host(root);
    frames(3);
    check("one item, nothing under it", at(100, 90) === "0,0,0", at(100, 90));
    list.ItemsSource = [...list.ItemsSource, { c: "#FF0000" }]; frames(2);
    check("an item added at rest shows at once", at(100, 90) === "255,0,0", at(100, 90));
  }
  {
    const drawer = new SkiaDrawer(); drawer.Direction = "FromLeft"; drawer.WidthRequest = 150; drawer.HeaderSize = 20; drawer.VerticalOptions = "Fill";
    const panel = new SkiaShape(); panel.HorizontalOptions = "Fill"; panel.VerticalOptions = "Fill"; panel.BackgroundColor = "#FF0000"; drawer.AddSubView(panel);
    const root = new SkiaLayer(); root.WidthRequest = W; root.HeightRequest = H; root.AddSubView(drawer);
    const { frames } = host(root);
    frames(3);
    check("a resting drawer uses the app's UseCache (None)", drawer.UsingCacheType === "None", drawer.UsingCacheType);
    drawer.IsOpen = true; frames(2);
    check("a sliding drawer moves one picture (Operations)", drawer.UsingCacheType === "Operations", drawer.UsingCacheType);
    frames(200);
    check("the drawer at rest again: the app's UseCache", drawer.UsingCacheType === "None" && drawer.IsOpen, `${drawer.UsingCacheType} open ${drawer.IsOpen}`);
    drawer.AutoCache = false; drawer.IsOpen = false; frames(2);
    check("AutoCache off: a sliding drawer uses the app's UseCache", drawer.UsingCacheType === "None", drawer.UsingCacheType);
  }
  console.log(failures === 0 ? "OK: auto cache" : `FAIL: ${failures} checks`);
  process.exit(failures === 0 ? 0 : 1);
})();
