// A button in one row of a recycled Aria.RoleList (`npm run check:list-row-button`): rows are groups without a tap, the
// only usable control is a Retry in row 1. The list is one Tab stop, its first row with something usable, so Tab
// reaches that Retry and leaves the list after it (drawnui-cross list rule, as DrawnUi.Net and DrawnUi.Rust).
import {
  Super, SKRect, SkiaAccessibilityManager, SkiaShape, SkiaStack, SkiaDynamicDrawnCell, Aria, type SkiaControl, type AnimatorBase, type Canvas,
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

  class Row extends SkiaDynamicDrawnCell {
    private readonly retry = button("Retry");
    constructor() { super(); this.AccessibilityRole = Aria.RoleGroup; this.HeightRequest = 60; this.AddSubView(this.retry); }
    protected override SetContent(ctx: unknown): void { this.retry.IsVisible = ctx === 1; this.AccessibilityLabel = `Row ${ctx}`; }
  }
  for (const templated of [true, false]) {
    const list = new SkiaStack(); list.AccessibilityRole = Aria.RoleList; list.Spacing = 0;
    if (templated) { list.ItemTemplate = () => new Row(); list.ItemsSource = [0, 1, 2]; }
    else for (let i = 0; i < 3; i++) { const r = new Row(); r.BindingContext = i; list.AddSubView(r); }
    const page = new SkiaStack(); page.WidthRequest = W; page.HeightRequest = H;
    page.AddSubView(button("before")); page.AddSubView(list); page.AddSubView(button("after"));
    const fake = new FakeCanvas(), mgr = fake.AccessibilityManager; mgr.MinUpdateIntervalMs = 0;
    page._superview = fake as unknown as Canvas;
    let focused: SkiaControl | undefined;
    mgr.OnKeyboardFocusRequested((n) => { focused = n; });
    const frames = async (n: number) => {
      for (let i = 0; i < n; i++) {
        page.Measure(W, H, 1); page.Arrange(new SKRect(0, 0, W, H), W, H, 1);
        page.Render({ Context: { Canvas: surface.getCanvas(), Surface: surface }, Destination: new SKRect(0, 0, W, H), Scale: 1 });
        for (const o of fake.disposeQueue.splice(0)) o.Dispose();
        mgr.OnFrameEnd(1, W, H, () => {});
        await new Promise((r) => setTimeout(r, 1));
      }
    };
    const tab = async (back = false) => {
      if (!(focused && mgr.TabThroughList(focused, !back))) { const n = mgr.NextTabStop(focused, !back); focused = n; if (n) mgr.NotifyFocused(n); }
      await frames(30);
      return focused?.AccessibilityLabel ?? "none";
    };
    await frames(5);
    const fwd = [await tab(), await tab(), await tab()].join(",");
    check(`${templated ? "templated" : "children"}: Tab reaches the Retry in row 1 and leaves the list`, fwd === "before,Retry,after", fwd);
    const back = [await tab(true), await tab(true)].join(",");
    check(`${templated ? "templated" : "children"}: Shift+Tab the same way back`, back === "Retry,before", back);
  }
  console.log(failures ? `FAIL: ${failures} checks` : "OK: a button in a list row is reached");
  process.exit(failures ? 1 : 0);
})();
