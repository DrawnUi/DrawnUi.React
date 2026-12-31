// A control shown later draws its children at the canvas scale (`npm run check:shown-later-scale`): a child's Margin
// inside a parent hidden at first came out unscaled at 2x and 3x (the dot of a SkiaRadioButton switched on later).
import {
  Super, SKRect, SkiaAccessibilityManager, SkiaShape, SkiaStack, SkiaRadioButton, SkiaCheckbox, SkiaDynamicDrawnCell, Aria, Thickness, type SkiaControl, type AnimatorBase, type Canvas,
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

  const draw = (root: SkiaControl, scale: number) => {
    const fake = new FakeCanvas(); fake.RenderingScale = scale; root._superview = fake as unknown as Canvas;
    const w = W * scale, h = H * scale, s = Super.CK.MakeSurface(w, h);
    return () => { root.Measure(w, h, scale); root.Arrange(new SKRect(0, 0, w, h), w, h, scale); root.Render({ Context: { Canvas: s.getCanvas(), Surface: s }, Destination: new SKRect(0, 0, w, h), Scale: scale }); };
  };
  for (const scale of [2, 3]) for (const later of [false, true]) {
    const outer = new SkiaShape(); outer.WidthRequest = 60; outer.HeightRequest = 60; outer.IsVisible = !later;
    const inner = new SkiaShape(); inner.HorizontalOptions = "Fill"; inner.VerticalOptions = "Fill"; inner.Margin = new Thickness(15); outer.AddSubView(inner);
    const root = new SkiaStack(); root.WidthRequest = W; root.AddSubView(outer);
    const frame = draw(root, scale);
    frame(); frame();
    if (later) { outer.IsVisible = true; outer.Update(); frame(); frame(); }
    const inset = (inner.DrawingRect.Left - outer.DrawingRect.Left) / scale, size = inner.DrawingRect.Width / scale;
    check(`${scale}x, ${later ? "shown later" : "shown from the start"}: child Margin 15 at the canvas scale`, Math.abs(inset - 15) < 0.6 && Math.abs(size - 30) < 0.6, `inset ${inset}, size ${size}`);
  }
  for (const scale of [2, 3]) for (const style of ["Unset", "Cupertino", "Material", "Material3", "Windows"] as const) for (const Kind of [SkiaRadioButton, SkiaCheckbox]) {
    const sizes: string[] = [];
    for (const later of [false, true]) {
      const c = new Kind(); c.ControlStyle = style; c.IsToggled = !later; c.Text = "x";
      const root = new SkiaStack(); root.WidthRequest = W; root.AddSubView(c);
      const frame = draw(root, scale); frame(); frame();
      if (later) { c.IsToggled = true; frame(); frame(); }
      const shapes: string[] = [];
      const walk = (v: SkiaControl) => { for (const ch of (v as unknown as { Views: SkiaControl[] }).Views ?? []) { if (ch.IsVisible) shapes.push(`${Math.round(ch.DrawingRect.Width)}x${Math.round(ch.DrawingRect.Height)}`); walk(ch); } };
      walk(c); sizes.push(shapes.join(" "));
    }
    check(`${scale}x ${style} ${Kind.name}: switched on later draws as switched on from the start`, sizes[0] === sizes[1], `${sizes[0]} | ${sizes[1]}`);
  }
  console.log(failures ? `FAIL: ${failures} checks` : "OK: shown later at the canvas scale");
  process.exit(failures ? 1 : 0);
})();
