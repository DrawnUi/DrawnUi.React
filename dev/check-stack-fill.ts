// Stacks and rows with Fill children, compared with DrawnUi.Net 1.11 headless (HeadlessCanvasHost, the same tree,
// 400x600, scale 1): a Fill child on a bounded main axis takes what the other children leave, shared between the Fill
// children; an auto stack whose only children are Fill on its cross axis takes the width (height) it is given.
import { Super, SKRect, SkiaAccessibilityManager, SkiaShape, SkiaStack, SkiaRow, SkiaLayer, SkiaWrap, Thickness, type SkiaControl, type SkiaLayout, type AnimatorBase, type Canvas, type LayoutOptions } from "../src/index.ts";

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

const cases: [string, () => SkiaLayout, string][] = [
  ["stack Start: 120x30 + Fill h20", () => L(new SkiaStack(), { HorizontalOptions: "Start" }, [S(120, 30), S(-1, 20, "Fill")]),
    "root 0,0,120x50 | 0,0,120x30[] ; 0,30,120x20[]"],
  ["row Start: 40x80 + vertical Fill w30", () => L(new SkiaRow(), { VerticalOptions: "Start", HorizontalOptions: "Start" }, [S(40, 80), S(30, -1, undefined, "Fill")]),
    "root 0,0,70x80 | 0,0,40x80[] ; 40,0,30x80[]"],
  ["row Fill: 50x30 + Fill h30", () => L(new SkiaRow(), { HorizontalOptions: "Fill" }, [S(50, 30), S(-1, 30, "Fill")]),
    "root 0,0,400x30 | 0,0,50x30[] ; 50,0,350x30[]"],
  ["row Fill: Fill + Fill", () => L(new SkiaRow(), { HorizontalOptions: "Fill" }, [S(-1, 30, "Fill"), S(-1, 30, "Fill")]),
    "root 0,0,400x30 | 0,0,200x30[] ; 200,0,200x30[]"],
  ["stack h300: h50 + vertical Fill", () => L(new SkiaStack(), { HeightRequest: 300 }, [S(-1, 50, "Fill"), S(-1, -1, "Fill", "Fill")]),
    "root 0,0,400x300 | 0,0,400x50[] ; 0,50,400x250[]"],
  ["stack Start: only a Fill h20", () => L(new SkiaStack(), { HorizontalOptions: "Start" }, [S(-1, 20, "Fill")]),
    "root 0,0,400x20 | 0,0,400x20[]"],
  ["row Start: 50x30 + Fill h30", () => L(new SkiaRow(), { HorizontalOptions: "Start" }, [S(50, 30), S(-1, 30, "Fill")]),
    "root 0,0,400x30 | 0,0,50x30[] ; 50,0,350x30[]"],
  ["stack Start: 120x30 + Center 60x20", () => L(new SkiaStack(), { HorizontalOptions: "Start" }, [S(120, 30), S(60, 20, "Center")]),
    "root 0,0,120x50 | 0,0,120x30[] ; 30,30,60x20[]"],
  ["stack: Fill max100 + Center max100", () => L(new SkiaStack(), {}, [S(-1, 20, "Fill", undefined, 100), S(-1, 20, "Center", undefined, 100)]),
    "root 0,0,400x40 | 0,0,100x20[] ; 200,20,0x20[]"],
  ["stack Start: 120x30 + End 60x20", () => L(new SkiaStack(), { HorizontalOptions: "Start" }, [S(120, 30), S(60, 20, "End")]),
    "root 0,0,120x50 | 0,0,120x30[] ; 60,30,60x20[]"],
  ["row Start: 40x80 + vertical Center 30x20", () => L(new SkiaRow(), { HorizontalOptions: "Start" }, [S(40, 80), S(30, 20, undefined, "Center")]),
    "root 0,0,70x80 | 0,0,40x80[] ; 40,30,30x20[]"],
  ["stack Start holding a Fill stack", () => L(new SkiaStack(), { HorizontalOptions: "Start" }, [S(150, 10), L(new SkiaStack(), { HorizontalOptions: "Fill" }, [S(-1, 20, "Fill")])]),
    "root 0,0,150x30 | 0,0,150x10[] ; 0,10,150x20[0,10,150x20]"],
  ["auto layer: 120x30 + Fill", () => L(new SkiaLayer(), { HorizontalOptions: "Start", VerticalOptions: "Start" }, [S(120, 30), S(-1, -1, "Fill", "Fill")]), "root 0,0,120x30 | 0,0,120x30[] ; 0,0,120x30[]"],
  ["auto layer: only a Fill with no content", () => L(new SkiaLayer(), { HorizontalOptions: "Start", VerticalOptions: "Start" }, [S(-1, -1, "Fill", "Fill")]), "root 0,0,400x600 | 0,0,400x600[]"],
  ["stack Start with Padding 10: 120x30 + Fill h20", () => L(new SkiaStack(), { HorizontalOptions: "Start", Padding: new Thickness(10) }, [S(120, 30), S(-1, 20, "Fill")]), "root 0,0,140x70 | 10,10,120x30[] ; 10,40,120x20[]"],
  ["stack Start, margins 5: 120x30 + Fill h20", () => L(new SkiaStack(), { HorizontalOptions: "Start" }, [M(S(120, 30), 5), M(S(-1, 20, "Fill"), 5)]), "root 0,0,130x70 | 5,5,120x30[] ; 5,45,120x20[]"],
  ["row Fill: 50 + Fill max100 + Fill", () => L(new SkiaRow(), { HorizontalOptions: "Fill" }, [S(50, 30), S(-1, 30, "Fill", undefined, 100), S(-1, 30, "Fill")]), "root 0,0,400x30 | 0,0,50x30[] ; 50,0,100x30[] ; 150,0,175x30[]"],
  ["row Fill: Fill min300 + Fill", () => L(new SkiaRow(), { HorizontalOptions: "Fill" }, [Mn(S(-1, 30, "Fill"), 300), S(-1, 30, "Fill")]), "root 0,0,400x30 | 0,0,300x30[] ; 300,0,200x30[]"],
  ["stack h300: vertical Fill + vertical Fill", () => L(new SkiaStack(), { HeightRequest: 300 }, [S(-1, -1, "Fill", "Fill"), S(-1, -1, "Fill", "Fill")]), "root 0,0,400x300 | 0,0,400x150[] ; 0,150,400x150[]"],
  ["stack h300, Spacing 10: h50 + vertical Fill", () => L(new SkiaStack(), { HeightRequest: 300, Spacing: 10 }, [S(-1, 50, "Fill"), S(-1, -1, "Fill", "Fill")]), "root 0,0,400x300 | 0,0,400x50[] ; 0,60,400x240[]"],
  ["auto wrap, Spacing 8: five 100x30", () => L(new SkiaWrap(), { Spacing: 8 }, [S(100, 30), S(100, 30), S(100, 30), S(100, 30), S(100, 30)]), "root 0,0,400x68 | 0,0,100x30[] ; 108,0,100x30[] ; 216,0,100x30[] ; 0,38,100x30[] ; 108,38,100x30[]"],
  ["row Fill, Spacing 10: 50 + Fill + 50", () => L(new SkiaRow(), { HorizontalOptions: "Fill", Spacing: 10 }, [S(50, 30), S(-1, 30, "Fill"), S(50, 30)]), "root 0,0,400x30 | 0,0,50x30[] ; 60,0,280x30[] ; 350,0,50x30[]"],
  ["stack Start: 80x20 + vertical Fill w60", () => L(new SkiaStack(), { HorizontalOptions: "Start", VerticalOptions: "Start" }, [S(80, 20), S(60, -1, undefined, "Fill")]), "root 0,0,80x600 | 0,0,80x20[] ; 0,20,60x580[]"],
  ["row Start, margins 5: 50x30 + Fill h30", () => L(new SkiaRow(), { HorizontalOptions: "Start" }, [M(S(50, 30), 5), M(S(-1, 30, "Fill"), 5)]), "root 0,0,400x40 | 5,5,50x30[] ; 65,5,330x30[]"],
];

(async () => {
  const CK = await CanvasKitInit({ locateFile: () => `${process.cwd()}/node_modules/canvaskit-wasm/bin/full/canvaskit.wasm` });
  (Super as unknown as { CK: unknown }).CK = CK;
  const surface = CK.MakeSurface(400, 600);
  let fail = 0;
  const R = (c: SkiaControl) => {
    const r = c.DrawingRect;
    return `${Math.round(r.Left)},${Math.round(r.Top)},${Math.round(r.Width)}x${Math.round(r.Height)}`;
  };

  for (const [name, make, expected] of cases) {
    const root = make();
    const layer = new SkiaLayer();
    layer.HorizontalOptions = "Fill";
    layer.VerticalOptions = "Fill";
    layer.AddSubView(root);
    layer._superview = new FakeCanvas() as unknown as Canvas;
    for (let i = 0; i < 3; i++) {
      layer.Measure(400, 600, 1);
      layer.Arrange(new SKRect(0, 0, 400, 600), 400, 600, 1);
      layer.Render({ Context: { Canvas: surface.getCanvas(), Surface: surface }, Destination: new SKRect(0, 0, 400, 600), Scale: 1 });
    }
    const got = `root ${R(root)} | ` + root.Views.map((v) => R(v) + ("Views" in v && (v as SkiaLayout).Views ? "[" + (v as SkiaLayout).Views.map(R).join(" ") + "]" : "")).join(" ; ");
    const ok = got === expected;
    if (!ok) fail++;
    console.log(`${ok ? "PASS" : "FAIL"} ${name}${ok ? "" : `\n  got      ${got}\n  expected ${expected}`}`);
  }

  console.log(`${cases.length - fail} of ${cases.length} pass`);
  process.exit(fail ? 1 : 0);
})();
