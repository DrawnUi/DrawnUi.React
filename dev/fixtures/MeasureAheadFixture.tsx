// A page for dev/check-measure-ahead.mjs, mounted over the demo through the dev server: a MeasureVisible list of 10,000
// uneven rows (FeedCell, 1..6 lines of text) in a 360 x 658 canvas, the bench protocol of the list twins (drawnui-bench):
// Run() scrolls it from code 20,000 pt in 5 s (the offset set once per frame) and returns frame gaps, the work per frame
// (Canvas.FrameTime), the rows bound during the scroll and the rows the background measured.
import { createRoot } from "react-dom/client";
import { Canvas, SkiaScroll, SkiaStack, Thickness } from "drawnui-react";
import type { Canvas as CanvasView, SkiaLayout as LayoutCtrl, SkiaScroll as ScrollCtrl } from "drawnui-react/core";
import { FeedCell, type FeedItem } from "../../samples/demo/pages/FeedCell";

const WORDS = "drawn ui renders every pixel itself skia canvas recycled cells measure visible estimates the rest and refines in idle time uneven rows news feed social timeline product catalog".split(" ");
const COLORS = ["#0D6EFD", "#6610F2", "#D63384", "#FD7E14", "#20C997", "#0DCAF0", "#FFC107"];
function makeItem(id: number): FeedItem {
  let seed = (id + 100_000) * 2654435761 >>> 0;
  const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
  const words = 4 + Math.floor(rnd() * 56);
  const body = Array.from({ length: words }, () => WORDS[Math.floor(rnd() * WORDS.length)]).join(" ");
  return { Id: id, Title: `Post ${id}`, Body: body[0].toUpperCase() + body.slice(1) + ".", Color: COLORS[id % COLORS.length] };
}

let binds = 0;
class CountingCell extends FeedCell {
  protected override SetContent(ctx: unknown): void { binds++; super.SetContent(ctx); }
}

export function Mount(): void {
  const host = document.createElement("div");
  host.style.cssText = "position:fixed;left:0;top:0;width:360px;height:658px;z-index:10000;background:#111";
  document.body.appendChild(host);
  const items = Array.from({ length: 10_000 }, (_, i) => makeItem(i + 1));
  const st: { Canvas?: CanvasView; Scroll?: ScrollCtrl; List?: LayoutCtrl } = {};
  const api = {
    st,
    /** Scrolls 20,000 pt in 5 s from code, one offset per frame, and measures the run. */
    Run: (noAhead = false) => new Promise((resolve) => {
      const scroll = st.Scroll!, canvas = st.Canvas!, list = st.List!;
      // A/B: no measuring ahead during the run (the idle-time background measuring switched off)
      if (noAhead) (list as unknown as { MvScheduleBackground(): void }).MvScheduleBackground = () => {};
      const measuredBefore = (list as unknown as { mvMeasured: number }).mvMeasured;
      binds = 0;
      const gaps: number[] = [], work: number[] = [];
      let start = 0, last = 0;
      const tick = (t: number) => {
        if (!start) { start = t; last = t; }
        else { gaps.push(t - last); last = t; work.push(canvas.FrameTime); }
        const k = Math.min(1, (t - start) / 5000);
        scroll.ViewportOffsetY = -20_000 * k;
        if (k < 1) requestAnimationFrame(tick);
        else setTimeout(() => {
          const sorted = (a: number[]) => [...a].sort((x, y) => x - y), q = (a: number[], p: number) => sorted(a)[Math.min(a.length - 1, Math.floor(a.length * p))];
          const med = q(gaps, 0.5);
          resolve({
            frames: gaps.length, median: +med.toFixed(1), p99: +q(gaps, 0.99).toFixed(1), max: +Math.max(...gaps).toFixed(1),
            late: gaps.filter((g) => g > med * 1.5).length, cpuP50: +q(work, 0.5).toFixed(2), cpuP99: +q(work, 0.99).toFixed(2),
            rowBinds: binds, measuredBefore, measuredAfter: (list as unknown as { mvMeasured: number }).mvMeasured,
          });
        }, 100);
      };
      requestAnimationFrame(tick);
    }),
  };
  (window as unknown as { __ma: typeof api }).__ma = api;
  createRoot(host).render(
    <Canvas ref={(v: CanvasView | null) => { st.Canvas = v ?? undefined; }} BackgroundColor="#111111" RenderingMode="Accelerated" style={{ width: "360px", height: "658px" }}>
      <SkiaScroll ref={(v: ScrollCtrl | null) => { st.Scroll = v ?? undefined; }} Orientation="Vertical" HorizontalOptions="Fill" VerticalOptions="Fill">
        <SkiaStack ref={(v: LayoutCtrl | null) => { st.List = v ?? undefined; }} ItemsSource={items} ItemTemplate={() => new CountingCell()}
          RecyclingTemplate="Enabled" MeasureItemsStrategy="MeasureVisible" Spacing={8} Padding={new Thickness(16, 8)} />
      </SkiaScroll>
    </Canvas>,
  );
}
