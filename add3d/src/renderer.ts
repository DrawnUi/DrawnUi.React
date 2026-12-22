// The GPU side: one shader program and one copy of each model per WebGL context, shared by every control on that canvas.
// It draws on CanvasKit's own WebGL2 context: each control's objects in one pass into its own texture (an FBO), which
// CanvasKit then shows as an image; CanvasKit's GL state is reset after the GL calls, as CanvasKit does after its own
// texture uploads. The shaders are those of DrawnUI for Rust and .NET, so every engine draws the same.
import type { Image, Surface } from "canvaskit-wasm";
import { Super, type Canvas } from "drawnui-react/core";
import { Invert, MsaaSamples, Normalize, Transform4, type Mat4, type Vec3 } from "./math";
import type { Image3D, MaterialOverride, MorphWeights, Scene3D } from "./scene";
import { Look } from "./types";
import { GlState } from "./glstate";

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

const VS = (maxJoints: number) => `#version 300 es
#define DUI_MAX_JOINTS ${maxJoints}
layout(location=0) in vec3 a_pos;
layout(location=1) in vec3 a_nrm;
layout(location=2) in vec2 a_uv;
layout(location=3) in vec4 a_joints;
layout(location=4) in vec4 a_weights;
layout(location=5) in vec3 a_outline_nrm;
// one copy of an instanced batch: its matrix's 3 rows, its color (a < 0: the material's), its foot x in points
layout(location=6) in vec4 a_i0;
layout(location=7) in vec4 a_i1;
layout(location=8) in vec4 a_i2;
layout(location=9) in vec4 a_icolor;
layout(location=10) in float a_foot;
uniform bool u_instanced;
// a field batch's horizontal pan: offset, wrap left, wrap width (0 = no wrap)
uniform vec3 u_pan;
// morph targets (DrawnUi.Rust main_vs.glsl DUI_MORPH): vertex-major RGB deltas, position, normal and tangent per target
uniform highp sampler2D u_morph_data;
uniform highp int u_morph_count;
uniform highp float u_morph_weights[8];
vec3 dui_delta(int i) { return texelFetch(u_morph_data, ivec2(i % 2048, i / 2048), 0).xyz; }
uniform mat4 u_model;
uniform mat4 u_view_proj;
uniform mat4 u_joints[DUI_MAX_JOINTS];
uniform bool u_skinned;
uniform float u_outline;
uniform vec2 u_viewport;
out vec3 v_nrm;
out vec2 v_uv;
out vec3 v_wpos;
out vec4 v_icolor;
void main() {
    vec3 dui_p = a_pos;
    vec3 dui_n = a_nrm;
    vec3 dui_o = a_outline_nrm;
    for (int j = 0; j < u_morph_count; ++j) {
        int idx = 3 * (gl_VertexID * u_morph_count + j);
        float weight = u_morph_weights[j];
        dui_p += weight * dui_delta(idx);
        vec3 normalDelta = weight * dui_delta(idx + 1);
        dui_n += normalDelta;
        dui_o += normalDelta;
    }
    mat4 skin = mat4(1.0);
    if (u_skinned) {
        skin = a_weights.x * u_joints[int(a_joints.x)] + a_weights.y * u_joints[int(a_joints.y)]
             + a_weights.z * u_joints[int(a_joints.z)] + a_weights.w * u_joints[int(a_joints.w)];
    }
    mat4 m = u_model * skin;
    v_icolor = vec4(-1.0);
    if (u_instanced) {
        m = transpose(mat4(a_i0, a_i1, a_i2, vec4(0.0, 0.0, 0.0, 1.0)));
        float x = a_foot + u_pan.x;
        if (u_pan.z > 0.0) x = u_pan.y + mod(x - u_pan.y, u_pan.z);
        m[3].x += x - a_foot;
        v_icolor = a_icolor;
    }
    v_nrm = mat3(m) * dui_n;
    v_uv = a_uv;
    vec4 world = m * vec4(dui_p, 1.0);
    v_wpos = world.xyz;
    gl_Position = u_view_proj * world;
    if (u_outline > 0.0) {
        // The outline pass: the back faces pushed out along their smoothed normals (one per
        // position, so hard edges do not split), a fixed number of pixels on screen.
        vec4 n = u_view_proj * vec4(mat3(m) * dui_o, 0.0);
        vec2 dir = normalize(n.xy + vec2(1e-6));
        gl_Position.xy += dir * u_outline * 2.0 / u_viewport * gl_Position.w;
        // A little behind: where it meets a surface at the same depth, the surface wins.
        gl_Position.z += 0.002 * gl_Position.w;
    }
}
`;

const FS = `#version 300 es
precision highp float;
in vec3 v_nrm;
in vec2 v_uv;
in vec3 v_wpos;
in vec4 v_icolor;
uniform vec4 u_color;
uniform float u_roughness;
uniform vec4 u_eye;
uniform bool u_textured;
uniform sampler2D u_texture;
uniform vec3 u_light;
uniform int u_look;
uniform bool u_outline_pass;
uniform vec4 u_outline_color;
uniform bool u_unlit;
out vec4 o_color;
void main() {
    if (u_outline_pass) { o_color = vec4(u_outline_color.rgb * u_outline_color.a, u_outline_color.a); return; }
    vec4 c = v_icolor.a >= 0.0 ? v_icolor : u_color;
    // glTF colors are linear; textures are sRGB: light in linear, show in sRGB.
    if (u_textured) { vec4 t = texture(u_texture, v_uv); c *= vec4(pow(t.rgb, vec3(2.2)), t.a); }
    if (c.a < 0.02) discard;
    // KHR_materials_unlit: the base color as it is, no light (dui_unlit in DrawnUI for Rust)
    if (u_unlit) { o_color = vec4(pow(c.rgb, vec3(1.0 / 2.2)) * c.a, c.a); return; }
    vec3 n = normalize(v_nrm);
    if (!gl_FrontFacing) n = -n;
    float sun = max(dot(n, u_light), 0.0);
    float sky = 0.5 + 0.5 * n.y;
    vec3 lit;
    if (u_look == 2) lit = c.rgb;                                  // flat: the color as it is
    else if (u_look == 1) lit = c.rgb * (sun > 0.35 ? 1.0 : 0.62);  // toon: lit and shade, two tones
    else {
        // Lit (DrawnUI for Rust's render.rs): a key light, a soft fill from the other side, the sky, and a
        // highlight that only glossy materials get (roughness below 1).
        float fill = max(dot(n, normalize(vec3(-u_light.x, 0.3, -u_light.z))), 0.0);
        lit = c.rgb * (0.24 + 0.20 * sky + 0.68 * sun + 0.22 * fill);
        float gloss = 1.0 - clamp(u_roughness, 0.0, 1.0);
        if (gloss > 0.01 && sun > 0.0) {
            vec3 v = u_eye.w > 0.5 ? normalize(u_eye.xyz - v_wpos) : normalize(u_eye.xyz);
            float s = pow(max(dot(n, normalize(u_light + v)), 0.0), mix(6.0, 90.0, gloss * gloss));
            lit += 0.55 * gloss * gloss * s;
        }
    }
    o_color = vec4(pow(lit, vec3(1.0 / 2.2)) * c.a, c.a);
}
`;

const LIGHT: Vec3 = Normalize([0.4, 0.8, 0.6]);

/** One object to draw: its scene, every node's world matrix (16 floats each, the object's place included), the nodes hidden and the materials changed. */
export interface RenderItem { Scene: Scene3D; Pose: Float32Array; Hidden: ArrayLike<boolean>; Materials: ArrayLike<MaterialOverride | undefined>; Instances?: InstanceStream3D; Morphs?: MorphWeights }

/**
 * The copies of an instanced batch for the GPU: INSTANCE_FLOATS per copy (its matrix's 3 rows, its linear color, alpha
 * < 0 = the material's, its foot x), drawn in one call; Revision says when to upload again. Pan moves a field batch.
 */
export interface InstanceStream3D { Rows: Float32Array; Count: number; Revision: number; Pan: [number, number, number] }
export const INSTANCE_FLOATS = 20;

/** How a control draws its objects: the look, and an outline around every shape. */
export interface RenderStyle {
  Look: Look;
  /** Outline width in pixels (0 = none). */
  Outline: number;
  /** Outline color, sRGB RGBA 0..1, premultiplied by the shader. */
  OutlineColor: [number, number, number, number];
  /** Samples per pixel asked for (smooth edges); 1 or 0 = none. The renderer uses at most what the GPU offers. */
  Samples: number;
}

/** A control's frame: the texture it draws into with its depth buffer, and the image CanvasKit shows of it. */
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

interface GpuModel { Vaos: WebGLVertexArrayObject[][]; Counts: number[][]; Textures: WebGLTexture[]; Buffers: (WebGLBuffer | null)[][][]; Morphs: Map<string, WebGLTexture> }

/** The texture unit morph deltas are read from (the material's image is on 0). */
const MORPH_UNIT = 1;

/** A batch's own vertex array: its model's buffers plus its copies' buffer. */
interface GpuInstances { Vao: WebGLVertexArrayObject; Buffer: WebGLBuffer; Revision: number; Size: number }

type Uniforms = Record<"Model" | "ViewProj" | "Joints" | "Skinned" | "Color" | "Textured" | "Texture" | "Light" | "Look" | "Outline" | "Viewport" | "OutlinePass" | "OutlineColor" | "Roughness" | "Eye" | "Unlit" | "Instanced" | "Pan" | "MorphData" | "MorphCount" | "MorphWeights", WebGLUniformLocation | null>;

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

  private program: WebGLProgram | null = null;
  private vs: WebGLShader | null = null;
  private fs: WebGLShader | null = null;
  private ready = false;
  private u!: Uniforms;
  private maxSamples = 1;
  private anisotropy = -1;
  private readonly models = new WeakMap<Scene3D, GpuModel>();
  private readonly images = new WeakMap<Image3D, WebGLTexture>();
  private joints = new Float32Array(64 * 16);
  private readonly identity = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
  // GL state set during one draw, 0 = not set yet
  private stateCull = 0;
  private stateTexture: WebGLTexture | null | undefined = undefined;
  private stateSkinned = 0;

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

  /**
   * Starts compiling and linking the shader program without asking for its status: the GPU process does the work in
   * parallel and the first draw finds it done (drawnui-cross 6bn). True when it started just now.
   */
  StartProgram(): boolean {
    if (this.program) return false;
    const gl = this.gl;
    // the compile runs in the GPU process; with this extension the page asks whether it is done without waiting
    this.parallel = gl.getExtension("KHR_parallel_shader_compile");
    const maxJoints = MaxJoints(gl.getParameter(gl.MAX_VERTEX_UNIFORM_VECTORS) as number);
    this.joints = new Float32Array(maxJoints * 16);
    this.vs = this.Shader(gl.VERTEX_SHADER, VS(maxJoints));
    this.fs = this.Shader(gl.FRAGMENT_SHADER, FS);
    this.program = gl.createProgram();
    if (!this.program || !this.vs || !this.fs) return false;
    gl.attachShader(this.program, this.vs);
    gl.attachShader(this.program, this.fs);
    gl.linkProgram(this.program);
    return true;
  }

  private parallel: { COMPLETION_STATUS_KHR: number } | null = null;

  /**
   * The program is compiled and linked: a 3D view draws its first frame only then, so no frame waits for the GPU's
   * compile (drawnui-cross 6bn). Starts the compile when it has not started. Without KHR_parallel_shader_compile the
   * browser cannot say: true (the first draw then collects it).
   */
  get ProgramReady(): boolean {
    this.StartProgram();
    if (this.ready || !this.program || !this.parallel) return true;
    return this.gl.getProgramParameter(this.program, this.parallel.COMPLETION_STATUS_KHR) === true;
  }

  /** Starts the 3D program on a canvas's context as early as a 3D control is there (it compiles while the app loads). */
  static Warm(canvas: Canvas | undefined): void { Renderer3D.Of(canvas)?.StartProgram(); }

  /** The program's status and uniform places, read at the first draw. */
  private FinishProgram(): void {
    this.StartProgram();
    this.ready = true;
    const gl = this.gl, p = this.program!;
    this.maxSamples = Math.max(1, gl.getParameter(gl.MAX_SAMPLES) as number);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) {
      console.warn(`[SkiaModel3D] the shader program did not link: ${gl.getProgramInfoLog(p)} ${gl.getShaderInfoLog(this.vs!)} ${gl.getShaderInfoLog(this.fs!)}`);
    }
    const at = (name: string) => gl.getUniformLocation(p, name);
    this.u = {
      Model: at("u_model"), ViewProj: at("u_view_proj"), Joints: at("u_joints"), Skinned: at("u_skinned"), Color: at("u_color"),
      Textured: at("u_textured"), Texture: at("u_texture"), Light: at("u_light"), Look: at("u_look"), Outline: at("u_outline"),
      Viewport: at("u_viewport"), OutlinePass: at("u_outline_pass"), OutlineColor: at("u_outline_color"), Roughness: at("u_roughness"), Eye: at("u_eye"),
      Unlit: at("u_unlit"), Instanced: at("u_instanced"), Pan: at("u_pan"),
      MorphData: at("u_morph_data"), MorphCount: at("u_morph_count"), MorphWeights: at("u_morph_weights[0]"),
    };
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

  private static readonly AttributeSizes = [3, 3, 2, 4, 4, 3];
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
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, buffers[6]);
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
      const stride = INSTANCE_FLOATS * 4;
      for (let a = 0; a < 4; a++) {
        gl.enableVertexAttribArray(6 + a);
        gl.vertexAttribPointer(6 + a, 4, gl.FLOAT, false, stride, a * 16);
        gl.vertexAttribDivisor(6 + a, 1);
      }
      gl.enableVertexAttribArray(10);
      gl.vertexAttribPointer(10, 1, gl.FLOAT, false, stride, 64);
      gl.vertexAttribDivisor(10, 1);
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
    model = { Textures: scene.Images.map((i) => this.Texture(i)), Vaos: [], Counts: [], Buffers: [], Morphs: new Map() };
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
        const own = [p.Positions, p.Normals, p.Uvs, p.Joints, p.Weights, p.OutlineDirections()].map((data, a) => this.Attribute(a, data, Renderer3D.AttributeSizes[a]));
        const index = gl.createBuffer();
        gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, index);
        gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, p.Indices, gl.STATIC_DRAW);
        gl.bindVertexArray(null);
        own.push(index);
        vaos.push(vao); counts.push(p.Indices.length); buffers.push(own);
      }
      model.Vaos.push(vaos); model.Counts.push(counts); model.Buffers.push(buffers);
    }
    this.models.set(scene, model);
    this.stateTexture = undefined;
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
      target.Width = target.Height = 0;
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
    }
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
    this.Begin();
    this.EnsureTarget(target, w, h, style.Samples, surface);
    if (!target.Image) { this.End(surface); return undefined; }

    gl.bindFramebuffer(gl.FRAMEBUFFER, target.MsaaFrame ?? target.Frame);
    gl.viewport(0, 0, w, h);
    gl.disable(gl.SCISSOR_TEST);
    gl.disable(gl.STENCIL_TEST);
    gl.disable(gl.BLEND);
    gl.colorMask(true, true, true, true);
    gl.depthMask(true);
    gl.clearColor(0, 0, 0, 0);
    gl.clearDepth(1);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LESS);
    gl.frontFace(gl.CCW);
    gl.cullFace(gl.BACK);
    gl.useProgram(this.program);
    const u = this.u;
    gl.uniformMatrix4fv(u.ViewProj, false, viewProj);
    gl.uniform3fv(u.Light, LIGHT);
    gl.uniform4fv(u.Eye, Eye(viewProj));
    gl.uniform1i(u.Texture, 0);
    gl.uniform1i(u.Look, style.Look);
    gl.uniform2f(u.Viewport, w, h);
    gl.uniform4fv(u.OutlineColor, style.OutlineColor);
    gl.activeTexture(gl.TEXTURE0);
    // joints and weights of a primitive without a skin: no joint moves it
    gl.vertexAttrib4f(3, 0, 0, 0, 0);
    gl.vertexAttrib4f(4, 1, 0, 0, 0);
    this.stateCull = 0; this.stateTexture = undefined; this.stateSkinned = 0;
    gl.uniform1i(u.Instanced, 0);
    gl.uniform1i(u.MorphData, MORPH_UNIT);
    gl.uniform1i(u.MorphCount, 0);

    // the outline first (back faces pushed out), then opaque, then blended, each in tree order
    for (let pass = style.Outline > 0 ? 0 : 1; pass < 3; pass++) {
      const outlinePass = pass === 0, blendPass = pass === 2;
      gl.uniform1i(u.OutlinePass, outlinePass ? 1 : 0);
      gl.uniform1f(u.Outline, outlinePass ? style.Outline : 0);
      gl.cullFace(outlinePass ? gl.FRONT : gl.BACK);
      if (blendPass) { gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA); gl.depthMask(false); }
      for (let o = 0; o < count; o++) this.DrawItem(items[o], outlinePass, blendPass);
    }

    if (target.MsaaFrame) {
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, target.MsaaFrame);
      gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, target.Frame);
      gl.blitFramebuffer(0, 0, w, h, 0, 0, w, h, gl.COLOR_BUFFER_BIT, gl.NEAREST);
    }
    this.End(surface);
    return target.Image;
  }

  private DrawItem(item: RenderItem, outlinePass: boolean, blendPass: boolean): void {
    const gl = this.gl, u = this.u;
    const scene = item.Scene, gpu = this.Model(scene), nodes = scene.Nodes;
    if (item.Instances) { this.DrawInstances(item, item.Instances, gpu, outlinePass, blendPass); return; }
    for (let i = 0; i < nodes.length; i++) {
      const node = nodes[i];
      if (node.Mesh < 0 || node.Mesh >= gpu.Vaos.length || item.Hidden[i]) continue;
      const skinned = node.Skin >= 0 && node.Skin < scene.Skins.length;
      const primitives = scene.Meshes[node.Mesh], vaos = gpu.Vaos[node.Mesh], counts = gpu.Counts[node.Mesh];
      let jointsSet = false;
      for (let k = 0; k < primitives.length; k++) {
        const p = primitives[k];
        const mi = p.Material;
        const material = mi >= 0 && mi < scene.Materials.length ? scene.Materials[mi] : undefined;
        const changed = mi >= 0 ? item.Materials[mi] : undefined;
        if (changed?.Hidden || (material?.Blend ?? false) !== blendPass) continue;
        if (!jointsSet) {
          // a skinned mesh is placed by its joints only (glTF ignores its node's transform); the object's place is in
          // the joints' world matrices
          jointsSet = true;
          if (skinned) {
            const n = scene.JointMatrices(node.Skin, item.Pose, this.joints);
            if (n < scene.Skins[node.Skin].Joints.length) scene.NoteJointCap(node.Skin, n);
            gl.uniformMatrix4fv(u.Joints, false, this.joints, 0, n * 16);
            gl.uniformMatrix4fv(u.Model, false, this.identity);
          } else gl.uniformMatrix4fv(u.Model, false, item.Pose, i * 16, 16);
        }
        const color = changed?.Color ?? material?.Color ?? [0.8, 0.8, 0.8, 1];
        // an image put on the material from code, else the file's own
        const texture = changed?.Image ? this.ImageTexture(changed.Image)
          : material && material.Texture >= 0 && material.Texture < gpu.Textures.length ? gpu.Textures[material.Texture] : null;
        // GL state set only when it changes: a crowd of one model repeats the same state per object
        const cull = !((material?.DoubleSided ?? false) && !outlinePass);
        if (this.stateCull !== (cull ? 1 : 2)) { if (cull) gl.enable(gl.CULL_FACE); else gl.disable(gl.CULL_FACE); this.stateCull = cull ? 1 : 2; }
        gl.uniform4f(u.Color, color[0], color[1], color[2], color[3]);
        gl.uniform1f(u.Roughness, changed?.Roughness ?? material?.Roughness ?? 1);
        gl.uniform1i(u.Unlit, material?.Unlit ? 1 : 0);
        if (this.stateTexture !== texture) { gl.uniform1i(u.Textured, texture ? 1 : 0); gl.bindTexture(gl.TEXTURE_2D, texture); this.stateTexture = texture; }
        const skin = skinned && p.Skinned ? 1 : 2;
        if (this.stateSkinned !== skin) { gl.uniform1i(u.Skinned, skin === 1 ? 1 : 0); this.stateSkinned = skin; }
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
        gl.bindVertexArray(vaos[k]);
        gl.drawElements(gl.TRIANGLES, counts[k], gl.UNSIGNED_INT, 0);
        if (morph && morphTexture) gl.uniform1i(u.MorphCount, 0);
      }
    }
  }

  /** Every copy of a batch (one rigid node, one opaque primitive) in one instanced draw. */
  private DrawInstances(item: RenderItem, stream: InstanceStream3D, gpu: GpuModel, outlinePass: boolean, blendPass: boolean): void {
    const gl = this.gl, u = this.u, scene = item.Scene, node = scene.Nodes[0];
    if (blendPass || stream.Count === 0 || node.Mesh < 0 || item.Hidden[0]) return;
    const p = scene.Meshes[node.Mesh][0], mi = p.Material;
    const material = mi >= 0 && mi < scene.Materials.length ? scene.Materials[mi] : undefined;
    const changed = mi >= 0 ? item.Materials[mi] : undefined;
    if (changed?.Hidden) return;
    const g = this.Instances(stream, gpu, node.Mesh);
    const color = changed?.Color ?? material?.Color ?? [0.8, 0.8, 0.8, 1];
    const texture = changed?.Image ? this.ImageTexture(changed.Image)
      : material && material.Texture >= 0 && material.Texture < gpu.Textures.length ? gpu.Textures[material.Texture] : null;
    const cull = !((material?.DoubleSided ?? false) && !outlinePass);
    if (this.stateCull !== (cull ? 1 : 2)) { if (cull) gl.enable(gl.CULL_FACE); else gl.disable(gl.CULL_FACE); this.stateCull = cull ? 1 : 2; }
    gl.uniform4f(u.Color, color[0], color[1], color[2], color[3]);
    gl.uniform1f(u.Roughness, changed?.Roughness ?? material?.Roughness ?? 1);
    gl.uniform1i(u.Unlit, material?.Unlit ? 1 : 0);
    if (this.stateTexture !== texture) { gl.uniform1i(u.Textured, texture ? 1 : 0); gl.bindTexture(gl.TEXTURE_2D, texture); this.stateTexture = texture; }
    if (this.stateSkinned !== 2) { gl.uniform1i(u.Skinned, 0); this.stateSkinned = 2; }
    gl.uniform1i(u.Instanced, 1);
    gl.uniform3fv(u.Pan, stream.Pan);
    gl.bindVertexArray(g.Vao);
    gl.drawElementsInstanced(gl.TRIANGLES, gpu.Counts[node.Mesh][0], gl.UNSIGNED_INT, 0, stream.Count);
    gl.uniform1i(u.Instanced, 0);
  }
}
