// A source set from an image handler shows in the next frame (DrawnUi.Rust da6a7c3), checked in Playwright's Chromium and
// WebKit against a running dev server (`node dev/check-handler-source.mjs [base url]`, default http://localhost:5173):
// dev/fixtures/HandlerSourceFixture.tsx sets a visible SkiaImage's Source from a preload's handler and from another
// image's Success handler; the first frame drawn after each set shows the picture, no frame shows the place empty.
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
    const src = `${base}/@fs/${process.cwd().replace(/\\/g, "/")}/dev/fixtures/HandlerSourceFixture.tsx?v=${Date.now()}`;
    const stamp = Date.now();
    await page.evaluate(async ([s, a, b]) => { (await import(s)).Mount(a, b); }, [src, `${base}/images/nebula.jpg?t=${stamp}`, `${base}/images/dungeon.jpg?t=${stamp}`]);
    await sleep(4000);
    const st = await page.evaluate(() => window.__handlerSource);
    for (const k of ["preload", "success"]) {
      const c = st[k];
      check(`${name}: ${k} handler sets a visible image's Source: drawn in the first frame after it, no empty frame`,
        c.setAt >= 0 && c.firstShown === c.setAt + 1 && c.blankAfterSet === 0, `set at frame ${c.setAt}, shown at ${c.firstShown}, ${c.blankAfterSet} empty frames`);
    }
    check(`${name}: no page errors`, errors.length === 0, errors.join(" | "));
  } finally { await browser.close(); }
}
console.log(failures ? `FAIL: ${failures} checks` : "OK: a source set from an image handler shows in the next frame");
process.exit(failures ? 1 : 0);
