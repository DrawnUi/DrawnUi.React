// Named colors as in .NET (`npm run check:named-colors`): every one of the 148 MAUI Colors names is a color string, in
// any case ("Red", "red", "CORNFLOWERBLUE"), with the CSS value; Transparent is fully transparent; hex and rgb() still work.
import { Super, Colors } from "../src/index.ts";

declare const CanvasKitInit: (o: { locateFile: () => string }) => Promise<any>;
let failures = 0;
const check = (name: string, ok: boolean, detail = "") => { if (!ok) failures++; console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail ? ` (${detail})` : ""}`); };
const rgba = (c: Float32Array) => [...c].map((v) => Math.round(v * 255)).join(",");

(async () => {
  const CK = await CanvasKitInit({ locateFile: () => `${process.cwd()}/node_modules/canvaskit-wasm/bin/full/canvaskit.wasm` });
  (Super as unknown as { CK: unknown }).CK = CK;
  check("148 names, as Microsoft.Maui.Graphics.Colors", Object.keys(Colors).length === 148, `${Object.keys(Colors).length}`);
  check("Red", rgba(Super.ParseColor("Red")) === "255,0,0,255", rgba(Super.ParseColor("Red")));
  check("red, lower case", rgba(Super.ParseColor("red")) === "255,0,0,255");
  check("CORNFLOWERBLUE, upper case", rgba(Super.ParseColor("CORNFLOWERBLUE")) === "100,149,237,255", rgba(Super.ParseColor("CORNFLOWERBLUE")));
  check("DarkGreen", rgba(Super.ParseColor("DarkGreen")) === "0,100,0,255", rgba(Super.ParseColor("DarkGreen")));
  check("SlateGrey and SlateGray are one color", rgba(Super.ParseColor("SlateGrey")) === rgba(Super.ParseColor("SlateGray")) && rgba(Super.ParseColor("SlateGray")) === "112,128,144,255");
  check("Transparent has no alpha", Super.ParseColor("Transparent")[3] === 0);
  const wrong = Object.entries(Colors).filter(([k, v]) => rgba(Super.ParseColor(k)) !== rgba(Super.ParseColor(v)));
  check("every name gives its hex value", wrong.length === 0, wrong.map(([k]) => k).join(" "));
  check("#80FF0000 is red at half alpha", rgba(Super.ParseColor("#80FF0000")) === "255,0,0,128", rgba(Super.ParseColor("#80FF0000")));
  check("rgb(0, 128, 0)", rgba(Super.ParseColor("rgb(0, 128, 0)")) === "0,128,0,255", rgba(Super.ParseColor("rgb(0, 128, 0)")));
  console.log(failures === 0 ? "OK: named colors" : `FAIL: ${failures} checks`);
  process.exit(failures === 0 ? 0 : 1);
})();
