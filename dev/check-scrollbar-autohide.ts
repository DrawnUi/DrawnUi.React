// A scroll bar with AutoHide off (C# ScrollBarAlwaysVisibleTests), checked in Node (`npm run check:scrollbar-autohide`): it shows
// before anything scrolled and takes its first press; AutoHide switched off later brings a hidden bar back.
import { Super, SKRect, SkiaScroll, SkiaScrollBar, SkiaShape, type SkiaControl } from "../src/index.ts";

declare const CanvasKitInit: (o: { locateFile: () => string }) => Promise<any>;
const ROOT = process.cwd();
const W = 284, H = 212;
let failures = 0;
const check = (name: string, ok: boolean, detail = "") => { if (!ok) failures++; console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail ? ` (${detail})` : ""}`); };
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

(async () => {
  const CK = await CanvasKitInit({ locateFile: () => `${ROOT}/node_modules/canvaskit-wasm/bin/full/canvaskit.wasm` });
  (Super as unknown as { CK: unknown }).CK = CK;
  const surface = CK.MakeSurface(W, H);

  const create = (autoHide: boolean) => {
    const bar = new SkiaScrollBar(); bar.Thickness = 8; bar.GrabPadding = 12; bar.IsDraggable = true; bar.AutoHide = autoHide; bar.HideDelaySecs = 0.02; bar.HideDurationSecs = 0;
    const content = new SkiaShape(); content.HorizontalOptions = "Fill"; content.HeightRequest = 468;
    const scroll = new SkiaScroll(); scroll.HorizontalOptions = "Fill"; scroll.VerticalOptions = "Fill"; scroll.Content = content; scroll.ScrollBar = bar;
    // fades end at once: a canvas would tick them
    (bar as unknown as { FadeToAsync(v: number): Promise<void> }).FadeToAsync = async (v) => { bar.Opacity = v; };
    const draw = () => {
      (scroll as SkiaControl).Measure(W, H, 1); scroll.Arrange(new SKRect(0, 0, W, H), W, H, 1);
      scroll.Render({ Context: { Canvas: surface.getCanvas(), Surface: surface }, Destination: new SKRect(0, 0, W, H), Scale: 1 });
    };
    for (let i = 0; i < 4; i++) draw();
    return bar;
  };

  const always = create(false);
  check("AutoHide off: the bar shows before any scroll", always.Opacity === 1, `opacity ${always.Opacity}`);
  check("AutoHide off: the first press on the thumb is the bar's", always.BeginDrag(278, 20));

  const later = create(true);
  await wait(80);
  check("AutoHide on: the bar hides", later.Opacity === 0, `opacity ${later.Opacity}`);
  later.AutoHide = false;
  check("AutoHide switched off: the bar comes back", later.Opacity === 1, `opacity ${later.Opacity}`);
  later.AutoHide = true;
  await wait(80);
  check("AutoHide switched on again: the bar hides", later.Opacity === 0, `opacity ${later.Opacity}`);

  console.log(failures ? `FAIL: ${failures} checks` : "OK: scroll bar AutoHide");
  process.exit(failures ? 1 : 0);
})();
