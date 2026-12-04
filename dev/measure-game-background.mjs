// Measures how often DrawnGame.AllowInBackground = "Loop" really calls GameLoop in a background tab, where the browser
// throttles timers (`node dev/measure-game-background.mjs [base url] [seconds]`, default http://localhost:5173, 390 s:
// Chrome slows hidden pages further after 5 minutes). Google Chrome as people run it: a fresh profile, plain CDP over a
// WebSocket (Playwright turns background throttling off and emulates focus, which keeps every page "visible"), the window
// off-screen (Windows occlusion detection off, so it counts as shown). The game page is opened, then a second tab in front
// sends it to the background. GameLoop calls are counted per 30 s from the game's own deltas. Two Chromes at once: one
// silent and muted for the whole run; one for at most 60 s playing a 440 Hz tone at -50 dB (Chrome spares pages that play
// sound, and a muted page does not count as playing; at that level it is barely heard).
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
const base = (process.argv[2] ?? "http://localhost:5173").replace(/\/$/, "");
const seconds = +(process.argv[3] ?? 390);
const CHROME = process.env.CHROME ?? "C:/Program Files/Google/Chrome/Application/chrome.exe";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const fixture = `${base}/@fs/${process.cwd().replace(/\\/g, "/")}/dev/fixtures/GameBackgroundFixture.tsx`;

async function cdp(port) {
  let info;
  for (let i = 0; i < 60 && !info; i++) { try { info = await (await fetch(`http://127.0.0.1:${port}/json/version`)).json(); } catch { await sleep(250); } }
  const ws = new WebSocket(info.webSocketDebuggerUrl);
  await new Promise((r) => ws.addEventListener("open", r, { once: true }));
  let id = 0; const pending = new Map();
  ws.addEventListener("message", (e) => { const m = JSON.parse(e.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } });
  const send = (method, params = {}, sessionId) => new Promise((r) => { const n = ++id; pending.set(n, r); ws.send(JSON.stringify({ id: n, method, params, sessionId })); });
  return { send, close: () => ws.close() };
}

async function run(sound, secs) {
  const profile = mkdtempSync(join(tmpdir(), "gb-chrome-"));
  const port = 9400 + (sound ? 1 : 0);
  const chrome = spawn(CHROME, [`--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, "--no-first-run", "--no-default-browser-check",
    "--window-position=-3200,0", "--window-size=500,500", "--disable-features=CalculateNativeWinOcclusion",
    ...(sound ? [] : ["--mute-audio"]), "--autoplay-policy=no-user-gesture-required", "about:blank"], { stdio: "ignore" });
  try {
    const c = await cdp(port);
    const page = (await c.send("Target.getTargets")).result.targetInfos.find((t) => t.type === "page");
    const { sessionId } = (await c.send("Target.attachToTarget", { targetId: page.targetId, flatten: true })).result;
    const js = async (expression) => { const r = await c.send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true }, sessionId); if (!r.result || r.result.exceptionDetails) throw new Error(JSON.stringify(r.error ?? r.result.exceptionDetails).slice(0, 300)); return r.result.result.value; };
    await c.send("Page.navigate", { url: `${base}/?r=shapes#/shapes` }, sessionId); await sleep(4000);
    await js(`import(${JSON.stringify(fixture + "?v=" + Date.now())}).then((m) => m.Mount())`); await sleep(2000);
    if (sound) await js(`(() => { const ac = new AudioContext(); const o = ac.createOscillator(); const g = ac.createGain(); g.gain.value = 0.003; o.connect(g).connect(ac.destination); o.start(); window.__ac = ac; return ac.state; })()`);
    // for comparison: a Web Worker posting a message every 1000/60 ms, its arrival times kept by the page
    await js(`(() => { window.__wk = []; const w = new Worker(URL.createObjectURL(new Blob(["setInterval(() => postMessage(0), 1000 / 60)"], { type: "text/javascript" }))); w.onmessage = () => __wk.push(performance.now()); window.__w = w; })()`);
    const before = await js(`({ vis: document.visibilityState, loop: __gb.Loop.Calls, none: __gb.None.Calls, frames: __gb.Frames })`);
    const { targetId } = (await c.send("Target.createTarget", { url: "about:blank", newWindow: false, background: false })).result;
    await c.send("Target.activateTarget", { targetId }); await sleep(1000);
    const start = await js(`({ vis: document.visibilityState, audio: window.__ac?.state, loop: __gb.Loop.Calls, none: __gb.None.Calls, frames: __gb.Frames })`);
    await sleep(secs * 1000);
    const hiddenAt = await js(`performance.now()`) - secs * 1000;
    const end = await js(`({ vis: document.visibilityState, deltas: __gb.Loop.Deltas.slice(${start.loop}), none: __gb.None.Calls, frames: __gb.Frames, wk: __wk })`);
    const wk = []; for (const at of end.wk.filter((x) => x >= hiddenAt)) { const b = Math.floor((at - hiddenAt) / 30000); wk[b] = (wk[b] ?? 0) + 1; }
    // calls per second in each 30 s, from the game's own deltas (the real time between its calls)
    const rows = []; let t = 0, bucket = 0, n = 0;
    for (const d of end.deltas) { t += d; while (t > (bucket + 1) * 30) { rows.push(+(n / 30).toFixed(2)); bucket++; n = 0; } n++; }
    rows.push(+(n / Math.max(1, t - bucket * 30)).toFixed(2));
    c.close();
    return `${sound ? "playing sound" : "silent"}: visible before ${before.vis} (${before.loop} calls), hidden after ${start.vis}${start.audio ? ", audio " + start.audio : ""}, still ${end.vis} at the end; ` +
      `"Loop" calls per second, each 30 s: ${rows.join(" ")}; longest gap ${(Math.max(...end.deltas) * 1000).toFixed(0)} ms; ` +
      `"None" calls while hidden ${end.none - start.none}; frames drawn while hidden ${end.frames - start.frames}; a Worker timer's messages per second, each 30 s: ${[...wk].map((n) => +((n ?? 0) / 30).toFixed(2)).join(" ")}`;
  } finally { chrome.kill(); await sleep(1500); try { rmSync(profile, { recursive: true, force: true }); } catch {} }
}

console.log((await Promise.all([run(false, seconds), run(true, Math.min(seconds, 60))])).join("\n"));
