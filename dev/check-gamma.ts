// Gamma follows the DrawnUi.Net curve (`node dev/check.mjs dev/check-gamma.ts`, Node + CanvasKit): C# builds a table
// byte(pow(i / 255, g) * 255), with g = value + 1 below 1 and value - 1 above 1. Checked on SkiaBackdrop Brightness and
// on SkiaImage AddEffect Gamma, against that table computed here, within 1 for rounding on the way.
import {
  Super, SKRect, SkiaLayer, SkiaBackdrop, SkiaImage, SkiaImageEffects,
} from "../src/index.ts";

declare const CanvasKitInit: (o: { locateFile: () => string }) => Promise<any>;
const ROOT = process.cwd();
let failures = 0;
const check = (name: string, ok: boolean, detail = "") => { if (!ok) failures++; console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail ? ` (${detail})` : ""}`); };
const curve = (v: number, value: number) => { const g = value < 1 ? value + 1 : value > 1 ? value - 1 : value; return Math.floor(Math.pow(v / 255, g) * 255); };
const W = 40, H = 40;

(async () => {
  const CK = await CanvasKitInit({ locateFile: () => `${ROOT}/node_modules/canvaskit-wasm/bin/full/canvaskit.wasm` });
  (Super as any).CK = CK;
  const pixel = (root: SkiaLayer) => {
    const surface = CK.MakeSurface(W, H);
    surface.getCanvas().clear(CK.BLACK);
    root.Measure(W, H, 1); root.Arrange(new SKRect(0, 0, W, H), W, H, 1);
    root.Render({ Context: { Canvas: surface.getCanvas(), Surface: surface }, Destination: new SKRect(0, 0, W, H), Scale: 1 });
    surface.flush();
    const px = surface.makeImageSnapshot().readPixels(20, 20, { width: 1, height: 1, colorType: CK.ColorType.RGBA_8888, alphaType: CK.AlphaType.Unpremul, colorSpace: CK.ColorSpace.SRGB }) as Uint8Array;
    surface.delete();
    return [px[0], px[1], px[2]];
  };
  const near = (got: number[], want: number[]) => got.every((v, i) => Math.abs(v - want[i]) <= 1);
  const patch = [68, 122, 129];
  const hex = "#" + patch.map((v) => v.toString(16).padStart(2, "0")).join("");

  for (const brightness of [0.55, 1.5, 0.2]) {
    const root = new SkiaLayer(); root.BackgroundColor = hex; root.HorizontalOptions = "Fill"; root.VerticalOptions = "Fill";
    const glass = new SkiaBackdrop(); glass.Brightness = brightness; glass.Blur = 0; glass.HorizontalOptions = "Fill"; glass.VerticalOptions = "Fill";
    root.AddSubView(glass);
    pixel(root);
    const got = pixel(root), want = patch.map((v) => curve(v, brightness));
    check(`SkiaBackdrop Brightness ${brightness} gives the C# curve`, near(got, want), `got ${got}, C# ${want}`);
  }

  // SkiaImage AddEffect Gamma on a one-color picture
  const surface = CK.MakeSurface(8, 8); surface.getCanvas().clear(CK.Color(patch[0], patch[1], patch[2], 1));
  const picture = surface.makeImageSnapshot();
  for (const gamma of [0.55, 1.5]) {
    const root = new SkiaLayer(); root.HorizontalOptions = "Fill"; root.VerticalOptions = "Fill";
    const img = new SkiaImage(); img.HorizontalOptions = "Fill"; img.VerticalOptions = "Fill"; img.Aspect = "Fill";
    img.AddEffect = "Gamma"; img.Gamma = gamma;
    (img as any).Show(picture);
    root.AddSubView(img);
    const got = pixel(root), want = patch.map((v) => curve(v, gamma));
    check(`SkiaImage Gamma ${gamma} gives the C# curve`, near(got, want), `got ${got}, C# ${want}`);
  }
  check("GammaBlender exists for a value that has a curve", !!SkiaImageEffects.GammaBlender(0.55));
  console.log(failures ? `FAIL ${failures}` : "OK");
  process.exit(failures ? 1 : 0);
})();
