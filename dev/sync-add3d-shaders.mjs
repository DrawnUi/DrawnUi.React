// Copies the 3D add-on's shader texts from DrawnUI for Rust (drawnui-add3d/shaders/*.glsl) into
// add3d/src/shaders.g.ts, composed as the Rust crate's build.rs and DrawnUi.Net's dev/sync-add3d-shaders.ps1 compose
// them: each `//!include <file>` line replaced by that file, LF line ends. The texts stay identical on every engine; run
// this after a shader change in DrawnUi.Rust.
//   node dev/sync-add3d-shaders.mjs <DrawnUi.Rust checkout> [commit]
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";

const [rust, commit = "origin/add3d-alpha"] = process.argv.slice(2);
if (!rust) { console.error("usage: node dev/sync-add3d-shaders.mjs <DrawnUi.Rust checkout> [commit]"); process.exit(1); }
const show = (name) => execFileSync("git", ["-C", rust, "show", `${commit}:drawnui-add3d/shaders/${name}`], { encoding: "utf8" }).replace(/\r\n/g, "\n");
const compose = (name) => show(`${name}.glsl`).replace(/\n+$/, "").split("\n")
  .map((line) => (line.startsWith("//!include ") ? show(line.slice(11).trim()).replace(/\n+$/, "") : line)).join("\n") + "\n";
const sha = execFileSync("git", ["-C", rust, "rev-parse", "--short", commit], { encoding: "utf8" }).trim();
const id = (name) => name.split("_").map((p) => p[0].toUpperCase() + p.slice(1)).join("");

let ts = `// DrawnUI for Rust drawnui-add3d/shaders at ${sha}, composed by dev/sync-add3d-shaders.mjs. Do not edit: change the\n// texts in DrawnUi.Rust and run the script again.\n`;
ts += `/** The DrawnUI for Rust commit these texts come from. */\nexport const ShaderSource = "${sha}";\n`;
for (const name of ["main_vs", "main_fs", "post_vs", "post_down_fs", "post_up_fs", "post_last_fs", "post_dof_fs", "post_ao_fs", "post_ao_blur_fs", "env_background_fs", "env_prefilter_fs", "post_shafts_fs", "post_tiles_fs", "post_near_fs", "post_blur_fs", "shadow"]) ts += `\nexport const ${id(name)} = ${JSON.stringify(compose(name))};\n`;
writeFileSync(new URL("../add3d/src/shaders.g.ts", import.meta.url), ts);
console.log(`shaders.g.ts from ${sha}`);
