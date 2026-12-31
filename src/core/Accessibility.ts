import { KeyboardManager, type InputKey } from "./KeyboardManager";
import type { SkiaControl } from "./SkiaControl";
import { SKRect } from "./Types";

/** Controls with `AccessibilityModal` set, on every canvas (drawnui-cross 6av). Empty: no modal work at all. */
export const AccessibilityModals = new Set<SkiaControl>();

/** ARIA role constants (DrawnUi.Models.Aria) for `AccessibilityRole`. */
export const Aria = {
  // interactive widgets
  RoleButton: "button", RoleLink: "link", RoleCheckbox: "checkbox", RoleRadio: "radio", RoleSwitch: "switch",
  RoleSlider: "slider", RoleSpinButton: "spinbutton", RoleTextBox: "textbox", RoleSearchBox: "searchbox",
  RoleComboBox: "combobox", RoleListBox: "listbox", RoleOption: "option", RoleTab: "tab", RoleTabPanel: "tabpanel",
  RoleTabList: "tablist", RoleMenu: "menu", RoleMenuItem: "menuitem", RoleMenuItemCheckbox: "menuitemcheckbox",
  RoleMenuItemRadio: "menuitemradio", RoleScrollBar: "scrollbar",
  // structure & landmarks
  RoleText: "text", RoleHeading: "heading", RoleImg: "img", RoleList: "list", RoleListItem: "listitem",
  RoleSeparator: "separator", RoleProgressBar: "progressbar", RoleTooltip: "tooltip", RoleDialog: "dialog",
  RoleAlertDialog: "alertdialog", RoleStatus: "status", RoleAlert: "alert", RoleGroup: "group", RoleRegion: "region",
  RoleNavigation: "navigation", RoleMain: "main",
  // containers of items: with one of these roles a layout is an arrow-key group (IsCompositeRole)
  RoleGrid: "grid", RoleToolbar: "toolbar", RoleRadioGroup: "radiogroup", RoleMenuBar: "menubar",
  /** Removes the control from the accessibility tree even when a default role would apply (inner label of a button). */
  RolePresentation: "presentation",
  // live regions
  LivePolite: "polite", LiveAssertive: "assertive",
  /**
   * Container roles whose items the arrow keys walk (C# Aria.IsCompositeRole): a layout with one of them is one Tab stop,
   * its current item, and the arrow keys move between its items.
   */
  IsCompositeRole(role?: string): boolean {
    return role === "list" || role === "listbox" || role === "grid" || role === "toolbar" || role === "radiogroup"
      || role === "tablist" || role === "menu" || role === "menubar";
  },
  /**
   * Roles a user operates (C# Aria.IsInteractiveRole, as DrawnUi.Rust is_control_role): a node with one of them that
   * cannot take input is read as disabled (aria-disabled). C# also lists listbox and scrollbar; here a listbox is an
   * arrow-key group and groups are never disabled.
   */
  IsInteractiveRole(role?: string): boolean {
    return role === "button" || role === "link" || role === "checkbox" || role === "radio" || role === "switch"
      || role === "slider" || role === "spinbutton" || role === "textbox" || role === "searchbox" || role === "combobox"
      || role === "option" || role === "tab" || role === "menuitem" || role === "menuitemcheckbox" || role === "menuitemradio";
  },
  /**
   * The ARIA attribute that carries a node's pressed state (AccessibilityIsPressed) for its role (C#
   * Aria.PressedStateAttribute): browsers read a switch's state only from aria-checked.
   */
  PressedStateAttribute(role?: string): "aria-checked" | "aria-selected" | "aria-pressed" {
    return role === "checkbox" || role === "switch" || role === "radio" || role === "menuitemcheckbox" || role === "menuitemradio" ? "aria-checked"
      : role === "option" || role === "tab" ? "aria-selected" : "aria-pressed";
  },
} as const;

/** What the group logic reads from a layout and a scroll, by shape: core modules never import the controls (load order). */
interface GroupLayout {
  Type: string; Split: number; IsTemplated: boolean; ItemsSource?: readonly unknown[]; ChildrenFactory: { GetViewForIndex(index: number): SkiaControl | undefined };
  GetMasonryPlacement?(): { Index: number; Rect: { Left: number; Top: number; Bottom: number } }[];
}
interface GroupScroll { Content?: SkiaControl; ScrollToIndex(index: number, animate: boolean, option?: "Start" | "End"): void }
const asLayout = (c: SkiaControl): GroupLayout | undefined => ("ChildrenFactory" in c && "Split" in c ? c as unknown as GroupLayout : undefined);
type Carousel = SkiaControl & { IsCurrentSlide(slide: SkiaControl): boolean; TurnFromKey(key: InputKey): boolean };
const asCarousel = (c: SkiaControl): Carousel | undefined => ("IsCurrentSlide" in c && "TurnFromKey" in c ? c as Carousel : undefined);

/** On a slide of a SkiaCarousel that is not its current one. */
function InOtherSlide(control: SkiaControl): boolean {
  for (let slide: SkiaControl | undefined = control; slide?.Parent; slide = slide.Parent) {
    const c = asCarousel(slide.Parent);
    if (c && !c.IsCurrentSlide(slide)) return true;
  }
  return false;
}

const asScroll = (c: SkiaControl): GroupScroll | undefined => ("ScrollToIndex" in c && "ViewportOffsetY" in c ? c as unknown as GroupScroll : undefined);

/**
 * The value of a range control (a slider, a progress bar): what a screen reader reads and adjusts (drawnui-cross 6c,
 * C# AccessibilityValue): aria-valuenow / min / max, and aria-valuetext when Text is not empty ("65%", "20 – 80").
 */
export interface AccessibilityValue { Now: number; Min: number; Max: number; Step: number; Text: string }

/** One entry of the accessibility snapshot (DrawnUi AccessibilityNode). Rect is CSS pixels relative to the canvas. */
export interface AccessibilityNode {
  Id: number;
  Label?: string;
  Hint?: string;
  Role: string;
  Rect: SKRect;
  CanInteract: boolean;
  /** A role a user operates (Aria.IsInteractiveRole) that cannot take input: aria-disabled, no tab stop. */
  Disabled: boolean;
  IsPressed?: boolean;
  /** A control that opens something (a menu title): open or closed (aria-expanded); undefined when it opens nothing. */
  Expanded?: boolean;
  Live?: string;
  Source: SkiaControl;
  /** A range control's value (aria-valuenow / min / max / valuetext); its name stays the app's label. */
  Value?: AccessibilityValue;
  /** The typed text of a text field (its value; the name stays its label or placeholder); never a password's. */
  Text?: string;
}

/**
 * Mirrors DrawnUi SkiaAccessibilityManager: registry of accessible controls + a rate-limited snapshot
 * (at most one rebuild per MinUpdateIntervalMs, taken at frame end) that the DOM overlay renders.
 * Detached / hidden / far-off-canvas controls drop out of the snapshot on the next rebuild, so nothing has
 * to unregister explicitly; positions follow scrolling because rects are read from the arranged DrawingRect.
 */
export class SkiaAccessibilityManager {
  private readonly nodes = new Set<SkiaControl>();
  private dirty = false;
  private lastRebuild = -Infinity;
  private pending = 0;
  private readonly changed = new Set<() => void>();
  private readonly liveUpdated = new Set<(node: SkiaControl) => void>();
  private readonly keyboardFocusRequested = new Set<(node: SkiaControl | undefined) => void>();

  /** Minimum milliseconds between snapshot rebuilds. */
  MinUpdateIntervalMs = 1000;
  Snapshot: AccessibilityNode[] = [];
  /** The control with the keyboard and screen-reader focus; every change raises OnFocusChanged. */
  get FocusedNode(): SkiaControl | undefined { return this.focusedNode; }
  set FocusedNode(node: SkiaControl | undefined) {
    if (this.focusedNode === node) return;
    this.focusedNode = node;
    for (const cb of [...this.focusChanged]) cb(node);
  }
  private focusedNode?: SkiaControl;
  private readonly focusChanged = new Set<(node: SkiaControl | undefined) => void>();
  /**
   * The keyboard and screen-reader focus moved, to `node` or to nothing (C# FocusChanged, Rust
   * on_accessibility_focus_changed): an app lights the menu row the keyboard is on. Returns the unsubscribe function.
   */
  OnFocusChanged(cb: (node: SkiaControl | undefined) => void): () => void { this.focusChanged.add(cb); return () => this.focusChanged.delete(cb); }

  /** Subscribes to snapshot changes; returns the unsubscribe function. */
  OnChanged(cb: () => void): () => void { this.changed.add(cb); return () => this.changed.delete(cb); }
  /** Fired immediately (bypassing the rate limit) when a live-region node's value changes. */
  OnLiveRegionUpdated(cb: (node: SkiaControl) => void): () => void { this.liveUpdated.add(cb); return () => this.liveUpdated.delete(cb); }

  /**
   * Keyboard focus moved by the manager itself (arrow keys in a group): the overlay moves DOM focus to that node's
   * element (C# KeyboardFocusRequested). Returns the unsubscribe function.
   */
  OnKeyboardFocusRequested(cb: (node: SkiaControl | undefined) => void): () => void { this.keyboardFocusRequested.add(cb); return () => this.keyboardFocusRequested.delete(cb); }

  NotifyFocused(node?: SkiaControl): void {
    if (this.FocusedNode === node) return;
    if (node) this.Forget(); // Tab, a tap or the app moved the focus: the item that lost its row is forgotten
    this.NoteFocus(node);
    this.FocusedNode = node;
  }

  /**
   * Enter / Space from keyboard navigation or a screen reader: activates the node only while a tap could reach it
   * (AccessibilityCanInteract), the rule every head applies.
   */
  static Activate(node?: SkiaControl): boolean {
    if (!node || !node.AccessibilityCanInteract) return false;
    node.OnAccessibilityActivated();
    node.Superview?.AccessibilityManager.ForceRebuildOnNextFrame(); // a screen reader reads the new state right back
    return true;
  }

  /**
   * Arrow keys, Home / End, PageUp / PageDown for the node in keyboard focus: the control gets them first, only while a
   * pan could reach it (a slider steps its value); keys it does not use move keyboard focus between the items of the
   * group around it (MoveInGroup). True when the key was used.
   */
  static Key(node: SkiaControl | undefined, key: InputKey): boolean {
    if (!node) return false;
    if (node.CanReceiveGesture("Panning") && node.OnAccessibilityKey(key)) {
      node.Superview?.AccessibilityManager.ForceRebuildOnNextFrame(); // the new value is read right back, not a second later
      return true;
    }
    if (node.Superview?.AccessibilityManager.MoveInGroup(node, key)) return true;
    // arrows that neither the control nor its group use turn the carousel around it; focus goes to the slide that comes
    for (let p = node.Parent; p; p = p.Parent) { const c = asCarousel(p); if (c?.TurnFromKey(key)) return true; }
    return false;
  }

  /** A carousel turned for the keyboard: at the end of the frame that draws its new slide, focus goes to its first stop. */
  FocusSlideOf(carousel: SkiaControl): void { this.slideFocus = carousel; this.slideFocusDeadline = performance.now() + 3000; }
  private slideFocus?: SkiaControl;
  private slideFocusDeadline = 0;
  private ProcessSlideFocus(scale: number, w: number, h: number, requestFrame: () => void): void {
    const carousel = this.slideFocus!;
    if (carousel.IsDisposed || performance.now() > this.slideFocusDeadline) { this.slideFocus = undefined; return; }
    this.Rebuild(scale, w, h);
    const first = this.Snapshot.find((n) => n.Source !== carousel && IsInside(n.Source, carousel) && n.CanInteract && this.IsTabStop(n.Source));
    if (!first) { requestFrame(); return; }
    this.slideFocus = undefined;
    this.Focus(first.Source);
  }

  // ---- arrow-key groups (C# SkiaAccessibilityManager, "Arrow-key groups") ----

  /** Last focused node of each group: where Tab enters the group. */
  private readonly groupFocus = new WeakMap<SkiaControl, SkiaControl>();
  private groupRequest?: { Group: SkiaControl; Scroll?: GroupScroll; Index: number; Step: number; Deadline: number; ScrollIssued: boolean; Activate?: boolean };

  /**
   * Enter / Space on `node` from the keyboard: while the keyboard is still on its way to another item of the same group
   * (End, Home, a far arrow jump), the activation goes to that item once it has the focus.
   */
  ActivateFromKeyboard(node: SkiaControl): boolean {
    const r = this.groupRequest;
    if (r && IsInside(node, r.Group)) { r.Activate = true; node.Superview?.Update(); return true; }
    return SkiaAccessibilityManager.Activate(node);
  }

  /**
   * The arrow-key group around `control`: its nearest ancestor with a composite role (Aria.IsCompositeRole, e.g.
   * Aria.RoleList on a SkiaStack), and the item of that group holding the control (one of its children, a cell).
   */
  static TryFindGroup(control: SkiaControl): { Group: SkiaControl; Item: SkiaControl; Holder: SkiaControl } | undefined {
    const path: SkiaControl[] = [];
    for (let child = control, parent = control.Parent; parent; child = parent, parent = parent.Parent) {
      path.push(child);
      if (!Aria.IsCompositeRole(parent.AccessibilityRole)) continue;
      // drawnui-cross 6ao: the role may sit on a wrapper (a menu shape around a column of lines); the items are the
      // children of the control that holds them, found down the path through single children that are not nodes
      let holder = parent, k = path.length - 1;
      while (k > 0 && ViewsOf(holder).length === 1 && !IsInteractiveNode(path[k])) { holder = path[k]; k--; }
      return { Group: parent, Item: path[k], Holder: holder };
    }
    return undefined;
  }

  /** Remembers where keyboard focus is inside its group, so the next Tab into the group lands there. */
  private NoteFocus(node?: SkiaControl): void {
    const found = node && SkiaAccessibilityManager.TryFindGroup(node);
    if (found) this.groupFocus.set(found.Group, node!);
  }

  /**
   * Whether Tab / Shift+Tab stop on this node. A group of items is one Tab stop, like a native list: its current item
   * (the one keyboard focus last had there, else the group's first usable node) plus the controls inside that same
   * item; the arrow keys move between items. Every node outside a group is a stop.
   */
  IsTabStop(node: SkiaControl): boolean {
    // an open popup window keeps the keyboard: Tab never leaves it, as with native menus
    const scope = this.KeyboardScope;
    if (scope) { let c: SkiaControl | undefined = node; while (c && c !== scope) c = c.Parent; if (!c) return false; }
    const found = SkiaAccessibilityManager.TryFindGroup(node);
    if (!found) return true;
    let stopItem: SkiaControl | undefined;
    const remembered = this.groupFocus.get(found.Group);
    const current = remembered && !remembered.IsDisposed && remembered.AccessibilityCanInteract && this.Snapshot.some((n) => n.Source === remembered)
      ? SkiaAccessibilityManager.TryFindGroup(remembered) : undefined;
    if (current && current.Group === found.Group) stopItem = current.Item;
    else {
      for (const n of this.Snapshot) {
        if (!n.Source.AccessibilityCanInteract) continue;
        const g = SkiaAccessibilityManager.TryFindGroup(n.Source);
        if (g && g.Group === found.Group) { stopItem = g.Item; break; }
      }
    }
    return !stopItem || stopItem === found.Item;
  }

  /**
   * Moves keyboard focus between the items of the group around `focused`, by item index like a native list: Down / Up in
   * a Column, Right / Left in a Row, all four in a Wrap, a Grid or a Split layout (Up / Down by one row), Home / End to the
   * first / last item, PageDown / PageUp by one viewport of the scroll around it. The ends stop the arrows, unless the group has KeyboardWrap. The target is the
   * item itself when it is an interactive node, else its first interactive node; items the pointer cannot use are
   * skipped. An item not realized (recycled cells) is scrolled in with ScrollToIndex when the group is the scroll's
   * content, and focused once drawn. True when the key belongs to the group.
   */
  MoveInGroup(focused: SkiaControl, key: InputKey): boolean {
    const found = SkiaAccessibilityManager.TryFindGroup(focused);
    if (!found) return false;
    const { Holder: group, Item: item } = found;
    // a menu, list or radio group whose items are not the children of one layout (a panel with a title, a divider and
    // columns of items): its items in reading order, one after another (drawnui-cross 6ao rule 1b, as DrawnUi.Rust)
    const role = found.Group.AccessibilityRole;
    const linear = role === Aria.RoleMenu || role === Aria.RoleMenuBar || role === Aria.RoleList || role === Aria.RoleListBox || role === Aria.RoleRadioGroup;
    const holdsMany = (child: SkiaControl) => this.Snapshot.filter((n) => n.CanInteract && IsInside(n.Source, child)).length > 1;
    if (linear && item !== focused && ViewsOf(group).some(holdsMany)) {
      const items = this.Snapshot.filter((n) => n.CanInteract && SkiaAccessibilityManager.TryFindGroup(n.Source)?.Group === found.Group).map((n) => n.Source);
      const current = items.indexOf(focused);
      if (current < 0) return false;
      const n = items.length, wrap = found.Group.KeyboardWrap || group.KeyboardWrap;
      const target = key === "ArrowDown" || key === "ArrowRight" ? (wrap ? (current + 1) % n : Math.min(current + 1, n - 1))
        : key === "ArrowUp" || key === "ArrowLeft" ? (wrap ? (current - 1 + n) % n : Math.max(current - 1, 0))
        : key === "Home" ? 0 : key === "End" ? n - 1 : -1;
      if (target < 0) return false;
      if (target !== current) { this.RequestKeyboardFocus(items[target]); found.Group.Superview?.Update(); }
      return true;
    }
    const current = this.groupRequest?.Group === group ? this.groupRequest.Index : IndexOf(group, item);
    return this.MoveByIndex(found.Group, group, item, current, key);
  }

  /** The key moves keyboard focus from item `current` of `group` (`item`: its row, when it has one). */
  private MoveByIndex(outer: SkiaControl, group: SkiaControl, item: SkiaControl | undefined, current: number, key: InputKey): boolean {
    const found = { Group: outer };
    const scroll = FindScroll(group), axis = AxisOf(group), count = ItemCount(group);
    if (current < 0 || count < 1) return false;
    const row = axis === "Both" ? RowLength(group) : 1;
    const vertical = axis !== "Horizontal";
    const page = () => { const at = item ?? FirstRealized(group); return at ? PageSize(scroll!, at, vertical) * row : 1; };
    let target: number, step: number;
    const layout = asLayout(group), masonry = layout?.Type === "Masonry" ? MasonryTarget(layout, current, key, scroll) : undefined;
    if (masonry !== undefined) { target = masonry; step = key === "ArrowDown" || key === "ArrowRight" || key === "PageDown" ? 1 : -1; }
    else if ((key === "ArrowDown" && axis === "Vertical") || (key === "ArrowRight" && axis !== "Vertical")) { target = current + 1; step = 1; }
    else if ((key === "ArrowUp" && axis === "Vertical") || (key === "ArrowLeft" && axis !== "Vertical")) { target = current - 1; step = -1; }
    else if (key === "ArrowDown" && axis === "Both") { target = Math.min(count - 1, current + row); step = 1; }
    else if (key === "ArrowUp" && axis === "Both") { target = Math.max(0, current - row); step = -1; }
    else if (key === "Home") { target = 0; step = 1; }
    else if (key === "End") { target = count - 1; step = -1; }
    else if (key === "PageDown" && scroll) { target = Math.min(count - 1, current + page()); step = 1; }
    else if (key === "PageUp" && scroll) { target = Math.max(0, current - page()); step = -1; }
    else return false;
    // KeyboardWrap on the group: the arrows go round, the last item to the first and back
    if ((target < 0 || target >= count) && key.startsWith("Arrow") && (found.Group.KeyboardWrap || group.KeyboardWrap)) target = target < 0 ? count - 1 : 0;
    if (target < 0 || target >= count || target === current) return true; // at the end of the group nothing happens, the key still belongs to it
    this.groupRequest = { Group: group, Scroll: scroll, Index: target, Step: step, Deadline: performance.now() + 3000, ScrollIssued: false };
    group.Superview?.Update(); // resolved at the end of the next frame, together with the snapshot
    return true;
  }

  // ---- keyboard focus moved by popup windows (drawnui-cross 6ao rule 2, and back to the opener on close) ----

  private focusRequest?: SkiaControl;
  private popupFocusRoot?: SkiaControl;
  private focusAnyInside = false;
  private popupFocusDeadline = 0;

  /** The keyboard goes to this control at the end of the next frame (a popup closed: back to what opened it). */
  RequestKeyboardFocus(control: SkiaControl): void {
    if (this.appFocusThisFrame) return;
    this.focusRequest = control;
    this.focusRequestDeadline = performance.now() + SkiaAccessibilityManager.FocusRequestWaitMs;
  }
  /**
   * How long a keyboard focus request waits for its control to take input again (drawnui-cross 6bs): an app that shows
   * the opener of a dialog again only once the dialog is gone (a HUD hidden under it) still gets the keyboard back there.
   */
  static FocusRequestWaitMs = 1000;
  private focusRequestDeadline = 0;

  private appFocus?: SkiaControl;
  private appFocusDeadline = 0;
  private appFocusThisFrame = false; // until the frame end: the app said where the focus goes, the library's moves give way
  private clearFocusRequest = false;
  /**
   * App code moves the keyboard and screen-reader focus at the end of the next frame (C# DrawnView.SetAccessibilityFocus,
   * Rust `Cx::set_accessibility_focus`), for a custom menu that moves its highlight: to `control`, which gets it once
   * drawn, within 3 seconds. It wins over the library's own moves in the same frame (a group's arrow move, a closed popup
   * window giving the keyboard back to its opener); undefined cancels a move still waiting, the focus stays where it is.
   * The focus ring shows only if the keyboard is in use (the browser's focus-visible).
   */
  SetAccessibilityFocus(control?: SkiaControl): void {
    this.appFocusThisFrame = true;
    this.focusRequest = undefined;
    this.groupRequest = undefined;
    this.appFocus = control;
    this.appFocusDeadline = performance.now() + 3000;
    control?.Superview?.Update();
  }

  /**
   * No drawn control keeps the keyboard and screen-reader focus (C# KeyboardFocusNode = null): at the end of the next
   * frame the DOM focus goes back to the canvas and the keys belong to the app again.
   */
  ClearKeyboardFocus(): void { this.appFocus = undefined; this.clearFocusRequest = true; this.Forget(); }

  // ---- focus in a recycled list belongs to the item (drawnui-cross, same rule in every engine) ----
  /** The item of a recycled list that had the keyboard focus when its row was given to another item. */
  private remembered?: { Group: SkiaControl; Holder: SkiaControl; Item: unknown };

  /** The templated list item behind `node`: the group, the layout holding the rows, and the item the row shows. */
  private static ItemFocus(node: SkiaControl): { Group: SkiaControl; Holder: SkiaControl; Item: unknown; Index: number; Count: number } | undefined {
    const found = SkiaAccessibilityManager.TryFindGroup(node);
    if (!found || !asLayout(found.Holder)?.IsTemplated || found.Item.BindingContext === undefined) return undefined;
    return { Group: found.Group, Holder: found.Holder, Item: found.Item.BindingContext, Index: found.Item.ContextIndex, Count: asLayout(found.Holder)?.ItemsSource?.length ?? 0 };
  }

  private focusItem?: { Group: SkiaControl; Holder: SkiaControl; Item: unknown; Index: number; Count: number; Node: SkiaControl };

  /**
   * Frame end: the focused row of a recycled list still shows the item it was focused for. When the row got another item,
   * the focus follows the item to the row now showing it (rows added above), else the row loses the focus, the page
   * focus too, and the item is remembered for the next arrow key. No other row takes the focus, nothing scrolls.
   */
  private CheckFocusedItem(scale: number, w: number, h: number): void {
    const node = this.FocusedNode;
    if (!node) return;
    if (this.focusItem?.Node !== node) { const f = SkiaAccessibilityManager.ItemFocus(node); this.focusItem = f && { ...f, Node: node }; }
    const tracked = this.focusItem;
    if (!tracked) return;
    const cell = SkiaAccessibilityManager.TryFindGroup(node)?.Item;
    if (cell && cell.BindingContext === tracked.Item && !node.IsDisposed) return;
    this.focusItem = undefined;
    const source = asLayout(tracked.Holder)?.ItemsSource;
    let index = source?.indexOf(tracked.Item) ?? -1;
    // its item object was replaced (a new object for the same row, immutable state; nothing added or removed): the row at
    // the same index keeps it
    if (index < 0 && source && source.length === tracked.Count && tracked.Index >= 0 && tracked.Index < source.length) index = tracked.Index;
    // a keyboard move on the way (End, Page): the target takes the focus once drawn, the old row only lets it go
    const moving = this.groupRequest?.Group === tracked.Holder;
    const row = index >= 0 && !moving ? ItemAt(tracked.Holder, index) : undefined;
    const target = row && IsDrawn(row) ? FindTarget(row) : undefined;
    if (target) { this.FocusFromKeyboard(target, scale, w, h); return; }
    this.FocusedNode = undefined;
    for (const cb of this.keyboardFocusRequested) cb(undefined);
    this.dirty = true;
    if (index >= 0 || moving) this.Remember({ Group: tracked.Group, Holder: tracked.Holder, Item: index >= 0 ? source![index] : tracked.Item });
  }

  private Remember(item: { Group: SkiaControl; Holder: SkiaControl; Item: unknown }): void {
    if (!this.remembered) KeyboardManager.SubscribeNavigation(this.onRememberedKey);
    this.remembered = item;
  }

  private Forget(): void {
    if (!this.remembered) return;
    this.remembered = undefined;
    KeyboardManager.UnsubscribeNavigation(this.onRememberedKey);
  }

  /** Keys while the remembered item has no row: the arrows, Home, End and Page go on from it; Enter and Space act only on a move's target. */
  private readonly onRememberedKey = (key: InputKey, e: KeyboardEvent): boolean => {
    const r = this.remembered;
    if (!r || KeyboardManager.IsOwnedByElement(e) || e.defaultPrevented) return false;
    if (r.Holder.IsDisposed) { this.Forget(); return false; }
    const pending = this.groupRequest?.Group === r.Holder ? this.groupRequest.Index : -1; // an arrow during a move goes on from its target
    // Enter / Space during a move (End, then Enter at once): it acts on the item the keyboard is moving to
    if (pending >= 0 && (e.key === "Enter" || e.key === " ")) { this.groupRequest!.Activate = true; e.preventDefault(); return true; }
    const index = pending >= 0 ? pending : asLayout(r.Holder)?.ItemsSource?.indexOf(r.Item) ?? -1;
    if (index < 0) { this.Forget(); return false; } // the item was removed from the list
    if (!this.MoveByIndex(r.Group, r.Holder, undefined, index, key)) return false;
    this.Forget();
    e.preventDefault();
    return true;
  };

  private ProcessAppFocus(scale: number, w: number, h: number, requestFrame: () => void): void {
    const wanted = this.appFocus!;
    if (wanted.IsDisposed || performance.now() > this.appFocusDeadline) { this.appFocus = undefined; return; }
    this.Rebuild(scale, w, h);
    if (!this.Snapshot.some((n) => n.Source === wanted)) { requestFrame(); return; } // not drawn yet: look again next frame
    this.appFocus = undefined;
    this.Focus(wanted);
  }

  private popupScope?: SkiaControl;
  /**
   * While set, Tab stays inside this control: only its nodes are Tab stops and Tab / Shift+Tab go round them: the top
   * popup window that takes input (a menu, a dropdown; set by the canvas), else the active modal.
   */
  get KeyboardScope(): SkiaControl | undefined { return this.popupScope ?? this.ActiveModal; }
  set KeyboardScope(v: SkiaControl | undefined) { this.popupScope = v; }

  // ---- modal accessibility scope (drawnui-cross 6av, C# AccessibilityModal) ----

  /** The modal that accessibility is limited to: the topmost `AccessibilityModal` control that shows. Undefined when none. */
  ActiveModal?: SkiaControl;

  /**
   * The node the overlay names the active modal after (drawnui-cross 6bs): the modal's own when it has a name, else the
   * first named dialog inside it, so a nameless popup host around a dialog reads as that one dialog, not as two.
   */
  get ActiveModalNode(): AccessibilityNode | undefined {
    const modal = this.ActiveModal;
    if (!modal) return undefined;
    const own = this.Snapshot.find((n) => n.Source === modal);
    if (own?.Label) return own;
    return this.Snapshot.find((n) => (n.Role === Aria.RoleDialog || n.Role === Aria.RoleAlertDialog) && !!n.Label && n.Source !== modal && IsInside(n.Source, modal)) ?? own;
  }
  // where the keyboard was when each modal became active, to go back there when it goes
  private readonly modalReturns = new Map<SkiaControl, SkiaControl>();

  /** A control behind the active modal (not in it, not in a popup window over it): no focus for navigation. */
  IsOutsideModal(control: SkiaControl): boolean {
    const modal = this.ActiveModal;
    return !!modal && !IsInside(control, modal) && TopRoot(control) === TopRoot(modal);
  }

  /** Frame end, only while some control is flagged modal or one was active: follows the top modal. */
  private UpdateActiveModal(): void {
    let next: SkiaControl | undefined;
    for (const m of AccessibilityModals) {
      if (m.IsDisposed || !m.IsVisible || m.Opacity <= 0 || AccessibilityManagerHiddenByAncestor(m)
        || m.Superview?.AccessibilityManager !== this || !IsDrawn(m)
        || InClosedDrawer(m, m.GetAccessibilityPixelRect())) continue; // a sheet always flagged modal counts once it slides in
      if (!next || IsDrawnAbove(m, next)) next = m;
    }
    const previous = this.ActiveModal;
    if (previous === next) return;
    this.ActiveModal = next;
    this.ForceRebuildOnNextFrame(); // readers and Tab switch to the new scope in this frame
    const keyboard = this.FocusedNode;
    const back = previous && this.modalReturns.get(previous);
    if (previous) this.modalReturns.delete(previous);
    // back unless the keyboard went elsewhere meanwhile; a keyboard node that left with the modal (disposed, detached) was in it
    const leftWithIt = !!keyboard && (keyboard.IsDisposed || !keyboard.Superview);
    const fromPrevious = !!back && (!keyboard || leftWithIt || IsInside(keyboard, previous!));
    if (next) {
      // the keyboard is in use: into the modal, and back to `from` when it goes. A dialog handing over to another (How to
      // play, then Paused) passes its own return on, in the same frame or while that return is still waiting (6bs).
      const waiting = this.focusRequest && !this.focusRequest.IsDisposed && !IsInside(this.focusRequest, next) ? this.focusRequest : undefined;
      const from = fromPrevious ? back : waiting ?? (keyboard && !leftWithIt && !IsInside(keyboard, next) ? keyboard : undefined);
      if (from) {
        this.modalReturns.set(next, from);
        this.popupFocusRoot = next; this.focusAnyInside = true; this.popupFocusDeadline = performance.now() + SkiaAccessibilityManager.FocusRequestWaitMs;
        if (from === this.focusRequest) this.focusRequest = undefined;
      }
    }
    if (fromPrevious && (!next || IsInside(back!, next))) this.RequestKeyboardFocus(back!);
  }

  /** The Tab stop after (or before) `from` in reading order; inside a KeyboardScope it goes round, never leaving. */
  NextTabStop(from: SkiaControl | undefined, forward: boolean): SkiaControl | undefined {
    const stops = this.Snapshot.filter((n) => n.CanInteract && this.IsTabStop(n.Source)).map((n) => n.Source);
    if (stops.length === 0) return undefined;
    let current = from ? stops.indexOf(from) : -1;
    if (current < 0) {
      // a node in focus that is no stop any more (a button that disabled itself): from its place in the page
      const order = this.Snapshot.map((n) => n.Source);
      const place = from ? order.indexOf(from) : -1;
      if (place >= 0) {
        let before = -1;
        for (let i = 0; i < stops.length; i++) { const at = order.indexOf(stops[i]); if (at >= 0 && at < place) before = i; }
        current = forward ? before : before + 1;
      } else current = forward ? -1 : stops.length;
    }
    const next = forward ? current + 1 : current - 1;
    if (this.KeyboardScope) return stops[(next + stops.length) % stops.length];
    return next >= 0 && next < stops.length ? stops[next] : undefined;
  }

  /**
   * Tab and Shift+Tab through a templated list whose cells are made on demand (DrawnUi.Net ac70a1d9): from a cell the
   * keyboard goes to the next (previous) item, scrolled in and focused once drawn, unless the next stop is in the same
   * cell; at the list's end it leaves the list. Entering the list it goes to its first (last) item. The overlay's DOM order
   * lags the cells made while the list scrolls, so inside a list the browser's own Tab order is not used. True when it
   * took the key.
   */
  TabThroughList(from: SkiaControl, forward: boolean): boolean {
    if (this.KeyboardScope) return false;
    const next = this.NextTabStop(from, forward);
    const here = TemplatedCellOf(from), there = next ? TemplatedCellOf(next) : undefined;
    let list: SkiaControl, target: number;
    if (here) {
      const step = forward ? 1 : -1;
      if (there && there.Cell === here.Cell) return false; // the next stop is in the same cell: the usual order
      // a Tab while the previous one is still scrolling its item in goes on from that item (as the arrow keys)
      const pending = this.groupRequest?.Group === here.List ? this.groupRequest.Index : undefined;
      list = here.List; target = (pending ?? here.Cell.ContextIndex) + step;
    } else if (there) {
      list = there.List; target = forward ? 0 : ItemCount(list) - 1;
      if (there.Cell.ContextIndex === target) return false;
    } else return false;
    // a list with a group role (Aria.RoleList, a grid...) is one Tab stop: its rows are reached with the arrows
    const group = SkiaAccessibilityManager.TryFindGroup(here ? from : next!)?.Group;
    if (group && (group === list || IsInside(list, group))) return false;
    if (target < 0 || target >= ItemCount(list)) return false;
    this.groupRequest = { Group: list, Scroll: FindScroll(list), Index: target, Step: forward ? 1 : -1, Deadline: performance.now() + 3000, ScrollIssued: false };
    list.Superview?.Update();
    return true;
  }

  /**
   * A popup window just opened: at the end of the frame that draws it, the keyboard goes to its arrow-key group's current
   * choice (a checked radio, menuitemradio, option or tab), else to its first interactive item, however it was opened.
   */
  FocusOpenedPopup(root: SkiaControl): void { this.popupFocusRoot = root; this.focusAnyInside = false; this.popupFocusDeadline = performance.now() + SkiaAccessibilityManager.FocusRequestWaitMs; }

  private ProcessFocusRequests(scale: number, w: number, h: number, requestFrame: () => void): void {
    const request = this.focusRequest, root = this.popupFocusRoot;
    this.focusRequest = this.popupFocusRoot = undefined;
    if (root && !root.IsDisposed && root.Superview) {
      this.Rebuild(scale, w, h);
      const inside = (c: SkiaControl) => { for (let p: SkiaControl | undefined = c; p; p = p.Parent) if (p === root) return true; return false; };
      const choice = (role: string) => role === Aria.RoleRadio || role === Aria.RoleMenuItemRadio || role === "option" || role === "tab";
      // a popup: the items of its arrow-key group; a modal: its first control that takes input
      // never the modal layer itself (a backdrop that closes it on a tap): the overlay gives it no element to focus
      const items = this.Snapshot.filter((n) => n.CanInteract && n.Source !== root && inside(n.Source) && (this.focusAnyInside || SkiaAccessibilityManager.TryFindGroup(n.Source)));
      const target = items.find((n) => n.IsPressed === true && choice(n.Role)) ?? items[0];
      if (target) { this.FocusFromKeyboard(target.Source, scale, w, h); return; }
      // a modal with nothing to take input yet (its buttons show a moment later): looked at again on the next frames, for a moment
      if (this.focusAnyInside && performance.now() < this.popupFocusDeadline) { this.popupFocusRoot = root; this.focusRequest ??= request; requestFrame(); return; }
    }
    if (!request || request.IsDisposed || !request.Superview) return;
    if (request.AccessibilityCanInteract) this.FocusFromKeyboard(request, scale, w, h);
    // not taking input yet (shown again only after a dialog closed): asked again on the next frames, for a moment
    else if (performance.now() < this.focusRequestDeadline) { this.focusRequest = request; requestFrame(); }
  }

  /** Frame end: focus the requested item once it is drawn, skipping items that cannot take input. */
  private ProcessGroupFocus(scale: number, w: number, h: number, requestFrame: () => void): void {
    const request = this.groupRequest;
    if (!request) return;
    const cell = ItemAt(request.Group, request.Index);
    if (cell && IsDrawn(cell)) {
      const node = FindTarget(cell);
      if (node) { this.groupRequest = undefined; this.FocusFromKeyboard(node, scale, w, h); if (request.Activate) SkiaAccessibilityManager.Activate(node); return; }
      // this item cannot take input: go on to the next one in the same direction
      request.Index += request.Step;
      if (request.Index < 0 || request.Index >= ItemCount(request.Group)) { this.groupRequest = undefined; return; }
      request.Deadline = performance.now() + 3000;
      request.ScrollIssued = false;
    } else if (performance.now() > request.Deadline || request.Group.IsDisposed) { this.groupRequest = undefined; return; }
    if (!request.ScrollIssued) {
      request.ScrollIssued = true;
      const next = ItemAt(request.Group, request.Index);
      if ((!next || !IsDrawn(next)) && request.Scroll && request.Scroll.Content === request.Group) {
        request.Scroll.ScrollToIndex(request.Index, true, request.Step > 0 ? "End" : "Start");
      }
    }
    requestFrame(); // keep frames coming until the item is drawn
  }

  private FocusFromKeyboard(node: SkiaControl, scale: number, w: number, h: number): void {
    this.Rebuild(scale, w, h); // the overlay looks the node up in the snapshot: make sure it is there now
    this.Focus(node);
  }

  private Focus(node: SkiaControl): void {
    this.Forget();
    this.NoteFocus(node);
    this.FocusedNode = node;
    for (const cb of this.keyboardFocusRequested) cb(node);
  }

  Register(node: SkiaControl): void { this.nodes.add(node); this.dirty = true; }

  NotifyUpdated(node: SkiaControl): void {
    if (!this.nodes.has(node)) return;
    this.dirty = true;
    if (node.AccessibilityLive) for (const cb of this.liveUpdated) cb(node);
  }

  /** What the last snapshot says for each live region, to rebuild on the next frame when that changes. */
  private readonly liveSaid = new Map<SkiaControl, string>();
  private LiveChanged(): boolean {
    for (const [control, said] of this.liveSaid) if (!control.IsDisposed && (control.AccessibilityLabel ?? "") !== said) return true;
    return false;
  }

  ForceRebuildOnNextFrame(): void { this.lastRebuild = -Infinity; this.dirty = true; }

  /** The scrolls moving the keyboard's control into view, and when each was asked (FollowScroll). */
  private readonly following = new Map<{ IsScrolling: boolean }, number>();
  /**
   * Scrolls are bringing the keyboard's control into view: every frame they draw rebuilds the overlay until each has
   * stopped, so the overlay's rects are where the controls are and the controls they bring near are there for the next
   * Tab (the timed rebuild could come a second later, and Tab would fall out of the canvas).
   */
  FollowScroll(scrolls: { IsScrolling: boolean }[]): void {
    const now = performance.now();
    for (const s of scrolls) this.following.set(s, now);
    if (scrolls.length) this.dirty = true;
  }

  Unregister(node: SkiaControl): void {
    if (this.nodes.delete(node)) { node.OnAccessibilityUnregistered(); this.dirty = true; }
  }

  UnregisterSubtree(root: SkiaControl): void {
    for (const n of Array.from(this.nodes)) {
      let c: SkiaControl | undefined = n;
      while (c && c !== root) c = c.Parent;
      if (c) this.Unregister(n);
    }
  }

  /**
   * Called by Canvas at the end of every drawn frame. Rebuilds when something was invalidated, and at most once
   * per MinUpdateIntervalMs otherwise (keeps rects in sync with scrolling); notifies only when the snapshot differs.
   */
  OnFrameEnd(scale: number, canvasWidthPx: number, canvasHeightPx: number, requestFrame: () => void): void {
    if (AccessibilityModals.size > 0 || this.ActiveModal) this.UpdateActiveModal();
    this.CheckFocusedItem(scale, canvasWidthPx, canvasHeightPx);
    this.ProcessGroupFocus(scale, canvasWidthPx, canvasHeightPx, requestFrame);
    if (this.clearFocusRequest) {
      this.clearFocusRequest = false;
      this.FocusedNode = undefined;
      for (const cb of this.keyboardFocusRequested) cb(undefined);
    }
    if (this.appFocus) this.ProcessAppFocus(scale, canvasWidthPx, canvasHeightPx, requestFrame);
    if (this.slideFocus && !this.appFocus) this.ProcessSlideFocus(scale, canvasWidthPx, canvasHeightPx, requestFrame);
    if (this.focusRequest || this.popupFocusRoot) this.ProcessFocusRequests(scale, canvasWidthPx, canvasHeightPx, requestFrame);
    this.appFocusThisFrame = false;
    if (this.nodes.size === 0 && this.Snapshot.length === 0) return;
    const now = performance.now();
    if (this.following.size > 0) {
      this.Rebuild(scale, canvasWidthPx, canvasHeightPx);
      // a scroll is followed until it stopped (its animation starts with the next frame; 3 s at most)
      for (const [s, at] of this.following) if ((!s.IsScrolling && now - at > 50) || now - at > 3000) this.following.delete(s);
      return;
    }
    const wait = this.MinUpdateIntervalMs - (now - this.lastRebuild);
    // a live region whose text changed is read on the next frame, not at the next timed rebuild (accessibility-plan B2)
    if (wait > 0 && this.liveSaid.size > 0 && this.LiveChanged()) { this.Rebuild(scale, canvasWidthPx, canvasHeightPx); return; }
    if (wait > 0) {
      // rate-limited: rendering is on demand, so make sure a frame comes back once the interval has passed
      if (!this.pending) this.pending = window.setTimeout(() => { this.pending = 0; requestFrame(); }, wait);
      return;
    }
    this.Rebuild(scale, canvasWidthPx, canvasHeightPx);
  }

  private Rebuild(scale: number, canvasWidthPx: number, canvasHeightPx: number): void {
    this.dirty = false;
    this.lastRebuild = performance.now();

    let list: AccessibilityNode[] = [];
    const modal = this.ActiveModal;
    for (const n of this.nodes) {
      if (!n.Superview) { this.nodes.delete(n); n.OnAccessibilityUnregistered(); continue; } // detached from the tree
      // at opacity 0 a control is not seen, so it is not read either (DrawnUi.Net 4bd759e8)
      if (!n.IsVisible || n.Opacity <= 0 || !n.IsAccessibilityElement || n.AccessibilityRole === Aria.RolePresentation) continue;
      if (modal && this.IsOutsideModal(n)) continue; // a modal is shown: only its nodes, and those of popup windows over it
      if (AccessibilityManagerHiddenByAncestor(n)) continue; // e.g. the root page kept mounted under a pushed shell page
      const px = n.GetAccessibilityPixelRect();
      // a live region with no size yet (an empty status text) stays, so its first text is heard as a change
      if (px.Width <= 0 || px.Height <= 0) { if (!n.AccessibilityLive) continue; px.Right = Math.max(px.Right, px.Left + 1); px.Bottom = Math.max(px.Bottom, px.Top + 1); }
      // in the part of a drawer that is slid away: not heard until the drawer opens (its header stays)
      if (InClosedDrawer(n, px)) continue;
      // on another slide than the current one (a neighbour peeking in at the side): reached by turning the carousel
      if (InOtherSlide(n)) continue;
      // nodes beyond the canvas stay in the tree (scroll content reachable with Tab, the overlay scrolls them into view);
      // only what is entirely outside a clipped canvas by more than a screen is dropped to keep the DOM small
      if (px.Right < -canvasWidthPx || px.Bottom < -canvasHeightPx || px.Left > 2 * canvasWidthPx || px.Top > 2 * canvasHeightPx) continue;
      list.push({
        Id: n.AccessibilityId, Label: n.AccessibilityLabel, Hint: n.AccessibilityHint, Role: n.AccessibilityRole!, Value: n.AccessibilityValue,
        Rect: new SKRect(px.Left / scale, px.Top / scale, px.Right / scale, px.Bottom / scale),
        CanInteract: n.AccessibilityCanInteract, IsPressed: n.AccessibilityIsPressed, Expanded: n.AccessibilityExpanded, Live: n.AccessibilityLive, Source: n,
        Disabled: !n.AccessibilityCanInteract && Aria.IsInteractiveRole(n.AccessibilityRole), Text: n.GetAccessibilityText(),
      });
    }
    list = PresentationalChildren(list);
    list = SayNamesOnce(list);
    list = PageOrder(list, scale);
    this.liveSaid.clear();
    // the control's own name (a name given to a child that says it is no change)
    for (const n of list) if (n.Live) this.liveSaid.set(n.Source, n.Source.AccessibilityLabel ?? "");
    if (SkiaAccessibilityManager.Same(list, this.Snapshot)) return;
    this.Snapshot = list;
    for (const cb of this.changed) cb();
  }

  private static Same(a: AccessibilityNode[], b: AccessibilityNode[]): boolean {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
      const x = a[i], y = b[i];
      if (x.Source !== y.Source || x.Label !== y.Label || x.Hint !== y.Hint || x.Role !== y.Role || x.CanInteract !== y.CanInteract || x.Disabled !== y.Disabled
        || x.IsPressed !== y.IsPressed || x.Expanded !== y.Expanded || x.Live !== y.Live || x.Text !== y.Text || !SameValue(x.Value, y.Value)
        || Math.abs(x.Rect.Left - y.Rect.Left) > 0.5 || Math.abs(x.Rect.Top - y.Rect.Top) > 0.5
        || Math.abs(x.Rect.Right - y.Rect.Right) > 0.5 || Math.abs(x.Rect.Bottom - y.Rect.Bottom) > 0.5) return false;
    }
    return true;
  }
}

/**
 * Each name is said once in the flat overlay (DrawnUi.Rust said_by_child): a text or a heading whose label repeats the
 * label of the node it is in (its nearest ancestor node) is said by one of them. Under an interactive node (a card
 * button) the child is left out, the button keeps its name; under any other node (a group card and its title) the
 * node loses its name and the heading says it.
 */
/** Roles whose content is their look, not more nodes (ARIA "children presentational", C# Aria.ChildrenArePresentational). */
const PresentationalChildrenRoles = new Set(["button", "checkbox", "radio", "switch", "tab", "option", "slider", "progressbar", "meter", "scrollbar", "separator", "img", "menuitemcheckbox", "menuitemradio", "textbox", "searchbox"]);

/**
 * The texts inside a button, a radio, a tab, a slider, an image, a text field... are its look: its name says them, so they are no nodes
 * (C# SkiaAccessibilityManager.InsidePresentational). A control nested in it and selectable text stay; a link, a group,
 * a list keep their content.
 */
function PresentationalChildren(list: AccessibilityNode[]): AccessibilityNode[] {
  const bySource = new Map<SkiaControl, AccessibilityNode>(list.map((x) => [x.Source, x]));
  const inside = (x: AccessibilityNode) => {
    if (Aria.IsInteractiveRole(x.Role) || x.Source.AccessibilityTextSelectable) return false;
    for (let p = x.Source.Parent; p; p = p.Parent) { const up = bySource.get(p); if (up && PresentationalChildrenRoles.has(up.Role)) return true; }
    return false;
  };
  return list.some(inside) ? list.filter((x) => !inside(x)) : list;
}

function SayNamesOnce(list: AccessibilityNode[]): AccessibilityNode[] {
  const bySource = new Map<SkiaControl, AccessibilityNode>(list.map((x) => [x.Source, x]));
  const said = new Set<AccessibilityNode>();
  for (const x of list) {
    if (!x.Label || (x.Role !== Aria.RoleText && x.Role !== Aria.RoleHeading)) continue;
    let owner: AccessibilityNode | undefined;
    for (let p = x.Source.Parent; p && !owner; p = p.Parent) owner = bySource.get(p);
    if (!owner || owner.Label !== x.Label) continue;
    // a dialog keeps its name though its title says it too: readers announce the dialog by name on entry
    if (owner.Role === Aria.RoleDialog || owner.Role === Aria.RoleAlertDialog) continue;
    if (owner.CanInteract) said.add(x);
    else owner.Label = undefined;
  }
  return said.size ? list.filter((x) => !said.has(x)) : list;
}

function SameValue(a?: AccessibilityValue, b?: AccessibilityValue): boolean {
  return a === b || (!!a && !!b && a.Now === b.Now && a.Min === b.Min && a.Max === b.Max && a.Step === b.Step && a.Text === b.Text);
}

// ---- group helpers (duck-typed layouts and scrolls) ----

function IsInside(control: SkiaControl, root: SkiaControl): boolean {
  for (let c: SkiaControl | undefined = control; c; c = c.Parent) if (c === root) return true;
  return false;
}

/** The top of the tree a control is in: the canvas content, or a popup window's root. */
function TopRoot(control: SkiaControl): SkiaControl {
  let c = control;
  while (c.Parent) c = c.Parent;
  return c;
}

/** Drawing order: `a` draws over `b` (ZIndex, then tree order; a nested control over its ancestor). */
function IsDrawnAbove(a: SkiaControl, b: SkiaControl): boolean {
  const path = (c: SkiaControl) => { const p: SkiaControl[] = []; for (let x: SkiaControl | undefined = c; x; x = x.Parent) p.unshift(x); return p; };
  const pa = path(a), pb = path(b);
  let i = 0;
  while (i < pa.length && i < pb.length && pa[i] === pb[i]) i++;
  if (i === pa.length) return false; // a contains b
  if (i === pb.length) return true; // b contains a
  if (i === 0) return false; // different trees (a popup window): the first one found stays
  const sa = pa[i], sb = pb[i];
  if (sa.ZIndex !== sb.ZIndex) return sa.ZIndex > sb.ZIndex;
  const views = ViewsOf(sa.Parent!);
  return views.indexOf(sa) > views.indexOf(sb);
}

/** A node the keyboard can land on: a role that is not presentation and takes input. */
function IsInteractiveNode(c: SkiaControl): boolean {
  return !!c.AccessibilityRole && c.AccessibilityRole !== Aria.RolePresentation && c.IsAccessibilityElement && c.AccessibilityCanInteract;
}

/** Children of a control (a layout's Views, a scroll's Content). */
function ViewsOf(c: SkiaControl): readonly SkiaControl[] {
  if ("Views" in c) return (c as unknown as { Views: readonly SkiaControl[] }).Views;
  const content = (c as unknown as { Content?: SkiaControl }).Content;
  return content ? [content] : [];
}

function FindScroll(group: SkiaControl): GroupScroll | undefined {
  for (let p = group.Parent; p; p = p.Parent) { const s = asScroll(p); if (s) return s; }
  return undefined;
}

/** Down / Up in a Column, Right / Left in a Row, all four in a Wrap, a Grid or a Split layout. */
function AxisOf(group: SkiaControl): "Vertical" | "Horizontal" | "Both" {
  const l = asLayout(group);
  if (!l) return "Vertical";
  if (l.Type === "Column") return l.Split <= 1 ? "Vertical" : "Both";
  if (l.Type === "Row") return "Horizontal";
  if (l.Type === "Absolute") return "Vertical";
  return "Both";
}

/** Items per row of a 2D group: Split when set, else the items sharing the row of `item`. */
/**
 * Items per row of a 2D group: the Split, else the items on the row of the group's first item. C# counts the focused
 * item's row, which the short last row of a wrap leaves short (Up from it skipped items); DrawnUi.Rust afef66f.
 */
function RowLength(group: SkiaControl): number {
  const l = asLayout(group);
  if (l && l.Split > 1) return l.Split;
  const first = ItemAt(group, 0) ?? FirstRealized(group);
  if (!first) return 1;
  const top = first.GetAccessibilityPixelRect();
  if (top.Height <= 0) return 1;
  const mid = (top.Top + top.Bottom) / 2;
  let count = 0;
  for (const child of ViewsOf(group)) { const r = child.GetAccessibilityPixelRect(); if (r.Height > 0 && Math.abs((r.Top + r.Bottom) / 2 - mid) < top.Height / 2) count++; }
  return Math.max(1, count);
}

function ItemCount(group: SkiaControl): number {
  const l = asLayout(group);
  return l?.IsTemplated ? l.ItemsSource?.length ?? 0 : ViewsOf(group).length;
}

function IndexOf(group: SkiaControl, item: SkiaControl): number {
  const l = asLayout(group);
  return l?.IsTemplated ? item.ContextIndex : ViewsOf(group).indexOf(item);
}

/** The view of an item: the realized cell of a templated layout (none when its cell is not in use), else the child. */
function ItemAt(group: SkiaControl, index: number): SkiaControl | undefined {
  const l = asLayout(group);
  if (l?.IsTemplated) { const v = l.ChildrenFactory.GetViewForIndex(index); return v && v.ContextIndex === index ? v : undefined; }
  return index >= 0 && index < ViewsOf(group).length ? ViewsOf(group)[index] : undefined;
}

/** The realized item with the lowest index (item 0 of a scrolled recycled group may not be realized). */
function FirstRealized(group: SkiaControl): SkiaControl | undefined {
  let best: SkiaControl | undefined;
  for (const v of ViewsOf(group)) if (!best || IndexOf(group, v) < IndexOf(group, best)) best = v;
  return best;
}

/** Arranged on the canvas: realized and laid out (a templated layout keeps only the cells it draws in use). */
function IsDrawn(control: SkiaControl): boolean {
  const r = control.GetAccessibilityPixelRect();
  return !!control.Superview && r.Width > 0 && r.Height > 0;
}

/** Items per viewport of the scroll around the group. */
/**
 * C# MasonryTarget (2ad608d1): the target of an arrow or page key in a Masonry group, from the placed items. Up / Down go
 * to the previous / next item of the same column, Left / Right to the item of the neighbour column nearest in height,
 * PageUp / PageDown up to one viewport along the column (else the next / previous item of the column). `current` when
 * there is no item that way; undefined for other keys or no placement (the generic rules apply).
 */
function MasonryTarget(layout: GroupLayout, current: number, key: InputKey, scroll: GroupScroll | undefined): number | undefined {
  if (key !== "ArrowDown" && key !== "ArrowUp" && key !== "ArrowLeft" && key !== "ArrowRight" && key !== "PageDown" && key !== "PageUp") return undefined;
  const cells = layout.GetMasonryPlacement?.() ?? [];
  const focused = cells.find((c) => c.Index === current);
  if (!focused) return undefined;
  const lefts = [...new Set(cells.map((c) => Math.round(c.Rect.Left)))].sort((a, b) => a - b);
  const columnOf = (c: { Rect: { Left: number } }) => lefts.indexOf(Math.round(c.Rect.Left));
  const col = columnOf(focused), top = focused.Rect.Top, mid = (focused.Rect.Top + focused.Rect.Bottom) / 2;
  const column = cells.filter((c) => columnOf(c) === col).sort((a, b) => a.Rect.Top - b.Rect.Top);
  const below = column.filter((c) => c.Rect.Top > top), above = column.filter((c) => c.Rect.Top < top);
  const viewport = scroll ? (scroll as unknown as SkiaControl).DrawingRect.Height : 0;
  let found: { Index: number } | undefined;
  if (key === "ArrowDown") found = below[0];
  else if (key === "ArrowUp") found = above[above.length - 1];
  else if (key === "ArrowRight" || key === "ArrowLeft") {
    const next = col + (key === "ArrowRight" ? 1 : -1);
    let best = Infinity;
    for (const c of cells) {
      if (columnOf(c) !== next) continue;
      const d = Math.abs((c.Rect.Top + c.Rect.Bottom) / 2 - mid);
      if (d < best) { best = d; found = c; }
    }
  } else {
    if (!scroll) return undefined;
    if (key === "PageDown") { const within = below.filter((c) => c.Rect.Top <= top + viewport); found = within[within.length - 1] ?? below[0]; }
    else { const within = above.filter((c) => c.Rect.Top >= top - viewport); found = within[0] ?? above[above.length - 1]; }
  }
  return found?.Index ?? current;
}

function PageSize(scroll: GroupScroll, item: SkiaControl, vertical: boolean): number {
  const v = (scroll as unknown as SkiaControl).DrawingRect, size = item.MeasuredSize.Pixels;
  const viewport = vertical ? v.Height : v.Width, s = vertical ? size.Height : size.Width;
  return s > 0 ? Math.max(1, Math.floor(viewport / s)) : 1;
}

/** The item itself when it is an interactive node, else its first interactive node in tree order. */
function FindTarget(item: SkiaControl): SkiaControl | undefined {
  if (item.IsAccessibilityElement && item.AccessibilityCanInteract) return item;
  for (const child of ViewsOf(item)) { const found = FindTarget(child); if (found) return found; }
  return undefined;
}

/** The cell of a templated layout that holds a control, and that layout. */
function TemplatedCellOf(control: SkiaControl): { List: SkiaControl; Cell: SkiaControl } | undefined {
  // a carousel is no such list: Tab leaves it after its current slide
  for (let c: SkiaControl | undefined = control; c?.Parent; c = c.Parent) if (asLayout(c.Parent)?.IsTemplated && !asCarousel(c.Parent)) return { List: c.Parent, Cell: c };
  return undefined;
}

/** The scrolls a control is inside, outermost first. */
/**
 * Page order (as DrawnUi.Net SkiaAccessibilityManager.OrderLocked and DrawnUi.Rust): the nodes of a scroll take the scroll's
 * place among the others and are ordered inside it, so content scrolled above or below the viewport never lands before a
 * fixed header or after a footer. Outside scrolls: by top, a row (tops within half the smaller height) read left to right.
 * Inside a scroll: tree order, the order of its content (the Tab order of browsers is the document order too), so a 3D
 * viewer's dots never interleave with the controls beside it.
 */
function PageOrder(list: AccessibilityNode[], scale: number): AccessibilityNode[] {
  interface Top { Rect: { Top: number; Left: number; Height: number }; Node?: AccessibilityNode; Scroll?: SkiaControl; Depth: number }
  const control = (t: Top) => (t.Node?.Source ?? t.Scroll)!;
  const depth = (c: SkiaControl) => { let d = 0; for (let p = c.Parent; p; p = p.Parent) d++; return d; };
  const groups = new Map<SkiaControl, AccessibilityNode[]>();
  const tops: Top[] = [];
  for (const n of list) {
    const scroll = OutermostDrawnScroll(n.Source);
    if (!scroll) { tops.push({ Rect: n.Rect, Node: n, Depth: depth(n.Source) }); continue; }
    let members = groups.get(scroll);
    if (!members) {
      groups.set(scroll, members = []);
      const r = scroll.GetAccessibilityPixelRect();
      tops.push({ Rect: { Top: r.Top / scale, Left: r.Left / scale, Height: r.Height / scale }, Scroll: scroll, Depth: depth(scroll) });
    }
    members.push(n);
  }
  // a container before what it holds
  tops.sort((a, b) => a.Rect.Top - b.Rect.Top || a.Rect.Left - b.Rect.Left || a.Depth - b.Depth);
  // reading order: a node joins a row when its top or middle is within half the smaller height of every node already in
  // it (its own ancestors excepted), so a row of vertically centered controls of different heights keeps its visual
  // order and a text beside the middle of a tall picture is not in its title's row; a row reads left to right
  const joins = (start: number, i: number) => {
    const next = tops[i];
    for (let k = start; k < i; k++) {
      const member = tops[k];
      if (IsInside(control(next), control(member))) continue;
      const half = Math.min(member.Rect.Height, next.Rect.Height) / 2;
      if (next.Rect.Top - member.Rect.Top >= half && Math.abs(next.Rect.Top + next.Rect.Height / 2 - member.Rect.Top - member.Rect.Height / 2) >= half) return false;
    }
    return true;
  };
  for (let start = 0, i = 1; i <= tops.length; i++) {
    if (i < tops.length && joins(start, i)) continue;
    if (i - start > 1) {
      const row = tops.slice(start, i).sort((a, b) => a.Rect.Left - b.Rect.Left || a.Rect.Top - b.Rect.Top || a.Depth - b.Depth);
      for (let k = 0; k < row.length; k++) tops[start + k] = row[k];
    }
    start = i;
  }
  const out: AccessibilityNode[] = [];
  for (const t of tops) {
    if (t.Node) { out.push(t.Node); continue; }
    const members = groups.get(t.Scroll!)!;
    if (members.length > 1) {
      const paths = new Map(members.map((m) => [m, TreePath(m.Source, t.Scroll!)]));
      members.sort((a, b) => ComparePaths(paths.get(a)!, paths.get(b)!));
    }
    out.push(...members);
  }
  return out;
}

/**
 * A control a SkiaDrawer has slid out of the place it takes when open. The drawer moves as a whole, so its open place is
 * its own rect without its translation; a control scrolled out inside it counts by its scroll.
 */
function InClosedDrawer(control: SkiaControl, rect: SKRect): boolean {
  let r = rect;
  for (let p: SkiaControl | undefined = control; p; p = p.Parent) {
    if ((r.Width <= 0 || r.Height <= 0) && asScroll(p)) r = p.GetAccessibilityPixelRect();
    if (!("HeaderSize" in p && "Direction" in p && "IsOpen" in p) || (p.TranslationX === 0 && p.TranslationY === 0)) continue;
    const open = p.GetAccessibilityPixelRect();
    const left = open.Left - p.TranslationX * p.RenderingScale, top = open.Top - p.TranslationY * p.RenderingScale;
    if (Math.min(r.Right, left + open.Width) - Math.max(r.Left, left) <= 1 || Math.min(r.Bottom, top + open.Height) - Math.max(r.Top, top) <= 1) return true;
  }
  return false;
}

/** The outermost scroll around a control that is on screen (has a drawn rect), undefined when none is. */
function OutermostDrawnScroll(control: SkiaControl): SkiaControl | undefined {
  let found: SkiaControl | undefined;
  for (let p = control.Parent; p; p = p.Parent) {
    if (!asScroll(p)) continue;
    const r = p.GetAccessibilityPixelRect();
    if (r.Width > 0 && r.Height > 0) found = p;
  }
  return found;
}

/** Child indices from root down to control; a recycled cell counts by its item (C# TreePath). */
function TreePath(control: SkiaControl, root: SkiaControl): number[] {
  const path: number[] = [];
  for (let c: SkiaControl | undefined = control; c && c !== root; c = c.Parent) {
    const parent = c.Parent;
    if (!parent) break;
    const layout = asLayout(parent);
    path.push(layout?.IsTemplated ? c.ContextIndex : ViewsOf(parent).indexOf(c));
  }
  return path.reverse();
}

function ComparePaths(a: number[], b: number[]): number {
  for (let i = 0; i < Math.min(a.length, b.length); i++) if (a[i] !== b[i]) return a[i] - b[i];
  return a.length - b.length; // a container before what it holds
}


/** True when any ancestor is hidden (IsVisible false or Opacity 0): the subtree is not drawn, so it gets no nodes. */
function AccessibilityManagerHiddenByAncestor(control: { Parent?: { IsVisible: boolean; Opacity: number; Parent?: unknown } }): boolean {
  let p = control.Parent as { IsVisible: boolean; Opacity: number; Parent?: unknown } | undefined;
  while (p) { if (!p.IsVisible || p.Opacity <= 0) return true; p = p.Parent as typeof p; }
  return false;
}
