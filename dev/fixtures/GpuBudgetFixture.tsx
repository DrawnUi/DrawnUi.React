// A page for dev/check-gpu-budget.mjs, mounted over the demo through the dev server: an accelerated canvas whose
// GrDirectContext budget calls land in `window.__budget` (asked, then read back from Skia); `Resize` changes its size.
import { createRoot } from "react-dom/client";
import { Canvas, SkiaLabel, Super } from "drawnui-react";

type Ctx = { setResourceCacheLimitBytes(b: number): void; getResourceCacheLimitBytes(): void; _getResourceCacheLimitBytes(): number };
let host: HTMLDivElement;

export function Mount(): void {
  const w = window as unknown as { __budget: { asked: number; set: number }[] };
  w.__budget = [];
  const proto = (Super.CK as unknown as { GrDirectContext: { prototype: Ctx } }).GrDirectContext.prototype;
  const set = proto.setResourceCacheLimitBytes;
  proto.setResourceCacheLimitBytes = function (this: Ctx, b: number) {
    set.call(this, b);
    this.getResourceCacheLimitBytes(); // makes the context current (CanvasKit 0.42's getter returns nothing)
    w.__budget.push({ asked: b, set: this._getResourceCacheLimitBytes() });
  };
  host = document.createElement("div");
  host.style.cssText = "position:fixed;left:0;top:0;width:400px;height:300px;z-index:10000;background:#000";
  document.body.appendChild(host);
  createRoot(host).render(
    <Canvas BackgroundColor="#000000" style={{ width: "100%", height: "100%" }}>
      <SkiaLabel Text="GPU budget" TextColor="#FFFFFF" Margin={20} />
    </Canvas>,
  );
}

export function Resize(width: number, height: number, bytes: number): void {
  Super.GpuResourceCacheBytes = bytes;
  host.style.width = `${width}px`; host.style.height = `${height}px`;
}
