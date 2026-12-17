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
