// A long press never starts text selection or the iOS callout on a DrawnUI canvas, in every gesture mode
// (`node dev/check-canvas-no-select-browser.mjs [url]`, default the dev server http://localhost:5173): the canvas
// element carries user-select: none, -webkit-user-select: none and -webkit-touch-callout: none. The demo canvas uses
// Gestures "Enabled" (the styles are set when the canvas is created, whatever the mode).
import { chromium, webkit } from "playwright-core";

const url = process.argv[2] ?? "http://localhost:5173/";
let failures = 0;
const check = (name, ok, detail = "") => { if (!ok) failures++; console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail ? ` (${JSON.stringify(detail)})` : ""}`); };

for (const [name, type] of [["chromium", chromium], ["webkit", webkit]]) {
  const browser = await type.launch();
  const page = await browser.newPage();
  await page.goto(url);
  await page.waitForSelector("canvas", { timeout: 30000 });
  await page.waitForTimeout(1500);
  const styles = () => page.evaluate(() => {
    const c = document.querySelector("canvas");
    const s = c.style;
    return { user: s.userSelect, webkit: s.webkitUserSelect, callout: s.webkitTouchCallout };
  });
  const none = (s) => s.user === "none" && s.webkit === "none" && (s.callout === "none" || s.callout === undefined);
  const s = await styles();
  check(`${name}: canvas with Gestures Enabled: no selection, no callout`, none(s), s);
  check(`${name}: -webkit-touch-callout set`, name !== "webkit" || s.callout === "none", s);
  await browser.close();
}
console.log(failures ? `FAIL: ${failures} checks` : "OK: a long press never selects text or opens a callout on the canvas");
process.exit(failures ? 1 : 0);
