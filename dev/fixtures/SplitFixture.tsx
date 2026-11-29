// A page for dev/check-split-rounding.mjs, mounted over the demo through the dev server: a split Column and a split Wrap
// (`split` columns, spacing `spacing`) in a canvas `width` CSS pixels wide, 7 cells each with an accessibility label so
// their drawn rects show in the overlay ("Column 0".."Wrap 6").
import { createRoot } from "react-dom/client";
import { Aria, Canvas, SkiaLayout, SkiaShape, SkiaStack } from "drawnui-react";

export function Mount(width: number, split: number, spacing: number): void {
  const host = document.createElement("div");
  host.style.cssText = `position:fixed;left:0;top:0;width:${width}px;height:400px;z-index:10000;background:#111`;
  document.body.appendChild(host);
  const cells = (name: string) => [...Array(7).keys()].map((i) => (
    <SkiaShape key={i} HorizontalOptions="Fill" HeightRequest={30} BackgroundColor="#483D8B" AccessibilityRole={Aria.RoleButton} AccessibilityLabel={`${name} ${i}`} Tapped={() => {}} />
  ));
  createRoot(host).render(
    <Canvas BackgroundColor="#111111" style={{ width: `${width}px`, height: "400px" }}>
      <SkiaStack Spacing={20} HorizontalOptions="Fill">
        <SkiaLayout Type="Column" Split={split} Spacing={spacing} HorizontalOptions="Fill">{cells("Column")}</SkiaLayout>
        <SkiaLayout Type="Wrap" Split={split} Spacing={spacing} HorizontalOptions="Fill">{cells("Wrap")}</SkiaLayout>
      </SkiaStack>
    </Canvas>,
  );
}
