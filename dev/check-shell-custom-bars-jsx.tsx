// `<SkiaShell>` with the app's own nav bar and tab bar as JSX (NavBarTemplate / TabBarTemplate, C# ShellCustomBarsTests),
// checked in Node through the real reconciler (`npm run check:shell-custom-bars-jsx`): the app nav bar shows the page's
// title and leaves with its page; the app tab bar is rendered with the current SelectedTab and TabSelected reports the
// change; ShowNavBar false starts the page at y 0.
import { readFileSync } from "node:fs";
import { SkiaShell, SkiaLabel, SkiaLayer, type ShellNavigation } from "../src/react/index.tsx";
import { createDrawnRoot } from "../src/react/reconciler.ts";
import { Super, SKRect, Thickness, SkiaAccessibilityManager, HoverManager, SkiaLabel as LabelControl, type SkiaControl, type AnimatorBase, type Canvas } from "../src/index.ts";

declare const CanvasKitInit: (o: { locateFile: () => string }) => Promise<any>;
const ROOT = process.cwd();
const W = 400, H = 600;
let failures = 0;
const check = (name: string, ok: boolean, detail = "") => { if (!ok) failures++; console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail ? ` (${detail})` : ""}`); };

class FakeCanvas {
  readonly AccessibilityManager = new SkiaAccessibilityManager();
  readonly Hover = new HoverManager();
  readonly AnimatingControls = new Map<number, AnimatorBase>();
  RenderingScale = 1;
  GpuEpoch = 0;
  private content?: SkiaControl;
  get Content(): SkiaControl | undefined { return this.content; }
  set Content(v: SkiaControl | undefined) { this.content = v; if (v) { v.Parent = undefined; v._superview = this as unknown as Canvas; } }
  Update(): void {}
  DisposeObject(o: { Dispose(): void }): void { o.Dispose(); }
  RegisterAnimator(a: AnimatorBase): boolean { this.AnimatingControls.set(a.Uid, a); return true; }
  UnregisterAnimator(uid: number): void { this.AnimatingControls.delete(uid); }
  ControlLeft(): void {}
}

(async () => {
  const CK = await CanvasKitInit({ locateFile: () => `${ROOT}/node_modules/canvaskit-wasm/bin/full/canvaskit.wasm` });
  (Super as unknown as { CK: unknown }).CK = CK;
  const face = CK.Typeface.MakeFreeTypeFaceFromData(readFileSync(`${ROOT}/samples/public/fonts/OpenSans-Regular.ttf`).buffer);
  Super.Fonts.set("FontText", new Map([[400, face]])); Super.DefaultTypeface = face; Super.DefaultFontAlias = "FontText";

  const mount = () => {
    const fake = new FakeCanvas();
    const root = createDrawnRoot(fake as unknown as Canvas);
    const surface = CK.MakeSurface(W, H);
    const frames = async (n = 3) => {
      for (let i = 0; i < n; i++) {
        await new Promise((r) => setTimeout(r, 30));
        const c = fake.Content; if (!c) continue;
        c.Measure(W, H, 1); c.Arrange(new SKRect(0, 0, W, H), -1, -1, 1);
        c.Render({ Context: { Canvas: surface.getCanvas(), Surface: surface }, Destination: new SKRect(0, 0, W, H), Scale: 1 });
      }
    };
    const find = (text: string): SkiaControl | undefined => {
      const walk = (c: SkiaControl): SkiaControl | undefined => { if (!c.IsVisible) return undefined; if (c instanceof LabelControl && c.Text === text) return c; for (const k of c.Views ?? []) { const f = walk(k); if (f) return f; } return undefined; };
      return fake.Content ? walk(fake.Content) : undefined;
    };
    return { root, frames, find };
  };
  const pages = { detail: () => <SkiaLayer VerticalOptions="Fill"><SkiaLabel Text="page" /></SkiaLayer> };

  {
    const m = mount();
    let shell!: ShellNavigation;
    const selected: number[] = [];
    m.root.render(<SkiaShell ref={(s: ShellNavigation | null) => { if (s) shell = s; }} Routes={{ ...pages, one: () => <SkiaLayer VerticalOptions="Fill" />, two: () => <SkiaLayer VerticalOptions="Fill" /> }}
      Tabs={[{ route: "one", title: "One" }, { route: "two", title: "Two" }]} Titles={{ detail: "Details" }} UseBrowserHistory={false} PagesAnimationSpeed={0} Insets={Thickness.Zero}
      NavBarTemplate={(info) => <SkiaLayer HorizontalOptions="Fill" VerticalOptions="Fill" BackgroundColor="#7A3E9D"><SkiaLabel Text={`bar ${info.Title}${info.IsRoot ? " root" : ""}`} /></SkiaLayer>}
      TabBarTemplate={(info) => <SkiaLayer HorizontalOptions="Fill" VerticalOptions="Fill"><SkiaLabel Text={`tab ${info.SelectedTab} of ${info.Tabs.length}`} /></SkiaLayer>}
      TabSelected={(i) => selected.push(i)} />);
    await m.frames(4);
    check("JSX app tab bar: rendered at the bottom with the selection, no built-in captions", (m.find("tab 0 of 2")?.DrawingRect.Top ?? 0) >= H - 56 && !m.find("One"), `${m.find("tab 0 of 2")?.DrawingRect.Top}`);
    await shell.GoToAsync("detail", false); await m.frames();
    const bar = m.find("bar Details root");
    check("JSX app nav bar: the page's title, the only pushed page, at the top, no built-in Back", !!bar && bar.DrawingRect.Top < 56 && !m.find("‹  Back"), `${bar?.DrawingRect.Top}`);
    await shell.GoBackAsync(false); await m.frames();
    check("JSX app nav bar: leaves with its page", !m.find("bar Details root"));
    await shell.SelectTabAsync(1); await m.frames();
    check("JSX app tab bar: re-rendered with the new selection, TabSelected reports it", !!m.find("tab 1 of 2") && selected.join() === "1", `TabSelected ${selected.join()}`);
  }
  {
    const m = mount();
    let shell!: ShellNavigation;
    m.root.render(<SkiaShell ref={(s: ShellNavigation | null) => { if (s) shell = s; }} Routes={pages} ShowNavBar={false} UseBrowserHistory={false} PagesAnimationSpeed={0} Insets={Thickness.Zero}><SkiaLayer VerticalOptions="Fill" /></SkiaShell>);
    await m.frames(4);
    await shell.GoToAsync("detail", false); await m.frames();
    const label = m.find("page");
    check("JSX ShowNavBar false: the page starts at y 0, no Back", label?.DrawingRect.Top === 0 && !m.find("‹  Back"), `${label?.DrawingRect.Top}`);
  }

  {
    const m = mount();
    let shell!: ShellNavigation;
    m.root.render(<SkiaShell ref={(s: ShellNavigation | null) => { if (s) shell = s; }} Routes={pages} BackText="‹  Retour" HomeText="Accueil" UseBrowserHistory={false} PagesAnimationSpeed={0} Insets={Thickness.Zero}><SkiaLayer VerticalOptions="Fill" /></SkiaShell>);
    await m.frames(4);
    await shell.GoToAsync("detail", false); await m.frames();
    check("JSX BackText / HomeText: the built-in bar shows the app's captions", !!m.find("‹  Retour") && !!m.find("Accueil") && !m.find("‹  Back"));
  }
  console.log(failures ? `FAIL: ${failures} checks` : "OK: <SkiaShell> takes the app's own bars as JSX");
  process.exit(failures ? 1 : 0);
})();
