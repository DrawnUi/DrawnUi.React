// Shader effects on a placed child and over several frames (DrawnUi.Net d3003020d / 79274f4c2,
// ShaderEffectClippedDestinationTests.EffectOnAPlacedChild_CoversTheChildOnly), checked in Node
// (`npm run check:shader-placed`): a child smaller than its slot (placed by Margin in a layer) gets its effect over the
// child only, cached or not; a ShaderDoubleTexturesEffect keeps the image read from PrimarySource for every frame.
import {
  Super, SKRect, Thickness, SkiaAccessibilityManager, HoverManager, SkiaLayer, SkiaLayout, SkiaShaderEffect,
  ShaderDoubleTexturesEffect, type Canvas, type AnimatorBase, type SkiaCacheType,
} from "../src/index.ts";

declare const CanvasKitInit: (o: { locateFile: () => string }) => Promise<any>;
const ROOT = process.cwd();
const S = 200;
let failures = 0;
const check = (name: string, ok: boolean, detail = "") => { if (!ok) failures++; console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail ? ` (${detail})` : ""}`); };
const Header = `
uniform float2 iResolution;
uniform float2 iImageResolution;
uniform float2 iOffset;
uniform shader iImage1;
`;
const Fill = Header + `half4 main(float2 fragCoord) { return half4(0.0, 1.0, 0.0, 1.0); }`;
const FromPrimary = Header + `uniform shader iImage2;
half4 main(float2 fragCoord) { return iImage1.eval(fragCoord - iOffset); }`;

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
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

  /** A black canvas with a 50 x 50 child at (100, 100) carrying `effect`; returns a frame drawer reading two pixels. */
  const scene = (cache: SkiaCacheType, effect: SkiaShaderEffect) => {
    const root = new SkiaLayer(); root.WidthRequest = S; root.HeightRequest = S;
    const child = new SkiaLayout(); child.UseCache = cache; child.WidthRequest = 50; child.HeightRequest = 50; child.Margin = new Thickness(100, 100, 0, 0);
    child.VisualEffects = [effect];
    root.AddSubView(child);
    root._superview = new FakeCanvas() as unknown as Canvas;
    return () => {
      const surface = CK.MakeSurface(S, S);
      surface.getCanvas().clear(CK.BLACK);
      root.Measure(S, S, 1); root.Arrange(new SKRect(0, 0, S, S), S, S, 1);
      root.Render({ Context: { Canvas: surface.getCanvas(), Surface: surface }, Destination: new SKRect(0, 0, S, S), Scale: 1 });
      const image = surface.makeImageSnapshot();
      const read = (x: number, y: number) => { const p = image.readPixels(x, y, { width: 1, height: 1, colorType: CK.ColorType.RGBA_8888, alphaType: CK.AlphaType.Unpremul, colorSpace: CK.ColorSpace.SRGB }) as Uint8Array; return { R: p[0], G: p[1], B: p[2] }; };
      const out = { inside: read(125, 125), outside: read(20, 20) };
      image.delete(); surface.delete();
      return out;
    };
  };

  for (const cache of ["None", "Image"] as SkiaCacheType[]) {
    const e = new SkiaShaderEffect(); e.ShaderCode = Fill; e.UseBackground = "Never"; e.AutoCreateInputTexture = false;
    const frame = scene(cache, e);
    let p = frame(); for (let i = 0; i < 5; i++) p = frame();
    check(`${cache}: the effect on a child placed by Margin covers the child, not its slot`, p.inside.G > 200 && p.outside.G < 60, JSON.stringify(p));
  }

  // PrimarySource: a blue picture (as a data URL), drawn by the effect frame after frame
  const pic = CK.MakeSurface(20, 20); pic.getCanvas().clear(CK.Color(0, 0, 255, 1));
  const png = pic.makeImageSnapshot().encodeToBytes() as Uint8Array; pic.delete();
  const e = new ShaderDoubleTexturesEffect(); e.ShaderCode = FromPrimary; e.PrimarySource = `data:image/png;base64,${Buffer.from(png).toString("base64")}`;
  const frame = scene("None", e);
  const frames: string[] = [];
  let error = "";
  try {
    for (let i = 0; i < 40; i++) { frame(); await sleep(10); } // the picture loads
    for (let i = 0; i < 6; i++) { const p = frame(); frames.push(p.inside.B > 200 && p.inside.G < 60 ? "picture" : JSON.stringify(p.inside)); } }
  catch (x) { error = String(x); }
  check("a double-texture effect keeps the PrimarySource image for every frame", !error && frames.length === 6 && frames.every((f) => f === "picture"), error || frames.join(", "));

  console.log(failures ? `FAIL: ${failures} checks` : "OK: shader effects cover their placed child and keep their PrimarySource image");
  process.exit(failures ? 1 : 0);
})();
