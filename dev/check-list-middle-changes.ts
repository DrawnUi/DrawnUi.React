// Middle changes of a templated list (`npm run check:list-middle-changes`), as DrawnUi.Net ListMiddleChangesTests: replace,
// insert, remove + insert, top + middle in one turn, replace + append, for a MeasureVisible column, a row and two columns.
// After settling every row stands where the sizes before it say.
import {
  Super, SKRect, SkiaAccessibilityManager, SkiaShape, SkiaStack, SkiaScroll, SkiaDynamicDrawnCell, Aria, type SkiaControl, type AnimatorBase, type Canvas,
} from "../src/index.ts";

declare const CanvasKitInit: (o: { locateFile: () => string }) => Promise<any>;
const ROOT = process.cwd();
let failures = 0;
const check = (name: string, ok: boolean, detail = "") => { if (!ok) failures++; console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail ? ` (${detail})` : ""}`); };

class FakeCanvas {
  readonly AccessibilityManager = new SkiaAccessibilityManager();
  readonly AnimatingControls = new Map<number, AnimatorBase>();
  RenderingScale = 1;
  GpuEpoch = 0;
  Update(): void {}
  readonly disposeQueue: { Dispose(): void }[] = [];
  DisposeObject(o: { Dispose(): void }): void { this.disposeQueue.push(o); }
  RegisterAnimator(a: AnimatorBase): boolean { this.AnimatingControls.set(a.Uid, a); return true; }
  UnregisterAnimator(uid: number): void { this.AnimatingControls.delete(uid); }
}

const button = (name: string) => Object.assign(new SkiaShape(), { HeightRequest: 30, WidthRequest: 60, AccessibilityRole: Aria.RoleButton, AccessibilityLabel: name, Tapped: () => {} });
const slide = (i: number) => { const s = new SkiaStack(); s.Spacing = 4; s.AddSubView(button(`${i}a`)); s.AddSubView(button(`${i}b`)); return s; };
class Cell extends SkiaDynamicDrawnCell {
  private readonly a = button("a"); private readonly b = button("b");
  constructor() { super(); const s = new SkiaStack(); s.Spacing = 4; s.AddSubView(this.a); s.AddSubView(this.b); this.AddSubView(s); }
  protected override SetContent(ctx: unknown): void { this.a.AccessibilityLabel = `${ctx}a`; this.b.AccessibilityLabel = `${ctx}b`; }
}

(async () => {
  const CK = await CanvasKitInit({ locateFile: () => `${ROOT}/node_modules/canvaskit-wasm/bin/full/canvaskit.wasm` });
  (Super as unknown as { CK: unknown }).CK = CK;
  const W = 400, H = 400;
  const surface = CK.MakeSurface(W, H);

  type It = { id: number; s: number };
  let next = 1000;
  const make = (n: number) => Array.from({ length: n }, (_, i) => ({ id: i, s: 30 + (i * 7) % 40 }));
  const fresh = (): It => ({ id: next++, s: 25 + (next * 13) % 50 });
  const mixes: [string, (a: It[]) => It[][]][] = [
    ["replace one", (a) => [a.map((x, i) => (i === 3 ? fresh() : x))]],
    ["replace several one by one", (a) => { const out: It[][] = []; let c = a; for (const k of [2, 3, 5]) { c = c.map((x, i) => (i === k ? fresh() : x)); out.push(c); } return out; }],
    ["insert one", (a) => [[...a.slice(0, 3), fresh(), ...a.slice(3)]]],
    ["insert 24", (a) => [[...a.slice(0, 3), ...Array.from({ length: 24 }, fresh), ...a.slice(3)]]],
    ["insert at two places", (a) => [[...a.slice(0, 2), fresh(), ...a.slice(2, 6), fresh(), ...a.slice(6)]]],
    ["remove then insert at the same place", (a) => { const r = [...a.slice(0, 4), ...a.slice(5)]; return [r, [...r.slice(0, 4), fresh(), ...r.slice(4)]]; }],
    ["top plus middle in one turn", (a) => [[fresh(), ...a.slice(0, 5), fresh(), ...a.slice(5)]]],
    ["replace plus append", (a) => [[...a.map((x, i) => (i === 4 ? fresh() : x)), fresh(), fresh()]]],
  ];
  const layouts = [["column", "Column", 0], ["row", "Row", 0], ["two columns", "Column", 2]] as const;
  for (const [lname, type, split] of layouts) for (const [mname, mix] of mixes) {
    const horizontal = type === "Row";
    class Cell extends SkiaDynamicDrawnCell {
      constructor() { super(); this.Type = "Absolute"; if (horizontal) this.VerticalOptions = "Fill"; else this.HorizontalOptions = "Fill"; }
      protected override SetContent(ctx: unknown): void { if (ctx == null) return; const s = (ctx as It).s; if (horizontal) this.WidthRequest = s; else this.HeightRequest = s; }
    }
    const list = new SkiaStack(); list.Type = type; list.Split = split; list.Spacing = 4; list.MeasureItemsStrategy = "MeasureVisible"; list.RecyclingTemplate = "Enabled";
    if (horizontal) list.VerticalOptions = "Fill"; else list.HorizontalOptions = "Fill";
    list.ItemTemplate = () => new Cell(); let items = make(30); list.ItemsSource = items;
    const scroll = new SkiaScroll(); scroll.WidthRequest = W; scroll.HeightRequest = H; if (horizontal) scroll.Orientation = "Horizontal"; scroll.Content = list;
    const fake = new FakeCanvas(); scroll._superview = fake as unknown as Canvas;
    const frame = () => { scroll.Measure(W, H, 1); scroll.Arrange(new SKRect(0, 0, W, H), W, H, 1); scroll.Render({ Context: { Canvas: surface.getCanvas(), Surface: surface }, Destination: new SKRect(0, 0, W, H), Scale: 1 }); };
    const settle = async () => { for (let i = 0; i < 40; i++) { frame(); await new Promise((r) => setTimeout(r, 20)); } frame(); };
    await settle();
    for (const step of mix(items)) { items = step; list.ItemsSource = items; frame(); }
    await settle();
    // where each item stands: realized rows by their cell, the rest of a column by GetItemRect
    const bad: string[] = [];
    const start = (i: number) => { const v = list.ChildrenFactory.GetViewForIndex(i); const r = v && v.ContextIndex === i ? v.DrawingRect : list.GetItemRect(i); return r ? (horizontal ? r.Left : r.Top) : NaN; };
    const origin = start(0);
    let at = 0;
    const per = split > 1 ? split : 1;
    for (let i = 0; i < items.length; i += per) {
      for (let j = i; j < Math.min(items.length, i + per); j++) {
        const v = list.ChildrenFactory.GetViewForIndex(j);
        if (!(v && v.ContextIndex === j) && (split > 1 || horizontal)) continue; // only realized cells outside the virtual column
        const got = start(j) - origin;
        if (!isNaN(got) && Math.abs(got - at) > 0.6) bad.push(`#${j} at ${Math.round(got)} not ${at}`);
        if (v && v.ContextIndex === j && v.BindingContext !== items[j]) bad.push(`#${j} shows another item`);
      }
      at += Math.max(...items.slice(i, i + per).map((x) => x.s)) + 4;
    }
    check(`${lname}, ${mname}`, bad.length === 0, bad.slice(0, 3).join("; "));
  }
  console.log(failures ? `FAIL: ${failures} checks` : "OK: rows stand where the sizes before them say");
  process.exit(failures ? 1 : 0);
})();
