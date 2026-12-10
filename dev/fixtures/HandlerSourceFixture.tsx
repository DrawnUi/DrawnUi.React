// A page for dev/check-handler-source.mjs (DrawnUi.Rust da6a7c3 "a source set from an image handler shows in the same
// frame"), mounted over the demo through the dev server. Two cases, each on its own canvas row:
// - preload: SkiaImageManager.PreloadImage(url) resolves, its handler sets a visible SkiaImage's Source to that url;
// - success: an image's Success handler sets another visible SkiaImage's Source to the url it just loaded.
// Every drawn frame reads back the pixel at the centre of each target; `window.__handlerSource` keeps, per case, the frame
// count when its Source was set and the frames drawn after it with the image missing; frames are drawn continuously.
import { createRoot } from "react-dom/client";
import { Canvas, SkiaImage, SkiaLayout, Super } from "drawnui-react";
import { SkiaImageManager, type Canvas as DrawnCanvas, type SkiaImage as ImageCtrl } from "drawnui-react/core";

type Case = { setAt: number; firstShown: number; blankAfterSet: number };

export function Mount(preloadUrl: string, successUrl: string): void {
  const host = document.createElement("div");
  host.style.cssText = "position:fixed;left:0;top:0;width:400px;height:240px;z-index:10000;background:#000";
  document.body.appendChild(host);
  const state = { frames: 0, preload: { setAt: -1, firstShown: -1, blankAfterSet: 0 } as Case, success: { setAt: -1, firstShown: -1, blankAfterSet: 0 } as Case };
  (window as unknown as { __handlerSource: typeof state }).__handlerSource = state;
  let preloadTarget: ImageCtrl | null = null, successTarget: ImageCtrl | null = null;
  const probe = (c: DrawnCanvas, target: ImageCtrl | null, k: Case) => {
    if (!target || k.setAt < 0 || k.firstShown >= 0) return;
    const r = target.DrawingRect, surface = c.SurfaceInternal, CK = Super.CK;
    if (!surface) return;
    const px = surface.getCanvas().readPixels(Math.round(r.Left + r.Width / 2), Math.round(r.Top + r.Height / 2), { width: 1, height: 1, colorType: CK.ColorType.RGBA_8888, alphaType: CK.AlphaType.Unpremul, colorSpace: CK.ColorSpace.SRGB }) as Uint8Array;
    if (px && px[0] + px[1] + px[2] > 0) k.firstShown = state.frames; else k.blankAfterSet++;
  };
  const drawn = (c: DrawnCanvas) => {
    state.frames++;
    probe(c, preloadTarget, state.preload);
    probe(c, successTarget, state.success);
    // frames keep coming (as under an animation), so a frame drawn before the picture is there would be seen
    if (state.frames < 240) c.Update();
  };
  createRoot(host).render(
    <Canvas BackgroundColor="#000000" WasDrawn={drawn} style={{ width: "400px", height: "240px" }}>
      <SkiaLayout Type="Column" Spacing={10} Padding={10}>
        <SkiaImage ref={(v: ImageCtrl | null) => { preloadTarget = v; }} WidthRequest={160} HeightRequest={100} Aspect="Fill" />
        <SkiaLayout Type="Row" Spacing={10}>
          <SkiaImage WidthRequest={80} HeightRequest={100} Aspect="Fill" Source={successUrl}
            Success={(_s: ImageCtrl, src: string) => { if (successTarget) { successTarget.Source = src; state.success.setAt = state.frames; } }} />
          <SkiaImage ref={(v: ImageCtrl | null) => { successTarget = v; }} WidthRequest={160} HeightRequest={100} Aspect="Fill" />
        </SkiaLayout>
      </SkiaLayout>
    </Canvas>,
  );
  // after the first frames: the preload, whose handler sets the visible image's Source
  setTimeout(() => {
    void SkiaImageManager.Instance.PreloadImage(preloadUrl).then(() => {
      if (preloadTarget) { preloadTarget.Source = preloadUrl; state.preload.setAt = state.frames; }
    });
  }, 500);
}
