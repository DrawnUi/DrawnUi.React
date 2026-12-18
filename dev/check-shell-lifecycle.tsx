// SkiaShell navigation lifecycle (C# IVisibilityAware, `npm run check:shell-lifecycle`): OnAppearing / OnAppeared /
// OnDisappearing / OnDisappeared / OnRemoved on engine controls, in the order and at the call points of the C# shell;
// OnRemoved once per removal (pop, pop to root, popup, modal, toast), before disposal, never for a covered page or a
// tab switch; after PopToRoot the tab root is on top. JSX content gets the same calls through useShellLifecycle.
import { readFileSync } from "node:fs";
import { SkiaLayer as JsxLayer, SkiaShell as JsxShell, useShellLifecycle, type ShellNavigation } from "../src/react/index.tsx";
import { createDrawnRoot } from "../src/react/reconciler.ts";
import { Super, SKRect, Thickness, SkiaAccessibilityManager, HoverManager, SkiaShell, SkiaLayer, type SkiaControl, type AnimatorBase, type Canvas } from "../src/index.ts";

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

const log: string[] = [];
/** A view that writes every lifecycle call: "name:Call", OnRemoved also says whether it was already disposed. */
class Rec extends SkiaLayer {
  constructor(readonly Name: string) { super(); this.VerticalOptions = "Fill"; this.HorizontalOptions = "Fill"; }
  OnAppearing(): void { log.push(`${this.Name}:Appearing`); }
  OnAppeared(): void { log.push(`${this.Name}:Appeared`); }
  OnDisappearing(): void { log.push(`${this.Name}:Disappearing`); }
  OnDisappeared(): void { log.push(`${this.Name}:Disappeared`); }
  OnRemoved(): void { log.push(`${this.Name}:Removed${this.IsDisposed ? "(disposed!)" : ""}`); }
}
const take = () => log.splice(0).join(" ");
const count = (s: string, what: string) => s.split(" ").filter((x) => x === what).length;

(async () => {
  const CK = await CanvasKitInit({ locateFile: () => `${ROOT}/node_modules/canvaskit-wasm/bin/full/canvaskit.wasm` });
  (Super as unknown as { CK: unknown }).CK = CK;
  const face = CK.Typeface.MakeFreeTypeFaceFromData(readFileSync(`${ROOT}/samples/public/fonts/OpenSans-Regular.ttf`).buffer);
  Super.Fonts.set("FontText", new Map([[400, face]])); Super.DefaultTypeface = face; Super.DefaultFontAlias = "FontText";
  const surface = CK.MakeSurface(W, H);

  // ---- engine controls ----
  const fake = new FakeCanvas();
  const shell = new SkiaShell();
  shell.UseBrowserHistory = false;
  shell.PagesAnimationSpeed = 0;
  shell.Insets = Thickness.Zero;
  const made: Record<string, Rec> = {};
  const rec = (name: string) => () => (made[name] = new Rec(name));
  shell.Routes = { home: rec("home"), search: rec("search"), a: rec("a"), b: rec("b"), c: rec("c"), d: rec("d") };
  shell.Tabs = [{ route: "home", title: "Home" }, { route: "search", title: "Search" }];
  fake.Content = shell;
  const frame = () => {
    for (const a of [...fake.AnimatingControls.values()]) a.TickFrame(performance.now() * 1e6);
    shell.Measure(W, H, 1); shell.Arrange(new SKRect(0, 0, W, H), W, H, 1);
    shell.Render({ Context: { Canvas: surface.getCanvas(), Surface: surface }, Destination: new SKRect(0, 0, W, H), Scale: 1 });
  };
  const frames = async (n: number) => { for (let i = 0; i < n; i++) { await new Promise((r) => setTimeout(r, 20)); frame(); } };
  const settle = async (p: Promise<unknown>) => { let done = false; void p.then(() => { done = true; }); for (let i = 0; i < 150 && !done; i++) await frames(1); await frames(2); };
  await frames(3);
  check("start: the tab root appears, the hidden tab root does not", take() === "home:Appearing home:Appeared", log.join(" "));

  await settle(shell.GoToAsync("a", false));
  let s = take();
  check("push: the page appears, the covered root disappears, nothing removed", s === "a:Appearing home:Disappeared a:Appeared", s);
  await settle(shell.GoToAsync("b", false));
  s = take();
  check("push over a page: the covered page only disappears", s === "b:Appearing a:Disappeared b:Appeared" && !s.includes("Removed"), s);
  await settle(shell.GoBackAsync(true));
  s = take();
  check("pop (animated): disappearing, disappeared, the page below appears, removed once, before disposal", s === "b:Disappearing b:Disappeared a:Appeared b:Removed" && made.b.IsDisposed, s);

  await settle(shell.SelectTabAsync(1));
  s = take();
  check("tab switch: disappearing / appearing, no Removed", s === "a:Disappearing search:Appearing a:Disappeared search:Appeared", s);
  await settle(shell.GoToAsync("c", false));
  await settle(shell.SelectTabAsync(0));
  take();

  await settle(shell.GoToAsync("d", false));
  take();
  await settle(shell.PopToRootAsync());
  s = take();
  check("PopToRoot: every page of every tab removed once, the roots never", count(s, "a:Removed") === 1 && count(s, "c:Removed") === 1 && count(s, "d:Removed") === 1 && !s.includes("home:Removed") && !s.includes("search:Removed") && !s.includes("disposed!"), s);
  check("PopToRoot: the top page disappears, the tab root appears once", count(s, "d:Disappeared") === 1 && count(s, "home:Appeared") === 1 && !s.includes("search:Appeared"), s);
  check("PopToRoot: the tab root is the shell's top view, no stack left", shell.GetTopmostView() === made.home && shell.NavigationStack.length === 0 && shell.Route === "");
  await settle(shell.GoToAsync("a", false));
  s = take();
  check("after PopToRoot: the next push covers the root (no stale top view)", s === "a:Appearing home:Disappeared a:Appeared", s);
  await settle(shell.PopTabToRootAsync());
  s = take();
  check("PopTabToRoot: removed once, the root appears", s === "a:Disappearing a:Disappeared home:Appeared a:Removed", s);

  await settle(shell.GoToAsync("a", false));
  await settle(shell.GoToAsync("b", false));
  take();
  await settle(shell.PopTabToRootAsync());
  s = take();
  check("PopTabToRoot over 2 pages: the covered page never appears, each removed once, the root appears once", !s.includes("a:Appeared") && count(s, "a:Removed") === 1 && count(s, "b:Removed") === 1 && count(s, "home:Appeared") === 1 && shell.GetTopmostView() === made.home, s);

  const popup = new Rec("popup");
  await settle(shell.OpenPopupAsync(popup, { animated: true }));
  s = take();
  check("popup open: appearing, the page under it disappears", s === "popup:Appearing home:Disappeared popup:Appeared", s);
  await settle(shell.ClosePopupAsync(true));
  s = take();
  check("popup close: removed once, before disposal", s === "popup:Disappearing popup:Disappeared home:Appeared popup:Removed" && popup.IsDisposed, s);

  const modal = new Rec("modal");
  await settle(shell.PushModalAsync(modal, { animated: true }));
  s = take();
  check("modal open: OnAppeared once (the shell sends it, the drawer does not)", s === "modal:Appearing home:Disappeared modal:Appeared", s);
  await settle(shell.PopModalAsync(true));
  s = take();
  check("modal close: removed once, before disposal", s === "modal:Disappearing modal:Disappeared home:Appeared modal:Removed" && modal.IsDisposed, s);

  const dragged = new Rec("dragged");
  await settle(shell.PushModalAsync(dragged, { animated: false, useGestures: true }));
  take();
  const drawer = dragged.Parent as unknown as { IsOpen: boolean };
  drawer.IsOpen = false; // closed as a drag down closes it
  await frames(20);
  s = take();
  check("modal closed by the drawer: disappearing, removed once", s === "dragged:Disappearing dragged:Disappeared home:Appeared dragged:Removed", s);

  const toast = new Rec("toast");
  shell.ShowToast(toast, 50);
  await frames(5);
  for (let i = 0; i < 200 && shell.ToastsCount > 0; i++) await frames(1);
  s = take();
  check("toast: removed once after it closes, no other call", s === "toast:Removed" && toast.IsDisposed, `${s} disposed ${toast.IsDisposed} toasts ${shell.ToastsCount}`);

  // content given as a factory: the control it built gets the calls
  shell.Routes = { ...shell.Routes, made: () => () => (made.made = new Rec("made")) };
  await settle(shell.GoToAsync("made", false));
  await settle(shell.GoBackAsync(false));
  s = take();
  check("factory page: the control it built gets the calls, removed once", s === "made:Appearing home:Disappeared made:Appeared made:Disappearing made:Disappeared home:Appeared made:Removed", s);
  let fp: Rec | undefined;
  await settle(shell.OpenPopupAsync(() => (fp = new Rec("fp")), { animated: false }));
  await settle(shell.ClosePopupAsync(false));
  s = take();
  check("factory popup: built once, gets the calls, removed once", s === "fp:Appearing home:Disappeared fp:Appeared fp:Disappearing fp:Disappeared home:Appeared fp:Removed" && !!fp?.IsDisposed, s);
  let fm: Rec | undefined;
  await settle(shell.PushModalAsync(() => (fm = new Rec("fm")), { animated: false }));
  await settle(shell.PopModalAsync(false));
  s = take();
  check("factory modal: gets the calls, removed once", s === "fm:Appearing home:Disappeared fm:Appeared fm:Disappearing fm:Disappeared home:Appeared fm:Removed" && !!fm?.IsDisposed, s);

  // Navigated for a popup: one Push and one Pop, animated or not; later layouts add nothing
  for (const animated of [false, true]) {
    const nav: string[] = [];
    shell.Navigated = (e) => nav.push(e.Source);
    await settle(shell.OpenPopupAsync(new Rec("np"), { animated }));
    await frames(5);
    await settle(shell.ClosePopupAsync(animated));
    await frames(5);
    shell.Navigated = undefined;
    take();
    check(`popup (animated ${animated}): Navigated Push once, Pop once`, nav.join(" ") === "Push Pop", nav.join(" "));
  }

  // quick tab changes: serialized, the last wins, every promise settles
  shell.AnimateTabs = true;
  const settled: boolean[] = [false, false, false];
  const quick = [shell.SelectTabAsync(1), shell.SelectTabAsync(0), shell.SelectTabAsync(1)].map((p, i) => p.then(() => { settled[i] = true; }));
  await settle(Promise.all(quick));
  await frames(5);
  check("quick tab changes 1, 0, 1: all settle, tab 1 on top", settled.every(Boolean) && shell.SelectedTab === 1 && shell.GetTopmostView() === made.search && !!made.search.Parent?.IsVisible && made.search.Parent?.TranslationX === 0 && !made.home.Parent?.IsVisible, `visible ${made.search.Parent?.IsVisible} x ${made.search.Parent?.TranslationX} home visible ${made.home.Parent?.IsVisible} settled ${settled} tab ${shell.SelectedTab} top ${(shell.GetTopmostView() as Rec | undefined)?.Name}`);
  await settle(shell.SelectTabAsync(0));
  shell.AnimateTabs = false;
  take();

  // a handler that throws is logged and the navigation goes on
  const bad = new Rec("bad");
  bad.OnRemoved = () => { throw new Error("handler"); };
  const errors: unknown[] = [], error = console.error;
  console.error = (...a: unknown[]) => { errors.push(a[0]); };
  try { await settle(shell.OpenPopupAsync(bad, { animated: false })); await settle(shell.ClosePopupAsync(false)); } finally { console.error = error; }
  check("a throwing OnRemoved is logged, the popup still closes", errors.length === 1 && shell.PopupsCount === 0 && bad.IsDisposed, String(errors[0]));
  take();
  shell.Dispose();

  // ---- JSX through useShellLifecycle ----
  const jsx: string[] = [];
  function Page({ name }: { name: string }) {
    useShellLifecycle({
      OnAppeared: () => jsx.push(`${name}:Appeared`),
      OnDisappeared: () => jsx.push(`${name}:Disappeared`),
      OnRemoved: () => jsx.push(`${name}:Removed`),
    });
    return <JsxLayer VerticalOptions="Fill" />;
  }
  const fake2 = new FakeCanvas();
  const root = createDrawnRoot(fake2 as unknown as Canvas);
  let nav!: ShellNavigation;
  root.render(<JsxShell ref={(n: ShellNavigation | null) => { if (n) nav = n; }} Routes={{ detail: () => <Page name="detail" /> }} UseBrowserHistory={false} PagesAnimationSpeed={0} Insets={Thickness.Zero}><Page name="root" /></JsxShell>);
  const jframes = async (n: number) => {
    for (let i = 0; i < n; i++) {
      await new Promise((r) => setTimeout(r, 30));
      const c = fake2.Content; if (!c) continue;
      c.Measure(W, H, 1); c.Arrange(new SKRect(0, 0, W, H), W, H, 1);
      c.Render({ Context: { Canvas: surface.getCanvas(), Surface: surface }, Destination: new SKRect(0, 0, W, H), Scale: 1 });
    }
  };
  await jframes(4);
  await nav.GoToAsync("detail", false);
  await jframes(3);
  await nav.GoBackAsync(false);
  await jframes(3);
  const j = jsx.join(" ");
  check("JSX: useShellLifecycle gets appeared, disappeared and removed once", j === "root:Appeared root:Disappeared detail:Appeared detail:Disappeared root:Appeared detail:Removed", j);
  root.unmount();

  surface.delete();
  console.log(failures ? `FAIL: ${failures} checks` : "OK: shell views get the C# navigation lifecycle");
  process.exit(failures ? 1 : 0);
})();
