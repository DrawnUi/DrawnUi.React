// Stacks and rows holding labels (OpenSans 16 px), compared with DrawnUi.Net 1.11 headless (HeadlessCanvasHost, the same tree,
// 400x600, scale 1): a Fill child on a bounded main axis takes what the other children leave, shared between the Fill
// children; an auto stack whose only children are Fill on its cross axis takes the width (height) it is given.
import { Super, SKRect, SkiaAccessibilityManager, SkiaShape, SkiaStack, SkiaRow, SkiaLayer, SkiaWrap, SkiaLabel, Thickness, type SkiaControl, type SkiaLayout, type AnimatorBase, type Canvas, type LayoutOptions } from "../src/index.ts";

declare const CanvasKitInit: (o: { locateFile: () => string }) => Promise<any>;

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

const S = (w = -1, h = -1, ho?: LayoutOptions, vo?: LayoutOptions, maxW = -1) => {
  const s = new SkiaShape();
  s.WidthRequest = w;
  s.HeightRequest = h;
  s.BackgroundColor = "#F00";
  if (ho) s.HorizontalOptions = ho;
  if (vo) s.VerticalOptions = vo;
  if (maxW >= 0) s.MaximumWidthRequest = maxW;
  return s;
};

const L = <T extends SkiaLayout>(l: T, props: Partial<T>, kids: SkiaControl[]) => {
  Object.assign(l, { Spacing: 0 }, props);
  kids.forEach((k) => l.AddSubView(k));
  return l;
};

// [name, tree, what DrawnUi.Net draws: root rect | each child rect [its children]]
const M = <T extends SkiaControl>(c: T, m: number) => { c.Margin = new Thickness(m); return c; };
const Mn = <T extends SkiaControl>(c: T, m: number) => { c.MinimumWidthRequest = m; return c; };

const T = (t: string) => { const l = new SkiaLabel(); l.Text = t; l.FontSize = 16; return l; };
const T15 = (t: string) => { const l = T(t); l.FontSize = 15; return l; };
const Fx = <T2 extends SkiaControl>(c: T2) => { c.HorizontalOptions = "Fill"; return c; };
const LONG = "This is a long text that will wrap across several lines in a narrow column of the layout";
const cases: [string, () => SkiaLayout, string][] = [
  ["stack Start: wrapped label + Fill h1 (the stack is as wide as the widest line)", () => L(new SkiaStack(), { HorizontalOptions: "Start" }, [T(LONG), S(-1, 1, "Fill")]), "root 0,0,399x45 | 0,0,399x44 ; 0,44,399x1[]"],
  ["row Fill: label + Fill h10 + label", () => L(new SkiaRow(), { HorizontalOptions: "Fill" }, [T("Left"), S(-1, 10, "Fill"), T("Right")]), "root 0,0,400x22 | 0,0,28x22 ; 28,0,334x10[] ; 362,0,38x22"],
  ["stack Start: 300x10 + Fill stack holding a wrapped label", () => L(new SkiaStack(), { HorizontalOptions: "Start" }, [S(300, 10), L(new SkiaStack(), { HorizontalOptions: "Fill" }, [T(LONG)])]), "root 0,0,400x54 | 0,0,300x10[] ; 0,10,400x44[0,10,399x44]"],
  ["row Fill: 100x20 + Fill wrapped label", () => L(new SkiaRow(), { HorizontalOptions: "Fill" }, [S(100, 20), Fx(T(LONG))]), "root 0,0,400x66 | 0,0,100x20[] ; 100,0,300x66"],
  ["row Start, Spacing 8: label + vertical Fill w2 + label", () => L(new SkiaRow(), { HorizontalOptions: "Start", Spacing: 8 }, [T("Short"), S(2, -1, undefined, "Fill"), T("Other")]), "root 0,0,101x22 | 0,0,40x22 ; 48,0,2x22[] ; 58,0,43x22"],
  ["stack w200: wrapped label", () => L(new SkiaStack(), { WidthRequest: 200 }, [T(LONG)]), "root 0,0,200x88 | 0,0,193x88"],
  ["stack Start max200: wrapped label + Fill h1", () => L(new SkiaStack(), { HorizontalOptions: "Start", MaximumWidthRequest: 200 }, [T(LONG), S(-1, 1, "Fill")]), "root 0,0,193x89 | 0,0,193x88 ; 0,88,193x1[]"],
  ["label widths are rounded to whole pixels", () => L(new SkiaRow(), { HorizontalOptions: "Start" }, [T("World"), T("Tab"), T("Hello")]), "root 0,0,112x22 | 0,0,45x22 ; 45,0,28x22 ; 73,0,39x22"],
  ["label at 15 px: line height rounded", () => L(new SkiaRow(), { HorizontalOptions: "Start" }, [T15("Hello")]), "root 0,0,36x20 | 0,0,36x20"],
  ["two lines at 15 px: each line rounded", () => L(new SkiaStack(), { HorizontalOptions: "Start" }, [T15(LONG)]), "root 0,0,387x40 | 0,0,387x40"],
  ["stack Start max250: wrapped label + Fill h5", () => L(new SkiaStack(), { HorizontalOptions: "Start", MaximumWidthRequest: 250 }, [T(LONG), S(-1, 5, "Fill")]), "root 0,0,233x71 | 0,0,233x66 ; 0,66,233x5[]"],
];

// the same trees at scale 2 and 3 (pixels), DrawnUi.Net headless at that scale
const atScale: Record<number, string[]> = {
 "2": [
  "root 0,0,799x90 | 0,0,799x88 ; 0,88,799x2[]",
  "root 0,0,800x44 | 0,0,57x44 ; 57,0,667x20[] ; 724,0,76x44",
  "root 0,0,800x108 | 0,0,600x20[] ; 0,20,800x88[0,20,799x88]",
  "root 0,0,800x132 | 0,0,200x40[] ; 200,0,600x132",
  "root 0,0,204x44 | 0,0,81x44 ; 97,0,4x44[] ; 117,0,87x44",
  "root 0,0,400x176 | 0,0,386x176",
  "root 0,0,386x178 | 0,0,386x176 ; 0,176,386x2[]",
  "root 0,0,222x44 | 0,0,90x44 ; 90,0,55x44 ; 145,0,77x44",
  "root 0,0,72x41 | 0,0,72x41",
  "root 0,0,773x82 | 0,0,773x82",
  "root 0,0,467x142 | 0,0,467x132 ; 0,132,467x10[]"
 ],
 "3": [
  "root 0,0,1198x133 | 0,0,1198x130 ; 0,130,1198x3[]",
  "root 0,0,1200x65 | 0,0,85x65 ; 85,0,1000x30[] ; 1085,0,115x65",
  "root 0,0,1200x160 | 0,0,900x30[] ; 0,30,1200x130[0,30,1198x130]",
  "root 0,0,1200x195 | 0,0,300x60[] ; 300,0,900x195",
  "root 0,0,305x65 | 0,0,121x65 ; 145,0,6x65[] ; 175,0,130x65",
  "root 0,0,600x260 | 0,0,578x260",
  "root 0,0,578x263 | 0,0,578x260 ; 0,260,578x3[]",
  "root 0,0,334x65 | 0,0,135x65 ; 135,0,83x65 ; 218,0,116x65",
  "root 0,0,108x61 | 0,0,108x61",
  "root 0,0,1160x122 | 0,0,1160x122",
  "root 0,0,700x210 | 0,0,700x195 ; 0,195,700x15[]"
 ]
};

(async () => {
  const CK = await CanvasKitInit({ locateFile: () => `${process.cwd()}/node_modules/canvaskit-wasm/bin/full/canvaskit.wasm` });
  (Super as unknown as { CK: unknown }).CK = CK;
  const face = CK.Typeface.MakeFreeTypeFaceFromData((await import("node:fs")).readFileSync(`${process.cwd()}/samples/public/fonts/OpenSans-Regular.ttf`).buffer);
  Super.Fonts.set("FontText", new Map([[400, face]]));
  (Super as any).DefaultTypeface = face; (Super as any).DefaultFontAlias = "FontText";

  let fail = 0;
  const R = (c: SkiaControl) => {
    const r = c.DrawingRect;
    return `${Math.round(r.Left)},${Math.round(r.Top)},${Math.round(r.Width)}x${Math.round(r.Height)}`;
  };

  for (const scale of [1, 2, 3]) for (const [k, [name0, make, expected1]] of cases.entries()) {
    const name = scale === 1 ? name0 : `${name0}, scale ${scale}`;
    const expected = scale === 1 ? expected1 : atScale[scale][k];
    const W = 400 * scale, H = 600 * scale;
    const surface = CK.MakeSurface(W, H);
    const root = make();
    const layer = new SkiaLayer();
    layer.HorizontalOptions = "Fill";
    layer.VerticalOptions = "Fill";
    layer.AddSubView(root);
    layer._superview = new FakeCanvas() as unknown as Canvas;
    for (let i = 0; i < 3; i++) {
      layer.Measure(W, H, scale);
      layer.Arrange(new SKRect(0, 0, W, H), W, H, scale);
      layer.Render({ Context: { Canvas: surface.getCanvas(), Surface: surface }, Destination: new SKRect(0, 0, W, H), Scale: scale });
    }
    const got = `root ${R(root)} | ` + root.Views.map((v) => R(v) + ("Views" in v && (v as SkiaLayout).Views ? "[" + (v as SkiaLayout).Views.map(R).join(" ") + "]" : "")).join(" ; ");
    const ok = got === expected;
    if (!ok) fail++;
    console.log(`${ok ? "PASS" : "FAIL"} ${name}${ok ? "" : `\n  got      ${got}\n  expected ${expected}`}`);
  }

  console.log(`${cases.length * 3 - fail} of ${cases.length * 3} pass`);
  process.exit(fail ? 1 : 0);
})();
