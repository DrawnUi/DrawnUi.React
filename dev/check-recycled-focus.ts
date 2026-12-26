// Keyboard focus in a recycled list belongs to the item, not to the row view (`node dev/check.mjs dev/check-recycled-focus.ts`,
// Node + CanvasKit). Every engine follows the same rule:
// - the moment the focused item's row gets another item, the row loses the focus (the page focus too): Enter never acts on
//   the wrong item, no neighbour takes the focus over and nothing scrolls the list back;
// - the next arrow goes on from the remembered item (Down from item 2 = item 3) and scrolls it in; Home / End / Page as usual;
// - Enter and Space do nothing for the list while the item has no row;
// - Tab, a tap or any other focus forgets the remembered item;
// - rows added above while the item is still on screen: the focus follows the item to its new row.
// The scroll moves a few points per frame and the rule is checked after every frame: a big jump hides a wrong row.
import {
  Super, SKRect, SkiaAccessibilityManager, SkiaScroll, SkiaStack, SkiaShape, Aria, KeyboardManager,
  type SkiaControl, type AnimatorBase, type Canvas,
} from "../src/index.ts";

// Node has no window events: the keyboard listener the remembered item attaches is not needed, keys are sent by hand
const win = globalThis as unknown as { window?: Record<string, unknown> };
win.window ??= {};
for (const k of ["addEventListener", "removeEventListener", "focus"]) (win.window as Record<string, unknown>)[k] ??= () => {};

declare const CanvasKitInit: (o: { locateFile: () => string }) => Promise<any>;
const ROOT = process.cwd();
let failures = 0;
const check = (name: string, ok: boolean, detail = "") => { if (!ok) failures++; console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail ? ` (${detail})` : ""}`); };

class FakeCanvas {
  readonly AccessibilityManager = new SkiaAccessibilityManager();
  readonly AnimatingControls = new Map<number, AnimatorBase>();
  RenderingScale = 1;
  GpuEpoch = 0;
  Update(): void {}
  readonly disposeQueue: { Dispose(): void }[] = [];
  DisposeObject(o: { Dispose(): void }): void { this.disposeQueue.push(o); }
  RegisterAnimator(a: AnimatorBase): boolean { this.AnimatingControls.set(a.Uid, a); return true; }
  UnregisterAnimator(uid: number): void { this.AnimatingControls.delete(uid); }
}

type Item = { n: number };
const activated: number[] = [];
class Row extends SkiaShape {
  constructor() {
    super();
    this.HeightRequest = 40; this.HorizontalOptions = "Fill"; this.BackgroundColor = "#444444";
    this.AccessibilityRole = Aria.RoleButton;
    this.Tapped = () => { activated.push((this.BindingContext as Item).n); };
  }
  protected override OnBindingContextChanged(): void { const it = this.BindingContext as Item | undefined; if (it) this.AccessibilityLabel = `item ${it.n}`; }
}

const W = 300, H = 400;

(async () => {
  const CK = await CanvasKitInit({ locateFile: () => `${ROOT}/node_modules/canvaskit-wasm/bin/full/canvaskit.wasm` });
  (Super as unknown as { CK: unknown }).CK = CK;

  const make = (count: number) => {
    let items: Item[] = Array.from({ length: count }, (_, n) => ({ n }));
    const list = new SkiaStack(); list.AccessibilityRole = Aria.RoleList; list.MeasureItemsStrategy = "MeasureFirst";
    list.ItemTemplate = () => new Row(); list.ItemsSource = items;
    const scroll = new SkiaScroll(); scroll.Content = list;
    const fake = new FakeCanvas(), mgr = fake.AccessibilityManager;
    mgr.MinUpdateIntervalMs = 0;
    scroll._superview = fake as unknown as Canvas;
    let dom: SkiaControl | undefined; // where the overlay puts the page focus
    const requests: (SkiaControl | undefined)[] = [];
    mgr.OnKeyboardFocusRequested((n) => { dom = n; requests.push(n); });
    let ms = 0;
    const frame = () => {
      ms += 16;
      for (const a of [...fake.AnimatingControls.values()]) if (!a.IsPaused) a.TickFrame(Math.round(ms * 1_000_000));
      const surface = CK.MakeSurface(W, H);
      scroll.Measure(W, H, 1); scroll.Arrange(new SKRect(0, 0, W, H), W, H, 1);
      scroll.Render({ Context: { Canvas: surface.getCanvas(), Surface: surface }, Destination: new SKRect(0, 0, W, H), Scale: 1 });
      surface.delete();
      for (const o of fake.disposeQueue.splice(0)) o.Dispose();
      mgr.OnFrameEnd(1, W, H, () => {});
    };
    const frames = async (n: number) => { for (let i = 0; i < n; i++) { frame(); await new Promise((r) => setTimeout(r, 4)); } };
    const rowOf = (n: number) => list.ChildrenFactory.GetExistingViewAtIndex(items.findIndex((i) => i.n === n));
    const focus = (row: SkiaControl) => { dom = row; mgr.NotifyFocused(row); }; // what the overlay's onFocus reports
    const itemOf = (c?: SkiaControl) => (c?.BindingContext as Item | undefined)?.n;
    // a key as the browser delivers it: to the focused overlay element, else to the page (navigation handlers)
    const key = async (k: string) => {
      if (dom) SkiaAccessibilityManager.Key(dom, k);
      else navigate(k);
      await frames(30);
      if (dom) mgr.NotifyFocused(dom);
    };
    const enter = () => { if (dom) SkiaAccessibilityManager.Activate(dom); else navigate("Enter"); };
    return { list, scroll, mgr, frames, rowOf, focus, itemOf, key, enter, requests, get dom() { return dom; }, get items() { return items; }, setItems(v: Item[]) { items = v; list.ItemsSource = v; } };
  };

  // 1. slow wheel scroll away from the focused item, checked every frame
  {
    const h = make(300);
    await h.frames(4);
    h.focus(h.rowOf(2)!);
    let wrong = 0, neighbour = 0, pulledBack = 0, lost = -1;
    for (let y = 0, f = 0; y > -2000; y -= 6, f++) {
      h.scroll.ScrollTo(0, y, 0);
      await h.frames(1);
      const node = h.mgr.FocusedNode, domItem = h.itemOf(h.dom);
      if (node && h.itemOf(node) !== 2) wrong++;
      if (h.dom && domItem !== 2) neighbour++;
      if (Math.abs(h.scroll.ViewportOffsetY - y) > 0.5) pulledBack++;
      if (lost < 0 && !node) lost = f;
    }
    check("focus never sits on a row of another item", wrong === 0, `${wrong} frames`);
    check("no neighbour takes the page focus", neighbour === 0, `${neighbour} frames`);
    check("nothing scrolls the list back", pulledBack === 0, `${pulledBack} frames`);
    check("the row lost the focus when it got another item", lost >= 0 && !h.dom);
    h.enter();
    check("Enter does nothing while the item has no row", activated.length === 0, `activated ${activated.join(",")}`);
    await h.key("ArrowDown");
    check("Down goes on from the remembered item: item 3, scrolled in", h.itemOf(h.mgr.FocusedNode) === 3 && h.itemOf(h.dom) === 3, `focused ${h.itemOf(h.mgr.FocusedNode)}`);
    // Home / End from a remembered item
    for (let y = h.scroll.ViewportOffsetY; y > -3000; y -= 8) { h.scroll.ScrollTo(0, y, 0); await h.frames(1); }
    check("scrolled away again: no focus", !h.mgr.FocusedNode && !h.dom);
    await h.key("End");
    check("End goes to the last item", h.itemOf(h.mgr.FocusedNode) === 299, `focused ${h.itemOf(h.mgr.FocusedNode)}`);
  }

  // 2. Tab (any other focus) forgets the remembered item
  {
    const h = make(300);
    await h.frames(4);
    h.focus(h.rowOf(2)!);
    for (let y = 0; y > -1500; y -= 6) { h.scroll.ScrollTo(0, y, 0); await h.frames(1); }
    const other = h.rowOf(40)!;
    h.focus(other); // Tab or a tap lands on another control
    h.mgr.NotifyFocused(undefined); // and leaves it
    for (let y = h.scroll.ViewportOffsetY; y < 0; y += 8) { h.scroll.ScrollTo(0, Math.min(0, y), 0); await h.frames(1); }
    await h.key("ArrowDown");
    check("after another focus the remembered item is forgotten", h.itemOf(h.mgr.FocusedNode) !== 3, `focused ${h.itemOf(h.mgr.FocusedNode)}`);
  }

  // 3. rows added above while the item is on screen: the focus follows the item
  {
    const h = make(100);
    await h.frames(4);
    h.focus(h.rowOf(5)!);
    h.setItems([{ n: -1 }, { n: -2 }, ...h.items]);
    await h.frames(6);
    check("added above: the focus follows item 5 to its new row", h.itemOf(h.mgr.FocusedNode) === 5 && h.itemOf(h.dom) === 5, `focused ${h.itemOf(h.mgr.FocusedNode)}`);
  }

  // 4. End from item 2: during the scroll to the last item, Enter after every frame activates item 2 (while its row still
  // shows it) or the last item, never the item a recycled row shows meanwhile; an arrow during the move goes on from its target
  {
    const h = make(300);
    await h.frames(4);
    h.focus(h.rowOf(2)!);
    activated.length = 0;
    SkiaAccessibilityManager.Key(h.dom!, "End");
    const wrongEnter: number[] = [];
    for (let f = 0; f < 60; f++) {
      await h.frames(1);
      if (h.dom) h.mgr.NotifyFocused(h.dom);
      activated.length = 0;
      h.enter();
      for (const n of activated) if (n !== 2 && n !== 299) wrongEnter.push(n);
    }
    check("End: Enter during the move never activates another item", wrongEnter.length === 0, `wrong ${[...new Set(wrongEnter)].join(",")}`);
    check("End: the last item has the focus", h.itemOf(h.mgr.FocusedNode) === 299, `focused ${h.itemOf(h.mgr.FocusedNode)}`);
    // Home, then Down while the move is still on the way
    if (h.dom) SkiaAccessibilityManager.Key(h.dom, "Home");
    await h.frames(2);
    await h.key("ArrowDown");
    check("an arrow during the move goes on from its target: Home then Down = item 1", h.itemOf(h.mgr.FocusedNode) === 1, `focused ${h.itemOf(h.mgr.FocusedNode)}`);
  }

  console.log(failures ? `FAIL ${failures}` : "OK");
  process.exit(failures ? 1 : 0);
})();

// a key that reaches the page while no overlay element has the focus: the canvas navigation handlers get it first
function navigate(k: string): boolean {
  const e = { code: k, key: k, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; }, target: null } as unknown as KeyboardEvent;
  for (const h of [...(KeyboardManager as unknown as { navigation: Set<(key: string, e: KeyboardEvent) => boolean> }).navigation]) if (h(k, e)) return true;
  return false;
}
