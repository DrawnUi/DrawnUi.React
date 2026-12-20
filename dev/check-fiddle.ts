// Fiddle app API without a browser (`npm run check:fiddle`): HoldReady / Ready hold "ready" until the frame after
// Ready (and Ready asks the canvas for that frame), "ready" goes out once; Load takes https only, parses JSON, reports
// bad JSON and errors; Query helpers; Emit / Open guards. The browser side (postMessage both ways, an iframe) is in
// dev/check-fiddle-browser.mjs.
import { Fiddle, FiddleQuery } from "../src/core/Fiddle.ts";

let failures = 0;
const check = (name: string, ok: boolean, detail = "") => { if (!ok) failures++; console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail ? ` (${detail})` : ""}`); };
const tick = () => new Promise((r) => setTimeout(r, 10));

(async () => {
  let ready = 0, woken = 0;
  const emitted: [string, string][] = [];
  const loads: Record<string, string | Error> = {
    "https://ok.example/a": '{"t":21.5}',
    "https://bad.example/a": "not json",
    "https://down.example/a": new Error("HTTP 503"),
  };
  Fiddle.Configure({
    mode: "player",
    query: "?Count=7&flag=on&nums=1,%202,x&name=Ann+Lee",
    emit: (n, j) => emitted.push([n, j]),
    open: () => {},
    load: async (u) => { const v = loads[u]; if (v instanceof Error) throw v; return v; },
    ready: () => { ready++; },
  });
  const wake = () => { woken++; };

  Fiddle.HoldReady();
  Fiddle.FrameDrawn(wake);
  Fiddle.FrameDrawn(wake);
  check("HoldReady: frames send no ready", ready === 0 && Fiddle.IsHoldingReady);
  Fiddle.Ready();
  check("Ready asks the canvas for a frame", woken === 1);
  Fiddle.FrameDrawn(wake);
  check("the frame after Ready sends ready, once", ready === 1 && !Fiddle.IsHoldingReady);
  Fiddle.FrameDrawn(wake); Fiddle.Ready();
  check("later frames and Ready add nothing", ready === 1);

  const q = Fiddle.Query;
  check("Query: mode, case-insensitive keys, typed helpers", Fiddle.Mode === "player" && q.Int("count") === 7 && q.Bool("FLAG") && JSON.stringify(q.Csv("nums")) === "[1,2]" && q.Text("name") === "Ann Lee" && q.Double("none", 2.5) === 2.5 && !q.Has("none"),
    `${q.Int("count")} ${q.Bool("FLAG")} ${JSON.stringify(q.Csv("nums"))} ${q.Text("name")}`);
  check("FiddleQuery.Int refuses non-integers", new FiddleQuery({ a: "1.5" }).Int("a", -1) === -1);

  const got: unknown[] = [];
  Fiddle.Load("https://ok.example/a", (j) => got.push(j), (e) => got.push(`err ${e}`));
  Fiddle.Load("https://bad.example/a", (j) => got.push(j), (e) => got.push(`err ${e}`));
  Fiddle.Load("https://down.example/a", (j) => got.push(j), (e) => got.push(`err ${e}`));
  await tick();
  check("Load: parsed JSON, bad JSON and errors reported", (got[0] as { t: number })?.t === 21.5 && String(got[1]).startsWith("err bad JSON") && got[2] === "err HTTP 503", JSON.stringify(got));
  let threw = "";
  try { Fiddle.Load("http://plain.example/a", () => {}); } catch (e) { threw = (e as Error).message; }
  check("Load refuses a plain http URL", /https/.test(threw), threw);

  Fiddle.Emit(" buy ", { plan: "premium" });
  check("Emit sends the trimmed name and JSON", emitted[0]?.[0] === "buy" && emitted[0]?.[1] === '{"plan":"premium"}', JSON.stringify(emitted));
  const refuses = (f: () => void) => { try { f(); return false; } catch { return true; } };
  check("Emit refuses a blank or 65-char name, and data over 4 KB", refuses(() => Fiddle.Emit(" ")) && refuses(() => Fiddle.Emit("x".repeat(65))) && refuses(() => Fiddle.Emit("big", "x".repeat(5000))));
  check("Open refuses a non-http URL", refuses(() => Fiddle.Open("javascript:alert(1)")) && refuses(() => Fiddle.Open("not a url")));

  console.log(failures ? `FAIL: ${failures} checks` : "OK: the Fiddle app API holds its contract");
  process.exit(failures ? 1 : 0);
})();
