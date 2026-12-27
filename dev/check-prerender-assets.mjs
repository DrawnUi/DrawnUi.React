// Every screen loads all its files, opened directly at its pre-rendered page and opened from an old #/route link (the
// app then moves to the clean address with the history API, so relative addresses resolve against that sub-path) (`node dev/check-prerender-assets.mjs [base url]`,
// Chromium and WebKit, default http://localhost:4173; build with DRAWNUI_PRERENDER=dist/demo and serve it first, or
// pass the live site's address, whose sitemap-pages.xml lists the pages).
// A page under a sub-path (/react-pong-game/) must resolve images and fonts from the app's root: any 4xx/5xx, or an
// asset served as an HTML page, fails.
import { readdirSync, existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
const { chromium, webkit } = createRequire(import.meta.url)("playwright-core");
const base = (process.argv[2] ?? "http://localhost:4173").replace(/\/$/, "");
// the pages of a local build, else the live site's own list (sitemap-pages.xml)
const pages = existsSync("dist/demo")
  ? ["", ...readdirSync("dist/demo", { withFileTypes: true })
    .filter((d) => d.isDirectory() && existsSync(`dist/demo/${d.name}/index.html`)).map((d) => `${d.name}/`)]
  : ["", ...[...(await (await fetch(`${base}/sitemap-pages.xml`)).text()).matchAll(/<loc>([^<]+)<\/loc>/g)]
    .map((m) => new URL(m[1]).pathname.replace(/^\//, "")).filter((p) => p)];
const routes = [...readFileSync("samples/demo/pages/catalog.ts", "utf8").matchAll(/route: "([^"]+)"/g)].map((m) => `#/${m[1]}`);
let failures = 0;
for (const [name, type] of [["chromium", chromium], ["webkit", webkit]]) {
  const browser = await type.launch();
  const page = await browser.newPage({ viewport: { width: 1000, height: 760 } });
  // a load the next navigation cancels is not a missing file (WebKit reports it as a page error): only what fails
  // while a page is open counts
  let bad = [], leaving = false;
  // a missing file is a 404 on the real host, but a dev server (vite preview) answers it with index.html: an asset that
  // comes back as a page counts as missing too
  page.on("response", (r) => {
    const u = new URL(r.url()), asset = /\.[a-z0-9]+$/i.test(u.pathname) && !u.pathname.endsWith(".html");
    if (r.status() >= 400 || (asset && (r.headers()["content-type"] ?? "").includes("text/html"))) bad.push(`${r.status()} ${r.url()}`);
  });
  page.on("pageerror", (e) => leaving || bad.push(`pageerror ${String(e).slice(0, 120)}`));
  for (const p of pages) {
    bad = []; leaving = true; await page.goto(`${base}/${p}`); leaving = false;
    await page.waitForTimeout(3500); // the idle-time photo preload and the screen's own images
    if (bad.length) { failures++; console.log(`FAIL ${name} /${p}: ${[...new Set(bad)].join(" | ")}`); }
  }
  for (const r of routes) {
    bad = []; leaving = true; await page.goto(`${base}/`); await page.goto(`${base}/${r}`); leaving = false;
    await page.waitForTimeout(3500);
    if (bad.length) { failures++; console.log(`FAIL ${name} /${r} (now ${new URL(page.url()).pathname}): ${[...new Set(bad)].join(" | ")}`); }
  }
  console.log(`${name}: ${pages.length} pages opened directly, ${routes.length} from #/route links`);
  await browser.close();
}
console.log(failures ? `FAIL ${failures}` : "OK");
process.exit(failures ? 1 : 0);
