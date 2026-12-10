// The shell's nav bar and tab bar can be the app's own or switched off (C# ShellCustomBarsTests, DrawnUi.Net 1aee3b2a6,
// DrawnUi.Rust 3fbfdbe), checked in Node (`npm run check:shell-custom-bars`): an app nav bar gets the page's title and
// whether it is the only pushed page, sits where the built-in bar would, and its tap goes back; with no nav bar the page
// starts at y 0; an app tab bar selects a tab and TabSelected reports it; with no tab bar the root reaches the bottom.
import { readFileSync } from "node:fs";
import {
  Super, SKRect, SKPoint, Thickness, SkiaAccessibilityManager, HoverManager, SkiaShell, SkiaLayer, SkiaLabel, SkiaGesturesParameters, GestureEventProcessingInfo, TouchActionEventArgs,
  type ShellNavBarInfo, type SkiaControl, type AnimatorBase, type Canvas,
} from "../src/index.ts";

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

  const host = (setup: (s: SkiaShell) => void) => {
    const fake = new FakeCanvas();
    const surface = CK.MakeSurface(W, H);
    const shell = new SkiaShell();
    shell.UseBrowserHistory = false; shell.PagesAnimationSpeed = 0; shell.Insets = Thickness.Zero;
    setup(shell);
    shell._superview = fake as unknown as Canvas;
    const frame = () => {
      shell.Measure(W, H, 1); shell.Arrange(new SKRect(0, 0, W, H), W, H, 1);
      shell.Render({ Context: { Canvas: surface.getCanvas(), Surface: surface }, Destination: new SKRect(0, 0, W, H), Scale: 1 });
    };
    const frames = async (n = 3) => { for (let i = 0; i < n; i++) { await new Promise((r) => setTimeout(r, 20)); frame(); } };
    const tap = async (x: number, y: number) => {
      const a = new TouchActionEventArgs(); a.Id = 1; a.Location = new SKPoint(x, y); a.StartingLocation = a.Location; a.Scale = 1;
      shell.ProcessGestures(SkiaGesturesParameters.Create("Tapped", a), new GestureEventProcessingInfo(new SKPoint(x, y)));
      await frames();
    };
    const labels = () => { const out: string[] = []; const walk = (c: SkiaControl) => { if (!c.IsVisible) return; if (c instanceof SkiaLabel) out.push(c.Text ?? ""); for (const k of c.Views ?? []) walk(k); }; walk(shell); return out; };
    return { shell, frames, tap, labels };
  };
  const page = () => { const p = new SkiaLayer(); p.VerticalOptions = "Fill"; p.HorizontalOptions = "Fill"; return p; };

  // an app nav bar
  {
    const infos: ShellNavBarInfo[] = [];
    const bars: SkiaControl[] = [];
    let detail: SkiaControl | undefined;
    const h = host((s) => {
      s.Titles = { detail: "Details" };
      s.RootContent = page();
      s.Routes = { detail: () => (detail = page()), more: () => page() };
      s.NavBarTemplate = (info) => {
        infos.push(info);
        const bar = new SkiaLayer(); bar.HorizontalOptions = "Fill"; bar.VerticalOptions = "Fill"; bar.BackgroundColor = "#7A3E9D";
        const title = new SkiaLabel(); title.Text = `[${info.Title}]`; title.HorizontalOptions = "Center"; title.VerticalOptions = "Center"; bar.AddSubView(title);
        bar.Tapped = () => { void s.GoBackAsync(false); };
        bars.push(bar);
        return bar;
      };
    });
    await h.frames();
    void h.shell.GoToAsync("detail", false); await h.frames();
    const bar = bars[0], r = bar?.DrawingRect;
    check("app nav bar: built with the page's title, the only pushed page, can go back", infos[0]?.Route === "detail" && infos[0]?.Title === "Details" && infos[0]?.IsRoot && infos[0]?.CanGoBack, JSON.stringify(infos[0]));
    check("app nav bar: where the built-in one sits, NavBarHeight tall at the top, the page below it", !!r && r.Top === 0 && r.Height === 56 && r.Width === W && detail?.DrawingRect.Top === 56, `bar ${r?.Top},${r?.Height}x${r?.Width}, page top ${detail?.DrawingRect.Top}`);
    check("app nav bar: shown with its title, no built-in Back / Home", h.labels().includes("[Details]") && !h.labels().some((t) => t.includes("Back") || t === "Home"), h.labels().join(", "));
    void h.shell.GoToAsync("more", false); await h.frames();
    check("app nav bar: a second page is not the root", infos[1]?.IsRoot === false, JSON.stringify(infos[1]));
    await h.tap(200, 20);
    check("app nav bar: its tap goes back", h.shell.NavigationStack.length === 1, `${h.shell.NavigationStack.length} pages`);
  }
  // the built-in nav bar in the app's language (C# BackText / HomeText)
  {
    const h = host((s) => { s.BackText = "‹  Retour"; s.HomeText = "Accueil"; s.RootContent = page(); s.Routes = { detail: () => page() }; });
    await h.frames();
    void h.shell.GoToAsync("detail", false); await h.frames();
    const buttons: string[] = [];
    const walk = (c: SkiaControl) => { if (c.AccessibilityRole === "button" && c.AccessibilityLabel) buttons.push(c.AccessibilityLabel); for (const k of c.Views ?? []) walk(k); };
    walk(h.shell);
    check("built-in nav bar: Back and Home show the app's captions", h.labels().includes("‹  Retour") && h.labels().includes("Accueil") && !h.labels().includes("Home"), h.labels().join(", "));
    check("built-in nav bar: screen readers get Back without the arrow", buttons.includes("Retour") && buttons.includes("Accueil"), buttons.join(", "));
  }
  // no nav bar
  {
    let detail: SkiaControl | undefined;
    const h = host((s) => { s.ShowNavBar = false; s.RootContent = page(); s.Routes = { detail: () => (detail = page()) }; });
    await h.frames();
    void h.shell.GoToAsync("detail", false); await h.frames();
    check("no nav bar: the page starts at y 0, no Back / Home / title", detail?.DrawingRect.Top === 0 && detail.DrawingRect.Height === H && h.labels().length === 0, `top ${detail?.DrawingRect.Top}, ${h.labels().join(", ")}`);
  }
  // an app tab bar
  {
    const selected: number[] = [];
    const roots: SkiaControl[] = [];
    let bar: SkiaControl | undefined;
    const h = host((s) => {
      s.Tabs = [{ route: "one", title: "One" }, { route: "two", title: "Two" }];
      s.Routes = { one: () => { const p = page(); roots[0] = p; return p; }, two: () => { const p = page(); roots[1] = p; return p; } };
      s.TabBarTemplate = (info) => {
        const row = new SkiaLayer(); row.Type = "Row"; row.HorizontalOptions = "Fill"; row.VerticalOptions = "Fill"; row.Spacing = 0;
        info.Tabs.forEach((t, i) => { const cell = new SkiaLayer(); cell.WidthRequest = W / 2; cell.VerticalOptions = "Fill"; cell.BackgroundColor = "#304050"; cell.Tapped = () => { void s.SelectTabAsync(i); }; const l = new SkiaLabel(); l.Text = `<${t.title}>`; cell.AddSubView(l); row.AddSubView(cell); });
        bar = row;
        return row;
      };
      s.TabSelected = (i) => selected.push(i);
    });
    await h.frames();
    const r = bar?.DrawingRect;
    check("app tab bar: TabBarHeight tall at the bottom, the roots above it, no built-in tabs", !!r && r.Bottom === H && r.Height === 56 && roots[0]?.DrawingRect.Bottom === H - 56 && h.labels().includes("<One>") && !h.labels().includes("One"), `bar ${r?.Top}..${r?.Bottom}, root bottom ${roots[0]?.DrawingRect.Bottom}, ${h.labels().join(", ")}`);

    await h.tap(300, H - 20);
    check("app tab bar: its tap selects the tab and TabSelected reports it", h.shell.SelectedTab === 1 && selected.join() === "1", `selected ${h.shell.SelectedTab}, TabSelected ${selected.join()}`);
  }
  // no tab bar
  {
    const roots: SkiaControl[] = [];
    const h = host((s) => {
      s.ShowTabBar = false;
      s.Tabs = [{ route: "one", title: "One" }, { route: "two", title: "Two" }];
      s.Routes = { one: () => { const p = page(); roots[0] = p; return p; }, two: () => page() };
    });
    await h.frames();
    check("no tab bar: the root reaches the bottom, no tab captions", roots[0]?.DrawingRect.Bottom === H && !h.labels().includes("One"), `root bottom ${roots[0]?.DrawingRect.Bottom}, ${h.labels().join(", ")}`);
  }

  console.log(failures ? `FAIL: ${failures} checks` : "OK: the shell takes the app's own bars or none");
  process.exit(failures ? 1 : 0);
})();
