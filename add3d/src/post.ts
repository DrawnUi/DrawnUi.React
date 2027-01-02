// The passes after the scene, as DrawnUI for Rust's render.rs (GL) and DrawnUi.Net's Renderer3D.Post: with bloom or depth
// of field the scene is drawn into a half-float frame (light brighter than white kept, its depth in a second target),
// the bright parts blurred over a chain of smaller frames, the depth of field gathered at half size, then the last pass
// adds the glow, mixes the blur by each pixel's circle, tone maps and writes the control's texture.
import type { Shafts3D } from "./lights";
import { PostDofFs, PostDownFs, PostLastFs, PostUpFs, PostVs, PostAoBlurFs, PostAoFs, PostShaftsFs, PostTilesFs, PostNearFs, PostBlurFs } from "./shaders.g";
import type { Bloom, DepthOfField, MotionBlur } from "./types";
import type { Mat4 } from "./math";
import type { Linker } from "./linker";
import { GlslDeclarations, Kind, SkslPrelude, SlotCode, type Decl, type PostChain3D } from "./sksl";

/** What the app's SkSL reads: iTime, its uniforms, its images (`uniform shader`) as textures. */
export interface ShaderInputs { Time: number; Uniforms: Map<string, number[]>; Image: (name: string) => WebGLTexture | null }

/** A compiled post stage: the last pass's places plus the app's uniforms and children. */
interface Stage extends Pass { Decls: Decl[] }

/** Texture units of a stage's own images (after the post's 0..9). */
const CHILD_UNIT = 10;

/** Levels of the glow's chain and how much each adds (radius 0 keeps these, 1 widens them). */
const BLOOM_LEVELS = 4;
const BLOOM_FACTORS = [1.0, 0.8, 0.6, 0.4];

interface Level { Frame: WebGLFramebuffer; Texture: WebGLTexture; W: number; H: number }

/** Motion blur's tiles: the largest move in each tile of this side, found first in blocks of BLUR_BLOCK (DrawnUI for Rust). */
const BLUR_TILE = 32, BLUR_BLOCK = 8;

/** A control's frames after the scene; made again when its size or what it needs changes. */
export interface Post3D {
  W: number; H: number;
  Frame: WebGLFramebuffer; Color: WebGLTexture; Depth: WebGLRenderbuffer;
  /** The scene frame's second target: the move since the frame before (.rg) and / or the depth (1 - z, .ba after the move); null when nothing reads it. */
  Second: WebGLTexture | null;
  /** The scene's depth buffer copied into a texture, from which Second is filled in its own frame; with motion blur the depth the surfaces' moves are drawn with there. Null = the surfaces write Second with their color. */
  FromDepth: { Frame: WebGLFramebuffer; Texture: WebGLTexture; Second: WebGLFramebuffer } | null;
  /** Velocity in .rg, the depth in .ba (both written). */
  Ba: boolean;
  /** Motion blur: the blurred scene at half size, the moves of blocks, of tiles and of each tile's neighbourhood; null without it. */
  Motion: { Blurred: Level; Blocks: Level; Tiles: Level; Near: Level } | null;
  Down: Level[]; Up: Level[];
  Dof: Level | null;
  /** Ambient occlusion at half size: the raw shade and the blur's middle step; null without it. */
  Ao: [Level, Level] | null;
  /** Light shafts at a quarter of the size: the gathered light and its smoothed copy; null without them. */
  Shafts: [Level, Level] | null;
  /** Smooth edges: the multisampled frame drawn into, resolved into Frame (both targets). */
  Msaa: WebGLFramebuffer | null; MsaaColor: WebGLRenderbuffer | null; MsaaDepth: WebGLRenderbuffer | null; MsaaSecond: WebGLRenderbuffer | null;
  Samples: number;
  /** The images a post chain writes, sized by its Scales, and the chain they were made for. */
  Extra: Level[];
  Route?: PostChain3D;
}

/** The depth buffer written as the surfaces write it (DEPTH_OUT, main_fs.glsl). */
const PostDepthFs = `#version 300 es
precision highp float;
uniform highp sampler2D u_depth;
out vec4 o_color;
void main() {
    float far = 1.0 - texelFetch(u_depth, ivec2(gl_FragCoord.xy), 0).r;
    float far_hi = unpackHalf2x16(packHalf2x16(vec2(far, 0.0)) & 0xFFFCu).x;
    o_color = vec4(far_hi, far_hi > 0.0 ? (far - far_hi) / far_hi * 256.0 : 0.0, 0.0, 1.0);
}`;

const Passes = [PostDownFs, PostUpFs, PostLastFs, PostDofFs, PostAoFs, PostAoBlurFs, PostShaftsFs, PostTilesFs, PostNearFs, PostBlurFs, PostDepthFs];

/** The program and uniform places of one post pass. */
interface Pass { Program: WebGLProgram; U: Record<string, WebGLUniformLocation | null> }

/** Per WebGL context: the post programs, made the first time a control asks for post. */
export class PostPrograms {
  private depth?: Pass; private down?: Pass; private up?: Pass; private last?: Pass; private dof?: Pass; private ao?: Pass; private aoBlur?: Pass; private shafts?: Pass;
  private tiles?: Pass; private near?: Pass; private blur?: Pass;
  private vao: WebGLVertexArrayObject | null = null;
  /** The app's post stages by text, recent first, failures kept so a bad text compiles once (DrawnUI for Rust: 16). */
  private readonly stages: { Source: string; Intermediate: boolean; Stage?: Stage }[] = [];
  /** The GL cannot draw into half floats (no EXT_color_buffer_float): post stays off, said once. */
  NoHalfFloat = false;

  /** angle: the browser draws through Direct3D (Renderer3D.AngleD3d). */
  constructor(private readonly gl: WebGL2RenderingContext, private readonly linker: Linker, private readonly angle: boolean) {
    if (!gl.getExtension("EXT_color_buffer_float")) {
      this.NoHalfFloat = true;
      console.warn("[SkiaModel3D] this GPU cannot draw into half-float targets; bloom and depth of field are off");
    }
  }

  /** The passes and this chain's stages are there, or asked for and linked: drawing with them will not wait. */
  Soon(chain: PostChain3D | undefined): boolean {
    let all = true;
    if (!this.last) for (const fs of Passes) all = this.linker.Soon(PostVs, fs) && all;
    chain?.Passes.forEach((pass, i) => {
      const inner = i + 1 < chain.Passes.length;
      if (!this.stages.some((e) => e.Source === pass.Shader && e.Intermediate === inner)) all = this.linker.Soon(PostVs, PostPrograms.StageText(pass.Shader, inner).Fs) && all;
    });
    return all;
  }

  private Link(fs: string, names: string[]): Pass {
    const gl = this.gl, { Program: p, Vs: v, Fs: f } = this.linker.Take(PostVs, fs);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS))
      console.warn(`[SkiaModel3D] post shader: ${gl.getShaderInfoLog(f) || gl.getShaderInfoLog(v) || "did not link"}`);
    gl.deleteShader(v); gl.deleteShader(f);
    const U: Pass["U"] = {};
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) { gl.deleteProgram(p); return { Program: null as unknown as WebGLProgram, U }; }
    for (const n of names) U[n] = gl.getUniformLocation(p, n);
    return { Program: p, U };
  }

  private static readonly LAST = ["u_scene", "u_bloom", "u_strength", "u_tone", "u_exposure", "u_blur", "u_blurred", "u_near", "u_aa", "u_ao_on", "u_ao",
    "u_shafts_on", "u_shafts", "u_shafts_color", "u_dof_on", "u_dofed", "u_dof_depth", "u_dof_ba", "u_dof_inverse", "u_dof"];

  private static StageText(text: string, intermediate: boolean): { Fs: string; Decls: Decl[] } {
    const Decls: Decl[] = [];
    const code = SlotCode(undefined, text, Decls);
    const Fs = PostLastFs.replace("//DUI_POST_BEGIN", "#define DUI_POST").replace("//DUI_POST\n", SkslPrelude + GlslDeclarations(Decls) + code);
    return { Fs: intermediate ? Fs.replace("#define DUI_POST", "#define DUI_INTERMEDIATE\n#define DUI_POST") : Fs, Decls };
  }

  /** The last pass with the app's SkSL `post` (an intermediate stage when asked), compiled the first time; undefined when it fails. */
  private Stage(text: string, intermediate: boolean): Stage | undefined {
    const at = this.stages.findIndex((e) => e.Source === text && e.Intermediate === intermediate);
    if (at >= 0) { const e = this.stages.splice(at, 1)[0]; this.stages.unshift(e); return e.Stage; }
    const { Fs: fs, Decls: decls } = PostPrograms.StageText(text, intermediate);
    const pass = this.Link(fs, [...PostPrograms.LAST, "u_previous", "u_input", "iTime", "iResolution", ...decls.map((d) => d.Name)]);
    const stage = pass.Program ? { ...pass, Decls: decls } : undefined;
    this.stages.unshift({ Source: text, Intermediate: intermediate, Stage: stage });
    if (this.stages.length > 16) { const old = this.stages.pop(); if (old?.Stage) this.gl.deleteProgram(old.Stage.Program); }
    return stage;
  }

  /** iTime, iResolution, the app's uniforms and images for a stage in use. */
  private Inputs(st: Stage, inputs: ShaderInputs, w: number, h: number): void {
    const gl = this.gl, U = st.U;
    gl.uniform1f(U.iTime, inputs.Time);
    gl.uniform2f(U.iResolution, w, h);
    let unit = CHILD_UNIT;
    for (const d of st.Decls) {
      const at = U[d.Name];
      if (!at || d.Name === "iTime" || d.Name === "iResolution") continue;
      if (d.Ty === "shader") {
        gl.activeTexture(gl.TEXTURE0 + unit); gl.bindSampler(unit, null); gl.bindTexture(gl.TEXTURE_2D, inputs.Image(d.Name));
        gl.uniform1i(at, unit++);
        continue;
      }
      const kind = Kind(d.Ty), v = inputs.Uniforms.get(d.Name);
      if (!kind || !v) continue;
      const [n, ints] = kind, per = n < 0 ? n * n : n;
      const len = Number(d.Array.replace(/[[\]]/g, "")) || 1;
      const count = Math.min(Math.floor(v.length / per), len);
      if (count === 0) continue;
      const data = v.slice(0, count * per);
      if (ints) { const iv = new Int32Array(data); [gl.uniform1iv, gl.uniform2iv, gl.uniform3iv, gl.uniform4iv][n - 1].call(gl, at, iv); continue; }
      const fv = new Float32Array(data);
      if (n > 0) [gl.uniform1fv, gl.uniform2fv, gl.uniform3fv, gl.uniform4fv][n - 1].call(gl, at, fv);
      else [gl.uniformMatrix2fv, gl.uniformMatrix3fv, gl.uniformMatrix4fv][-n - 2].call(gl, at, false, fv);
    }
    gl.activeTexture(gl.TEXTURE0);
  }

  private Ready(): void {
    if (this.last) return;
    this.down = this.Link(PostDownFs, ["u_src", "u_texel", "u_threshold"]);
    this.up = this.Link(PostUpFs, ["u_small", "u_texel", "u_small_gain", "u_level", "u_level_gain"]);
    this.last = this.Link(PostLastFs, PostPrograms.LAST);
    this.dof = this.Link(PostDofFs, ["u_scene", "u_dof_depth", "u_dof_ba", "u_dof_inverse", "u_dof"]);
    this.ao = this.Link(PostAoFs, ["u_depth", "u_inverse", "u_radius", "u_intensity", "u_ba", "u_y_down"]);
    this.aoBlur = this.Link(PostAoBlurFs, ["u_ao", "u_apart", "u_dir"]);
    this.shafts = this.Link(PostShaftsFs, ["u_depth", "u_ba", "u_sun", "u_disc", "u_aspect", "u_length", "u_pass", "u_src"]);
    this.tiles = this.Link(PostTilesFs, ["u_velocity", "u_scale", "u_size", "u_tile", "u_step", "u_max"]);
    this.near = this.Link(PostNearFs, ["u_tiles"]);
    this.blur = this.Link(PostBlurFs, ["u_scene", "u_velocity", "u_near", "u_shutter", "u_samples", "u_size"]);
    this.depth = this.Link(PostDepthFs, ["u_depth"]);
    this.vao = this.gl.createVertexArray();
  }

  private HalfLevel(w: number, h: number, rg = false): Level {
    const gl = this.gl, Texture = gl.createTexture()!, Frame = gl.createFramebuffer()!;
    gl.bindTexture(gl.TEXTURE_2D, Texture);
    gl.texImage2D(gl.TEXTURE_2D, 0, rg ? gl.RG16F : gl.RGBA16F, w, h, 0, rg ? gl.RG : gl.RGBA, gl.HALF_FLOAT, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.bindFramebuffer(gl.FRAMEBUFFER, Frame);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, Texture, 0);
    return { Frame, Texture, W: w, H: h };
  }

  static Free(gl: WebGL2RenderingContext, p: Post3D | undefined): void {
    if (!p) return;
    const m = p.Motion ? [p.Motion.Blurred, p.Motion.Blocks, p.Motion.Tiles, p.Motion.Near] : [];
    for (const l of [...p.Down, ...p.Up, ...p.Extra, ...(p.Dof ? [p.Dof] : []), ...(p.Ao ?? []), ...(p.Shafts ?? []), ...m]) { gl.deleteFramebuffer(l.Frame); gl.deleteTexture(l.Texture); }
    gl.deleteFramebuffer(p.Frame); gl.deleteTexture(p.Color); gl.deleteRenderbuffer(p.Depth); gl.deleteTexture(p.Second);
    if (p.FromDepth) { gl.deleteFramebuffer(p.FromDepth.Frame); gl.deleteTexture(p.FromDepth.Texture); gl.deleteFramebuffer(p.FromDepth.Second); }
    gl.deleteFramebuffer(p.Msaa); gl.deleteRenderbuffer(p.MsaaColor); gl.deleteRenderbuffer(p.MsaaDepth); gl.deleteRenderbuffer(p.MsaaSecond);
  }

  /** The frames for this size and these effects (made or re-made here), undefined when post is off or cannot draw. */
  Ensure(old: Post3D | undefined, on: boolean, dof: boolean, chain: PostChain3D | undefined, ao: boolean, shafts: boolean, motion: boolean, w: number, h: number, samples: number): Post3D | undefined {
    const gl = this.gl;
    const depth = dof || !!chain || ao || shafts;
    // the velocity or the depth: two half floats; both: four (DrawnUI for Rust second_format)
    const ba = motion && depth, second = motion || depth;
    if (old && (!on || this.NoHalfFloat || old.W !== w || old.H !== h || !!old.Dof !== dof || !!old.Ao !== ao || !!old.Shafts !== shafts || !!old.Motion !== motion || !!old.Second !== second || old.Ba !== ba || old.Samples !== samples)) {
      PostPrograms.Free(gl, old);
      old = undefined;
    }
    if (!on || this.NoHalfFloat) return undefined;
    if (old) { this.Route(old, chain); return old; }
    this.Ready();
    const scene = this.HalfLevel(w, h);
    const Depth = gl.createRenderbuffer()!;
    gl.bindRenderbuffer(gl.RENDERBUFFER, Depth);
    gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT24, w, h);
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, Depth);
    let Second: WebGLTexture | null = null, FromDepth: Post3D["FromDepth"] = null;
    // ANGLE builds a shader for its first target only: there the surfaces keep one, and the depth is read from the depth
    // buffer after the scene, or with motion blur drawn on its own with the surfaces' moves (Renderer3D.Moves).
    if (second && this.angle) {
      const s = this.HalfLevel(w, h, !ba);
      Second = s.Texture;
      const Texture = gl.createTexture()!, Frame = gl.createFramebuffer()!;
      gl.bindTexture(gl.TEXTURE_2D, Texture);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.DEPTH_COMPONENT24, w, h, 0, gl.DEPTH_COMPONENT, gl.UNSIGNED_INT, null);
      for (const [name, value] of [[gl.TEXTURE_MIN_FILTER, gl.NEAREST], [gl.TEXTURE_MAG_FILTER, gl.NEAREST], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, name, value);
      gl.bindFramebuffer(gl.FRAMEBUFFER, Frame);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, Texture, 0);
      gl.drawBuffers([gl.NONE]);
      FromDepth = { Frame, Texture, Second: s.Frame };
      if (motion) {
        gl.bindFramebuffer(gl.FRAMEBUFFER, s.Frame);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, Texture, 0);
      }
      gl.bindFramebuffer(gl.FRAMEBUFFER, scene.Frame);
    } else if (second) {
      const s = this.HalfLevel(w, h, !ba);
      gl.deleteFramebuffer(s.Frame);
      Second = s.Texture;
      gl.bindFramebuffer(gl.FRAMEBUFFER, scene.Frame);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT1, gl.TEXTURE_2D, Second, 0);
      gl.drawBuffers([gl.COLOR_ATTACHMENT0, gl.COLOR_ATTACHMENT1]);
    }
    const complete = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
    // the chain starts at a quarter of the size: the bright pass's 4 reads cover 4 x 4
    const Down: Level[] = [];
    let sw = w >> 1, sh = h >> 1;
    while (Down.length < BLOOM_LEVELS && sw >= 4 && sh >= 4) { sw >>= 1; sh >>= 1; Down.push(this.HalfLevel(sw, sh)); }
    const Up = Down.slice(0, Math.max(0, Down.length - 1)).map((l) => this.HalfLevel(l.W, l.H));
    const Dof = dof ? this.HalfLevel(Math.max(1, w >> 1), Math.max(1, h >> 1)) : null;
    const Ao: [Level, Level] | null = ao ? [this.HalfLevel(Math.max(1, w >> 1), Math.max(1, h >> 1)), this.HalfLevel(Math.max(1, w >> 1), Math.max(1, h >> 1))] : null;
    // soft light: a quarter of the size is enough (DrawnUI for Rust shafts_size)
    const qw = Math.max(1, w >> 2), qh = Math.max(1, h >> 2);
    const Shafts: [Level, Level] | null = shafts ? [this.HalfLevel(qw, qh), this.HalfLevel(qw, qh)] : null;
    const half = (l: [number, number]) => this.HalfLevel(Math.max(1, l[0]), Math.max(1, l[1]));
    const cut = (side: number): [number, number] => [Math.ceil(w / side), Math.ceil(h / side)];
    const Motion = motion ? { Blurred: half([w >> 1, h >> 1]), Blocks: half(cut(BLUR_BLOCK)), Tiles: half(cut(BLUR_TILE)), Near: half(cut(BLUR_TILE)) } : null;
    const post: Post3D = { W: w, H: h, Frame: scene.Frame, Color: scene.Texture, Depth, Second, FromDepth, Ba: ba, Motion, Down, Up, Dof, Ao, Shafts, Msaa: null, MsaaColor: null, MsaaDepth: null, MsaaSecond: null, Samples: samples, Extra: [] };
    if (samples > 1) {
      const rb = (format: number) => { const r = gl.createRenderbuffer()!; gl.bindRenderbuffer(gl.RENDERBUFFER, r); gl.renderbufferStorageMultisample(gl.RENDERBUFFER, samples, format, w, h); return r; };
      post.Msaa = gl.createFramebuffer();
      post.MsaaColor = rb(gl.RGBA16F);
      post.MsaaDepth = rb(gl.DEPTH_COMPONENT24);
      gl.bindFramebuffer(gl.FRAMEBUFFER, post.Msaa);
      gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.RENDERBUFFER, post.MsaaColor);
      gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, post.MsaaDepth);
      if (second && !FromDepth) {
        post.MsaaSecond = rb(ba ? gl.RGBA16F : gl.RG16F);
        gl.bindFramebuffer(gl.FRAMEBUFFER, post.Msaa);
        gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT1, gl.RENDERBUFFER, post.MsaaSecond);
        gl.drawBuffers([gl.COLOR_ATTACHMENT0, gl.COLOR_ATTACHMENT1]);
      }
    }
    if (!complete) {
      console.warn("[SkiaModel3D] this GPU cannot draw into half-float targets; bloom and depth of field are off");
      this.NoHalfFloat = true;
      PostPrograms.Free(gl, post);
      return undefined;
    }
    this.Route(post, chain);
    return post;
  }

  /** The chain's images at their sizes (made again only when the sizes change). */
  private Route(p: Post3D, chain: PostChain3D | undefined): void {
    if (p.Route === chain) return;
    const scales = chain?.Scales ?? [];
    const had = p.Route?.Scales ?? [];
    if (scales.length !== had.length || scales.some((s, i) => s !== had[i])) {
      for (const l of p.Extra) { this.gl.deleteFramebuffer(l.Frame); this.gl.deleteTexture(l.Texture); }
      p.Extra = scales.map((d) => this.HalfLevel(Math.max(1, Math.floor(p.W / d)), Math.max(1, Math.floor(p.H / d))));
    }
    p.Route = chain;
  }

  /** Resolves the multisampled frame into the scene frame, one target at a time. */
  Resolve(p: Post3D): void {
    const gl = this.gl;
    if (p.FromDepth && !p.Motion) {
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, p.Msaa ?? p.Frame);
      gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, p.FromDepth.Frame);
      gl.blitFramebuffer(0, 0, p.W, p.H, 0, 0, p.W, p.H, gl.DEPTH_BUFFER_BIT, gl.NEAREST);
    }
    if (!p.Msaa) return;
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, p.Msaa);
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, p.Frame);
    if (p.MsaaSecond) {
      gl.readBuffer(gl.COLOR_ATTACHMENT0);
      gl.drawBuffers([gl.COLOR_ATTACHMENT0]);
      gl.blitFramebuffer(0, 0, p.W, p.H, 0, 0, p.W, p.H, gl.COLOR_BUFFER_BIT, gl.NEAREST);
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, p.Msaa);
      gl.readBuffer(gl.COLOR_ATTACHMENT1);
      gl.drawBuffers([gl.NONE, gl.COLOR_ATTACHMENT1]);
      gl.blitFramebuffer(0, 0, p.W, p.H, 0, 0, p.W, p.H, gl.COLOR_BUFFER_BIT, gl.NEAREST);
      gl.readBuffer(gl.COLOR_ATTACHMENT0);
      gl.drawBuffers([gl.COLOR_ATTACHMENT0, gl.COLOR_ATTACHMENT1]);
    } else gl.blitFramebuffer(0, 0, p.W, p.H, 0, 0, p.W, p.H, gl.COLOR_BUFFER_BIT, gl.NEAREST);
  }

  /** After the scene is in `p.Frame`: depth of field, the glow's chain down and up, then the last pass into `output`. */
  Run(p: Post3D, bloomAsked: Bloom | undefined, dof: { Lens: DepthOfField; Inverse: Mat4 } | undefined, chain: PostChain3D | undefined, inputs: ShaderInputs, inverse: Mat4,
    tone: number, exposure: number, output: WebGLFramebuffer, aa: boolean, ao?: { Intensity: number; Radius: number }, shafts?: Shafts3D, motion?: MotionBlur): void {
    const gl = this.gl;
    const bloom = bloomAsked ?? { Strength: 0, Radius: 0.4, Threshold: 1 };
    const n = bloomAsked ? p.Down.length : 0;
    const radius = Math.min(Math.max(bloom.Radius ?? 0.4, 0), 1);
    const factor = (i: number) => BLOOM_FACTORS[i] + (1.2 - 2 * BLOOM_FACTORS[i]) * radius;
    gl.disable(gl.DEPTH_TEST); gl.disable(gl.CULL_FACE); gl.disable(gl.BLEND);
    gl.bindVertexArray(this.vao);
    for (let unit = 0; unit < 10; unit++) gl.bindSampler(unit, null);
    const into = (f: WebGLFramebuffer, w: number, h: number) => { gl.bindFramebuffer(gl.FRAMEBUFFER, f); gl.viewport(0, 0, w, h); };
    const bind = (unit: number, t: WebGLTexture | null) => { gl.activeTexture(gl.TEXTURE0 + unit); gl.bindTexture(gl.TEXTURE_2D, t); };
    // the depth is in .ba after the move when both are written
    const ba = p.Ba ? 1 : 0;
    if (p.FromDepth && !p.Motion) {
      gl.useProgram(this.depth!.Program);
      into(p.FromDepth.Second, p.W, p.H);
      bind(0, p.FromDepth.Texture);
      gl.uniform1i(this.depth!.U.u_depth, 0);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    }
    // motion blur: the largest move in each tile, then in each tile's neighbourhood, then the scene gathered along the moves
    let blurred: [WebGLTexture, WebGLTexture] | null = null;
    if (motion && p.Motion && p.Second) {
      const m = p.Motion, t = this.tiles!, shutter = Math.min(Math.max(motion.Shutter ?? 0.5, 0), 2);
      gl.useProgram(t.Program);
      gl.uniform1i(t.U.u_velocity, 0);
      gl.uniform1f(t.U.u_max, BLUR_TILE);
      for (const [to, from, fw, fh, side, every, factor] of [[m.Blocks, p.Second, p.W, p.H, BLUR_BLOCK, 2, [p.W * shutter, p.H * shutter]],
        [m.Tiles, m.Blocks.Texture, m.Blocks.W, m.Blocks.H, BLUR_TILE / BLUR_BLOCK, 1, [1, 1]]] as [Level, WebGLTexture, number, number, number, number, number[]][]) {
        into(to.Frame, to.W, to.H);
        bind(0, from);
        gl.uniform2f(t.U.u_scale, factor[0], factor[1]);
        gl.uniform2f(t.U.u_size, fw, fh);
        gl.uniform1i(t.U.u_tile, side);
        gl.uniform1i(t.U.u_step, every);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
      }
      const nr = this.near!;
      gl.useProgram(nr.Program);
      into(m.Near.Frame, m.Near.W, m.Near.H);
      bind(0, m.Tiles.Texture);
      gl.uniform1i(nr.U.u_tiles, 0);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      const b = this.blur!;
      gl.useProgram(b.Program);
      into(m.Blurred.Frame, m.Blurred.W, m.Blurred.H);
      bind(0, p.Color); bind(1, p.Second); bind(2, m.Near.Texture);
      gl.uniform1i(b.U.u_scene, 0); gl.uniform1i(b.U.u_velocity, 1); gl.uniform1i(b.U.u_near, 2);
      gl.uniform1f(b.U.u_shutter, shutter);
      gl.uniform1i(b.U.u_samples, Math.min(Math.max(Math.round(motion.Samples ?? 8), 2), 32));
      gl.uniform2f(b.U.u_size, p.W, p.H);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      bind(1, null); bind(2, null);
      blurred = [m.Blurred.Texture, m.Near.Texture];
    }
    const lens = dof ? [dof.Lens.FocusDistance, dof.Lens.FocusRange ?? 0.36, dof.Lens.Aperture ?? 0.087, dof.Lens.MaxBlur ?? 0.035].map((v) => Math.max(v, 0)) : undefined;
    // ambient occlusion: the light reaching each pixel at half size, then blurred along rows and columns (DrawnUI for Rust)
    let occlusion: WebGLTexture | null = null;
    if (ao && p.Ao && p.Second) {
      const [raw, blurred] = p.Ao, a = this.ao!, b = this.aoBlur!, radius = Math.max(ao.Radius, 1e-6);
      gl.useProgram(a.Program);
      into(raw.Frame, raw.W, raw.H);
      bind(0, p.Second);
      gl.uniform1i(a.U.u_depth, 0); gl.uniform1i(a.U.u_ba, ba); gl.uniform1i(a.U.u_y_down, 0);
      gl.uniformMatrix4fv(a.U.u_inverse, false, inverse);
      gl.uniform1f(a.U.u_radius, radius);
      gl.uniform1f(a.U.u_intensity, Math.max(ao.Intensity, 0));
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      gl.useProgram(b.Program);
      gl.uniform1i(b.U.u_ao, 0);
      gl.uniform1f(b.U.u_apart, radius * 0.5);
      for (const [from, to, d] of [[raw, blurred, [1, 0]], [blurred, raw, [0, 1]]] as [Level, Level, number[]][]) {
        into(to.Frame, to.W, to.H);
        bind(0, from.Texture);
        gl.uniform2f(b.U.u_dir, d[0], d[1]);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
      }
      occlusion = raw.Texture;
    }
    // light shafts: the sun's light through the gaps, gathered along each ray, then smoothed along it
    let rays: WebGLTexture | null = null;
    if (shafts && p.Shafts && p.Second) {
      const [raw, smooth] = p.Shafts, s = this.shafts!;
      gl.useProgram(s.Program);
      gl.uniform1i(s.U.u_depth, 0); gl.uniform1i(s.U.u_src, 1); gl.uniform1i(s.U.u_ba, ba);
      gl.uniform2f(s.U.u_sun, shafts.Sun[0], shafts.Sun[1]);
      gl.uniform1f(s.U.u_disc, shafts.Disc);
      gl.uniform1f(s.U.u_aspect, p.W / Math.max(p.H, 1));
      gl.uniform1f(s.U.u_length, shafts.Length);
      into(raw.Frame, raw.W, raw.H);
      bind(0, p.Second);
      gl.uniform1i(s.U.u_pass, 0);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      into(smooth.Frame, smooth.W, smooth.H);
      bind(1, raw.Texture);
      gl.uniform1i(s.U.u_pass, 1);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      bind(1, null);
      rays = smooth.Texture;
    }
    // depth of field: the scene gathered over each pixel's blur circle, at half size
    let dofed: WebGLTexture | null = null;
    if (dof && lens && p.Dof && p.Second) {
      const d = this.dof!;
      gl.useProgram(d.Program);
      into(p.Dof.Frame, p.Dof.W, p.Dof.H);
      bind(0, p.Color); bind(1, p.Second);
      gl.uniform1i(d.U.u_scene, 0); gl.uniform1i(d.U.u_dof_depth, 1); gl.uniform1i(d.U.u_dof_ba, ba);
      gl.uniformMatrix4fv(d.U.u_dof_inverse, false, dof.Inverse);
      gl.uniform4fv(d.U.u_dof, lens);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      bind(1, null);
      dofed = p.Dof.Texture;
    }
    // the glow reads the scene as drawn
    if (n >= 2) {
      const d = this.down!;
      gl.useProgram(d.Program);
      gl.uniform1i(d.U.u_src, 0);
      for (let i = 0; i < n; i++) {
        const from = i === 0 ? { T: p.Color, W: p.W, H: p.H } : { T: p.Down[i - 1].Texture, W: p.Down[i - 1].W, H: p.Down[i - 1].H };
        into(p.Down[i].Frame, p.Down[i].W, p.Down[i].H);
        bind(0, from.T);
        gl.uniform2f(d.U.u_texel, 1 / from.W, 1 / from.H);
        gl.uniform1f(d.U.u_threshold, i === 0 ? Math.max(bloom.Threshold ?? 1, 0) : -1);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
      }
      const u = this.up!;
      gl.useProgram(u.Program);
      gl.uniform1i(u.U.u_small, 0); gl.uniform1i(u.U.u_level, 1);
      for (let i = n - 2; i >= 0; i--) {
        // the smallest level's own bright parts, or the glow gathered below this level
        const [from, gain] = i === n - 2 ? [p.Down[n - 1], factor(n - 1)] : [p.Up[i + 1], 1];
        into(p.Up[i].Frame, p.Up[i].W, p.Up[i].H);
        bind(0, from.Texture); bind(1, p.Down[i].Texture);
        gl.uniform2f(u.U.u_texel, 1 / from.W, 1 / from.H);
        gl.uniform1f(u.U.u_small_gain, gain);
        gl.uniform1f(u.U.u_level_gain, factor(i));
        gl.drawArrays(gl.TRIANGLES, 0, 3);
      }
    }
    // intermediate passes run in linear space; compositing and tone mapping happen once in the last pass; a stage that
    // does not compile drops the whole chain
    let previous = p.Color, input = p.Color;
    let custom: Stage | undefined;
    if (chain && p.Extra.length === chain.Scales.length) {
      let valid = true;
      for (let i = 0; i < chain.Slots.length; i++) {
        const st = this.Stage(chain.Passes[i].Shader, true);
        if (!st) { valid = false; break; }
        const out = p.Extra[chain.Slots[i]];
        const tap = chain.Inputs[i] < 0 ? p.Color : p.Extra[chain.Inputs[i]].Texture;
        into(out.Frame, out.W, out.H);
        gl.useProgram(st.Program);
        bind(0, p.Color); bind(7, p.Second); bind(8, previous); bind(9, tap);
        gl.uniform1i(st.U.u_scene, 0); gl.uniform1i(st.U.u_dof_depth, 7); gl.uniform1i(st.U.u_dof_ba, ba);
        gl.uniformMatrix4fv(st.U.u_dof_inverse, false, inverse);
        gl.uniform1i(st.U.u_previous, 8); gl.uniform1i(st.U.u_input, 9);
        this.Inputs(st, inputs, out.W, out.H);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
        previous = out.Texture;
      }
      const lastInput = chain.Inputs[chain.Inputs.length - 1];
      input = lastInput >= 0 ? p.Extra[lastInput].Texture : p.Color;
      if (valid) custom = this.Stage(chain.Passes[chain.Passes.length - 1].Shader, false);
    }
    const l = custom ?? this.last!, L = l.U;
    gl.useProgram(l.Program);
    if (custom) {
      bind(8, previous); bind(9, input);
      gl.uniform1i(L.u_previous, 8); gl.uniform1i(L.u_input, 9);
      this.Inputs(custom, inputs, p.W, p.H);
    }
    into(output, p.W, p.H);
    gl.drawBuffers([gl.COLOR_ATTACHMENT0]);
    const glow = n >= 2 && p.Up.length > 0;
    bind(0, p.Color);
    // a control too small for the chain shows the scene alone
    bind(1, glow ? p.Up[0].Texture : p.Color);
    gl.uniform1i(L.u_scene, 0); gl.uniform1i(L.u_bloom, 1);
    gl.uniform1f(L.u_strength, glow ? Math.max(bloom.Strength ?? 1, 0) : 0);
    gl.uniform1i(L.u_tone, tone);
    gl.uniform1f(L.u_exposure, exposure);
    gl.uniform1i(L.u_blur, blurred ? 1 : 0);
    bind(2, blurred?.[0] ?? null); bind(3, blurred?.[1] ?? null);
    gl.uniform1i(L.u_blurred, 2); gl.uniform1i(L.u_near, 3); gl.uniform1i(L.u_ao, 4); gl.uniform1i(L.u_shafts, 5);
    gl.uniform1i(L.u_aa, aa ? 1 : 0);
    gl.uniform1i(L.u_ao_on, occlusion ? 1 : 0); gl.uniform1i(L.u_shafts_on, rays ? 1 : 0);
    bind(5, rays);
    if (shafts) gl.uniform3fv(L.u_shafts_color, shafts.Color);
    bind(4, occlusion);
    gl.uniform1i(L.u_dof_on, dofed ? 1 : 0);
    bind(6, dofed);
    bind(7, dofed || custom ? p.Second : null);
    gl.uniform1i(L.u_dofed, 6); gl.uniform1i(L.u_dof_depth, 7); gl.uniform1i(L.u_dof_ba, ba);
    gl.uniformMatrix4fv(L.u_dof_inverse, false, inverse);
    if (lens) gl.uniform4fv(L.u_dof, lens);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    for (let unit = 0; unit < CHILD_UNIT + 4; unit++) bind(unit, null);
    gl.bindVertexArray(null);
    gl.useProgram(null);
  }
}
