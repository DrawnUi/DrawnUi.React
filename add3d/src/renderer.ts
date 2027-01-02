// The GPU side: one shader program and one copy of each model per WebGL context, shared by every control on that canvas.
// It draws on CanvasKit's own WebGL2 context: each control's objects in one pass into its own texture (an FBO), which
// CanvasKit then shows as an image; CanvasKit's GL state is reset after the GL calls, as CanvasKit does after its own
// texture uploads. The shaders are those of DrawnUI for Rust and .NET, so every engine draws the same.
import { MirrorViewProj, type Mirror3D } from "./shadows";
import { LIGHTS_SKSL, LIGHT_SHADOW_SKSL, LightUniforms, type Light3D, type Shafts3D } from "./lights";
import { BAND_H, BAND_SAMPLES, BAND_W, BandRough, LevelRough, LevelSamples, ROUGH_BANDS, type EnvData } from "./environment";
import { EnvBackgroundFs, EnvPrefilterFs, PostVs } from "./shaders.g";
import type { Image, Surface } from "canvaskit-wasm";
import { ColorSrgb } from "./colors";
import { Super, type Canvas } from "drawnui-react/core";
import { Invert, MsaaSamples, Mul, Normalize, Transform4, type Mat4, type Vec3 } from "./math";
import { Looks, type Image3D, type Material3D, type MaterialOverride, type MorphWeights, type Primitive3D, type Scene3D } from "./scene";
import { LevelOf, StartLevels } from "./lod";
import { Look, type Bloom, type DepthOfField, ToneMapping, FogKind, type Fog, type MotionBlur } from "./types";
import { PostPrograms, type Post3D } from "./post";
import { Linker } from "./linker";
import { GlslDeclarations, Kind, Slot, SkslPrelude, SlotCode, type Decl, type PostChain3D } from "./sksl";
import { GlState } from "./glstate";
import { MainFs, MainVs, Shadow } from "./shaders.g";
import type { Shadows3D } from "./shadows";

interface Saved {
  active: number; texture: WebGLTexture | null; sampler: WebGLSampler | null; drawFb: WebGLFramebuffer | null; readFb: WebGLFramebuffer | null; rb: WebGLRenderbuffer | null;
  viewport: number[]; caps: Map<number, boolean>; blend: number[]; equation: number[]; colorMask: boolean[]; depthMask: boolean;
  clearColor: number[]; clearDepth: number; depthFunc: number; frontFace: number; cullFace: number;
  program: WebGLProgram | null; vao: WebGLVertexArrayObject | null; arrayBuffer: WebGLBuffer | null; align: number; flip: boolean; premul: boolean;
}

/**
 * Joint matrices a skinned mesh may use: what the device's vertex uniform vectors leave after 128 for the rest, four per
 * matrix, between 64 (WebGL2 guarantees only 256 vectors) and 256 (DrawnUi.Rust 8a5db92, DrawnUi.Net 597bedc3b).
 */
export function MaxJoints(vertexUniformVectors: number): number {
  return Math.min(256, Math.max(64, Math.floor((vertexUniformVectors - 128) / 4)));
}

// Explicit batches keep the foot in the first spare value of their before pose and the pan in the unused draw model
// (DrawnUi.Net Programs3D.WithInstancePan): applied before both projections, so shadows follow the visible copy.
const WithInstancePan = (vs: string) => vs.replace("mat4 m = model * skin;", `#ifdef DUI_INSTANCING
    bool dui_batch = u_instanced && u_model[3].w == 0.0;
    if (dui_batch) {
        vec3 pan = u_model[3].xyz;
        float dx = pan.x;
        if (pan.z > 0.0) dx -= pan.z * floor((a_i_before0.x + dx - pan.y) / pan.z);
        model[3] = model[3] + vec4(dx, 0.0, 0.0, 0.0);
    }
#endif
    mat4 m = model * skin;`).replace("v_before = before * vec4(dui_p, 1.0);", `v_before = before * vec4(dui_p, 1.0);
#ifdef DUI_INSTANCING
    if (dui_batch) v_before = v_clip;
#endif`);

/**
 * The vertex and fragment texts of one program, as DrawnUI for Rust's GL renderer makes them (render.rs source +
 * with_slots): every surface drawn with the instanced program, morphs on; skinned meshes and masked materials get their
 * own variants (`DUI_SKINNED`, `DUI_CUT`), so the others never pay for them. No mirror floor here: its clip is compiled
 * out, as DrawnUi.Net does for scenes without one.
 */
export function ProgramTexts(maxJoints: number, skinned: boolean, cut: boolean, sksl?: readonly (string | undefined)[], shadows = 0, lights = false, mirror = false, colored = false, depth = false, moves = false): { Vs: string; Fs: string; Decls: Decl[] } {
  // surfaces with vertex colors: the program for one surface at a time (the instanced one uses all 16 inputs; DrawnUI for Rust 7c872f9)
  const header = `#version 300 es\n${colored ? "" : "#define DUI_INSTANCING\n"}#define DUI_MAX_JOINTS ${maxJoints}\n#define DUI_MORPH\n`;
  const decls: Decl[] = [];
  // DrawnUI for Rust with_slots: the slots' defines, the SkSL prelude, their uniforms declared once, each slot's code
  const slots = (text: string, list: Slot[], define: string, library = "") => {
    const own: Decl[] = [];
    const used = list.filter((s) => sksl?.[s]);
    if (used.length === 0 && !define) return text;
    const code = used.map((s) => SlotCode(s, sksl![s]!, own)).join("") + (library ? SlotCode(undefined, library, own) : "");
    let insert = used.map((s) => `#define DUI_${Slot[s].toUpperCase()}\n`).join("") + define + SkslPrelude;
    insert += GlslDeclarations(own.filter((d, i) => own.findIndex((e) => e.Name === d.Name) === i)) + code;
    for (const d of own) if (!decls.some((e) => e.Name === d.Name)) decls.push(d);
    return text.replace("precision mediump float;", "precision highp float;").replace("//DUI_SLOTS\n", insert);
  };
  const vs = slots(WithInstancePan(MainVs), [Slot.Movement], skinned ? "#define DUI_SKINNED\n" : "").replace("#version 300 es\n", header);
  // the app's lights: the library, its shadow hook reading this surface's shadow maps (DrawnUI for Rust with_slots)
  const library = lights ? LIGHTS_SKSL.replace(LIGHT_SHADOW_SKSL, "float lightShadow(int i, float3 position) { return dui_light_shadow(i, position, normalize(mat3(u_field) * v_nrm)); }") : "";
  const fs = slots(mirror ? MainFs : MainFs.replace("if (u_mirror_fade.x > 0.0)", "if (false)"), [Slot.Color, Slot.Alpha, Slot.Normal, Slot.Glow], (cut ? "#define DUI_CUT\n" : "") + (lights ? "#define DUI_LIGHTS\n" : ""), library)
    // the shadow maps it reads, before the shadow code (DrawnUI for Rust slot_texts)
    .replace("#version 300 es\n", shadows > 0 ? `${header}#define DUI_SHADOWS ${shadows}\n` : header);
  // the surfaces' moves alone, on ANGLE: cut surfaces keep their holes, the compiler drops what comes after (DrawnUi.Net MovesOf)
  if (moves) return { Vs: vs, Fs: fs.replace("layout(location=0) out vec4 o_color;", "vec4 o_color;").replace("layout(location=1) out vec4 o_velocity;", "layout(location=0) out vec4 o_velocity;")
    .replace("if (u_pick == 3) { o_color = vec4(0.0); return; }", "o_color = vec4(0.0); return;"), Decls: decls };
  // into a shadow map on ANGLE: no color declared (Renderer3D.AngleD3d; DrawnUI for Rust without_color)
  return { Vs: vs, Fs: depth ? fs.replace("layout(location=0) out vec4 o_color;", "vec4 o_color;").replace("layout(location=1) out vec4 o_velocity;", "vec4 o_velocity;") : fs, Decls: decls };
}

/** A slot list's cache key (one per array, the arrays are replaced, never changed). */
const slotKeys = new WeakMap<readonly (string | undefined)[], string>();
function SlotKey(slots: readonly (string | undefined)[] | undefined): string {
  if (!slots || !slots.some((s) => s)) return "";
  let k = slotKeys.get(slots);
  if (k === undefined) { k = slots.map((s) => s ?? "").join("\u0001"); slotKeys.set(slots, k); }
  return k;
}

/** A material's slots over the control's, cached per pair. */
const merged = new WeakMap<readonly (string | undefined)[], { Base?: readonly (string | undefined)[]; Slots: (string | undefined)[] }>();
function MergeSlots(base: readonly (string | undefined)[] | undefined, own: readonly (string | undefined)[] | undefined): readonly (string | undefined)[] | undefined {
  if (!own) return base;
  const m = merged.get(own);
  if (m && m.Base === base) return m.Slots;
  const slots = own.map((s, i) => s ?? base?.[i]);
  merged.set(own, { Base: base, Slots: slots });
  return slots;
}

/** Texture units of the slots' images (`uniform shader`): the free fragment units after the surface's own. */
const NO_MOUSE = [0, 0, 0, 0];
const CHILD_UNITS = [1, 2, 3, 4, 5, 6];

const LIGHT: Vec3 = Normalize([0.4, 0.8, 0.6]);

/** One object to draw: its scene, every node's world matrix (16 floats each, the object's place included), the nodes hidden and the materials changed. */
export interface RenderItem {
  Scene: Scene3D; Pose: Float32Array; Hidden: ArrayLike<boolean>; Materials: ArrayLike<MaterialOverride | undefined>; Instances?: InstanceStream3D; Morphs?: MorphWeights;
  /** World to field space, the lights' space (shadows, slot positions); undefined = the world itself. */
  Field?: Mat4;
  /** False: left out of the shadow maps (a blob shadow stands in). */
  Casts?: boolean;
  /** Motion blur: every node's world matrix the frame before (as Pose); undefined = it was not there, no blur. */
  Before?: Float32Array;
  /** iMouse of its slots (fragCoord units): xy where the pointer is while pressed, zw where it went down. */
  Mouse?: [number, number, number, number];
}

/**
 * The copies of an instanced batch for the GPU: INSTANCE_FLOATS per copy (its matrix's 3 rows, its linear color, alpha
 * < 0 = the material's, its foot x), drawn in one call; Revision says when to upload again. Pan moves a field batch.
 */
export interface InstanceStream3D { Rows: Float32Array; Count: number; Revision: number; Pan: [number, number, number]; Spatial?: boolean }
/** Per copy, as DrawnUi.Net and DrawnUI for Rust: matrix rows 12, linear color 4, field 4, before pose 16 (its first value: the foot x). */
export const INSTANCE_FLOATS = 36;

/** How a control draws its objects: the look, and an outline around every shape. */
export interface RenderStyle {
  Look: Look;
  /** Outline width in pixels (0 = none). */
  Outline: number;
  /** Outline color, sRGB RGBA 0..1, premultiplied by the shader. */
  OutlineColor: [number, number, number, number];
  /** Only this item (and, when given, only this node of it) gets the outline (DrawnUI for Rust Style.outline_target). */
  OutlineTarget?: [number, number | undefined];
  /** Samples per pixel asked for (smooth edges); 1 or 0 = none. The renderer uses at most what the GPU offers. */
  Samples: number;
  /** Tone mapping and exposure (three.js toneMapping / toneMappingExposure). */
  Tone?: ToneMapping;
  Exposure?: number;
  Bloom?: Bloom;
  DepthOfField?: DepthOfField;
  /** The app's post passes (SkSL), and what they read: iTime, uniforms, images. */
  PostChain?: PostChain3D;
  ShaderTime?: number;
  ShaderUniforms?: Map<string, number[]>;
  ShaderImages?: Map<string, Image3D>;
  Fog?: Fog;
  /** The app's lights (lights.ts), in field space; none = the look's own key light. */
  Lights?: readonly Light3D[];
  /** Shadow maps of the lights, and the floor showing them (shadows.ts ShadowsOf). */
  Shadows?: Shadows3D;
  /** An environment that is read: it lights from all around, polished parts mirror it, Background draws it behind. */
  Environment?: { Data: EnvData; Look: [number, number, number, number]; Background: boolean };
  /** Ambient occlusion and its radius in world units. */
  AmbientOcclusion?: { Intensity: number; Radius: number };
  /** Motion blur, and the camera of the frame before (undefined = no frame before: no blur this frame). */
  MotionBlur?: MotionBlur;
  Before?: Mat4;
  /** A mirror floor (shadows.ts MirrorOf). */
  Mirror?: Mirror3D;
  /** Light shafts: whether the control has them (their images stay while the sun is not seen), and this frame's sun. */
  LightShafts?: { On: boolean; Sun?: Shafts3D };
  /** Blob shadows: discs on the ground (shadows.ts BlobStrip), the ground's height, ground to world. */
  Blobs?: { Strip: Float32Array; Z: number; GroundToWorld: Mat4 };
  /** SkSL per surface slot (glow, color, normal, movement, alpha), and the slots' virtual size (fragCoord = uv * size). */
  Slots?: readonly (string | undefined)[];
  ShaderSize?: [number, number];
}

/** A control's frame: the texture it draws into with its depth buffer, and the image CanvasKit shows of it. */
/** The shadow floor (DrawnUI for Rust GROUND_VS): field-space corners in. */
const GROUND_VS = `#version 300 es
layout(location=0) in vec3 a_pos;
uniform mat4 u_view_proj;
uniform mat4 u_ground_to_world;
out vec3 v_field;
void main() {
    v_field = a_pos;
    gl_Position = u_view_proj * (u_ground_to_world * vec4(a_pos, 1.0));
}`;

/** Black out as dark as the shadow there (DrawnUI for Rust GROUND_FS). */
const GROUND_FS = `#version 300 es
precision highp float;
in vec3 v_field;
uniform float u_ground;
layout(location=0) out vec4 o_color;
// with a second target: nothing (alpha 0 under its blending), the floor keeps what is under it
layout(location=1) out vec4 o_velocity;
#define DUI_SHADOW_COUNT_UNIFORM
${Shadow}
void main() {
    o_velocity = vec4(0.0);
    float k = 1.0;
    for (int s = 0; s < 2; s++) {
        if (s >= u_shadow_count) break;
        k = min(k, dui_shadow_map(s, v_field, vec3(0.0, 0.0, 1.0)));
    }
    o_color = vec4(0.0, 0.0, 0.0, (1.0 - k) * u_ground);
}`;

/** Blob shadows (DrawnUI for Rust BLOB_VS): each corner places itself on the ground and gives its disc's darkness. */
const BLOB_VS = `#version 300 es
layout(location=0) in vec3 a_pos;
uniform mat4 u_view_proj;
uniform mat4 u_ground_to_world;
uniform float u_blob_z;
out vec2 v_d;
out float v_dark;
void main() {
    float c = floor(a_pos.z);
    v_d = vec2(mod(c, 2.0) * 2.0 - 1.0, step(1.5, c) * 2.0 - 1.0);
    v_dark = fract(a_pos.z) / 0.999;
    gl_Position = u_view_proj * (u_ground_to_world * vec4(a_pos.xy, u_blob_z, 1.0));
}`;

const BLOB_FS = `#version 300 es
precision mediump float;
in vec2 v_d;
in float v_dark;
layout(location=0) out vec4 o_color;
// with a second target: nothing (alpha 0 under its blending), as the shadow floor
layout(location=1) out vec4 o_velocity;
void main() {
    o_velocity = vec4(0.0);
    float k = 1.0 - smoothstep(0.4, 1.0, length(v_d));
    o_color = vec4(0.0, 0.0, 0.0, k * v_dark);
}`;

/** What the shadow maps show (DrawnUI for Rust shadow_key): the lights, each object's scene, places, hidden parts. */
const sceneIds = new WeakMap<object, number>();
let lastSceneId = 0;
const bits = new Uint32Array(1), floatBits = new Float32Array(bits.buffer);
/**
 * Shadow maps in 16-bit depth instead of 24: the browsers of iPhone and iPad, where the phones up to A16 compare a finer
 * map without smoothing (small steps along shadow edges). 16 bits are smooth on all. An iPad asking for desktop sites
 * says MacIntel, with touch points.
 */
const CoarseShadows = typeof navigator !== "undefined"
  && (/iPhone|iPad/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1));

function ShadowKey(s: Shadows3D, items: RenderItem[], count: number): number {
  let h = 2166136261;
  const mix = (v: number) => { h = Math.imul(h ^ v, 16777619) >>> 0; };
  const floats = (a: ArrayLike<number>) => { for (let i = 0; i < a.length; i++) { floatBits[0] = a[i]; mix(bits[0]); } };
  for (const c of s.Casters) floats(c.ViewProj);
  for (let o = 0; o < count; o++) {
    const it = items[o];
    let id = sceneIds.get(it.Scene);
    if (id === undefined) sceneIds.set(it.Scene, (id = ++lastSceneId));
    mix(id);
    floats(it.Pose);
    if (it.Field) floats(it.Field);
    for (let i = 0; i < it.Hidden.length; i++) mix(it.Hidden[i] ? 1 : 0);
    for (let i = 0; i < it.Materials.length; i++) mix(it.Materials[i]?.Hidden ? 1 : 0);
    if (it.Instances) mix(it.Instances.Revision);
    mix(it.Casts === false ? 0 : 1);
    if (it.Morphs) for (const [node, w] of it.Morphs) { mix(node); floats(w); }
  }
  return h;
}

export class RenderTarget {
  /** The renderer its objects belong to; another one (a new canvas, a restored context) means they are gone. */
  Owner?: Renderer3D;
  Frame: WebGLFramebuffer | null = null;
  Color: WebGLTexture | null = null;
  Depth: WebGLRenderbuffer | null = null;
  /** Smooth edges on: the multisampled frame drawn into, resolved into Frame's texture. */
  MsaaFrame: WebGLFramebuffer | null = null;
  MsaaColor: WebGLRenderbuffer | null = null;
  Samples = 1;
  Width = 0;
  Height = 0;
  /** Owns `Color`: deleting it deletes the texture. */
  Image?: Image;
  /** What seen-through surfaces show behind them: a copy of the frame drawn so far, with mipmaps for rough glass. */
  Behind: WebGLTexture | null = null;
  BehindFrame: WebGLFramebuffer | null = null;
  /** The shadow maps (depth textures) and their frames, their side, and what they show (redrawn when it changes). */
  ShadowFrames: WebGLFramebuffer[] = [];
  ShadowDepths: WebGLTexture[] = [];
  ShadowMapSize = 0;
  ShadowKey = -1;
  BehindWidth = 0;
  BehindHeight = 0;
  BehindHalf = false;
  /** With bloom or depth of field: the half-float scene frame and the passes after it. */
  Post?: Post3D;
  /** The objects (by their Pose) it has shown. */
  Shown = new WeakSet<Float32Array>();
}

/**
 * Where the light's highlight is seen from, for the shader: the eye as a point (w = 1) for a perspective camera, else
 * the direction toward the viewer (w = 0, orthographic: SkiaScene3D). The same rule as DrawnUI for Rust.
 */
const eyeInverse = new Float32Array(16);
export function Eye(viewProj: Mat4): [number, number, number, number] {
  const inverse = eyeInverse;
  if (!Invert(inverse, viewProj)) return [0, 0, 1, 0];
  const e = Transform4(inverse, 0, 0, 1, 0);
  if (Math.abs(e[3]) > 1e-6) return [e[0] / e[3], e[1] / e[3], e[2] / e[3], 1];
  const t = Normalize([-e[0], -e[1], -e[2]]);
  return t[0] === 0 && t[1] === 0 && t[2] === 0 ? [0, 0, 1, 0] : [t[0], t[1], t[2], 0];
}

interface GpuModel { Vaos: WebGLVertexArrayObject[][]; Counts: number[][]; Textures: WebGLTexture[]; Buffers: (WebGLBuffer | null)[][][]; Morphs: Map<string, WebGLTexture>; Lods: Map<string, GpuLevels> }

/** A primitive's levels of detail in one index buffer: per level its byte offset and index count. */
interface GpuLevels { Buffer: WebGLBuffer; Offsets: number[]; Counts: number[] }

/** Texture units, as DrawnUI for Rust's GL renderer: the image on 0, then each sampler its own unit (samplers of different types may not share one). */
const TRANSMIT_UNIT = 7, ENV_ROUGH_UNIT = 8, ENV_UNIT = 9, MAP_UNIT = 10, SHADOW_UNIT = 14, JOINT_UNIT = 16, MORPH_UNIT = 17;

/** A batch's own vertex array: its model's buffers plus its copies' buffer. */
interface GpuInstances { Vao: WebGLVertexArrayObject; Buffer: WebGLBuffer; Revision: number; Size: number }

const EMPTY_UNIFORMS = new Map<string, number[]>();

const UNIFORMS = {
  Model: "u_model", ViewProj: "u_view_proj", Joints: "u_joints", Color: "u_color", Textured: "u_textured", Texture: "u_texture", Light: "u_light",
  Look: "u_look", Outline: "u_outline", Viewport: "u_viewport", OutlinePass: "u_outline_pass", OutlineColor: "u_outline_color", Rough: "u_rough",
  Cut: "u_cut", Eye: "u_eye", Instanced: "u_instanced", MorphData: "u_morph_data", MorphCount: "u_morph_count", MorphWeights: "u_morph_weights[0]",
  Maps: "u_maps", NormalMap: "u_normal_map", NormalScale: "u_normal_scale", MrMap: "u_mr_map", Metal: "u_metal", Clearcoat: "u_clearcoat",
  Anisotropy: "u_anisotropy", Transmission: "u_transmission", TransmitMap: "u_transmit_map", TransmitVp: "u_transmit_vp", Emissive: "u_emissive",
  EmissiveMap: "u_emissive_map", OcclusionMap: "u_occlusion_map", OcclusionStrength: "u_occlusion_strength", Pick: "u_pick", ShadowVp: "u_shadow_vp[0]", ShadowLight: "u_shadow_light[0]", ShadowBias: "u_shadow_bias[0]", ShadowSoft: "u_shadow_soft", Tone: "u_tone", Exposure: "u_exposure", Fog: "u_fog", FogColor: "u_fog_color", FogRange: "u_fog_range", Hdr: "u_hdr", Velocity: "u_velocity",
  Before: "u_before", Field: "u_field_one", Env: "u_env", EnvRough: "u_env_rough", Mirror: "u_mirror", MirrorFade: "u_mirror_fade", EnvOn: "u_env_on", EnvSh: "u_env_sh", EnvLook: "u_env_look", Shadow0: "u_shadow0", Shadow1: "u_shadow1", JointRows: "u_joint_rows",
} as const;
type Uniforms = Record<keyof typeof UNIFORMS, WebGLUniformLocation | null>;

/** One program variant: compiled in the GPU process, its uniform places read at its first draw. */
interface Program3D {
  Program: WebGLProgram | null; Vs: WebGLShader | null; Fs: WebGLShader | null; U?: Uniforms;
  /** The uniforms its slots declare, and their places (read with U). */
  Decls: Decl[]; Slotted?: { At: WebGLUniformLocation | null; Decl: Decl }[]; Size?: WebGLUniformLocation | null;
  /** What slots read of each surface: its material's index, iMouse, its own texture's size; ReadsImage: a slot reads iMaterialImage. */
  Index?: WebGLUniformLocation | null; Mouse?: WebGLUniformLocation | null; ImageSize?: WebGLUniformLocation | null; ReadsImage?: boolean;
}

export class Renderer3D {
  private static readonly renderers = new WeakMap<Canvas, Renderer3D>();

  /** The renderer of this canvas's current WebGL context (a restored context gets a new one); undefined without WebGL2. */
  static Of(canvas: Canvas | undefined, start = true): Renderer3D | undefined {
    if (!canvas) return undefined;
    let r = Renderer3D.renderers.get(canvas);
    if (r && r.epoch === canvas.GpuEpoch && !r.gl.isContextLost()) return r;
    if (!start) return undefined;
    const gl = canvas.Element.getContext("webgl2");
    if (!gl || !canvas.Surface) return undefined;
    r = new Renderer3D(gl, canvas, canvas.GpuEpoch);
    Renderer3D.renderers.set(canvas, r);
    return r;
  }

  /** Program variants by skinned, cut and slot texts. */
  private readonly programs = new Map<string, Program3D>();
  /** A program a surface needs is still compiling: its surfaces were left out of this frame, draw again. */
  Waiting = false;
  private maxJoints = 64;
  private started = false;
  private ready = false;
  private u!: Uniforms;
  private current?: Program3D;
  private maxSamples = 1;
  private anisotropy = -1;
  private readonly models = new WeakMap<Scene3D, GpuModel>();
  private readonly images = new WeakMap<Image3D, WebGLTexture>();
  private joints = new Float32Array(64 * 16);
  private readonly identity = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
  // GL state set during one draw, 0 = not set yet
  private stateCull = 0;
  private stateTexture: WebGLTexture | null | undefined = undefined;

  private readonly state: GlState;

  private constructor(readonly gl: WebGL2RenderingContext, private readonly canvas: Canvas, private readonly epoch: number) {
    // a new renderer for a canvas means a new context generation (a restore puts every GL value back to its default)
    this.state = GlState.Of(gl, true);
  }

  private Shader(kind: number, source: string): WebGLShader | null {
    const s = this.gl.createShader(kind);
    if (!s) return null;
    this.gl.shaderSource(s, source);
    this.gl.compileShader(s);
    return s;
  }

  /** Starts compiling and linking one program variant without asking for its status (drawnui-cross 6bn). */
  private StartVariant(skinned: boolean, cut: boolean, slots?: readonly (string | undefined)[], colored = false): Program3D {
    const depth = this.mapping && this.AngleD3d, moves = this.moving, shadows = depth || moves ? 0 : this.shadowCount;
    const key = `${skinned ? 1 : 0}${cut ? 1 : 0}${colored ? "C" : ""}${SlotKey(slots)}${shadows ? `#${shadows}` : ""}${this.lightValues ? "L" : ""}${this.mirroring ? "M" : ""}${depth ? "D" : ""}${moves ? "V" : ""}`;
    let v = this.programs.get(key);
    if (v) return v;
    const gl = this.gl, texts = ProgramTexts(this.maxJoints, skinned, cut, slots, shadows, !!this.lightValues, this.mirroring, colored, depth, moves);
    v = { Vs: this.Shader(gl.VERTEX_SHADER, texts.Vs), Fs: this.Shader(gl.FRAGMENT_SHADER, texts.Fs), Program: gl.createProgram(), Decls: texts.Decls };
    if (v.Program && v.Vs && v.Fs) { gl.attachShader(v.Program, v.Vs); gl.attachShader(v.Program, v.Fs); gl.linkProgram(v.Program); }
    this.programs.set(key, v);
    return v;
  }

  /** The passes' programs, built by the browser while frames go on. */
  private linker!: Linker;
  /** Drawing (or asking for the programs of) the shadow maps. */
  private mapping = false;
  /** Motion blur on ANGLE: the surfaces write their color alone and their moves are drawn by themselves (Moves), being drawn now. */
  private apart = false;
  private moving = false;
  private angleD3d?: boolean;
  /** An object waits for its new look and is drawn in the one it had. */
  private late = false;

  /**
   * The browser draws through ANGLE on Direct3D (Windows). It builds a fragment shader ahead for its first color target
   * only; drawn into two targets, or into a shadow map with none, the shader is built again inside that draw (seconds).
   */
  private get AngleD3d(): boolean {
    if (this.angleD3d === undefined) {
      const gl = this.gl, info = gl.getExtension("WEBGL_debug_renderer_info");
      this.angleD3d = `${info ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER)}`.includes("Direct3D");
    }
    return this.angleD3d;
  }

  /**
   * Asks for every program this frame draws with. An object on screen whose new look is still being built is drawn in the
   * one it had (`Late`), and everything goes on moving. False = something the whole frame needs is still being built: the
   * control keeps its last picture (DrawnUI for Rust keeps, draw_looks).
   */
  private Programs(target: RenderTarget, items: RenderItem[], count: number, style: RenderStyle): boolean {
    if (!this.parallel) return true;
    let all = true;
    this.late = false;
    const soon = (vs: string, fs: string) => { all = this.linker.Soon(vs, fs) && all; };
    if (style.Bloom || style.DepthOfField || style.PostChain || style.AmbientOcclusion || style.LightShafts?.On || style.MotionBlur) all = this.post!.Soon(style.PostChain) && all;
    if (style.Environment && !this.envPrefilter) soon(PostVs, EnvPrefilterFs);
    if (style.Environment?.Background && !this.envBack) soon(PostVs, EnvBackgroundFs);
    if (this.shadowCount > 0 && style.Shadows!.Ground > 0 && !this.ground) soon(GROUND_VS, GROUND_FS);
    if (style.Blobs?.Strip.length && !this.blob) soon(BLOB_VS, BLOB_FS);
    // every surface's: a scene drawn many times with no slots of its own is looked at once
    const built = (skinned: boolean, cut: boolean, slots: readonly (string | undefined)[] | undefined, colored: boolean) => {
      const v = this.StartVariant(skinned, cut, slots, colored);
      return !v.Program || !!v.U || this.gl.getProgramParameter(v.Program, this.parallel!.COMPLETION_STATUS_KHR) === true;
    };
    const plain = new Map<Scene3D, boolean>();
    const shown = target.Owner === this && target.Image ? target.Shown : target.Shown = new WeakSet();
    const has = (item: RenderItem, materials: RenderItem["Materials"]) => {
      const scene = item.Scene;
      let own = false;
      for (let m = 0; m < materials.length && !own; m++) own = !!materials[m]?.Slots || !!materials[m]?.OwnSlots;
      let ready = own ? undefined : plain.get(scene);
      if (ready === undefined) {
        ready = true;
        for (const node of scene.Nodes) {
          if (node.Mesh < 0 || node.Mesh >= scene.Meshes.length) continue;
          const skinned = node.Skin >= 0 && node.Skin < scene.Skins.length;
          for (const p of scene.Meshes[node.Mesh]) {
            const changed = p.Material >= 0 ? materials[p.Material] : undefined;
            const slots = changed?.OwnSlots ? changed.Slots : MergeSlots(style.Slots, changed?.Slots);
            const cut = scene.Materials[p.Material]?.Mask !== undefined, colored = !item.Instances && p.Colors.length > 0;
            ready = built(skinned && p.Skinned, cut, slots, colored) && ready;
            if (this.shadowCount > 0 && this.AngleD3d) {
              this.mapping = true;
              ready = built(skinned && p.Skinned, cut, slots, colored) && ready;
              this.mapping = false;
            }
            if (this.apart && !scene.Materials[p.Material]?.Blend && !slots?.[Slot.Alpha]) {
              this.moving = true;
              ready = built(skinned && p.Skinned, cut, slots, colored) && ready;
              this.moving = false;
            }
          }
        }
        if (!own) plain.set(scene, ready);
      }
      return ready;
    };
    for (let o = 0; o < count; o++) {
      const item = items[o];
      if (has(item, item.Materials)) shown.add(item.Pose);
      else if (shown.has(item.Pose)) {
        const old = Looks.Before(item.Materials);
        if (old && has(item, old)) { item.Materials = old; this.late = true; }
        else all = false;
      }
    }
    if (all) for (let o = 0; o < count; o++) if (shown.has(items[o].Pose)) Looks.Drawn(items[o].Materials);
    return all;
  }

  /** Why slot programs did not compile, one line each; empty = none. */
  readonly ShaderErrors: string[] = [];

  /**
   * Starts compiling and linking the shader programs every model needs (plain and skinned) without asking for their
   * status: the GPU process does the work in parallel and the first draw finds it done (drawnui-cross 6bn). Masked
   * materials compile theirs at their first draw. True when they started just now.
   */
  StartProgram(): boolean {
    if (this.started) return false;
    this.started = true;
    const gl = this.gl;
    // the compile runs in the GPU process; with this extension the page asks whether it is done without waiting
    this.parallel = gl.getExtension("KHR_parallel_shader_compile");
    this.maxJoints = MaxJoints(gl.getParameter(gl.MAX_VERTEX_UNIFORM_VECTORS) as number);
    this.joints = new Float32Array(this.maxJoints * 16);
    this.StartVariant(false, false);
    this.StartVariant(true, false);
    return true;
  }

  private parallel: { COMPLETION_STATUS_KHR: number } | null = null;

  /**
   * The programs are compiled and linked: a 3D view draws its first frame only then, so no frame waits for the GPU's
   * compile (drawnui-cross 6bn). Starts the compile when it has not started. Without KHR_parallel_shader_compile the
   * browser cannot say: true (the first draw then collects it).
   */
  get ProgramReady(): boolean {
    this.StartProgram();
    if (this.ready || !this.parallel) return true;
    const done = (v?: Program3D) => !v?.Program || this.gl.getProgramParameter(v.Program, this.parallel!.COMPLETION_STATUS_KHR) === true;
    return done(this.programs.get("00")) && done(this.programs.get("10"));
  }

  /** Starts the 3D programs on a canvas's context as early as a 3D control is there (they compile while the app loads). */
  static Warm(canvas: Canvas | undefined): void { Renderer3D.Of(canvas)?.StartProgram(); }

  /** Reads the GPU's limits at the first draw. */
  private FinishProgram(): void {
    this.StartProgram();
    this.ready = true;
    this.maxSamples = Math.max(1, this.gl.getParameter(this.gl.MAX_SAMPLES) as number);
  }

  /** The variant `key`, in use, its status read and its fixed uniforms set the first time; undefined when it did not link. */
  private Use(skinned: boolean, cut: boolean, slots?: readonly (string | undefined)[], colored = false): Uniforms | undefined {
    const v = this.StartVariant(skinned, cut, slots, colored), gl = this.gl;
    // slots that did not compile: the surfaces draw plain (DrawnUI for Rust)
    if (!v.Program) return SlotKey(slots) ? this.Use(skinned, cut, undefined, colored) : undefined;
    if (!v.U) {
      // a program still compiling in the GPU process: its surfaces wait, as in DrawnUI for Rust (no frame waits)
      if (this.parallel && gl.getProgramParameter(v.Program, this.parallel.COMPLETION_STATUS_KHR) !== true) {
        this.Waiting = true;
        return undefined;
      }
      if (!gl.getProgramParameter(v.Program, gl.LINK_STATUS)) {
        const why = `${gl.getShaderInfoLog(v.Fs!) || gl.getShaderInfoLog(v.Vs!) || gl.getProgramInfoLog(v.Program) || "did not link"}`.replace(/\0/g, "").trim();
        console.warn(`[SkiaModel3D] the shader program did not link: ${why}`);
        v.Program = null;
        if (!SlotKey(slots)) return undefined;
        this.ShaderErrors.push(why);
        return this.Use(skinned, cut, undefined, colored);
      }
      const u = {} as Uniforms;
      for (const [k, name] of Object.entries(UNIFORMS)) u[k as keyof Uniforms] = gl.getUniformLocation(v.Program, name);
      v.U = u;
      gl.useProgram(v.Program);
      // every sampler on its own unit: samplers of different types on one unit fail the draw
      const units: [WebGLUniformLocation | null, number][] = [[u.Texture, 0], [u.TransmitMap, TRANSMIT_UNIT], [u.EnvRough, ENV_ROUGH_UNIT], [u.Env, ENV_UNIT],
        [u.NormalMap, MAP_UNIT], [u.MrMap, MAP_UNIT + 1], [u.EmissiveMap, MAP_UNIT + 2], [u.OcclusionMap, MAP_UNIT + 3], [u.Shadow0, SHADOW_UNIT],
        [u.Shadow1, SHADOW_UNIT + 1], [u.JointRows, JOINT_UNIT], [u.MorphData, MORPH_UNIT]];
      for (const [at, unit] of units) if (at) gl.uniform1i(at, unit);
      gl.uniform1f(u.Exposure, 1);
      gl.uniformMatrix4fv(u.Before, false, this.identity);
      gl.uniformMatrix4fv(u.Field, false, this.identity);
      if (v.Decls.length) {
        v.Slotted = v.Decls.map((d) => ({ At: gl.getUniformLocation(v.Program!, d.Name), Decl: d }));
        const at = (name: string) => v.Slotted!.find((s) => s.Decl.Name === name)?.At;
        v.Index = at("iMaterialIndex"); v.Mouse = at("iMouse"); v.ImageSize = at("iMaterialImageResolution"); v.ReadsImage = !!at("iMaterialImage");
        v.Size = gl.getUniformLocation(v.Program, "u_shader_size");
      } else if (SlotKey(slots)) v.Size = gl.getUniformLocation(v.Program, "u_shader_size");
      this.current = undefined;
    }
    if (this.current !== v) {
      this.current = v;
      this.u = v.U;
      gl.useProgram(v.Program);
      this.frameSet.delete(v);
    }
    return v.U;
  }

  /** How sharp a texture stays seen at a slant (anisotropic filtering, up to 8); 0 when the GPU has none. Asked once. */
  private Anisotropy(): number {
    if (this.anisotropy >= 0) return this.anisotropy;
    const ext = this.gl.getExtension("EXT_texture_filter_anisotropic");
    this.anisotropy = ext ? Math.min(Math.max(this.gl.getParameter(ext.MAX_TEXTURE_MAX_ANISOTROPY_EXT) as number, 0), 8) : 0;
    return this.anisotropy;
  }

  /** One RGBA image as a mipmapped texture. */
  private Texture(image: Image3D): WebGLTexture {
    const gl = this.gl;
    const t = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, t);
    // pixels as they are (Begin set no flip, no premultiplication, alignment 4)
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, image.Width, image.Height, 0, gl.RGBA, gl.UNSIGNED_BYTE, image.Rgba);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    // text and fine lines on a surface at an angle (a tilted card) stay sharp
    const most = this.Anisotropy();
    if (most > 1) gl.texParameterf(gl.TEXTURE_2D, 0x84fe, most); // TEXTURE_MAX_ANISOTROPY_EXT
    return t;
  }

  /** The texture of an image put on a material, uploaded the first time it is drawn in this context. */
  private ImageTexture(image: Image3D): WebGLTexture {
    let t = this.images.get(image);
    if (!t) { t = this.Texture(image); this.images.set(image, t); this.stateTexture = undefined; }
    return t;
  }

  /** A 1 x 1 texture of a linear color (sRGB, as images are), for iMaterialImage on surfaces without a texture. */
  private ColorTexture(color: ArrayLike<number>): WebGLTexture {
    const rgba = new Uint8Array(4);
    for (let i = 0; i < 4; i++) { const c = Math.min(Math.max(color[i], 0), 1); rgba[i] = Math.round((i < 3 ? c ** (1 / 2.2) : c) * 255); }
    const key = rgba.join();
    let t = this.colorTextures.get(key);
    if (!t) { t = this.Texture({ Width: 1, Height: 1, Rgba: rgba } as Image3D); this.colorTextures.set(key, t); this.stateTexture = undefined; }
    return t;
  }
  private readonly colorTextures = new Map<string, WebGLTexture>();

  private Attribute(index: number, data: Float32Array, size: number): WebGLBuffer | null {
    if (data.length === 0) return null;
    const gl = this.gl;
    const buffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(index);
    gl.vertexAttribPointer(index, size, gl.FLOAT, false, 0, 0);
    return buffer;
  }

  private static readonly AttributeSizes = [3, 3, 2, 4, 4, 3, 4];
  private readonly instances = new WeakMap<InstanceStream3D, GpuInstances>();

  /** A batch's vertex array (its model's first primitive and the copies), its copies uploaded when they changed. */
  private Instances(stream: InstanceStream3D, gpu: GpuModel, mesh: number): GpuInstances {
    const gl = this.gl;
    let g = this.instances.get(stream);
    if (!g) {
      const vao = gl.createVertexArray()!, buffer = gl.createBuffer()!;
      gl.bindVertexArray(vao);
      const buffers = gpu.Buffers[mesh][0];
      for (let a = 0; a < Renderer3D.AttributeSizes.length; a++) {
        if (!buffers[a]) continue;
        gl.bindBuffer(gl.ARRAY_BUFFER, buffers[a]);
        gl.enableVertexAttribArray(a);
        gl.vertexAttribPointer(a, Renderer3D.AttributeSizes[a], gl.FLOAT, false, 0, 0);
      }
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, buffers[7]);
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
      const stride = INSTANCE_FLOATS * 4;
      // rows 7-9, color 10, before 11-14 (vec4s), field 15 (vec3), as main_vs.glsl declares them
      const inputs: [number, number, number][] = [[7, 4, 0], [8, 4, 4], [9, 4, 8], [10, 4, 12], [11, 4, 20], [12, 4, 24], [13, 4, 28], [14, 4, 32], [15, 3, 16]];
      for (const [a, size, at] of inputs) {
        gl.enableVertexAttribArray(a);
        gl.vertexAttribPointer(a, size, gl.FLOAT, false, stride, at * 4);
        gl.vertexAttribDivisor(a, 1);
      }
      gl.bindVertexArray(null);
      g = { Vao: vao, Buffer: buffer, Revision: -1, Size: 0 };
      this.instances.set(stream, g);
    }
    if (g.Revision !== stream.Revision) {
      gl.bindBuffer(gl.ARRAY_BUFFER, g.Buffer);
      const bytes = stream.Count * INSTANCE_FLOATS;
      if (g.Size !== bytes) { gl.bufferData(gl.ARRAY_BUFFER, stream.Rows.subarray(0, bytes), gl.DYNAMIC_DRAW); g.Size = bytes; }
      else gl.bufferSubData(gl.ARRAY_BUFFER, 0, stream.Rows.subarray(0, bytes));
      g.Revision = stream.Revision;
    }
    return g;
  }

  // ponytail: a model whose scene is gone keeps its GL buffers until the context goes; delete them when apps load and
  // drop many different models.
  private Model(scene: Scene3D): GpuModel {
    let model = this.models.get(scene);
    if (model) return model;
    const gl = this.gl;
    model = { Textures: scene.Images.map((i) => this.Texture(i)), Vaos: [], Counts: [], Buffers: [], Morphs: new Map(), Lods: new Map() };
    for (const [key, data] of scene.MorphSurfaces) {
      // rows of 2048 texels, as the shader reads them; the last row padded
      const texels = data.length / 4, width = Math.min(texels, 2048), height = Math.ceil(texels / width);
      let padded = data;
      if (texels !== width * height) { padded = new Float32Array(width * height * 4); padded.set(data); }
      const t = gl.createTexture()!;
      gl.bindTexture(gl.TEXTURE_2D, t);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, width, height, 0, gl.RGBA, gl.FLOAT, padded);
      model.Morphs.set(key, t);
    }
    for (const primitives of scene.Meshes) {
      const vaos: WebGLVertexArrayObject[] = [], counts: number[] = [], buffers: (WebGLBuffer | null)[][] = [];
      for (const p of primitives) {
        const vao = gl.createVertexArray()!;
        gl.bindVertexArray(vao);
        const own = [p.Positions, p.Normals, p.Uvs, p.Joints, p.Weights, p.OutlineDirections(), p.Tangents].map((data, a) => this.Attribute(a, data, Renderer3D.AttributeSizes[a]));
        const index = gl.createBuffer();
        gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, index);
        gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, p.Indices, gl.STATIC_DRAW);
        // vertex colors on input 7 (only the program for one surface reads it); kept after the index buffer
        const colors = this.Attribute(7, p.Colors, 4);
        gl.bindVertexArray(null);
        own.push(index, colors);
        vaos.push(vao); counts.push(p.Indices.length); buffers.push(own);
      }
      model.Vaos.push(vaos); model.Counts.push(counts); model.Buffers.push(buffers);
    }
    this.models.set(scene, model);
    this.stateTexture = undefined;
    StartLevels(scene);
    return model;
  }

  /** Uploads a model ahead of its first draw (warming); GL state is reset after. */
  Upload(scene: Scene3D): void {
    if (this.models.has(scene) || this.gl.isContextLost()) return;
    this.Begin();
    this.Model(scene);
    this.End();
  }

  private EnsureTarget(target: RenderTarget, w: number, h: number, samplesWanted: number, surface: Surface): void {
    const gl = this.gl;
    if (target.Owner !== this) {
      // a new context: the old objects went with it (the old renderer is no longer drawn with)
      target.Image?.delete();
      target.Image = undefined;
      target.Owner = this;
      target.Frame = gl.createFramebuffer();
      target.Depth = gl.createRenderbuffer();
      target.MsaaFrame = target.MsaaColor = null;
      target.Behind = target.BehindFrame = null;
      target.BehindWidth = target.BehindHeight = 0;
      target.Width = target.Height = 0;
      target.Post = undefined;
    }
    const samples = samplesWanted > 1 ? Math.max(1, MsaaSamples(this.maxSamples)) : 1;
    if (target.Width === w && target.Height === h && target.Samples === samples && target.Image) return;
    // the image owns its texture: a new size gets a new texture and a new image
    target.Image?.delete();
    target.Image = undefined;
    target.Color = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, target.Color);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.bindRenderbuffer(gl.RENDERBUFFER, target.Depth);
    gl.bindFramebuffer(gl.FRAMEBUFFER, target.Frame);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, target.Color, 0);
    if (samples > 1) {
      // smooth edges: drawn into a multisampled color and depth, then resolved into the texture
      target.MsaaFrame ??= gl.createFramebuffer();
      target.MsaaColor ??= gl.createRenderbuffer();
      gl.renderbufferStorageMultisample(gl.RENDERBUFFER, samples, gl.DEPTH_COMPONENT24, w, h);
      gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, null);
      gl.bindRenderbuffer(gl.RENDERBUFFER, target.MsaaColor);
      gl.renderbufferStorageMultisample(gl.RENDERBUFFER, samples, gl.RGBA8, w, h);
      gl.bindFramebuffer(gl.FRAMEBUFFER, target.MsaaFrame);
      gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.RENDERBUFFER, target.MsaaColor);
      gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, target.Depth);
    } else {
      if (target.MsaaFrame) {
        // smooth edges turned off: the multisampled buffers go
        gl.deleteFramebuffer(target.MsaaFrame); gl.deleteRenderbuffer(target.MsaaColor);
        target.MsaaFrame = target.MsaaColor = null;
      }
      gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT24, w, h);
      gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, target.Depth);
    }
    target.Width = w; target.Height = h; target.Samples = samples;
    const CK = Super.CK;
    // the texture keeps its identity: one image wraps it until the next resize (drawn flipped: GL rows go bottom up)
    target.Image = surface.makeImageFromTexture(target.Color!, { width: w, height: h, colorType: CK.ColorType.RGBA_8888, alphaType: CK.AlphaType.Premul, colorSpace: CK.ColorSpace.SRGB }) ?? undefined;
  }

  /** Frees a control's texture and buffers (the context current: any time on the web). */
  static Release(target: RenderTarget): void {
    const owner = target.Owner;
    target.Image?.delete(); // its texture too
    target.Image = undefined;
    if (owner && !owner.gl.isContextLost()) {
      const gl = owner.gl;
      gl.deleteFramebuffer(target.Frame); gl.deleteRenderbuffer(target.Depth);
      if (target.MsaaFrame) { gl.deleteFramebuffer(target.MsaaFrame); gl.deleteRenderbuffer(target.MsaaColor); }
      if (target.Behind) { gl.deleteTexture(target.Behind); gl.deleteFramebuffer(target.BehindFrame); }
      for (const f of target.ShadowFrames) gl.deleteFramebuffer(f);
      for (const t of target.ShadowDepths) gl.deleteTexture(t);
      PostPrograms.Free(gl, target.Post);
    }
    target.ShadowFrames = []; target.ShadowDepths = []; target.ShadowMapSize = 0; target.ShadowKey = -1;
    target.Post = undefined;
    target.Behind = target.BehindFrame = null;
    target.BehindWidth = target.BehindHeight = 0;
    target.Owner = undefined;
    target.Frame = target.Depth = target.MsaaFrame = target.MsaaColor = target.Color = null;
    target.Width = target.Height = 0;
  }

  /** CanvasKit forgets the texture bindings it cached (its `_resetContext` resets only those). */
  private Reset(surface: Surface | undefined = this.canvas.Surface): void {
    (surface as unknown as { _resetContext?: () => void } | undefined)?._resetContext?.();
  }

  private saved?: Saved;

  /**
   * Starts a GL session on CanvasKit's context: keeps every piece of state our calls change, since CanvasKit's own state
   * cache would not see them (it re-reads only texture bindings). End puts each back as it was. The values come from
   * the state tracked in JavaScript (GlState), never from getParameter: each of those is a round trip to the GPU process.
   */
  private Begin(): void {
    const gl = this.gl, s = this.state;
    this.saved = {
      active: s.activeTexture, texture: s.texture0, sampler: s.sampler0, drawFb: s.drawFb, readFb: s.readFb, rb: s.rb, viewport: [...s.viewport],
      caps: new Map(s.caps), blend: [...s.blend], equation: [...s.equation], colorMask: [...s.colorMask], depthMask: s.depthMask,
      clearColor: [...s.clearColor], clearDepth: s.clearDepth, depthFunc: s.depthFunc, frontFace: s.frontFace, cullFace: s.cullFace,
      program: s.program, vao: s.vao, arrayBuffer: s.arrayBuffer, align: s.unpackAlignment, flip: s.unpackFlipY, premul: s.unpackPremultiply,
    };
    if (s.activeTexture !== gl.TEXTURE0) gl.activeTexture(gl.TEXTURE0);
    // Skia draws images through sampler objects and leaves one bound on unit 0; a bound sampler overrides the texture's
    // own filtering, so our mipmaps and anisotropy would be ignored (Skia's is nearest): none while we draw
    if (s.sampler0) gl.bindSampler(0, null);
    if (s.unpackFlipY) gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    if (s.unpackPremultiply) gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    if (s.unpackAlignment !== 4) gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
  }

  /** Puts back what Begin kept: only the values the pass changed (the tracked state says which). */
  private End(surface?: Surface): void {
    const gl = this.gl, s = this.state, v = this.saved;
    if (!v) return;
    const same = (a: ArrayLike<unknown>, b: ArrayLike<unknown>) => { for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false; return true; };
    if (s.vao !== v.vao) gl.bindVertexArray(v.vao);
    if (s.arrayBuffer !== v.arrayBuffer) gl.bindBuffer(gl.ARRAY_BUFFER, v.arrayBuffer);
    if (s.program !== v.program) gl.useProgram(v.program);
    if (s.activeTexture !== gl.TEXTURE0) gl.activeTexture(gl.TEXTURE0);
    if (s.texture0 !== v.texture) gl.bindTexture(gl.TEXTURE_2D, v.texture);
    if (s.sampler0 !== v.sampler) gl.bindSampler(0, v.sampler);
    if (v.active !== gl.TEXTURE0) gl.activeTexture(v.active);
    if (s.drawFb !== v.drawFb) gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, v.drawFb);
    if (s.readFb !== v.readFb) gl.bindFramebuffer(gl.READ_FRAMEBUFFER, v.readFb);
    if (s.rb !== v.rb) gl.bindRenderbuffer(gl.RENDERBUFFER, v.rb);
    if (!same(s.viewport, v.viewport)) gl.viewport(v.viewport[0], v.viewport[1], v.viewport[2], v.viewport[3]);
    for (const [cap, on] of v.caps) if (s.caps.get(cap) !== on) { if (on) gl.enable(cap); else gl.disable(cap); }
    if (!same(s.blend, v.blend)) gl.blendFuncSeparate(v.blend[0], v.blend[1], v.blend[2], v.blend[3]);
    if (!same(s.equation, v.equation)) gl.blendEquationSeparate(v.equation[0], v.equation[1]);
    if (!same(s.colorMask, v.colorMask)) gl.colorMask(v.colorMask[0], v.colorMask[1], v.colorMask[2], v.colorMask[3]);
    if (s.depthMask !== v.depthMask) gl.depthMask(v.depthMask);
    if (!same(s.clearColor, v.clearColor)) gl.clearColor(v.clearColor[0], v.clearColor[1], v.clearColor[2], v.clearColor[3]);
    if (s.clearDepth !== v.clearDepth) gl.clearDepth(v.clearDepth);
    if (s.depthFunc !== v.depthFunc) gl.depthFunc(v.depthFunc);
    if (s.frontFace !== v.frontFace) gl.frontFace(v.frontFace);
    if (s.cullFace !== v.cullFace) gl.cullFace(v.cullFace);
    if (s.unpackAlignment !== v.align) gl.pixelStorei(gl.UNPACK_ALIGNMENT, v.align);
    if (s.unpackFlipY !== v.flip) gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, v.flip);
    if (s.unpackPremultiply !== v.premul) gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, v.premul);
    this.saved = undefined;
    this.Reset(surface);
  }

  /**
   * Draws the objects into the control's texture in one pass and returns the image CanvasKit shows of it (undefined when
   * nothing could be drawn). The image's rows are bottom up: draw it flipped.
   */
  Draw(target: RenderTarget, items: RenderItem[], count: number, style: RenderStyle, viewProj: Mat4, w: number, h: number): Image | undefined {
    const surface = this.canvas.Surface;
    if (!surface || w <= 0 || h <= 0 || this.gl.isContextLost()) return undefined;
    const gl = this.gl;
    if (!this.ready) this.FinishProgram();
    this.linker ??= new Linker(gl);
    this.post ??= new PostPrograms(gl, this.linker, this.AngleD3d);
    const shadows = style.Shadows?.Casters.length ? style.Shadows : undefined;
    this.shadowCount = shadows ? Math.min(shadows.Casters.length, 2) : 0;
    this.lightValues = style.Lights?.length ? LightValues(style.Lights, !!style.Environment) : undefined;
    this.Waiting = false;
    this.apart = !!style.MotionBlur && !this.post.NoHalfFloat && this.AngleD3d;
    if (!this.Programs(target, items, count, style)) {
      this.Waiting = true;
      return target.Owner === this ? target.Image : undefined;
    }
    this.Waiting = this.late;
    this.Begin();
    this.EnsureTarget(target, w, h, style.Samples, surface);
    if (!target.Image) { this.End(surface); return undefined; }
    // bloom or depth of field: the scene goes into the half-float frame, the last pass into the control's texture
    const dof = !!style.DepthOfField;
    const ao = !!style.AmbientOcclusion;
    const shafts = !!style.LightShafts?.On;
    const motion = !!style.MotionBlur;
    const post = target.Post = this.post.Ensure(target.Post, !!style.Bloom || dof || !!style.PostChain || ao || shafts || motion, dof, style.PostChain, ao, shafts, motion, w, h, target.Samples);
    this.apart &&= !!post;
    const fb = post ? post.Msaa ?? post.Frame : target.MsaaFrame ?? target.Frame;
    // a new panorama's levels are drawn first: that pass sets its own frame, viewport and state
    const env = style.Environment ? this.EnvTextures(style.Environment.Data) : undefined;

    gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
    gl.viewport(0, 0, w, h);
    gl.disable(gl.SCISSOR_TEST);
    gl.disable(gl.STENCIL_TEST);
    gl.disable(gl.BLEND);
    gl.colorMask(true, true, true, true);
    gl.depthMask(true);
    gl.clearColor(0, 0, 0, 0);
    gl.clearDepth(1);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    if (post?.Second && !post.FromDepth) gl.clearBufferfv(gl.COLOR, 1, [0, 0, 0, 0]);
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LESS);
    gl.frontFace(gl.CCW);
    gl.cullFace(gl.BACK);
    gl.activeTexture(gl.TEXTURE0);
    // joints and weights of a primitive without a skin: no joint moves it; no tangents: w 0 says so
    gl.vertexAttrib4f(3, 0, 0, 0, 0);
    gl.vertexAttrib4f(4, 1, 0, 0, 0);
    gl.vertexAttrib4f(6, 0, 0, 0, 0);
    this.stateCull = 0; this.stateTexture = undefined;
    // shadow samplers read a depth texture in compare mode even when no shadow is cast (DrawnUI for Rust no_shadow):
    // another texture there fails the draw
    this.noShadow ??= this.DepthTexture();
    for (let k = 0; k < 2; k++) {
      gl.activeTexture(gl.TEXTURE0 + SHADOW_UNIT + k);
      gl.bindSampler(SHADOW_UNIT + k, null);
      gl.bindTexture(gl.TEXTURE_2D, this.noShadow);
    }
    gl.activeTexture(gl.TEXTURE0 + ENV_UNIT); gl.bindSampler(ENV_UNIT, null); gl.bindTexture(gl.TEXTURE_2D, env?.[0] ?? null);
    gl.activeTexture(gl.TEXTURE0 + ENV_ROUGH_UNIT); gl.bindSampler(ENV_ROUGH_UNIT, null); gl.bindTexture(gl.TEXTURE_2D, env?.[1] ?? null);
    gl.activeTexture(gl.TEXTURE0);
    this.frame = { ViewProj: viewProj, Camera: viewProj, Eye: Eye(viewProj), Style: style, W: w, H: h, Target: target, Copied: false, Fb: fb!, Post: post, Pick: 0 };
    this.lightValues = style.Lights?.length ? LightValues(style.Lights, !!env) : undefined;
    if (shadows) this.ShadowMaps(target, shadows, items, count, fb!, w, h);
    this.frameSet.clear();
    this.current = undefined;
    this.envOn = !!env;
    if (this.apart) this.Moves(post!, items, count, style, viewProj, fb!);
    // the mirror floor first: the scene mirrored across the floor (its turn flips the triangles' winding), faded, over
    // nothing; the camera above the floor sees it behind everything that stands on the floor (DrawnUI for Rust)
    const mirrorVp = style.Mirror ? MirrorViewProj(style.Mirror, viewProj) : undefined;
    if (mirrorVp) {
      const main = this.frame;
      this.frame = { ...main, ViewProj: mirrorVp, Eye: Eye(mirrorVp) };
      this.mirroring = true;
      gl.frontFace(gl.CW);
      for (let pass = 1; pass < 3; pass++) {
        const blendPass = pass === 2;
        this.pass = { Outline: false, Blend: blendPass };
        for (const v of this.programs.values()) if (v.U && v.Program) this.passSet.delete(v);
        gl.cullFace(gl.BACK);
        if (blendPass) { gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA); gl.depthMask(false); }
        for (let o = 0; o < count; o++) this.DrawItem(items[o], false, blendPass);
      }
      gl.frontFace(gl.CCW);
      gl.disable(gl.BLEND);
      gl.depthMask(true);
      this.mirroring = false;
      this.frame = main;
      this.frameSet.clear(); this.current = undefined;
    }
    if (env && style.Environment!.Background) this.EnvBackground(style.Environment!.Look, viewProj, style, !!post, !!mirrorVp);

    // the outline first (back faces pushed out), then opaque, then blended, each in tree order
    for (let pass = style.Outline > 0 ? 0 : 1; pass < 3; pass++) {
      const outlinePass = pass === 0, blendPass = pass === 2;
      this.pass = { Outline: outlinePass, Blend: blendPass };
      for (const v of this.programs.values()) if (v.U && v.Program) this.passSet.delete(v);
      gl.cullFace(outlinePass ? gl.FRONT : gl.BACK);
      if (blendPass) { gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA); gl.depthMask(false); }
      const target = outlinePass ? style.OutlineTarget : undefined;
      for (let o = 0; o < count; o++) if (!target || target[0] === o) this.DrawItem(items[o], outlinePass, blendPass, target?.[1]);
    }
    // the floor showing the shadows, over what is drawn, under nothing that stands on it
    if (shadows && shadows.Ground > 0) this.Ground(shadows, viewProj);
    if (style.Blobs?.Strip.length) this.Blobs(style.Blobs, viewProj);

    if (post) {
      gl.depthMask(true);
      this.post.Resolve(post);
      const inverse = this.Inverse(viewProj);
      const inputs = { Time: style.ShaderTime ?? 0, Uniforms: style.ShaderUniforms ?? EMPTY_UNIFORMS,
        Image: (name: string) => { const i = style.ShaderImages?.get(name); return i ? this.ImageTexture(i) : null; } };
      this.post.Run(post, style.Bloom, dof ? { Lens: style.DepthOfField!, Inverse: inverse } : undefined, style.PostChain, inputs, inverse, style.Tone ?? ToneMapping.None, style.Exposure ?? 1,
        target.Frame!, !post.Msaa && style.Samples > 1, style.AmbientOcclusion, style.LightShafts?.Sun, style.MotionBlur);
      this.stateTexture = undefined;
      this.current = undefined;
    } else if (target.MsaaFrame) {
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, target.MsaaFrame);
      gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, target.Frame);
      gl.blitFramebuffer(0, 0, w, h, 0, 0, w, h, gl.COLOR_BUFFER_BIT, gl.NEAREST);
    }
    this.End(surface);
    return target.Image;
  }

  /** The second target by itself: the same surfaces at the same places, the nearest one's move and depth (DrawnUi.Net DrawMoves). */
  private Moves(post: Post3D, items: RenderItem[], count: number, style: RenderStyle, viewProj: Mat4, fb: WebGLFramebuffer): void {
    const gl = this.gl, main = this.frame;
    this.moving = true;
    gl.bindFramebuffer(gl.FRAMEBUFFER, post.FromDepth!.Second);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    const draw = (outlined: boolean) => {
      for (let pass = outlined ? 0 : 1; pass < 2; pass++) {
        this.pass = { Outline: pass === 0, Blend: false };
        this.passSet.clear();
        gl.cullFace(pass === 0 ? gl.FRONT : gl.BACK);
        const target = pass === 0 ? style.OutlineTarget : undefined;
        for (let o = 0; o < count; o++) if (!target || target[0] === o) this.DrawItem(items[o], pass === 0, false, target?.[1]);
      }
    };
    const mirrored = style.Mirror ? MirrorViewProj(style.Mirror, viewProj) : undefined;
    if (mirrored) {
      this.frame = { ...main, ViewProj: mirrored, Eye: Eye(mirrored) };
      this.mirroring = true;
      gl.frontFace(gl.CW);
      draw(false);
      gl.frontFace(gl.CCW);
      this.mirroring = false;
      this.frame = main;
      this.frameSet.clear(); this.current = undefined;
    }
    draw(style.Outline > 0);
    this.moving = false;
    this.frameSet.clear(); this.passSet.clear(); this.current = undefined;
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
  }

  private noShadow?: WebGLTexture;

  /** The shadow uniforms of a program (DrawnUI for Rust shadow_uniforms). */
  private ShadowUniforms(vp: WebGLUniformLocation | null, light: WebGLUniformLocation | null, bias: WebGLUniformLocation | null, soft: WebGLUniformLocation | null, s: Shadows3D): void {
    const gl = this.gl, n = Math.min(s.Casters.length, 2);
    const m = new Float32Array(16 * n);
    for (let k = 0; k < n; k++) m.set(s.Casters[k].ViewProj, k * 16);
    gl.uniformMatrix4fv(vp, false, m);
    gl.uniform1iv(light, s.Casters.slice(0, n).map((c) => c.Light));
    gl.uniform1fv(bias, s.Casters.slice(0, n).map((c) => c.Bias));
    gl.uniform1f(soft, s.Soft);
  }

  /**
   * Each casting light's depth map, the objects seen from the light, drawn again only when what it shows changed (the
   * lights, the objects' places, what is hidden); then the maps bound for the surfaces (DrawnUI for Rust, shadows first).
   */
  private ShadowMaps(t: RenderTarget, s: Shadows3D, items: RenderItem[], count: number, fb: WebGLFramebuffer, w: number, h: number): void {
    const gl = this.gl, n = this.shadowCount;
    if (t.ShadowMapSize !== s.Map) {
      for (const f of t.ShadowFrames) gl.deleteFramebuffer(f);
      for (const d of t.ShadowDepths) gl.deleteTexture(d);
      t.ShadowFrames = []; t.ShadowDepths = []; t.ShadowMapSize = s.Map; t.ShadowKey = -1;
    }
    while (t.ShadowFrames.length < n) {
      const depth = this.DepthTexture(s.Map), frame = gl.createFramebuffer()!;
      gl.bindFramebuffer(gl.FRAMEBUFFER, frame);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, depth, 0);
      // depth only: no color to draw into
      gl.drawBuffers([gl.NONE]);
      gl.readBuffer(gl.NONE);
      t.ShadowFrames.push(frame); t.ShadowDepths.push(depth); t.ShadowKey = -1;
    }
    // slots that move vertices or cut surfaces away can change the maps every frame
    const style = this.frame.Style;
    const moving = (l?: readonly (string | undefined)[]) => !!l && (!!l[Slot.Movement] || !!l[Slot.Alpha]);
    let still = !moving(style.Slots);
    for (let o = 0; o < count && still; o++) for (const m of Array.from(items[o].Materials)) if (moving(m?.Slots)) { still = false; break; }
    const key = still ? ShadowKey(s, items, count) : -1;
    if (key < 0 || key !== t.ShadowKey) {
      t.ShadowKey = key;
      const main = this.frame;
      gl.colorMask(false, false, false, false);
      gl.enable(gl.POLYGON_OFFSET_FILL);
      gl.polygonOffset(1.5, 4);
      gl.cullFace(gl.BACK);
      this.pass = { Outline: false, Blend: false };
      this.Waiting = false;
      this.mapping = true;
      for (let k = 0; k < n; k++) {
        gl.bindFramebuffer(gl.FRAMEBUFFER, t.ShadowFrames[k]);
        gl.viewport(0, 0, s.Map, s.Map);
        gl.clear(gl.DEPTH_BUFFER_BIT);
        const vp = s.Casters[k].ViewProj;
        this.frame = { ...main, ViewProj: vp, Eye: Eye(vp), Pick: 3 };
        this.frameSet.clear(); this.passSet.clear(); this.current = undefined;
        for (let o = 0; o < count; o++) if (items[o].Casts !== false) this.DrawItem(items[o], false, false);
      }
      this.mapping = false;
      this.frame = main;
      // a program still compiling drew nothing into the maps: drawn again next frame
      if (this.Waiting) t.ShadowKey = -1;
      this.frameSet.clear(); this.passSet.clear(); this.current = undefined;
      gl.disable(gl.POLYGON_OFFSET_FILL);
      gl.colorMask(true, true, true, true);
      gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
      gl.viewport(0, 0, w, h);
    }
    for (let k = 0; k < n; k++) {
      gl.activeTexture(gl.TEXTURE0 + SHADOW_UNIT + k);
      gl.bindTexture(gl.TEXTURE_2D, t.ShadowDepths[k]);
    }
    gl.activeTexture(gl.TEXTURE0);
  }

  private envOn = false;
  /** Drawing the mirror floor's pass: programs with the floor's fade, no transmission. */
  private mirroring = false;
  /** The lights' uniforms this frame; undefined = no app lights (the programs without the library). */
  private lightValues?: Map<string, number[]>;
  /** The panoramas on this context by their id: levels as mipmaps and the rough bands; null = could not be made. */
  // ponytail: kept for the context's life; free them when an app swaps many panoramas.
  private readonly envs = new Map<number, [WebGLTexture, WebGLTexture] | null>();
  private envPrefilter?: { Program: WebGLProgram | null; U: Record<string, WebGLUniformLocation | null> };
  private envBack?: { Program: WebGLProgram | null; U: Record<string, WebGLUniformLocation | null> };
  private postVao?: WebGLVertexArrayObject;

  /** A program drawing over the whole target (post's full-screen triangle) and its uniforms' places. */
  private ScreenProgram(fsText: string, names: string[], what: string): { Program: WebGLProgram | null; U: Record<string, WebGLUniformLocation | null> } {
    const gl = this.gl;
    this.postVao ??= gl.createVertexArray()!;
    const { Program: p, Fs: fs } = this.linker.Take(PostVs, fsText);
    const ok = !!p && gl.getProgramParameter(p, gl.LINK_STATUS);
    if (!ok) console.warn(`[SkiaModel3D] ${what} did not link: ${p ? gl.getProgramInfoLog(p) : ""} ${fs ? gl.getShaderInfoLog(fs) : ""}`);
    const U: Record<string, WebGLUniformLocation | null> = {};
    if (ok) for (const name of names) U[name] = gl.getUniformLocation(p!, name);
    return { Program: ok ? p : null, U };
  }

  /** A panorama texture with these levels (RGBA16F, around in x, clamped in y): the levels `filled` takes from their pixels, the others left for a draw. */
  private EnvTexture(levels: { W: number; H: number; Px: Float32Array | null }[], filled: (k: number) => boolean): WebGLTexture {
    const gl = this.gl, t = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    levels.forEach((l, k) => gl.texImage2D(gl.TEXTURE_2D, k, gl.RGBA16F, l.W, l.H, 0, gl.RGBA, gl.FLOAT, filled(k) ? l.Px : null));
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, levels.length > 1 ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAX_LEVEL, levels.length - 1);
    gl.bindTexture(gl.TEXTURE_2D, null);
    return t;
  }

  /**
   * A panorama's textures, made the first time: the blurred levels and rough bands drawn on the GPU (env_prefilter_fs, the CPU
   * filter's sums, as DrawnUi.Net does in the browser and three.js' PMREMGenerator); undefined where the GPU cannot draw half floats.
   */
  private EnvTextures(raw: EnvData): [WebGLTexture, WebGLTexture] | undefined {
    if (this.envs.has(raw.Id)) return this.envs.get(raw.Id) ?? undefined;
    const gl = this.gl;
    this.envPrefilter ??= this.ScreenProgram(EnvPrefilterFs, ["u_src", "u_rough", "u_samples", "u_texel", "u_last", "u_size", "u_y0"], "the environment prefilter");
    const pf = this.envPrefilter;
    if (this.post!.NoHalfFloat || !pf.Program) {
      console.warn("[SkiaModel3D] this GPU cannot draw into half-float targets; the environment is off");
      this.envs.set(raw.Id, null);
      return undefined;
    }
    const levels = raw.Levels;
    const src = this.EnvTexture(levels, () => true);
    const mirror = this.EnvTexture(levels, (k) => k === 0 || k > raw.RoughMip);
    const rough = this.EnvTexture([{ W: BAND_W, H: BAND_H * ROUGH_BANDS, Px: null }], () => false);
    const frame = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, frame);
    gl.disable(gl.DEPTH_TEST); gl.disable(gl.SCISSOR_TEST); gl.disable(gl.STENCIL_TEST); gl.disable(gl.BLEND); gl.disable(gl.CULL_FACE);
    gl.colorMask(true, true, true, true);
    gl.useProgram(pf.Program);
    this.current = undefined;
    gl.bindVertexArray(this.postVao!);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindSampler(0, null);
    gl.bindTexture(gl.TEXTURE_2D, src);
    gl.uniform1i(pf.U.u_src, 0);
    gl.uniform1f(pf.U.u_texel, (4 * Math.PI) / (levels[0].W * levels[0].H));
    gl.uniform1f(pf.U.u_last, levels.length - 1);
    let complete = true;
    const draw = (texture: WebGLTexture, level: number, y: number, w: number, h: number, r: number, samples: number) => {
      if (!complete) return;
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, level);
      if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) { complete = false; return; }
      gl.viewport(0, y, w, h);
      gl.uniform1f(pf.U.u_rough, r);
      gl.uniform1i(pf.U.u_samples, samples);
      gl.uniform2f(pf.U.u_size, w, h);
      gl.uniform1f(pf.U.u_y0, y);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    };
    for (let k = 1; k <= raw.RoughMip; k++) draw(mirror, k, 0, levels[k].W, levels[k].H, LevelRough(levels[k].W), LevelSamples(levels[k].W));
    for (let b = 0; b < ROUGH_BANDS; b++) draw(rough, 0, b * BAND_H, BAND_W, BAND_H, BandRough(b), BAND_SAMPLES);
    gl.bindVertexArray(null);
    gl.bindTexture(gl.TEXTURE_2D, null);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.deleteFramebuffer(frame);
    gl.deleteTexture(src);
    gl.enable(gl.DEPTH_TEST);
    if (!complete) {
      console.warn("[SkiaModel3D] this GPU cannot draw into half-float targets; the environment is off");
      gl.deleteTexture(mirror); gl.deleteTexture(rough);
      this.envs.set(raw.Id, null);
      return undefined;
    }
    const made: [WebGLTexture, WebGLTexture] = [mirror, rough];
    this.envs.set(raw.Id, made);
    return made;
  }

  /** The panorama behind the scene: a full-screen pass writing no depth, the scene drawn over it. */
  private EnvBackground(look: [number, number, number, number], viewProj: Mat4, style: RenderStyle, hdr: boolean, underMirror: boolean): void {
    const gl = this.gl;
    this.envBack ??= this.ScreenProgram(EnvBackgroundFs, ["u_env", "u_env_look", "u_inverse", "u_hdr", "u_tone", "u_exposure"], "the environment background");
    const g = this.envBack;
    if (!g.Program) return;
    gl.useProgram(g.Program);
    this.current = undefined;
    gl.bindVertexArray(this.postVao!);
    gl.disable(gl.DEPTH_TEST);
    gl.depthMask(false);
    gl.uniform1i(g.U.u_env, ENV_UNIT);
    gl.uniform4fv(g.U.u_env_look, look);
    const inverse = new Float32Array(16); Invert(inverse, viewProj);
    gl.uniformMatrix4fv(g.U.u_inverse, false, inverse);
    gl.uniform1i(g.U.u_hdr, hdr ? 1 : 0);
    gl.uniform1i(g.U.u_tone, style.Tone ?? ToneMapping.None);
    gl.uniform1f(g.U.u_exposure, style.Exposure ?? 1);
    // under the reflection: only what it leaves uncovered
    if (underMirror) { gl.enable(gl.BLEND); gl.blendFunc(gl.ONE_MINUS_DST_ALPHA, gl.ONE); }
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.disable(gl.BLEND);
    gl.bindVertexArray(null);
    gl.enable(gl.DEPTH_TEST);
    gl.depthMask(true);
  }

  private blob?: { Program: WebGLProgram | null; Vao: WebGLVertexArrayObject; Vbo: WebGLBuffer; U: Record<string, WebGLUniformLocation | null> };

  /** Blob shadows, as the floor: over what is drawn, under nothing that stands on them (DrawnUI for Rust BLOB_VS / BLOB_FS). */
  private Blobs(b: { Strip: Float32Array; Z: number; GroundToWorld: Mat4 }, viewProj: Mat4): void {
    const gl = this.gl;
    this.blob ??= this.FloorProgram(BLOB_VS, BLOB_FS, ["u_view_proj", "u_ground_to_world", "u_blob_z"]);
    const g = this.blob;
    if (!g.Program) return;
    gl.useProgram(g.Program);
    this.current = undefined;
    gl.uniformMatrix4fv(g.U["u_view_proj"], false, viewProj);
    gl.uniformMatrix4fv(g.U["u_ground_to_world"], false, b.GroundToWorld);
    gl.uniform1f(g.U["u_blob_z"], b.Z);
    this.DrawFloor(g, b.Strip, gl.TRIANGLE_STRIP, b.Strip.length / 3);
  }

  /** A floor program (shadow floor, blobs): position at attribute 0, its uniforms' places. */
  private FloorProgram(vsText: string, fsText: string, names: string[]): { Program: WebGLProgram | null; Vao: WebGLVertexArrayObject; Vbo: WebGLBuffer; U: Record<string, WebGLUniformLocation | null> } {
    const gl = this.gl;
    const { Program: p, Fs: fs } = this.linker.Take(vsText, fsText);
    const ok = !!p && gl.getProgramParameter(p, gl.LINK_STATUS);
    if (!ok) console.warn(`[SkiaModel3D] a shadow floor did not link: ${p ? gl.getProgramInfoLog(p) : ""} ${fs ? gl.getShaderInfoLog(fs) : ""}`);
    const vao = gl.createVertexArray()!, vbo = gl.createBuffer()!;
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 0, 0);
    gl.bindVertexArray(null);
    const U: Record<string, WebGLUniformLocation | null> = {};
    if (ok) for (const name of names) U[name] = gl.getUniformLocation(p!, name);
    return { Program: ok ? p : null, Vao: vao, Vbo: vbo, U };
  }

  /** Draws a floor's vertices blended over the frame, without writing depth. */
  private DrawFloor(g: { Vao: WebGLVertexArrayObject; Vbo: WebGLBuffer }, data: Float32Array, mode: number, count: number): void {
    const gl = this.gl;
    gl.bindVertexArray(g.Vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, g.Vbo);
    gl.bufferData(gl.ARRAY_BUFFER, data, gl.DYNAMIC_DRAW);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.depthMask(false);
    gl.disable(gl.CULL_FACE);
    gl.drawArrays(mode, 0, count);
    gl.depthMask(true);
    gl.disable(gl.BLEND);
    this.stateCull = 0;
  }

  private ground?: { Program: WebGLProgram | null; Vao: WebGLVertexArrayObject; Vbo: WebGLBuffer; U: Record<string, WebGLUniformLocation | null> };

  /** The floor under the objects that shows only their shadows (DrawnUI for Rust GROUND_VS / GROUND_FS). */
  private Ground(s: Shadows3D, viewProj: Mat4): void {
    const gl = this.gl;
    this.ground ??= this.FloorProgram(GROUND_VS, GROUND_FS, ["u_view_proj", "u_ground_to_world", "u_ground", "u_shadow_count", "u_shadow_vp[0]", "u_shadow_light[0]", "u_shadow_bias[0]", "u_shadow_soft", "u_shadow0", "u_shadow1"]);
    const g = this.ground;
    if (!g.Program) return;
    gl.useProgram(g.Program);
    this.current = undefined;
    gl.uniformMatrix4fv(g.U["u_view_proj"], false, viewProj);
    gl.uniformMatrix4fv(g.U["u_ground_to_world"], false, s.GroundToWorld);
    gl.uniform1f(g.U["u_ground"], s.Ground);
    gl.uniform1i(g.U["u_shadow_count"], this.shadowCount);
    gl.uniform1i(g.U["u_shadow0"], SHADOW_UNIT);
    gl.uniform1i(g.U["u_shadow1"], SHADOW_UNIT + 1);
    this.ShadowUniforms(g.U["u_shadow_vp[0]"], g.U["u_shadow_light[0]"], g.U["u_shadow_bias[0]"], g.U["u_shadow_soft"], s);
    this.DrawFloor(g, s.GroundQuad, gl.TRIANGLE_FAN, 4);
  }

  /** A 1 x 1 depth texture in compare mode, for shadow samplers with no shadow to read. */
  private DepthTexture(size = 1): WebGLTexture {
    const gl = this.gl, t = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texImage2D(gl.TEXTURE_2D, 0, CoarseShadows ? gl.DEPTH_COMPONENT16 : gl.DEPTH_COMPONENT24, size, size, 0, gl.DEPTH_COMPONENT, gl.UNSIGNED_INT, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_COMPARE_MODE, gl.COMPARE_REF_TO_TEXTURE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_COMPARE_FUNC, gl.LEQUAL);
    this.stateTexture = undefined;
    return t;
  }

  private frame!: { ViewProj: Mat4; /** The frame's camera in every pass (levels of detail are measured with it). */ Camera: Mat4; Eye: [number, number, number, number]; Style: RenderStyle; W: number; H: number; Target: RenderTarget; Copied: boolean; Fb: WebGLFramebuffer; Post?: Post3D; Pick: number };
  /** How many shadow maps this frame's surfaces read: part of the program (DUI_SHADOWS). */
  private shadowCount = 0;
  private post?: PostPrograms;
  private readonly inverse = new Float32Array(16);
  private Inverse(m: Mat4): Mat4 { Invert(this.inverse, m); return this.inverse; }
  private pass = { Outline: false, Blend: false };
  /** Programs whose frame uniforms (camera, look) and pass uniforms are set. */
  private readonly frameSet = new Set<Program3D>();
  private readonly passSet = new Set<Program3D>();

  /** The program for this surface, with this frame's and this pass's uniforms set the first time it is used in them. */
  private Program(skinned: boolean, cut: boolean, slots?: readonly (string | undefined)[], colored = false): Uniforms | undefined {
    const u = this.Use(skinned, cut, slots, colored);
    if (!u) return undefined;
    const gl = this.gl, v = this.current!, f = this.frame;
    if (!this.frameSet.has(v)) {
      this.frameSet.add(v);
      gl.uniformMatrix4fv(u.ViewProj, false, f.ViewProj);
      gl.uniformMatrix4fv(u.TransmitVp, false, f.ViewProj);
      gl.uniform3fv(u.Light, LIGHT);
      gl.uniform4fv(u.Eye, f.Eye);
      gl.uniform1i(u.Look, f.Style.Look);
      gl.uniform2f(u.Viewport, f.W, f.H);
      gl.uniform4fv(u.OutlineColor, f.Style.OutlineColor);
      // fog color linear, as DrawnUI for Rust (sRGB ^ 2.2)
      const fog = f.Style.Fog;
      gl.uniform1i(u.Fog, fog?.Kind ?? 0);
      if (fog?.Kind) {
        const c = ColorSrgb(fog.Color);
        gl.uniform3f(u.FogColor, c[0] ** 2.2, c[1] ** 2.2, c[2] ** 2.2);
        gl.uniform2f(u.FogRange, fog.Kind === FogKind.Linear ? fog.Near ?? 0 : fog.Density ?? 0, fog.Kind === FogKind.Linear ? fog.Far ?? 0 : 0);
      }
      gl.uniform1i(u.Instanced, 0);
      gl.uniform1i(u.MorphCount, 0);
      // 3 = a shadow map: depth only (DrawnUI for Rust pick 3)
      gl.uniform1i(u.Pick, f.Pick);
      const shadows = f.Style.Shadows;
      if (shadows && this.shadowCount > 0) this.ShadowUniforms(u.ShadowVp, u.ShadowLight, u.ShadowBias, u.ShadowSoft, shadows);
      gl.uniform1i(u.Hdr, f.Post ? 1 : 0);
      gl.uniform1i(u.Tone, f.Style.Tone ?? ToneMapping.None);
      gl.uniform1f(u.Exposure, f.Style.Exposure ?? 1);
      gl.uniform1i(u.EnvOn, this.envOn ? 1 : 0);
      if (this.envOn) { gl.uniform4fv(u.EnvSh, f.Style.Environment!.Data.Sh); gl.uniform4fv(u.EnvLook, f.Style.Environment!.Look); }
      if (v.Size || v.Slotted?.length) this.SlotInputs(v);
      if (this.mirroring) { const m = f.Style.Mirror!; gl.uniform4fv(u.Mirror, m.Plane); gl.uniform2fv(u.MirrorFade, m.Fade); }
    }
    if (!this.passSet.has(v)) {
      this.passSet.add(v);
      gl.uniform1i(u.OutlinePass, this.pass.Outline ? 1 : 0);
      gl.uniform1f(u.Outline, this.pass.Outline ? f.Style.Outline : 0);
      // the depth for the depth of field, written by surfaces that are not blended (DEPTH_OUT)
      gl.uniform1i(u.Velocity, this.pass.Blend ? 0 : this.SecondOut());
    }
    return u;
  }

  /** What opaque surfaces write into the second target: 1 the move since the frame before, 2 the depth, 3 both. */
  private SecondOut(): number {
    const p = this.frame.Post;
    return !p?.Second || (p.FromDepth && !this.moving) ? 0 : p.Motion ? (p.Ba ? 3 : 1) : 2;
  }

  /** Where a node drawn with `model` was the frame before (the camera then, its matrix then; a new one: where it is now). */
  private BeforeOf(u: Uniforms, item: RenderItem, i: number, skinned: boolean, model: Float32Array): void {
    const f = this.frame;
    if (!f.Post?.Motion) return;
    const m = f.Style.Mirror, b = f.Style.Before;
    const camera = !b ? f.ViewProj : this.mirroring && m ? Mul(this.cameraBefore, b, m.Matrix) : b;
    let before: Float32Array;
    if (skinned) before = camera;
    else if (item.Before && item.Before.length >= i * 16 + 16) { this.nodeBefore.set(item.Before.subarray(i * 16, i * 16 + 16)); before = Mul(this.beforeMat, camera, this.nodeBefore); }
    else before = Mul(this.beforeMat, f.ViewProj, model);
    this.gl.uniformMatrix4fv(u.Before, false, before);
  }
  private readonly cameraBefore = new Float32Array(16);
  private readonly nodeNow = new Float32Array(16);
  private readonly nodeBefore = new Float32Array(16);
  private readonly beforeMat = new Float32Array(16);

  /** Copies the frame drawn so far into the texture seen-through surfaces read (DrawnUI for Rust copy_behind), its mipmaps made. */
  private CopyBehind(): void {
    const gl = this.gl, f = this.frame, t = f.Target;
    if (f.Copied) return;
    f.Copied = true;
    gl.activeTexture(gl.TEXTURE0 + TRANSMIT_UNIT);
    gl.bindSampler(TRANSMIT_UNIT, null);
    if (!t.Behind) { t.Behind = gl.createTexture(); t.BehindFrame = gl.createFramebuffer(); }
    gl.bindTexture(gl.TEXTURE_2D, t.Behind);
    const half = !!f.Post;
    if (t.BehindWidth !== f.W || t.BehindHeight !== f.H || t.BehindHalf !== half) {
      if (half) gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, f.W, f.H, 0, gl.RGBA, gl.HALF_FLOAT, null);
      else gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, f.W, f.H, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      t.BehindHalf = half;
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, t.BehindFrame);
      gl.framebufferTexture2D(gl.DRAW_FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t.Behind, 0);
      t.BehindWidth = f.W; t.BehindHeight = f.H;
    }
    const frame = f.Fb;
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, frame);
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, t.BehindFrame);
    gl.blitFramebuffer(0, 0, f.W, f.H, 0, 0, f.W, f.H, gl.COLOR_BUFFER_BIT, gl.NEAREST);
    gl.bindFramebuffer(gl.FRAMEBUFFER, frame);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.activeTexture(gl.TEXTURE0);
  }

  /** What the slots read: their size, iTime, iResolution, the app's uniforms and images (DrawnUI for Rust slot_inputs). */
  private SlotInputs(v: Program3D): void {
    const gl = this.gl, style = this.frame.Style, [w, h] = style.ShaderSize ?? [512, 512];
    if (v.Size) gl.uniform2f(v.Size, w, h);
    let unit = 0;
    for (const { At: at, Decl: d } of v.Slotted ?? []) {
      if (!at) continue;
      switch (d.Name) {
        case "iTime": gl.uniform1f(at, style.ShaderTime ?? 0); continue;
        case "iResolution": gl.uniform2f(at, w, h); continue;
        case "iImageResolution": {
          const i = style.ShaderImages?.get("iImage1");
          gl.uniform2f(at, i ? i.Width : w, i ? i.Height : h);
          continue;
        }
        case "iOffset": gl.uniform2f(at, 0, 0); continue;
        // the surface's own texture: it sits on unit 0
        case "iMaterialImage": gl.uniform1i(at, 0); continue;
      }
      if (d.Ty === "shader") {
        const image = style.ShaderImages?.get(d.Name);
        if (unit >= CHILD_UNITS.length) continue;
        const u = CHILD_UNITS[unit++];
        gl.activeTexture(gl.TEXTURE0 + u);
        gl.bindSampler(u, null);
        gl.bindTexture(gl.TEXTURE_2D, image ? this.ImageTexture(image) : null);
        gl.activeTexture(gl.TEXTURE0);
        this.stateTexture = undefined;
        gl.uniform1i(at, u);
        continue;
      }
      const kind = Kind(d.Ty), values = this.lightValues?.get(d.Name) ?? style.ShaderUniforms?.get(d.Name);
      if (!kind || !values) continue;
      const [n, ints] = kind, per = n < 0 ? n * n : n;
      const count = Math.min(Math.floor(values.length / per), Number(d.Array.replace(/[[\]]/g, "")) || 1);
      if (count === 0) continue;
      const data = values.slice(0, count * per);
      if (ints) [gl.uniform1iv, gl.uniform2iv, gl.uniform3iv, gl.uniform4iv][n - 1].call(gl, at, new Int32Array(data));
      else if (n > 0) [gl.uniform1fv, gl.uniform2fv, gl.uniform3fv, gl.uniform4fv][n - 1].call(gl, at, new Float32Array(data));
      else [gl.uniformMatrix2fv, gl.uniformMatrix3fv, gl.uniformMatrix4fv][-n - 2].call(gl, at, false, new Float32Array(data));
    }
  }

  /** A material's values and maps (DrawnUI for Rust render.rs, the draw loop's material part). */
  private Material(u: Uniforms, gpu: GpuModel, item: RenderItem, index: number, material: Material3D | undefined, changed: MaterialOverride | undefined, outlinePass: boolean, blendPass: boolean): void {
    const gl = this.gl, v = this.current!;
    const color = changed?.Color ?? material?.Color ?? [0.8, 0.8, 0.8, 1];
    // an image put on the material from code, else the file's own
    const texture = changed?.Image ? this.ImageTexture(changed.Image)
      : material && material.Texture >= 0 && material.Texture < gpu.Textures.length ? gpu.Textures[material.Texture] : null;
    // GL state set only when it changes: a crowd of one model repeats the same state per object
    const cull = !((material?.DoubleSided ?? false) && !outlinePass);
    if (this.stateCull !== (cull ? 1 : 2)) { if (cull) gl.enable(gl.CULL_FACE); else gl.disable(gl.CULL_FACE); this.stateCull = cull ? 1 : 2; }
    gl.uniform4f(u.Color, color[0], color[1], color[2], color[3]);
    gl.uniform1f(u.Rough, changed?.Roughness ?? material?.Roughness ?? 1);
    gl.uniform1f(u.Cut, material?.Mask ?? 0);
    const maps = material?.Maps;
    const map = (unit: number, image: number | undefined): number => {
      const t = image !== undefined && image < gpu.Textures.length ? gpu.Textures[image] : undefined;
      if (!t) return 0;
      gl.activeTexture(gl.TEXTURE0 + MAP_UNIT + unit);
      gl.bindSampler(MAP_UNIT + unit, null);
      gl.bindTexture(gl.TEXTURE_2D, t);
      gl.activeTexture(gl.TEXTURE0);
      return 1 << unit;
    };
    const on = maps ? map(0, maps.Normal?.[0]) | map(1, maps.MetalRough) | map(2, maps.EmissiveMap) | map(3, maps.Occlusion?.[0]) : 0;
    gl.uniform1i(u.Maps, on | (material?.Unlit ? 16 : 0));
    gl.uniform1f(u.NormalScale, maps?.Normal?.[1] ?? 1);
    gl.uniform1f(u.Metal, maps?.Metallic ?? 0);
    gl.uniform3fv(u.Emissive, maps?.Emissive ?? ZERO3);
    gl.uniform1f(u.OcclusionStrength, maps?.Occlusion?.[1] ?? 1);
    const coat = changed?.Clearcoat ?? maps?.Clearcoat ?? ZERO2;
    gl.uniform2f(u.Clearcoat, coat[0], coat[1]);
    const aniso = changed?.Anisotropy ?? maps?.Anisotropy ?? ZERO2;
    gl.uniform3f(u.Anisotropy, aniso[0], Math.cos(aniso[1]), Math.sin(aniso[1]));
    const trans = changed?.Transmission ?? maps?.Transmission ?? GLASS_NONE;
    // only blended surfaces are seen through (drawn over what is behind them)
    const amount = blendPass && !outlinePass && !this.mirroring ? trans[0] : 0;
    if (amount > 0) this.CopyBehind();
    gl.uniform3f(u.Transmission, amount, trans[1], trans[2]);
    gl.uniform1i(u.Textured, texture ? 1 : 0);
    // iMaterialImage reads unit 0 too: the material's own texture, else its color
    const own = texture ?? (v.ReadsImage ? this.ColorTexture(color) : null);
    if (this.stateTexture !== own) { gl.bindTexture(gl.TEXTURE_2D, own); this.stateTexture = own; }
    if (v.ImageSize) {
      const image = changed?.Image ?? (material && material.Texture >= 0 ? item.Scene.Images[material.Texture] : undefined);
      gl.uniform2f(v.ImageSize, image?.Width ?? 1, image?.Height ?? 1);
    }
    if (v.Index) gl.uniform1i(v.Index, index);
    if (v.Mouse) gl.uniform4fv(v.Mouse, item.Mouse ?? NO_MOUSE);
  }

  /** Per drawn item, the level each of its surfaces drew last (node * 1024 + primitive). */
  private readonly held = new WeakMap<RenderItem, Map<number, number>>();

  /** The level of detail a surface draws (0 = in full); its levels uploaded the first time one is drawn. */
  private LevelOf(item: RenderItem, node: number, p: Primitive3D, k: number, gpu: GpuModel, mesh: number, shadow: boolean): number {
    if (!p.Levels?.length) return 0;
    let held = this.held.get(item);
    if (!held) this.held.set(item, (held = new Map()));
    const level = LevelOf(p, item.Pose, node, this.frame.Camera, this.frame.W, this.frame.H, shadow, held, node * 1024 + k);
    if (level === 0) return 0;
    const key = `${mesh}:${k}`;
    if (!gpu.Lods.has(key)) {
      const gl = this.gl, offsets: number[] = [], counts: number[] = [];
      const all = new Uint32Array(p.Levels.reduce((n, l) => n + l.Indices.length, 0));
      let at = 0;
      for (const l of p.Levels) { offsets.push(at * 4); counts.push(l.Indices.length); all.set(l.Indices, at); at += l.Indices.length; }
      // outside any vertex array: an index buffer bound while one is bound would become its indices
      gl.bindVertexArray(null);
      const buffer = gl.createBuffer()!;
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, buffer);
      gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, all, gl.STATIC_DRAW);
      gpu.Lods.set(key, { Buffer: buffer, Offsets: offsets, Counts: counts });
    }
    return level;
  }

  private DrawItem(item: RenderItem, outlinePass: boolean, blendPass: boolean, onlyNode?: number): void {
    const gl = this.gl;
    const scene = item.Scene, gpu = this.Model(scene), nodes = scene.Nodes;
    if (item.Instances) { if (onlyNode === undefined || onlyNode === 0) this.DrawInstances(item, item.Instances, gpu, outlinePass, blendPass); return; }
    for (let i = 0; i < nodes.length; i++) {
      const node = nodes[i];
      if (node.Mesh < 0 || node.Mesh >= gpu.Vaos.length || item.Hidden[i] || (onlyNode !== undefined && onlyNode !== i)) continue;
      const skinned = node.Skin >= 0 && node.Skin < scene.Skins.length;
      const primitives = scene.Meshes[node.Mesh], vaos = gpu.Vaos[node.Mesh], counts = gpu.Counts[node.Mesh];
      let joints = -1;
      for (let k = 0; k < primitives.length; k++) {
        const p = primitives[k];
        const mi = p.Material;
        const material = mi >= 0 && mi < scene.Materials.length ? scene.Materials[mi] : undefined;
        const changed = mi >= 0 ? item.Materials[mi] : undefined;
        const slots = (changed?.OwnSlots ? changed.Slots : MergeSlots(this.frame.Style.Slots, changed?.Slots));
        // an alpha slot blends its surfaces
        if (changed?.Hidden || ((material?.Blend ?? false) || !!slots?.[Slot.Alpha]) !== blendPass) continue;
        const skin = skinned && p.Skinned;
        const u = this.Program(skin, material?.Mask !== undefined, slots, p.Colors.length > 0);
        if (!u) continue;
        // a skinned mesh is placed by its joints only (glTF ignores its node's transform); the object's place is in the
        // joints' world matrices
        if (skinned && joints < 0) {
          joints = scene.JointMatrices(node.Skin, item.Pose, this.joints);
          if (joints < scene.Skins[node.Skin].Joints.length) scene.NoteJointCap(node.Skin, joints);
        }
        gl.uniformMatrix4fv(u.Field, false, item.Field ?? this.identity);
        if (skin) gl.uniformMatrix4fv(u.Joints, false, this.joints, 0, joints * 16);
        if (skinned) gl.uniformMatrix4fv(u.Model, false, this.identity);
        else gl.uniformMatrix4fv(u.Model, false, item.Pose, i * 16, 16);
        if (!skinned) this.nodeNow.set(item.Pose.subarray(i * 16, i * 16 + 16));
        this.BeforeOf(u, item, i, skinned, skinned ? this.identity : this.nodeNow);
        this.Material(u, gpu, item, mi, material, changed, outlinePass, blendPass);
        const morph = item.Morphs?.get(i), morphTexture = morph ? gpu.Morphs.get(`${node.Mesh}:${k}`) : undefined;
        if (morph && morphTexture) {
          gl.activeTexture(gl.TEXTURE0 + MORPH_UNIT);
          // a sampler Skia left on the unit would make the float texture incomplete (CanvasKit resets its bindings after)
          gl.bindSampler(MORPH_UNIT, null);
          gl.bindTexture(gl.TEXTURE_2D, morphTexture);
          gl.activeTexture(gl.TEXTURE0);
          gl.uniform1i(u.MorphCount, morph.length);
          gl.uniform1fv(u.MorphWeights, morph);
        }
        // far from the camera a simpler version of the surface (lod.ts); a shadow map one simpler still
        const pick = this.frame.Pick, level = skin || morph || (pick !== 0 && pick !== 3) ? 0 : this.LevelOf(item, i, p, k, gpu, node.Mesh, pick === 3);
        gl.bindVertexArray(vaos[k]);
        if (level > 0) {
          const lod = gpu.Lods.get(`${node.Mesh}:${k}`)!;
          gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, lod.Buffer);
          gl.drawElements(gl.TRIANGLES, lod.Counts[level - 1], gl.UNSIGNED_INT, lod.Offsets[level - 1]);
          // the vertex array keeps its own indices for the full surface
          gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gpu.Buffers[node.Mesh][k][7]);
        } else gl.drawElements(gl.TRIANGLES, counts[k], gl.UNSIGNED_INT, 0);
        if (morph && morphTexture) gl.uniform1i(u.MorphCount, 0);
      }
    }
  }

  /** The unused draw model of an explicit batch: its pan (offset, wrap left, wrap width) and whether it is in world space (DrawnUi.Net InstancedMesh3D.Parameters). */
  private readonly batchModel = new Float32Array(16);

  /**
   * Motion blur for a batch: its copies' before poses filled for this frame's camera then and uploaded again when that
   * camera or the copies changed. ponytail: copies moved by a new revision count as still (Rust keeps each copy's old
   * matrix); keep the old rows per batch if moving batches need blur.
   */
  private InstancesBefore(stream: InstanceStream3D, g: { Buffer: WebGLBuffer; BeforeKey?: string }): void {
    const f = this.frame, camera = f.Style.Before ?? f.ViewProj;
    const m = f.Style.Mirror, cam = this.mirroring && m && f.Style.Before ? Mul(this.cameraBefore, f.Style.Before, m.Matrix) : camera;
    const key = `${stream.Revision}|${Array.prototype.join.call(cam)}`;
    if (g.BeforeKey === key) return;
    g.BeforeKey = key;
    CopiesBefore(stream.Rows, stream.Count, cam, this.nodeBefore, this.beforeMat);
    const gl = this.gl;
    gl.bindBuffer(gl.ARRAY_BUFFER, g.Buffer);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, stream.Rows.subarray(0, stream.Count * INSTANCE_FLOATS));
  }

  /** Every copy of a batch (one rigid node, one opaque primitive) in one instanced draw. */
  private DrawInstances(item: RenderItem, stream: InstanceStream3D, gpu: GpuModel, outlinePass: boolean, blendPass: boolean): void {
    const gl = this.gl, scene = item.Scene, node = scene.Nodes[0];
    if (blendPass || stream.Count === 0 || node.Mesh < 0 || item.Hidden[0]) return;
    const p = scene.Meshes[node.Mesh][0], mi = p.Material;
    const material = mi >= 0 && mi < scene.Materials.length ? scene.Materials[mi] : undefined;
    const changed = mi >= 0 ? item.Materials[mi] : undefined;
    if (changed?.Hidden) return;
    const slots = (changed?.OwnSlots ? changed.Slots : MergeSlots(this.frame.Style.Slots, changed?.Slots));
    if (slots?.[Slot.Alpha]) return;
    const u = this.Program(false, material?.Mask !== undefined, slots);
    if (u) gl.uniformMatrix4fv(u.Field, false, item.Field ?? this.identity);
    if (!u) return;
    const g = this.Instances(stream, gpu, node.Mesh);
    const m = this.batchModel;
    m.fill(0);
    m[0] = stream.Spatial ? 1 : 0;
    m[12] = stream.Pan[0]; m[13] = stream.Pan[1]; m[14] = stream.Pan[2];
    gl.uniformMatrix4fv(u.Model, false, m);
    this.Material(u, gpu, item, mi, material, changed, outlinePass, blendPass);
    gl.uniform1i(u.Instanced, 1);
    gl.bindVertexArray(g.Vao);
    if (this.frame.Post?.Motion) this.InstancesBefore(stream, g);
    gl.drawElementsInstanced(gl.TRIANGLES, gpu.Counts[node.Mesh][0], gl.UNSIGNED_INT, 0, stream.Count);
    gl.uniform1i(u.Instanced, 0);
  }
}

/** Where each copy of a batch was the frame before (before pose slots, as DrawnUI for Rust): the camera then, its matrix now. */
function CopiesBefore(rows: Float32Array, count: number, camera: Mat4, m: Float32Array, out: Float32Array): void {
  for (let i = 0; i < count; i++) {
    const at = i * INSTANCE_FLOATS;
    m.fill(0); m[15] = 1;
    for (let r = 0; r < 3; r++) for (let k = 0; k < 4; k++) m[k * 4 + r] = rows[at + r * 4 + k];
    Mul(out, camera, m);
    rows.set(out, at + 20);
  }
}

const ZERO2: [number, number] = [0, 0];
const ZERO3: [number, number, number] = [0, 0, 0];
const GLASS_NONE: [number, number, number] = [0, 1.5, 0];

/** The lights' uniforms, made once per lights list; with an environment the sky is left out (it lights in its place). */
const lightCache = new WeakMap<readonly Light3D[], [Map<string, number[]>, Map<string, number[]>]>();
function LightValues(lights: readonly Light3D[], env: boolean): Map<string, number[]> {
  let c = lightCache.get(lights);
  if (!c) {
    const all = new Map(LightUniforms(lights));
    c = [all, new Map([...all, ["iSkyTop", [0, 0, 0]], ["iSkyBottom", [0, 0, 0]]])];
    lightCache.set(lights, c);
  }
  return c[env ? 1 : 0];
}
