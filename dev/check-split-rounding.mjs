// A split Column and a split Wrap never draw a cell past the layout's width, checked in Playwright's Chromium and WebKit
// against a running dev server (`node dev/check-split-rounding.mjs [base url]`, default http://localhost:5173), on
// dev/fixtures/SplitFixture.tsx, at widths where rounding the column width to the nearest pixel would overflow: 1000 px,
// 3 columns, spacing 16; 1001 px, 2 columns, spacing 0 (a .5 column); at device scale 1 and 1.75.
// The Node twin (`npm run check:split-rounding`) checks the same in pixels, ItemsSource included.
import { createRequire } from "node:module";
const { chromium, webkit } = createRequire(import.meta.url)("playwright-core");
const base = (process.argv[2] ?? "http://localhost:5173").replace(/\/$/, "");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failures = 0;
const check = (name, ok, detail = "") => { if (!ok) failures++; console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail ? ` (${JSON.stringify(detail)})` : ""}`); };

for (const [name, type] of [["chromium", chromium], ["webkit", webkit]]) {
  const browser = await type.launch();
  try {
    for (const dpr of [1, 1.75]) for (const [width, split, spacing] of [[1000, 3, 16], [1001, 2, 0]]) {
      const page = await (await browser.newContext({ viewport: { width: 1100, height: 600 }, deviceScaleFactor: dpr })).newPage();
      const errors = [];
      page.on("pageerror", (e) => errors.push(String(e).slice(0, 160)));
      await page.goto(`${base}/?r=shapes#/shapes`); await sleep(3000);
      await page.evaluate(async ([src, w, s, g]) => { (await import(src)).Mount(w, s, g); },
        [`${base}/@fs/${process.cwd().replace(/\\/g, "/")}/dev/fixtures/SplitFixture.tsx?v=${Date.now()}`, width, split, spacing]);
      await sleep(2000);
      const rects = await page.evaluate(() => [...document.querySelectorAll("[aria-label]")]
        .filter((n) => /^(Column|Wrap) \d$/.test(n.getAttribute("aria-label")))
        .map((n) => { const r = n.getBoundingClientRect(); return { label: n.getAttribute("aria-label"), left: r.left, right: r.right }; }));
      // the layout's width is the canvas surface: its pixels over the device scale (WebKit sizes a 1001 pt canvas at 1.75 to
      // 1752 px, 1001.14 pt), so the bound is that, never less than the CSS width
      const surface = await page.evaluate((w) => { const c = [...document.querySelectorAll("canvas")].find((x) => Math.abs(x.getBoundingClientRect().width - w) < 1); return c ? c.width / devicePixelRatio : 0; }, width);
      const bound = Math.max(width, surface, Math.ceil(width * dpr) / dpr); // the surface's whole pixels, whenever it is read
      for (const kind of ["Column", "Wrap"]) {
        const mine = rects.filter((r) => r.label.startsWith(kind));
        const right = Math.max(...mine.map((r) => r.right)), left = Math.min(...mine.map((r) => r.left));
        check(`${name} dpr ${dpr}: ${kind} Split ${split}, ${width} px, spacing ${spacing}: every cell inside the width`,
          mine.length === 7 && left >= -0.01 && right <= bound + 0.01 && bound - right < split, { cells: mine.length, left, right, surface });
      }
      check(`${name} dpr ${dpr} ${width} px: no page errors`, errors.length === 0, errors.join(" | "));
      await page.close();
    }
  } finally { await browser.close(); }
}
console.log(failures ? `FAIL: ${failures} checks` : "OK: split columns stay inside the layout in the browser");
process.exit(failures ? 1 : 0);
