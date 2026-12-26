// The state screen readers get (`npm run browser:a11y-state`, page dev/a11y-state, Chromium + WebKit): a node's state is on
// the attribute its role is read from, also while it takes no input; and a row whose word can be tapped too: the row's
// Tapped flips a plain check box, which stays a Tab stop and takes its own tap once.
import { createServer } from "vite";
import { chromium, webkit } from "playwright-core";

const PORT = 8797;
const server = await createServer({
  configFile: false, logLevel: "error", esbuild: { jsx: "automatic" }, cacheDir: "node_modules/.vite-a11y-state",
  optimizeDeps: { entries: ["dev/a11y-state/index.html"] }, server: { port: PORT, strictPort: true, fs: { strict: false } },
});
await server.listen();
let failures = 0;
const check = (name, ok, detail = "") => { if (!ok) failures++; console.log(`${ok ? "ok  " : "FAIL"} ${name}${ok ? "" : ` (${detail})`}`); };
const EXPECTED = {
  "Row": "checked=true tab=0", "Transparent on": "checked=true disabled=true tab=-1", "Transparent off": "checked=false disabled=true tab=-1",
  "Switch without input": "checked=true disabled=true tab=-1", "Chosen tab": "selected=true tab=0", "Menu check": "checked=true tab=0",
};
for (const type of [chromium, webkit]) {
  const browser = await type.launch();
  const page = await browser.newPage({ viewport: { width: 400, height: 300 } });
  await page.goto(`http://localhost:${PORT}/dev/a11y-state/index.html`);
  await page.waitForSelector('[aria-label="Row"]', { state: "attached", timeout: 30000 });
  await page.waitForTimeout(1200);
  for (const [label, expected] of Object.entries(EXPECTED)) {
    const got = await page.evaluate((l) => {
      const e = document.querySelector(`[aria-label="${l}"]`);
      return [...["checked", "selected", "pressed", "disabled"].filter((a) => e.hasAttribute("aria-" + a)).map((a) => `${a}=${e.getAttribute("aria-" + a)}`), `tab=${e.tabIndex}`].join(" ");
    }, label);
    check(`${type.name()}: ${label}`, got === expected, `${got}, expected ${expected}`);
  }
  const state = () => page.evaluate(() => document.querySelector('[aria-label="Row"]').getAttribute("aria-checked"));
  const box = await page.evaluate(() => { const r = document.querySelector('[aria-label="Row"]').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2, word: r.right + 40 }; });
  const states = [];
  for (const x of [box.x, box.word, box.x]) { await page.mouse.click(x, box.y); await page.waitForTimeout(1200); states.push(await state()); }
  await page.focus('[aria-label="Row"]'); await page.keyboard.press("Space"); await page.waitForTimeout(1200); states.push(await state());
  check(`${type.name()}: box, word, box, Space each flip the row once`, states.join(" ") === "false true false true", states.join(" "));
  await browser.close();
}
await server.close();
console.log(failures ? `FAIL: ${failures} checks` : "OK: states and the check box row");
process.exit(failures ? 1 : 0);
