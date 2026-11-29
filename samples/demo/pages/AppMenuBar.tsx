import { type RefObject, useEffect, useReducer, useRef, useState } from "react";
import { Aria, Colors, OpenPopupWindow, SkiaDrawer, SkiaLabel, SkiaLayer, SkiaRow, SkiaScroll, SkiaShape, SkiaStack, SkiaSvg, TextSpan, Thickness, type ShellNavigation } from "drawnui-react";
import {
  type Canvas as CanvasView, type ControlTappedEventArgs, type InputKey, KeyboardManager, type PopupId, type SkiaControl,
  type SkiaDrawer as SkiaDrawerCtrl, type SkiaLayer as SkiaLayerCtrl, type SkiaScroll as SkiaScrollCtrl, type SkiaShape as SkiaShapeCtrl,
} from "drawnui-react/core";
import { SAMPLES } from "./catalog";
import { VersionsText } from "./DemoContextMenu";

/**
 * The app's menu bar (drawnui-hello-app rule 12, as DrawnUi Hello.Shared AppMenuBar.cs), on every page above the shell:
 * File and Help as titles on a wide window, one hamburger opening a full-height drawer on a narrow one. A line that leads
 * further ("Recent ›") opens its submenu in its own popup beside it (on hover, a click or Right); the menu stays open.
 * Mouse, keyboard (Alt alone onto the bar, Alt + a title's letter, arrows, Enter, Escape one level) and screen readers.
 */

/** Below this width (points) the hamburger shows instead of the titles. */
const NARROW = 500;
const APP_NAME = "DrawnUI for React";
const BAR = "#2B3035", HOVER = "#495057", SELECTED = "#0D6EFD", LINE_HOVER = "#343B52", MUTED = "#ADB5BD", EDGE = "#3B4256", ACCENT = "#6EA8FE", PANEL = "#262B3B";
const HAMBURGER_ICON = "<svg viewBox='0 0 24 24'><path fill='#fff' d='M3 6h18v2H3zm0 5h18v2H3zm0 5h18v2H3z'/></svg>";
const HAMBURGER = 1000;
const BAR_PADDING = new Thickness(8, 0), TITLE_PADDING = new Thickness(12, 6), LINE_PADDING = new Thickness(12, 7), PANEL_PADDING = new Thickness(0, 4);
const SEPARATOR_MARGIN = new Thickness(8, 4), HEADING_MARGIN = new Thickness(12, 12, 12, 4), CAPTION_MARGIN = new Thickness(12, 6, 12, 2), SUB_MARGIN = new Thickness(12, 0, 0, 0);
const SHADOWS = [{ Blur: 12, Y: 4, Opacity: 0.45, Color: "#000000" }];

/** A menu line. Text undefined: a separator. Sub: it leads to more lines. No Run and no Sub: dimmed. */
type Line = { Text?: string; Run?: () => void; Sub?: () => Line[] };
const enabled = (l: Line) => !!l.Run || !!l.Sub;
type Menu = { Title: string; Accelerator: InputKey; Lines: () => Line[] };
/** What a dropdown or the drawer shows, in order: lines (with their index among the lines), separators, headings. */
type Row = { Kind: "line"; Line: Line; Index: number; Sub?: boolean } | { Kind: "separator" } | { Kind: "heading" | "caption"; Text: string };
/** The menu (level 0) or its submenu (level 1). */
type Level = 0 | 1;

const primary = (e: ControlTappedEventArgs) => (e.Parameters.Event.Pointer?.Button ?? "Left") === "Left";
const titleOf = (route: string) => (route ? SAMPLES.find((s) => s.route === route)?.title : undefined);

/** The shell's route changes and popup closes, wired from <SkiaShell RouteChanged / Navigated>. */
const listeners: { Route?: (route: string) => void; Navigated?: () => void } = {};
let lastRoute = "";
export const AppMenuEvents = {
  /** Kept for a bar that listens later: a deep link's first RouteChanged comes before the bar is mounted. */
  RouteChanged: (route: string) => { lastRoute = route ?? ""; listeners.Route?.(lastRoute); },
  Navigated: () => listeners.Navigated?.(),
};

export function AppMenuBar({ shell, canvas }: { shell: RefObject<ShellNavigation | null>; canvas: CanvasView | null }) {
  const [narrow, setNarrow] = useState(false);
  const [, rerender] = useReducer((n: number) => n + 1, 0);
  const titles = useRef<SkiaShapeCtrl[]>([]);
  const hamburger = useRef<SkiaShapeCtrl>(null);
  const dim = useRef<SkiaLayerCtrl>(null);
  const drawerHost = useRef<SkiaLayerCtrl>(null);
  const drawer = useRef<SkiaDrawerCtrl>(null);
  const drawerScroll = useRef<SkiaScrollCtrl>(null);
  const s = useRef({
    recent: [] as string[], route: "", narrow: false,
    open: -1,                                 // the open menu; HAMBURGER for the drawer
    rows: [] as Row[], views: [] as (SkiaShapeCtrl | undefined)[], lineCount: 0,
    marks: [] as (SkiaShapeCtrl | undefined)[], // per menu line that opens a submenu: a point at its top-right outer corner
    // the submenu: its popup, the menu line it opens from, its lines, the one lit, the keyboard in it
    sub: { open: false, popup: 0 as PopupId, owner: -1, rows: [] as Row[], views: [] as (SkiaShapeCtrl | undefined)[], count: 0, lit: -1, inside: false, closing: false },
    drawerRows: [] as Row[], drawerOpen: false,
    lit: -1, title: -1, hovered: -1,
    keys: false, onBar: false, altAlone: false, back: undefined as SkiaControl | undefined,
    keyAt: 0, mouseAt: 0, closedByKey: false, closing: false,
    popup: 0 as PopupId, about: false,
    afterRows: undefined as (() => void) | undefined, // runs once the drawer's new lines are committed (their views registered)
  });
  const st = s.current;

  const MENUS: Menu[] = [
    { Title: "File", Accelerator: "KeyF", Lines: () => [
      { Text: "Home", Run: st.route ? () => void shell.current?.PopToRootAsync() : undefined },
      // dimmed until a screen was opened (HelloRust 0d1b447): the arrows pass it, Right on File goes on to Help
      { Text: "Recent", Sub: st.recent.length ? recentLines : undefined },
    ] },
    { Title: "Help", Accelerator: "KeyH", Lines: () => [{ Text: "About", Run: showAbout }] },
  ];
  function recentLines(): Line[] {
    return st.recent.map((route) => ({ Text: titleOf(route), Run: () => openRecent(route) }));
  }
  function openRecent(route: string) {
    if (st.route === route) return;
    const sh = shell.current;
    if (sh) void sh.PopToRootAsync().then(() => sh.GoToAsync(route));
  }

  // ---- About ----
  function showAbout() {
    if (st.about) return;
    st.about = true;
    void shell.current?.OpenPopupAsync(
      <SkiaShape CornerRadius={12} BackgroundColor={PANEL} StrokeColor={EDGE} StrokeWidth={1.5} WidthRequest={320} Padding={new Thickness(24, 20)}
        HorizontalOptions="Center" VerticalOptions="Center" AccessibilityRole={Aria.RoleDialog} AccessibilityLabel="About">
        <SkiaStack Spacing={10}>
          <SkiaSvg Source="images/drawnui.svg" WidthRequest={96} HeightRequest={80} HorizontalOptions="Center" AccessibilityRole={Aria.RolePresentation} />
          <SkiaLabel Text={APP_NAME} FontSize={20} FontFamily="FontTextBold" TextColor={Colors.White} HorizontalOptions="Center" />
          <SkiaLabel Text={VersionsText()} FontSize={13} TextColor={MUTED} HorizontalOptions="Center" HorizontalTextAlignment="Center" />
          <SkiaLabel Text="github.com/DrawnUi/DrawnUi.React" FontSize={13} TextColor={ACCENT} HorizontalOptions="Center" />
          <SkiaShape CornerRadius={8} BackgroundColor={SELECTED} Padding={new Thickness(28, 8)} Margin={new Thickness(0, 8, 0, 0)} HorizontalOptions="Center"
            AccessibilityRole={Aria.RoleButton} AccessibilityLabel="OK" Tapped={() => closeAbout()}>
            <SkiaLabel Text="OK" FontSize={14} TextColor={Colors.White} AccessibilityRole={Aria.RolePresentation} />
          </SkiaShape>
        </SkiaStack>
      </SkiaShape>,
    );
  }
  function closeAbout() {
    if (!st.about) return;
    st.about = false;
    void shell.current?.ClosePopupAsync();
    giveBack();
  }

  // ---- bar ----
  const titleNode = (i: number) => (i === HAMBURGER ? hamburger.current ?? undefined : titles.current[i]);
  const isOpen = () => (st.open === HAMBURGER ? st.drawerOpen : st.open >= 0 && !!canvas?.IsPopupWindowOpen(st.popup));
  const barOrder = () => (st.narrow ? [HAMBURGER] : MENUS.map((_, i) => i));
  const neighbour = (i: number, step: number) => { const o = barOrder(), at = Math.max(0, o.indexOf(i)); return o[(at + step + o.length) % o.length]; };
  /** The selected look where the keyboard is and on the open menu's title, the lighter hover under the mouse. */
  function paintBar() {
    const open = isOpen() ? st.open : -1;
    for (const i of [...MENUS.map((_, k) => k), HAMBURGER]) {
      const node = titleNode(i);
      if (!node) continue;
      // One selection at a time (HelloRust app_menu.rs paint_title): an open menu's title hands the selected look to the line
      // the keyboard lit inside it, and keeps the open look (the hover grey) until the selection comes back to the bar
      const litInside = i === open && st.keys && (st.lit >= 0 || st.sub.inside);
      const strong = !litInside && (i === open || i === st.title), hover = !strong && !st.keys && i === st.hovered;
      node.BackgroundColor = strong ? SELECTED : i === open || hover ? HOVER : Colors.Transparent;
      node.AccessibilityExpanded = i === open;
      node.UpdateDraw();
    }
  }
  /** One selection at a time: the keyboard's place selected, the mouse's and an open submenu's line the lighter look. */
  function paintLines() {
    const sub = st.sub;
    st.views.forEach((v, i) => {
      if (!v) return;
      const lit = i === st.lit || (sub.open && i === sub.owner), selected = i === st.lit && st.keys && !sub.inside;
      v.BackgroundColor = selected ? SELECTED : lit ? LINE_HOVER : Colors.Transparent; v.UpdateDraw();
    });
    sub.views.forEach((v, i) => {
      if (!v) return;
      const lit = i === sub.lit;
      v.BackgroundColor = lit && st.keys && sub.inside ? SELECTED : lit ? LINE_HOVER : Colors.Transparent; v.UpdateDraw();
    });
    paintBar(); // the open title gives up the selected look while the keyboard lights a line
  }
  const keys = () => { st.keys = true; st.keyAt = performance.now(); };
  const mouseTakesOver = () => !st.keys || st.mouseAt > st.keyAt;

  function tapTitle(i: number, e: ControlTappedEventArgs) {
    if (!primary(e)) return;
    // Enter / Space of keyboard navigation or a screen reader on the focused title
    if (canvas?.KeyboardFocusNode === titleNode(i)) { activateTitle(i); return; }
    st.keys = false;
    if (isOpen() && st.open === i) leaveBar(); else openMenu(i, false);
  }
  function activateTitle(i: number) {
    enterBar();
    if (isOpen() && st.open === i) { closeMenu(); st.title = i; paintBar(); }
    else openMenu(i, true);
  }

  // ---- menus ----
  function openMenu(i: number, keyboard: boolean) {
    if (!canvas) return;
    closeMenu();
    if (i === HAMBURGER) { openDrawer(keyboard, 0); return; }
    st.open = i; st.title = -1;
    st.rows = toRows(MENUS[i].Lines()); st.views = []; st.marks = []; st.lineCount = st.rows.filter((r) => r.Kind === "line").length; st.lit = -1;
    st.popup = OpenPopupWindow(canvas, <Panel rows={st.rows} title={MENUS[i].Title} level={0} />, titleNode(i)!);
    if (keyboard) { keys(); light(step(-1, "Home")); }
    paintLines();
  }
  const toRows = (lines: Line[]): Row[] => {
    let n = 0;
    return lines.map((l) => (l.Text === undefined ? { Kind: "separator" } : { Kind: "line", Line: l, Index: n++ }) as Row);
  };
  const findLine = (rows: Row[], i: number) => rows.find((r): r is Row & { Kind: "line" } => r.Kind === "line" && r.Index === i);
  const lineOf = (i: number) => findLine(st.open === HAMBURGER ? st.drawerRows : st.rows, i);
  /** The usable line a key moves to in the menu (level 0) or the submenu (1): round past either end, dimmed lines skipped. */
  function step(from: number, key: InputKey, level: Level = 0): number {
    const usable: number[] = [];
    const count = level === 0 ? st.lineCount : st.sub.count;
    for (let i = 0; i < count; i++) if (enabled((level === 0 ? lineOf(i) : findLine(st.sub.rows, i))!.Line)) usable.push(i);
    if (!usable.length) return -1;
    const at = usable.indexOf(from);
    return key === "Home" ? usable[0] : key === "End" ? usable[usable.length - 1]
      : key === "ArrowDown" ? (at < 0 ? usable[0] : usable[(at + 1) % usable.length])
      : at < 0 ? usable[usable.length - 1] : usable[(at - 1 + usable.length) % usable.length];
  }
  function light(i: number) {
    st.lit = i;
    paintLines();
    const v = i >= 0 ? st.views[i] : undefined;
    if (v) canvas?.SetAccessibilityFocus(v);
  }
  function lightSub(i: number) {
    st.sub.lit = i;
    paintLines();
    const v = i >= 0 ? st.sub.views[i] : undefined;
    if (v) canvas?.SetAccessibilityFocus(v);
  }
  /** A line picked by a click, Enter or a screen reader: it runs, or opens its submenu with the keyboard in it. */
  function pick(level: Level, i: number) {
    const row = level === 0 ? lineOf(i) : findLine(st.sub.rows, i);
    if (!row) return;
    const line = row.Line;
    if (level === 0 && line.Sub && st.open !== HAMBURGER) { openSub(i, true); return; }
    if (!line.Run) return;
    leaveBar();
    line.Run();
  }
  /** Opens the submenu of menu line `owner` beside it; `keyboard`: the keyboard goes into it, on its first line. */
  function openSub(owner: number, keyboard: boolean) {
    const sub = st.sub;
    if (sub.open && sub.owner === owner) { if (keyboard) enterSub(); return; }
    closeSub();
    const lines = lineOf(owner)?.Line.Sub?.();
    const mark = st.marks[owner];
    // a submenu with nothing to pick (Recent before any screen was opened) opens nothing
    if (!lines || !lines.some(enabled) || !mark || !canvas) return;
    sub.rows = toRows(lines); sub.views = []; sub.count = sub.rows.filter((r) => r.Kind === "line").length;
    sub.owner = owner; sub.lit = -1; sub.inside = false; sub.open = true;
    st.views[owner]!.AccessibilityExpanded = true;
    // a popup window of its own: below the point at the line's top-right corner, so beside the line, its first line level
    sub.popup = OpenPopupWindow(canvas, <Panel rows={sub.rows} title={lineOf(owner)!.Line.Text!} level={1} />, mark);
    if (keyboard) enterSub();
    paintLines();
  }
  /** The keyboard goes into the open submenu, on its first line. */
  function enterSub() {
    st.sub.inside = true;
    keys();
    lightSub(step(-1, "Home", 1));
  }
  /** Closes the submenu (the menu stays). */
  function closeSub() {
    const sub = st.sub, was = sub.open;
    sub.open = false; // first: a submenu closed here is no submenu closed from outside
    const owner = st.views[sub.owner];
    if (owner) owner.AccessibilityExpanded = false;
    sub.owner = -1; sub.lit = -1; sub.inside = false; sub.rows = []; sub.views = []; sub.count = 0;
    if (was) { sub.closing = true; try { canvas?.ClosePopupWindow(sub.popup); } finally { sub.closing = false; } }
  }
  function closeMenu() {
    closeSub();
    const open = st.open;
    st.open = -1; st.lit = -1; // first: a menu closed here is no menu closed from outside
    if (open === HAMBURGER) closeDrawer();
    else if (open >= 0) { st.closing = true; try { canvas?.ClosePopupWindow(st.popup); } finally { st.closing = false; } }
    paintBar();
  }
  /** A popup the canvas closed: Escape one level (the canvas takes it first), or from outside (a click elsewhere). */
  function onPopupClosed(id: PopupId) {
    const sub = st.sub;
    if (sub.open && id === sub.popup) {
      if (sub.closing) return;
      // the submenu alone closed (Escape, a click on its menu): the menu stays, the keyboard back on its line
      const owner = sub.owner;
      sub.open = false;
      closeSub();
      if (KeyboardManager.IsDispatchingKeyDown) { st.closedByKey = true; keys(); light(owner); } else paintLines();
      return;
    }
    if (id !== st.popup || st.open < 0 || st.open === HAMBURGER || st.closing) return;
    const open = st.open;
    closeSub();
    st.open = -1; st.lit = -1;
    if (KeyboardManager.IsDispatchingKeyDown) {
      st.title = open; st.closedByKey = true;
      const t = titleNode(open);
      if (t) canvas?.SetAccessibilityFocus(t);
      paintBar();
      return;
    }
    leaveBar();
  }

  // ---- drawer ----
  function openDrawer(keyboard: boolean, section: number) {
    if (!canvas) return;
    st.open = HAMBURGER; st.title = -1; st.lit = -1; st.drawerOpen = true;
    const rows: Row[] = [], starts: number[] = [];
    let n = 0;
    MENUS.forEach((m, k) => {
      if (k > 0) rows.push({ Kind: "separator" });
      starts[k] = n;
      rows.push({ Kind: "heading", Text: m.Title.toUpperCase() });
      for (const l of m.Lines()) {
        if (l.Text === undefined) { rows.push({ Kind: "separator" }); continue; }
        if (!l.Sub) { rows.push({ Kind: "line", Line: l, Index: n++ }); continue; }
        rows.push({ Kind: "caption", Text: l.Text }); // a line that leads further: its lines under a caption, a step in
        for (const sub of l.Sub()) rows.push({ Kind: "line", Line: sub, Index: n++, Sub: true });
      }
    });
    st.drawerRows = rows; st.views = []; st.lineCount = n;
    rerender();
    const d = drawer.current, layer = dim.current, host = drawerHost.current;
    if (d) d.WidthRequest = Math.min(320, canvas.Element.clientWidth * 0.85);
    if (host) host.IsVisible = true;
    if (layer) void layer.FadeToAsync(1, 200);
    drawerScroll.current?.ScrollTo(0, 0, 0, false);
    // the drawer slides in once it was laid out closed (a drawer never drawn would just appear open)
    const slide = () => { if (st.drawerOpen && d) d.IsOpen = true; };
    requestAnimationFrame(() => requestAnimationFrame(slide));
    st.afterRows = () => {
      if (keyboard) {
        keys();
        let first = -1;
        for (let i = starts[section]; i < n; i++) if (enabled(lineOf(i)!.Line)) { first = i; break; }
        light(first >= 0 ? first : step(-1, "Home"));
      }
      paintLines();
      paintBar();
    };
    paintBar();
  }
  function closeDrawer() {
    if (!st.drawerOpen) return;
    st.drawerOpen = false;
    if (drawer.current) drawer.current.IsOpen = false;
    const layer = dim.current, host = drawerHost.current;
    if (layer) void layer.FadeToAsync(0, 200).then(() => { if (!st.drawerOpen && host) host.IsVisible = false; });
  }

  // ---- keyboard on the bar ----
  function enterBar() {
    keys();
    if (st.onBar || !canvas) return;
    st.onBar = true;
    const focused = canvas.AccessibilityManager.FocusedNode;
    st.back = focused && !isMenuNode(focused) ? focused : undefined;
  }
  function isMenuNode(c: SkiaControl): boolean {
    for (let x: SkiaControl | undefined = c; x; x = x.Parent as SkiaControl | undefined) {
      const role = x.AccessibilityRole;
      if ((role && role.startsWith("menu")) || role === Aria.RoleDialog) return true;
    }
    return false;
  }
  function leaveBar() {
    closeMenu();
    st.title = -1; st.keys = false;
    if (st.onBar) { st.onBar = false; giveBack(); }
    paintBar();
  }
  function giveBack() {
    if (!canvas) return;
    const back = st.back;
    st.back = undefined;
    canvas.SetAccessibilityFocus(back); // wins over the canvas' return to the closed menu's title; undefined cancels it
    if (!back) canvas.KeyboardFocusNode = undefined;
  }
  /** Lets go of the keyboard without giving it back: a press or a focus move elsewhere keeps what it reached. */
  function dropBar() {
    st.onBar = false; st.title = -1; st.keys = false; st.back = undefined;
    paintBar();
  }

  // the Tooltips & Menus page has its own demo bar with the same letters: Alt is its own while it is open
  const suspended = () => st.route === "menus" || !canvas;

  useEffect(() => {
    if (!canvas) return;
    listeners.Route = (route) => {
      st.route = route ?? "";
      if (st.route === "menus" && (st.onBar || st.open >= 0)) leaveBar();
      if (!titleOf(st.route)) return;
      st.recent = [st.route, ...st.recent.filter((r) => r !== st.route)].slice(0, 5);
    };
    // a deep link: the shell's first RouteChanged came before this bar listened
    listeners.Route(lastRoute);
    listeners.Navigated = () => { if (st.about && (shell.current?.PopupsCount ?? 0) === 0) { st.about = false; giveBack(); } };
    canvas.PopupWindowClosed.add(onPopupClosed);

    const NAV: InputKey[] = ["ArrowDown", "ArrowUp", "Home", "End", "ArrowLeft", "ArrowRight", "Enter", "NumpadEnter", "Space", "Escape"];
    const onKey = (key: InputKey, e: KeyboardEvent) => {
      if (suspended()) return;
      if (st.about) {
        // the key that opened it (Enter on About) was already used by the canvas
        if (!KeyboardManager.IsKeyHandled && (key === "Escape" || key === "Enter" || key === "NumpadEnter")) { e.preventDefault(); closeAbout(); }
        return;
      }
      const isAlt = key === "AltLeft" || key === "AltRight";
      st.altAlone = isAlt && !e.ctrlKey && !e.shiftKey && !e.metaKey;
      if (isAlt) return;
      // keys of a page element (an editor's input) are not ours; keys of this canvas' own controls are
      const focused = canvas.AccessibilityManager.FocusedNode;
      if (KeyboardManager.IsOwnedByElement(e) && !(focused && focused.Superview === canvas)) return;
      // Alt + a title's letter opens its menu, its first line lit; narrow: the drawer, at that section
      if (KeyboardManager.IsAltPressed) {
        const index = MENUS.findIndex((m) => m.Accelerator === key);
        if (index < 0) return;
        e.preventDefault();
        enterBar();
        if (st.narrow) { closeMenu(); openDrawer(true, index); } else openMenu(index, true);
        return;
      }
      const closedByKey = st.closedByKey;
      st.closedByKey = false;
      if ((closedByKey && key === "Escape") || (KeyboardManager.IsKeyHandled && (key === "Enter" || key === "NumpadEnter" || key === "Space"))) return;

      if (!isOpen()) {
        // keyboard navigation (Tab) brought the keyboard to a title: the keys move on the bar from there
        const at = barOrder().find((i) => titleNode(i) === focused);
        if (st.title < 0 && at !== undefined && (key === "ArrowLeft" || key === "ArrowRight" || key === "ArrowDown")) { enterBar(); st.title = at; }
        if (st.title < 0) return;
        switch (key) {
          case "ArrowLeft": st.title = neighbour(st.title, -1); break;
          case "ArrowRight": st.title = neighbour(st.title, 1); break;
          case "ArrowDown": case "Enter": case "NumpadEnter": case "Space": e.preventDefault(); openMenu(st.title, true); return;
          case "Escape": e.preventDefault(); leaveBar(); return;
          default: return;
        }
        e.preventDefault();
        keys();
        const t = titleNode(st.title);
        if (t) canvas.SetAccessibilityFocus(t);
        paintBar();
        return;
      }
      if (!NAV.includes(key) || e.ctrlKey || e.metaKey) return;
      e.preventDefault();
      enterBar(); // a menu the mouse opened: the keyboard comes along
      // in the submenu: its lines; Left back to its line in the menu (Escape: the canvas closed it, onPopupClosed)
      if (st.sub.inside && st.sub.open) {
        switch (key) {
          case "ArrowLeft": { const owner = st.sub.owner; closeSub(); keys(); light(owner); break; }
          case "Enter": case "NumpadEnter": case "Space": if (st.sub.lit >= 0) pick(1, st.sub.lit); break;
          case "ArrowRight": case "Escape": break;
          default: keys(); lightSub(step(st.sub.lit, key, 1));
        }
        return;
      }
      const lit = st.lit >= 0 ? lineOf(st.lit)?.Line : undefined;
      switch (key) {
        // Right goes into a line that leads further (its submenu beside it), else on to the next menu
        case "ArrowRight": if (lit?.Sub && st.open !== HAMBURGER) openSub(st.lit, true); else if (st.open !== HAMBURGER) openMenu(neighbour(st.open, 1), true); break;
        case "ArrowLeft": if (st.open !== HAMBURGER) openMenu(neighbour(st.open, -1), true); break;
        case "Enter": case "NumpadEnter": case "Space": if (st.lit >= 0) pick(0, st.lit); break;
        case "Escape": {
          const open = st.open;
          closeMenu(); // one level: the keyboard stays on the title (the hamburger for the drawer)
          st.title = open;
          const t = titleNode(open);
          if (t) canvas.SetAccessibilityFocus(t);
          paintBar();
          break;
        }
        default: closeSub(); keys(); light(step(st.lit, key)); // a submenu the mouse opened closes: the keys move in its menu
      }
    };
    /** Alt let go with nothing pressed with it: the keyboard goes onto the bar, or, when it is there, back where it was. */
    const onUp = (key: InputKey, e: KeyboardEvent) => {
      if (suspended() || (key !== "AltLeft" && key !== "AltRight") || !st.altAlone) return;
      st.altAlone = false;
      const focused = canvas.AccessibilityManager.FocusedNode;
      if (KeyboardManager.IsOwnedByElement(e) && !(focused && focused.Superview === canvas)) return; // a page field keeps its keys
      e.preventDefault();
      if (st.open >= 0 || st.title >= 0) { leaveBar(); return; }
      enterBar();
      st.title = barOrder()[0];
      const t = titleNode(st.title);
      if (t) canvas.SetAccessibilityFocus(t);
      paintBar();
    };
    const onChar = () => {};
    // A real mouse move takes over from the keyboard, as desktop menu bars: over a title other than the open menu's it
    // opens that one, also when the mouse was already resting on it while the keys moved on (no new hover then)
    let lastMove: { X: number; Y: number } | undefined;
    const onMove = (e: PointerEvent) => {
      if (lastMove && lastMove.X === e.clientX && lastMove.Y === e.clientY) return; // no move: a menu opening under a resting mouse
      lastMove = { X: e.clientX, Y: e.clientY };
      st.mouseAt = performance.now();
      if (!st.keys || st.hovered < 0 || suspended()) return;
      const h = st.hovered;
      if (isOpen() && st.open !== h && st.open !== HAMBURGER && h !== HAMBURGER) { st.keys = false; openMenu(h, false); return; }
      if (!isOpen() && st.title >= 0) return; // the keyboard on the bar (Alt): a resting title keeps its look until a click
      st.keys = false;
      paintBar();
    };
    // a press anywhere off the titles with the keyboard on the bar and no menu open lets the bar go; the press goes on
    const onPress = (e: PointerEvent) => {
      if (!st.onBar || isOpen() || suspended()) return;
      const r = canvas.Element.getBoundingClientRect(), scale = canvas.RenderingScale;
      const x = (e.clientX - r.left) * scale, y = (e.clientY - r.top) * scale;
      const onTitle = barOrder().some((i) => { const p = titleNode(i)?.GetAccessibilityPixelRect(); return !!p && x >= p.Left && x <= p.Right && y >= p.Top && y <= p.Bottom; });
      if (onTitle) return;
      const focused = canvas.AccessibilityManager.FocusedNode;
      dropBar();
      if (focused && barOrder().some((i) => titleNode(i) === focused)) canvas.KeyboardFocusNode = undefined;
    };
    // Tab (or a screen reader) moved the focus off the bar and its menus: the bar lets go, the focus stays where it went
    const onFocusIn = () => {
      if (!st.onBar) return;
      const node = canvas.AccessibilityManager.FocusedNode;
      if (!node || isMenuNode(node)) return;
      if (isOpen()) closeMenu();
      dropBar();
    };
    // another window took the keyboard
    const onBlur = () => { if (st.onBar) leaveBar(); else if (st.open >= 0 && st.open !== HAMBURGER) leaveBar(); };
    KeyboardManager.Subscribe(onKey, onChar, onUp);
    window.addEventListener("pointermove", onMove, true);
    window.addEventListener("pointerdown", onPress, true);
    window.addEventListener("focusin", onFocusIn);
    window.addEventListener("blur", onBlur);
    // titles on a wide window, the hamburger on a narrow one; an open menu closes when the width crosses
    const resized = () => {
      const n = canvas.Element.clientWidth < NARROW;
      if (n === st.narrow) return;
      if (st.open >= 0 || st.onBar) leaveBar();
      st.narrow = n;
      setNarrow(n);
    };
    const observer = new ResizeObserver(resized);
    observer.observe(canvas.Element);
    resized();
    return () => {
      KeyboardManager.Unsubscribe(onKey, onChar, onUp);
      window.removeEventListener("pointermove", onMove, true);
      window.removeEventListener("pointerdown", onPress, true);
      window.removeEventListener("focusin", onFocusIn);
      window.removeEventListener("blur", onBlur);
      observer.disconnect();
      canvas.PopupWindowClosed.delete(onPopupClosed);
      listeners.Route = undefined;
      listeners.Navigated = undefined;
    };
    // the handlers read refs only
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [canvas]);

  // the drawer's lines were committed: their views are registered, the keyboard can light one
  useEffect(() => { const f = st.afterRows; st.afterRows = undefined; f?.(); });

  /** One line of a dropdown (level 0), its submenu (1) or the drawer. */
  function LineView({ row, level }: { row: Row & { Kind: "line" }; level: Level }) {
    const on = enabled(row.Line), i = row.Index;
    const opens = level === 0 && !!row.Line.Sub && st.open !== HAMBURGER;
    return (
      <SkiaShape HorizontalOptions="Fill" Padding={LINE_PADDING} Margin={row.Sub && st.open === HAMBURGER ? SUB_MARGIN : undefined}
        AccessibilityRole={Aria.RoleMenuItem} AccessibilityLabel={row.Line.Text}
        AccessibilityCanInteract={on} AccessibilityExpanded={opens ? false : undefined}
        ref={(v: SkiaShapeCtrl | null) => { if (v) (level === 0 ? st.views : st.sub.views)[i] = v; }}
        HoverChanged={(_, over) => {
          if (!over) {
            // the mouse left the line it lit: no line is lit (a line the keyboard lit, an open submenu's line stay)
            if (st.keys) return;
            if (level === 0 && st.lit === i && st.sub.owner !== i) st.lit = -1;
            else if (level === 1 && st.sub.lit === i) st.sub.lit = -1;
            paintLines();
            return;
          }
          if (!mouseTakesOver() || !on) return; // a menu opening under a resting mouse leaves the keyboard's line lit
          st.keys = false;
          if (level === 1) { st.sub.inside = true; st.sub.lit = i; paintLines(); return; }
          // the mouse on a line that opens a submenu opens it, on another line the one open closes
          st.sub.inside = false;
          light(i);
          if (opens) openSub(i, false); else closeSub();
        }}
        Tapped={(_, e) => { if (primary(e)) pick(level, i); }}>
        <SkiaLabel Text={row.Line.Text} FontSize={14} TextColor={on ? Colors.White : MUTED} VerticalOptions="Center" AccessibilityRole={Aria.RolePresentation} />
        <SkiaLabel Text={opens ? "›" : ""} FontSize={14} TextColor={MUTED} HorizontalOptions="End" VerticalOptions="Center" AccessibilityRole={Aria.RolePresentation} />
        {/* a point at the line's top-right outer corner (past its 12 pt padding, up its 7 pt padding, the panel's 4 pt and 1 px stroke, and
            the point itself): the submenu opens below it, beside the line, its first line level with this one */}
        {opens && <SkiaShape WidthRequest={1} HeightRequest={1} BackgroundColor={Colors.Transparent} HorizontalOptions="End" VerticalOptions="Start"
          TranslationX={12} TranslationY={-13} AccessibilityRole={Aria.RolePresentation} ref={(v: SkiaShapeCtrl | null) => { if (v) st.marks[i] = v; }} />}
      </SkiaShape>
    );
  }
  function Rows({ rows, level = 0 }: { rows: Row[]; level?: Level }) {
    return rows.map((r, k) => r.Kind === "line" ? <LineView key={k} row={r} level={level} />
      : r.Kind === "separator" ? <SkiaShape key={k} HeightRequest={1} HorizontalOptions="Fill" BackgroundColor={EDGE} Margin={SEPARATOR_MARGIN} AccessibilityRole={Aria.RoleSeparator} />
      : r.Kind === "heading" ? <SkiaLabel key={k} Text={r.Text} FontSize={12} FontFamily="FontTextBold" TextColor={ACCENT} Margin={HEADING_MARGIN} AccessibilityRole={Aria.RoleHeading} />
      : <SkiaLabel key={k} Text={r.Text} FontSize={13} TextColor={MUTED} Margin={CAPTION_MARGIN} AccessibilityRole={Aria.RoleHeading} />);
  }
  /** A menu's or a submenu's panel: its own React root (a popup window). */
  function Panel({ rows, title, level }: { rows: Row[]; title: string; level: Level }) {
    return (
      <SkiaShape BackgroundColor={PANEL} StrokeColor={EDGE} StrokeWidth={1} WidthRequest={240} Padding={PANEL_PADDING} Shadows={SHADOWS}>
        {/* as tall as its lines, never taller than the window under the bar: it scrolls then */}
        <SkiaScroll Orientation="Vertical" HorizontalOptions="Fill" MaximumHeightRequest={Math.max(120, (canvas?.Element.clientHeight ?? 660) - 60)}>
          <SkiaStack Spacing={0} HorizontalOptions="Fill" AccessibilityRole={Aria.RoleMenu} AccessibilityLabel={title} KeyboardWrap>
            <Rows rows={rows} level={level} />
          </SkiaStack>
        </SkiaScroll>
      </SkiaShape>
    );
  }

  return (
    <>
      <SkiaShape HorizontalOptions="Fill" VerticalOptions="Start" HeightRequest={40} BackgroundColor={BAR} Padding={BAR_PADDING} ZIndex={150}>
        {!narrow && (
          <SkiaRow Spacing={2} VerticalOptions="Center" AccessibilityRole={Aria.RoleMenuBar} AccessibilityLabel="Menu bar" KeyboardWrap>
            {MENUS.map((m, i) => (
              <SkiaShape key={m.Title} Padding={TITLE_PADDING} BackgroundColor={Colors.Transparent}
                AccessibilityRole={Aria.RoleMenuItem} AccessibilityLabel={m.Title} AccessibilityExpanded={false}
                ref={(v: SkiaShapeCtrl | null) => { if (v) titles.current[i] = v; }}
                HoverChanged={(_, on) => {
                  st.hovered = on ? i : st.hovered === i ? -1 : st.hovered;
                  if (on && mouseTakesOver()) st.keys = false; // a real mouse move over a title takes the highlight from the keyboard
                  // while a menu is open, the mouse over another title opens that one
                  if (on && isOpen() && st.open !== i && st.open !== HAMBURGER && mouseTakesOver()) { st.keys = false; openMenu(i, false); }
                  paintBar();
                }}
                Tapped={(_, e) => tapTitle(i, e)}>
                {/* the accelerator letter (Alt + it opens the menu) is underlined, as in desktop menu bars */}
                <SkiaLabel FontSize={14} TextColor={Colors.White} AccessibilityRole={Aria.RolePresentation}>
                  <TextSpan Text={m.Title.slice(0, 1)} Underline />
                  <TextSpan Text={m.Title.slice(1)} />
                </SkiaLabel>
              </SkiaShape>
            ))}
          </SkiaRow>
        )}
        {narrow && (
          <SkiaShape ref={hamburger} WidthRequest={36} HeightRequest={32} VerticalOptions="Center" BackgroundColor={Colors.Transparent}
            AccessibilityRole={Aria.RoleMenuItem} AccessibilityLabel="Menu" AccessibilityExpanded={false}
            HoverChanged={(_, on) => { st.hovered = on ? HAMBURGER : st.hovered === HAMBURGER ? -1 : st.hovered; paintBar(); }}
            Tapped={(_, e) => tapTitle(HAMBURGER, e)}>
            <SkiaSvg SvgString={HAMBURGER_ICON} WidthRequest={20} HeightRequest={20} TintColor={Colors.White} HorizontalOptions="Center" VerticalOptions="Center" />
          </SkiaShape>
        )}
        {/* the line under the bar */}
        <SkiaShape HeightRequest={1} HorizontalOptions="Fill" VerticalOptions="End" BackgroundColor="#343A40" Margin={new Thickness(-8, 0)} />
      </SkiaShape>

      {/* the drawer (narrow): over the full window, sliding in from the left over the dimmed page */}
      <SkiaLayer ref={drawerHost} HorizontalOptions="Fill" VerticalOptions="Fill" IsVisible={false} ZIndex={200}>
      <SkiaLayer ref={dim} HorizontalOptions="Fill" VerticalOptions="Fill" BackgroundColor="#99000000" Opacity={0} Tapped={() => leaveBar()} />
      <SkiaDrawer ref={drawer} Direction="FromLeft" HeaderSize={0} Bounces={false} WidthRequest={320} HorizontalOptions="Start" VerticalOptions="Fill"
        IsOpenChanged={(_, open) => { if (!open && st.drawerOpen && st.open === HAMBURGER) leaveBar(); }}>
        <SkiaShape HorizontalOptions="Fill" VerticalOptions="Fill" BackgroundColor={PANEL} Tapped={() => leaveBar()}>
          <SkiaStack Spacing={0} VerticalOptions="Fill">
            <SkiaLabel Text={APP_NAME} FontSize={18} FontFamily="FontTextBold" TextColor={Colors.White} Margin={new Thickness(16, 18, 16, 10)} AccessibilityRole={Aria.RolePresentation} />
            <SkiaShape HeightRequest={1} HorizontalOptions="Fill" BackgroundColor={EDGE} />
            {/* every line in reach, whatever the window's height */}
            <SkiaScroll ref={drawerScroll} Orientation="Vertical" HorizontalOptions="Fill" VerticalOptions="Fill">
              <SkiaStack Spacing={0} HorizontalOptions="Fill" Padding={new Thickness(4, 0, 4, 16)} AccessibilityRole={Aria.RoleMenu} AccessibilityLabel="Menu" KeyboardWrap>
                <Rows rows={st.drawerRows} />
              </SkiaStack>
            </SkiaScroll>
          </SkiaStack>
        </SkiaShape>
      </SkiaDrawer>
      </SkiaLayer>
    </>
  );
}
