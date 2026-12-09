// The shell's own Back, Home and tab buttons show a tint under the mouse (desktop norm; C# SkiaShell.NavButtonHoverColor /
// TabHoverColor, DrawnUi.Rust shell-hover), checked in Node (`npm run check:shell-hover`): with the mouse over each of
// them the pixel under it is lighter, and back to the same value once the mouse leaves; a tab selected under the mouse
// keeps its tint.
import { readFileSync } from "node:fs";
import { Super, SKRect, Thickness, SkiaAccessibilityManager, HoverManager, SkiaShell, SkiaLayer, type SkiaControl, type AnimatorBase, type Canvas } from "../src/index.ts";

declare const CanvasKitInit: (o: { locateFile: () => string }) => Promise<any>;
const ROOT = process.cwd();
const W = 400, H = 600;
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
  ControlLeft(): void {}
}

(async () => {
  const CK = await CanvasKitInit({ locateFile: () => `${ROOT}/node_modules/canvaskit-wasm/bin/full/canvaskit.wasm` });
  (Super as unknown as { CK: unknown }).CK = CK;
  const face = CK.Typeface.MakeFreeTypeFaceFromData(readFileSync(`${ROOT}/samples/public/fonts/OpenSans-Regular.ttf`).buffer);
  Super.Fonts.set("FontText", new Map([[400, face]])); Super.DefaultTypeface = face; Super.DefaultFontAlias = "FontText";

  const fake = new FakeCanvas();
  const surface = CK.MakeSurface(W, H);
  const shell = new SkiaShell();
  shell.UseBrowserHistory = false;
  shell.PagesAnimationSpeed = 0;
  shell.Insets = Thickness.Zero;
  shell.Tabs = [{ route: "one", title: "One" }, { route: "two", title: "Two" }];
  shell.Routes = { one: () => new SkiaLayer(), two: () => new SkiaLayer(), detail: () => new SkiaLayer() };
  shell._superview = fake as unknown as Canvas;
  const frame = () => {
    for (const a of [...fake.AnimatingControls.values()]) a.TickFrame(performance.now() * 1e6);
    shell.Measure(W, H, 1); shell.Arrange(new SKRect(0, 0, W, H), W, H, 1);
    const c = surface.getCanvas(); c.clear(CK.BLACK);
    shell.Render({ Context: { Canvas: c, Surface: surface }, Destination: new SKRect(0, 0, W, H), Scale: 1 });
    fake.Hover.AfterFrame(shell, false);
  };
  const frames = async (n: number) => { for (let i = 0; i < n; i++) { await new Promise((r) => setTimeout(r, 20)); frame(); } };
  const pixel = (x: number, y: number) => { const p = surface.getCanvas().readPixels(Math.round(x), Math.round(y), { width: 1, height: 1, colorType: CK.ColorType.RGBA_8888, alphaType: CK.AlphaType.Unpremul, colorSpace: CK.ColorSpace.SRGB }) as Uint8Array; return [p[0], p[1], p[2]]; };
  const find = (label: string): SkiaControl | undefined => {
    const walk = (c: SkiaControl): SkiaControl | undefined => { if (c.AccessibilityLabel === label && c.IsVisible) return c; for (const k of c.Views ?? []) { const f = walk(k); if (f) return f; } return undefined; };
    return walk(shell);
  };
  await frames(2);
  void shell.GoToAsync("detail", false);
  await frames(3);

  // a point inside the control, off its text: near its left edge, at mid height
  const probe = async (label: string, after?: () => Promise<void>) => {
    const c = find(label);
    if (!c) { check(`${label}: found`, false); return; }
    const r = c.DrawingRect, x = r.Left + 3, y = r.Top + r.Height / 2;
    fake.Hover.Move(shell, -50, -50); await frames(2);
    const before = pixel(x, y);
    fake.Hover.Move(shell, x, y); await frames(2);
    const over = pixel(x, y);
    if (after) { await after(); await frames(2); }
    const kept = pixel(x, y);
    fake.Hover.Leave(); await frames(2);
    const left = pixel(x, y);
    const sum = (p: number[]) => p[0] + p[1] + p[2];
    check(`${label}: lighter under the mouse`, sum(over) > sum(before) + 6, `${before} -> ${over}`);
    if (after) check(`${label}: still tinted after it was selected under the mouse`, kept.join() === over.join() || sum(kept) > sum(before) + 6, `${kept}`);
    check(`${label}: back to the same color once the mouse leaves`, left.join() === before.join(), `${before} -> ${left}`);
  };
  await probe("Back");
  await probe("Home");
  await probe("One");
  await probe("Two", () => shell.SelectTabAsync(1));

  console.log(failures ? `FAIL: ${failures} checks` : "OK: the shell's Back, Home and tabs show a tint under the mouse");
  process.exit(failures ? 1 : 0);
})();
