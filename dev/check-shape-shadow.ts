// A solid fill's shadow drawn with a blur mask looks like the drop-shadow image filter (C# 5eb55954e, ShapeShadowMaskTests),
// checked in Node (`npm run check:shape-shadow`): a shape with a solid fill (the mask path) against the same shape filled
// with a one-color gradient (the image-filter path), max 12/255 per channel, for a rounded card, a circle, a hollow shape
// (ClipBackgroundColor), ShadowOnly, two shadows, no blur, and a half-transparent fill; then the time of both paths for 30
// card-sized shapes on a raster surface.
import { Super, SKRect, Canvas, SkiaAccessibilityManager, HoverManager, SkiaShape, type AnimatorBase, type ShapeType } from "../src/index.ts";

declare const CanvasKitInit: (o: { locateFile: () => string }) => Promise<any>;
const ROOT = process.cwd();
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

type Case = { name: string; type?: ShapeType; color?: string; clip?: boolean; shadows: { X: number; Y: number; Blur: number; Opacity?: number; Color: string; ShadowOnly?: boolean }[] };

(async () => {
  const CK = await CanvasKitInit({ locateFile: () => `${ROOT}/node_modules/canvaskit-wasm/bin/full/canvaskit.wasm` });
  (Super as unknown as { CK: unknown }).CK = CK;
  const W = 260, H = 160;
  const make = (c: Case, gradient: boolean) => {
    const s = new SkiaShape(); s.Type = c.type ?? "Rectangle"; s.CornerRadius = 12; s.WidthRequest = 160; s.HeightRequest = 80;
    s.HorizontalOptions = "Center"; s.VerticalOptions = "Center"; s.UseCache = "None";
    const color = c.color ?? "#3D7BD9";
    if (gradient) s.FillGradient = { Type: "Linear", Colors: [color, color] } as never; else s.BackgroundColor = color;
    if (c.clip) { s.ClipBackgroundColor = true; s.StrokeColor = color; }
    s.Shadows = c.shadows;
    s._superview = new FakeCanvas() as unknown as Canvas;
    return s;
  };
  const draw = (s: SkiaShape, surface: any, w = W, h = H) => {
    s.Measure(w, h, 1); s.Arrange(new SKRect(0, 0, w, h), w, h, 1);
    s.Render({ Context: { Canvas: surface.getCanvas(), Surface: surface }, Destination: new SKRect(0, 0, w, h), Scale: 1 });
  };
  const pixels = (c: Case, gradient: boolean) => {
    const surface = CK.MakeSurface(W, H); surface.getCanvas().clear(CK.WHITE);
    draw(make(c, gradient), surface); surface.flush();
    const px = surface.makeImageSnapshot().readPixels(0, 0, { width: W, height: H, colorType: CK.ColorType.RGBA_8888, alphaType: CK.AlphaType.Unpremul, colorSpace: CK.ColorSpace.SRGB }) as Uint8Array;
    surface.delete();
    return px;
  };
  const shadow = { X: 0, Y: 6, Blur: 10, Color: "#000000", Opacity: 0.4 };
  const cases: Case[] = [
    { name: "rounded card", shadows: [shadow] },
    { name: "circle", type: "Circle", shadows: [shadow] },
    { name: "hollow (ClipBackgroundColor)", clip: true, shadows: [shadow] },
    { name: "ShadowOnly", shadows: [{ ...shadow, ShadowOnly: true }] },
    { name: "two shadows", shadows: [shadow, { X: 4, Y: 0, Blur: 4, Color: "#80FF0000" }] },
    { name: "no blur", shadows: [{ ...shadow, Blur: 0 }] },
    { name: "half-transparent fill", color: "#803D7BD9", shadows: [shadow] },
  ];
  for (const c of cases) {
    const a = pixels(c, false), b = pixels(c, true);
    let max = 0, shaded = 0;
    for (let i = 0; i < a.length; i += 4) {
      const d = Math.max(Math.abs(a[i] - b[i]), Math.abs(a[i + 1] - b[i + 1]), Math.abs(a[i + 2] - b[i + 2]));
      max = Math.max(max, d);
      if (b[i] < 250 || b[i + 1] < 250 || b[i + 2] < 250) shaded++; // the shadow / fill painted something
    }
    check(`${c.name}: the mask shadow matches the image-filter shadow (max diff ${max}/255)`, max <= 12 && shaded > 100, `max ${max}, painted ${shaded}`);
  }

  // time: 30 card-sized shapes with a shadow on a raster surface, mask (solid) vs image filter (one-color gradient)
  const time = (gradient: boolean) => {
    const surface = CK.MakeSurface(400, 3600);
    const cards = Array.from({ length: 30 }, () => { const s = make({ name: "", shadows: [{ X: 0, Y: 4, Blur: 12, Color: "#000000", Opacity: 0.35 }] }, gradient); s.WidthRequest = 360; s.HeightRequest = 100; return s; });
    for (let r = 0; r < 3; r++) for (const s of cards) draw(s, surface, 400, 120); // warm up
    const t0 = performance.now(), frames = 20;
    for (let r = 0; r < frames; r++) { surface.getCanvas().clear(CK.WHITE); for (const s of cards) draw(s, surface, 400, 120); surface.flush(); }
    const ms = (performance.now() - t0) / frames;
    surface.delete();
    return ms;
  };
  const filterMs = time(true), maskMs = time(false);
  console.log(`     raster, 30 cards 360x100 with a 12 pt shadow: image filter ${filterMs.toFixed(1)} ms per frame, mask ${maskMs.toFixed(1)} ms`);
  check("the mask path is faster than the image filter on a raster surface", maskMs < filterMs, `${maskMs.toFixed(1)} vs ${filterMs.toFixed(1)} ms`);

  console.log(failures ? `FAIL: ${failures} checks` : "OK: a solid fill's shadow drawn with a blur mask");
  process.exit(failures ? 1 : 0);
})();
