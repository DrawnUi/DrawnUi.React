/**
 * What an app can talk to besides its canvas: the page that embeds it (an iframe on another site) and the URL it was
 * opened with. Same API and names as DrawnUI Fiddle's `Fiddle` for .NET and DrawnUI for Rust, so a widget built with
 * any of them exchanges parameters and events with its page the same way.
 * ```ts
 * const n = Fiddle.Query.Int("count", 5);          // from the URL: ?count=7
 * Fiddle.Emit("buy", { plan: "premium" });         // event out: to the embedding page
 * Fiddle.Open("https://example.com/checkout");     // navigate (the embedding page decides)
 * Fiddle.OnMessage((name, data) => { ... });       // events in: from the embedding page
 * ```
 * Messages to the page: `window.parent.postMessage({ fiddle: name, app, data }, "*")` when embedded, plus a `fiddle`
 * CustomEvent on window. Messages from the page: `iframe.contentWindow.postMessage({ fiddle: name, data }, "*")`.
 */

/** Read-only view over the URL parameters with typed helpers; keys are case-insensitive. */
export class FiddleQuery {
  private readonly q: Map<string, string>;
  constructor(values: Record<string, string> | Map<string, string> = {}) {
    this.q = new Map([...(values instanceof Map ? values : Object.entries(values))].map(([k, v]) => [k.toLowerCase(), v]));
  }
  /** Raw value or undefined. */
  Get(key: string): string | undefined { return this.q.get(key.toLowerCase()); }
  Has(key: string): boolean { return this.q.has(key.toLowerCase()); }
  get Keys(): string[] { return [...this.q.keys()]; }
  get Count(): number { return this.q.size; }
  Text(key: string, fallback = ""): string { return this.Get(key) ?? fallback; }
  Int(key: string, fallback = 0): number { const s = this.Get(key); return s !== undefined && /^\s*[+-]?\d+\s*$/.test(s) ? parseInt(s, 10) : fallback; }
  Double(key: string, fallback = 0): number { const s = this.Get(key); const v = s === undefined || s.trim() === "" ? NaN : Number(s); return Number.isFinite(v) ? v : fallback; }
  Bool(key: string, fallback = false): boolean { const s = this.Get(key); return s === undefined ? fallback : s === "1" || s === "true" || s === "yes" || s === "on"; }
  /** "1,2,3" gives [1, 2, 3]; items that are not numbers are skipped. */
  Csv(key: string): number[] { return this.List(key).map(Number).filter((v) => Number.isFinite(v)); }
  List(key: string): string[] { return (this.Get(key) ?? "").split(",").map((s) => s.trim()).filter((s) => s.length > 0); }
}

/** Where the app runs: "editor", "player", "wasm" (a published app, the default) or "server". */
export type FiddleMode = "editor" | "player" | "wasm" | "server";
/** A message from the embedding page: its name and data (parsed JSON). */
export type FiddleMessageHandler = (name: string, data: unknown) => void;

interface FiddleBackend {
  mode?: FiddleMode;
  /** The query string ("?a=1&b=x") or a ready map. */
  query?: string | Record<string, string>;
  emit?: (name: string, json: string) => void;
  open?: (url: string) => void;
  load?: (url: string) => Promise<string>;
  ready?: () => void;
}

const hasWindow = () => typeof window !== "undefined" && typeof location !== "undefined";
const embedded = () => hasWindow() && window.parent !== window;
/** The app id the player serves (/p/{id}, #play={id}), else null (an app on its own site). */
function appId(): string | null {
  if (!hasWindow()) return null;
  return location.pathname.match(/\/p\/([A-Za-z0-9]+)/)?.[1] ?? location.hash.match(/play=([A-Za-z0-9]+)/)?.[1] ?? null;
}
function post(msg: { fiddle: string; app?: string | null; data?: unknown; url?: string }): void {
  if (!hasWindow()) return;
  if (embedded()) window.parent.postMessage(msg, "*");
  window.dispatchEvent(new CustomEvent("fiddle", { detail: msg }));
}
/** A message name: 1-64 characters, not blank. */
const validName = (name: unknown): name is string => typeof name === "string" && name.trim().length > 0 && name.length <= 64;

const defaults: Required<Omit<FiddleBackend, "mode" | "query">> = {
  emit: (name, json) => post({ fiddle: name, app: appId(), data: JSON.parse(json) }),
  open: (url) => { if (embedded()) post({ fiddle: "open", url }); else if (hasWindow()) location.href = url; },
  load: async (url) => {
    const r = await fetch(url, { headers: { Accept: "application/json" } });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const t = await r.text();
    if (t.length > 256 * 1024) throw new Error("response too large (> 256 KB)");
    return t;
  },
  ready: () => post({ fiddle: "ready", app: appId(), data: null }),
};

let backend = { ...defaults };
let mode: FiddleMode = "wasm";
let query: FiddleQuery | undefined;
/** The query string the page was opened with: read at load, before the app's own history can change the address. */
const startSearch = hasWindow() ? location.search : "";
let holdReady = false, releasedReady = false, readySent = false;
let loadsInFlight = 0;
const handlers = new Set<FiddleMessageHandler>();
let listening = false;
const wake = new Set<() => void>();

function onWindowMessage(e: MessageEvent): void {
  // only the page that embeds the app talks to it
  if (!embedded() || e.source !== window.parent) return;
  const m = e.data as { fiddle?: unknown; data?: unknown } | null;
  if (!m || typeof m !== "object" || !validName(m.fiddle) || m.fiddle === "ready" || m.fiddle === "open") return;
  let json: string;
  try { json = JSON.stringify(m.data ?? null); } catch { return; }
  if (json.length > 4096) return;
  const name = m.fiddle.trim(), data = JSON.parse(json);
  for (const h of [...handlers]) {
    try { h(name, data); } catch (err) { console.error(`DrawnUi: Fiddle message handler for '${name}' failed`, err); }
  }
}

export const Fiddle = {
  /** "editor" | "player" | "wasm" | "server". */
  get Mode(): FiddleMode { return mode; },

  /** Per-viewer parameters from the page URL (`location.search`), read when first asked. */
  get Query(): FiddleQuery {
    return (query ??= new FiddleQuery(Fiddle.ParseQuery(startSearch)));
  },

  /** Sends an event out of the app to the embedding page. `data` is sent as JSON, at most 4 KB; the name has 1-64 characters. */
  Emit(name: string, data: unknown = null): void {
    if (!validName(name)) throw new Error("event name: 1-64 chars");
    let json: string;
    try { json = JSON.stringify(data ?? null) ?? "null"; } catch (e) { throw new Error(`event data must be JSON-serializable: ${(e as Error).message}`); }
    if (json.length > 4096) throw new Error("event data too large (max 4 KB)");
    backend.emit(name.trim(), json);
  },

  /** Navigates the viewer (http / https only). In an embed the page that embeds the app receives it and decides. */
  Open(url: string): void {
    let u: URL;
    try { u = new URL(url); } catch { throw new Error("http(s) URL required"); }
    if (u.protocol !== "https:" && u.protocol !== "http:") throw new Error("http(s) URL required");
    backend.open(u.toString());
  },

  /** Fetches JSON from a public https URL (at most 256 KB) and calls back with the parsed value or the error. */
  Load(url: string, onJson: (json: unknown) => void, onError?: (error: string) => void): void {
    let u: URL;
    try { u = new URL(url); } catch { throw new Error("https URL required"); }
    if (u.protocol !== "https:") throw new Error("https URL required");
    if (url.length > 2048) throw new Error("URL too long");
    if (loadsInFlight >= 32) { onError?.("too many loads in flight"); return; }
    loadsInFlight++;
    backend.load(u.toString()).then(
      (text) => { loadsInFlight--; let v: unknown; try { v = JSON.parse(text); } catch (e) { onError?.(`bad JSON: ${(e as Error).message}`); return; } onJson(v); },
      (e) => { loadsInFlight--; onError?.(String((e as Error)?.message ?? e ?? "load failed")); },
    );
  },

  /**
   * Delays the "ready" message (sent to the page that embeds the app once its first complete frame is on screen) until
   * Ready(): call it while building the UI when the first frame would still be incomplete, a photo downloading.
   */
  HoldReady(): void { if (!readySent) holdReady = true; },

  /** Releases HoldReady: "ready" goes out after the next drawn frame. */
  Ready(): void {
    if (readySent) return;
    releasedReady = true;
    for (const w of wake) w(); // nothing may be redrawing: draw the frame "ready" follows
  },

  /** True while the app holds its "ready" message. */
  get IsHoldingReady(): boolean { return holdReady && !releasedReady; },

  /**
   * Receives the events the embedding page sends (`iframe.contentWindow.postMessage({ fiddle: name, data }, "*")`),
   * at runtime, no reload: same limits as Emit, "ready" and "open" are not delivered. Returns the function that stops it.
   */
  OnMessage(handler: FiddleMessageHandler): () => void {
    handlers.add(handler);
    if (!listening && hasWindow()) { listening = true; window.addEventListener("message", onWindowMessage); }
    return () => { handlers.delete(handler); };
  },

  /** Host side (a player, the editor): installs the backend. Apps never call this. */
  Configure(b: FiddleBackend): void {
    mode = b.mode ?? "wasm";
    query = b.query === undefined ? undefined : new FiddleQuery(typeof b.query === "string" ? Fiddle.ParseQuery(b.query) : b.query);
    backend = { emit: b.emit ?? defaults.emit, open: b.open ?? defaults.open, load: b.load ?? defaults.load, ready: b.ready ?? defaults.ready };
    holdReady = releasedReady = readySent = false;
  },

  /** Parses "a=1&b=x" (with or without the leading ?) into a map; keys up to 64 characters, values up to 2048. */
  ParseQuery(search: string | undefined): Record<string, string> {
    const d: Record<string, string> = {};
    if (!search) return d;
    for (const part of search.replace(/^\?/, "").split("&")) {
      if (!part) continue;
      const i = part.indexOf("=");
      let k: string, v: string;
      try { k = decodeURIComponent(i < 0 ? part : part.slice(0, i)).trim(); v = i < 0 ? "" : decodeURIComponent(part.slice(i + 1).replace(/\+/g, " ")); } catch { continue; }
      if (k.length > 0 && k.length <= 64 && v.length <= 2048) d[k.toLowerCase()] = v;
    }
    return d;
  },

  /** @internal A canvas finished a complete frame: sends "ready" once, unless held. */
  FrameDrawn(update: () => void): void {
    if (readySent) return;
    wake.add(update);
    if (holdReady && !releasedReady) return;
    readySent = true;
    wake.clear();
    // posted on the next animation frame, when the drawn frame has been composited
    if (hasWindow() && typeof requestAnimationFrame === "function") requestAnimationFrame(() => backend.ready());
    else backend.ready();
  },
};
