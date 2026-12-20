// After `vite build samples/demo`: copies the public skills into dist/demo/skills/ and writes dist/demo/llms-full.txt
// (llms.txt + every SKILL.md inlined) so AI agents can fetch the skill from the demo site. Refuses internal content.
// Also puts the repo banner on the site as the link-preview image, under a name that changes with its content.
import { createHash } from "node:crypto";
import { cpSync, existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { checkPublic } from "./sync-skills-guard.mjs";

const out = process.argv[2] ?? "dist/demo";
if (!existsSync(out)) throw new Error(`build output not found: ${out}`);
const skills = existsSync("skills") ? readdirSync("skills").filter((d) => existsSync(join("skills", d, "SKILL.md"))) : [];
let full = readFileSync("samples/public/llms.txt", "utf8");
for (const name of skills) {
  const text = readFileSync(join("skills", name, "SKILL.md"), "utf8");
  checkPublic(text, `skills/${name}/SKILL.md`);
  full += `\n\n---\n\n# Skill: ${name} (skills/${name}/SKILL.md)\n\n${text}`;
}
if (skills.length) cpSync("skills", join(out, "skills"), { recursive: true });
writeFileSync(join(out, "llms-full.txt"), full);
// the link preview picture is a JPG (smaller, what every preview reads); the repo keeps its PNG for the README
const ck = await (await import("canvaskit-wasm/bin/full/canvaskit.js")).default({ locateFile: () => createRequire(import.meta.url).resolve("canvaskit-wasm/bin/full/canvaskit.wasm") });
const png = ck.MakeImageFromEncoded(readFileSync(".github/images/banner.png"));
const banner = Buffer.from(png.encodeToBytes(ck.ImageFormat.JPEG, 88));
png.delete();
const bannerName = `og-banner.${createHash("sha256").update(banner).digest("hex").slice(0, 10)}.jpg`;
writeFileSync(join(out, bannerName), banner);
// the home page, and every page the SEO Pre-render wrote from it
const pages = [join(out, "index.html"), ...readdirSync(out).map((d) => join(out, d, "index.html")).filter((f) => existsSync(f))];
const placeholder = "/og-banner.png\"";
if (!readFileSync(pages[0], "utf8").includes(placeholder)) throw new Error("index.html: no og-banner.png placeholder");
for (const file of pages) writeFileSync(file, readFileSync(file, "utf8").replaceAll(placeholder, `/${bannerName}"`));
console.log(`site extras: ${skills.length} skill(s) copied, llms-full.txt ${full.length} chars, ${bannerName} in ${pages.length} page(s)`);

// An address the site does not have gets a real 404 page (Cloudflare Pages serves a top-level 404.html with status
// 404), never the app: the app at an unknown depth resolves its relative files (fonts, images) against the wrong folder.
{
  const base = (process.env.BASE_PATH ?? "/").replace(/\/?$/, "/");
  const home = readFileSync(join(out, "index.html"), "utf8");
  const site = (home.match(/<title>([^<]*)<\/title>/)?.[1] ?? "Home").replace(/\s+[—-].*$/, "");
  const icon = home.match(/<link rel="icon" href="([^"]+)"/)?.[1];
  writeFileSync(join(out, "404.html"), `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<meta name="robots" content="noindex" />
<base href="${base}" />
<title>Page not found - ${site}</title>
${icon ? `<link rel="icon" href="${icon}" />\n` : ""}<style>
  html, body { margin: 0; height: 100%; background: #0f1115; color: #dee2e6; font-family: system-ui, -apple-system, "Segoe UI", sans-serif; }
  main { min-height: 100%; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 12px; padding: 24px; box-sizing: border-box; text-align: center; }
  h1 { margin: 0; font-size: 56px; font-weight: 700; color: #fff; }
  p { margin: 0; font-size: 18px; color: #adb5bd; }
  a { margin-top: 12px; padding: 12px 22px; border-radius: 10px; background: #0d6efd; color: #fff; text-decoration: none; font-size: 16px; }
  a:hover, a:focus-visible { background: #3d8bfd; outline: none; }
</style>
</head>
<body>
<main>
  <h1>404</h1>
  <p>This page does not exist.</p>
  <a href="${base}">Open ${site}</a>
</main>
</body>
</html>
`);
}
