// SEO Pre-render in the browser (drawnui-react/prerender), checked in Playwright's Chromium and WebKit against a
// pre-rendered build served by `vite preview` (`node dev/check-prerender-browser.mjs [base url]`, default
// http://localhost:4173; build with DRAWNUI_PRERENDER=dist/demo first). A screen's clean address opens that screen,
// drops the static copy once the live overlay exists, survives reload; Back reaches the catalog at "/", Forward returns
// to the clean address; an old #/route link opens its screen and gets the clean address; a screen opened from the
// catalog writes its clean address.
import { createRequire } from "node:module";
const { chromium, webkit } = createRequire(import.meta.url)("playwright-core");
const base = (process.argv[2] ?? "http://localhost:4173").replace(/\/$/, "");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** The app's folder on the server ("/" or "/app/"): every address below is inside it. */
const P = new URL(`${base}/`).pathname;
let failures = 0;
const check = (name, ok, detail = "") => { if (!ok) failures++; console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail ? ` (${JSON.stringify(detail)})` : ""}`); };

for (const [name, type] of [["chromium", chromium], ["webkit", webkit]]) {
  const browser = await type.launch();
  const page = await (await browser.newContext({ viewport: { width: 1000, height: 760 } })).newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e).slice(0, 160)));
  const headings = () => page.evaluate(() => [...document.querySelectorAll('.drawnui-a11y-node[role="heading"]')].map((n) => n.getAttribute("aria-label") ?? n.textContent));
  /** Polls up to 30 s (a cold CanvasKit start) for a heading in the live overlay. */
  const shows = async (title) => { for (let i = 0; i < 300; i++) { if ((await headings()).includes(title)) return true; await sleep(100); } return false; };
  const path = () => page.evaluate(() => location.pathname + location.hash);
  /** Polls up to `ms` for `ok()`: a live site starts and animates slower than a local build. */
  const until = async (ok, ms = 10000) => { for (let t = 0; t < ms; t += 100) { if (await ok()) return true; await sleep(100); } return false; };
  const staticCopy = () => page.evaluate(() => !!document.getElementById("dui-static"));
  try {
    const raw = await (await page.request.get(`${base}/react-pong-game/`)).text();
    check(`${name}: the clean address serves the pre-rendered Pong page`, raw.includes("<h1>Pong</h1>") && raw.includes("<title>Pong game in React - DrawnUI for React</title>"));
    await page.goto(`${base}/react-pong-game/`);
    check(`${name}: deep link opens Pong`, await shows("Pong"), await headings());
    check(`${name}: static copy removed once the overlay has nodes`, await until(async () => !(await staticCopy())));
    check(`${name}: deep link keeps its clean address`, (await path()) === `${P}react-pong-game/`, await path());
    await page.reload();
    check(`${name}: reload stays on Pong`, (await shows("Pong")) && (await path()) === `${P}react-pong-game/`, await path());
    await sleep(800);
    await page.goBack(); await until(async () => !(await headings()).includes("Pong"));
    check(`${name}: Back reaches the catalog at /`, (await path()) === P && !(await headings()).includes("Pong"), [await path(), await headings()]);
    await page.goForward();
    check(`${name}: Forward returns to Pong at its clean address`, (await shows("Pong")) && (await path()) === `${P}react-pong-game/`, await path());
    await page.goto(`${base}/#/pong`);
    check(`${name}: an old #/pong link opens Pong`, await shows("Pong"), await headings());
    await sleep(500);
    check(`${name}: and gets the clean address`, (await path()) === `${P}react-pong-game/`, await path());
    await page.goBack(); await sleep(1200);
    check(`${name}: Back from it reaches the catalog`, (await path()) === P, await path());
    // a screen opened from the catalog (its card, through the overlay) writes its clean address
    await sleep(800);
    const opened = await page.evaluate(() => { const el = [...document.querySelectorAll(".drawnui-a11y-node")].find((n) => (n.getAttribute("aria-label") ?? "").startsWith("Shapes")); el?.click(); return !!el; });
    check(`${name}: catalog card Shapes found`, opened);
    check(`${name}: opening Shapes writes /react-canvas-shapes/`, (await shows("Shapes")) && (await path()) === `${P}react-canvas-shapes/`, await path());
    // Home from a screen's clean address, then another screen: the app's folder stays where the page was loaded
    await page.goto(`${base}/react-pong-game/`);
    await shows("Pong"); await sleep(800);
    await page.evaluate(() => [...document.querySelectorAll(".drawnui-a11y-node")].find((n) => n.getAttribute("aria-label") === "Home")?.click());
    await until(async () => (await headings()).includes("DrawnUI for React") && !(await headings()).includes("Pong"));
    check(`${name}: Home from Pong goes to the app's folder`, (await path()) === P, await path());
    await page.evaluate(() => [...document.querySelectorAll(".drawnui-a11y-node")].find((n) => (n.getAttribute("aria-label") ?? "").startsWith("Shapes"))?.click());
    check(`${name}: then Shapes opens at ${P}react-canvas-shapes/`, (await shows("Shapes")) && (await path()) === `${P}react-canvas-shapes/`, await path());
    // the tab title follows the screen: tap, Back, deep link, Back
    const tab = () => page.evaluate(() => document.title);
    const home = "DrawnUI for React \u2014 Skia canvas UI on CanvasKit", app = "DrawnUI for React";
    await page.goto(`${base}/`); await shows("DrawnUI for React"); await sleep(1200);
    check(`${name}: home keeps the site's title`, (await tab()) === home, await tab());
    await page.evaluate(() => [...document.querySelectorAll(".drawnui-a11y-node")].find((n) => (n.getAttribute("aria-label") ?? "").startsWith("Shapes"))?.click());
    await shows("Shapes"); await sleep(300);
    const shapesTitle = await tab();
    check(`${name}: a tap gives the screen's title`, shapesTitle.endsWith(` - ${app}`) && shapesTitle !== home, shapesTitle);
    await page.goBack(); await shows("DrawnUI for React");
    check(`${name}: Back gives the home title again`, await until(async () => (await tab()) === home, 3000), await tab());
    await page.goto(`${base}/react-pong-game/`); await shows("Pong"); await sleep(1200);
    const pongTitle = await tab();
    check(`${name}: a deep link has its page title`, pongTitle === `Pong game in React - ${app}`, pongTitle);
    await page.goBack(); await shows("DrawnUI for React"); await sleep(300);
    check(`${name}: Back from a deep link: home has the app title`, (await tab()) === app, await tab());
    check(`${name}: no page errors`, errors.length === 0, errors);
  } finally {
    await browser.close();
  }
}
console.log(failures ? `FAIL: ${failures} checks` : "OK: pre-rendered pages open, reload, go Back and Forward with their clean addresses");
process.exit(failures ? 1 : 0);
