// A finger whose end the browser never sends (iOS Safari's page swipe: no pointerup / pointercancel / touchend for it),
// checked in Node (`npm run check:lost-finger`) through the Canvas pointer and touch listeners (drawnui-cross 6n-2):
// the browser's own count of fingers decides who is down, so the next lone finger is a first finger again (no pinch,
// the lost one is cancelled with no tap); touchend with no touch left, pagehide and a hidden page cancel what is
// still counted; a real pinch stays a pinch.
import { Super, Canvas, type SkiaGesturesParameters } from "../src/index.ts";

declare const CanvasKitInit: (o: { locateFile: () => string }) => Promise<any>;
const ROOT = process.cwd();
let failures = 0;
const check = (name: string, ok: boolean, detail = "") => { if (!ok) failures++; console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail ? ` (${detail})` : ""}`); };

const listeners = new Map<string, ((e: unknown) => void)[]>();
const on = (t: string, f: (e: unknown) => void) => { if (!listeners.has(t)) listeners.set(t, []); listeners.get(t)!.push(f); };
const fire = (t: string, e: unknown) => { for (const f of listeners.get(t) ?? []) f(e); };
const style = () => ({}) as Record<string, string>;
const g = globalThis as unknown as Record<string, unknown>;
g.window = Object.assign(g.window ?? {}, {
  devicePixelRatio: 1, addEventListener: (t: string, f: (e: unknown) => void) => on(`win:${t}`, f), removeEventListener() {}, focus() {},
  setTimeout, clearTimeout, setInterval, clearInterval, requestAnimationFrame: () => 1, cancelAnimationFrame() {}, self: g, top: g,
});
g.requestAnimationFrame = () => 1;
g.cancelAnimationFrame = () => {};
const doc = {
  documentElement: { style: style() }, body: { style: style(), appendChild() {} }, visibilityState: "visible",
  addEventListener: (t: string, f: (e: unknown) => void) => on(`doc:${t}`, f), removeEventListener() {},
  createElement: () => ({ style: style(), dataset: {}, setAttribute() {}, addEventListener() {}, removeEventListener() {}, setSelectionRange() {}, focus() {}, blur() {}, remove() {}, value: "" }), activeElement: null,
};
g.document = doc;
g.ResizeObserver = class { observe() {} disconnect() {} };
g.getComputedStyle = () => ({ overflowX: "visible", overflowY: "visible" });

(async () => {
  const CK = await CanvasKitInit({ locateFile: () => `${ROOT}/node_modules/canvaskit-wasm/bin/full/canvaskit.wasm` });
  (Super as unknown as { CK: unknown }).CK = CK;
  CK.MakeSWCanvasSurface = () => CK.MakeSurface(400, 400);
  const element = {
    clientWidth: 400, clientHeight: 400, width: 0, height: 0, style: style(),
    addEventListener: (t: string, f: (e: unknown) => void) => on(`el:${t}`, f), removeEventListener() {}, setPointerCapture() {}, releasePointerCapture() {},
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 400, height: 400 }),
  } as unknown as HTMLCanvasElement;
  const canvas = new Canvas(element, (c) => { c.RenderingMode = "Default"; });
  canvas.Gestures = "Lock";
  const inner = canvas as unknown as { pendingGestures: SkiaGesturesParameters[]; activeTouchIds: Set<number> };
  const gestures = () => inner.pendingGestures;
  // event times: real ones, 16 ms apart (the pan filters read the speed from them)
  const sleep = (t: number) => new Promise((r) => setTimeout(r, t));
  const ptr = (type: string, id: number, x: number, primary: boolean) =>
    fire(`el:${type}`, { type, pointerId: id, pointerType: "touch", isPrimary: primary, offsetX: x, offsetY: 100, clientX: x, clientY: 100, button: 0, buttons: type === "pointerup" ? 0 : 1, timeStamp: performance.now(), preventDefault() {} });
  const swipe = async (id: number, x: number) => { ptr("pointerdown", id, x, true); for (let i = 1; i <= 10; i++) { await sleep(16); ptr("pointermove", id, x + i * 9, true); } };

  await swipe(1, 100); // its pointerup / pointercancel / touchend never arrive
  gestures().length = 0;
  await swipe(2, 100);
  let gs = gestures();
  check("the lost finger is cancelled with no tap", gs.some((e) => e.Type === "Up" && e.Event.Id === 1) && !gs.some((e) => e.Type === "Tapped"), gs.map((e) => e.Type).join(","));
  const pans = gs.filter((e) => e.Type === "Panning");
  check("the next lone finger pans with no pinch", pans.length > 0 && pans.every((e) => e.Event.Manipulation === undefined && e.Event.NumberOfTouches === 1), `${pans.length} pans`);
  ptr("pointerup", 2, 190, true);
  check("then nothing stays down", inner.activeTouchIds.size === 0);

  await swipe(3, 100);
  fire("el:touchend", { type: "touchend", touches: { length: 0 }, changedTouches: [] });
  check("touchend with no touch left cancels a finger still counted", inner.activeTouchIds.size === 0);
  await swipe(4, 100);
  fire("win:pagehide", {});
  check("pagehide cancels every finger", inner.activeTouchIds.size === 0);
  await swipe(5, 100);
  doc.visibilityState = "hidden"; fire("doc:visibilitychange", {}); doc.visibilityState = "visible";
  check("a hidden page cancels every finger", inner.activeTouchIds.size === 0);

  gestures().length = 0;
  ptr("pointerdown", 6, 100, true);
  ptr("pointerdown", 7, 200, false);
  fire("el:touchstart", { type: "touchstart", touches: { length: 2 }, changedTouches: [] });
  ptr("pointermove", 7, 300, false);
  const last = gestures()[gestures().length - 1];
  check("a real pinch still pinches", last?.Type === "Panning" && last.Event.Manipulation?.TouchesCount === 2, `${last?.Type} ${last?.Event.Manipulation?.TouchesCount}`);

  {
    // second case (drawnui-cross 6n-2): one of two fingers is lost while the other stays down; Safari's identifiers can be negative
    for (const id of [...inner.activeTouchIds]) ptr("pointercancel", id, 0, false);
    const touch = (identifier: number, x: number) => ({ identifier, clientX: x, clientY: 100 });
    const tev = (type: string, touches: unknown[], changed: unknown[]) => fire(`el:${type}`, { type, touches, changedTouches: changed, preventDefault() {} });
    ptr("pointerdown", 11, 100, true); tev("touchstart", [touch(-7, 100)], [touch(-7, 100)]);
    ptr("pointerdown", 12, 300, false); tev("touchstart", [touch(-7, 100), touch(123456789, 300)], [touch(123456789, 300)]);
    // the first finger's end never arrives; the second moves
    ptr("pointermove", 12, 320, false); tev("touchmove", [touch(123456789, 320)], [touch(123456789, 320)]);
    check("second case: the lost finger is cancelled, the other stays down", !inner.activeTouchIds.has(11) && inner.activeTouchIds.has(12), [...inner.activeTouchIds].join(","));
    ptr("pointerdown", 13, 100, false); tev("touchstart", [touch(123456789, 320), touch(-9, 100)], [touch(-9, 100)]);
    check("second case: the next finger is a second finger with the one really down", inner.activeTouchIds.size === 2 && inner.activeTouchIds.has(13), [...inner.activeTouchIds].join(","));
    ptr("pointerup", 13, 100, false); tev("touchend", [touch(123456789, 320)], [touch(-9, 100)]);
    check("second case: a normal lift still ends with its pointerup", !inner.activeTouchIds.has(13) && inner.activeTouchIds.has(12));
    ptr("pointerup", 12, 320, true); tev("touchend", [], [touch(123456789, 320)]);
    check("second case: all up", inner.activeTouchIds.size === 0);
  }

  console.log(failures ? `FAIL: ${failures} checks` : "OK: lost finger");
  process.exit(failures ? 1 : 0);
})();
