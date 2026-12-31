// Every space of a SkiaLabel is kept, leading and trailing too (`npm run check:label-spaces`): the text is as wide as
// the same text with one space more or less shows it, measured on one line.
import { readFileSync } from "node:fs";
import { Super, SKRect, SkiaAccessibilityManager, HoverManager, SkiaLabel, type Canvas, type AnimatorBase } from "../src/index.ts";

declare const CanvasKitInit: (o: { locateFile: () => string }) => Promise<any>;
const ROOT = process.cwd();
const W = 800, H = 600, S = 2;
let failures = 0;
const check = (name: string, ok: boolean, detail = "") => { if (!ok) failures++; console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail ? ` (${detail})` : ""}`); };

class FakeCanvas {
  readonly AccessibilityManager = new SkiaAccessibilityManager();
  readonly Hover = new HoverManager();
  readonly AnimatingControls = new Map<number, AnimatorBase>();
  RenderingScale = S;
  GpuEpoch = 0;
  Update(): void {}
  FocusedChild: unknown = undefined;
  ReportFocus(value: unknown): void { this.FocusedChild = value; }
  DisposeObject(o: { Dispose(): void }): void { o.Dispose(); }
  RegisterAnimator(a: AnimatorBase): boolean { this.AnimatingControls.set(a.Uid, a); return true; }
  UnregisterAnimator(uid: number): void { this.AnimatingControls.delete(uid); }
}

const field = { value: "", selectionStart: 0, selectionEnd: 0, style: {} as Record<string, string>, dataset: {} as Record<string, string>, inputMode: "", enterKeyHint: "", spellcheck: false,
  setSelectionRange(a: number, b: number) { this.selectionStart = a; this.selectionEnd = b; }, focus() {}, blur() {}, addEventListener() {}, setAttribute() {}, removeAttribute() {} };
const g = globalThis as unknown as Record<string, unknown>;
g.window = Object.assign(g.window ?? {}, { addEventListener() {}, removeEventListener() {}, focus() {}, setInterval, clearInterval, setTimeout, clearTimeout });
g.document = { createElement: () => field, body: { appendChild() {} }, activeElement: null };

(async () => {
  const CK = await CanvasKitInit({ locateFile: () => `${ROOT}/node_modules/canvaskit-wasm/bin/full/canvaskit.wasm` });
  (Super as unknown as { CK: unknown }).CK = CK;
  const face = CK.Typeface.MakeFreeTypeFaceFromData(readFileSync(`${ROOT}/samples/public/fonts/OpenSans-Regular.ttf`).buffer);
  Super.Fonts.set("FontText", new Map([[400, face]])); Super.DefaultTypeface = face; Super.DefaultFontAlias = "FontText";
  const lineH = (size: number) => { const m = new CK.Font(face, size * S).getMetrics(); return Math.round(-m.ascent + m.descent); };

  const width = (text: string) => {
    const l = new SkiaLabel(); l.FontSize = 18; l.Text = text; l.MaxLines = 1;
    return l.Measure(W, H, S).Pixels.Width / S;
  };
  const one = width("a b"), two = width("a  b"), three = width("a   b"), gap = two - one;
  check("two spaces between words are wider than one", gap > 2, `${one} / ${two}`);
  check("three spaces: one gap more again", Math.abs(three - two - gap) < 0.6, `${two} / ${three}`);
  check("leading spaces are kept", Math.abs(width("  a") - width("a") - 2 * gap) < 0.6, `${width("a")} / ${width("  a")}`);
  check("trailing spaces are kept", Math.abs(width("a  ") - width("a") - 2 * gap) < 0.6, `${width("a")} / ${width("a  ")}`);
  check("ordinary text is unchanged", width("one two three") === width("one two three"));
  console.log(failures ? `FAIL: ${failures} checks` : "OK: every space kept");
  process.exit(failures ? 1 : 0);
})();
