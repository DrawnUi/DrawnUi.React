// A focus move made by the app after a menu item was run with the MOUSE (drawnui-smart, found in DrawnUI for Rust web),
// checked in Playwright's Chromium and WebKit against a running dev server (`node dev/check-menu-focus.mjs [base url]`,
// default http://localhost:5173), on dev/fixtures/MenuFocusFixture.tsx: click the "File" title, click an item whose
// action moves the focus from code. The page focus must follow the app: no element of the menu bar keeps it, no focus
// ring is drawn on the title, and the next key reaches the control the app focused (a text field gets the letter; Enter
// on a button the app focused presses it).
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
    await page.evaluate(async (src) => { (await import(src)).Mount(); }, `${base}/@fs/${process.cwd().replace(/\\/g, "/")}/dev/fixtures/MenuFocusFixture.tsx?v=${Date.now()}`);
    await sleep(2500);
    const center = (label, role) => page.evaluate(([label, role]) => {
      const n = [...document.querySelectorAll(`[role="${role}"]`)].filter((x) => x.getAttribute("aria-label") === label).pop();
      if (!n) return null; const r = n.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
    }, [label, role]);
    const active = () => page.evaluate(() => {
      const a = document.activeElement;
      return { tag: a?.tagName, role: a?.getAttribute("role"), label: a?.getAttribute("aria-label"), ring: !!a?.matches?.(":focus-visible") };
    });
    const runItem = async (itemLabel) => {
      const t = await center("File", "menuitem"); await page.mouse.click(t.x, t.y); await sleep(700);
      const i = await center(itemLabel, "menuitem"); await page.mouse.click(i.x, i.y); await sleep(700);
    };
    // 1. "Find": the app focuses the text field
    await runItem("Find");
    const a1 = await active();
    check(`${name}: after Find, no menu bar element keeps the page focus`, a1.label !== "File" && a1.role !== "menuitem", a1);
    await page.keyboard.press("a"); await sleep(400);
    const typed = await page.evaluate(() => window.__mf.Editor.Text);
    const a1b = await active();
    check(`${name}: the next letter reaches the text field the app focused`, typed === "a", { typed });
    check(`${name}: and draws no focus ring on the File title`, !(a1b.label === "File" && a1b.ring), a1b);
    // 2. "Go": the app hands the keyboard to a button
    await page.mouse.click(700, 500); await sleep(400); // outside the fixture: the field gives the focus up
    await runItem("Go");
    const a2 = await active();
    check(`${name}: after Go, the page focus is on the button the app focused`, a2.label === "Target", a2);
    await page.keyboard.press("Enter"); await sleep(400);
    const taps = await page.evaluate(() => window.__mf.TargetTaps);
    check(`${name}: Enter presses that button, not the File title`, taps === 1, { taps, active: await active() });
    check(`${name}: no page errors`, errors.length === 0, errors.join(" | "));
  } finally { await browser.close(); }
}
console.log(failures ? `FAIL: ${failures} checks` : "OK: a focus move by the app after a mouse-run menu item takes the keys");
process.exit(failures ? 1 : 0);
