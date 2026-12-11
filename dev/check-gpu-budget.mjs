// GPU resource cache budget of an accelerated canvas (Super.GpuResourceCacheBytes, drawnui-smart 2026-12-11: 12 screens
// of 4-byte pixels in every engine), checked in Playwright's Chromium against a running dev server
// (`node dev/check-gpu-budget.mjs [base url]`, default http://localhost:5173): dev/fixtures/GpuBudgetFixture.tsx. A small
// canvas keeps Skia's 256 MB, a canvas past 5.6 million pixels gets 12 screens, an app value wins, 0 gives Skia's.
import { createRequire } from "node:module";
const { chromium } = createRequire(import.meta.url)("playwright-core");
const base = (process.argv[2] ?? "http://localhost:5173").replace(/\/$/, "");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failures = 0;
const check = (name, ok, detail = "") => { if (!ok) failures++; console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail ? ` (${detail})` : ""}`); };
const MB = 1024 * 1024;

const browser = await chromium.launch({ args: ["--use-angle=d3d11", "--enable-gpu", "--ignore-gpu-blocklist"] });
try {
  const page = await (await browser.newContext({ viewport: { width: 800, height: 600 } })).newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e).slice(0, 160)));
  await page.goto(`${base}/?r=shapes#/shapes`); await sleep(3000);
  const src = `${base}/@fs/${process.cwd().replace(/\\/g, "/")}/dev/fixtures/GpuBudgetFixture.tsx?v=${Date.now()}`;
  await page.evaluate(async (s) => { (await import(s)).Mount(); }, src);
  await sleep(1000);
  const last = () => page.evaluate(() => window.__budget.at(-1));
  const resize = async (w, h, bytes) => { await page.evaluate(async ([s, w, h, b]) => { (await import(s)).Resize(w, h, b); }, [src, w, h, bytes]); await sleep(800); return last(); };

  let b = await last();
  check("a 400x300 canvas keeps Skia's 256 MB", b?.asked === 256 * MB && b.set === 256 * MB, JSON.stringify(b));
  b = await resize(3000, 2000, -1);
  check("a 3000x2000 canvas gets 12 screens (288 000 000 bytes)", b?.asked === 3000 * 2000 * 48 && b.set === b.asked, JSON.stringify(b));
  b = await resize(1000, 800, 64 * MB);
  check("an app value wins (64 MB)", b?.asked === 64 * MB && b.set === 64 * MB, JSON.stringify(b));
  b = await resize(900, 700, 0);
  check("0 gives Skia's 256 MB", b?.asked === 256 * MB && b.set === 256 * MB, JSON.stringify(b));
  check("no page errors", errors.length === 0, errors.join(" | "));
} finally { await browser.close(); }
console.log(failures ? `FAIL: ${failures} checks` : "OK: GPU resource cache budget of 12 screens, app value kept");
process.exit(failures ? 1 : 0);
