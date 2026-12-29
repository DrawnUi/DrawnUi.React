// A MeasureVisible list of rows 38 and 82 high (Spacing 8, Padding 12) in a SkiaScroll inside a SkiaGrid, like a chat
// page (`npm run check:list-in-grid`): the grid measures the scroll at other widths too, and the list still reaches its
// exact size (first row top to last row bottom plus padding, as MeasureAll) once the background pass is done.
// ScrollToIndex End and Center place the row itself, not its gap, as C# CalculateScrollOffsetForIndex.
import { Super, SKRect, SkiaAccessibilityManager, SkiaStack, SkiaScroll, SkiaGrid, SkiaDynamicDrawnCell, Thickness, type AnimatorBase, type Canvas } from "../src/index.ts";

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
  DisposeObject(o: { Dispose(): void }): void { o.Dispose(); }
  RegisterAnimator(a: AnimatorBase): boolean { this.AnimatingControls.set(a.Uid, a); return true; }
  UnregisterAnimator(uid: number): void { this.AnimatingControls.delete(uid); }
}

class Row extends SkiaDynamicDrawnCell {
  constructor() { super(); this.Type = "Absolute"; this.HorizontalOptions = "Fill"; }
  protected override SetContent(ctx: unknown): void { if (ctx != null) this.HeightRequest = (ctx as { id: number }).id % 3 === 0 ? 82 : 38; }
}

(async () => {
  const CK = await CanvasKitInit({ locateFile: () => `${ROOT}/node_modules/canvaskit-wasm/bin/full/canvaskit.wasm` });
  (Super as unknown as { CK: unknown }).CK = CK;
  const W = 390, H = 640, N = 60;
  const surface = CK.MakeSurface(W, H);
  const exact = 24 + 20 * 82 + 40 * 38 + 59 * 8; // padding + rows + gaps = 3656

  const build = (strategy: "MeasureAll" | "MeasureVisible") => {
    const list = new SkiaStack(); list.HorizontalOptions = "Fill"; list.Spacing = 8; list.Padding = new Thickness(12); list.MeasureItemsStrategy = strategy;
    list.RecyclingTemplate = "Enabled"; list.ItemTemplate = () => new Row(); list.ItemsSource = Array.from({ length: N }, (_, id) => ({ id }));
    const scroll = new SkiaScroll(); scroll.HorizontalOptions = "Fill"; scroll.VerticalOptions = "Fill"; scroll.Content = list;
    const grid = new SkiaGrid(); grid.WidthRequest = W; grid.HeightRequest = H; grid.RowSpacing = 0; grid.RowDefinitions = "*,Auto"; grid.AddSubView(scroll);
    const fake = new FakeCanvas(); grid._superview = fake as unknown as Canvas;
    const frame = () => { grid.Measure(W, H, 1); grid.Arrange(new SKRect(0, 0, W, H), W, H, 1); grid.Render({ Context: { Canvas: surface.getCanvas(), Surface: surface }, Destination: new SKRect(0, 0, W, H), Scale: 1 }); };
    const settle = async (n: number) => { for (let i = 0; i < n; i++) { frame(); await new Promise((r) => setTimeout(r, 20)); } };
    return { list, scroll, settle };
  };

  for (const strategy of ["MeasureAll", "MeasureVisible"] as const) {
    const { list, scroll, settle } = build(strategy);
    await settle(strategy === "MeasureAll" ? 10 : 200);
    check(`${strategy}: list size ${exact}`, Math.abs(list.MeasuredSize.Units.Height - exact) < 0.5, `${list.MeasuredSize.Units.Height}`);
    const view = scroll.DrawingRect.Height;
    for (const [i, pos] of [[N - 1, "End"], [30, "End"], [30, "Center"]] as const) {
      scroll.ScrollToIndex(i, false, pos); await settle(5);
      const top = list.GetItemOffsetPixels(i), bottom = list.GetItemOffsetPixels(i + 1) - list.Spacing;
      const want = pos === "End" ? bottom - view : top - (view - (bottom - top)) / 2;
      check(`${strategy}: ScrollToIndex(${i}, ${pos})`, Math.abs(-scroll.ViewportOffsetY - Math.min(want, exact - view)) < 0.5, `offset ${scroll.ViewportOffsetY}, want ${-want}`);
    }
  }
  console.log(failures === 0 ? "all ok" : `${failures} FAILED`);
  process.exit(failures === 0 ? 0 : 1);
})();
