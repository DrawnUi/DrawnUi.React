// A TextSubmitted handler that focuses the next field (`npm run check:editor-next-field`): the next field gets only
// what is typed into it, the hidden textarea starts from its text, and it keeps the focus.
import { readFileSync } from "node:fs";
const created: { value: string; dataset: Record<string, string>; fire(t: string): void }[] = [];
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
g.document = { documentElement: { style: style() }, body: { style: style(), appendChild() {} }, createElement: () => { const ls: Record<string, ((e: unknown) => void)[]> = {}; const el = { style: style(), dataset: {}, setAttribute() {}, removeAttribute() {}, addEventListener: (t: string, f: (e: unknown) => void) => { (ls[t] ??= []).push(f); }, removeEventListener() {}, setSelectionRange() {}, focus() {}, blur() {}, remove() {}, value: "", fire: (t: string) => { for (const f of ls[t] ?? []) f({}); } }; created.push(el); return el; }, activeElement: null };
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
  const first = new SkiaEditor(), second = new SkiaEditor();
  for (const e of [first, second]) { e.WidthRequest = 300; e.HeightRequest = 40; }
  first.TextSubmitted = () => { second.IsFocused = true; };
  const root = new SkiaLayer(); root.WidthRequest = W; root.HeightRequest = H; root.AddSubView(first); root.AddSubView(second);
  canvas.Content = root; frame(); frame();
  first.IsFocused = true; frame();
  const ta = () => created.find((e) => e.dataset.drawnuiTextInput === "1")!;
  const type = (v: string) => { ta().value += v; ta().fire("input"); frame(); };
  type("Ana"); type("\n");
  check("Enter submits the first field and focuses the second", first.Text === "Ana" && second.IsFocused && !first.IsFocused, `first "${first.Text}", second focused ${second.IsFocused}`);
  check("the hidden textarea now holds the second field's text", ta().value === "", JSON.stringify(ta().value));
  type("x@y");
  check("text typed then goes to the second field only", second.Text === "x@y" && first.Text === "Ana", `first "${first.Text}", second "${second.Text}"`);
  console.log(failures ? `FAIL: ${failures} checks` : "OK: the next field gets its own text");
  process.exit(failures ? 1 : 0);
})();
