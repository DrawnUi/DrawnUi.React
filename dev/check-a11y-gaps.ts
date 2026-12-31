// What a screen reader and the Tab key meet (`npm run check:a11y-gaps`, as DrawnUi.Net AccessibilityGapsTests): Tab
// goes on from a control that disabled itself, a row is read left to right whatever the heights in it, a container comes
// before what it holds, a live text that starts empty is in the tree before its text comes, a rich label tells its new
// text, Enter follows a label that is only a link, the hidden part of a closed drawer is not there, a text field is
// named by its placeholder and gives its typed text as text, a password never.
import { readFileSync } from "node:fs";
import { Super, SKRect, SkiaAccessibilityManager, HoverManager, SkiaControl, SkiaLayer, SkiaLabel, SkiaRichLabel, SkiaScroll, SkiaStack, SkiaDrawer, SkiaEditor, Aria, Thickness, type AnimatorBase, type Canvas } from "../src/index.ts";

declare const CanvasKitInit: (o: { locateFile: () => string }) => Promise<any>;
const ROOT = process.cwd();
const W = 400, H = 400;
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
}

(async () => {
  const CK = await CanvasKitInit({ locateFile: () => `${ROOT}/node_modules/canvaskit-wasm/bin/full/canvaskit.wasm` });
  (Super as unknown as { CK: unknown }).CK = CK;
  const face = CK.Typeface.MakeFreeTypeFaceFromData(readFileSync(`${ROOT}/samples/public/fonts/OpenSans-Regular.ttf`).buffer);
  Super.Fonts.set("FontText", new Map([[400, face]])); Super.DefaultTypeface = face; Super.DefaultFontAlias = "FontText";
  const surface = CK.MakeSurface(W, H);

  const box = (label: string, role: string, x: number, y: number, w: number, h: number, input = false) =>
    Object.assign(new SkiaControl(), { Margin: new Thickness(x, y, 0, 0), WidthRequest: w, HeightRequest: h, BackgroundColor: "#808080", AccessibilityRole: role, AccessibilityLabel: label, AccessibilityCanInteract: input });
  const show = (...children: SkiaControl[]) => {
    const page = new SkiaLayer(); page.WidthRequest = W; page.HeightRequest = H;
    for (const c of children) page.AddSubView(c);
    const fake = new FakeCanvas(); fake.AccessibilityManager.MinUpdateIntervalMs = 0;
    page._superview = fake as unknown as Canvas;
    const mgr = fake.AccessibilityManager;
    const frame = (n = 1) => {
      for (let i = 0; i < n; i++) {
        const now = performance.now() * 1e6;
        for (const a of [...fake.AnimatingControls.values()]) (a as unknown as { TickFrame?(t: number): boolean }).TickFrame?.(now);
        page.Measure(W, H, 1); page.Arrange(new SKRect(0, 0, W, H), W, H, 1);
        page.Render({ Context: { Canvas: surface.getCanvas(), Surface: surface }, Destination: new SKRect(0, 0, W, H), Scale: 1 });
        mgr.OnFrameEnd(1, W, H, () => {});
      }
      return mgr.Snapshot.map((n) => n.Label ?? "").join(",");
    };
    frame(2);
    return { mgr, frame };
  };

  {
    const two = box("Two", Aria.RoleButton, 0, 50, 100, 40, true);
    const { mgr, frame } = show(box("One", Aria.RoleButton, 0, 0, 100, 40, true), two, box("Three", Aria.RoleButton, 0, 100, 100, 40, true));
    two.AccessibilityCanInteract = false;
    frame(2);
    check("Tab after a control that disabled itself goes on to the next", mgr.NextTabStop(two, true)?.AccessibilityLabel === "Three", mgr.NextTabStop(two, true)?.AccessibilityLabel);
    check("Shift+Tab after it goes back to the one before", mgr.NextTabStop(two, false)?.AccessibilityLabel === "One", mgr.NextTabStop(two, false)?.AccessibilityLabel);
  }
  {
    const { frame } = show(box("Minus", Aria.RoleButton, 0, 0, 60, 48, true), box("Plus", Aria.RoleButton, 160, 0, 60, 48, true), box("Amount", Aria.RoleText, 80, 16, 60, 16), box("Below", Aria.RoleText, 0, 60, 60, 16));
    const o = frame(); check("a low label between tall buttons is read in its place", o === "Minus,Amount,Plus,Below", o);
  }
  {
    const { frame } = show(box("Picture", "img", 0, 0, 100, 200), box("Title", Aria.RoleText, 120, 0, 200, 20), box("Middle", Aria.RoleText, 110, 90, 200, 20), box("End", Aria.RoleText, 105, 180, 200, 20));
    const o = frame(); check("a column beside a tall picture stays top to bottom", o === "Picture,Title,Middle,End", o);
  }
  {
    const group = new SkiaLayer(); group.WidthRequest = 300; group.HeightRequest = 200; group.AccessibilityRole = "radiogroup"; group.AccessibilityLabel = "Size";
    for (const c of [box("Large", Aria.RoleRadio, 0, 100, 100, 40, true), box("Hint", Aria.RoleText, 110, 12, 60, 16), box("Help", Aria.RoleButton, 180, 0, 60, 40, true), box("Small", Aria.RoleRadio, 0, 0, 100, 40, true), box("Medium", Aria.RoleRadio, 0, 50, 100, 40, true)]) group.AddSubView(c);
    const { frame } = show(group);
    const o = frame(); check("a container comes before what it holds, its rows keep their order", o === "Size,Small,Hint,Help,Medium,Large", o);
  }
  {
    const status = Object.assign(new SkiaLabel(), { Text: "", AccessibilityRole: Aria.RoleText, AccessibilityLive: "polite" });
    const { mgr, frame } = show(box("Save", Aria.RoleButton, 0, 0, 100, 40, true), status);
    frame();
    check("a live text that starts empty is in the tree already", mgr.Snapshot.some((n) => n.Source === status), frame());
    status.Text = "Saved";
    const o = frame(); check("its first text is then read", mgr.Snapshot.find((n) => n.Source === status)?.Label === "Saved", o);
  }
  {
    const rich = Object.assign(new SkiaRichLabel(), { Text: "first", AccessibilityRole: Aria.RoleText, AccessibilityLive: "polite" });
    const { frame } = show(rich);
    rich.Text = "**second** one";
    const o = frame(1); // a live text is read on the next frame, from its spans of the new text
    check("a rich live label tells its new text, not the markdown or the old one", o === "second one", o);
  }
  for (const [text, expected] of [["[Terms](https://a.b)", "https://a.b"], ["Read the terms", undefined]] as const) {
    const link = Object.assign(new SkiaRichLabel(), { Text: text, WidthRequest: 300, AccessibilityRole: Aria.RoleLink, AccessibilityCanInteract: true });
    let followed: string | undefined;
    link.LinkTapped = (_, url) => { followed = url; };
    show(link);
    SkiaAccessibilityManager.Activate(link);
    check(`Enter on "${text}" ${expected ? "follows the link" : "follows nothing"}`, followed === expected, String(followed));
  }
  for (const header of [0, 50]) {
    const items = new SkiaStack(); items.Spacing = 0;
    for (let i = 0; i < 12; i++) items.AddSubView(box(`Item ${i}`, Aria.RoleButton, 0, 0, 100, 40, true));
    const body = new SkiaLayer(); body.VerticalOptions = "Fill"; body.HorizontalOptions = "Fill"; body.BackgroundColor = "#FFFFFF";
    body.AddSubView(box("Handle", Aria.RoleButton, 0, 5, 100, 40, true));
    const sc = new SkiaScroll(); sc.Margin = new Thickness(0, 60, 0, 0); sc.HorizontalOptions = "Fill"; sc.VerticalOptions = "Fill"; sc.Content = items;
    body.AddSubView(sc);
    const drawer = new SkiaDrawer(); drawer.Direction = "FromBottom"; drawer.HeaderSize = header; drawer.HeightRequest = 250; drawer.HorizontalOptions = "Fill"; drawer.VerticalOptions = "End"; drawer.Animated = false;
    drawer.AddSubView(body);
    const { frame } = show(box("Page", Aria.RoleButton, 0, 0, 100, 40, true), drawer);
    const closed = header > 0 ? "Page,Handle" : "Page";
    let o = frame(3); check(`closed drawer (header ${header}) is not read`, o === closed, o);
    drawer.IsOpen = true;
    o = frame(10); check(`open drawer (header ${header}) is read`, o === `Page,Handle,${Array.from({ length: 12 }, (_, i) => `Item ${i}`).join(",")}`, o);
    drawer.IsOpen = false;
    o = frame(10); check(`closed again (header ${header})`, o === closed, o);
  }
  {
    // OnFocusChanged (C# FocusChanged): raised with the node on every move, and with nothing when the focus goes
    const one = box("One", Aria.RoleButton, 0, 0, 100, 40, true), two = box("Two", Aria.RoleButton, 0, 50, 100, 40, true);
    const { mgr } = show(one, two);
    const seen: string[] = []; const off = mgr.OnFocusChanged((n) => seen.push(n?.AccessibilityLabel ?? "none"));
    mgr.NotifyFocused(one); mgr.NotifyFocused(one); mgr.NotifyFocused(two); mgr.NotifyFocused(undefined); off(); mgr.NotifyFocused(one);
    check("OnFocusChanged: each move once, nothing at the end, none after unsubscribe", seen.join() === "One,Two,none", seen.join());
  }
  {
    // a modal that closes on a tap of its backdrop, opened while the keyboard is in use: the keyboard goes to its first
    // control, never to the backdrop layer itself (the overlay gives that one no element, the focus fell to the canvas)
    const opener = box("Close trip", Aria.RoleButton, 0, 0, 100, 40, true);
    const { mgr, frame } = show(opener);
    let focused = "none"; mgr.OnKeyboardFocusRequested((n) => { focused = n?.AccessibilityLabel ?? "none"; });
    mgr.NotifyFocused(opener); frame(2);
    const modal = new SkiaLayer(); modal.HorizontalOptions = "Fill"; modal.VerticalOptions = "Fill"; modal.AccessibilityModal = true; modal.AccessibilityLabel = "Discard?"; modal.Tapped = () => {};
    modal.AddSubView(box("Keep editing", Aria.RoleButton, 0, 100, 100, 40, true));
    opener.Parent!.AddSubView(modal);
    frame(5);
    check("a modal opened from the keyboard takes it to its first control", focused === "Keep editing", focused);
  }
  {
    // a sheet always flagged AccessibilityModal counts only once its drawer slides it in (C# ASheetAlwaysFlaggedModal_...)
    const sheet = new SkiaLayer(); sheet.VerticalOptions = "Fill"; sheet.HorizontalOptions = "Fill"; sheet.BackgroundColor = "#FFFFFF"; sheet.AccessibilityModal = true; sheet.AccessibilityLabel = "Sheet";
    sheet.AddSubView(box("Close", Aria.RoleButton, 0, 5, 100, 40, true));
    const drawer = new SkiaDrawer(); drawer.Direction = "FromBottom"; drawer.HeightRequest = 250; drawer.HorizontalOptions = "Fill"; drawer.VerticalOptions = "End"; drawer.Animated = false;
    drawer.AddSubView(sheet);
    const { frame } = show(box("Page", Aria.RoleButton, 0, 0, 100, 40, true), drawer);
    let o = frame(3); check("a modal sheet in a closed drawer leaves the page alone", o === "Page", o);
    drawer.IsOpen = true;
    o = frame(10); check("the open sheet is the modal", o === "Sheet,Close", o);
    drawer.IsOpen = false;
    o = frame(10); check("closed again: the page is back", o === "Page", o);
  }
  {
    const field = (password: boolean, text: string, placeholder: string, name?: string) => {
      const ed = Object.assign(new SkiaEditor(), { WidthRequest: 200, HeightRequest: 40, IsPassword: password, Text: text, PlaceholderText: placeholder });
      if (name) ed.AccessibilityLabel = name;
      const { mgr } = show(ed);
      return mgr.Snapshot.find((n) => n.Source === ed);
    };
    let n = field(false, "Ada", "Name");
    check("a field is named by its placeholder, the typed text is its text", n?.Label === "Name" && n?.Text === "Ada", `${n?.Label}/${n?.Text}`);
    n = field(false, "Ada", "Name", "First name");
    check("a name the app gives wins", n?.Label === "First name" && n?.Text === "Ada", `${n?.Label}/${n?.Text}`);
    n = field(true, "hunter22", "Password");
    check("a password never gives its text", n?.Label === "Password" && n?.Text === undefined && !JSON.stringify({ l: n?.Label, h: n?.Hint, v: n?.Value }).includes("hunter22"), `${n?.Label}/${n?.Text}`);
  }
  {
    // a control's box on screen counts every parent's transform: a translated layout, a drawer mid-slide
    const inner = box("Inner", Aria.RoleButton, 10, 10, 80, 30, true);
    const moved = new SkiaLayer(); moved.WidthRequest = 200; moved.HeightRequest = 100; moved.TranslationX = 50; moved.TranslationY = 70; moved.AddSubView(inner);
    const handle = box("Handle", Aria.RoleButton, 0, 5, 100, 40, true);
    const drawer = new SkiaDrawer(); drawer.Direction = "FromBottom"; drawer.HeaderSize = 50; drawer.HeightRequest = 250; drawer.HorizontalOptions = "Fill"; drawer.VerticalOptions = "End"; drawer.Animated = false;
    drawer.AddSubView(handle);
    const { mgr, frame } = show(moved, drawer);
    const at = (c: SkiaControl) => { const n = mgr.Snapshot.find((x) => x.Source === c); return n ? `${n.Rect.Left},${n.Rect.Top}` : "none"; };
    frame(2);
    check("a control inside a translated layout is boxed where it is drawn", at(inner) === "60,80", at(inner));
    check("closed drawer: its header's box is where the header shows", at(handle) === "0,355", at(handle));
    drawer.IsOpen = true; frame(10);
    check("open drawer: the box is at the open place", at(handle) === "0,155", at(handle));
    drawer.TranslationY = 100; frame(1);
    check("mid-slide: the box follows the drawer", at(handle) === "0,255", at(handle));
    drawer.IsOpen = false; frame(10);
    check("closed again: the box is back at the header", at(handle) === "0,355", at(handle));
  }
  {
    // what a field draws (typed text, placeholder, password dots) is not read again as a text of its own
    SkiaLabel.DefaultAccessibilityRole = Aria.RoleText;
    for (const password of [false, true]) {
      const ed = Object.assign(new SkiaEditor(), { WidthRequest: 200, HeightRequest: 40, IsPassword: password, Text: "Ada", PlaceholderText: "Name" });
      const { mgr } = show(ed);
      check(`a ${password ? "password" : "plain"} field gives exactly one node`, mgr.Snapshot.length === 1 && mgr.Snapshot[0].Source === ed, mgr.Snapshot.map((n) => `${n.Role}:${n.Label}`).join("|"));
    }
    SkiaLabel.DefaultAccessibilityRole = undefined;
  }
  surface.delete();
  console.log(failures ? `FAIL: ${failures} checks` : "OK: accessibility gaps");
  process.exit(failures ? 1 : 0);
})();
