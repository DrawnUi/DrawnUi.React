// The Tooltips & Menus page's menu bar lets the keyboard go as native menu bars do (drawnui-smart, DrawnUi.Net f60a820ae),
// checked in Playwright's Chromium and WebKit against a running dev server (`node dev/check-menubar-leave.mjs [base url]`,
// default http://localhost:5173): Alt alone puts the keyboard on the bar (File lit), then
// 1. a press anywhere off the titles leaves the bar: File no longer lit, Right no longer goes round the titles, and the
//    press still reaches what is under it (the dropdown button there opens its menu);
// 2. the window losing focus leaves it too;
// 3. Tab to the next control and Enter on it leave no title lit.
import { createRequire } from "node:module";
const { chromium, webkit } = createRequire(import.meta.url)("playwright-core");
const base = (process.argv[2] ?? "http://localhost:5173").replace(/\/$/, "");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failures = 0;
const check = (name, ok, detail = "") => { if (!ok) failures++; console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail ? ` (${JSON.stringify(detail)})` : ""}`); };

for (const [name, type] of [["chromium", chromium], ["webkit", webkit]]) {
  const browser = await type.launch();
  try {
    const page = await (await browser.newContext({ viewport: { width: 1000, height: 800 } })).newPage();
    const errors = [];
    page.on("pageerror", (e) => errors.push(String(e).slice(0, 160)));
    await page.goto(`${base}/?r=menus#/menus`); await sleep(4000);
    const box = (label, role) => page.evaluate(([label, role]) => {
      // the page's own bar: the app menu bar above the shell has a File too (its titles sit in the top 40 points)
      const n = [...document.querySelectorAll(`[role="${role}"]`)].find((x) => x.getAttribute("aria-label") === label && x.getBoundingClientRect().top > 40);
      if (!n) return null; const r = n.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height };
    }, [label, role]);
    const active = () => page.evaluate(() => document.activeElement?.getAttribute("aria-label") ?? document.activeElement?.tagName);
    /** File's background (its left padding): lit = the menus' selected color #343B52 (blue 0x52), else the bar's #373B3E. */
    const fileLit = async () => {
      const f = await box("File", "menuitem");
      const shot = (await page.screenshot({ clip: { x: f.x + 2, y: f.y + f.h / 2 - 1, width: 2, height: 2 } })).toString("base64");
      const blue = await page.evaluate(async (b64) => { const img = new Image(); img.src = `data:image/png;base64,${b64}`; await img.decode(); const c = document.createElement("canvas"); c.width = img.width; c.height = img.height; const g = c.getContext("2d"); g.drawImage(img, 0, 0); return g.getImageData(0, 0, 1, 1).data[2]; }, shot);
      return blue > 0x48;
    };
    /** Waits up to 2 s for File's painted state (WebKit's software rendering paints a frame late). */
    const litWithin = async (want) => { for (let i = 0; i < 20; i++) { if ((await fileLit()) === want) return true; await sleep(100); } return false; };
    const altAlone = async () => { await page.keyboard.down("Alt"); await page.keyboard.up("Alt"); await sleep(500); };
    const file = await box("File", "menuitem");
    await page.mouse.move(file.x + file.w / 2, file.y - 150); await sleep(300); // the mouse off the bar
    // 1. Alt alone, then a press on a button off the bar
    await altAlone();
    check(`${name}: Alt alone puts the keyboard on the bar (File lit, focused)`, (await litWithin(true)) && (await active()) === "File", await active());
    // the dropdown button "Choose a fruit" below: its tap opens the Fruits menu, so the press reaching it shows
    const target = await box("Choose a fruit", "button");
    await page.mouse.click(target.x + target.w / 2, target.y + target.h / 2); await sleep(700);
    check(`${name}: a press off the bar leaves it: File no longer lit`, await litWithin(false));
    const fruits = await page.evaluate(() => [...document.querySelectorAll("[role=menu]")].some((x) => x.getAttribute("aria-label") === "Fruits"));
    check(`${name}: ... and the press still reaches the button under it (its menu opens)`, fruits);
    await page.keyboard.press("Escape"); await sleep(400);
    await page.keyboard.press("ArrowRight"); await sleep(400);
    const afterRight = await active();
    check(`${name}: ... and the arrows no longer go round the titles`, afterRight !== "Edit" && afterRight !== "File", afterRight);
    // 2. Alt alone, then the window losing focus
    await page.mouse.move(file.x + file.w / 2, file.y - 150); await page.keyboard.press("Escape"); await sleep(300);
    await altAlone();
    const lit2 = await litWithin(true);
    await page.evaluate(() => { window.dispatchEvent(new Event("blur")); });
    check(`${name}: the window losing focus leaves the bar`, lit2 && (await litWithin(false)), { litBefore: lit2 });
    // 3. Alt alone, then Tab to the next control and Enter on it (the .NET case: a screen opened with File still lit)
    await page.evaluate(() => window.focus()); await page.mouse.move(file.x + file.w / 2, file.y - 150); await sleep(300);
    await altAlone();
    const lit3 = await litWithin(true);
    await page.keyboard.press("Tab"); await sleep(400);
    const tabbed = await active();
    await page.keyboard.press("Enter"); await sleep(700);
    check(`${name}: Alt, Tab, Enter: the keyboard left the bar for the next control`, lit3 && tabbed !== "File" && tabbed !== "Edit" && tabbed !== "View" && tabbed !== "Help", { lit3, tabbed });
    check(`${name}: ... and after Enter no title is lit`, await litWithin(false), { tabbed, menus: await page.evaluate(() => [...document.querySelectorAll("[role=menu]")].map((x) => x.getAttribute("aria-label")).join(",")) });
    check(`${name}: no page errors`, errors.length === 0, errors.join(" | "));
  } finally { await browser.close(); }
}
console.log(failures ? `FAIL: ${failures} checks` : "OK: the menu bar lets the keyboard go on a press elsewhere and on window blur");
process.exit(failures ? 1 : 0);
