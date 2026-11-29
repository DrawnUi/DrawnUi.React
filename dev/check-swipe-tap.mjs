// SkiaScroll taps after a pan or on a fling (C# SwipeTapOrderTests), checked in Playwright's Chromium and WebKit against
// a running dev server (`node dev/check-swipe-tap.mjs [base url]`, default http://localhost:5173), on
// dev/fixtures/SwipeTapFixture.tsx, with the mouse and with touch (pointer events of type touch):
// a flick (short or long) taps no row and flings the list; a press on the flinging list stops it and taps no row; the
// next press taps its row; a plain press taps its row, and so does a click whose pointer moved 1-3 points (no drag
// under Canvas.FirstPanThresholdPoints); a 30 point drag scrolls. The Node twin (`npm run check:swipe-tap`) sends Tapped before and
// after Up through the canvas pipeline.
import { createRequire } from "node:module";
const { chromium, webkit } = createRequire(import.meta.url)("playwright-core");
const base = (process.argv[2] ?? "http://localhost:5173").replace(/\/$/, "");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failures = 0;
const check = (name, ok, detail = "") => { if (!ok) failures++; console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail ? ` (${JSON.stringify(detail)})` : ""}`); };

for (const [name, type] of [["chromium", chromium], ["webkit", webkit]]) {
  for (const input of ["mouse", "touch"]) {
    const browser = await type.launch();
    try {
      const page = await (await browser.newContext({ viewport: { width: 800, height: 700 }, hasTouch: input === "touch" })).newPage();
      const errors = [];
      page.on("pageerror", (e) => errors.push(String(e).slice(0, 160)));
      await page.goto(`${base}/?r=shapes#/shapes`); await sleep(3000);
      await page.evaluate(async (src) => { (await import(src)).Mount(); }, `${base}/@fs/${process.cwd().replace(/\\/g, "/")}/dev/fixtures/SwipeTapFixture.tsx?v=${Date.now()}`);
      await sleep(1500);
      // pointer events on the canvas, one move per frame like a real hand
      const ptr = (kind, x, y) => page.evaluate(([kind, x, y, input]) => {
        const el = document.elementFromPoint(x, y) ?? document.querySelector("canvas");
        el.dispatchEvent(new PointerEvent(kind, { bubbles: true, cancelable: true, composed: true, clientX: x, clientY: y, pointerId: input === "touch" ? 7 : 1, pointerType: input, isPrimary: true, button: kind === "pointermove" ? -1 : 0, buttons: kind === "pointerup" ? 0 : 1 }));
      }, [kind, x, y, input]);
      const drag = async (y0, y1, steps) => {
        await ptr("pointerdown", 200, y0);
        for (let i = 1; i <= steps; i++) { await ptr("pointermove", 200, y0 + ((y1 - y0) * i) / steps); await sleep(16); }
        await ptr("pointerup", 200, y1);
      };
      const press = async (x, y) => { await ptr("pointerdown", x, y); await sleep(40); await ptr("pointerup", x, y); };
      const state = () => page.evaluate(() => ({ taps: [...window.__st.Taps], scrolling: window.__st.Scroll.IsScrolling, offset: Math.round(window.__st.Scroll.ViewportOffsetY) }));
      const reset = () => page.evaluate(() => { window.__st.Taps.length = 0; });

      await press(200, 130); await sleep(500);
      check(`${name} ${input}: a plain press taps its row`, JSON.stringify((await state()).taps) === "[2]", await state());
      // a click whose pointer moves 1 / 2 / 3 points, one point a frame (C# DesktopClickMoveTests): no drag, a tap; 30 scrolls
      for (const dy of [1, 2, 3, 30]) {
        await reset();
        await ptr("pointerdown", 100, 150);
        const steps = Math.max(1, dy);
        for (let i = 1; i <= steps; i++) { await sleep(16); await ptr("pointermove", 100, 150 - (dy * i) / steps); }
        await sleep(30); await ptr("pointerup", 100, 150 - dy); await sleep(600);
        const c = await state();
        const tap = dy < 5;
        check(`${name} ${input}: a click whose pointer moved ${dy} points ${tap ? "taps its row" : "scrolls, no tap"}`,
          tap ? JSON.stringify(c.taps) === "[2]" && c.offset === 0 : c.taps.length === 0 && c.offset < -20, c);
        await page.evaluate(() => window.__st.Scroll.ScrollTo(0, 0, 0, false)); await sleep(300);
      }

      for (const [label, y0, y1, steps] of [["a long flick", 500, 200, 8], ["a short flick", 400, 370, 3]]) {
        await reset();
        await drag(y0, y1, steps); await sleep(60);
        const s = await state();
        await sleep(500);
        check(`${name} ${input}: ${label} taps no row`, (await state()).taps.length === 0, { right_after: s, later: await state() });
        if (label === "a long flick") {
          check(`${name} ${input}: ... and flings the list`, s.scrolling, s);
          await press(200, 300); await sleep(300);
          const t = await state();
          check(`${name} ${input}: a press on the flinging list stops it and taps no row`, t.taps.length === 0 && !t.scrolling, t);
          await press(200, 300); await sleep(500);
          check(`${name} ${input}: ... and the next press taps its row`, (await state()).taps.length === 1, await state());
        }
        await page.evaluate(() => window.__st.Scroll.ScrollTo(0, 0, 0, false)); await sleep(400);
      }
      check(`${name} ${input}: no page errors`, errors.length === 0, errors.join(" | "));
    } finally { await browser.close(); }
  }
}
console.log(failures ? `FAIL: ${failures} checks` : "OK: a press that panned or stopped a fling taps no row in the browser");
process.exit(failures ? 1 : 0);
