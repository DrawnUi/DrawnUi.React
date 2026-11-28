// A scroll bar's thumb follows the content, checked in Playwright's Chromium and WebKit against a running dev server
// (`node dev/check-scrollbar-thumb.mjs [base url]`, default http://localhost:5173), on dev/fixtures/ScrollBarFixture.tsx: a
// custom SkiaScrollBar as a JSX child (Tag="ScrollBar"). After three wheel notches the thumb is DRAWN where its progress
// puts it (the bar is cached: its picture must follow the thumb), and its drawn length matches the viewport's share.
import { createRequire } from "node:module";
const { chromium, webkit } = createRequire(import.meta.url)("playwright-core");
const base = (process.argv[2] ?? "http://localhost:5173").replace(/\/$/, "");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failures = 0;
const check = (name, ok, detail = "") => { if (!ok) failures++; console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail ? ` (${JSON.stringify(detail)})` : ""}`); };

for (const [name, type] of [["chromium", chromium], ["webkit", webkit]]) {
  const browser = await type.launch();
  try {
    const page = await (await browser.newContext({ viewport: { width: 800, height: 600 } })).newPage();
    const errors = [];
    page.on("pageerror", (e) => errors.push(String(e).slice(0, 160)));
    await page.goto(`${base}/?r=shapes#/shapes`); await sleep(3000);
    await page.evaluate(async (src) => { (await import(src)).Mount(); }, `${base}/@fs/${process.cwd().replace(/\\/g, "/")}/dev/fixtures/ScrollBarFixture.tsx?v=${Date.now()}`);
    await sleep(2500);
    /** The drawn thumb (its blue pixels) in the bar strip at the right edge: first and last row. */
    const thumbRows = async () => {
      const shot = (await page.screenshot({ clip: { x: 385, y: 0, width: 15, height: 500 } })).toString("base64");
      return page.evaluate(async (b64) => {
        const img = new Image(); img.src = `data:image/png;base64,${b64}`; await img.decode();
        const c = document.createElement("canvas"); c.width = img.width; c.height = img.height;
        const g = c.getContext("2d"); g.drawImage(img, 0, 0);
        const d = g.getImageData(0, 0, img.width, img.height).data, rows = [];
        for (let y = 0; y < img.height; y++) for (let x = 0; x < img.width; x++) { const i = (y * img.width + x) * 4; if (d[i + 2] > 180 && d[i] < 60) { rows.push(y); break; } }
        return rows.length ? [rows[0], rows[rows.length - 1]] : null;
      }, shot);
    };
    await page.mouse.move(200, 250);
    for (let i = 0; i < 3; i++) { await page.mouse.wheel(0, 100); await sleep(250); }
    await sleep(600);
    const state = await page.evaluate(() => { const s = window.__sb, b = s.ScrollBar, t = b.thumb; return { ty: t.TranslationY, h: t.HeightRequest }; });
    const drawn = await thumbRows();
    check(`${name}: after the wheel the thumb is drawn where its progress puts it`, !!drawn && Math.abs(drawn[0] - state.ty) <= 3, { drawnTop: drawn?.[0], expectedTop: Math.round(state.ty) });
    check(`${name}: its drawn length is the viewport's share`, !!drawn && Math.abs(drawn[1] - drawn[0] + 1 - state.h) <= 4, { drawnLength: drawn ? drawn[1] - drawn[0] + 1 : null, expected: Math.round(state.h) });
    check(`${name}: no page errors`, errors.length === 0, errors.join(" | "));
  } finally { await browser.close(); }
}
console.log(failures ? `FAIL: ${failures} checks` : "OK: a scroll bar's thumb follows the content");
process.exit(failures ? 1 : 0);
