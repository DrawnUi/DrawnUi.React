// The Hello app itself: startup (fonts, styles) and what goes inside its <Canvas>. main.tsx shows it in the browser,
// prerender.tsx draws it headless for the SEO Pre-render (drawnui-react/prerender).
import { type ReactElement, useRef } from "react";
import { type PageMeta, type ShellNavigation, SkiaLabelFps, SkiaLayer, SkiaShell, Super } from "drawnui-react";
import { type Canvas as CanvasView, Thickness, TooltipStyle } from "drawnui-react/core";
import { CanvasViewContext } from "./pages/canvasView";
import { RootPage } from "./pages/RootPage";
import { MenusPage } from "./pages/MenusPage";
import { AppMenuBar, AppMenuEvents } from "./pages/AppMenuBar";
import { DemoContextMenu } from "./pages/DemoContextMenu";
import { SAMPLES } from "./pages/catalog";
import { ImagesPage } from "./pages/ImagesPage";
import { SvgPage } from "./pages/SvgPage";
import { CellsPage } from "./pages/CellsPage";
import { ShapesPage } from "./pages/ShapesPage";
import { TextPage } from "./pages/TextPage";
import { LayoutsPage } from "./pages/LayoutsPage";
import { AccessibilityPage } from "./pages/AccessibilityPage";
import { TransformsPage } from "./pages/TransformsPage";
import { UnevenCellsPage } from "./pages/UnevenCellsPage";
import { LooksPage } from "./pages/LooksPage";
import { SnappingPage } from "./pages/SnappingPage";
import { AnimationsPage } from "./pages/AnimationsPage";
import { ShellPage } from "./pages/ShellPage";
import { EditorPage } from "./pages/EditorPage";
import { KeyboardPage } from "./pages/KeyboardPage";
import { SpritesPage } from "./pages/SpritesPage";
import { ShadersPage } from "./pages/ShadersPage";
import { ScrollPage } from "./pages/ScrollPage";
import { ReorderPage } from "./pages/ReorderPage";
import { PongPage } from "./pages/PongPage";
import { Aria } from "drawnui-react";
import { SkiaButton as SkiaButtonCtrl, SkiaLabel as SkiaLabelCtrl } from "drawnui-react/core";

/** Same startup shape as DrawnUi.Net / OpenTK: Super.UseDrawnUi().ConfigureFonts(...).BuildAsync(). */
export async function Startup(): Promise<void> {
  await Super.UseDrawnUi()
    .ConfigureFonts((fonts) => fonts
      .AddFont("fonts/OpenSans-Regular.ttf", "FontText")
      .AddFont("fonts/OpenSans-Semibold.ttf", "FontText", 600) // FontAttributes="Bold" / FontWeight={600} pick this face
      .AddFont("fonts/OpenSans-Semibold.ttf", "FontTextBold")
      .AddFont("fonts/Orbitron-Regular.ttf", "FontGame") // Pong score and messages, as in the .NET Pong samples
      .AddSymbols() // FontSymbols / FontSymbols2 (arrows, math, misc) shipped subsets, like DrawnUi.Blazor
      .AddEmojis() // FontEmoji (Noto Color Emoji subset: faces, hands, skin tones, the demo emoji)
      .AddFont("fonts/NotoSansArabic-Subset.ttf", "FontArabic")) // Text page right-to-left card (Noto Sans Arabic subset)
    // Same style the .NET Blazor sandbox and the Fiddle register: every label defaults to the app font. Without it a
    // control that leaves FontFamily empty draws in the Skia built-in face, on this engine as on .NET.
    .ConfigureStyles((styles) => styles
      .AddStyle({ TargetType: SkiaLabelCtrl, ApplyToDerivedTypes: true, Setters: { FontFamily: "FontText" } })
      // a button pushes its own FontFamily onto its caption, so the label style above never reaches it: style the button
      .AddStyle({ TargetType: SkiaButtonCtrl, ApplyToDerivedTypes: true, Setters: { FontFamily: "FontText" } }))
    .BuildAsync();

  // Accessibility: every label is read as text, every button is a button (React extension; C# opts in per control).
  SkiaLabelCtrl.DefaultAccessibilityRole = Aria.RoleText;
  SkiaButtonCtrl.DefaultAccessibilityRole = Aria.RoleButton;
  // Hello tooltips in the menus' panel colors (drawnui-hello-app palette rule)
  Super.TooltipStyle = new TooltipStyle({ BackgroundColor: "#262B3B", BorderColor: "#3B4256", TextColor: "#FFFFFF" });
}

/**
 * A tap on a page's empty space (or a card's) takes the focus, so an editor stops editing; buttons leave it alone
 * (drawnui-cross 6ap, as the .NET and Rust hello apps: the page root BlockGesturesBelow + CanBeFocused).
 */
const page = (content: () => ReactElement) => () => (
  <SkiaLayer HorizontalOptions="Fill" VerticalOptions="Fill" CanBeFocused BlockGesturesBelow>{content()}</SkiaLayer>
);

const ROUTES = Object.fromEntries(Object.entries({
  images: () => <ImagesPage />,
  svg: () => <SvgPage />,
  cells: () => <CellsPage />,
  shapes: () => <ShapesPage />,
  text: () => <TextPage />,
  layouts: () => <LayoutsPage />,
  a11y: () => <AccessibilityPage />,
  transforms: () => <TransformsPage />,
  uneven: () => <UnevenCellsPage />,
  looks: () => <LooksPage />,
  snapping: () => <SnappingPage />,
  animations: () => <AnimationsPage />,
  shell: () => <ShellPage />,
  menus: () => <MenusPage />,
  editor: () => <EditorPage />,
  keyboard: () => <KeyboardPage />,
  sprites: () => <SpritesPage />,
  shaders: () => <ShadersPage />,
  scroll: () => <ScrollPage />,
  reorder: () => <ReorderPage />,
  pong: () => <PongPage />,
} satisfies Record<string, () => ReactElement>).map(([route, content]) => [route, page(content)]));
const TITLES = Object.fromEntries(SAMPLES.map((s) => [s.route, s.title]));
const FPS_MARGIN = new Thickness(0, 0, 4, 24);
/** The app menu bar's height: the shell starts under it (hello-app rule 12). */
const UNDER_MENU = new Thickness(0, 40, 0, 0);

/** The web pages search engines read (SEO Pre-render): address and search title per page, as HelloRust and HelloBlazor. */
/** The app's title: the tab title of every screen ends with it, and the pre-render writes it. */
export const APP_TITLE = "DrawnUI for React";

const PAGE_META: Record<string, PageMeta> = Object.fromEntries(([
  ["cells", "react-virtual-list", "Virtual list with recycled cells in React"],
  ["uneven", "react-list-variable-height", "List with variable row heights in React"],
  ["images", "react-canvas-images", "Images on a React canvas: loading, caching, effects"],
  ["svg", "react-svg-rendering", "SVG rendering on a React canvas"],
  ["shapes", "react-canvas-shapes", "Shapes, gradients and shadows in React"],
  ["text", "react-text-rendering", "Text rendering in React: spans, emoji, right to left"],
  ["layouts", "react-canvas-layouts", "Canvas layouts in React: stack, row, grid, wrap"],
  ["looks", "react-canvas-controls", "Canvas controls in React: buttons, switches, sliders"],
  ["snapping", "react-carousel-drawer", "Carousel and drawer with snapping in React"],
  ["animations", "react-lottie-gif", "Lottie and GIF animations in React"],
  ["shell", "react-canvas-navigation", "Navigation in React canvas UI: pages, tabs, popups"],
  ["menus", "react-context-menu", "Tooltips and context menus in React"],
  ["editor", "react-text-editor", "Text editor control in React"],
  ["keyboard", "react-keyboard-input", "Keyboard input in React canvas UI"],
  ["scroll", "react-smooth-scrolling", "Smooth scrolling in React"],
  ["shaders", "react-canvas-shaders", "GPU shaders in React"],
  ["sprites", "react-sprite-animation", "Sprite animation in React"],
  ["transforms", "react-canvas-3d-transforms", "2D and 3D transforms in React"],
  ["reorder", "react-drag-and-drop-list", "Drag-and-drop list reordering in React"],
  ["pong", "react-pong-game", "Pong game in React"],
  ["a11y", "react-canvas-accessibility", "Accessible React canvas UI: keyboard and screen readers"],
] as const).map(([route, Address, Title]): [string, PageMeta] => [route, route === "pong"
  // one screen with its own link preview picture and text, the rest use the defaults
  ? { Address, Title, Image: "og/pong.jpg", Description: "Pong written in React with DrawnUI: drawn with Skia on CanvasKit, plays in desktop and phone browsers" }
  : { Address, Title }]));

/** Everything inside the app's <Canvas>; `view` is the Canvas (null until it exists, and in the pre-render). */
export function AppContent({ view }: { view: CanvasView | null }) {
  const shell = useRef<ShellNavigation>(null);
  return (
    <CanvasViewContext.Provider value={view}>
      <SkiaLayer VerticalOptions="Fill">
        <SkiaLayer VerticalOptions="Fill" Margin={UNDER_MENU}>
          <SkiaShell ref={shell} Routes={ROUTES} Titles={TITLES} PageMeta={PAGE_META} AppTitle={APP_TITLE} RouteChanged={(r) => AppMenuEvents.RouteChanged(r)} Navigated={() => AppMenuEvents.Navigated()}>
            <RootPage />
            <DemoContextMenu />
          </SkiaShell>
        </SkiaLayer>
        <AppMenuBar shell={shell} canvas={view} />
        {/* dev server only, like the .NET samples' #if DEBUG SkiaLabelFps */}
        {import.meta.env.DEV && <SkiaLabelFps Margin={FPS_MARGIN} VerticalOptions="End" HorizontalOptions="End" Rotation={-45} BackgroundColor="#8B0000" TextColor="#FFFFFF" ZIndex={110} />}
      </SkiaLayer>
    </CanvasViewContext.Provider>
  );
}
