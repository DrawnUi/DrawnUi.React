// MeasureVisible measuring ahead during a scroll (drawnui-cross "MeasureVisible measuring ahead"), in Playwright's
// Chromium against a running dev server (`node dev/check-measure-ahead.mjs [base url] [cpu throttle] [rounds]`, default
// http://localhost:5173, 6x, 3): dev/fixtures/MeasureAheadFixture.tsx, 10,000 uneven rows, scrolled 20,000 pt in 5 s
// from code 2 s after mount. Reports frames, gap median / p99 / max, late frames (> 1.5x median), the work per frame
// (cpuP50 / cpuP99) and the rows bound during the scroll (~160 come on screen; thousands = far rows measured mid-scroll).
import { createRequire } from "node:module";
const { chromium } = createRequire(import.meta.url)("playwright-core");
const base = (process.argv[2] ?? "http://localhost:5173").replace(/\/$/, "");
const throttle = +(process.argv[3] ?? 6), rounds = +(process.argv[4] ?? 3), noAhead = process.argv[5] === "off";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const browser = await chromium.launch({ args: ["--enable-gpu-rasterization"] });
try {
  for (let r = 1; r <= rounds; r++) {
    const page = await (await browser.newContext({ viewport: { width: 400, height: 700 } })).newPage();
    const errors = [];
    page.on("pageerror", (e) => errors.push(String(e).slice(0, 160)));
    await page.goto(`${base}/?r=shapes#/shapes`); await sleep(3000);
    await page.evaluate(async (src) => { (await import(src)).Mount(); }, `${base}/@fs/${process.cwd().replace(/\\/g, "/")}/dev/fixtures/MeasureAheadFixture.tsx?v=${Date.now()}`);
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Emulation.setCPUThrottlingRate", { rate: throttle });
    await sleep(2000);
    const res = await page.evaluate((off) => window.__ma.Run(off), noAhead);
    console.log(`round ${r} x${throttle}${noAhead ? " ahead OFF" : ""}: ${JSON.stringify(res)}${errors.length ? " ERRORS " + errors.join(" | ") : ""}`);
    await page.context().close();
  }
} finally { await browser.close(); }
