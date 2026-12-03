// A tab that cannot show frames keeps the engine's sleeping animators on time without drawing (drawnui-cross 9f,
// DrawnUi.Rust 635f362), checked in Playwright's Chromium and WebKit against a running dev server
// (`node dev/check-hidden-tab.mjs [base url]`, default http://localhost:5173), on dev/fixtures/HiddenTabFixture.tsx: an
// animator that sleeps 250 ms between ticks keeps ticking while the page is hidden (document.hidden, no animation
// frames), no frame is drawn meanwhile, and the page draws again once shown. Headless browsers keep a background tab
// visible, so the fixture makes the page look hidden itself.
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
    await page.evaluate(async (src) => { (await import(src)).Mount(); }, `${base}/@fs/${process.cwd().replace(/\\/g, "/")}/dev/fixtures/HiddenTabFixture.tsx?v=${Date.now()}`);
    await sleep(1500);
    const state = () => page.evaluate(() => ({ ticks: window.__ht.Ticks, frames: window.__ht.Frames }));
    const visible = await state();
    await page.evaluate(() => window.__ht.Hide());
    await sleep(300);
    const h0 = await state();
    await sleep(2000);
    const h1 = await state();
    check(`${name}: while hidden the sleeping animator keeps ticking (~8 in 2 s)`, h1.ticks - h0.ticks >= 6, { ticks: h1.ticks - h0.ticks });
    check(`${name}: ... and no frame is drawn`, h1.frames === h0.frames, { frames: h1.frames - h0.frames });
    await page.evaluate(() => window.__ht.Show());
    await sleep(800);
    const shown = await state();
    check(`${name}: shown again, it draws`, shown.frames > h1.frames && visible.ticks > 0, { frames: shown.frames - h1.frames });
    check(`${name}: no page errors`, errors.length === 0, errors.join(" | "));
  } finally { await browser.close(); }
}
console.log(failures ? `FAIL: ${failures} checks` : "OK: a hidden tab keeps sleeping animators on time without drawing");
process.exit(failures ? 1 : 0);
