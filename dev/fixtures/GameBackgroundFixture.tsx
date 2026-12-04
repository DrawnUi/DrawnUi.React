// A page for dev/check-game-background.mjs, mounted over the demo through the dev server: two DrawnGame loops on one
// canvas, one with AllowInBackground "Loop", one "None", plus an animator that sleeps 250 ms between ticks (as a GIF).
// Each game counts its GameLoop calls and keeps its deltas; the canvas counts the frames it draws.
// Hide() makes the page look like a background tab (visibilityState "hidden", visibilitychange, requestAnimationFrame
// callbacks held); Show() lets the frames run again. Exposes window.__gb.
import { createRoot } from "react-dom/client";
import { Canvas, SkiaLayer } from "drawnui-react";
import { ActionOnTickAnimator, DrawnGame, SkiaShape, type Canvas as CanvasView, type SkiaLayer as LayerCtrl } from "drawnui-react/core";

class CountingGame extends DrawnGame {
  Calls = 0;
  Deltas: number[] = [];
  override GameLoop(deltaSeconds: number): void { this.Calls++; this.Deltas.push(deltaSeconds); }
}

export function Mount(): void {
  const host = document.createElement("div");
  host.style.cssText = "position:fixed;left:0;top:0;width:200px;height:200px;z-index:10000;background:#111";
  document.body.appendChild(host);
  const loop = new CountingGame(); loop.AllowInBackground = "Loop"; loop.WidthRequest = 50; loop.HeightRequest = 50;
  const none = new CountingGame(); none.WidthRequest = 50; none.HeightRequest = 50;
  const gb = { Loop: loop, None: none, Sleeper: 0, Frames: 0, Hide: () => {}, Show: () => {} };
  (window as unknown as { __gb: typeof gb }).__gb = gb;
  const raf = window.requestAnimationFrame.bind(window);
  let held: FrameRequestCallback[] | undefined;
  gb.Hide = () => {
    held = [];
    Object.defineProperty(document, "hidden", { configurable: true, get: () => true });
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "hidden" });
    let id = 1_000_000;
    window.requestAnimationFrame = (cb) => { held!.push(cb); return ++id; };
    document.dispatchEvent(new Event("visibilitychange"));
  };
  gb.Show = () => {
    delete (document as unknown as { hidden?: boolean }).hidden;
    delete (document as unknown as { visibilityState?: string }).visibilityState;
    window.requestAnimationFrame = raf;
    document.dispatchEvent(new Event("visibilitychange"));
    const run = held ?? []; held = undefined;
    for (const cb of run) raf(cb);
  };
  let canvas: CanvasView | undefined;
  const mount = (field: LayerCtrl | null) => {
    if (!field || !canvas) return;
    field.AddSubView(loop); field.AddSubView(none);
    const dot = new SkiaShape(); dot.WidthRequest = 10; dot.HeightRequest = 10; dot.BackgroundColor = "#3D7BD9"; field.AddSubView(dot);
    setTimeout(() => {
      loop.StartLoop(); none.StartLoop();
      const a = new ActionOnTickAnimator(dot, (t) => { gb.Sleeper++; a.SleepUntilNanos = t + 250_000_000; dot.UpdateDraw(); });
      a.Start();
    }, 300);
  };
  createRoot(host).render(
    <Canvas ref={(v: CanvasView | null) => {
      canvas = v ?? undefined;
      if (v) { const draw = (v as unknown as { Draw: (c: unknown) => void }).Draw.bind(v); (v as unknown as { Draw: (c: unknown) => void }).Draw = (c) => { gb.Frames++; draw(c); }; }
    }} BackgroundColor="#111111" style={{ width: "200px", height: "200px" }}>
      <SkiaLayer HorizontalOptions="Fill" VerticalOptions="Fill" ref={(f: LayerCtrl | null) => setTimeout(() => mount(f), 100)} />
    </Canvas>,
  );
}
