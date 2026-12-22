// The 3D add-on's SkSL text handling and post-chain routing: ports of DrawnUI for Rust's shaders.rs and post.rs tests.
import { Kind, PostChain3D, Slot, SlotCode, type Decl } from "../add3d/src/sksl.ts";
import { ProgramTexts } from "../add3d/src/renderer.ts";

let failed = 0;
const check = (name: string, ok: boolean) => { console.log(`${ok ? "ok  " : "FAIL"} ${name}`); if (!ok) failed++; };

const sksl = "uniform float iTime; // the clock\nuniform float2 iResolution, a[3];\nuniform shader iImage1;\n" +
  "const half K = 2.0;\nstruct S { float x; };\n/* a { brace */ float hash(float2 p) { return fract(p.x * K); }\n" +
  "half4 main(float2 fragCoord) { return iImage1.eval(fragCoord) * hash(fragCoord) * iTime; }";
const decls: Decl[] = [];
const code = SlotCode(Slot.Glow, sksl, decls);
check("uniforms hoisted with types and arrays", JSON.stringify(decls.map((d) => [d.Ty, d.Name, d.Array])) ===
  JSON.stringify([["float", "iTime", ""], ["float2", "iResolution", ""], ["float2", "a", "[3]"], ["shader", "iImage1", ""]]));
check("no uniform left in the code", !code.includes("uniform"));
check("top-level names renamed and undefined after", [["K", "dui_glow_K"], ["S", "dui_glow_S"], ["hash", "dui_glow_hash"], ["main", "dui_glow"]]
  .every(([f, t]) => code.includes(`#define ${f} ${t}\n`) && code.includes(`#undef ${f}\n`)));
check("child.eval becomes dui_eval", code.includes("dui_eval(iImage1, fragCoord)"));
check("lines kept for error messages", code.split("\n").length - 1 === sksl.split("\n").length - 1 + 2 + 2 * 4);
const again = decls.map((d) => ({ ...d }));
SlotCode(Slot.Color, "uniform float iTime;\nhalf4 main(float2 p) { return half4(iTime); }", again);
check("a uniform two slots declare is declared once", JSON.stringify(again) === JSON.stringify(decls));
check("kinds", JSON.stringify(Kind("float4x4")) === "[-4,false]" && Kind("shader") === undefined);

const p = (n: string) => ({ Name: n, Shader: "pass" });
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
let c = new PostChain3D([p("a"), p("b"), p("c"), p("d"), p("out")]);
check("images reused after their last reader", same(c.Slots, [0, 1, 0, 1]));
c = new PostChain3D([p("a"), p("b"), p("c"), p("d"), { ...p("out"), Input: "a" }]);
check("a named input keeps its image alive", same(c.Slots, [0, 1, 2, 1]) && c.Inputs[4] === 0);
c = new PostChain3D([{ ...p("a"), Divisor: 2 }, p("b"), p("c"), p("out")]);
check("divisors get their own images", same(c.Scales, [2, 1, 1]));
check("one pass needs no image", new PostChain3D([p("out")]).TargetCount === 0);
const bad = (passes: { Name: string; Shader: string; Divisor?: number; Input?: string }[]) => { try { new PostChain3D(passes); return false; } catch { return true; } };
check("bad routes refused", bad([]) && bad([p("a"), p("a")]) && bad([{ ...p("a"), Input: "b" }, p("b")]) && bad([{ ...p("a"), Divisor: 2 }])
  && bad([{ ...p("a"), Divisor: 3 }, p("b")]) && bad(Array.from({ length: 17 }, (_, i) => p(String(i)))));
check("iTime marks the chain animated", new PostChain3D([{ Name: "o", Shader: "uniform float iTime; half4 post(float2 u, half4 c) { return c * iTime; }" }]).Animated);

const slots: (string | undefined)[] = [];
slots[Slot.Color] = "uniform float3 uTint;\nhalf4 main(float2 p) { return half4(uTint, 1.0); }";
slots[Slot.Movement] = "uniform float iTime;\nhalf4 main(float2 p) { return half4(0.0, iTime, 0.0, 0.0); }";
const t = ProgramTexts(64, false, false, slots);
check("slot programs: color in the fragment text, movement in the vertex text", t.Fs.includes("#define DUI_COLOR") && t.Fs.includes("uniform float3 uTint;")
  && t.Fs.includes("#define main dui_color") && !t.Fs.includes("DUI_MOVEMENT") && t.Vs.includes("#define DUI_MOVEMENT") && t.Vs.includes("uniform float iTime;"));
check("slot programs: both stages' uniforms listed once", same(t.Decls.map((d) => d.Name).sort(), ["iTime", "uTint"]));
check("no slots: the plain texts", !ProgramTexts(64, false, false).Fs.includes("dui_eval"));

if (failed) { console.log(`FAILED: ${failed}`); process.exit(1); }
console.log("OK: SkSL texts and post routing as DrawnUI for Rust");
