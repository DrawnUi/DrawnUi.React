// A page for dev/check-bucketed-cache.mjs, mounted over the demo through the dev server: cards of uneven heights with
// Image caches on an accelerated canvas, straight and turned, drawn with caches on rounded-up surfaces (`bucketed`) or
// on exact-size ones, at the top left of the page. Every drawn frame reads its pixels back from the surface into
// `window.__bucketPixels[bucketed]` (a screenshot of a WebGL canvas can come out blank in headless WebKit).
import { createRoot } from "react-dom/client";
import { Canvas, SkiaLabel, SkiaLayout, SkiaShape, Super } from "drawnui-react";
import { CachedObject, type Canvas as DrawnCanvas } from "drawnui-react/core";

const exact = CachedObject.Bucket;
let root: ReturnType<typeof createRoot> | undefined;

export function Mount(bucketed: boolean): void {
  CachedObject.Bucket = bucketed ? exact : (n: number) => n;
  if (!root) {
    const host = document.createElement("div");
    host.style.cssText = "position:fixed;left:0;top:0;width:400px;height:420px;z-index:10000;background:#000";
    document.body.appendChild(host);
    root = createRoot(host);
  }
  const card = (h: number, rotation: number) => (
    <SkiaShape key={`${bucketed}-${h}-${rotation}`} UseCache="Image" HeightRequest={h} WidthRequest={120 + h % 40} CornerRadius={9} Rotation={rotation}
      BackgroundColor={`#${(h * 5 % 256).toString(16).padStart(2, "0")}6090`} StrokeColor="#FFE0A0" StrokeWidth={2}>
      <SkiaLabel Text={`Row ${h}`} TextColor="#FFFFFF" FontSize={14} Margin={6} />
    </SkiaShape>
  );
  const store = ((window as unknown as { __bucketPixels: Record<string, Uint8Array> }).__bucketPixels ??= {});
  const read = (sender: DrawnCanvas) => {
    const surface = sender.SurfaceInternal, CK = Super.CK;
    if (!surface) return;
    const px = surface.getCanvas().readPixels(0, 0, { width: surface.width(), height: surface.height(), colorType: CK.ColorType.RGBA_8888, alphaType: CK.AlphaType.Unpremul, colorSpace: CK.ColorSpace.SRGB });
    if (px) store[String(bucketed)] = px as Uint8Array;
  };
  root.render(
    <Canvas key={String(bucketed)} RenderingMode="Accelerated" BackgroundColor="#000000" WasDrawn={read} style={{ width: "400px", height: "420px" }}>
      <SkiaLayout Type="Row" Spacing={20} Padding={10}>
        <SkiaLayout Type="Column" Spacing={6}>{[37, 61, 90, 133].map((h) => card(h, 0))}</SkiaLayout>
        <SkiaLayout Type="Column" Spacing={30} Padding={20}>{[37, 61, 90].map((h) => card(h, 17))}</SkiaLayout>
      </SkiaLayout>
    </Canvas>,
  );
}
