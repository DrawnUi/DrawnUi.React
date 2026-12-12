// Browser history of a shell stack built from a hash (DrawnUi.Rust seed_history, found by cpc), checked in Playwright's
// Chromium against a running dev server (`node dev/check-shell-deeplink.mjs [base url]`, default http://localhost:5173)
// on the demo: a deep link (#/shapes/text loaded after another page) and a typed hash give one browser entry per page,
// so the nav bar's Back walks down one page at a time to the root and never leaves the app.
import { createRequire } from "node:module";
const { chromium } = createRequire(import.meta.url)("playwright-core");
const base = (process.argv[2] ?? "http://localhost:5173").replace(/\/$/, "");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failures = 0;
const check = (name, ok, detail = "") => { if (!ok) failures++; console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail ? ` (${detail})` : ""}`); };

const browser = await chromium.launch();
try {
  const page = await (await browser.newContext({ viewport: { width: 900, height: 700 } })).newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e).slice(0, 160)));
  const where = () => page.evaluate(() => ({ url: location.pathname + location.search + location.hash, back: !!document.querySelector('[aria-label="Back"]') }));
  /** The nav bar's Back, through the accessibility overlay (the button's own tap). */
  const back = async () => {
    const box = await page.evaluate(() => { const r = document.querySelector('[aria-label="Back"]')?.getBoundingClientRect(); return r && { x: r.x + r.width / 2, y: r.y + r.height / 2 }; });
    if (!box) return false;
    await page.mouse.click(box.x, box.y); await sleep(1500);
    return true;
  };
  const walk = async (label) => {
    let s = await where();
    check(`${label}: two pages open`, s.url.endsWith("#/shapes/text") && s.back, JSON.stringify(s));
    await back(); s = await where();
    check(`${label}: Back shows the first page, still in the app`, s.url === "/#/shapes" && s.back, JSON.stringify(s));
    await back(); s = await where();
    check(`${label}: Back again reaches the root`, s.url === "/" && !s.back, JSON.stringify(s));
  };

  // a deep link in a tab that had another page before
  await page.goto(`${base}/?before=1`); await sleep(2500);
  await page.goto(`${base}/#/shapes/text`); await sleep(3500);
  await walk("deep link");

  // a hash typed into the address bar at the root
  await page.evaluate(() => { location.hash = "#/shapes/text"; }); await sleep(2500);
  await walk("typed hash");
  check("no page errors", errors.length === 0, errors.join(" | "));
} finally { await browser.close(); }
console.log(failures ? `FAIL: ${failures} checks` : "OK: a stack built from a hash has one browser entry per page");
process.exit(failures ? 1 : 0);
