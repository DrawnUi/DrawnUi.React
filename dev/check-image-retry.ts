// SkiaImage.RetryLoading (DrawnUI for Rust `retry_loading`), checked in Node (`npm run check:image-retry`) with a fake
// fetch that counts requests and a fake clock for the retry timers:
// - 0 = no retry, 1 (default) = one, N = N, -1 = until the source changes; waits 1 s, 4 s, 15 s, then 15 s, from each failure;
// - Error once per failed try; a source that loads on a retry shows its picture;
// - a source change cancels the retry, and a later failure of the old source never reaches the control;
// - 10 controls on one source make one request per try;
// - recycled cells rebound 200 times leave no growing lists; the `online` event reloads every failed image;
// - stress: random rebinds while sources fail and come back mid-retry, random latency: every picture shown is its
//   cell's current source; Dispose stops the retry (no request for its source afterwards).
import { Super, SkiaImageManager, SkiaImage, ImageRetries, Canvas, CanvasLeaveWatchers, SKRect } from "../src/index.ts";

declare const CanvasKitInit: (o: { locateFile: () => string }) => Promise<any>;
const ROOT = process.cwd();
let failures = 0;
const check = (name: string, ok: boolean, detail = "") => { if (!ok) failures++; console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail ? ` (${detail})` : ""}`); };
const realTimeout = globalThis.setTimeout, realClear = globalThis.clearTimeout;
const settle = () => new Promise((r) => realTimeout(r, 25));

// fake clock for the retry timers (1 s and longer); shorter timers stay real
let now = 0, nextId = 1;
const timers = new Map<number, { at: number; f: () => void }>();
(globalThis as any).setTimeout = (f: () => void, ms = 0) => {
  if (ms < 1000) return realTimeout(f, ms);
  const id = nextId++; timers.set(id, { at: now + ms, f }); return id;
};
(globalThis as any).clearTimeout = (id: any) => { if (!timers.delete(id)) realClear(id); };
/** Moves the clock on by `ms`, firing the due timers in order; returns the times they fired at. */
async function advance(ms: number): Promise<number[]> {
  const end = now + ms, fired: number[] = [];
  for (;;) {
    const due = [...timers.entries()].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
    if (!due) break;
    timers.delete(due[0]); now = due[1].at; fired.push(now); due[1].f();
    await settle();
  }
  now = end;
  return fired;
}

(async () => {
  const CK = await CanvasKitInit({ locateFile: () => `${ROOT}/node_modules/canvaskit-wasm/bin/full/canvaskit.wasm` });
  (Super as unknown as { CK: unknown }).CK = CK;
  const surface = CK.MakeSurface(8, 8);
  surface.getCanvas().clear(CK.Color(200, 40, 40, 1));
  const snap = surface.makeImageSnapshot(); const png: Uint8Array = snap.encodeToBytes(); snap.delete(); surface.delete();

  SkiaImageManager.EnableHttpRetry = false;
  const requests = new Map<string, number>();
  const okAfter = new Map<string, number>(); // source served after that many failed requests
  (globalThis as { fetch: unknown }).fetch = async (url: string) => {
    const u = String(url).replace(/^.*\//, "");
    const n = (requests.get(u) ?? 0) + 1; requests.set(u, n);
    if (okAfter.has(u) && n > okAfter.get(u)!) return new Response(png, { status: 200 });
    return new Response("no", { status: 503 });
  };
  const req = (u: string) => requests.get(u) ?? 0;
  const image = (source: string, retry?: number) => {
    const c = new SkiaImage(); if (retry !== undefined) c.RetryLoading = retry;
    const errors: number[] = []; c.Error = () => errors.push(now);
    c.Source = `https://x.test/${source}`;
    return { c, errors };
  };

  // 0, 1 (default), 3 and -1
  for (const [name, n, expectTimes] of [["zero.png", 0, []], ["one.png", undefined, [1000]], ["three.png", 3, [1000, 5000, 20000]]] as const) {
    now = 0; const { c, errors } = image(name, n); await settle();
    const fired = await advance(120000);
    check(`RetryLoading ${n ?? "default 1"}: ${expectTimes.length} retries at ${JSON.stringify(expectTimes)}`,
      JSON.stringify(fired) === JSON.stringify(expectTimes) && req(name) === 1 + expectTimes.length && errors.length === req(name) && c.HasError,
      `fired ${JSON.stringify(fired)}, requests ${req(name)}, errors ${errors.length}`);
    c.Dispose();
  }
  now = 0;
  const forever = image("forever.png", -1); await settle();
  const firedForever = await advance(1000 + 4000 + 15000 * 6);
  check("RetryLoading -1: 1 s, 4 s, then every 15 s", JSON.stringify(firedForever) === JSON.stringify([1000, 5000, 20000, 35000, 50000, 65000, 80000, 95000]) && forever.errors.length === 9, JSON.stringify(firedForever));
  forever.c.Source = "https://x.test/other.png"; await settle();
  check("a source change cancels the retry: no timer left for the old source", !ImageRetries.entries.has("https://x.test/forever.png"));
  const before = req("forever.png");
  await advance(60000);
  check("the old source is never asked again", req("forever.png") === before);
  forever.c.Dispose(); await advance(60000);

  // a source that comes back on the 2nd retry shows its picture
  now = 0; okAfter.set("back.png", 2);
  const back = image("back.png", 5); await settle();
  await advance(1000); check("after a failed retry: still an error, no picture", back.c.HasError && !back.c.LoadedSource);
  await advance(4000);
  check("the next retry loads it: picture shown, no error, timer gone", !!back.c.LoadedSource && !back.c.HasError && !ImageRetries.entries.has("https://x.test/back.png") && back.errors.length === 2, `errors ${back.errors.length}`);
  back.c.Dispose();

  // a control waiting for its retry while another control loads the same source: it takes the picture at once
  now = 0; okAfter.set("late.png", 1);
  const early = image("late.png", -1); await settle();
  const late = image("late.png", -1); await settle();
  check("a waiting control takes the picture another control loaded, its timer gone", !!early.c.LoadedSource && !early.c.HasError && !!late.c.LoadedSource && !ImageRetries.entries.has("https://x.test/late.png") && timers.size === 0, `early ${!!early.c.LoadedSource}, timers ${timers.size}`);
  early.c.Dispose(); late.c.Dispose();

  // removed from the tree without Dispose (canvas ControlLeft, as SkiaLayout.RemoveSubView): out of the retries, no
  // request, nothing kept; drawn again it tries once
  now = 0;
  const removed = image("removed.png", -1); await settle();
  (Canvas.prototype.ControlLeft as Function).call({ AnimatingControls: new Map() }, removed.c, false);
  const r0 = req("removed.png");
  await advance(120000);
  check("removed without Dispose: no request, out of every list", req("removed.png") === r0 && !ImageRetries.entries.has("https://x.test/removed.png") && !ImageRetries.failed.has(removed.c) && !CanvasLeaveWatchers.has(removed.c) && timers.size === 0, `requests ${req("removed.png") - r0}, timers ${timers.size}`);
  okAfter.set("removed.png", r0);
  (removed.c as any).Paint({ Context: { Canvas: { save() {}, restore() {}, clipRect() {}, drawImageRectOptions() {}, drawImageRect() {} } }, Destination: new SKRect(0, 0, 10, 10), Scale: 1 });
  await settle();
  check("drawn again: one new try, shown", req("removed.png") === r0 + 1 && !!removed.c.LoadedSource, `requests ${req("removed.png") - r0}`);
  removed.c.Dispose();

  // 10 controls on one source: one request per try
  now = 0;
  const ten = Array.from({ length: 10 }, () => image("shared.png", 2)); await settle();
  check("10 controls: one first request", req("shared.png") === 1, String(req("shared.png")));
  await advance(1000);
  check("one request for the first retry, one timer", req("shared.png") === 2 && ImageRetries.entries.size <= 1, String(req("shared.png")));
  await advance(4000);
  check("one request for the second retry, every control told each try", req("shared.png") === 3 && ten.every((t) => t.errors.length === 3));
  for (const t of ten) t.c.Dispose();

  // recycled cells: 200 rebinds over failing sources
  now = 0;
  const cells = Array.from({ length: 5 }, () => image("cell-0.png", -1));
  for (let i = 1; i <= 200; i++) { cells[i % 5].c.Source = `https://x.test/cell-${i}.png`; if (i % 20 === 0) { await settle(); await advance(1000); } }
  await settle();
  const sizes = () => `${ImageRetries.entries.size} entries, ${ImageRetries.failed.size} failed, ${[...ImageRetries.entries.values()].reduce((a, r) => a + r.controls.size + r.out.size, 0)} waiting`;
  check("200 rebinds: lists hold only the 5 current sources", ImageRetries.entries.size <= 5 && ImageRetries.failed.size <= 5, sizes());
  for (const c of cells) c.c.Dispose();
  check("disposed: every list empty, no timer", ImageRetries.entries.size === 0 && ImageRetries.failed.size === 0 && timers.size === 0, sizes());

  // the network is back: every failed image reloads, whatever RetryLoading
  now = 0; okAfter.set("net.png", 1);
  const off = image("net.png", 0); await settle();
  check("RetryLoading 0: failed and waiting", off.c.HasError && req("net.png") === 1);
  ImageRetries.Online(); await settle();
  check("online: reloaded and shown", !!off.c.LoadedSource && !off.c.HasError && req("net.png") === 2);
  off.c.Dispose();

  // stress: 30 cells rebind at random over 12 sources whose loads take random time, fail and come back mid-retry;
  // each source's picture has its own color, so a picture that lands in the wrong cell is seen
  {
    let seed = 7; const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
    const colorOf = (i: number) => CK.Color((i * 53) % 256, (i * 97) % 256, (i * 151) % 256, 1);
    const pics = Array.from({ length: 12 }, (_, i) => {
      const s = CK.MakeSurface(4, 4); s.getCanvas().clear(colorOf(i));
      const sn = s.makeImageSnapshot(); const b: Uint8Array = sn.encodeToBytes(); sn.delete(); s.delete(); return b;
    });
    const up = new Set<number>();
    (globalThis as { fetch: unknown }).fetch = async (url: string) => {
      const i = Number(String(url).match(/s(\d+)\.png/)![1]);
      await new Promise((r) => realTimeout(r, 1 + Math.floor(rnd() * 40)));
      return up.has(i) && rnd() > 0.3 ? new Response(pics[i], { status: 200 }) : new Response("no", { status: 503 });
    };
    SkiaImageManager.Instance.ClearCache();
    const cells = Array.from({ length: 30 }, () => { const c = new SkiaImage(); c.RetryLoading = -1; return c; });
    for (let step = 0; step < 400; step++) {
      const c = cells[Math.floor(rnd() * cells.length)];
      c.Source = `https://x.test/s${Math.floor(rnd() * 12)}.png?stress`;
      if (rnd() < 0.15) { const i = Math.floor(rnd() * 12); if (up.has(i)) up.delete(i); else up.add(i); }
      if (step % 10 === 0) await advance(1000 + Math.floor(rnd() * 15000)); else await new Promise((r) => realTimeout(r, Math.floor(rnd() * 6)));
    }
    for (let i = 0; i < 12; i++) up.add(i);
    // until every cell shows its picture (a try fails 30% of the time): each pass waits for the answers, then lets the
    // timers armed by the failures fire
    for (let k = 0; k < 40 && cells.some((c) => !c.LoadedSource); k++) { await new Promise((r) => realTimeout(r, 60)); await advance(16000); }
    await new Promise((r) => realTimeout(r, 100));
    let wrong = 0, shown = 0, missing = 0;
    for (const c of cells) {
      const i = Number(c.Source.match(/s(\d+)\.png/)![1]);
      const img = c.LoadedSource;
      if (!img) { missing++; continue; }
      shown++;
      const px = img.readPixels(0, 0, { width: 1, height: 1, colorType: CK.ColorType.RGBA_8888, alphaType: CK.AlphaType.Unpremul, colorSpace: CK.ColorSpace.SRGB }) as Uint8Array;
      const want = colorOf(i);
      if (Math.abs(px[0] - want[0] * 255) > 1 || Math.abs(px[1] - want[1] * 255) > 1 || Math.abs(px[2] - want[2] * 255) > 1) wrong++;
    }
    check("stress, 400 random rebinds while sources fail and come back: every picture shown is its cell's current source", wrong === 0, `${shown} shown, ${missing} nothing, ${wrong} wrong`);
    check("stress: with every source back, every cell shows its picture", missing === 0, `${missing} empty`);

    // dispose stops the retry: no request for its source afterwards
    let after = 0;
    (globalThis as { fetch: unknown }).fetch = async (url: string) => { if (String(url).includes("gone.png")) after++; return new Response("no", { status: 503 }); };
    const gone = new SkiaImage(); gone.RetryLoading = -1; gone.Source = "https://x.test/gone.png"; await settle();
    const first = after; gone.Dispose(); after = 0;
    await advance(120000);
    check("dispose stops the retry: no request for its source afterwards", first === 1 && after === 0 && !ImageRetries.entries.has("https://x.test/gone.png"), `first ${first}, after ${after}`);
    for (const c of cells) c.Dispose();
  }

  console.log(failures ? `FAIL: ${failures} checks` : "OK: failed images retry as DrawnUI for Rust's retry_loading");
  process.exit(failures ? 1 : 0);
})();
