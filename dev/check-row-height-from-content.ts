// A templated row without children that sets its own HeightRequest in SetContent gets that height
// (`npm run check:row-height-from-content`): rows 52 and 72 high, MeasureAll and MeasureVisible (MeasureFirst gives every row the first one's height), with and without children.
import {
  Super, SKRect, SkiaAccessibilityManager, SkiaShape, SkiaStack, SkiaScroll, SkiaDynamicDrawnCell, Aria, type SkiaControl, type AnimatorBase, type Canvas,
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

  for (const strategy of ["MeasureAll", "MeasureVisible"] as const) for (const kids of [false, true]) {
    class Row extends SkiaDynamicDrawnCell {
      constructor() { super(); this.Type = "Absolute"; this.HorizontalOptions = "Fill"; this.HeightRequest = 52; if (kids) { const l = new SkiaShape(); l.WidthRequest = 10; l.HeightRequest = 10; this.AddSubView(l); } }
      protected override SetContent(ctx: unknown): void { if (ctx == null) return; this.HeightRequest = (ctx as { id: number }).id % 2 ? 72 : 52; }
    }
    const list = new SkiaStack(); list.HorizontalOptions = "Fill"; list.Spacing = 0; list.MeasureItemsStrategy = strategy; list.RecyclingTemplate = "Enabled";
    list.ItemTemplate = () => new Row(); list.ItemsSource = Array.from({ length: 6 }, (_, id) => ({ id }));
    const scroll = new SkiaScroll(); scroll.WidthRequest = W; scroll.HeightRequest = H; scroll.Content = list;
    const fake = new FakeCanvas(); scroll._superview = fake as unknown as Canvas;
    for (let i = 0; i < 4; i++) { scroll.Measure(W, H, 1); scroll.Arrange(new SKRect(0, 0, W, H), W, H, 1); scroll.Render({ Context: { Canvas: surface.getCanvas(), Surface: surface }, Destination: new SKRect(0, 0, W, H), Scale: 1 }); }
    const hs = Array.from({ length: 6 }, (_, i) => Math.round(list.ChildrenFactory.GetViewForIndex(i)?.DrawingRect.Height ?? -1));
    check(`${strategy}, ${kids ? "with" : "without"} children: rows 52/72`, hs.join() === "52,72,52,72,52,72", hs.join());
  }
  console.log(failures ? `FAIL: ${failures} checks` : "OK: row height from SetContent");
  process.exit(failures ? 1 : 0);
})();
