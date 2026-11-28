// A page for dev/check-scrollbar-thumb.mjs, mounted over the demo through the dev server: a scroll with a custom
// SkiaScrollBar given as a JSX child (Tag="ScrollBar"), the setup apps use. Exposes the scroll as window.__sb.
import { createRoot } from "react-dom/client";
import { Canvas, SkiaScroll, SkiaScrollBar, SkiaShape, SkiaStack } from "drawnui-react";
import type { SkiaScroll as Scroll } from "drawnui-react/core";

export function Mount(): void {
  const host = document.createElement("div");
  host.style.cssText = "position:fixed;left:0;top:0;width:400px;height:500px;z-index:10000;background:#111";
  document.body.appendChild(host);
  createRoot(host).render(
    <Canvas RenderingMode="Accelerated" Gestures="Lock" BackgroundColor="#111111" style={{ width: "400px", height: "500px" }}>
      <SkiaScroll ref={(v: Scroll | null) => { (window as unknown as { __sb?: Scroll }).__sb = v ?? undefined; }} HorizontalOptions="Fill" VerticalOptions="Fill">
        <SkiaScrollBar Tag="ScrollBar" ThumbColor="#0D6EFD" TrackColor="#14FFFFFF" Thickness={8} EdgeMargin={3} IsDraggable={true} />
        <SkiaStack Spacing={8}>
          {Array.from({ length: 40 }, (_, i) => <SkiaShape key={i} HeightRequest={60} HorizontalOptions="Fill" BackgroundColor={i % 2 ? "#333355" : "#335533"} />)}
        </SkiaStack>
      </SkiaScroll>
    </Canvas>,
  );
}
