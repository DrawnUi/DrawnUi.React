// SkiaImage.RetryLoading (DrawnUI for Rust `retry_loading`), checked in Node (`npm run check:image-retry`) with a fake
// fetch that counts requests and a fake clock for the retry timers:
// - 0 = no retry, 1 (default) = one, N = N, -1 = until the source changes; waits 1 s, 4 s, 15 s, then 15 s, from each failure;
// - Error once per failed try; a source that loads on a retry shows its picture;
// - a source change cancels the retry, and a later failure of the old source never reaches the control;
// - 10 controls on one source make one request per try;
// - recycled cells rebound 200 times leave no growing lists; the `online` event reloads every failed image.
import { Super, SkiaImageManager, SkiaImage, ImageRetries } from "../src/index.ts";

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

  console.log(failures ? `FAIL: ${failures} checks` : "OK: failed images retry as DrawnUI for Rust's retry_loading");
  process.exit(failures ? 1 : 0);
})();
