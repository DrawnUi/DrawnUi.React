// A drag on a range SkiaSlider changes only the value of the thumb it moves (C# SkiaSlider.ConvertOffsetsToValues,
// DrawnUi.Net SliderRangeTests), checked in Node (`npm run check:slider-range`) through the Canvas pointer handlers.
import { readFileSync } from "node:fs";
import { Super, Canvas, SkiaLayer, SkiaSlider } from "../src/index.ts";

declare const CanvasKitInit: (o: { locateFile: () => string }) => Promise<any>;
const ROOT = process.cwd();
const W = 400, H = 300;
let failures = 0;
const check = (name: string, ok: boolean, detail = "") => { if (!ok) failures++; console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail ? ` (${detail})` : ""}`); };

// ---- the DOM the Canvas touches, stubbed ----
const listeners = new Map<string, ((e: unknown) => void)[]>();
const on = (t: string, f: (e: unknown) => void) => { if (!listeners.has(t)) listeners.set(t, []); listeners.get(t)!.push(f); };
const fire = (t: string, e: unknown) => { for (const f of listeners.get(t) ?? []) f(e); };
const style = () => ({}) as Record<string, string>;
const g = globalThis as unknown as Record<string, unknown>;
g.window = Object.assign(g.window ?? {}, {
  devicePixelRatio: 1, addEventListener: on, removeEventListener() {}, focus() {}, setTimeout, clearTimeout, setInterval, clearInterval,
  requestAnimationFrame: () => 1, cancelAnimationFrame() {}, self: g, top: g,
});
g.requestAnimationFrame = () => 1;
g.cancelAnimationFrame = () => {};
g.document = { documentElement: { style: style() }, body: { style: style(), appendChild() {} }, createElement: () => ({ style: style(), dataset: {}, setAttribute() {}, removeAttribute() {}, addEventListener() {}, removeEventListener() {}, setSelectionRange() {}, focus() {}, blur() {}, remove() {}, value: "" }), activeElement: null, addEventListener() {}, removeEventListener() {} };
g.ResizeObserver = class { observe() {} disconnect() {} };
g.getComputedStyle = () => ({ overflowX: "visible", overflowY: "visible" });
const element = {
  clientWidth: W, clientHeight: H, width: 0, height: 0, style: style(),
  addEventListener: (t: string, f: (e: unknown) => void) => on(`el:${t}`, f), removeEventListener() {}, setPointerCapture() {}, releasePointerCapture() {},
  getBoundingClientRect: () => ({ left: 0, top: 0, width: W, height: H }),
} as unknown as HTMLCanvasElement;

(async () => {
  const CK = await CanvasKitInit({ locateFile: () => `${ROOT}/node_modules/canvaskit-wasm/bin/full/canvaskit.wasm` });
  (Super as unknown as { CK: unknown }).CK = CK;
  CK.MakeSWCanvasSurface = () => CK.MakeSurface(W, H);
  const face = Super.LoadFace(readFileSync(`${ROOT}/samples/public/fonts/OpenSans-Regular.ttf`))!;
  Super.Fonts.set("FontText", new Map([[400, face]])); Super.DefaultTypeface = face; Super.DefaultFontAlias = "FontText";

  const canvas = new Canvas(element, (c) => { c.RenderingMode = "Default"; });
  canvas.Gestures = "Lock";
  const frame = () => (canvas as unknown as { DrawNow(): void }).DrawNow();
  const drag = (fromX: number, toX: number, y: number) => {
    const fire1 = (type: string, x: number) => { fire(`el:${type}`, { type, pointerId: 1, pointerType: "mouse", offsetX: x, offsetY: y, clientX: x, clientY: y, button: 0, buttons: type === "pointerup" ? 0 : 1, preventDefault() {} }); frame(); };
    fire1("pointerdown", fromX);
    for (let i = 1; i <= 16; i++) fire1("pointermove", fromX + ((toX - fromX) * i) / 16);
    fire1("pointerup", toX);
  };

  for (const step of [10, 0]) {
    for (const dragEnd of [true, false]) {
      const failed: string[] = [];
      for (let width = 180; width <= 340; width += 4) {
        const root = new SkiaLayer(); root.WidthRequest = W; root.HeightRequest = H;
        const slider = new SkiaSlider();
        slider.Min = 0; slider.Max = 400; slider.Step = step; slider.EnableRange = true; slider.WidthRequest = width;
        slider.Start = 83; slider.End = 243; // set by the app between two steps
        let otherChanged = 0;
        root.AddSubView(slider);
        canvas.Content = root;
        frame(); frame();
        if (dragEnd) slider.StartChanged = () => { otherChanged++; }; else slider.EndChanged = () => { otherChanged++; };
        const x = slider.DrawingRect.Left + (dragEnd ? slider.EndThumbX : slider.StartThumbX) + slider.SliderHeight / 2;
        drag(x, x + (dragEnd ? 40 : -40), (slider.DrawingRect.Top + slider.DrawingRect.Bottom) / 2);
        const moved = dragEnd ? slider.End > 243 : slider.Start < 83;
        const kept = dragEnd ? slider.Start === 83 : slider.End === 243;
        if (!moved || !kept || otherChanged) failed.push(`${width}: ${slider.Start} - ${slider.End}, ${otherChanged} events`);
      }
      check(`Step ${step}, ${dragEnd ? "End" : "Start"} dragged: the other value stays`, failed.length === 0, failed.slice(0, 2).join("; "));
    }
  }

  // RangeMin is in value units: the dragged thumb stops that far from the other one, whatever the step and the width
  for (const step of [10, 1, 0]) {
    for (const dragEnd of [true, false]) {
      const failed: string[] = [];
      for (const width of [180, 260, 340]) {
        const root = new SkiaLayer(); root.WidthRequest = W; root.HeightRequest = H;
        const slider = new SkiaSlider();
        slider.Min = 0; slider.Max = 400; slider.Step = step; slider.EnableRange = true; slider.RangeMin = 50; slider.WidthRequest = width;
        slider.Start = 80; slider.End = 240;
        root.AddSubView(slider);
        canvas.Content = root;
        frame(); frame();
        const x = slider.DrawingRect.Left + (dragEnd ? slider.EndThumbX : slider.StartThumbX) + slider.SliderHeight / 2;
        drag(x, x + (dragEnd ? -170 : 170), (slider.DrawingRect.Top + slider.DrawingRect.Bottom) / 2);
        const ok = dragEnd ? slider.Start === 80 && Math.abs(slider.End - 130) < 0.01 : slider.End === 240 && Math.abs(slider.Start - 190) < 0.01;
        if (!ok) failed.push(`${width}: ${slider.Start} - ${slider.End}`);
      }
      check(`Step ${step}, RangeMin 50: ${dragEnd ? "End" : "Start"} stops 50 from the other`, failed.length === 0, failed.join("; "));
    }
  }

  const make = (start: number, end: number, rangeMin = 0, step = 10) => {
    const root = new SkiaLayer(); root.WidthRequest = W; root.HeightRequest = H;
    const slider = new SkiaSlider();
    slider.Min = 0; slider.Max = 400; slider.Step = step; slider.EnableRange = true; slider.RangeMin = rangeMin; slider.WidthRequest = 300;
    slider.End = end; slider.Start = start;
    root.AddSubView(slider); canvas.Content = root; frame(); frame();
    return slider;
  };
  const midY = (s: SkiaSlider) => (s.DrawingRect.Top + s.DrawingRect.Bottom) / 2;
  // thumbs at the same place: the way of the drag picks the thumb (C# Thumbs_at_the_same_place_part_both_ways)
  for (const [at, by] of [[200, 40], [200, -40], [400, -40], [0, 40]]) {
    const s = make(at, at);
    const x = s.DrawingRect.Left + s.StartThumbX + s.SliderHeight / 2;
    drag(x, x + by, midY(s));
    const ok = by > 0 ? s.Start === at && s.End > at : s.End === at && s.Start < at;
    check(`thumbs together at ${at}, dragged ${by}: they part`, ok, `${s.Start} - ${s.End}`);
  }
  // overlapping thumbs: the nearer one is dragged
  for (const dragEnd of [true, false]) {
    const s = make(200, 216, 0, 0);
    const x = s.DrawingRect.Left + (dragEnd ? s.EndThumbX : s.StartThumbX) + s.SliderHeight / 2 + (dragEnd ? 6 : -6);
    drag(x, x + (dragEnd ? 40 : -40), midY(s));
    const ok = dragEnd ? s.Start === 200 && s.End > 216 : s.End === 216 && s.Start < 200;
    check(`overlapping thumbs: the nearer (${dragEnd ? "End" : "Start"}) is dragged`, ok, `${s.Start} - ${s.End}`);
  }
  {
    const s = make(80, 240, 50);
    for (let i = 0; i < 30; i++) s.OnAccessibilityKey("ArrowLeft");
    check("keys keep RangeMin", s.Start === 80 && s.End === 130, `${s.Start} - ${s.End}`);
    s.Start = 380; s.OnAccessibilityKey("Home");
    check("less than RangeMin left: up to Max", s.End === 400, `${s.End}`);
  }

  console.log(failures ? `${failures} FAILED` : "all ok");
  process.exit(failures ? 1 : 0);
})();
