// Rows without spacing in an ImageComposite column: redrawing one leaves the edges of the rows beside it whole
// (DrawnUi.Net CompositeNeighbourRowTests), checked in Node (`npm run check:composite-neighbour`).
import { Super, SKRect, SkiaAccessibilityManager, HoverManager, SkiaLayer, SkiaShape, SkiaStack, type AnimatorBase, type Canvas, type SkiaCacheType } from "../src/index.ts";

declare const CanvasKitInit: (o: { locateFile: () => string }) => Promise<any>;
const ROOT = process.cwd();
const W = 300, H = 260;
let failures = 0;
const check = (name: string, ok: boolean, detail = "") => { if (!ok) failures++; console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail ? ` (${detail})` : ""}`); };

class FakeCanvas {
  readonly AccessibilityManager = new SkiaAccessibilityManager();
  readonly Hover = new HoverManager();
  readonly AnimatingControls = new Map<number, AnimatorBase>();
  RenderingScale = 1;
  GpuEpoch = 0;
  readonly queue: { Dispose(): void }[] = [];
  Update(): void {}
  DisposeObject(o: { Dispose(): void }): void { this.queue.push(o); }
  RegisterAnimator(a: AnimatorBase): boolean { this.AnimatingControls.set(a.Uid, a); return true; }
  UnregisterAnimator(uid: number): void { this.AnimatingControls.delete(uid); }
  ControlLeft(): void {}
}

(async () => {
  const CK = await CanvasKitInit({ locateFile: () => `${ROOT}/node_modules/canvaskit-wasm/bin/full/canvaskit.wasm` });
  (Super as unknown as { CK: unknown }).CK = CK;


  /** Eight rows without spacing, each with a line at its bottom edge and a shadow that reaches over the row above. */
  const scene = (cache: SkiaCacheType, cell: SkiaCacheType, changed = false) => {
    const fake = new FakeCanvas();
    const root = new SkiaStack(); root.WidthRequest = W; root.HeightRequest = H; root.Spacing = 0; root.BackgroundColor = "#000000";
    const list = new SkiaStack(); list.WidthRequest = W; list.Spacing = 0; list.UseCache = cache;
    const rows: SkiaShape[] = [];
    for (let i = 0; i < 8; i++) {
      const row = new SkiaShape(); row.WidthRequest = W; row.HeightRequest = 30; row.UseCache = cell;
      row.BackgroundColor = changed && i === 4 ? "#2050C0" : "#303030";
      row.Shadows = [{ X: 0, Y: -1, Blur: 1, Color: "#FF0000", Opacity: 0.5 }];
      const line = new SkiaShape(); line.WidthRequest = W; line.HeightRequest = 1; line.VerticalOptions = "End"; line.BackgroundColor = "#FFFFFF";
      row.AddSubView(line); list.AddSubView(row); rows.push(row);
    }
    root.AddSubView(list);
    root._superview = fake as unknown as Canvas;
    const surface = CK.MakeSurface(W, H);
    const frame = () => {
      surface.getCanvas().clear(CK.BLACK);
      root.Measure(W, H, 1); root.Arrange(new SKRect(0, 0, W, H), W, H, 1);
      root.Render({ Context: { Canvas: surface.getCanvas(), Surface: surface }, Destination: new SKRect(0, 0, W, H), Scale: 1 });
      for (const o of fake.queue.splice(0)) o.Dispose();
      return surface.makeImageSnapshot().readPixels(0, 0, { width: W, height: H, colorType: CK.ColorType.RGBA_8888, alphaType: CK.AlphaType.Unpremul, colorSpace: CK.ColorSpace.SRGB }) as Uint8Array;
    };
    return { list, rows, frame };
  };
  for (const cell of ["None", "Operations", "Image"] as SkiaCacheType[]) {
    const s = scene("ImageComposite", cell);
    s.frame(); s.frame();
    s.rows[4].BackgroundColor = "#2050C0"; s.rows[4].UpdateDraw();
    s.frame(); const a = s.frame();
    const record = s.list.LastCompositeRecord!;
    const b = scene("None", "None", true).frame();
    const lines = new Set<number>();
    for (let i = 0; i < a.length; i++) if (Math.abs(a[i] - b[i]) > 2) lines.add(Math.floor(i / 4 / W));
    check(`rows ${cell}: partial, the rows beside it drawn again`, record.Mode === "partial" && [3, 5].every((r) => record.Dirty.includes(s.rows[r])), `${record.Mode}, ${record.Children} rows`);
    check(`rows ${cell}: equals a fresh render`, lines.size === 0, `different lines: ${[...lines].join(" ")}`);
  }
  console.log(failures ? `FAIL: ${failures} checks` : "OK: a redrawn row leaves the rows beside it whole");
  process.exit(failures ? 1 : 0);
})();
