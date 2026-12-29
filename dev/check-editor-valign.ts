// SkiaEditor.VerticalTextAlignment places the text as DrawnUI for Rust does (`npm run check:editor-valign`): Start at the
// top of the padded box, Center in its middle, End at its bottom; text taller than the field starts at the top and scrolls.
import { readFileSync } from "node:fs";
import { Super, SKRect, SkiaAccessibilityManager, HoverManager, SkiaLayout, SkiaEditor, Thickness, type Canvas, type AnimatorBase } from "../src/index.ts";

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

  const place = (valign: "Start" | "Center" | "End", padding: number, text: string, maxLines: number) => {
    const editor = new SkiaEditor(); editor.WidthRequest = 300; editor.HeightRequest = 50; editor.FontSize = 18; editor.MaxLines = maxLines;
    editor.Padding = new Thickness(padding); editor.VerticalTextAlignment = valign; editor.Text = text;
    const root = new SkiaLayout(); root.HorizontalOptions = "Fill"; root.VerticalOptions = "Fill"; root.AddSubView(editor);
    root._superview = new FakeCanvas() as unknown as Canvas;
    const surface = CK.MakeSurface(W, H);
    for (let i = 0; i < 2; i++) {
      root.Measure(W, H, S); root.Arrange(new SKRect(0, 0, W, H), W, H, S);
      root.Render({ Context: { Canvas: surface.getCanvas(), Surface: surface }, Destination: new SKRect(0, 0, W, H), Scale: S });
    }
    // where the text is: its line boxes, as drawn
    const e = editor.DrawingRect, p = padding * S, boxes = editor.Label.GetLineBoxes();
    const first = boxes[0], last = boxes[boxes.length - 1], textH = last.Top + last.Height - first.Top;
    return { top: (editor.Label.DrawingRect.Top + first.Top - e.Top - p) / S, free: (e.Height - 2 * p - textH) / S, h: textH / S };
  };
  const near = (a: number, b: number) => Math.abs(a - b) < 1;
  for (const pad of [0, 12]) {
    const s = place("Start", pad, "Porto", 1), c = place("Center", pad, "Porto", 1), e = place("End", pad, "Porto", 1);
    check(`padding ${pad}: Start at the top`, near(s.top, 0), `top ${s.top}`);
    check(`padding ${pad}: Center in the middle`, near(c.top, c.free / 2), `top ${c.top}, free ${c.free}`);
    check(`padding ${pad}: End at the bottom`, near(e.top, e.free), `top ${e.top}, free ${e.free}`);
  }
  const tall = place("Center", 0, "one\ntwo\nthree\nfour", -1);
  check("text taller than the field starts at the top", near(tall.top, 0) && tall.free < 0, `top ${tall.top}, text ${tall.h} high`);
  console.log(failures ? `FAIL: ${failures} checks` : "OK: editor text placed as in Rust");
  process.exit(failures ? 1 : 0);
})();
