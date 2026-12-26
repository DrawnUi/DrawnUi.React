// Fonts of the shell's own texts (`npm run check:shell-font`): tabs that are not selected and text toasts use the font
// the app's SkiaLabel style gives, as every other label.
import { Super, SKRect, SkiaAccessibilityManager, HoverManager, SkiaLabel, SkiaLayer, SkiaRichLabel, SkiaShell, StylesCollection, type AnimatorBase, type Canvas } from "../src/index.ts";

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
  ControlLeft(): void {}
  UnregisterAnimator(uid: number): void { this.AnimatingControls.delete(uid); }
}

(async () => {
  const CK = await CanvasKitInit({ locateFile: () => `${ROOT}/node_modules/canvaskit-wasm/bin/full/canvaskit.wasm` });
  (Super as unknown as { CK: unknown }).CK = CK;

  new StylesCollection().AddStyle({ TargetType: SkiaLabel, ApplyToDerivedTypes: true, Setters: { FontFamily: "FontOfTheApp" } });
  const shell = new SkiaShell();
  shell.UseBrowserHistory = false;
  shell.PagesAnimationSpeed = 0;
  shell.Tabs = ["One", "Two"].map((title) => ({ route: title.toLowerCase(), title }));
  shell.Routes = { one: () => new SkiaLayer(), two: () => new SkiaLayer() };
  shell._superview = new FakeCanvas() as unknown as Canvas;
  const layout = () => { shell.Measure(400, 600, 1); shell.Arrange(new SKRect(0, 0, 400, 600), 400, 600, 1); };
  layout();
  const labels = () => (shell as any).tabCells.map((x: any) => x.label.FontFamily).join(", ");
  check("the tab not selected has the label style's font", labels() === "FontTextBold, FontOfTheApp", labels());
  await shell.SelectTabAsync(1); layout();
  check("and gets it back when another tab is selected", labels() === "FontOfTheApp, FontTextBold", labels());

  shell.ShowToast("Saved");
  await new Promise((r) => setTimeout(r, 50));
  const toast = (shell as any).toasts[0]?.body as SkiaRichLabel;
  check("a text toast has the label style's font", toast?.FontFamily === "FontOfTheApp", String(toast?.FontFamily));

  console.log(failures ? `FAIL: ${failures} checks` : "OK: shell texts follow the app's label style");
  process.exit(failures ? 1 : 0);
})();
