// Taps come from a finger, a pen and the LEFT mouse button only (`node dev/check-primary-tap-browser.mjs [url]`, default
// the dev server; DrawnUi.Net PrimaryButtonTapTests): a right or middle click on a switch does not toggle it, a left click
// and a touch tap do; a right click still opens the context menu. Chromium + WebKit.
import { chromium, webkit } from "playwright-core";

const url = (process.argv[2] ?? "http://localhost:5173/").replace(/\/?$/, "/");
let failures = 0;
const check = (name, ok, detail = "") => { if (!ok) failures++; console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail ? ` (${detail})` : ""}`); };
const node = (p, sel) => p.evaluate((sel) => { const e = [...document.querySelectorAll(".drawnui-a11y-node")].find((n) => (n.getAttribute("role") ?? "") === sel.role && (n.getAttribute("aria-label") ?? "").startsWith(sel.label)); if (!e) return null; const r = e.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2, checked: e.getAttribute("aria-checked") }; }, sel);

for (const [name, type] of [["chromium", chromium], ["webkit", webkit]]) {
  const browser = await type.launch();
  const page = await browser.newPage({ viewport: { width: 1000, height: 800 }, hasTouch: true });
  await page.goto(url + "#/looks"); await page.waitForTimeout(8000);
  const sw = { role: "switch", label: "Wi-Fi" };
  const at = await node(page, sw);
  const read = async () => { await page.waitForTimeout(1200); return (await node(page, sw))?.checked; };
  const before = at?.checked;
  await page.mouse.click(at.x, at.y); const afterLeft = await read();
  check(`${name}: a left click toggles it`, afterLeft !== before, `${before} -> ${afterLeft}`);
  await page.mouse.click(at.x, at.y, { button: "right" }); const afterRight = await read();
  for (const k of ["Escape", "Escape"]) { await page.keyboard.press(k); await page.waitForTimeout(200); }
  await page.mouse.click(at.x, at.y, { button: "middle" }); const afterMiddle = await read();
  check(`${name}: a right or middle click does not toggle the switch`, afterRight === afterLeft && afterMiddle === afterLeft, `${afterLeft} -> right ${afterRight} -> middle ${afterMiddle}`);
  await page.touchscreen.tap(at.x, at.y); const afterTouch = await read();
  check(`${name}: a touch tap toggles it`, afterTouch !== afterMiddle, `${afterMiddle} -> ${afterTouch}`);

  // the context menu still opens on a right click
  await page.goto(url + "#/menus"); await page.waitForTimeout(5000);
  const count = () => page.evaluate(() => document.querySelectorAll(".drawnui-a11y-node[role=menuitem]").length);
  const n0 = await count();
  await page.mouse.click(500, 600, { button: "right" }); await page.waitForTimeout(600);
  const n1 = await count();
  check(`${name}: a right click still opens the context menu`, n1 > n0, `${n0} -> ${n1} menu items`);
  await browser.close();
}
console.log(failures ? `FAIL: ${failures} checks` : "OK: taps come from the left mouse button, a finger and a pen");
process.exit(failures ? 1 : 0);
