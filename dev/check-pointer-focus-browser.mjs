// A click or tap never shows the browser's focus ring (`node dev/check-pointer-focus-browser.mjs [url]`, default the
// live demo): after a key press (Tab, so the browser is in keyboard mode), a click on each control of several pages
// must leave no element showing an outline; Tab afterwards still shows the ring on the overlay node. Chromium + WebKit.
import { chromium, webkit } from "playwright-core";

const url = (process.argv[2] ?? "https://helloreact.drawnui.net/").replace(/\/?$/, "/");
let failures = 0;
const check = (name, ok, detail = "") => { if (!ok) failures++; console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail ? ` (${detail})` : ""}`); };
// the focused element, and whether the browser draws a ring on it now
const ring = (p) => p.evaluate(() => {
  const a = document.activeElement, s = a ? getComputedStyle(a) : undefined;
  // menu items draw their keyboard highlight on the canvas (no outline): for them the browser's focus-visible counts
  const menu = /^menuitem/.test(a?.getAttribute?.("role") ?? "");
  return { what: `${a?.getAttribute?.("role") ?? a?.tagName}:${(a?.getAttribute?.("aria-label") ?? "").slice(0, 24)}`, shown: !!s && ((s.outlineStyle !== "none" && parseFloat(s.outlineWidth) > 0) || (menu && a.matches(":focus-visible"))) };
});

for (const [name, type] of [["chromium", chromium], ["webkit", webkit]]) {
  const browser = await type.launch();
  const page = await browser.newPage({ viewport: { width: 1000, height: 800 } });
  for (const route of ["react-canvas-controls/", "react-text-editor/", "react-context-menu/"]) {
    await page.goto(url + route); await page.waitForTimeout(5000);
    const targets = await page.evaluate(() => [...document.querySelectorAll(".drawnui-a11y-node")]
      .filter((e) => /switch|checkbox|slider|textbox|radio|tab|option|menuitem|button/.test(e.getAttribute("role") ?? "") && !/^(Back|Home)$/.test(e.getAttribute("aria-label") ?? ""))
      .map((e) => { const r = e.getBoundingClientRect(); return { l: `${e.getAttribute("role")}:${(e.getAttribute("aria-label") ?? "").slice(0, 20)}`, x: r.x + r.width / 2, y: r.y + r.height / 2 }; })
      .filter((t) => t.y > 0 && t.y < 800).slice(0, 5));
    for (const t of targets) {
      await page.keyboard.press("Escape"); await page.keyboard.press("Tab"); await page.waitForTimeout(150);
      await page.mouse.click(t.x, t.y); await page.waitForTimeout(350);
      const r = await ring(page);
      check(`${name} ${route} click ${t.l}: no focus ring`, !r.shown, r.what);
    }
    for (const key of ["Escape", "Escape", "Tab"]) { await page.keyboard.press(key); await page.waitForTimeout(250); }
    const k = await ring(page);
    check(`${name} ${route} Tab after the clicks: the ring shows`, k.shown, k.what);
  }
  await browser.close();
}
console.log(failures ? `FAIL: ${failures} checks` : "OK: a click never shows the focus ring, the keyboard does");
process.exit(failures ? 1 : 0);
