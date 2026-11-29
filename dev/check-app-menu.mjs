// HelloReact's app menu bar (drawnui-hello-app rule 12), checked in Playwright's Chromium and WebKit against a running
// dev server (`node dev/check-app-menu.mjs [base url]`, default http://localhost:5173):
// wide (1000): File › Recent says "No recent screens" and opens nothing before any screen was opened; after two screens
// it lists both, newest first, and a line opens its screen; File › Home goes back to the catalog; Help › About shows the
// dialog and Enter closes it; Alt alone puts the keyboard on the bar (File focused, no focus ring on a menu line) and
// Alt+H opens Help on About; a press off the bar, Tab and the window losing focus take the keyboard off the bar; on the
// Tooltips & Menus page Alt belongs to the page's own demo bar. Narrow (400): the hamburger opens a drawer over the full
// window height with every menu's lines in one list, a picked line closes it, Alt+F opens it on its first line.
import { createRequire } from "node:module";
const { chromium, webkit } = createRequire(import.meta.url)("playwright-core");
const base = (process.argv[2] ?? "http://localhost:5173").replace(/\/$/, "");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failures = 0;
const check = (name, ok, detail = "") => { if (!ok) failures++; console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail ? ` (${JSON.stringify(detail)})` : ""}`); };

async function open(type, width) {
  const browser = await type.launch();
  const page = await (await browser.newContext({ viewport: { width, height: 760 } })).newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e).slice(0, 160)));
  await page.goto(`${base}/`); await sleep(4000);
  const nodes = (role) => page.evaluate((role) => [...document.querySelectorAll(`[role="${role}"]`)].map((n) => { const r = n.getBoundingClientRect(); return { label: n.getAttribute("aria-label") ?? n.textContent, x: r.x + r.width / 2, y: r.y + r.height / 2, top: r.y, bottom: r.y + r.height }; }), role);
  /** The app bar's node (its titles sit in the top 40 points) or a menu line, by label. */
  const find = async (label, role = "menuitem", bar = false) => (await nodes(role)).filter((n) => n.label === label && (!bar || n.bottom <= 40)).pop();
  const click = async (label, role = "menuitem", bar = false) => { const n = await find(label, role, bar); if (!n) throw new Error(`no ${role} ${label}`); await page.mouse.click(n.x, n.y); await sleep(800); };
  const lines = async () => (await nodes("menuitem")).filter((n) => n.bottom > 40 || n.top > 40).map((n) => n.label);
  const active = () => page.evaluate(() => { const a = document.activeElement, r = a?.getBoundingClientRect(); return { label: a?.getAttribute("aria-label"), role: a?.getAttribute("role"), top: r?.y ?? 0, ring: !!a?.matches?.(":focus-visible"), outline: a ? getComputedStyle(a).outlineStyle : "" }; });
  const hash = () => page.evaluate(() => location.hash);
  /** Polls up to 2 s: popups and the drawer animate in, the overlay follows a frame later. */
  const within = async (f) => { for (let i = 0; i < 20; i++) { if (await f()) return true; await sleep(100); } return false; };
  const altAlone = async () => { await page.keyboard.down("Alt"); await page.keyboard.up("Alt"); await sleep(600); };
  return { browser, page, errors, nodes, find, click, lines, active, hash, altAlone, within };
}

for (const [name, type] of [["chromium", chromium], ["webkit", webkit]]) {
  // ---- wide ----
  let t = await open(type, 1000);
  try {
    const { page, click, lines, active, hash, altAlone, find, within } = t;
    check(`${name} wide: the bar shows File and Help`, !!(await find("File", "menuitem", true)) && !!(await find("Help", "menuitem", true)));
    await click("File", "menuitem", true);
    check(`${name} wide: File holds Home and Recent (no Save screenshot / Exit on the web)`, JSON.stringify(await lines()) === JSON.stringify(["Home", "Recent"]), await lines());
    await click("Recent");
    check(`${name} wide: Recent with no screen opened opens nothing`, JSON.stringify(await lines()) === JSON.stringify(["Home", "Recent"]), await lines());
    await page.keyboard.press("Escape"); await sleep(300); await page.keyboard.press("Escape"); await sleep(300);
    // two screens, back home in between through File › Home
    await click("Images", "button"); await sleep(600);
    await click("File", "menuitem", true); await click("Home");
    check(`${name} wide: File › Home goes back to the catalog`, (await hash()) === "" || (await hash()) === "#/" || (await hash()) === "#", await hash());
    await click("SVG", "button"); await sleep(600);
    await click("File", "menuitem", true); await click("Recent");
    const recent = await lines();
    check(`${name} wide: Recent lists both screens, newest first, under a back line`, JSON.stringify(recent) === JSON.stringify(["Back to File", "SVG", "Images"]), recent);
    await click("Images");
    check(`${name} wide: a Recent line opens its screen`, (await hash()) === "#/images", await hash());
    // Help › About, Enter closes it
    await click("Help", "menuitem", true); await click("About");
    check(`${name} wide: About shows the dialog`, await within(async () => !!(await find("About", "dialog"))));
    await page.keyboard.press("Enter"); await sleep(800);
    check(`${name} wide: Enter closes it`, await within(async () => !(await find("About", "dialog"))));
    // keyboard
    await page.mouse.move(500, 400); await altAlone();
    const a1 = await active();
    check(`${name} wide: Alt alone puts the keyboard on File`, a1.label === "File" && a1.top < 40, a1);
    check(`${name} wide: no focus ring on a menu title or line`, a1.outline === "none", a1);
    await page.keyboard.down("Alt"); await page.keyboard.press("KeyH"); await page.keyboard.up("Alt"); await sleep(700);
    const a2 = await active();
    check(`${name} wide: Alt+H opens Help on About`, a2.label === "About" && (await lines()).includes("About"), a2);
    await page.keyboard.press("Escape"); await sleep(400);
    const a3 = await active();
    check(`${name} wide: Escape closes one level, the keyboard on Help`, a3.label === "Help" && !(await lines()).includes("About"), a3);
    await page.keyboard.press("Escape"); await sleep(400);
    // letting go: a press off the bar, Tab, the window losing focus
    await altAlone();
    await page.mouse.click(500, 500); await sleep(400);
    await page.keyboard.press("ArrowRight"); await sleep(300);
    const a4 = await active();
    check(`${name} wide: a press off the bar takes the keyboard off it`, !(a4.top < 40 && a4.role === "menuitem"), a4);
    await page.mouse.move(500, 400); await altAlone();
    await page.keyboard.press("Tab"); await sleep(400);
    const a5 = await active();
    await page.keyboard.press("ArrowRight"); await sleep(300);
    const a6 = await active();
    check(`${name} wide: Tab takes the keyboard off the bar, the focus stays where it went`, !(a5.top < 40 && a5.role === "menuitem") && a6.label !== "Help", { a5, a6 });
    await altAlone();
    const lit = (await active()).label === "File";
    await page.evaluate(() => window.dispatchEvent(new Event("blur"))); await sleep(400);
    await page.keyboard.press("ArrowRight"); await sleep(300);
    check(`${name} wide: the window losing focus takes the keyboard off the bar`, lit && (await active()).label !== "Help", await active());
    // Tooltips & Menus: Alt belongs to the page's demo bar
    await page.evaluate(() => { location.hash = "#/menus"; }); await sleep(1500);
    await page.mouse.move(500, 400); await altAlone();
    const a7 = await active();
    check(`${name} wide: on Tooltips & Menus, Alt goes to the page's own bar`, a7.label === "File" && a7.top > 40, a7);
    await altAlone();
    check(`${name} wide: no page errors`, t.errors.length === 0, t.errors.join(" | "));
  } finally { await t.browser.close(); }

  // ---- narrow ----
  t = await open(type, 400);
  try {
    const { page, click, nodes, lines, active, find, within } = t;
    check(`${name} 400: one hamburger instead of the titles`, !!(await find("Menu", "menuitem", true)) && !(await find("File", "menuitem", true)));
    await click("Menu", "menuitem", true); await sleep(600);
    const all = await lines();
    check(`${name} 400: the drawer holds every menu's lines in one list`, JSON.stringify(all) === JSON.stringify(["Home", "No recent screens", "About"]), all);
    const headings = (await nodes("heading")).map((h) => h.label);
    check(`${name} 400: under their names`, headings.includes("FILE") && headings.includes("HELP") && headings.includes("Recent"), headings);
    // full height: the drawer's panel color at the bottom left, the dimmed page at the bottom right
    const px = await page.evaluate(async (b64) => { const img = new Image(); img.src = `data:image/png;base64,${b64}`; await img.decode(); const c = document.createElement("canvas"); c.width = img.width; c.height = img.height; const g = c.getContext("2d"); g.drawImage(img, 0, 0); return [...g.getImageData(20, img.height - 8, 1, 1).data.slice(0, 3)]; }, (await page.screenshot()).toString("base64"));
    check(`${name} 400: the drawer runs the full window height (#262B3B at the bottom)`, Math.abs(px[0] - 0x26) < 6 && Math.abs(px[1] - 0x2b) < 6 && Math.abs(px[2] - 0x3b) < 6, px);
    await click("About"); await sleep(600);
    check(`${name} 400: a picked line closes the drawer (About shows)`, !(await lines()).includes("Home") && !!(await find("About", "dialog")), await lines());
    await page.keyboard.press("Escape"); await sleep(800);
    check(`${name} 400: Escape closes About`, !(await find("About", "dialog")));
    // on a screen File has usable lines (Home, the screen under Recent)
    await page.evaluate(() => { location.hash = "#/images"; }); await sleep(1500);
    await page.mouse.move(300, 400);
    await page.keyboard.down("Alt"); await page.keyboard.press("KeyF"); await page.keyboard.up("Alt"); await sleep(1200);
    check(`${name} 400: Alt+F opens the drawer on File's first line`, await within(async () => (await active()).label === "Home"), await active());
    check(`${name} 400: ... with the screen opened under Recent`, (await lines()).includes("Images"), await lines());
    await page.keyboard.press("Escape");
    check(`${name} 400: Escape closes the drawer`, await within(async () => !(await lines()).includes("Home")), await lines());
    check(`${name} 400: ... one level: the keyboard stays on the hamburger`, (await active()).label === "Menu", await active());
    check(`${name} 400: no page errors`, t.errors.length === 0, t.errors.join(" | "));
  } finally { await t.browser.close(); }
}
console.log(failures ? `FAIL: ${failures} checks` : "OK: app menu bar (rule 12)");
process.exit(failures ? 1 : 0);
