// The page of `npm run browser:a11y-state` (dev/check-a11y-state-browser.mjs).
import { createRoot } from "react-dom/client";
import { useState } from "react";
import { Canvas, Super, SkiaStack, SkiaRow, SkiaLabel, SkiaCheckbox, SkiaSwitch } from "../../src/react/index";
await Super.UseDrawnUi().ConfigureFonts((f) => f.AddFont("/samples/public/fonts/OpenSans-Regular.ttf", "FontText")).BuildAsync();
function Row() {
  const [on, set] = useState(true);
  return <SkiaRow Spacing={10} WidthRequest={248} HeightRequest={32} Tapped={() => set((v) => !v)}>
    <SkiaCheckbox AccessibilityLabel="Row" IsToggled={on} Toggled={(_: unknown, v: boolean) => set(v)} /><SkiaLabel Text="Row word" FontSize={17} /></SkiaRow>;
}
createRoot(document.getElementById("root")!).render(<Canvas RenderingMode="Default" Gestures="Enabled" style={{ height: "100%" }}><SkiaStack Spacing={10} HorizontalOptions="Fill">
  <Row />
  <SkiaCheckbox AccessibilityLabel="Transparent on" IsToggled InputTransparent />
  <SkiaCheckbox AccessibilityLabel="Transparent off" InputTransparent />
  <SkiaSwitch AccessibilityLabel="Switch without input" IsToggled RespondsToGestures={false} />
  <SkiaLabel Text="Tab" AccessibilityRole="tab" AccessibilityLabel="Chosen tab" AccessibilityIsPressed AccessibilityCanInteract />
  <SkiaLabel Text="Item" AccessibilityRole="menuitemcheckbox" AccessibilityLabel="Menu check" AccessibilityIsPressed AccessibilityCanInteract />
</SkiaStack></Canvas>);
