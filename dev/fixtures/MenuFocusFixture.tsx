// A page for dev/check-menu-focus.mjs, mounted over the demo through the dev server: a menu bar with one title ("File")
// opening a popup menu whose items move the keyboard focus from app code: "Find" focuses a text field (IsFocused), "Go"
// hands the keyboard to a button (SetAccessibilityFocus). Exposes window.__mf = { Canvas, Editor, Target, Title }.
import { createRoot } from "react-dom/client";
import { Aria, Canvas, OpenPopupWindow, SkiaEditor, SkiaLabel, SkiaRow, SkiaShape, SkiaStack, Thickness } from "drawnui-react";
import type { Canvas as CanvasView, PopupId, SkiaEditor as Editor, SkiaShape as Shape } from "drawnui-react/core";

export function Mount(): void {
  const host = document.createElement("div");
  host.style.cssText = "position:fixed;left:0;top:0;width:500px;height:400px;z-index:10000;background:#111";
  document.body.appendChild(host);
  const mf: { Canvas?: CanvasView; Editor?: Editor; Target?: Shape; Title?: Shape; TargetTaps: number; Popup?: PopupId } = { TargetTaps: 0 };
  (window as unknown as { __mf: typeof mf }).__mf = mf;
  const item = (text: string, run: () => void) => (
    <SkiaShape CornerRadius={6} HorizontalOptions="Fill" Padding={new Thickness(10, 6)} AccessibilityRole={Aria.RoleMenuItem} AccessibilityLabel={text}
      Tapped={() => { const c = mf.Canvas!; if (mf.Popup) c.ClosePopupWindow(mf.Popup); run(); }}>
      <SkiaLabel Text={text} FontSize={14} TextColor="#FFFFFF" AccessibilityRole={Aria.RolePresentation} />
    </SkiaShape>
  );
  createRoot(host).render(
    <Canvas ref={(v: CanvasView | null) => { mf.Canvas = v ?? undefined; }} BackgroundColor="#111111" Gestures="Lock" style={{ width: "500px", height: "400px" }}>
      <SkiaStack Padding={new Thickness(20)} Spacing={20}>
        <SkiaRow Spacing={2} AccessibilityRole={Aria.RoleMenuBar} AccessibilityLabel="Menu bar">
          <SkiaShape ref={(v: Shape | null) => { mf.Title = v ?? undefined; }} CornerRadius={6} Padding={new Thickness(12, 6)} BackgroundColor="#333344"
            AccessibilityRole={Aria.RoleMenuItem} AccessibilityLabel="File"
            Tapped={(me) => {
              const c = me.Superview!;
              mf.Popup = OpenPopupWindow(c, (
                <SkiaShape CornerRadius={8} BackgroundColor="#22222E" WidthRequest={180} Padding={new Thickness(4)} AccessibilityRole={Aria.RoleMenu} AccessibilityLabel="File">
                  <SkiaStack Spacing={0}>
                    {item("Find", () => { mf.Editor!.IsFocused = true; })}
                    {item("Go", () => { mf.Canvas!.SetAccessibilityFocus(mf.Target); })}
                  </SkiaStack>
                </SkiaShape>
              ), me);
            }}>
            <SkiaLabel Text="File" FontSize={14} TextColor="#FFFFFF" AccessibilityRole={Aria.RolePresentation} />
          </SkiaShape>
        </SkiaRow>
        <SkiaEditor ref={(v: Editor | null) => { mf.Editor = v ?? undefined; }} WidthRequest={300} HeightRequest={40} MaxLines={1} Text="" BackgroundColor="#222222" TextColor="#FFFFFF" AccessibilityLabel="Search" />
        <SkiaShape ref={(v: Shape | null) => { mf.Target = v ?? undefined; }} WidthRequest={140} HeightRequest={40} CornerRadius={6} BackgroundColor="#335533"
          AccessibilityRole={Aria.RoleButton} AccessibilityLabel="Target" Tapped={() => { mf.TargetTaps++; }}>
          <SkiaLabel Text="Target" FontSize={14} TextColor="#FFFFFF" HorizontalOptions="Center" VerticalOptions="Center" AccessibilityRole={Aria.RolePresentation} />
        </SkiaShape>
      </SkiaStack>
    </Canvas>,
  );
}
