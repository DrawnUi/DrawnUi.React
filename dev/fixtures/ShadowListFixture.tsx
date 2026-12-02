// A page for shadow A/B runs, mounted over the demo through the dev server: 80 card rows (a rounded SkiaShape with a
// 12 pt drop shadow, a title and a line of text, the shapes' default Operations cache) in a 360 x 658 canvas.
// Run() scrolls it from code 8,000 pt in 5 s (the offset set once per frame) and returns the frame gaps and the work per
// frame (Canvas.FrameTime).
import { createRoot } from "react-dom/client";
import { Canvas, SkiaLabel, SkiaScroll, SkiaShape, SkiaStack, Thickness } from "drawnui-react";
import type { Canvas as CanvasView, SkiaScroll as ScrollCtrl } from "drawnui-react/core";

const SHADOWS = [{ X: 0, Y: 4, Blur: 12, Color: "#000000", Opacity: 0.35 }];

export function Mount(): void {
  const host = document.createElement("div");
  host.style.cssText = "position:fixed;left:0;top:0;width:360px;height:658px;z-index:10000;background:#EEE";
  document.body.appendChild(host);
  const st: { Canvas?: CanvasView; Scroll?: ScrollCtrl } = {};
  const api = {
    Run: () => new Promise((resolve) => {
      const scroll = st.Scroll!, canvas = st.Canvas!;
      const gaps: number[] = [], work: number[] = [];
      let start = 0, last = 0;
      const tick = (t: number) => {
        if (!start) { start = t; last = t; } else { gaps.push(t - last); last = t; work.push(canvas.FrameTime); }
        const k = Math.min(1, (t - start) / 5000);
        scroll.ViewportOffsetY = -8000 * k;
        if (k < 1) requestAnimationFrame(tick);
        else {
          const q = (a: number[], p: number) => [...a].sort((x, y) => x - y)[Math.min(a.length - 1, Math.floor(a.length * p))];
          const med = q(gaps, 0.5);
          resolve({ frames: gaps.length, median: +med.toFixed(1), p99: +q(gaps, 0.99).toFixed(1), max: +Math.max(...gaps).toFixed(1),
            late: gaps.filter((g) => g > med * 1.5).length, cpuP50: +q(work, 0.5).toFixed(2), cpuP99: +q(work, 0.99).toFixed(2) });
        }
      };
      requestAnimationFrame(tick);
    }),
  };
  (window as unknown as { __sh: typeof api }).__sh = api;
  createRoot(host).render(
    <Canvas ref={(v: CanvasView | null) => { st.Canvas = v ?? undefined; }} BackgroundColor="#EEEEEE" RenderingMode="Accelerated" style={{ width: "360px", height: "658px" }}>
      <SkiaScroll ref={(v: ScrollCtrl | null) => { st.Scroll = v ?? undefined; }} Orientation="Vertical" HorizontalOptions="Fill" VerticalOptions="Fill">
        <SkiaStack Spacing={14} Padding={new Thickness(16, 12)}>
          {Array.from({ length: 80 }, (_, i) => (
            <SkiaShape key={i} CornerRadius={14} BackgroundColor="#FFFFFF" HorizontalOptions="Fill" Padding={new Thickness(16, 12)} Shadows={SHADOWS}>
              <SkiaStack Spacing={4}>
                <SkiaLabel Text={`Card ${i + 1}`} FontSize={16} TextColor="#222222" />
                <SkiaLabel Text="A rounded card with a soft drop shadow, the most common row in an app." FontSize={13} TextColor="#666666" />
              </SkiaStack>
            </SkiaShape>
          ))}
        </SkiaStack>
      </SkiaScroll>
    </Canvas>,
  );
}
