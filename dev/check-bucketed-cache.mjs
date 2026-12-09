// Image caches on rounded-up surfaces draw as exact-size ones in the browser (WebGL), checked in Playwright's Chromium
// (real GPU) and WebKit against a running dev server (`node dev/check-bucketed-cache.mjs [base url]`, default
// http://localhost:5173): dev/fixtures/BucketedCacheFixture.tsx draws cards of uneven heights, straight and turned, once
// with rounded-up cache surfaces and once with exact ones; the screenshots match.
import { createRequire } from "node:module";
const { chromium, webkit } = createRequire(import.meta.url)("playwright-core");
const base = (process.argv[2] ?? "http://localhost:5173").replace(/\/$/, "");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failures = 0;
const check = (name, ok, detail = "") => { if (!ok) failures++; console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail ? ` (${detail})` : ""}`); };

for (const [name, type, args] of [["chromium", chromium, ["--use-angle=d3d11", "--enable-gpu", "--ignore-gpu-blocklist"]], ["webkit", webkit, []]]) {
  const browser = await type.launch({ args });
  try {
    const page = await (await browser.newContext({ viewport: { width: 800, height: 600 }, deviceScaleFactor: 1 })).newPage();
    const errors = [];
    page.on("pageerror", (e) => errors.push(String(e).slice(0, 160)));
    await page.goto(`${base}/?r=shapes#/shapes`); await sleep(3000);
    const src = `${base}/@fs/${process.cwd().replace(/\\/g, "/")}/dev/fixtures/BucketedCacheFixture.tsx?v=${Date.now()}`;
    for (const bucketed of [true, false]) { await page.evaluate(async ([s, b]) => { (await import(s)).Mount(b); }, [src, bucketed]); await sleep(3000); }
    // pixels read back from the WebGL surface at the end of a drawn frame
    const diff = await page.evaluate(() => {
      const { true: p, false: q } = window.__bucketPixels ?? {};
      if (!p || !q || p.length !== q.length) return { d: -1, lit: 0 };
      let d = 0, lit = 0;
      for (let i = 0; i < p.length; i += 4) { if (p[i] !== q[i] || p[i + 1] !== q[i + 1] || p[i + 2] !== q[i + 2]) d++; if (p[i] + p[i + 1] + p[i + 2] > 60) lit++; }
      return { d, lit };
    });
    check(`${name}: cards drawn`, diff.lit > 20000, `${diff.lit} lit pixels`);
    check(`${name}: rounded-up cache surfaces draw the same pixels as exact ones, straight and turned`, diff.d === 0, `${diff.d} pixels differ`);
    check(`${name}: no page errors`, errors.length === 0, errors.join(" | "));
  } finally { await browser.close(); }
}
console.log(failures ? `FAIL: ${failures} checks` : "OK: image caches on rounded-up surfaces draw as exact ones in the browser");
process.exit(failures ? 1 : 0);
