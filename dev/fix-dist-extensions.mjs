// Gives every relative import and export in dist (.js and .d.ts) its file extension ("./core/Types" ->
// "./core/Types.js", a folder -> "./folder/index.js"), as ES modules in Node and TypeScript's node16 / nodenext
// resolution require (GitHub issue #1). Runs after `tsc -p tsconfig.build.json` in build:lib.
import { readdirSync, readFileSync, writeFileSync, statSync, existsSync } from "node:fs";
import { join, dirname, resolve } from "node:path";

const DIST = resolve(process.argv[2] ?? "dist");
const files = [];
const walk = (d) => { for (const n of readdirSync(d)) { const p = join(d, n); if (statSync(p).isDirectory()) walk(p); else if (/\.(js|d\.ts)$/.test(n)) files.push(p); } };
walk(DIST);

// from "./x", import("./x"), import "./x"
const spec = /(\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)(["'])(\.{1,2}(?:\/[^"']*)?)\2/g;
let changed = 0;
for (const file of files) {
  const src = readFileSync(file, "utf8");
  const dir = dirname(file);
  const out = src.replace(spec, (m, head, q, path) => {
    if (/\.(js|mjs|cjs|json|css|wasm)$/.test(path)) return m;
    const target = resolve(dir, path);
    if (existsSync(`${target}.js`)) return `${head}${q}${path}.js${q}`;
    if (existsSync(join(target, "index.js"))) return `${head}${q}${path.replace(/\/$/, "")}/index.js${q}`;
    return m;
  });
  if (out !== src) { writeFileSync(file, out); changed++; }
}
console.log(`fix-dist-extensions: ${changed} of ${files.length} files updated`);
