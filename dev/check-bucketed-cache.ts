// Image caches record into surfaces rounded up to a size step (drawnui-cross 5m, DrawnUi.Rust 7b1dfb9), checked in Node
// (`npm run check:bucketed-cache`): the surface is the rounded-up size, the cache keeps its own pixel size, the pixels on
// screen are identical to exact-size surfaces (straight, at a half pixel, turned, scaled, at scale 1 and 2.625, for Image,
// GPU and ImageDoubleBuffered), and readers of the cache as a texture (shader effects) get an image of exactly its size.
import { readFileSync } from "node:fs";
import { Super, SKRect, SkiaAccessibilityManager, HoverManager, SkiaLayout, SkiaShape, SkiaLabel, CachedObject, type AnimatorBase, type Canvas, type SkiaCacheType } from "../src/index.ts";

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
  SurfaceInternal: unknown;
  Update(): void {}
  DisposeObject(o: { Dispose(): void }): void { o.Dispose(); }
  RegisterAnimator(a: AnimatorBase): boolean { this.AnimatingControls.set(a.Uid, a); return true; }
  UnregisterAnimator(uid: number): void { this.AnimatingControls.delete(uid); }
}

(async () => {
  const CK = await CanvasKitInit({ locateFile: () => `${ROOT}/node_modules/canvaskit-wasm/bin/full/canvaskit.wasm` });
  (Super as unknown as { CK: unknown }).CK = CK;
  const face = CK.Typeface.MakeFreeTypeFaceFromData(readFileSync(`${ROOT}/samples/public/fonts/OpenSans-Regular.ttf`).buffer);
  Super.Fonts.set("FontText", new Map([[400, face]])); Super.DefaultTypeface = face; Super.DefaultFontAlias = "FontText";

  const W = 420, H = 900;
  const exactBucket = CachedObject.Bucket;
  // rows of uneven heights, each a card with a stroke, rounded corners and text
  const scene = (cache: SkiaCacheType, place: { x: number; rotation: number; scale: number }) => {
    const root = new SkiaLayout(); root.Type = "Column"; root.Spacing = 6; root.Padding = { Left: 10, Top: 10, Right: 10, Bottom: 10 };
    const cards: SkiaShape[] = [];
    for (const h of [37, 61, 90, 133, 210]) {
      const card = new SkiaShape(); card.HeightRequest = h; card.WidthRequest = 157 + h % 50; card.CornerRadius = 9;
      card.BackgroundColor = `#${(h * 5 % 256).toString(16).padStart(2, "0")}6090`; card.StrokeColor = "#FFE0A0"; card.StrokeWidth = 2;
      card.UseCache = cache; card.TranslationX = place.x; card.Rotation = place.rotation; card.ScaleX = place.scale; card.ScaleY = place.scale;
      const label = new SkiaLabel(); label.Text = `Row ${h} px high`; label.TextColor = "#FFFFFF"; label.FontSize = 15; label.Margin = { Left: 8, Top: 8, Right: 8, Bottom: 8 };
      card.AddSubView(label);
      cards.push(card); root.AddSubView(card);
    }
    return { root, cards };
  };
  const draw = (cache: SkiaCacheType, place: { x: number; rotation: number; scale: number }, scale: number, bucketed: boolean) => {
    CachedObject.Bucket = bucketed ? exactBucket : (n: number) => n;
    const fake = new FakeCanvas(); fake.RenderingScale = scale;
    const { root, cards } = scene(cache, place);
    root._superview = fake as unknown as Canvas;
    const surface = CK.MakeSurface(W, H);
    fake.SurfaceInternal = surface;
    for (let f = 0; f < 3; f++) { // ImageDoubleBuffered shows its cache from the second frame on
      const c = surface.getCanvas(); c.clear(CK.BLACK);
      root.Measure(W, H, scale); root.Arrange(new SKRect(0, 0, W, H), -1, -1, scale);
      root.Render({ Context: { Canvas: c, Surface: surface }, Destination: new SKRect(0, 0, W, H), Scale: scale });
    }
    const pixels = surface.getCanvas().readPixels(0, 0, { width: W, height: H, colorType: CK.ColorType.RGBA_8888, alphaType: CK.AlphaType.Unpremul, colorSpace: CK.ColorSpace.SRGB }) as Uint8Array;
    const sizes = cards.map((c) => { const o = c.RenderObject!; const t = c.CachedImage?.Image; return { w: o.Width, h: o.Height, iw: o.Image!.width(), ih: o.Image!.height(), tw: t?.width(), th: t?.height() }; });
    surface.dispose();
    CachedObject.Bucket = exactBucket;
    return { pixels, sizes };
  };

  for (const cache of ["Image", "GPU", "ImageDoubleBuffered"] as SkiaCacheType[]) {
    for (const scale of [1, 2.625]) {
      for (const place of [{ x: 0, rotation: 0, scale: 1 }, { x: 0.5, rotation: 0, scale: 1 }, { x: 0, rotation: 17, scale: 1 }, { x: 0, rotation: 0, scale: 1.3 }]) {
        const name = `${cache}, scale ${scale}, ${place.rotation ? `turned ${place.rotation}°` : place.scale !== 1 ? `scaled ${place.scale}` : place.x ? "at a half pixel" : "straight"}`;
        const a = draw(cache, place, scale, true), b = draw(cache, place, scale, false);
        let diff = 0;
        for (let i = 0; i < a.pixels.length; i++) if (a.pixels[i] !== b.pixels[i]) diff++;
        check(`${name}: pixels identical to exact-size surfaces`, diff === 0, `${diff} bytes differ`);
        if (place.x || place.rotation || place.scale !== 1) continue;
        const rounded = a.sizes.every((s) => s.iw === exactBucket(s.w) && s.ih === exactBucket(s.h)) && a.sizes.some((s) => s.iw !== s.w || s.ih !== s.h);
        check(`${name}: surfaces rounded up to the step, the cache keeps its own size`, rounded, JSON.stringify(a.sizes.map((s) => `${s.w}x${s.h} in ${s.iw}x${s.ih}`)));
        check(`${name}: a shader effect reading the cache gets exactly its size`, a.sizes.every((s) => s.tw === s.w && s.th === s.h), JSON.stringify(a.sizes.map((s) => `${s.tw}x${s.th}`)));
      }
    }
  }
  check("steps: 32 px up to 256, 64 up to 1024, 128 above", [1, 32, 33, 256, 257, 1024, 1025, 1100].map(exactBucket).join() === "32,32,64,256,320,1024,1152,1152");

  console.log(failures ? `FAIL: ${failures} checks` : "OK: image caches on rounded-up surfaces draw as exact ones");
  process.exit(failures ? 1 : 0);
})();
