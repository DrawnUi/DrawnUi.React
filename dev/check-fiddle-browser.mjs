// Fiddle app API in the browser (`node dev/check-fiddle-browser.mjs [url]`, default the dev server
// http://localhost:5173): the demo, embedded in an iframe of a host page, sends "ready" once after its
// first complete frame; Fiddle.Query reads its URL (case-insensitive); Emit / Open reach the page as
// { fiddle, app, data }; the page's messages reach Fiddle.OnMessage with no reload, "ready" / "open" and oversized
// data are not delivered, and messages from a frame that is not the parent are ignored. Chromium and WebKit.
import { chromium, webkit } from "playwright-core";

const url = (process.argv[2] ?? "http://localhost:5173/").replace(/\/?$/, "/");
let failures = 0;
const check = (name, ok, detail = "") => { if (!ok) failures++; console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail ? ` (${JSON.stringify(detail)})` : ""}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

for (const [name, type] of [["chromium", chromium], ["webkit", webkit]]) {
  const browser = await type.launch();
  const page = await browser.newPage();
  // the embedding page (served by the test at the same server; the app only sees it is embedded), collects every message from the frame
  await page.route(`${url}__fiddle_host.html`, (r) => r.fulfill({
    contentType: "text/html",
    body: `<!doctype html><body><script>window.got=[];addEventListener("message",e=>got.push(e.data));</script>
      <iframe id="app" src="${url}?Count=7&on=yes&list=1,x,3" style="width:800px;height:600px"></iframe></body>`,
  }));
  await page.goto(`${url}__fiddle_host.html`);
  const got = () => page.evaluate(() => window.got);
  let ready = [];
  for (let i = 0; i < 300 && !ready.length; i++) { await sleep(100); ready = (await got()).filter((m) => m && m.fiddle === "ready"); }
  check(`${name}: "ready" after the first complete frame`, ready.length === 1 && ready[0].data === null, ready);
  const frame = page.frames().find((f) => f !== page.mainFrame() && f.url().startsWith(url));
  await sleep(1500);
  check(`${name}: "ready" only once`, (await got()).filter((m) => m && m.fiddle === "ready").length === 1);

  const api = await frame.evaluate(async () => {
    const { Fiddle } = await import("/@fs/C:/Dev/Cases/GitHub/DrawnUi.React/src/core/Fiddle.ts");
    window.inbox = [];
    Fiddle.OnMessage((n, d) => window.inbox.push([n, d]));
    const q = Fiddle.Query;
    const out = { count: q.Int("count"), on: q.Bool("ON"), list: q.Csv("list"), missing: q.Text("nope", "fb"), mode: Fiddle.Mode };
    Fiddle.Emit("buy", { plan: "premium" });
    Fiddle.Open("https://example.com/checkout");
    try { Fiddle.Emit("big", "x".repeat(5000)); out.big = "sent"; } catch (e) { out.big = String(e.message); }
    try { Fiddle.Open("javascript:alert(1)"); out.js = "sent"; } catch (e) { out.js = String(e.message); }
    return out;
  }).catch((e) => ({ error: String(e) }));
  check(`${name}: Query reads the URL, case-insensitive, typed`, api.count === 7 && api.on === true && JSON.stringify(api.list) === "[1,3]" && api.missing === "fb" && api.mode === "wasm", api);
  check(`${name}: Emit over 4 KB and a non-http Open are refused`, /4 KB/.test(api.big) && /http/.test(api.js), api);
  await sleep(300);
  const out = (await got()).filter((m) => m && m.fiddle !== "ready");
  check(`${name}: Emit reaches the page as { fiddle, app, data }`, out.some((m) => m.fiddle === "buy" && m.data?.plan === "premium" && "app" in m), out);
  check(`${name}: Open reaches the page`, out.some((m) => m.fiddle === "open" && m.url === "https://example.com/checkout"), out);

  await page.evaluate(() => {
    const w = document.getElementById("app").contentWindow;
    w.postMessage({ fiddle: "setCount", data: { n: 3 } }, "*");
    w.postMessage({ fiddle: "ready", data: null }, "*");
    w.postMessage({ fiddle: "open", data: null }, "*");
    w.postMessage({ fiddle: "huge", data: "x".repeat(5000) }, "*");
    w.postMessage({ fiddle: "", data: 1 }, "*");
    w.postMessage("plain text", "*");
  });
  // a frame that is not the parent: ignored
  await frame.evaluate(() => window.postMessage({ fiddle: "self", data: 1 }, "*"));
  await sleep(500);
  const inbox = await frame.evaluate(() => window.inbox);
  check(`${name}: OnMessage gets the page's event, with its data, no reload`, inbox.length === 1 && inbox[0][0] === "setCount" && inbox[0][1]?.n === 3, inbox);
  await browser.close();
}
console.log(failures ? `FAIL: ${failures} checks` : "OK: an embedded app exchanges parameters and events with its page");
process.exit(failures ? 1 : 0);
