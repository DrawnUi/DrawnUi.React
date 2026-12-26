// Font of a SkiaEditor built with styles (`npm run check:editor-font`): the editor hands its own FontFamily to its text
// and placeholder, as DrawnUi.Net does, so both always draw in the same font, before and after the first text.
import { Super, SKRect, SkiaAccessibilityManager, HoverManager, SkiaEditor, SkiaLabel, SkiaLayer, StylesCollection, type AnimatorBase, type Canvas } from "../src/index.ts";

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

(async () => {
  const CK = await CanvasKitInit({ locateFile: () => `${ROOT}/node_modules/canvaskit-wasm/bin/full/canvaskit.wasm` });
  (Super as unknown as { CK: unknown }).CK = CK;

  const run = (name: string, expected: string) => {
    const root = new SkiaLayer(); root.WidthRequest = 300; root.HeightRequest = 200;
    const editor = new SkiaEditor(); editor.PlaceholderText = "Your name"; editor.MaxLines = 1;
    root.AddSubView(editor);
    root._superview = new FakeCanvas() as unknown as Canvas;
    const layout = () => { root.Measure(300, 200, 1); root.Arrange(new SKRect(0, 0, 300, 200), 300, 200, 1); };
    const fonts = () => `text "${editor.Label.FontFamily}", placeholder "${(editor as any).placeholder.FontFamily}"`;
    const same = () => editor.Label.FontFamily === expected && (editor as any).placeholder.FontFamily === expected;
    layout(); check(`${name}: empty`, same(), fonts());
    editor.Text = "Alina"; layout(); check(`${name}: with text`, same(), fonts());
    editor.Text = ""; layout(); check(`${name}: cleared`, same(), fonts());
  };

  new StylesCollection().AddStyle({ TargetType: SkiaLabel, ApplyToDerivedTypes: true, Setters: { FontFamily: "FontText" } });
  run("label style only", "");
  new StylesCollection().AddStyle({ TargetType: SkiaEditor, ApplyToDerivedTypes: true, Setters: { FontFamily: "FontField" } });
  run("editor style", "FontField");

  console.log(failures ? `FAIL: ${failures} checks` : "OK: text and placeholder follow the editor's font");
  process.exit(failures ? 1 : 0);
})();
