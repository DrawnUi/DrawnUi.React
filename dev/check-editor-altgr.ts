// AltGr letters in a text field (`npm run check:editor-altgr`, C# 79271d0e): on Windows AltGr arrives as Ctrl + Alt, so
// AltGr + A / C / X / V type their letter ("ą" on a Polish layout) and are no Select all / Copy / Cut / Paste; Ctrl + A
// without Alt still selects all.
import { readFileSync } from "node:fs";
import { Super, Canvas, SkiaLayer, SkiaEditor } from "../src/index.ts";

declare const CanvasKitInit: (o: { locateFile: () => string }) => Promise<any>;
const ROOT = process.cwd();
const W = 400, H = 400;
let failures = 0;
const check = (name: string, ok: boolean, detail = "") => { if (!ok) failures++; console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail ? ` (${detail})` : ""}`); };

// ---- a window that dispatches like a browser: capture listeners, the target's own handler, then bubble listeners ----
type Listener = { f: (e: unknown) => void; capture: boolean };
const listeners = new Map<string, Listener[]>();
const on = (t: string, f: (e: unknown) => void, capture?: boolean) => { if (!listeners.has(t)) listeners.set(t, []); listeners.get(t)!.push({ f, capture: !!capture }); };
const dispatch = (t: string, e: unknown, atTarget?: () => void) => {
  for (const l of listeners.get(t) ?? []) if (l.capture) l.f(e);
  atTarget?.();
  for (const l of listeners.get(t) ?? []) if (!l.capture) l.f(e);
};
const style = () => ({}) as Record<string, string>;
const g = globalThis as unknown as Record<string, unknown>;
g.window = Object.assign(g.window ?? {}, {
  devicePixelRatio: 1, addEventListener: on, removeEventListener() {}, focus() {}, setTimeout, clearTimeout, setInterval, clearInterval,
  requestAnimationFrame: () => 1, cancelAnimationFrame() {}, self: g, top: g,
});
g.requestAnimationFrame = () => 1;
g.cancelAnimationFrame = () => {};
g.document = { documentElement: { style: style() }, body: { style: style(), appendChild() {} }, createElement: () => ({ style: style(), dataset: {}, setAttribute() {}, removeAttribute() {}, addEventListener() {}, removeEventListener() {}, setSelectionRange() {}, focus() {}, blur() {}, remove() {}, value: "" }), activeElement: null };
g.ResizeObserver = class { observe() {} disconnect() {} };
g.getComputedStyle = () => ({ overflowX: "visible", overflowY: "visible" });
const element = {
  clientWidth: W, clientHeight: H, width: 0, height: 0, style: style(),
  addEventListener: (t: string, f: (e: unknown) => void) => on(`el:${t}`, f), removeEventListener() {}, setPointerCapture() {},
  getBoundingClientRect: () => ({ left: 0, top: 0, width: W, height: H }),
} as unknown as HTMLCanvasElement;

const HOST = { tagName: "DIV", dataset: { drawnuiHost: "1" } };       // the canvas host: no drawn control has the DOM focus
const NODE = { tagName: "DIV", dataset: { a11yId: "7" } };            // an accessibility overlay node in DOM focus
const keyEvent = (type: string, code: string, target: unknown) => ({ type, code, key: code, target, ctrlKey: false, altKey: false, shiftKey: false, metaKey: false, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; }, stopPropagation() {} });

(async () => {
  const CK = await CanvasKitInit({ locateFile: () => `${ROOT}/node_modules/canvaskit-wasm/bin/full/canvaskit.wasm` });
  (Super as unknown as { CK: unknown }).CK = CK;
  CK.MakeSWCanvasSurface = () => CK.MakeSurface(W, H);
  const face = Super.LoadFace(readFileSync(`${ROOT}/samples/public/fonts/OpenSans-Regular.ttf`))!;
  Super.Fonts.set("FontText", new Map([[400, face]])); Super.DefaultTypeface = face; Super.DefaultFontAlias = "FontText";

  const canvas = new Canvas(element, (c) => { c.RenderingMode = "Default"; });
  canvas.AccessibilityManager.MinUpdateIntervalMs = 0;
  const frame = () => (canvas as unknown as { DrawNow(): void }).DrawNow();
  const editor = new SkiaEditor(); editor.WidthRequest = 300; editor.HeightRequest = 40; editor.Text = "ab";
  const root = new SkiaLayer(); root.WidthRequest = W; root.HeightRequest = H; root.AddSubView(editor);
  canvas.Content = root; frame(); frame();
  editor.IsFocused = true; frame();
  const PROXY = { tagName: "TEXTAREA", dataset: { drawnuiTextInput: "1" } };
  const key = (code: string, ch: string, mods: { ctrl?: boolean; alt?: boolean; altGraph?: boolean }, target: unknown) => {
    const e = { ...keyEvent("keydown", code, target), key: ch, ctrlKey: !!mods.ctrl, altKey: !!mods.alt, getModifierState: (m: string) => m === "AltGraph" && !!mods.altGraph };
    dispatch("keydown", e); frame();
    dispatch("keyup", { ...e, type: "keyup" }); frame();
    return e.defaultPrevented;
  };
  const altGr = { ctrl: true, alt: true, altGraph: true };
  for (const [code, ch] of [["KeyA", "ą"], ["KeyC", "ć"], ["KeyX", "ź"], ["KeyV", "ż"]]) {
    editor.Text = "ab"; frame();
    editor.CursorPosition = 2; key(code, ch, altGr, HOST);
    check(`AltGr + ${code.slice(3)} types "${ch}" (not a shortcut)`, editor.Text === `ab${ch}`, `text "${editor.Text}"`);
    editor.Text = "ab"; frame();
    const viaProxy = key(code, ch, altGr, PROXY);
    check(`AltGr + ${code.slice(3)} in the hidden textarea is left to the browser`, !viaProxy && editor.Text === "ab", `prevented ${viaProxy}, text "${editor.Text}"`);
  }
  editor.Text = "ab"; frame();
  const sel = key("KeyA", "a", { ctrl: true }, HOST);
  check("Ctrl + A still selects all", sel && editor.SelectionLength === 2, `prevented ${sel}, selected ${editor.SelectionLength}`);
  console.log(failures ? `FAIL: ${failures} checks` : "OK: AltGr letters type");
  process.exit(failures ? 1 : 0);
})();
