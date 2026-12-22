// SkSL for the 3D add-on, as DrawnUI for Rust's shaders.rs: an app's SkSL text (a DrawnUI SkiaShaderEffect) made ready
// for GLSL. Its uniforms are taken out (declared once for all texts), its own top-level names renamed around it, and
// `child.eval(p)` becomes `dui_eval(child, p)`; the text is left as written and GLSL takes it with SkslPrelude.

/** Slots of a surface, in DrawnUI for Rust's order. */
export enum Slot { Glow, Color, Normal, Movement, Alpha }
const SLOT_NAMES = ["glow", "color", "normal", "movement", "alpha"];

/** A uniform an SkSL text declares: its SkSL type as written, its name, `[n]` when an array. */
export interface Decl { Ty: string; Name: string; Array: string }

/** SkSL names in GLSL, `child.eval` and the 3D inputs (DrawnUI for Rust render.rs SKSL_PRELUDE). */
export const SkslPrelude = "\n#define half float\n#define half2 vec2\n#define half3 vec3\n#define half4 vec4\n#define float2 vec2\n#define float3 vec3\n#define float4 vec4\n#define int2 ivec2\n#define int3 ivec3\n#define int4 ivec4\n#define bool2 bvec2\n#define bool3 bvec3\n#define bool4 bvec4\n#define float2x2 mat2\n#define float3x3 mat3\n#define float4x4 mat4\n#define half2x2 mat2\n#define half3x3 mat3\n#define half4x4 mat4\nfloat saturate(float x) { return clamp(x, 0.0, 1.0); }\nvec2 saturate(vec2 x) { return clamp(x, 0.0, 1.0); }\nvec3 saturate(vec3 x) { return clamp(x, 0.0, 1.0); }\nvec4 saturate(vec4 x) { return clamp(x, 0.0, 1.0); }\nuniform vec2 u_shader_size;\n// The 3D inputs a slot reads by declaring them as uniforms (`uniform float3 iPosition;`): in 2D they\n// stay uniforms the app sets, on a 3D surface they are the point's own (see main).\n#define DUI_INPUTS\nvec3 iPosition;\nvec3 iNormal;\nvec3 iViewDirection;\n// SkSL `child.eval(p)`: p in the image's pixels, y down, clamped to its edge, linear, premultiplied.\nvec4 dui_eval(sampler2D s, vec2 p) {\n    vec2 size = max(vec2(textureSize(s, 0)), vec2(1.0));\n    vec4 t = texture(s, clamp(p, vec2(0.5), size - 0.5) / size);\n    return vec4(t.rgb * t.a, t.a);\n}\n";

/** The 3D inputs: declared as uniforms in a slot's text, the surface point's own values in 3D. */
export const INPUTS = ["iPosition", "iNormal", "iViewDirection"];

/** A slot's text made ready for GLSL (its names renamed with `#define`s), or a library's / a post pass's (slot undefined). */
export function SlotCode(slot: Slot | undefined, sksl: string, decls: Decl[]): string {
  const out = sksl.split("");
  const names: string[] = [], children: string[] = [];
  let i = 0, depth = 0, start = 0, clean = "";
  while (i < sksl.length) {
    const c = sksl[i];
    if (c === "/" && sksl[i + 1] === "/") { while (i < sksl.length && sksl[i] !== "\n") i++; continue; }
    if (c === "/" && sksl[i + 1] === "*") { i += 2; while (i + 1 < sksl.length && !(sksl[i] === "*" && sksl[i + 1] === "/")) i++; i += 2; continue; }
    if (c === "#" && depth === 0 && clean.trim() === "") {
      // a preprocessor line stays as it is
      while (i < sksl.length && sksl[i] !== "\n") i++;
      start = i;
      continue;
    }
    if (depth === 0) clean += c;
    if (c === "{") depth++;
    else if (c === "}") {
      depth--;
      if (depth === 0) { Item(clean, start, i + 1, out, names, children, decls); clean = ""; start = i + 1; }
    } else if (c === ";" && depth === 0) { Item(clean, start, i + 1, out, names, children, decls); clean = ""; start = i + 1; }
    i++;
  }
  let body = out.join("");
  for (const child of children) body = body.split(`${child}.eval(`).join(`dui_eval(${child}, `);
  if (slot === undefined) return `#line 1 9\n${body}\n`;
  const prefix = `dui_${SLOT_NAMES[slot]}`;
  let code = "";
  for (const name of names) code += `#define ${name} ${name === "main" ? prefix : `${prefix}_${name}`}\n`;
  code += `#line 1 ${slot + 1}\n${body}\n`;
  for (const name of names) code += `#undef ${name}\n`;
  return code;
}

/** One top-level item: a uniform is taken out (blanked, lines kept), a function, constant or struct gives its name. */
function Item(clean: string, start: number, end: number, out: string[], names: string[], children: string[], decls: Decl[]): void {
  const text = clean.trim();
  const words = text.split(/[^A-Za-z0-9_]+/).filter((w) => w);
  const add = (name: string) => { if (name && !names.includes(name)) names.push(name); };
  const first = words[0];
  if (first === undefined) return;
  if (first === "uniform") {
    const rest = text.slice(7).trim().replace(/;+$/, "");
    const ws = rest.search(/\s/);
    const [ty, list] = ws < 0 ? [rest, ""] : [rest.slice(0, ws), rest.slice(ws + 1)];
    for (const raw of list.split(",")) {
      const one = raw.replace(/\s/g, "");
      const at = one.indexOf("[");
      const [name, array] = at < 0 ? [one, ""] : [one.slice(0, at), one.slice(at)];
      if (!name) continue;
      if (ty === "shader" && !children.includes(name)) children.push(name);
      if (!decls.some((d) => d.Name === name)) decls.push({ Ty: ty, Name: name, Array: array });
    }
    for (let k = start; k < end; k++) if (out[k] !== "\n") out[k] = " ";
  } else if (first === "struct") add(words[1] ?? "");
  else {
    // a function: the name before its `(`; a constant or variable: the name before its `=`, `[` or `;`
    const paren = text.indexOf("(");
    const m = text.search(/[=\[;]/);
    const cut = paren >= 0 && m >= 0 ? (m < paren ? m : paren) : paren >= 0 ? paren : m >= 0 ? m : text.length;
    const head = text.slice(0, cut).trimEnd();
    add(head.split(/[^A-Za-z0-9_]/).pop() ?? "");
  }
}

/** `uniform` lines for `decls`, SkSL children as samplers. */
export function GlslDeclarations(decls: Decl[]): string {
  return decls.filter((d) => !INPUTS.includes(d.Name)).map((d) => `uniform ${d.Ty === "shader" ? "sampler2D" : d.Ty} ${d.Name}${d.Array};\n`).join("");
}

/** How a uniform's values are written: float components per element (-n for an n x n matrix), ints; undefined = not from the app. */
export function Kind(ty: string): [number, boolean] | undefined {
  switch (ty) {
    case "float": case "half": return [1, false];
    case "float2": case "half2": case "vec2": return [2, false];
    case "float3": case "half3": case "vec3": return [3, false];
    case "float4": case "half4": case "vec4": return [4, false];
    case "float2x2": case "half2x2": case "mat2": return [-2, false];
    case "float3x3": case "half3x3": case "mat3": return [-3, false];
    case "float4x4": case "half4x4": case "mat4": return [-4, false];
    case "int": case "bool": return [1, true];
    case "int2": case "ivec2": return [2, true];
    case "int3": case "ivec3": return [3, true];
    case "int4": case "ivec4": return [4, true];
    default: return undefined;
  }
}

/**
 * One post pass: an SkSL function `half4 post(float2 uv, half4 color)`. Intermediate passes get the previous output as
 * color (the scene for the first); the last pass gets the built-in composite before bloom and tone mapping. Read the
 * previous result with dui_previous(uv), an earlier named one with dui_input(uv) (Input), the scene with dui_scene(uv).
 * Divisor (1, 2 or 4) shrinks an intermediate output. Same as DrawnUI for Rust and .NET's PostPass3D.
 */
export interface PostPass3D { Name: string; Shader: string; Divisor?: number; Input?: string }

/** The routing of 1 to 16 post passes, checked when made; images are reused once their last reader ran. */
export class PostChain3D {
  readonly Passes: PostPass3D[];
  /** Per intermediate pass: the image it writes; per pass: the image it reads as dui_input (-1 = the scene). */
  readonly Slots: number[] = [];
  readonly Inputs: number[];
  /** The size divisor of each image. */
  readonly Scales: number[] = [];
  readonly Animated: boolean;
  get TargetCount(): number { return this.Scales.length; }

  constructor(passes: PostPass3D[]) {
    if (passes.length < 1 || passes.length > 16) throw new Error("expected 1 to 16 post passes");
    this.Passes = passes.map((p) => ({ ...p }));
    const last = passes.length - 1;
    const until = Array.from({ length: last }, (_, i) => i + 1);
    this.Inputs = passes.map(() => -1);
    const names = new Map<string, number>();
    let animated = false;
    passes.forEach((p, i) => {
      const d = p.Divisor ?? 1;
      if (!p.Name?.trim() || !p.Shader?.trim() || names.has(p.Name)) throw new Error(`missing shader or invalid post name at ${i}`);
      if (![1, 2, 4].includes(d) || (i === last && d !== 1)) throw new Error(`invalid post divisor at ${i}`);
      if (p.Input !== undefined) {
        const from = names.get(p.Input);
        if (from === undefined) throw new Error(`missing earlier output ${p.Input}`);
        this.Inputs[i] = from;
        until[from] = i;
      }
      names.set(p.Name, i);
      animated ||= p.Shader.includes("iTime");
    });
    this.Animated = animated;
    const ends: number[] = [];
    for (let i = 0; i < last; i++) {
      const d = passes[i].Divisor ?? 1;
      // strictly before: sampling and writing the same image is invalid even on its last read
      let slot = this.Scales.findIndex((s, j) => s === d && ends[j] < i);
      if (slot < 0) { this.Scales.push(d); ends.push(0); slot = ends.length - 1; }
      ends[slot] = until[i];
      this.Slots.push(slot);
    }
    this.Inputs = this.Inputs.map((from) => (from >= 0 ? this.Slots[from] : -1));
  }
}
