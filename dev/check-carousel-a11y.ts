// Keyboard and screen readers in a SkiaCarousel (`npm run check:carousel-a11y`, as DrawnUi.Net CarouselAccessibilityTests):
// only the current slide is read and has Tab stops, also with neighbours peeking in and looped, so Tab leaves the carousel
// after it; the arrow keys along it turn it (not when it takes no gestures) and focus goes to the slide that comes.
import {
  Super, SKRect, SkiaAccessibilityManager, SkiaCarousel, SkiaShape, SkiaStack, SkiaDynamicDrawnCell, Aria, type SkiaControl, type AnimatorBase, type Canvas,
} from "../src/index.ts";

declare const CanvasKitInit: (o: { locateFile: () => string }) => Promise<any>;
const ROOT = process.cwd();
let failures = 0;
const check = (name: string, ok: boolean, detail = "") => { if (!ok) failures++; console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail ? ` (${detail})` : ""}`); };

class FakeCanvas {
  readonly AccessibilityManager = new SkiaAccessibilityManager();
  readonly AnimatingControls = new Map<number, AnimatorBase>();
  RenderingScale = 1;
  GpuEpoch = 0;
  Update(): void {}
  readonly disposeQueue: { Dispose(): void }[] = [];
  DisposeObject(o: { Dispose(): void }): void { this.disposeQueue.push(o); }
  RegisterAnimator(a: AnimatorBase): boolean { this.AnimatingControls.set(a.Uid, a); return true; }
  UnregisterAnimator(uid: number): void { this.AnimatingControls.delete(uid); }
}

const button = (name: string) => Object.assign(new SkiaShape(), { HeightRequest: 30, WidthRequest: 60, AccessibilityRole: Aria.RoleButton, AccessibilityLabel: name, Tapped: () => {} });
const slide = (i: number) => { const s = new SkiaStack(); s.Spacing = 4; s.AddSubView(button(`${i}a`)); s.AddSubView(button(`${i}b`)); return s; };
class Cell extends SkiaDynamicDrawnCell {
  private readonly a = button("a"); private readonly b = button("b");
  constructor() { super(); const s = new SkiaStack(); s.Spacing = 4; s.AddSubView(this.a); s.AddSubView(this.b); this.AddSubView(s); }
  protected override SetContent(ctx: unknown): void { this.a.AccessibilityLabel = `${ctx}a`; this.b.AccessibilityLabel = `${ctx}b`; }
}

(async () => {
  const CK = await CanvasKitInit({ locateFile: () => `${ROOT}/node_modules/canvaskit-wasm/bin/full/canvaskit.wasm` });
  (Super as unknown as { CK: unknown }).CK = CK;
  const W = 400, H = 400;
  const surface = CK.MakeSurface(W, H);

  const create = (looped: boolean, templated = false, vertical = false) => {
    const carousel = new SkiaCarousel(); carousel.HeightRequest = 150; carousel.HorizontalOptions = "Fill"; carousel.IsLooped = looped; carousel.IsVertical = vertical; carousel.SidesOffset = 60;
    if (templated) { carousel.ItemTemplate = () => new Cell(); carousel.ItemsSource = [0, 1, 2, 3]; }
    else for (let i = 0; i < 4; i++) carousel.AddSubView(slide(i));
    const page = new SkiaStack(); page.WidthRequest = W; page.HeightRequest = H;
    page.AddSubView(button("before")); page.AddSubView(carousel); page.AddSubView(button("after"));
    const fake = new FakeCanvas(), mgr = fake.AccessibilityManager; mgr.MinUpdateIntervalMs = 0;
    page._superview = fake as unknown as Canvas;
    let focused: SkiaControl | undefined, ms = 0;
    mgr.OnKeyboardFocusRequested((n) => { focused = n; });
    const frames = async (n: number) => {
      for (let i = 0; i < n; i++) {
        ms += 16;
        for (const a of [...fake.AnimatingControls.values()]) if (!a.IsPaused) a.TickFrame(Math.round(ms * 1_000_000));
        page.Measure(W, H, 1); page.Arrange(new SKRect(0, 0, W, H), W, H, 1);
        page.Render({ Context: { Canvas: surface.getCanvas(), Surface: surface }, Destination: new SKRect(0, 0, W, H), Scale: 1 });
        for (const o of fake.disposeQueue.splice(0)) o.Dispose();
        mgr.OnFrameEnd(1, W, H, () => {});
        await new Promise((r) => setTimeout(r, 1));
      }
    };
    // Tab = the browser's order over the overlay: the snapshot's Tab stops (TabThroughList first, as the overlay does)
    const tab = async (back = false) => {
      if (!(focused && mgr.TabThroughList(focused, !back))) { const n = mgr.NextTabStop(focused, !back); focused = n; if (n) mgr.NotifyFocused(n); }
      await frames(40);
      if (focused && !mgr.Snapshot.some((x) => x.Source === focused)) focused = undefined;
      return focused?.AccessibilityLabel ?? "none";
    };
    const key = async (k: string) => { if (focused) SkiaAccessibilityManager.Key(focused, k); await frames(60); if (focused) mgr.NotifyFocused(focused); return focused?.AccessibilityLabel ?? "none"; };
    const labels = () => mgr.Snapshot.map((n) => n.Label).join(",");
    return { carousel, mgr, frames, tab, key, labels };
  };

  for (const looped of [false, true]) for (const templated of [false, true]) {
    const name = `${looped ? "looped" : "not looped"}${templated ? ", templated" : ""}`;
    {
      const c = create(looped, templated); await c.frames(10);
      check(`${name}: only the current slide is read`, c.labels() === "before,0a,0b,after", c.labels());
      const fwd = [await c.tab(), await c.tab(), await c.tab(), await c.tab()].join(",");
      check(`${name}: Tab visits the current slide and leaves`, fwd === "before,0a,0b,after", fwd);
      const back = [await c.tab(true), await c.tab(true), await c.tab(true)].join(",");
      check(`${name}: Shift+Tab the same way back`, back === "0b,0a,before" && c.carousel.SelectedIndex === 0, `${back} index ${c.carousel.SelectedIndex}`);
    }
    {
      const c = create(looped, templated); await c.frames(10);
      await c.tab(); await c.tab(); await c.tab();
      const got = [await c.key("ArrowRight"), await c.key("ArrowRight"), await c.key("ArrowLeft"), await c.key("ArrowLeft")].join(",");
      check(`${name}: arrows turn it, focus goes to the new slide`, got === "1a,2a,1a,0a" && c.carousel.SelectedIndex === 0, got);
      const ends = [await c.key("ArrowLeft"), await c.key("ArrowRight")].join(",");
      check(`${name}: before the first slide ${looped ? "goes on with the last" : "stays"}`, ends === (looped ? "3a,0a" : "0a,1a"), ends);
    }
  }
  {
    const c = create(false, false, true); await c.frames(10);
    await c.tab(); await c.tab();
    const got = [await c.key("ArrowRight"), await c.key("ArrowDown"), await c.key("ArrowUp")].join(",");
    check("vertical turns with Up and Down, not Right", got === "0a,1a,0a", got);
  }
  {
    const c = create(false); await c.frames(10);
    c.carousel.RespondsToGestures = false;
    await c.tab(); await c.tab();
    const got = await c.key("ArrowRight");
    check("no gestures: arrows keep it still", got === "0a" && c.carousel.SelectedIndex === 0, `${got} index ${c.carousel.SelectedIndex}`);
  }
  console.log(failures ? `FAIL: ${failures} checks` : "OK: a carousel is read slide by slide");
  process.exit(failures ? 1 : 0);
})();
