// A label sized by its own text keeps it on one line and uncut when it gets its own measured width back (C# SkiaLabel:
// a word fits with 1 px of tolerance), checked in Node (`npm run check:label-own-width`): many short texts, font sizes
// 10 to 20, at scales 1 to 3, as a plain label, with MaxLines 1, with spans, as a rich label and as a button caption.
import { readFileSync } from "node:fs";
import { Super, SkiaAccessibilityManager, SkiaLabel, SkiaRichLabel, SkiaButton, TextSpan, type AnimatorBase, type Canvas, type SkiaControl } from "../src/index.ts";

declare const CanvasKitInit: (o: { locateFile: () => string }) => Promise<any>;
const ROOT = process.cwd();
(globalThis as unknown as { window: unknown }).window = globalThis;

class FakeCanvas {
  readonly AccessibilityManager = new SkiaAccessibilityManager();
  readonly AnimatingControls = new Map<number, AnimatorBase>();
  RenderingScale = 1;
  GpuEpoch = 0;
  Update(): void {}
  DisposeObject(o: { Dispose(): void }): void { o.Dispose(); }
  RegisterAnimator(): boolean { return true; }
  UnregisterAnimator(): void {}
}

// the first ten as DrawnUi.Net LabelOwnWidthTests
const TEXTS = ["2m ago", "9m ago", "8m ago", "17m ago", "tests", "release", "Read more", "10 of 25", "a b c", "Save as copy", "tes ting", "Hi there", "Left", "Tab", "OK Cancel", "1 min", "Done now", "a b", "Yes no", "47 px", "fill me", "Last seen", "new item", "x y z", "Save all"];
const SIZES = [10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20];
const SCALES = [1, 1.25, 1.5, 1.75, 2, 2.625, 3];

(async () => {
  const CK = await CanvasKitInit({ locateFile: () => `${ROOT}/node_modules/canvaskit-wasm/bin/full/canvaskit.wasm` });
  (Super as unknown as { CK: unknown }).CK = CK;
  const face = CK.Typeface.MakeFreeTypeFaceFromData(readFileSync(`${ROOT}/samples/public/fonts/OpenSans-Regular.ttf`).buffer);
  Super.Fonts.set("FontText", new Map([[400, face]])); Super.DefaultTypeface = face; Super.DefaultFontAlias = "FontText";
  const fake = new FakeCanvas();

  const variants: [string, (t: string, size: number) => SkiaControl][] = [
    ["plain", (t, size) => { const l = new SkiaLabel(); l.Text = t; l.FontSize = size; return l; }],
    ["MaxLines 1", (t, size) => { const l = new SkiaLabel(); l.Text = t; l.FontSize = size; l.MaxLines = 1; return l; }],
    ["spans", (t, size) => { const l = new SkiaLabel(); l.FontSize = size; const [a, ...b] = t.split(" "); const s1 = new TextSpan(); s1.Text = a + " "; const s2 = new TextSpan(); s2.Text = b.join(" "); s2.IsBold = true; l.Spans = [s1, s2]; return l; }],
    ["rich", (t, size) => { const l = new SkiaRichLabel(); l.Text = t; l.FontSize = size; return l; }],
    ["button", (t, size) => { const b = new SkiaButton(); b.Text = t; b.FontSize = size; return b; }],
  ];
  const fails: Record<string, string[]> = {};
  let total = 0;
  for (const [name, make] of variants) {
    fails[name] = [];
    for (const scale of SCALES) for (const size of SIZES) for (const t of TEXTS) {
      total++;
      const c = make(t, size);
      c._superview = fake as unknown as Canvas;
      const free = c.Measure(Infinity, Infinity, scale);
      const back = c.Measure(free.Pixels.Width, Infinity, scale); // its own width given back
      if (back.Pixels.Height > free.Pixels.Height + 0.5) fails[name].push(`"${t}" ${size}px x${scale}: ${free.Pixels.Width} px wide, ${free.Pixels.Height} -> ${back.Pixels.Height} px tall`);
      const label = (c instanceof SkiaButton ? undefined : c) as unknown as { truncated?: boolean } | undefined;
      if (label?.truncated) fails[name].push(`"${t}" ${size}px x${scale}: cut at its own width`);
    }
  }
  let failures = 0;
  for (const [name, f] of Object.entries(fails)) {
    failures += f.length;
    console.log(`${f.length ? "FAIL" : "ok  "} ${name}: given its own width back it stays on one line, uncut (${f.length} of ${total / variants.length} wrap or cut)${f.length ? `, e.g. ${f.slice(0, 2).join("; ")}` : ""}`);
  }
  console.log(failures ? `FAIL: ${failures} cases` : "OK: labels fit their own width");
  process.exit(failures ? 1 : 0);
})();
