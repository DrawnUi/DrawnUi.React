/**
 * SEO Pre-render (`import { RunPrerenderIfRequested } from "drawnui-react/prerender"`, Node only): with
 * `DRAWNUI_PRERENDER=<built web folder>` it draws the app headless (CanvasKit, no browser) once per exported SkiaShell
 * route and writes each page's accessibility tree as plain HTML into the built site (`<folder>/index.html` and
 * `<folder>/<address>/index.html`), with title, description, canonical, link previews, links to every page, a sitemap
 * and robots.txt. The browser opens the page's route and drops the static copy at the first live accessibility
 * snapshot, so a running app pays nothing for it. `DRAWNUI_SITE_URL=https://example.com/app/` adds canonical links and
 * the sitemap. Same output, rules and errors as DrawnUI for .NET (`ShellPrerender`) and DrawnUI for Rust.
 *
 * Run it after `vite build` with the `drawnUiPrerender(entry)` Vite plugin (`drawnui-react/vite`), or bundle the entry
 * for Node yourself.
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, rmdirSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { ReactNode } from "react";
import { Super } from "../core/Super";
import { SKRect } from "../core/Types";
import { SkiaAccessibilityManager } from "../core/Accessibility";
import { HoverManager } from "../core/Hover";
import type { AnimatorBase } from "../core/Animators";
import type { Canvas } from "../core/Canvas";
import type { SkiaControl } from "../core/SkiaControl";
import { SkiaShell, ShellPageTitle, type PageMeta } from "../controls/SkiaShell";
import { createDrawnRoot } from "../react/reconciler";

export type { PageMeta } from "../controls/SkiaShell";

const START = "<!--dui-static-->";
const END = "<!--/dui-static-->";
const SITEMAP_MARK = "<!-- drawnui prerender -->";
const ROBOTS_MARK = "# drawnui prerender";
/** Every page the pre-render writes carries it: only such pages are ever replaced or removed. */
const GENERATOR = '<meta name="generator" content="drawnui prerender">';
/** Frames to wait for a route to open, then frames to let it settle (fonts, page transition). */
const OPEN_FRAMES = 300;
const SETTLE_FRAMES = 60;

/** A page the run wrote: its route ("" = home), folder, address, text length and warnings. */
export interface PrerenderPage { Route: string; Address: string; Url: string; Chars: number; Warnings: string[] }

export interface PrerenderOptions {
  /** The app's name, after each page title ("Pong - <title>"). */
  title: string;
  /** The app's content: what goes inside its `<Canvas>`, made fresh for every page. */
  content: () => ReactNode;
  /** The built web folder (holds index.html). */
  out: string;
  /** The site's address (canonical links, link previews, sitemap); empty: none. */
  siteUrl?: string;
  /** Drawing size in points. Default 1280 x 800. */
  width?: number;
  height?: number;
  /** Report lines; default console.log. */
  log?: (line: string) => void;
}

/** A run stopped before writing anything: the message names the route and a fix. */
export class PrerenderError extends Error {}

/**
 * When `DRAWNUI_PRERENDER` is set: pre-renders into that folder (site address from `DRAWNUI_SITE_URL`), prints one
 * report line per page, and returns true; an error is printed and the exit code set to 1. Without it: false.
 */
export async function RunPrerenderIfRequested(title: string, content: () => ReactNode, size?: { width?: number; height?: number }): Promise<boolean> {
  const out = process.env.DRAWNUI_PRERENDER;
  if (!out) return false;
  try {
    await RunPrerender({ title, content, out, siteUrl: process.env.DRAWNUI_SITE_URL, ...size });
  } catch (e) {
    console.error(`drawnui prerender: error: ${e instanceof PrerenderError ? e.message : (e as Error)?.stack ?? e}`);
    process.exitCode = 1;
  }
  return true;
}

interface Stats { chars: number; main: string; h1: boolean }
interface Route { route: string; title: string; meta: Required<PageMeta> }
interface Node { Role: string; Label: string }
interface Shot { nodes: Node[]; routes: Route[]; shells: number }

/** Pre-renders the app into `out`; throws PrerenderError (nothing written) when a page cannot be written correctly. */
export async function RunPrerender(options: PrerenderOptions): Promise<PrerenderPage[]> {
  const log = options.log ?? ((l: string) => console.log(l));
  const out = resolve(options.out);
  const w = Math.round(options.width ?? 1280), h = Math.round(options.height ?? 800);
  const index = join(out, "index.html");
  // The built page as it was before the first pre-render: every run starts from it. A page without pre-rendered
  // content is a fresh build and becomes the template.
  const kept = join(out, "index.template.html");
  const built = read(index);
  const fresh = !built.includes(START) || !isFile(kept);
  const template = strip(fresh ? built : read(kept));
  const found = tags(template);
  for (const name of ["head", "body"]) {
    if (!found.some((t) => t.name === name)) throw new PrerenderError(`${index}: no <${name}> tag; the page needs <head> and <body>`);
  }
  const siteRaw = options.siteUrl?.trim();
  const site = siteRaw ? siteRaw.replace(/\/+$/, "") + "/" : undefined;

  // an absolute base names the site's folder itself: it must be the folder DRAWNUI_SITE_URL names, else every link and
  // the app's own files resolve somewhere else on the live site
  const templateBase = found.find((t) => t.name === "base")?.attrs.find(([n]) => n === "href")?.[1];
  if (templateBase !== undefined && absolute(templateBase)) {
    // without its trailing slash the browser resolves "pong/" next to the folder, not inside it
    const at = site ? new URL(templateBase, site) : undefined;
    const fix = site ? sitePath(site) : `${templateBase}/`;
    if (!templateBase.endsWith("/") || (site && at && (at.origin !== new URL(site).origin || at.pathname !== sitePath(site)))) {
      throw new PrerenderError(`index.html has <base href="${templateBase}">${site ? ` but DRAWNUI_SITE_URL is ${site}` : " without its trailing slash"}: publish with <base href="${fix}"> (Vite: \`base: "${fix}"\`)${site ? " or set DRAWNUI_SITE_URL to the site's real address" : ""}.`);
    }
  }

  const homeShot = await Render(options.content, w, h, undefined);
  if (homeShot.shells > 1) log(`drawnui prerender: warning: ${homeShot.shells} shells, the first one's routes are written`);
  const home = homeShot.routes.find((p) => p.route === "")?.meta ?? Meta(undefined);

  // Each exported route's folder: the app's address, else one made from its title.
  const chosen: [Route, string][] = [];
  const errors: string[] = [];
  for (const p of homeShot.routes.filter((p) => p.route !== "" && p.meta.Export)) {
    const source = p.meta.Address || p.title;
    const slug = slugify(source);
    const suggest = () => slugify(p.route) || `page-${chosen.length + 1}`;
    const other = chosen.find(([, s]) => s === slug);
    const file = join(out, slug, "index.html");
    if (!slug) errors.push(`route "${p.route}": "${source}" gives no address (only a-z and 0-9 make one); set one, e.g. PageMeta={{ "${p.route}": { Address: "${suggest()}" } }}`);
    else if (other) errors.push(`route "${p.route}": address "${slug}/" is already route "${other[0].route}"'s; set another, e.g. PageMeta={{ "${p.route}": { Address: "${suggest()}" } }}`);
    else if (isFile(join(out, slug))) errors.push(`route "${p.route}": ${join(out, slug)} is a file where its page folder goes; set another address, e.g. PageMeta={{ "${p.route}": { Address: "${slug}-page" } }}`);
    else if (isFile(file) && !read(file).includes(GENERATOR)) errors.push(`route "${p.route}": ${file} is not a pre-rendered page; set another address, e.g. PageMeta={{ "${p.route}": { Address: "${slug}-page" } }}`);
    else chosen.push([p, slug]);
  }
  // Our sitemap: sitemap.xml, or sitemap-pages.xml next to a site's own.
  const owned = (path: string, mark: string) => !isFile(path) || read(path).includes(mark);
  const sitemapName = owned(join(out, "sitemap.xml"), SITEMAP_MARK) ? "sitemap.xml" : "sitemap-pages.xml";
  if (site && !owned(join(out, sitemapName), SITEMAP_MARK)) errors.push(`${out}: the site's own sitemap-pages.xml is in the way of the pages' sitemap`);
  if (errors.length) throw new PrerenderError(errors.join("\n"));

  // Route -> folder for the browser host: clean addresses in its history for these routes.
  const json = pagesJson(chosen.map(([p, s]) => [p.route, s]));
  const links: [string, string][] = chosen.map(([p, slug]) => [slug, p.title]);
  const hasTitle = found.some((t) => t.name === "title");
  // The home page keeps the site's own title (and its link preview titles) unless the app set one.
  const homeTitle = ShellPageTitle("", home, undefined, options.title) ?? (hasTitle ? "" : options.title);
  const pages: { route: string; slug: string; file: string; html: string; url: string; stats: Stats }[] = [];
  const [homeHtml, homeStats] = fill(template, homeTitle, home, homeShot.nodes, links, undefined, site, json);
  pages.push({ route: "", slug: "", file: index, html: homeHtml, url: site ?? "./", stats: homeStats });
  for (const [p, slug] of chosen) {
    const shot = await Render(options.content, w, h, p.route);
    const pageTitle = ShellPageTitle(p.route, p.meta, p.title, options.title)!;
    let filled: [string, Stats];
    try { filled = fill(template, pageTitle, p.meta, shot.nodes, links, [slug, p.route], site, json); } catch (e) { throw new PrerenderError(`route "${p.route}": ${(e as Error).message}`); }
    pages.push({ route: p.route, slug, file: join(out, slug, "index.html"), html: filled[0], url: site ? `${site}${slug}/` : `${slug}/`, stats: filled[1] });
  }

  // Everything is known to be right: now write.
  const written: string[] = [];
  if (fresh) write(kept, built);
  for (const page of pages) {
    mkdirSync(join(page.file, ".."), { recursive: true });
    write(page.file, page.html);
    written.push(page.file);
  }
  removeStale(out, chosen.map(([, s]) => s));

  // Crawlers read the pages' HTML; the app's wasm (megabytes) only slows their renderer down.
  // A site's own robots.txt stays: the run says what it should hold.
  const path = site ? sitePath(site) : "/";
  const disallow = `Disallow: ${path}*.wasm`;
  const maps: string[] = [];
  if (site) {
    if (sitemapName !== "sitemap.xml") maps.push(`${site}sitemap.xml`);
    maps.push(`${site}${sitemapName}`);
  }
  const robots = join(out, "robots.txt");
  if (owned(robots, ROBOTS_MARK)) {
    write(robots, `${ROBOTS_MARK}\nUser-agent: *\n${disallow}\n${maps.map((m) => `Sitemap: ${m}\n`).join("")}`);
    written.push(robots);
  } else {
    const own = read(robots);
    for (const line of [disallow, ...maps.map((m) => `Sitemap: ${m}`)]) {
      if (!own.includes(line)) log(`drawnui prerender: robots.txt is the site's own: add "${line}"`);
    }
  }
  if (site) {
    const urls = pages.map((p) => `  <url><loc>${esc(p.url)}</loc></url>\n`).join("");
    const file = join(out, sitemapName);
    write(file, `<?xml version="1.0" encoding="UTF-8"?>\n${SITEMAP_MARK}\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls}</urlset>\n`);
    written.push(file);
    if (path !== "/") log(`drawnui prerender: the site lives under ${path}: crawlers read robots.txt only at the origin's root, so put its lines and the Sitemap lines into ${origin(site)}robots.txt`);
  }
  // Precompressed copies of files just written are stale: the server would send the old page.
  for (const file of written) for (const ext of ["br", "gz"]) remove(`${file}.${ext}`);

  const homeMain = pages[0].stats.main;
  const report = pages.map((page, i) => {
    const warnings: string[] = [];
    if (page.stats.chars === 0) warnings.push("empty page");
    else if (i > 0 && page.stats.main === homeMain) warnings.push("same text as home");
    if (!page.stats.h1) warnings.push("no heading");
    const status = warnings.length ? `warning: ${warnings.join(", ")}` : "ok";
    log(`drawnui prerender: ${page.route || "(home)"} ${page.slug}/ ${page.url} ${page.stats.chars} chars ${status}`);
    return { Route: page.route, Address: page.slug, Url: page.url, Chars: page.stats.chars, Warnings: warnings };
  });
  log(`drawnui prerender: ${pages.length} pages in ${out}`);
  return report;
}

function Meta(m: PageMeta | undefined): Required<PageMeta> {
  return { Address: m?.Address ?? "", Title: m?.Title ?? "", Description: m?.Description ?? "", Image: m?.Image ?? "", ImageAlt: m?.ImageAlt ?? "", Export: m?.Export ?? true };
}

/** Route -> folder as JSON for a script element: "<" written as \u003C, so no text closes it. */
export function pagesJson(pages: [string, string][]): string {
  return JSON.stringify(Object.fromEntries(pages)).replace(/</g, "\\u003C");
}

const isFile = (path: string) => existsSync(path) && statSync(path).isFile();
const read = (path: string) => readFileSync(path, "utf8");
const write = (path: string, text: string) => writeFileSync(path, text);
const remove = (path: string) => { try { unlinkSync(path); } catch { /* not there */ } };

/** Removes pages an earlier run wrote for routes no longer exported (their folder too when nothing else is in it). Files the pre-render did not write stay. */
function removeStale(out: string, slugs: string[]): void {
  for (const name of readdirSync(out)) {
    const dir = join(out, name), file = join(dir, "index.html");
    if (!statSync(dir).isDirectory() || slugs.includes(name) || !isFile(file) || !read(file).includes(GENERATOR)) continue;
    for (const f of ["index.html", "index.html.br", "index.html.gz"]) remove(join(dir, f));
    try { rmdirSync(dir); } catch { /* holds other files */ }
  }
}

/** The path part of a site URL, with its slashes: "https://a.com/app/" gives "/app/". */
function sitePath(site: string): string {
  const at = site.indexOf("://");
  const rest = at >= 0 ? site.slice(at + 3) : site;
  const i = rest.indexOf("/");
  return i >= 0 ? rest.slice(i) : "/";
}

function origin(site: string): string {
  return site.slice(0, site.length - sitePath(site).length) + "/";
}

/**
 * The headless canvas a page is drawn on: what the engine asks of a Canvas (accessibility, hover, animators), frames on
 * a synthetic clock, a CPU surface.
 */
class HeadlessCanvas {
  readonly AccessibilityManager = new SkiaAccessibilityManager();
  readonly Hover = new HoverManager();
  readonly AnimatingControls = new Map<number, AnimatorBase>();
  readonly Element: { width: number; height: number };
  RenderingScale = 1;
  GpuEpoch = 0;
  FrameIndex = 0;
  FrameTimeNanos = 0;
  private content?: SkiaControl;
  constructor(width: number, height: number) {
    this.Element = { width, height };
    this.AccessibilityManager.MinUpdateIntervalMs = 0;
  }
  get Content(): SkiaControl | undefined { return this.content; }
  set Content(value: SkiaControl | undefined) {
    if (this.content && this.content !== value) this.content._superview = undefined;
    this.content = value;
    if (value) { value.Parent = undefined; value._superview = this as unknown as Canvas; }
  }
  // what controls may ask of their canvas, with nothing to do here: no input, no popup windows, no focus
  readonly PopupWindowClosed = new Set<(id: unknown) => void>();
  readonly IsWindowActive = false;
  readonly TouchPressed = false;
  readonly OwnsTextSelectionKeys = false;
  readonly FocusedChild = undefined;
  readonly FPS = 0;
  readonly WheelDeltaPerNotch = 100;
  get TooltipStyleUsed() { return Super.TooltipStyle; }
  ControlLeft(): void {}
  ReportFocus(): void {}
  RaisePopupWindowClosed(): void {}
  OpenPopupWindow(): number { return 0; }
  ClosePopupWindow(): void {}
  OpenContextMenuFromKeyboard(): boolean { return false; }
  Update(): void {}
  DisposeObject(o: { Dispose(): void }): void { o.Dispose(); }
  RegisterAnimator(a: AnimatorBase): boolean { this.AnimatingControls.set(a.Uid, a); return true; }
  UnregisterAnimator(uid: number): void { this.AnimatingControls.delete(uid); }

  Frame(surface: import("canvaskit-wasm").Surface, timeMs: number): void {
    const nanos = Math.round(timeMs * 1_000_000);
    this.FrameTimeNanos = nanos;
    for (const a of [...this.AnimatingControls.values()]) {
      if (!a.Parent) { this.AnimatingControls.delete(a.Uid); continue; }
      if (a.IsPaused || a.SleepUntilNanos > nanos) continue;
      try { a.TickFrame(nanos); } catch { /* the text is what counts here */ }
    }
    const { width: w, height: h } = this.Element;
    const canvas = surface.getCanvas();
    const root = this.content;
    if (root) {
      root.Measure(w, h, 1);
      root.Arrange(new SKRect(0, 0, w, h), root.WidthRequest, root.HeightRequest, 1);
      root.Render({ Context: { Canvas: canvas, Surface: surface }, Destination: new SKRect(0, 0, w, h), Scale: 1 });
    }
    this.AccessibilityManager.OnFrameEnd(1, w, h, () => {});
    this.FrameIndex++;
  }
}

/** The shells of a tree, in tree order. */
function shellsOf(c: SkiaControl | undefined, found: SkiaShell[] = []): SkiaShell[] {
  if (!c) return found;
  if (c instanceof SkiaShell) found.push(c);
  for (const child of (c as unknown as { Views?: SkiaControl[] }).Views ?? []) shellsOf(child, found);
  return found;
}

/** The address the shell reads: `#/route` (undefined: its root page), with a history that records nothing. */
function setLocation(route: string | undefined): void {
  const g = globalThis as unknown as Record<string, unknown>;
  g.window ??= globalThis;
  const w = g.window as Record<string, unknown>;
  w.location = { hash: route === undefined ? "" : `#/${encodeURIComponent(route)}`, pathname: "/", search: "", origin: "http://localhost", href: "http://localhost/" };
  const history = { state: null as unknown, pushState(s: unknown) { history.state = s; }, replaceState(s: unknown) { history.state = s; }, back() {} };
  w.history = history;
  w.addEventListener ??= () => {};
  w.removeEventListener ??= () => {};
}

const tick = () => new Promise<void>((r) => setTimeout(r, 0));

/**
 * Opens a fresh app at `route` (undefined: its root page), waits until its shell shows that route, lets it settle and
 * answers its last accessibility snapshot and its routes.
 */
async function Render(make: () => ReactNode, w: number, h: number, route: string | undefined): Promise<Shot> {
  setLocation(route);
  const host = new HeadlessCanvas(w, h);
  const surface = Super.CK.MakeSurface(Math.max(1, w), Math.max(1, h));
  if (!surface) throw new PrerenderError("no raster surface");
  const root = createDrawnRoot(host as unknown as Canvas);
  root.render(make());
  let nodes: Node[] = [];
  let opened = -1;
  try {
    for (let i = 0; i < OPEN_FRAMES + SETTLE_FRAMES; i++) {
      await tick();
      host.Frame(surface, (i * 1000) / 60);
      nodes = host.AccessibilityManager.Snapshot.map((n) => ({ Role: n.Role, Label: n.Label ?? "" }));
      const shell = shellsOf(host.Content)[0];
      const current = shell?.NavigationStack.at(-1);
      if (opened < 0 && (route === undefined ? !shell || current === undefined : current === route)) opened = i;
      if ((opened >= 0 && i >= opened + SETTLE_FRAMES) || (opened < 0 && i >= OPEN_FRAMES)) break;
    }
    // a page can leave right after it showed (a JSX page whose factory threw is dropped by the shell): it must still be current
    const now = shellsOf(host.Content)[0]?.NavigationStack.at(-1);
    if (opened >= 0 && route !== undefined && now !== route) opened = -1;
    if (opened < 0) throw new PrerenderError(`route "${route ?? ""}" did not open within ${OPEN_FRAMES} frames`);
    const shells = shellsOf(host.Content);
    const shell = shells[0];
    const routes: Route[] = [];
    if (shell) {
      const meta = shell.PageMeta ?? {};
      if (Object.hasOwn(meta, "")) routes.push({ route: "", title: "", meta: Meta(meta[""]) });
      for (const r of Object.keys(shell.Routes)) routes.push({ route: r, title: shell.Titles?.[r] ?? r, meta: Meta(Object.hasOwn(meta, r) ? meta[r] : undefined) });
    }
    return { nodes, routes, shells: shells.length };
  } finally {
    root.unmount();
    await tick();
    surface.delete();
  }
}

/** The template without an earlier pre-render (the run can work on its own output). */
function strip(page: string): string {
  let s = page;
  for (;;) {
    const a = s.indexOf(START), b = s.indexOf(END);
    if (a < 0 || b < 0 || b < a) return s;
    s = s.slice(0, a) + s.slice(b + END.length);
  }
}

/** At most `max` characters (Unicode scalars), cut at a word with "…" (not counted). */
export function clip(text: string, max: number): string {
  const chars = [...text];
  if (chars.length <= max) return text;
  const cut = chars.slice(0, max).join("");
  const space = cut.lastIndexOf(" ");
  return `${(space >= 0 ? cut.slice(0, space) : cut).replace(/[,;:. ]+$/, "")}…`;
}

/** A folder name from a title: lowercase letters and digits, words joined by "-" ("Tooltips & Menus": `tooltips-menus`). */
export function slugify(text: string): string {
  return text.toLowerCase().split(/[^a-z0-9]/).filter(Boolean).join("-");
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** A tag in the page: its range (a title, script or style element: to its closing tag), its name and attributes, names lowercase. */
interface Tag { start: number; end: number; name: string; attrs: [string, string][] }
const attr = (t: Tag, name: string) => t.attrs.find(([n]) => n === name)?.[1];
/** A meta tag's `name` or `property`, lowercase. */
const key = (t: Tag) => (t.name === "meta" ? (attr(t, "name") ?? attr(t, "property"))?.toLowerCase() : undefined);

/** The page's tags, in order; comments and the inside of script and style elements are skipped. */
export function tags(page: string): Tag[] {
  const lower = page.toLowerCase();
  const n = page.length;
  const ws = (c: string | undefined) => c === " " || c === "\t" || c === "\n" || c === "\r" || c === "\f";
  const alpha = (c: string | undefined) => !!c && /[A-Za-z]/.test(c);
  const out: Tag[] = [];
  let i = 0;
  for (;;) {
    const at = page.indexOf("<", i);
    if (at < 0) break;
    if (page.startsWith("<!--", at)) { const e = page.indexOf("-->", at); i = e < 0 ? n : e + 3; continue; }
    let j = at + 1;
    if (!alpha(page[j])) { const e = page.indexOf(">", at); i = e < 0 ? n : e + 1; continue; }
    while (j < n && /[A-Za-z0-9-]/.test(page[j])) j++;
    const name = lower.slice(at + 1, j);
    const attrs: [string, string][] = [];
    for (;;) {
      while (ws(page[j])) j++;
      if (j >= n) break;
      if (page[j] === ">") { j++; break; }
      if (page[j] === "/") { j++; continue; }
      const n0 = j;
      while (j < n && !ws(page[j]) && page[j] !== "=" && page[j] !== ">" && page[j] !== "/") j++;
      const a = lower.slice(n0, j);
      while (ws(page[j])) j++;
      let value = "";
      if (page[j] === "=") {
        j++;
        while (ws(page[j])) j++;
        const q = page[j];
        if (q === '"' || q === "'") {
          let close = page.indexOf(q, j + 1);
          if (close < 0) close = n;
          value = page.slice(j + 1, close);
          j = Math.min(close + 1, n);
        } else {
          const v0 = j;
          while (j < n && !ws(page[j]) && page[j] !== ">") j++;
          value = page.slice(v0, j);
        }
      }
      if (!a) j++;
      else attrs.push([a, value]);
    }
    let end = j;
    if (name === "title" || name === "script" || name === "style") {
      const c = lower.indexOf(`</${name}`, j);
      if (c >= 0) { const e = lower.indexOf(">", c); end = e < 0 ? n : e + 1; }
    }
    out.push({ start: at, end, name, attrs });
    i = end;
  }
  return out;
}

/** A base the page keeps: one that does not depend on the page's own folder. */
const absolute = (href: string) => href.startsWith("/") || href.includes("://");

/**
 * The page's HTML: the head gets title, description, canonical, link preview tags (and for a route page its base and
 * route), the body starts with the content and links to every page.
 */
export function fill(template: string, title: string, meta: Required<PageMeta>, nodes: Node[], routes: [string, string][], route: [string, string] | undefined, site: string | undefined, pages: string): [string, Stats] {
  const found = tags(template);
  // A page with its own <main> (a site around the canvas) keeps it the only one.
  const [open, close] = found.some((t) => t.name === "main") ? ["<div>", "</div>"] : ["<main>", "</main>"];
  let body = `<div id="dui-static" style="position:absolute;left:0;top:0;width:100%;z-index:-1">\n${open}\n`;
  const stats: Stats = { chars: 0, main: "", h1: false };
  let last = "";
  let description = "";
  for (const n of nodes) {
    const label = n.Label.trim();
    if (!label || label === last) continue;
    last = label;
    const text = esc(label);
    let line: string;
    switch (n.Role) {
      case "heading":
        if (!stats.h1) { stats.h1 = true; line = `<h1>${text}</h1>`; } else line = `<h2>${text}</h2>`;
        break;
      case "img": line = `<p role="img" aria-label="${text}"></p>`; break;
      case "button": case "link": case "tab": case "menuitem": line = `<button type="button">${text}</button>`; break;
      case "textbox": case "searchbox": case "scrollbar": case "slider": continue;
      default:
        if (!description && !meta.Description && [...label].length > 40) description = clip(label, 160);
        line = `<p>${text}</p>`;
    }
    stats.chars += [...label].length;
    stats.main += line;
    body += line + "\n";
  }
  body += close;
  // Links relative to the app's base: home "./", a page "<address>/".
  body += '\n<nav>\n<a href="./">Home</a>\n';
  for (const [r, t] of routes) body += `<a href="${r}/">${esc(t)}</a>\n`;
  body += "</nav>\n</div>\n";

  const ownDescription = found.some((t) => key(t) === "description");
  if (meta.Description) description = meta.Description;
  else if (!route && ownDescription) description = ""; // the home page keeps the site's own description
  const base = found.find((t) => t.name === "base");
  const href = base && attr(base, "href");
  const keepBase = href !== undefined && absolute(href);
  const writeBase = !!route && !keepBase;

  let head = `${GENERATOR}\n`;
  if (writeBase) head = '<base href="../">\n' + head;
  if (route) head += `<meta name="dui-route" content="${esc(route[1])}">\n`;
  if (description) head += `<meta name="description" content="${esc(description)}">\n`;
  const url = site !== undefined ? `${site}${route ? `${route[0]}/` : ""}` : undefined;
  if (url !== undefined) head += `<link rel="canonical" href="${esc(url)}">\n`;
  // Link previews (Open Graph, X): this page's own title, text, address and picture. A relative picture is made
  // absolute with the site's address (previews need one).
  const image = !meta.Image ? "" : meta.Image.includes("://") ? meta.Image : `${site ?? ""}${meta.Image.replace(/^\/+/, "")}`;
  const shared: [string, string, string][] = [];
  if (title) shared.push(["property", "og:title", title], ["name", "twitter:title", title]);
  if (description) shared.push(["property", "og:description", description], ["name", "twitter:description", description]);
  if (url !== undefined) shared.push(["property", "og:url", url]);
  // A new picture's size and text from the template would describe the old one.
  const dropped: string[] = [];
  if (image) {
    const alt = meta.ImageAlt || title;
    shared.push(["property", "og:image", image], ["name", "twitter:image", image]);
    if (alt) shared.push(["property", "og:image:alt", alt], ["name", "twitter:image:alt", alt]);
    dropped.push("og:image:width", "og:image:height", "og:image:alt", "twitter:image:alt");
  }
  for (const [a, k, v] of shared) head += `<meta ${a}="${k}" content="${esc(v)}">\n`;
  head += `<script type="application/json" id="dui-pages">${pages}</script>\n`;
  if (title) head += `<title>${esc(title)}</title>\n`;

  // The template's own tags that the page's replace.
  const replaced = (t: Tag) => {
    switch (t.name) {
      case "title": return !!title;
      case "base": return writeBase;
      case "link": return url !== undefined && (attr(t, "rel") ?? "").split(/\s+/).some((r) => r.toLowerCase() === "canonical");
      case "meta": { const k = key(t); return !!k && ((k === "description" && !!description) || shared.some(([, s]) => s === k) || dropped.includes(k)); }
      default: return false;
    }
  };
  let page = template;
  for (const t of [...found].reverse()) if (replaced(t)) page = page.slice(0, t.start) + page.slice(t.end);
  const after = tags(page);
  const headAt = after.find((t) => t.name === "head")?.end;
  const bodyAt = after.find((t) => t.name === "body")?.end;
  if (headAt === undefined) throw new Error("no <head> tag");
  if (bodyAt === undefined) throw new Error("no <body> tag");
  page = page.slice(0, bodyAt) + `\n${START}\n${body}${END}` + page.slice(bodyAt);
  page = page.slice(0, headAt) + `\n${START}\n${head}${END}` + page.slice(headAt);
  validate(page, !!route, url !== undefined);
  return [page, stats];
}

/** One of each tag a page may hold once; the ones the pre-render must write are there. */
function validate(page: string, route: boolean, canonical: boolean): void {
  const found = tags(page);
  const count = (f: (t: Tag) => boolean) => found.filter(f).length;
  const problems: string[] = [];
  const check = (what: string, n: number, must: boolean) => { if (n > 1 || (must && n === 0)) problems.push(`${n} ${what}`); };
  check("<title>", count((t) => t.name === "title"), true);
  check("<base>", count((t) => t.name === "base"), route);
  check("canonical links", count((t) => t.name === "link" && (attr(t, "rel") ?? "").toLowerCase() === "canonical"), canonical);
  for (const k of ["description", "og:title", "og:description", "og:url", "og:image", "og:image:alt", "twitter:title", "twitter:description", "twitter:image", "twitter:image:alt"]) {
    check(k, count((t) => key(t) === k), false);
  }
  if (problems.length) throw new Error(`the page would have ${problems.join(", ")}`);
}
