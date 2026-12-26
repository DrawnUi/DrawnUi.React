// A new ItemTemplate on a list that is already shown (`node dev/check.mjs dev/check-template-swap.ts`, Node + CanvasKit):
// the rows are made anew from the new template, the scroll offset stays, and the rows of the old template are disposed.
import { readFileSync } from "node:fs";
import { Super, SkiaScroll, SkiaStack, SkiaLabel, SkiaDynamicDrawnCell, SKRect } from "../src/index.ts";

declare const CanvasKitInit: (o: { locateFile: () => string }) => Promise<any>;
const ROOT = process.cwd();

const made: { cell: Cell; gen: number }[] = [];
class Cell extends SkiaDynamicDrawnCell {
  readonly label = new SkiaLabel();
  constructor(readonly gen: number) {
    super();
    this.HeightRequest = 40; this.HorizontalOptions = "Fill"; this.AddSubView(this.label);
    made.push({ cell: this, gen });
  }
  protected override SetContent(ctx: unknown): void { this.label.Text = `${this.gen}:${(ctx as { n: number }).n}`; }
}

const W = 400, H = 600;
let failures = 0;
const check = (ok: boolean, what: string) => { console.log(`${ok ? "ok  " : "FAIL"} ${what}`); if (!ok) failures++; };

(async () => {
  const CK = await CanvasKitInit({ locateFile: () => `${ROOT}/node_modules/canvaskit-wasm/bin/full/canvaskit.wasm` });
  (Super as any).CK = CK;
  const face = CK.Typeface.MakeFreeTypeFaceFromData(readFileSync(`${ROOT}/samples/public/fonts/OpenSans-Regular.ttf`).buffer);
  Super.Fonts.set("FontText", new Map([[400, face]])); Super.DefaultTypeface = face; Super.DefaultFontAlias = "FontText";

  for (const strategy of ["MeasureFirst", "MeasureAll"] as const) {
    made.length = 0;
    const list = new SkiaStack(); list.MeasureItemsStrategy = strategy;
    list.ItemTemplate = () => new Cell(1);
    list.ItemsSource = Array.from({ length: 1000 }, (_, n) => ({ n }));
    const scroll = new SkiaScroll(); scroll.Content = list;
    const frame = () => {
      const s = CK.MakeSurface(W, H);
      scroll.Measure(W, H, 1); scroll.Arrange(new SKRect(0, 0, W, H), -1, -1, 1);
      scroll.Render({ Context: { Canvas: s.getCanvas(), Surface: s }, Destination: new SKRect(0, 0, W, H), Scale: 1 });
      s.flush(); s.delete();
    };
    const frames = (n: number) => { for (let i = 0; i < n; i++) frame(); };
    const shown = () => made.filter((m) => m.cell.Parent && !m.cell.IsDisposed);

    frames(3); scroll.ScrollTo(0, -30000, 0); frames(4);
    const first = list.FirstVisibleIndex;
    list.ItemTemplate = () => new Cell(2);
    frames(4);
    check(scroll.ViewportOffsetY === -30000, `${strategy}: offset kept (${scroll.ViewportOffsetY})`);
    check(list.FirstVisibleIndex === first, `${strategy}: same first row (${list.FirstVisibleIndex} vs ${first})`);
    check(shown().length > 0 && shown().every((m) => m.gen === 2), `${strategy}: every row in the list comes from the new template`);
    check(made.filter((m) => m.gen === 1).every((m) => m.cell.IsDisposed), `${strategy}: rows of the old template are disposed`);
    check(shown().some((m) => m.cell.label.Text === `2:${first}`), `${strategy}: first visible row shows its item`);
  }
  console.log(failures ? `FAIL ${failures}` : "OK");
  process.exit(failures ? 1 : 0);
})();
