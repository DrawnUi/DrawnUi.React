// A page for dev/check-swipe-tap.mjs, mounted over the demo through the dev server: a vertical list of 200 rows 60 tall
// in a 400 x 600 canvas; each row counts its taps. Exposes window.__st = { Taps: number[], Scroll }.
import { createRoot } from "react-dom/client";
import { Canvas, SkiaScroll, SkiaShape, SkiaStack } from "drawnui-react";
import type { SkiaScroll as ScrollCtrl } from "drawnui-react/core";

export function Mount(): void {
  const host = document.createElement("div");
  host.style.cssText = "position:fixed;left:0;top:0;width:400px;height:600px;z-index:10000;background:#111;touch-action:none";
  document.body.appendChild(host);
  const st: { Taps: number[]; Scroll?: ScrollCtrl } = { Taps: [] };
  (window as unknown as { __st: typeof st }).__st = st;
  createRoot(host).render(
    <Canvas BackgroundColor="#111111" Gestures="Lock" style={{ width: "400px", height: "600px" }}>
      <SkiaScroll ref={(v: ScrollCtrl | null) => { st.Scroll = v ?? undefined; }} Orientation="Vertical" HorizontalOptions="Fill" VerticalOptions="Fill">
        <SkiaStack Spacing={0} HorizontalOptions="Fill">
          {[...Array(200).keys()].map((i) => (
            <SkiaShape key={i} HorizontalOptions="Fill" HeightRequest={60} BackgroundColor={i % 2 ? "#333333" : "#555555"} Tapped={() => { st.Taps.push(i); }} />
          ))}
        </SkiaStack>
      </SkiaScroll>
    </Canvas>,
  );
}
