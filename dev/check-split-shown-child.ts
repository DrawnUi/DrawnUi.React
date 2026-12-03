// A recycled split stack with MeasureFirst lays out a child shown later inside a cell on screen (DrawnUi.Rust 1.6.1
// slots_measure_first a_child_shown_later_in_a_shown_cell_is_laid_out; DrawnUi.Net measures the cells on screen), checked
// in Node (`npm run check:split-shown-child`): 40 cards in 2 columns, each with a cover label hidden at first; after the
// first layout a card on screen shows its cover (as an app does when a picture fails): the cover gets its size and draws.
// Also a label growing to two lines in a shown card, a templated Wrap with Split, and a templated plain Column.
import { Super, SKRect, Canvas, SkiaAccessibilityManager, HoverManager, SkiaLayout, SkiaLabel, SkiaShape, type AnimatorBase, type LayoutType } from "../src/index.ts";
import { readFileSync } from "node:fs";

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

/** A card: a background, a title, and a cover label hidden until the app shows it. */
class Card extends SkiaShape {
  readonly Title = new SkiaLabel();
  readonly Cover = new SkiaLabel();
  constructor() {
    super();
    this.BackgroundColor = "#333333"; this.HorizontalOptions = "Fill"; this.HeightRequest = 120;
    this.Title.FontSize = 14; this.Title.TextColor = "#FFFFFF"; this.Title.HorizontalOptions = "Fill"; this.Title.MaxLines = 2;
    this.Cover.Text = "No picture"; this.Cover.FontSize = 16; this.Cover.TextColor = "#FFFFFF"; this.Cover.BackgroundColor = "#AA0000";
    this.Cover.HorizontalOptions = "Center"; this.Cover.VerticalOptions = "Center"; this.Cover.IsVisible = false;
    this.AddSubView(this.Title); this.AddSubView(this.Cover);
  }
  protected override OnBindingContextChanged(): void { this.Title.Text = `Item ${this.BindingContext}`; this.Cover.IsVisible = false; }
}

(async () => {
  const CK = await CanvasKitInit({ locateFile: () => `${ROOT}/node_modules/canvaskit-wasm/bin/full/canvaskit.wasm` });
  (Super as unknown as { CK: unknown }).CK = CK;
  const face = CK.Typeface.MakeFreeTypeFaceFromData(readFileSync(`${ROOT}/samples/public/fonts/OpenSans-Regular.ttf`).buffer);
  Super.Fonts.set("FontText", new Map([[400, face]])); Super.DefaultTypeface = face; Super.DefaultFontAlias = "FontText";
  const W = 400, H = 600;

  const run = (type: LayoutType, split: number) => {
    const cards: Card[] = [];
    const list = new SkiaLayout(); list.Type = type; list.Split = split; list.Spacing = 8; list.HorizontalOptions = "Fill";
    list.RecyclingTemplate = "Enabled"; list.MeasureItemsStrategy = "MeasureFirst";
    list.ItemTemplate = () => { const c = new Card(); cards.push(c); return c; };
    list.ItemsSource = Array.from({ length: 40 }, (_, i) => i);
    list._superview = new FakeCanvas() as unknown as Canvas;
    const frame = () => {
      const surface = CK.MakeSurface(W, H);
      list.Measure(W, H, 1); list.Arrange(new SKRect(0, 0, W, H), W, H, 1);
      list.Render({ Context: { Canvas: surface.getCanvas(), Surface: surface }, Destination: new SKRect(0, 0, W, H), Scale: 1 });
      const px = surface.makeImageSnapshot().readPixels(0, 0, { width: W, height: H, colorType: CK.ColorType.RGBA_8888, alphaType: CK.AlphaType.Unpremul, colorSpace: CK.ColorSpace.SRGB }) as Uint8Array;
      surface.delete();
      return px;
    };
    for (let i = 0; i < 3; i++) frame();
    // a card on screen (item 3) shows its cover after the layout
    const card = cards.find((c) => c.BindingContext === 3)!;
    card.Cover.IsVisible = true;
    card.Title.Text = "Item 3 with a title long enough to wrap onto a second line in its column";
    let px = frame(); px = frame();
    const r = card.Cover.DrawingRect;
    const cx = Math.round(r.Left + r.Width / 2), cy = Math.round(r.Top + r.Height / 2), i = (cy * W + cx) * 4;
    const red = r.Width > 0 && r.Height > 0 && px[i] > 150 && px[i + 1] < 60 && px[i + 2] < 60;
    check(`${type} Split ${split}, MeasureFirst, recycled: a cover shown later in a card on screen gets its size and draws`, red,
      `cover ${r.Left.toFixed(0)},${r.Top.toFixed(0)} ${r.Width.toFixed(0)}x${r.Height.toFixed(0)}, pixel ${px[i]},${px[i + 1]},${px[i + 2]}`);
    const t = card.Title;
    check(`${type} Split ${split}: ... and its title grown to two lines is laid out at two lines`, t.DrawingRect.Height > 30, `title ${t.DrawingRect.Width.toFixed(0)}x${t.DrawingRect.Height.toFixed(0)}`);
  };
  run("Column", 2);
  run("Wrap", 2);
  run("Column", 0);

  console.log(failures ? `FAIL: ${failures} checks` : "OK: a child shown later in a card on screen is laid out");
  process.exit(failures ? 1 : 0);
})();
