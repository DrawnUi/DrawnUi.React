// A page for dev/check-hidden-tab.mjs, mounted over the demo through the dev server: a canvas with one shape and an
// animator that sleeps 250 ms between ticks (as a GIF between two frames), counting its ticks and the frames drawn.
// Hide() makes the page look like a background tab: document.hidden is true and requestAnimationFrame callbacks are held
// (a hidden tab runs none); Show() lets them run again. Exposes window.__ht = { Ticks, Frames, Hide, Show }.
import { createRoot } from "react-dom/client";
import { Canvas, SkiaShape } from "drawnui-react";
import { ActionOnTickAnimator, type Canvas as CanvasView, type SkiaShape as ShapeCtrl } from "drawnui-react/core";

export function Mount(): void {
  const host = document.createElement("div");
  host.style.cssText = "position:fixed;left:0;top:0;width:200px;height:200px;z-index:10000;background:#111";
  document.body.appendChild(host);
  const ht = { Ticks: 0, Frames: 0, Hide: () => {}, Show: () => {} };
  (window as unknown as { __ht: typeof ht }).__ht = ht;
  // a background tab: hidden, no animation frames (held until it shows)
  const raf = window.requestAnimationFrame.bind(window);
  let held: FrameRequestCallback[] | undefined;
  ht.Hide = () => {
    held = [];
    Object.defineProperty(document, "hidden", { configurable: true, get: () => true });
    let id = 1_000_000;
    window.requestAnimationFrame = (cb) => { held!.push(cb); return ++id; }; // a real id: one pending frame, as a browser
  };
  ht.Show = () => {
    delete (document as unknown as { hidden?: boolean }).hidden;
    window.requestAnimationFrame = raf;
    const run = held ?? []; held = undefined;
    for (const cb of run) raf(cb);
  };
  let canvas: CanvasView | undefined;
  const start = (shape: ShapeCtrl | null) => {
    if (!shape || !canvas) return;
    const a = new ActionOnTickAnimator(shape, (t) => { ht.Ticks++; a.SleepUntilNanos = t + 250_000_000; shape.UpdateDraw(); });
    a.Start();
  };
  createRoot(host).render(
    <Canvas ref={(v: CanvasView | null) => {
      canvas = v ?? undefined;
      if (v) { const draw = (v as unknown as { Draw: (c: unknown) => void }).Draw.bind(v); (v as unknown as { Draw: (c: unknown) => void }).Draw = (c) => { ht.Frames++; draw(c); }; }
    }} BackgroundColor="#111111" style={{ width: "200px", height: "200px" }}>
      <SkiaShape WidthRequest={60} HeightRequest={60} BackgroundColor="#3D7BD9" ref={(s: ShapeCtrl | null) => setTimeout(() => start(s), 300)} />
    </Canvas>,
  );
}
