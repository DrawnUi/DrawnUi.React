// Opacity folded into the draws (drawnui-cross 5l, DrawnUi.Rust tests/opacity_fold.rs), checked in Node
// (`npm run check:opacity-fold`): each case is drawn with the opacity on the control itself (folded: no layer) and with
// the same opacity on a parent that has children (always a layer), and every pixel is compared. Text, emoji, a fill, an
// Image-cached row with children, nesting and a fade fold; a stroked shape, a shape with a shadow and an image keep the
// layer and draw as before.
import { readFileSync } from "node:fs";
import {
  Super, SKRect, SkiaAccessibilityManager, HoverManager, SkiaLabel, SkiaShape, SkiaLayout, SkiaImage, SkiaShadow, Thickness,
  type SkiaControl, type AnimatorBase, type Canvas, type SkiaCacheType,
} from "../src/index.ts";

declare const CanvasKitInit: (o: { locateFile: () => string }) => Promise<any>;
const ROOT = process.cwd();
const W = 320, H = 200;
let failures = 0;
const check = (name: string, ok: boolean, detail = "") => { if (!ok) failures++; console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail ? ` (${detail})` : ""}`); };

class FakeCanvas {
  readonly AccessibilityManager = new SkiaAccessibilityManager();
  readonly Hover = new HoverManager();
  readonly AnimatingControls = new Map<number, AnimatorBase>();
  RenderingScale = 1;
  GpuEpoch = 0;
  Update(): void {}
  ControlLeft(): void {}
  DisposeObject(o: { Dispose(): void }): void { o.Dispose(); }
  RegisterAnimator(a: AnimatorBase): boolean { this.AnimatingControls.set(a.Uid, a); return true; }
  UnregisterAnimator(uid: number): void { this.AnimatingControls.delete(uid); }
}

(async () => {
  const CK = await CanvasKitInit({ locateFile: () => `${ROOT}/node_modules/canvaskit-wasm/bin/full/canvaskit.wasm` });
  (Super as unknown as { CK: unknown }).CK = CK;
  const face = CK.Typeface.MakeFreeTypeFaceFromData(readFileSync(`${ROOT}/samples/public/fonts/OpenSans-Regular.ttf`).buffer);
  Super.Fonts.set("FontText", new Map([[400, face]])); Super.DefaultTypeface = face; Super.DefaultFontAlias = "FontText";
  Super.Fonts.set("FontEmoji", new Map([[400, CK.Typeface.MakeFreeTypeFaceFromData(readFileSync(`${ROOT}/samples/public/fonts/NotoColorEmoji-Subset.ttf`).buffer)]]));

  // a picture with hard edges and two colors, for the image cases
  const picture = (() => {
    const s = CK.MakeSurface(160, 100); const c = s.getCanvas();
    c.clear(CK.Color(40, 200, 120, 1));
    const p = new CK.Paint(); p.setColor(CK.Color(230, 60, 160, 1)); c.drawRect(CK.XYWHRect(80, 0, 80, 100), p); p.delete();
    const img = s.makeImageSnapshot(); s.delete(); return img;
  })();

  /** Draws a tree on a surface (2 frames), returns its pixels and how many layers were opened. */
  const draw = (root: SkiaControl, frames = 2, surface = CK.MakeSurface(W, H), fake = new FakeCanvas()) => {
    root._superview = fake as unknown as Canvas;
    const canvas = surface.getCanvas();
    let layers = 0;
    const saveLayer = canvas.saveLayer.bind(canvas);
    canvas.saveLayer = (...a: unknown[]) => { layers++; return (saveLayer as (...b: unknown[]) => number)(...a); };
    for (let i = 0; i < frames; i++) {
      layers = 0;
      canvas.clear(CK.Color(20, 30, 40, 1));
      root.Measure(W, H, 1); root.Arrange(new SKRect(0, 0, W, H), W, H, 1);
      root.Render({ Context: { Canvas: canvas, Surface: surface }, Destination: new SKRect(0, 0, W, H), Scale: 1 });
    }
    const pixels = canvas.readPixels(0, 0, { width: W, height: H, colorType: CK.ColorType.RGBA_8888, alphaType: CK.AlphaType.Unpremul, colorSpace: CK.ColorSpace.SRGB }) as Uint8Array;
    return { pixels, layers, surface };
  };

  /**
   * Every pixel within `tolerance` per channel. The layer rounds twice (into its 8-bit surface, then drawn back), the fold
   * once: an edge pixel may land 2/255 apart. `touching`: where glyphs of one label touch, the layer counts their overlap
   * once and the folded text twice (Flutter's opacity peephole accepts it): "ffi" differs by up to 8/255 as in
   * DrawnUi.Rust's Inter, the kerned "AV" of OpenSans overlaps deeper, up to 23/255 on one pixel. Either way at most 0.1 %
   * of the drawn pixels exceed `tolerance`.
   */
  const same = (folded: Uint8Array, layered: Uint8Array, tolerance: number, touching: boolean) => {
    let drawn = 0, off = 0, max = 0;
    for (let i = 0; i < W * H * 4; i += 4) {
      if (layered[i] !== layered[0] || layered[i + 1] !== layered[1] || layered[i + 2] !== layered[2]) drawn++;
      const d = Math.max(Math.abs(folded[i] - layered[i]), Math.abs(folded[i + 1] - layered[i + 1]), Math.abs(folded[i + 2] - layered[i + 2]));
      if (d > tolerance) { off++; max = Math.max(max, d); }
    }
    const ok = drawn > 50 && max <= (touching ? 24 : 2) && off <= Math.floor(drawn / 1000);
    return { ok, detail: `${drawn} drawn, ${off} differ > ${tolerance}, max ${max}` };
  };

  const layer = (...children: SkiaControl[]) => { const l = new SkiaLayout(); l.Type = "Absolute"; for (const c of children) l.AddSubView(c); return l; };
  const dot = () => { const d = new SkiaLayout(); d.WidthRequest = 1; d.HeightRequest = 1; return d; };
  /** The control with its own opacity (folded) or at 1 inside a parent of that opacity with two children (a layer). */
  const scene = (control: (opacity: number) => SkiaControl, opacity: number, folded: boolean) => {
    const root = layer(); root.HorizontalOptions = "Fill"; root.VerticalOptions = "Fill"; root.Padding = new Thickness(10);
    if (folded) root.AddSubView(layer(control(opacity)));
    else { const l = layer(control(1), dot()); l.HorizontalOptions = "Fill"; l.VerticalOptions = "Fill"; l.Opacity = opacity; root.AddSubView(l); }
    return root;
  };
  const compare = (what: string, control: (opacity: number) => SkiaControl, tolerance: number, touching: boolean, foldExpected: boolean) => {
    const f = draw(scene(control, 0.5, true)), l = draw(scene(control, 0.5, false));
    const r = same(f.pixels, l.pixels, tolerance, touching);
    check(`${what}: ${foldExpected ? "no layer" : "keeps its layer"}, draws as the layer`, r.ok && (foldExpected ? f.layers === 0 : f.layers > 0), `${f.layers} layers, ${r.detail}`);
    f.surface.delete(); l.surface.delete();
  };

  const label = (text: string, size: number, fallback = "") => (opacity: number) => {
    const t = new SkiaLabel(); t.Text = text; t.FontSize = size; t.TextColor = "#FFFFFF"; t.MaxLines = -1; t.HorizontalOptions = "Fill"; t.Opacity = opacity;
    if (fallback) t.FontFamilyFallback = fallback;
    return t;
  };
  compare("a text-only label at 0.5", label("Folded opacity, text only: no layer.\nSecond line, glyphs that touch: ffi WAVY", 28), 2, true, true);
  compare("glyphs touching in \"ffi\" at 0.5: within 8/255", label("ffi ffi ffi ffi ffi", 28), 8, false, true);
  compare("an emoji label at 0.5", label("Emoji \u{1F600}\u{1F680}❤", 36, "FontEmoji"), 2, true, true);
  const shape = (opacity: number) => { const s = new SkiaShape(); s.CornerRadius = 18; s.WidthRequest = 200; s.HeightRequest = 120; s.BackgroundColor = "#E67828"; s.Opacity = opacity; return s; };
  compare("a fill-only shape at 0.5", shape, 1, false, true);

  const row = (cache: SkiaCacheType, opacity: number, labelOpacity: number, labelLayer = false) => {
    const r = new SkiaLayout(); r.Type = "Column"; r.HorizontalOptions = "Fill"; r.Padding = new Thickness(8); r.Spacing = 4; r.BackgroundColor = "#3C46A0"; r.UseCache = cache; r.Opacity = opacity;
    const s = new SkiaShape(); s.WidthRequest = 40; s.HeightRequest = 40; s.CornerRadius = 20; s.BackgroundColor = "#C83C3C";
    const t = new SkiaLabel(); t.Text = "An image-cached row, overlapping children"; t.FontSize = 20; t.TextColor = "#FFFFFF";
    r.AddSubView(s);
    if (labelLayer) { const l = layer(t, dot()); l.Opacity = labelOpacity; r.AddSubView(l); } else { t.Opacity = labelOpacity; r.AddSubView(t); }
    return r;
  };
  {
    // folded: the row's Image cache at 0.5; layered: the same Image-cached row in a 0.5 layer (as before the fold; an Image
    // cache and a live draw differ by a few levels on two antialiased circle-edge pixels at any opacity)
    const f = draw(scene(() => row("Image", 0.5, 1), 0.5, true)), l = draw(scene(() => row("Image", 1, 1), 0.5, false));
    const r = same(f.pixels, l.pixels, 1, false);
    check("an Image-cached row with children at 0.5: its blit takes the alpha, no layer", r.ok && f.layers === 0, `${f.layers} layers, ${r.detail}`);
  }
  {
    // a row at 0.5 (Image cache) holding a label at 0.5 (its text): against the row in a 0.5 layer, its label in a 0.5 layer
    const f = draw(scene(() => row("Image", 0.5, 0.5), 0.5, true)), l = draw(scene(() => row("Image", 1, 0.5, true), 0.5, false));
    const r = same(f.pixels, l.pixels, 2, true);
    check("nested opacity multiplies: 0.5 text in a 0.5 Image-cached row, no layer", r.ok && f.layers === 0, `${f.layers} layers, ${r.detail}`);
  }
  {
    // a fading label with its picture cache: each opacity records a new picture and draws what the layer drew
    const t = new SkiaLabel(); t.Text = "Fading"; t.FontSize = 40; t.TextColor = "#FFFFFF"; t.UseCache = "Operations";
    const root = layer(t); root.HorizontalOptions = "Fill"; root.VerticalOptions = "Fill"; root.Padding = new Thickness(10);
    const surface = CK.MakeSurface(W, H), fake = new FakeCanvas();
    draw(root, 2, surface, fake);
    let pictures = 0, bad = "";
    for (const opacity of [0.9, 0.7, 0.5, 0.3]) {
      const before = t.RenderObject;
      t.Opacity = opacity;
      const f = draw(root, 1, surface, fake);
      if (t.RenderObject !== before) pictures++;
      const refRoot = layer((() => { const l = layer(label("Fading", 40)(1), dot()); l.Opacity = opacity; return l; })());
      refRoot.HorizontalOptions = "Fill"; refRoot.VerticalOptions = "Fill"; refRoot.Padding = new Thickness(10);
      const l = draw(refRoot);
      const r = same(f.pixels, l.pixels, 2, true);
      if (!r.ok || f.layers > 0) bad += ` ${opacity}: ${f.layers} layers, ${r.detail};`;
      l.surface.delete();
    }
    check("a fading label records its picture per step, no layer, draws as the layer", pictures === 4 && !bad, `${pictures} pictures${bad}`);
    surface.delete();
  }

  compare("a stroked shape at 0.5", (o) => { const s = shape(o); s.StrokeColor = "#FFFFFF"; s.StrokeWidth = 6; return s; }, 1, false, false);
  compare("a shape with a shadow at 0.5", (o) => { const s = shape(o); s.Shadows = [new SkiaShadow({ X: 6, Y: 6, Blur: 8, Opacity: 0.6, Color: "#000000" } as never)]; return s; }, 1, false, false);
  for (const cache of ["None", "Image"] as SkiaCacheType[]) {
    compare(`an image (${cache}) at 0.5`, (o) => { const i = new SkiaImage(); i.ImageBitmap = picture; i.WidthRequest = 160; i.HeightRequest = 100; i.UseCache = cache; i.Opacity = o; return i; }, 1, false, cache === "Image");
  }

  console.log(failures ? `FAIL: ${failures} checks` : "OK: opacity folded into the draws where they cannot overlap, drawn as the layer");
  process.exit(failures ? 1 : 0);
})();
