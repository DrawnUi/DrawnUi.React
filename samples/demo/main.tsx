import { StrictMode, useState } from "react";
import { createRoot } from "react-dom/client";
import { Canvas, Super } from "drawnui-react";
import { type Canvas as CanvasView, SkiaImageManager } from "drawnui-react/core";
import { handleContextMenu } from "./pages/DemoContextMenu";
import { AppContent, Startup } from "./app";

// assets live next to index.html: a pre-rendered screen page (/react-pong-game/) resolves them from the app's root
const stamp = Super.ResolveAssetUrl;
Super.ResolveAssetUrl = (s) => /^([a-z]+:|\/)/i.test(s) ? stamp(s) : import.meta.env.BASE_URL + stamp(s);

// the shell moves to a screen's clean address (/react-pong-game/): the icon keeps the address it was loaded from
for (const icon of document.querySelectorAll<HTMLLinkElement>("link[rel~=icon]")) icon.href = icon.href;

await Startup();

function App() {
  const [view, setView] = useState<CanvasView | null>(null);
  return (
    <Canvas ref={setView} BackgroundColor="#212529" RenderingMode="Accelerated" Gestures="Enabled" style={{ height: "100%" }} ContextMenu={(_, e) => handleContextMenu(e)}>
      <AppContent view={view} />
    </Canvas>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);

// The Images page photo (also the Shell backdrop and the Scroll header), warmed once the first screen is up so the
// first visit to Images shows it at once instead of black tiles.
const preloadPhoto = () => void SkiaImageManager.Instance.PreloadImages(["images/baboon.jpg"], "Low");
if ("requestIdleCallback" in window) requestIdleCallback(preloadPhoto); else setTimeout(preloadPhoto, 1000);
