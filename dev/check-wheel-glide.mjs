// A mouse wheel notch glides as in DrawnUi.Net and DrawnUi.Rust, checked in Playwright's Chromium and WebKit against a
// running dev server (`node dev/check-wheel-glide.mjs [base url]`, default http://localhost:5173), on the scroll of
// dev/fixtures/FpsFixture.tsx: one notch moves WheelLineSize (150) points and comes to rest within ScrollingSpeedMs (400 ms,
// SpringOut, never past its target); the page does not keep moving after that.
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
    await page.evaluate(async (src) => { (await import(src)).Mount(); }, `${base}/@fs/${process.cwd().replace(/\\/g, "/")}/dev/fixtures/FpsFixture.tsx?v=${Date.now()}`);
    await sleep(2500);
    // one notch of the mouse wheel over the scroll, then the offset sampled on every frame for 1.2 s
    const trace = await page.evaluate(async () => {
      const s = window.__scroll, el = s.Superview.Element, out = [];
      const per = s.Superview.WheelDeltaPerNotch || 100;
      const t0 = performance.now(), y0 = s.ViewportOffsetY;
      el.dispatchEvent(new WheelEvent("wheel", { deltaY: per, deltaMode: 0, clientX: 200, clientY: 250, bubbles: true, cancelable: true }));
      await new Promise((r) => { const f = () => { out.push([Math.round(performance.now() - t0), s.ViewportOffsetY - y0]); if (performance.now() - t0 < 1200) requestAnimationFrame(f); else r(); }; requestAnimationFrame(f); });
      return out;
    });
    const final = trace[trace.length - 1][1];
    const restAt = trace.find(([, v]) => Math.abs(v - final) < 0.5)?.[0] ?? 9999;
    const beyond = Math.min(...trace.map(([, v]) => v));
    check(`${name}: one notch moves 150 pt`, Math.abs(final + 150) < 1, final);
    check(`${name}: it comes to rest within the 400 ms glide (no long tail)`, restAt <= 450, `rest at ${restAt} ms`);
    check(`${name}: it never goes past its target`, beyond >= final - 0.5, `${beyond} vs ${final}`);
    check(`${name}: no page errors`, errors.length === 0, errors.join(" | "));
  } finally { await browser.close(); }
}
console.log(failures ? `FAIL: ${failures} checks` : "OK: a wheel notch glides 150 pt and rests within 400 ms");
process.exit(failures ? 1 : 0);
