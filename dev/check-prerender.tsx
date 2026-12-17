// SEO Pre-render writer (drawnui-react/prerender), checked in Node with CanvasKit (`npm run check:prerender`): the
// fixture matrix of the shared contract (drawnui-cross 5h, same cases as DrawnUI for Rust and .NET): root and /app/
// links, base handling, template forms, export(false), empty / duplicate / Unicode addresses, files the site owns,
// a second run, stale pages, compressed copies, CJK description, JSON that cannot close its script.
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SkiaShell, SkiaStack, SkiaLabel } from "../src/react/index.tsx";
import { Super, Aria, SkiaLabel as SkiaLabelCtrl, type PageMeta } from "../src/index.ts";
import { RunPrerender, PrerenderError, fill, pagesJson, clip, tags } from "../src/prerender/index.ts";

declare const CanvasKitInit: (o: { locateFile: () => string }) => Promise<any>;
const ROOT = process.cwd();
let failures = 0;
const check = (name: string, ok: boolean, detail = "") => { if (!ok) failures++; console.log(`${ok ? "ok  " : "FAIL"} ${name}${ok || !detail ? "" : `\n${detail.slice(0, 1500)}`}`); };
const quiet = () => {};

const Heading = ({ text }: { text: string }) => <SkiaLabel Text={text} AccessibilityRole={Aria.RoleHeading} />;
const label = (text: string) => <SkiaLabel Text={text} />;
const app = (meta: Record<string, PageMeta>) => () => (
  <SkiaShell Routes={{
    help: () => <SkiaStack><Heading text="Help" /></SkiaStack>,
    about: () => <SkiaStack><Heading text="About" />{label("About page text, long enough to be the page description.")}</SkiaStack>,
    item: () => <SkiaStack />,
  }} Titles={{ about: "About us", help: "Help", item: "Item" }} PageMeta={meta}>
    <SkiaStack><Heading text="Welcome" />{label("Home <text> & more")}</SkiaStack>
  </SkiaShell>
);
const MAIN = app({
  "": { Title: "Start here" },
  // the last meta of a route counts (a later key replaces the earlier one in an object literal)
  help: { Address: "how-to", Title: "How to use it", Description: "Help text for previews.", Image: "og/help.jpg" },
  item: { Export: false },
});

const folder = (name: string) => { const d = join(tmpdir(), `dui-prerender-${name}-${process.pid}`); rmSync(d, { recursive: true, force: true }); mkdirSync(d, { recursive: true }); return d; };
const read = (p: string) => readFileSync(p, "utf8");
const run = (out: string, site: string, content = MAIN) => RunPrerender({ title: "Demo", content, out, siteUrl: site, width: 400, height: 300, log: quiet });
const fails = async (f: () => Promise<unknown>) => { try { await f(); return ""; } catch (e) { return e instanceof PrerenderError ? e.message : `not a PrerenderError: ${e}`; } };

/** Where a link in a page leads: its href resolved against the page's base and address. */
const resolveLink = (pageUrl: string, page: string, href: string) => {
  const base = tags(page).find((t) => t.name === "base")?.attrs.find(([n]) => n === "href")?.[1];
  return new URL(href, base ? new URL(base, pageUrl) : pageUrl).href;
};

(async () => {
  const CK = await CanvasKitInit({ locateFile: () => `${ROOT}/node_modules/canvaskit-wasm/bin/full/canvaskit.wasm` });
  (Super as unknown as { CK: unknown }).CK = CK;
  const face = CK.Typeface.MakeFreeTypeFaceFromData(readFileSync(`${ROOT}/samples/public/fonts/OpenSans-Regular.ttf`).buffer);
  Super.Fonts.set("FontText", new Map([[400, face]])); Super.DefaultTypeface = face; Super.DefaultFontAlias = "FontText";
  SkiaLabelCtrl.DefaultAccessibilityRole = Aria.RoleText;

  // ---- a site under /app/, twice ----
  {
    const out = folder("pages");
    writeFileSync(join(out, "index.html"), '<html><head><title>x</title><meta\n name="description" content="old" /><link rel="canonical" href="https://old/" /><meta property="og:title" content="old" /><meta property="og:image:width" content="1" /></head><body><canvas></canvas></body></html>');
    await run(out, "https://example.com/app");
    const first = ["index.html", "about-us/index.html", "how-to/index.html", "sitemap.xml", "robots.txt"].map((f) => read(join(out, f)));
    await run(out, "https://example.com/app");
    const [home, about, help, sitemap, robots] = ["index.html", "about-us/index.html", "how-to/index.html", "sitemap.xml", "robots.txt"].map((f) => read(join(out, f)));
    check("second run gives the same files", JSON.stringify(first) === JSON.stringify([home, about, help, sitemap, robots]));
    check("home: one static copy, heading and escaped text", home.split('dui-static"').length === 2 && home.includes("<h1>Welcome</h1>") && home.includes("<p>Home &lt;text&gt; &amp; more</p>"), home);
    check("home: links and its own title", home.includes('<a href="about-us/">About us</a>') && home.includes("<title>Start here - Demo</title>"), home);
    check("about: text, base, route, title, canonical", about.includes("<p>About page text, long enough to be the page description.</p>") && about.includes('<base href="../">') && about.includes('<meta name="dui-route" content="about">') && about.includes("<title>About us - Demo</title>") && about.includes('<link rel="canonical" href="https://example.com/app/about-us/">'), about);
    check("about: route -> folder map", about.includes('{"help":"how-to","about":"about-us"}'), about);
    check("help: its own preview title, text, picture and address", help.includes('<meta property="og:title" content="How to use it - Demo">') && help.includes('<meta name="twitter:description" content="Help text for previews.">') && help.includes('<meta property="og:image" content="https://example.com/app/og/help.jpg">') && help.includes('<meta property="og:url" content="https://example.com/app/how-to/">'), help);
    check("help: picture text defaults to the title, the template's picture size goes", help.includes('<meta property="og:image:alt" content="How to use it - Demo">') && !help.includes("og:image:width"), help);
    check("help: one og:title", help.split("og:title").length === 2, help);
    check("about: no old values, no inline script", !about.includes("https://old/") && !about.includes('"old"') && !about.includes("duiRoute"), about);
    check("an unexported route and an earlier address get no page", !existsSync(join(out, "item")) && !existsSync(join(out, "old-help")));
    for (const [url, page] of [["https://example.com/app/", home], ["https://example.com/app/about-us/", about]] as const) {
      check(`links from ${url} stay inside /app/`, resolveLink(url, page, "./") === "https://example.com/app/" && resolveLink(url, page, "how-to/") === "https://example.com/app/how-to/", `${resolveLink(url, page, "./")} ${resolveLink(url, page, "how-to/")}`);
    }
    check("robots: wasm of /app/ and the sitemap", robots.includes("Disallow: /app/*.wasm") && robots.includes("Sitemap: https://example.com/app/sitemap.xml"), robots);
    check("sitemap: home and pages, not the unexported route", sitemap.includes("<loc>https://example.com/app/</loc>") && sitemap.includes("<loc>https://example.com/app/about-us/</loc>") && !sitemap.includes("/item/"), sitemap);
    rmSync(out, { recursive: true, force: true });
  }

  // ---- site root: an absolute base, the site's own files ----
  {
    const out = folder("root");
    writeFileSync(join(out, "index.html"), "<!DOCTYPE html><HTML><HEAD lang='en'><BASE HREF='/'><TITLE>Mine</TITLE><META NAME='Description' CONTENT='Site text'></HEAD><BODY class='x'><canvas></canvas></BODY></HTML>");
    writeFileSync(join(out, "sitemap.xml"), "<urlset>own</urlset>");
    writeFileSync(join(out, "robots.txt"), "User-agent: *\nAllow: /\n");
    writeFileSync(join(out, "index.html.br"), "old");
    mkdirSync(join(out, "about-us")); writeFileSync(join(out, "about-us/index.html.gz"), "old");
    mkdirSync(join(out, "gone")); writeFileSync(join(out, "gone/index.html"), '<meta name="generator" content="drawnui prerender">');
    mkdirSync(join(out, "keep")); writeFileSync(join(out, "keep/index.html"), "mine");
    await run(out, "https://example.com/");
    const home = read(join(out, "index.html")), about = read(join(out, "about-us/index.html"));
    check("the site's own absolute base stays, once", (about.match(/<base/gi) ?? []).length === 1, about);
    check("home: app title replaces, the site's description stays", home.includes("<title>Start here - Demo</title>") && !home.includes("Mine") && home.includes("CONTENT='Site text'"), home);
    check("a stale generated page goes, the site's own folder stays", !existsSync(join(out, "gone")) && read(join(out, "keep/index.html")) === "mine");
    check("about: its own description, not the site's", !about.includes("Site text") && about.includes('<meta name="description" content="About page text'), about);
    check("links resolve at the root", resolveLink("https://example.com/about-us/", about, "how-to/") === "https://example.com/how-to/");
    check("the site's sitemap stays, the pages go to sitemap-pages.xml", read(join(out, "sitemap.xml")) === "<urlset>own</urlset>" && read(join(out, "sitemap-pages.xml")).includes("<loc>https://example.com/how-to/</loc>"));
    check("the site's robots.txt stays", read(join(out, "robots.txt")) === "User-agent: *\nAllow: /\n");
    check("compressed copies of written files are removed", !existsSync(join(out, "index.html.br")) && !existsSync(join(out, "about-us/index.html.gz")));
    rmSync(out, { recursive: true, force: true });
  }

  // ---- an absolute base must name the site's folder ----
  {
    const out = folder("base");
    const page = (href: string) => writeFileSync(join(out, "index.html"), `<html><head><base href="${href}"><title>t</title></head><body></body></html>`);
    page("/");
    const e = await fails(() => run(out, "https://example.org/app/"));
    check('base "/" with a site under /app/: an error naming the fix, nothing written', e.includes('<base href="/app/">') && !existsSync(join(out, "about-us")) && !existsSync(join(out, "robots.txt")), e);
    page("/app/");
    check('base "/app/" with the site at /app/: written', (await fails(() => run(out, "https://example.org/app/"))) === "" && existsSync(join(out, "about-us/index.html")));
    rmSync(out, { recursive: true, force: true }); mkdirSync(out);
    page("https://cdn.example.net/app/");
    const o = await fails(() => run(out, "https://example.org/app/"));
    check("a full-URL base of another origin: an error", o.includes("DRAWNUI_SITE_URL is https://example.org/app/") && !existsSync(join(out, "about-us")), o);
    for (const href of ["/app", "https://example.org/app", "//other.org/app/"]) {
      page(href);
      const m = await fails(() => run(out, "https://example.org/app/"));
      check(`base "${href}" with the site at /app/: an error, nothing written`, m.includes('<base href="/app/">') && !existsSync(join(out, "about-us")), m);
    }
    page("/app");
    const n = await fails(() => run(out, ""));
    check('base "/app" without a site address: an error naming "/app/"', n.includes('<base href="/app/">'), n);
    page("/");
    check('base "/" at the site root: written', (await fails(() => run(out, "https://example.org/"))) === "" && existsSync(join(out, "about-us/index.html")));
    rmSync(out, { recursive: true, force: true });
  }

  // ---- template forms ----
  {
    const meta = { Address: "", Title: "", Description: "New text", Image: "", ImageAlt: "", Export: true };
    const [page] = fill("<html><head><meta name='description' content='old'><title>t</title></head><body></body></html>", "T", meta, [], [], ["a", "a"], "https://e.com/", "{}");
    check("a single-quoted description is replaced, not doubled", !page.includes("'old'") && page.split('name="description"').length === 2, page);
    const [own] = fill('<html><head><title>Mine</title><meta property="og:title" content="Mine card" /></head><body><canvas></canvas></body></html>', "", { ...meta, Description: "" }, [], [], undefined, "https://example.com/", "{}");
    check("home without a title keeps the page's own", own.includes("<title>Mine</title>") && own.includes('content="Mine card"') && own.split("og:title").length === 2, own);
    const out = folder("nohead");
    writeFileSync(join(out, "index.html"), "<html><body><canvas></canvas></body></html>");
    const e = await fails(() => run(out, ""));
    check("no <head>: an error before anything is written", e.includes("<head>") && !existsSync(join(out, "about-us")) && !existsSync(join(out, "robots.txt")) && !existsSync(join(out, "index.template.html")), e);
    rmSync(out, { recursive: true, force: true });
  }

  // ---- addresses ----
  {
    const out = folder("clash");
    writeFileSync(join(out, "index.html"), "<html><head></head><body></body></html>");
    const clash = () => (
      <SkiaShell Routes={{ tokyo: () => <SkiaStack />, a: () => <SkiaStack />, b: () => <SkiaStack /> }} Titles={{ tokyo: "東京", a: "A+B", b: "A B" }}><SkiaStack /></SkiaShell>
    );
    const e = await fails(() => run(out, "", clash));
    check("empty (Unicode) and duplicate addresses fail with the route and a fix", e.includes('route "tokyo"') && e.includes('Address: "tokyo"') && e.includes('route "b"'), e);
    check("nothing written", !existsSync(join(out, "a-b")));
    mkdirSync(join(out, "docs")); writeFileSync(join(out, "docs/index.html"), "<html>the site's own docs</html>");
    const mine = () => <SkiaShell Routes={{ a: () => <SkiaStack /> }} Titles={{ a: "Docs" }}><SkiaStack /></SkiaShell>;
    const f = await fails(() => run(out, "", mine));
    check("a folder the site owns fails with a suggested address", f.includes('route "a"') && f.includes("docs-page"), f);
    check("the site's page is untouched", read(join(out, "docs/index.html")) === "<html>the site's own docs</html>");
    // a route that never becomes the shell's current one (its factory throws): the run stops, nothing written
    const broken = () => <SkiaShell Routes={{ ok: () => <SkiaStack />, broken: () => { throw new Error("no data"); } }} Titles={{ ok: "Fine", broken: "Broken" }}><SkiaStack /></SkiaShell>;
    const g = await fails(() => run(out, "https://example.com/", broken));
    check("a route that never opens stops the run, naming the route", g.includes('route "broken" did not open'), g);
    check("and nothing is written", !existsSync(join(out, "fine")) && !existsSync(join(out, "robots.txt")) && !existsSync(join(out, "index.template.html")) && !read(join(out, "index.html")).includes("dui-static"));
    // a file where a page folder must go
    writeFileSync(join(out, "fine"), "a file of the site");
    const okRoute = () => <SkiaShell Routes={{ ok: () => <SkiaStack /> }} Titles={{ ok: "Fine" }}><SkiaStack /></SkiaShell>;
    const h = await fails(() => run(out, "", okRoute));
    check("a file where a page folder goes: an error naming it, the file kept", h.includes('route "ok"') && h.includes("is a file") && read(join(out, "fine")) === "a file of the site" && !existsSync(join(out, "robots.txt")), h);
    rmSync(out, { recursive: true, force: true });
  }

  // ---- text ----
  {
    check("JSON cannot close its script", pagesJson([["x</script>", "odd"]]) === '{"x\\u003C/script>":"odd"}', pagesJson([["x</script>", "odd"]]));
    const clipped = clip("word ".repeat(60), 160);
    check("description clipped at a word, the ellipsis not counted", clipped.endsWith("…") && [...clipped].length <= 161, clipped);
    const out = folder("cjk");
    writeFileSync(join(out, "index.html"), "<html><head></head><body></body></html>");
    const cjk = () => <SkiaShell Routes={{ t: () => <SkiaStack>{label("東".repeat(41))}</SkiaStack> }} Titles={{ t: "Tokyo" }}><SkiaStack /></SkiaShell>;
    await run(out, "", cjk);
    const page = read(join(out, "tokyo/index.html"));
    check("description counts characters (41 CJK)", page.includes(`<meta name="description" content="${"東".repeat(41)}">`), page);
    rmSync(out, { recursive: true, force: true });
  }

  console.log(failures ? `FAIL: ${failures} checks` : "OK: pre-render writes the shared contract");
  process.exit(failures ? 1 : 0);
})();
