// A page for dev/check-fullscreen.mjs, mounted over the demo through the dev server: a drawn button whose tap toggles
// Super.SetFullscreen; every FullscreenChanged lands in `window.__fullscreen.events`.
import { createRoot } from "react-dom/client";
import { Canvas, SkiaButton, Super } from "drawnui-react";

export function Mount(): void {
  const host = document.createElement("div");
  host.style.cssText = "position:fixed;left:0;top:0;width:300px;height:120px;z-index:10000;background:#000";
  document.body.appendChild(host);
  const w = window as unknown as { __fullscreen: { events: boolean[]; warnings: number } };
  w.__fullscreen = { events: [], warnings: 0 };
  const warn = console.warn;
  console.warn = (...a: unknown[]) => { if (String(a[0]).includes("fullscreen")) w.__fullscreen.warnings++; warn(...a); };
  Super.OnFullscreenChanged((on) => w.__fullscreen.events.push(on));
  createRoot(host).render(
    <Canvas BackgroundColor="#000000" Gestures="Lock" style={{ width: "300px", height: "120px" }}>
      <SkiaButton Text="Fullscreen" WidthRequest={200} HeightRequest={60} Margin={20} Tapped={() => Super.SetFullscreen(!Super.IsFullscreen)} />
    </Canvas>,
  );
}

/** A request made later, after the user activation of the call has expired (refused by the browser). */
export function RequestWithoutInput(afterMs: number): void { setTimeout(() => Super.SetFullscreen(true), afterMs); }
