// Fullscreen from the app (Super.SetFullscreen / IsFullscreen / OnFullscreenChanged, DrawnUi.Rust b2503af), checked in
// Playwright's Chromium against a running dev server (`node dev/check-fullscreen.mjs [base url]`, default
// http://localhost:5173): dev/fixtures/FullscreenFixture.tsx toggles fullscreen from a drawn button. Tap on, the page
// leaves fullscreen by itself (as Esc does), tap on, tap off: one event each; a request without user input is refused
// with a warning and no event.
import { createRequire } from "node:module";
const { chromium } = createRequire(import.meta.url)("playwright-core");
const base = (process.argv[2] ?? "http://localhost:5173").replace(/\/$/, "");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failures = 0;
const check = (name, ok, detail = "") => { if (!ok) failures++; console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail ? ` (${detail})` : ""}`); };

const browser = await chromium.launch();
try {
  const page = await (await browser.newContext({ viewport: { width: 800, height: 600 } })).newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e).slice(0, 160)));
  await page.goto(`${base}/?r=shapes#/shapes`); await sleep(3000);
  const src = `${base}/@fs/${process.cwd().replace(/\\/g, "/")}/dev/fixtures/FullscreenFixture.tsx?v=${Date.now()}`;
  await page.evaluate(async (s) => { (await import(s)).Mount(); }, src);
  await sleep(1500);
  const state = () => page.evaluate(() => ({ events: [...window.__fullscreen.events], warnings: window.__fullscreen.warnings, full: !!document.fullscreenElement }));
  const tap = async () => { await page.mouse.click(120, 50); await sleep(800); };

  // a request without user input (made 6 s later: Playwright's evaluate counts as input, its activation lasts 5 s):
  // refused, a warning, no event
  await page.evaluate(async (s) => { (await import(s)).RequestWithoutInput(6000); }, src);
  await sleep(7000);
  let s = await state();
  check("a request without user input is refused: a warning, no event, still not fullscreen", !s.full && s.events.length === 0 && s.warnings === 1, JSON.stringify(s));

  await tap(); s = await state();
  check("tap: fullscreen, one event", s.full && s.events.join() === "true", JSON.stringify(s));
  await page.evaluate(() => document.exitFullscreen()); await sleep(800); s = await state(); // the browser's own exit, as Esc
  check("the page leaves fullscreen by itself (Esc): one event", !s.full && s.events.join() === "true,false", JSON.stringify(s));
  await tap(); s = await state();
  check("tap again: fullscreen, one event", s.full && s.events.join() === "true,false,true", JSON.stringify(s));
  await tap(); s = await state();
  check("tap off: back, one event", !s.full && s.events.join() === "true,false,true,false", JSON.stringify(s));
  check("no page errors", errors.length === 0, errors.join(" | "));
} finally { await browser.close(); }
console.log(failures ? `FAIL: ${failures} checks` : "OK: fullscreen from the app, one event per change");
process.exit(failures ? 1 : 0);
