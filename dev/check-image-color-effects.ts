// SkiaImage AddEffect colors as DrawnUi.Net ImageColorEffectsTests (`npm run check:image-color-effects`): the picture is
// drawn, not plain white. A (200, 100, 50) pixel: InvertColors gives (55, 155, 205), Brightness 1 keeps it, 1.2 adds 20%
// of white (251, 151, 101). Darken and Lighten at their default 0.2: (149, 49, 0) and (251, 151, 101).
import { Super, SkiaImage } from "../src/index.ts";

declare const CanvasKitInit: (o: { locateFile: () => string }) => Promise<any>;
let failures = 0;
const check = (name: string, ok: boolean, detail = "") => { if (!ok) failures++; console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail ? ` (${detail})` : ""}`); };

(async () => {
  const CK = await CanvasKitInit({ locateFile: () => `${process.cwd()}/node_modules/canvaskit-wasm/bin/full/canvaskit.wasm` });
  (Super as unknown as { CK: unknown }).CK = CK;
  const cases: [string, number, number[]][] = [["InvertColors", 1, [55, 155, 205]], ["Brightness", 1, [200, 100, 50]], ["Brightness", 1.2, [251, 151, 101]], ["Darken", 1, [149, 49, 0]], ["Lighten", 1, [251, 151, 101]]];
  for (const [effect, brightness, want] of cases) {
    const img = new SkiaImage(); (img as unknown as Record<string, unknown>).AddEffect = effect; img.Brightness = brightness;
    const filter = (img as unknown as { CreateColorFilter(): unknown }).CreateColorFilter();
    const surface = CK.MakeSurface(2, 2), paint = new CK.Paint();
    paint.setColor(CK.Color(200, 100, 50, 1)); if (filter) paint.setColorFilter(filter);
    surface.getCanvas().drawRect(CK.LTRBRect(0, 0, 2, 2), paint);
    const px = Array.from(surface.getCanvas().readPixels(0, 0, { width: 1, height: 1, colorType: CK.ColorType.RGBA_8888, alphaType: CK.AlphaType.Unpremul, colorSpace: CK.ColorSpace.SRGB }) as Uint8Array).slice(0, 3);
    check(`${effect} ${brightness}`, px.every((v, i) => Math.abs(v - want[i]) <= 1), `${px.join(",")} want ${want.join(",")}`);
  }
  console.log(failures ? `FAIL: ${failures} checks` : "OK: image color effects");
  process.exit(failures ? 1 : 0);
})();
