// DrawnGame.AllowInBackground (drawnui-smart's spec, all engines), checked in Playwright's Chromium and WebKit against a
// running dev server (`node dev/check-game-background.mjs [base url]`, default http://localhost:5173), on
// dev/fixtures/GameBackgroundFixture.tsx, the page made hidden by the fixture (headless browsers keep tabs visible):
// "Loop" keeps calling GameLoop while hidden (about 60 a second here, deltas the real time between calls), "None" stops
// (also while a sleeping animator wakes beside it), nothing is drawn while hidden, and shown again a frame draws and the
// frames go on. Real background-tab rates (the browser's timer throttling) are measured by dev/measure-game-background.mjs.
import { createRequire } from "node:module";
const { chromium, webkit } = createRequire(import.meta.url)("playwright-core");
const base = (process.argv[2] ?? "http://localhost:5173").replace(/\/$/, "");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failures = 0;
const check = (name, ok, detail = "") => { if (!ok) failures++; console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail ? ` (${JSON.stringify(detail)})` : ""}`); };

for (const [name, type] of [["chromium", chromium], ["webkit", webkit]]) {
  const browser = await type.launch();
  try {
    const page = await (await browser.newContext()).newPage();
    const errors = [];
    page.on("pageerror", (e) => errors.push(String(e).slice(0, 160)));
    await page.goto(`${base}/?r=shapes#/shapes`); await sleep(3000);
    await page.evaluate(async (src) => { (await import(src)).Mount(); }, `${base}/@fs/${process.cwd().replace(/\\/g, "/")}/dev/fixtures/GameBackgroundFixture.tsx?v=${Date.now()}`);
    await sleep(1500);
    const state = () => page.evaluate(() => ({ loop: window.__gb.Loop.Calls, none: window.__gb.None.Calls, sleeper: window.__gb.Sleeper, frames: window.__gb.Frames }));
    const visible = await state();
    await page.evaluate(() => window.__gb.Hide());
    await sleep(100); // a frame the browser had already asked for before the page hid
    const h0 = await state();
    const t0 = Date.now();
    await sleep(2000);
    const h1 = await state();
    const secs = (Date.now() - t0) / 1000;
    const deltas = await page.evaluate((n) => window.__gb.Loop.Deltas.slice(n), h0.loop);
    const sorted = [...deltas].sort((a, b) => a - b), median = sorted[Math.floor(sorted.length / 2)] ?? 0;
    const sum = deltas.reduce((a, b) => a + b, 0);
    check(`${name}: visible, both loops run with the frames`, visible.loop > 10 && visible.none > 10, visible);
    check(`${name}: hidden, "Loop" keeps calling GameLoop (~60 a second)`, (h1.loop - h0.loop) / secs > 40, { perSecond: +((h1.loop - h0.loop) / secs).toFixed(1) });
    check(`${name}: ... its deltas are the real time between calls`, median > 0.012 && median < 0.03 && Math.abs(sum - secs) < 0.25, { medianMs: +(median * 1000).toFixed(1), sum: +sum.toFixed(2), secs });
    check(`${name}: hidden, "None" stops, also while a sleeping animator wakes beside it`, h1.none === h0.none && h1.sleeper - h0.sleeper >= 6, { none: h1.none - h0.none, sleeper: h1.sleeper - h0.sleeper });
    check(`${name}: nothing is drawn while hidden`, h1.frames === h0.frames, { frames: h1.frames - h0.frames });
    await page.evaluate(() => window.__gb.Show());
    await sleep(800);
    const shown = await state();
    check(`${name}: shown again, frames draw and both loops run with them`, shown.frames > h1.frames && shown.none > h1.none && shown.loop > h1.loop, { frames: shown.frames - h1.frames, none: shown.none - h1.none });
    check(`${name}: no page errors`, errors.length === 0, errors.join(" | "));
  } finally { await browser.close(); }
}
console.log(failures ? `FAIL: ${failures} checks` : "OK: a game loop keeps running in a hidden tab when it asks to");
process.exit(failures ? 1 : 0);
