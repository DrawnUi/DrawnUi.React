// A glTF scene on the CPU: read from a .glb, posed by its animations, hit by rays. One read per bytes, shared by every
// control that shows them. Port of DrawnUi.Add3d Scene3D / GltfReader / RayTree (.NET) and drawnui-add3d (Rust).
// ponytail: base color factor and texture only (no normal, metallic-roughness or emissive maps), no morph targets, no
// sparse accessors, vertex colors ignored, CUBICSPLINE samplers read as linear. Add them when a model needs them.
import { Codecs3D } from "./codecs";
import { Super } from "drawnui-react/core";
import { Invert, LookAt, Mat4Identity, Mul, PerspectiveGl, Project, QuatAxisAngle, QuatNormalize, Radians, SlerpInto, Rotate, TransformDir, TransformPoint, Decompose, type Mat4, type Quat, type Vec3 } from "./math";

export interface Node3D { Name: string; Parent: number; Mesh: number; Skin: number; /** t3 r4 s3 */ Rest: Float32Array }

export class Primitive3D {
  Positions: Float32Array = new Float32Array(0);
  Normals: Float32Array = new Float32Array(0);
  /** The directions an outline pushes each vertex along, given by a shape made in code; empty = OutlineDirections makes them. */
  OutlineNormals?: Float32Array;
  Uvs: Float32Array = new Float32Array(0);
  /** Joint indices as floats, empty when not skinned. */
  Joints: Float32Array = new Float32Array(0);
  Weights: Float32Array = new Float32Array(0);
  /** glTF TANGENT (xyz, w = the bitangent's sign), empty when the file has none. */
  Tangents: Float32Array = new Float32Array(0);
  /** Its levels of detail once made (lod.ts), simplest last; undefined until then or without any. */
  Levels?: import("./lod").Level3D[];
  /** The center of its vertices' box (where a level of detail is measured). */
  Center?: Vec3;
  /** glTF COLOR_0 as linear RGBA, multiplied into the base color; empty when the file has none. */
  Colors: Float32Array = new Float32Array(0);
  Indices: Uint32Array = new Uint32Array(0);
  Material = -1;
  /** The triangles' box tree for rays, made at the first ray; rigid primitives only. */
  Tree?: RayTree;
  get VertexCount(): number { return this.Positions.length / 3; }
  get Skinned(): boolean { return this.Joints.length > 0; }
  /** The outline directions: given, else the normals averaged per position (made once, kept). */
  OutlineDirections(): Float32Array { return this.OutlineNormals ??= AveragedNormals(this.Positions, this.Normals); }
}

export interface Material3D {
  Name: string;
  /** Linear RGBA. */
  Color: [number, number, number, number];
  Texture: number;
  /** glTF roughnessFactor: 1 = matte (no highlight), toward 0 = glossy. */
  Roughness: number;
  DoubleSided: boolean;
  Blend: boolean;
  /** KHR_materials_unlit: drawn in its base color, no light. */
  Unlit?: boolean;
  /** alphaMode MASK: its cutoff (pixels below it are not drawn); undefined = not masked. */
  Mask?: number;
  /** The material's maps and finishes (DrawnUI for Rust scene::Maps); undefined = none (shapes made in code). */
  Maps?: Maps3D;
}

/** A material's maps and finishes, as DrawnUI for Rust reads them (textures are image indices). */
export interface Maps3D {
  /** Tangent-space normal map and its scale. */
  Normal?: [number, number];
  /** Metallic (blue) and roughness (green), times Metallic and the material's roughness. */
  MetalRough?: number;
  Metallic: number;
  /** Light the surface gives off, linear, times EmissiveMap (sRGB) when there is one. */
  Emissive: [number, number, number];
  EmissiveMap?: number;
  /** Ambient occlusion (red) and how much of it shows. */
  Occlusion?: [number, number];
  /** KHR_materials_clearcoat: strength (0 = none) and roughness. */
  Clearcoat: [number, number];
  /** KHR_materials_anisotropy: strength (0 = none) and the direction's turn from the tangent, radians. */
  Anisotropy: [number, number];
  /** KHR_materials_transmission, _ior, _volume: amount (0 = none), index of refraction, thickness in scene units. */
  Transmission: [number, number, number];
}

/** Unpremultiplied RGBA pixels. */
export interface Image3D { Rgba: Uint8Array; Width: number; Height: number }
export interface Skin3D { Joints: number[]; /** 16 floats per joint */ InverseBind: Float32Array }
export const enum ChannelPath { Translation, Rotation, Scale, Weights }
export interface Channel3D { Node: number; Path: ChannelPath; Step: boolean; Times: Float32Array; /** 3 or 4 floats per key, a weight per morph target for Weights */ Values: Float32Array }

/** Morph weights of the nodes that have them this frame: changes from their rest weights, by node index. */
export type MorphWeights = Map<number, Float32Array>;
export interface Animation3D { Name: string; Duration: number; Channels: Channel3D[] }

/** An animation playing: its index and seconds into it. */
export interface Track { Animation: number; Time: number; Looped: boolean }

/** A material changed from code (SetMaterialColor, SetMaterialVisible, SetMaterialImage). */
export interface MaterialOverride {
  /** Linear RGBA, undefined = the file's. */
  Color?: [number, number, number, number];
  Hidden?: boolean;
  /** An image in place of the file's own, undefined = the file's. */
  Image?: Image3D;
  /** 0 glossy .. 1 matte, in place of the file's roughness. */
  Roughness?: number;
  /** In place of the file's clear coat: strength, roughness. */
  Clearcoat?: [number, number];
  /** In place of the file's anisotropy: strength, rotation in radians. */
  Anisotropy?: [number, number];
  /** In place of the file's transmission: amount, index of refraction, thickness. */
  Transmission?: [number, number, number];
  /** SkSL per slot (glow, color, normal, movement, alpha) over the control's; undefined = the control's. */
  Slots?: (string | undefined)[];
  /** The slots replace the control's instead of adding to them (particles). */
  OwnSlots?: boolean;
}

/** The materials of an object as the app set them. */
export type Overrides = (MaterialOverride | undefined)[];

/**
 * The look an object had in its last picture, kept while the programs of its new one are built (DrawnUI for Rust Looks).
 * Every setter goes through Change.
 */
const drawn = new WeakSet<ArrayLike<MaterialOverride | undefined>>();
const before = new WeakMap<ArrayLike<MaterialOverride | undefined>, Overrides>();
export const Looks = {
  /** The override to write to. */
  Change(materials: Overrides, i: number): MaterialOverride {
    if (drawn.delete(materials)) before.set(materials, materials.map((m) => m && { ...m }));
    return materials[i] ??= {};
  },
  Before: (materials: ArrayLike<MaterialOverride | undefined>) => before.get(materials),
  /** A picture shows the wanted look. */
  Drawn(materials: ArrayLike<MaterialOverride | undefined>): void {
    drawn.add(materials);
    before.delete(materials);
  },
};

/** A finish from code, as DrawnUi.Net Finish3D: non-finite values give none (zeros). */
export const Finish3D = {
  Glass: (amount: number, ior: number, depth: number): [number, number, number] =>
    Number.isFinite(amount) && Number.isFinite(ior) && Number.isFinite(depth) ? [Math.min(Math.max(amount, 0), 1), Math.max(ior, 1), Math.max(depth, 0)] : [0, 0, 0],
  Clamp: (x: number, y: number, coat: boolean): [number, number] =>
    Number.isFinite(x) && Number.isFinite(y) ? [Math.min(Math.max(x, 0), 1), coat ? Math.min(Math.max(y, 0), 1) : y] : [0, 0],
};
/** Floats per node in a locals array: translation 3, rotation 4, scale 3. */
export const LOCAL = 10;

export class Scene3D {
  /** What the logs call it: its url (set by the control that loaded it), else the glTF scene's name. */
  Name = "";
  Nodes: Node3D[] = [];
  Meshes: Primitive3D[][] = [];
  Materials: Material3D[] = [];
  Images: Image3D[] = [];
  Skins: Skin3D[] = [];
  Animations: Animation3D[] = [];
  /** Node indices with every parent before its children. */
  Order: number[] = [];
  /** The scene's box at rest. */
  BoundsMin: Vec3 = [-1, -1, -1];
  BoundsMax: Vec3 = [1, 1, 1];
  /** The box around the model at rest and through all its animations: what a viewer's camera fits. */
  PlayMin: Vec3 = [-1, -1, -1];
  PlayMax: Vec3 = [1, 1, 1];
  private animationBounds: ([Vec3, Vec3] | undefined)[] = [];
  /**
   * Animated morph targets (DrawnUi.Rust morph.rs Clips): each animated node's rest weights, and per primitive ("mesh:primitive")
   * its deltas as GPU texels, vertex-major: position, normal and tangent (RGBA, tangent left 0) of each target.
   */
  MorphRest = new Map<number, Float32Array>();
  MorphSurfaces = new Map<string, Float32Array>();

  /** The morph weights an animation puts on its nodes at its track's time, minus their rest weights. */
  MorphOffsets(track: Track, into: MorphWeights = new Map()): MorphWeights {
    if (this.MorphRest.size === 0 || track.Animation < 0 || track.Animation >= this.Animations.length) return into;
    const a = this.Animations[track.Animation];
    const t = a.Duration <= 0 ? 0 : track.Looped ? ((track.Time % a.Duration) + a.Duration) % a.Duration : Math.min(Math.max(track.Time, 0), a.Duration);
    for (const c of a.Channels) {
      if (c.Path !== ChannelPath.Weights) continue;
      const rest = this.MorphRest.get(c.Node);
      if (!rest) continue;
      const w = new Float32Array(rest.length);
      Sample(c, t, rest.length, w, 0);
      for (let i = 0; i < w.length; i++) w[i] -= rest[i];
      into.set(c.Node, w);
    }
    return into;
  }
  private cappedSkins?: Set<number>;

  /**
   * Says once per skin that it has more joints than the renderer moves (DrawnUi.Rust a57a236, .NET 325b2bd1a): the
   * joints past `cap` stay at rest. True when it logged now.
   */
  NoteJointCap(skin: number, cap: number): boolean {
    const joints = this.Skins[skin]?.Joints.length ?? 0;
    if (joints <= cap || this.cappedSkins?.has(skin)) return false;
    (this.cappedSkins ??= new Set()).add(skin);
    console.warn(`add3d: ${this.Name || "a model"} has a skin of ${joints} joints, this GPU moves ${cap}: the joints past them stay at rest`);
    return true;
  }
  private restProfile?: Profile3D;
  private profiles: (Profile3D | undefined)[] = [];
  /** The most joints any skin has. */
  MaxJoints = 0;

  /** Files read, by their bytes: every control showing the same array shares one scene, and the GPU keeps one copy. */
  private static readonly shared = new WeakMap<object, Scene3D>();

  /** The scene of these bytes, read once while the bytes live; or why they cannot be read. */
  static Shared(bytes: Uint8Array | ArrayBuffer | undefined | null): { Scene?: Scene3D; Error?: string } {
    if (!bytes) return { Error: "no bytes" };
    const key = bytes instanceof Uint8Array ? bytes.buffer : bytes;
    const known = Scene3D.shared.get(key);
    if (known) return { Scene: known };
    try {
      const scene = Scene3D.Load(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes));
      Scene3D.shared.set(key, scene);
      return { Scene: scene };
    } catch (e) {
      return { Error: e instanceof Error ? e.message : String(e) };
    }
  }

  /** A named finish (KHR_materials_variants) of these bytes, read once per bytes and finish while the bytes live. */
  static SharedVariant(bytes: Uint8Array | ArrayBuffer, variant: string): { Scene?: Scene3D; Error?: string } {
    const key = bytes instanceof Uint8Array ? bytes.buffer : bytes;
    let byName = Scene3D.variants.get(key);
    const known = byName?.get(variant);
    if (known) return { Scene: known };
    try {
      const scene = Scene3D.Load(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes), undefined, variant);
      if (!byName) Scene3D.variants.set(key, (byName = new Map()));
      byName.set(variant, scene);
      return { Scene: scene };
    } catch (e) {
      return { Error: e instanceof Error ? e.message : String(e) };
    }
  }
  private static readonly variants = new WeakMap<object, Map<string, Scene3D>>();

  /** The finishes (KHR_materials_variants) a file offers, in the author's order; reads no images or external files. */
  static VariantNames(bytes: Uint8Array | ArrayBuffer): string[] {
    return VariantList(Scene3D.Json(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes)).Root);
  }

  /** The JSON of a .glb or .gltf, and the .glb's binary chunk. */
  private static Json(bytes: Uint8Array): { Root: any; Bin?: Uint8Array } {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let json: string | undefined, bin: Uint8Array | undefined;
    if (bytes.length >= 20 && bytes[0] === 0x67 && bytes[1] === 0x6c && bytes[2] === 0x54 && bytes[3] === 0x46) {
      const length = Math.min(view.getUint32(8, true), bytes.length);
      let at = 12;
      while (at + 8 <= length) {
        const chunkLength = view.getUint32(at, true), chunkType = view.getUint32(at + 4, true), start = at + 8;
        if (start + chunkLength > length) throw new Error("broken GLB chunk");
        if (chunkType === 0x4e4f534a) json = new TextDecoder().decode(bytes.subarray(start, start + chunkLength));
        else if (chunkType === 0x004e4942) bin = bytes.slice(start, start + chunkLength);
        at = start + chunkLength;
      }
      if (json === undefined) throw new Error("GLB without a JSON chunk");
    } else {
      json = new TextDecoder().decode(bytes);
      if (!json.trimStart().startsWith("{")) throw new Error("not a glTF or GLB file");
    }
    return { Root: JSON.parse(json), Bin: bin };
  }

  /**
   * Reads a .glb or a .gltf. External buffers and images come from `resolve` by their exact URI, synchronously (data:
   * URIs and the .glb's chunk need none); nothing is fetched. `variant` picks a finish (KHR_materials_variants).
   */
  static Load(bytes: Uint8Array, resolve?: (uri: string) => Uint8Array | undefined, variant?: string): Scene3D {
    const { Root: root, Bin: bin } = Scene3D.Json(bytes);
    return new GltfReader(root, bin, resolve, variant).Read();
  }

  /** A scene from parts made in code (Model3D): no skins, no animations, no images. */
  static Assemble(nodes: Node3D[], meshes: Primitive3D[][], materials: Material3D[]): Scene3D {
    const scene = new Scene3D();
    scene.Nodes = nodes; scene.Meshes = meshes; scene.Materials = materials;
    scene.Finish();
    return scene;
  }

  /** Order, joint count and rest bounds, after the parts are in. */
  Finish(): void {
    const depth = this.Nodes.map((_, i) => { let d = 0; for (let p = this.Nodes[i].Parent; p >= 0 && d <= this.Nodes.length; p = this.Nodes[p].Parent) d++; return d; });
    this.Order = this.Nodes.map((_, i) => i).sort((a, b) => depth[a] - depth[b] || a - b);
    this.MaxJoints = this.Skins.reduce((m, s) => Math.max(m, s.Joints.length), 0);
    this.RestBounds();
  }

  AnimationNamed(name: string | undefined): number { return name === undefined ? -1 : this.Animations.findIndex((a) => a.Name === name); }
  NodeNamed(name: string): number { return this.Nodes.findIndex((n) => n.Name === name); }
  MaterialNamed(name: string): number { return this.Materials.findIndex((m) => m.Name === name); }

  /** Nodes hidden: those `own` says, with everything under them. */
  Hidden(own: ArrayLike<boolean>, hidden: boolean[]): void {
    for (const i of this.Order) { const p = this.Nodes[i].Parent; hidden[i] = !!own[i] || (p >= 0 && hidden[p]); }
  }

  /** The name of the material a node's primitive is drawn with ("" when none). */
  MaterialOf(node: number, primitive: number): string {
    const mesh = this.Nodes[node].Mesh;
    if (mesh < 0 || primitive >= this.Meshes[mesh].length) return "";
    const m = this.Meshes[mesh][primitive].Material;
    return m >= 0 && m < this.Materials.length ? this.Materials[m].Name : "";
  }

  /** Every node's own transform as the file gives it. */
  Rest(local: Float32Array): void { for (let i = 0; i < this.Nodes.length; i++) local.set(this.Nodes[i].Rest, i * LOCAL); }

  /** Writes an animation's values at its time into the nodes it moves; a looped one wraps, a once-only one stops at its end. */
  Apply(track: Track, local: Float32Array): void {
    if (track.Animation < 0 || track.Animation >= this.Animations.length) return;
    const a = this.Animations[track.Animation];
    let t: number;
    if (a.Duration <= 0) t = 0;
    else if (track.Looped) { t = track.Time % a.Duration; if (t < 0) t += a.Duration; }
    else t = Math.min(Math.max(track.Time, 0), a.Duration);
    const n = this.Nodes.length;
    for (const c of a.Channels) {
      if (c.Node < 0 || c.Node >= n) continue;
      const at = c.Node * LOCAL;
      if (c.Path === ChannelPath.Translation) Sample(c, t, 3, local, at);
      else if (c.Path === ChannelPath.Rotation) {
        Sample(c, t, 4, local, at + 3, true);
        const l = Math.hypot(local[at + 3], local[at + 4], local[at + 5], local[at + 6]) || 1;
        local[at + 3] /= l; local[at + 4] /= l; local[at + 5] /= l; local[at + 6] /= l;
      } else if (c.Path === ChannelPath.Scale) Sample(c, t, 3, local, at + 7);
    }
  }

  /** Every node's world matrix (16 floats each in `world`) from the local transforms, then placed by `place`. */
  World(local: Float32Array, world: Float32Array, place: Mat4): void {
    const own = scratchMat;
    for (const i of this.Order) {
      LocalMatrix(own, local, i * LOCAL);
      const p = this.Nodes[i].Parent;
      Mul(world.subarray(i * 16, i * 16 + 16), p >= 0 ? world.subarray(p * 16, p * 16 + 16) : place, own);
    }
  }

  /** The world matrices with one looped animation at this time (bounds, tests). */
  Pose(animation: number, time: number): Float32Array {
    const local = new Float32Array(this.Nodes.length * LOCAL);
    this.Rest(local);
    if (animation >= 0) this.Apply({ Animation: animation, Time: time, Looped: true }, local);
    const world = new Float32Array(this.Nodes.length * 16);
    this.World(local, world, Mat4Identity());
    return world;
  }

  /** Each joint's skinning matrix of a skin in this pose (the joint's world after its inverse bind) into `joints`; returns how many. */
  JointMatrices(skin: number, pose: Float32Array, joints: Float32Array): number {
    const s = this.Skins[skin];
    const n = Math.min(s.Joints.length, joints.length / 16);
    for (let j = 0; j < n; j++)
      Mul(joints.subarray(j * 16, j * 16 + 16), pose.subarray(s.Joints[j] * 16, s.Joints[j] * 16 + 16), s.InverseBind.subarray(j * 16, j * 16 + 16));
    return n;
  }

  /** A primitive's vertices in the scene as posed (3 floats each into `result`): skinned by its joints, else moved by its node. */
  PosedPositions(node: number, primitive: Primitive3D, pose: Float32Array, result: Float32Array, morph?: Float32Array, surface?: Float32Array): void {
    const skin = this.Nodes[node].Skin;
    let p = primitive.Positions;
    const count = primitive.VertexCount;
    if (morph && surface) {
      // the same samples as the GPU's (DrawnUi.Rust: CPU hit tests use identical deltas)
      if (morphScratch.length < p.length) morphScratch = new Float32Array(p.length);
      const out = morphScratch, k = morph.length;
      out.set(p.subarray(0, count * 3));
      for (let v = 0; v < count; v++) for (let j = 0; j < k; j++) {
        const w = morph[j], at = ((v * k + j) * 3) * 4;
        if (w === 0) continue;
        out[v * 3] += w * surface[at]; out[v * 3 + 1] += w * surface[at + 1]; out[v * 3 + 2] += w * surface[at + 2];
      }
      p = out;
    }
    if (!(skin >= 0 && skin < this.Skins.length && primitive.Skinned)) {
      const m = pose.subarray(node * 16, node * 16 + 16);
      for (let v = 0; v < count; v++) {
        const x = p[v * 3], y = p[v * 3 + 1], z = p[v * 3 + 2];
        result[v * 3] = m[0] * x + m[4] * y + m[8] * z + m[12];
        result[v * 3 + 1] = m[1] * x + m[5] * y + m[9] * z + m[13];
        result[v * 3 + 2] = m[2] * x + m[6] * y + m[10] * z + m[14];
      }
      return;
    }
    const joints = new Float32Array(this.Skins[skin].Joints.length * 16);
    const jc = this.JointMatrices(skin, pose, joints);
    const J = primitive.Joints, W = primitive.Weights;
    for (let v = 0; v < count; v++) {
      const x = p[v * 3], y = p[v * 3 + 1], z = p[v * 3 + 2];
      let sx = 0, sy = 0, sz = 0;
      for (let k = 0; k < 4; k++) {
        const j = J[v * 4 + k] | 0, w = W[v * 4 + k];
        if (j < 0 || j >= jc || w === 0) continue;
        const o = j * 16;
        sx += (joints[o] * x + joints[o + 4] * y + joints[o + 8] * z + joints[o + 12]) * w;
        sy += (joints[o + 1] * x + joints[o + 5] * y + joints[o + 9] * z + joints[o + 13]) * w;
        sz += (joints[o + 2] * x + joints[o + 6] * y + joints[o + 10] * z + joints[o + 14]) * w;
      }
      result[v * 3] = sx; result[v * 3 + 1] = sy; result[v * 3 + 2] = sz;
    }
  }

  /** The nearest surface a ray meets: node, primitive, distance; undefined when none. Hidden nodes and materials are passed through. */
  RayHit(pose: Float32Array, hidden: ArrayLike<boolean>, materials: ArrayLike<MaterialOverride | undefined>, from: Vec3, dir: Vec3, morphs?: MorphWeights): { Node: number; Primitive: number; Distance: number } | undefined {
    return this.Ray(pose, hidden, materials, from, dir, Number.MAX_VALUE, false, morphs);
  }

  /** The texture coordinate where a ray meets this surface (what RayHit found): the triangle hit first, its corners' uvs weighed. */
  UvAt(node: number, primitive: number, pose: Float32Array, from: Vec3, dir: Vec3, morphs?: MorphWeights): [number, number] {
    const mesh = this.Nodes[node].Mesh, p = this.Meshes[mesh][primitive], skin = this.Nodes[node].Skin;
    const morph = morphs?.get(node), surface = morph ? this.MorphSurfaces.get(`${mesh}:${primitive}`) : undefined;
    let at: ArrayLike<number> = p.Positions;
    if ((skin >= 0 && skin < this.Skins.length && p.Skinned) || surface) {
      const posed = new Float32Array(p.Positions.length);
      this.PosedPositions(node, p, pose, posed, morph, surface);
      at = posed;
    } else if (Invert(scratchMat, pose.subarray(node * 16, node * 16 + 16))) { from = TransformPoint(scratchMat, from); dir = TransformDir(scratchMat, dir); }
    let best = Number.MAX_VALUE, hit = -1;
    for (let k = 0; k + 2 < p.Indices.length; k += 3) {
      const t = RayTriangle(from, dir, at, p.Indices[k], p.Indices[k + 1], p.Indices[k + 2]);
      if (t > 0 && t < best) { best = t; hit = k; }
    }
    if (hit < 0) return [0, 0];
    const corner = (i: number): Vec3 => [at[p.Indices[hit + i] * 3], at[p.Indices[hit + i] * 3 + 1], at[p.Indices[hit + i] * 3 + 2]];
    const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]], dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
    const a = corner(0), e1 = sub(corner(1), a), e2 = sub(corner(2), a), q = sub([from[0] + dir[0] * best, from[1] + dir[1] * best, from[2] + dir[2] * best], a);
    const d11 = dot(e1, e1), d12 = dot(e1, e2), d22 = dot(e2, e2), q1 = dot(q, e1), q2 = dot(q, e2), det = d11 * d22 - d12 * d12;
    const w1 = (d22 * q1 - d12 * q2) / det, w2 = (d11 * q2 - d12 * q1) / det;
    const uv = (i: number) => (1 - w1 - w2) * p.Uvs[p.Indices[hit] * 2 + i] + w1 * p.Uvs[p.Indices[hit + 1] * 2 + i] + w2 * p.Uvs[p.Indices[hit + 2] * 2 + i];
    return [uv(0), uv(1)];
  }

  /** Whether any surface lies on the ray closer than `limit` (in units of `dir`). Hidden nodes and materials are passed through. */
  RayBlocked(pose: Float32Array, hidden: ArrayLike<boolean>, materials: ArrayLike<MaterialOverride | undefined>, from: Vec3, dir: Vec3, limit: number, morphs?: MorphWeights): boolean {
    return !!this.Ray(pose, hidden, materials, from, dir, limit, true, morphs);
  }

  private Ray(pose: Float32Array, hidden: ArrayLike<boolean>, materials: ArrayLike<MaterialOverride | undefined>, from: Vec3, dir: Vec3, limit: number, anyHit: boolean, morphs?: MorphWeights) {
    let hitNode = -1, hitPrimitive = -1;
    const best = { Distance: limit };
    for (let i = 0; i < this.Nodes.length; i++) {
      const mesh = this.Nodes[i].Mesh;
      if (mesh < 0 || mesh >= this.Meshes.length || hidden[i]) continue;
      const skin = this.Nodes[i].Skin;
      const primitives = this.Meshes[mesh];
      for (let p = 0; p < primitives.length; p++) {
        const primitive = primitives[p];
        if (primitive.Material >= 0 && materials[primitive.Material]?.Hidden) continue;
        const morph = morphs?.get(i), surface = morph ? this.MorphSurfaces.get(`${mesh}:${p}`) : undefined;
        if (!(skin >= 0 && skin < this.Skins.length && primitive.Skinned) && !surface) {
          // A rigid part: the ray goes into the part's own space and through its box tree. A point along a ray keeps its
          // parameter through an affine map, so distances compare.
          if (!Invert(scratchMat, pose.subarray(i * 16, i * 16 + 16))) continue;
          primitive.Tree ??= RayTree.Build(primitive.Positions, primitive.Indices);
          if (primitive.Tree.Hit(primitive.Positions, primitive.Indices, TransformPoint(scratchMat, from), TransformDir(scratchMat, dir), best, anyHit)) {
            hitNode = i; hitPrimitive = p;
            if (anyHit) return { Node: i, Primitive: p, Distance: best.Distance };
          }
          continue;
        }
        // A skinned or morphed part: its vertices where the pose puts them, tested one by one.
        if (rayScratch.length < primitive.Positions.length) rayScratch = new Float32Array(primitive.Positions.length);
        this.PosedPositions(i, primitive, pose, rayScratch, morph, surface);
        const idx = primitive.Indices, n = primitive.VertexCount;
        for (let k = 0; k + 2 < idx.length; k += 3) {
          const a = idx[k], b = idx[k + 1], c = idx[k + 2];
          if (a >= n || b >= n || c >= n) continue;
          const t = RayTriangle(from, dir, rayScratch, a, b, c);
          if (t > 0 && t < best.Distance) {
            best.Distance = t; hitNode = i; hitPrimitive = p;
            if (anyHit) return { Node: i, Primitive: p, Distance: t };
          }
        }
      }
    }
    return hitNode >= 0 ? { Node: hitNode, Primitive: hitPrimitive, Distance: best.Distance } : undefined;
  }

  private RestBounds(): void {
    [this.BoundsMin, this.BoundsMax] = this.Extent(-1);
    this.animationBounds = new Array(this.Animations.length);
    this.profiles = new Array(this.Animations.length);
    this.restProfile = undefined;
    let [lo, hi] = [this.BoundsMin, this.BoundsMax];
    for (let a = 0; a < this.Animations.length; a++) [lo, hi] = Union([lo, hi], this.AnimationBounds(a));
    this.PlayMin = lo; this.PlayMax = hi;
  }

  /** The box around the model through one animation (sampled), worked out once. */
  AnimationBounds(animation: number): [Vec3, Vec3] { return (this.animationBounds[animation] ??= this.Extent(animation)); }

  /**
   * The box around the model at rest (`animation` -1) or through one animation of the file (a chest's opening lid, a
   * character's swing), sampled: a view fitted to it does not cut the model while it plays. With `profile`, also the
   * model's outline turned around its vertical axis.
   */
  private Extent(animation: number, profile?: Profile3D): [Vec3, Vec3] {
    const lo: Vec3 = [Infinity, Infinity, Infinity], hi: Vec3 = [-Infinity, -Infinity, -Infinity];
    let at = new Float32Array(0);
    const add = (pose: Float32Array) => {
      for (let i = 0; i < this.Nodes.length; i++) {
        const mesh = this.Nodes[i].Mesh;
        if (mesh < 0 || mesh >= this.Meshes.length) continue;
        for (const p of this.Meshes[mesh]) {
          if (at.length < p.Positions.length) at = new Float32Array(p.Positions.length);
          this.PosedPositions(i, p, pose, at);
          for (let v = 0; v < p.VertexCount; v++) {
            for (let k = 0; k < 3; k++) { const x = at[v * 3 + k]; if (x < lo[k]) lo[k] = x; if (x > hi[k]) hi[k] = x; }
            profile?.Add(at[v * 3], at[v * 3 + 1], at[v * 3 + 2]);
          }
        }
      }
    };
    if (animation < 0) add(this.Pose(-1, 0));
    else for (let s = 0; s <= BOUNDS_SAMPLES; s++) add(this.Pose(animation, (this.Animations[animation].Duration * s) / BOUNDS_SAMPLES * 0.999));
    return lo[0] > hi[0] ? [[-1, -1, -1], [1, 1, 1]] : [lo, hi];
  }

  /** The outline of the model turned around its vertical axis, at rest (-1) or through one animation. */
  ProfileOf(animation: number): Profile3D {
    if (animation < 0) {
      if (!this.restProfile) this.Extent(-1, (this.restProfile = this.NewProfile()));
      return this.restProfile;
    }
    let p = this.profiles[animation];
    if (!p) this.Extent(animation, (p = this.profiles[animation] = this.NewProfile()));
    return p;
  }

  private NewProfile(): Profile3D {
    const lo = this.BoundsMin, hi = this.BoundsMax, height = Math.max(hi[1] - lo[1], 1e-3);
    return new Profile3D([(lo[0] + hi[0]) / 2, (lo[2] + hi[2]) / 2], lo[1] - height, hi[1] + height);
  }

  /**
   * View and projection for a view nobody turns, into `out`: the box from `min` to `max` (`margin` scene units around
   * it) fitted exactly as it is seen from this yaw and pitch.
   */
  CameraAsSeen(out: Mat4, min: Vec3, max: Vec3, yaw: number, pitch: number, zoom: number, aspect: number, margin: number): Mat4 {
    const center: Vec3 = [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2];
    const m = Math.max(0, margin);
    const half: Vec3 = [(max[0] - min[0]) / 2 + m, (max[1] - min[1]) / 2 + m, (max[2] - min[2]) / 2 + m];
    const tanV = Math.tan(FOV / 2), tanH = tanV * aspect;
    const rotation = Turn(yaw, pitch);
    const right = Rotate(rotation, [1, 0, 0]), upward = Rotate(rotation, [0, 1, 0]), back = Rotate(rotation, [0, 0, 1]);
    const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
    let fit = 1e-3;
    for (let i = 0; i < 8; i++) {
      const corner: Vec3 = [(i & 1) === 0 ? -half[0] : half[0], (i & 2) === 0 ? -half[1] : half[1], (i & 4) === 0 ? -half[2] : half[2]];
      const near = dot(corner, back);
      fit = Math.max(fit, near + Math.abs(dot(corner, right)) / tanH, near + Math.abs(dot(corner, upward)) / tanV);
    }
    return Scene3D.CameraAt(out, center, Math.hypot(half[0], half[1], half[2]), fit * AIR * zoom, yaw, pitch, aspect);
  }

  /**
   * How far the camera stands (before zoom) so a model's outline turned around the vertical (Profile3D points: reach
   * from the axis, height) stays in view at any yaw and at every pitch from `pitchFrom` to `pitchTo`: across, each height
   * band's widest turn; up and down, the band as seen tilted.
   */
  static OutlineFit(outline: number[], centerY: number, pitchFrom: number, pitchTo: number, aspect: number, margin: number): number {
    const tanV = Math.tan(FOV / 2), tanH = tanV * aspect;
    let fit = 1e-3;
    const steps = Math.max(1, Math.ceil((pitchTo - pitchFrom) / 10));
    for (let k = 0; k <= steps; k++) {
      const tilt = Radians(pitchFrom + ((pitchTo - pitchFrom) * k) / steps);
      const cos = Math.cos(tilt), sin = Math.sin(tilt);
      const acrossFactor = Math.sqrt(cos * cos + 1 / (tanH * tanH));
      for (let i = 0; i < outline.length; i += 2) {
        // a margin around the box widens the reach by up to the margin's diagonal
        const reach = outline[i] + margin * 1.415;
        let y = outline[i + 1] - centerY;
        y += Math.sign(y) * margin;
        // up and down: the point swung to the front and to the back of the axis
        for (let side = -1; side <= 1; side += 2) {
          const c = side * reach;
          const near = c * cos + y * sin, up = y * cos - c * sin;
          fit = Math.max(fit, near + Math.abs(up) / tanV);
        }
        // across: swung to the side, at its nearest
        fit = Math.max(fit, reach * acrossFactor + y * sin);
      }
    }
    return fit * AIR;
  }

  /** View and projection looking at `center` from `distance`, turned by yaw / pitch, into `out`. */
  static CameraAt(out: Mat4, center: Vec3, radius: number, distance: number, yaw: number, pitch: number, aspect: number): Mat4 {
    radius = Math.max(radius, 1e-3);
    const off = Rotate(Turn(yaw, pitch), [0, 0, distance]);
    const eye: Vec3 = [center[0] + off[0], center[1] + off[1], center[2] + off[2]];
    LookAt(scratchView, eye, center, [0, 1, 0]);
    PerspectiveGl(scratchProj, FOV, aspect, Math.max(distance - radius * 2, distance * 0.01), distance + radius * 2);
    return Mul(out, scratchProj, scratchView);
  }

  /** The ray through a point of the view (fx, fy from 0 to 1, from the top left): its start on the near plane and its direction. */
  static Ray(viewProj: Mat4, fx: number, fy: number): { From: Vec3; Dir: Vec3 } {
    Invert(scratchMat, viewProj);
    const nx = fx * 2 - 1, ny = 1 - fy * 2;
    const near = Project(scratchMat, [nx, ny, -1]), far = Project(scratchMat, [nx, ny, 1]);
    const d: Vec3 = [far[0] - near[0], far[1] - near[1], far[2] - near[2]];
    const l = Math.hypot(d[0], d[1], d[2]) || 1;
    return { From: near, Dir: [d[0] / l, d[1] / l, d[2] / l] };
  }
}

/** Poses sampled along each animation for the bounds: the view fits what the model does, not only its rest. */
const BOUNDS_SAMPLES = 8;
const FOV = Radians(35);
/** A little air around a fitted model: it never touches the edges of its view. */
const AIR = 1.1;
const Union = (a: [Vec3, Vec3], b: [Vec3, Vec3]): [Vec3, Vec3] => [
  [Math.min(a[0][0], b[0][0]), Math.min(a[0][1], b[0][1]), Math.min(a[0][2], b[0][2])],
  [Math.max(a[1][0], b[1][0]), Math.max(a[1][1], b[1][1]), Math.max(a[1][2], b[1][2])],
];
// glam: from_rotation_y(yaw) * from_rotation_x(-pitch), applied to (0, 0, distance).
const Turn = (yaw: number, pitch: number): Quat => mulQ(QuatAxisAngle([0, 1, 0], Radians(yaw)), QuatAxisAngle([1, 0, 0], Radians(-pitch)));

/**
 * A model's outline turned around its vertical axis: for each height band, the farthest it reaches from the axis. What a
 * camera that may turn the model any way around the vertical must keep in view (tighter than the box: the top of a head
 * and the tip of a punch are not one corner).
 */
export class Profile3D {
  private static readonly Bands = 48;
  private readonly step: number;
  private readonly reach = new Float32Array(Profile3D.Bands).fill(-1);
  private readonly low = new Float32Array(Profile3D.Bands);
  private readonly high = new Float32Array(Profile3D.Bands);

  constructor(readonly Axis: [number, number], private readonly y0: number, y1: number) { this.step = Math.max(y1 - y0, 1e-3) / Profile3D.Bands; }

  Add(x: number, y: number, z: number): void {
    const band = Math.min(Math.max(Math.floor((y - this.y0) / this.step), 0), Profile3D.Bands - 1);
    const reach = Math.hypot(x - this.Axis[0], z - this.Axis[1]);
    if (this.reach[band] < 0) { this.reach[band] = reach; this.low[band] = this.high[band] = y; return; }
    this.reach[band] = Math.max(this.reach[band], reach);
    this.low[band] = Math.min(this.low[band], y);
    this.high[band] = Math.max(this.high[band], y);
  }

  /** Its points (reach, height), flattened: each band's reach at the band's lowest and highest point. */
  Points(into: number[]): void {
    for (let b = 0; b < Profile3D.Bands; b++) {
      if (this.reach[b] < 0) continue;
      into.push(this.reach[b], this.low[b], this.reach[b], this.high[b]);
    }
  }
}

/** A node's local matrix from its 10 floats (t3 r4 s3) at `at`, without allocating. */
function LocalMatrix(out: Mat4, l: Float32Array, at: number): void {
  const x = l[at + 3], y = l[at + 4], z = l[at + 5], w = l[at + 6], sx = l[at + 7], sy = l[at + 8], sz = l[at + 9];
  const x2 = x + x, y2 = y + y, z2 = z + z;
  const xx = x * x2, xy = x * y2, xz = x * z2, yy = y * y2, yz = y * z2, zz = z * z2, wx = w * x2, wy = w * y2, wz = w * z2;
  out[0] = (1 - (yy + zz)) * sx; out[1] = (xy + wz) * sx; out[2] = (xz - wy) * sx; out[3] = 0;
  out[4] = (xy - wz) * sy; out[5] = (1 - (xx + zz)) * sy; out[6] = (yz + wx) * sy; out[7] = 0;
  out[8] = (xz + wy) * sz; out[9] = (yz - wx) * sz; out[10] = (1 - (xx + yy)) * sz; out[11] = 0;
  out[12] = l[at]; out[13] = l[at + 1]; out[14] = l[at + 2]; out[15] = 1;
}

const mulQ = (a: Quat, b: Quat): Quat => { const [ax, ay, az, aw] = a, [bx, by, bz, bw] = b; return [aw * bx + ax * bw + ay * bz - az * by, aw * by - ax * bz + ay * bw + az * bx, aw * bz + ax * by - ay * bx + az * bw, aw * bw - ax * bx - ay * by - az * bz]; };
const scratchMat = new Float32Array(16), scratchView = new Float32Array(16), scratchProj = new Float32Array(16);
let rayScratch = new Float32Array(0);
let morphScratch = new Float32Array(0);

/** Where a ray meets triangle (a, b, c) of `p` (3 floats per vertex), both sides (Moller-Trumbore): the distance, 0 = none. */
export function RayTriangle(from: Vec3, dir: Vec3, p: ArrayLike<number>, a: number, b: number, c: number): number {
  const ax = p[a * 3], ay = p[a * 3 + 1], az = p[a * 3 + 2];
  const e1x = p[b * 3] - ax, e1y = p[b * 3 + 1] - ay, e1z = p[b * 3 + 2] - az;
  const e2x = p[c * 3] - ax, e2y = p[c * 3 + 1] - ay, e2z = p[c * 3 + 2] - az;
  const px = dir[1] * e2z - dir[2] * e2y, py = dir[2] * e2x - dir[0] * e2z, pz = dir[0] * e2y - dir[1] * e2x;
  const det = e1x * px + e1y * py + e1z * pz;
  if (det > -1e-9 && det < 1e-9) return 0;
  const inv = 1 / det;
  const sx = from[0] - ax, sy = from[1] - ay, sz = from[2] - az;
  const u = (sx * px + sy * py + sz * pz) * inv;
  if (u < 0 || u > 1) return 0;
  const qx = sy * e1z - sz * e1y, qy = sz * e1x - sx * e1z, qz = sx * e1y - sy * e1x;
  const v = (dir[0] * qx + dir[1] * qy + dir[2] * qz) * inv;
  if (v < 0 || u + v > 1) return 0;
  const t = (e2x * qx + e2y * qy + e2z * qz) * inv;
  return t > 0 ? t : 0;
}

/** The value of a channel at `t`, `width` floats into `out` at `at`. */
export function Sample(c: Channel3D, t: number, width: number, out: Float32Array, at: number, rotation = false): void {
  const keys = c.Times.length, values = c.Values;
  if (keys === 0 || values.length < keys * width) { out.fill(0, at, at + width); return; }
  // the first key after t (partition point of k <= t)
  let lo = 0, hi = keys;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (c.Times[mid] <= t) lo = mid + 1; else hi = mid; }
  const next = lo;
  if (next === 0) { for (let i = 0; i < width; i++) out[at + i] = values[i]; return; }
  if (next >= keys) { for (let i = 0; i < width; i++) out[at + i] = values[(keys - 1) * width + i]; return; }
  const k0 = next - 1, k1 = next;
  if (c.Step) { for (let i = 0; i < width; i++) out[at + i] = values[k0 * width + i]; return; }
  const span = Math.max(c.Times[k1] - c.Times[k0], 1e-6);
  const f = Math.min(Math.max((t - c.Times[k0]) / span, 0), 1);
  const a0 = k0 * width, b0 = k1 * width;
  if (rotation) {
    SlerpInto(out, at, values, a0, values, b0, f);
    return;
  }
  for (let i = 0; i < width; i++) out[at + i] = values[a0 + i] + (values[b0 + i] - values[a0 + i]) * f;
}

/**
 * One normal per position, the average of the normals there: an outline pushed along them stays closed at hard edges (a
 * coin's rim, a box's corner). Positions are matched to 1/10000 of a unit.
 */
export function AveragedNormals(positions: Float32Array, normals: Float32Array): Float32Array {
  const n = positions.length / 3;
  const result = new Float32Array(n * 3);
  if (n === 0 || normals.length !== positions.length) return result;
  const groups = new Map<string, number>(), sums: number[] = [], groupOf = new Int32Array(n);
  const q = (v: number) => Math.round(v * 10_000);
  for (let i = 0; i < n; i++) {
    const key = `${q(positions[i * 3])},${q(positions[i * 3 + 1])},${q(positions[i * 3 + 2])}`;
    let g = groups.get(key);
    if (g === undefined) { g = groups.size; groups.set(key, g); sums.push(0, 0, 0); }
    sums[g * 3] += normals[i * 3]; sums[g * 3 + 1] += normals[i * 3 + 1]; sums[g * 3 + 2] += normals[i * 3 + 2];
    groupOf[i] = g;
  }
  for (let i = 0; i < n; i++) {
    const g = groupOf[i], x = sums[g * 3], y = sums[g * 3 + 1], z = sums[g * 3 + 2], l = Math.hypot(x, y, z);
    if (l > 0) { result[i * 3] = x / l; result[i * 3 + 1] = y / l; result[i * 3 + 2] = z / l; }
  }
  return result;
}

/** A bounding-box tree over a rigid primitive's triangles, in the primitive's own units (median split, 6 per leaf). */
export class RayTree {
  // per node: min3 max3 first count second
  private readonly boxes: Float32Array;
  private readonly links: Int32Array;
  private used = 0;
  private readonly tris: Int32Array;

  private constructor(triangles: number) {
    this.tris = new Int32Array(triangles);
    const nodes = Math.max(1, 2 * triangles);
    this.boxes = new Float32Array(nodes * 6);
    this.links = new Int32Array(nodes * 3);
  }

  static Build(positions: Float32Array, indices: Uint32Array): RayTree {
    const count = Math.floor(indices.length / 3), n = positions.length / 3;
    const tree = new RayTree(count);
    const mins = new Float32Array(count * 3), maxs = new Float32Array(count * 3), centers = new Float32Array(count * 3);
    for (let t = 0; t < count; t++) {
      tree.tris[t] = t;
      for (let k = 0; k < 3; k++) {
        let lo = Infinity, hi = -Infinity;
        for (let c = 0; c < 3; c++) { const v = indices[t * 3 + c]; const x = v < n ? positions[v * 3 + k] : 0; if (x < lo) lo = x; if (x > hi) hi = x; }
        mins[t * 3 + k] = lo; maxs[t * 3 + k] = hi; centers[t * 3 + k] = (lo + hi) / 2;
      }
    }
    if (count > 0) tree.Split(0, count, centers, mins, maxs);
    return tree;
  }

  private Split(first: number, count: number, centers: Float32Array, mins: Float32Array, maxs: Float32Array): number {
    const index = this.used++;
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    for (let i = first; i < first + count; i++) {
      const t = this.tris[i];
      for (let k = 0; k < 3; k++) { if (mins[t * 3 + k] < lo[k]) lo[k] = mins[t * 3 + k]; if (maxs[t * 3 + k] > hi[k]) hi[k] = maxs[t * 3 + k]; }
    }
    this.boxes.set([lo[0], lo[1], lo[2], hi[0], hi[1], hi[2]], index * 6);
    if (count <= 6) { this.links[index * 3] = first; this.links[index * 3 + 1] = count; return index; }
    const sx = hi[0] - lo[0], sy = hi[1] - lo[1], sz = hi[2] - lo[2];
    const axis = sx >= sy && sx >= sz ? 0 : sy >= sz ? 1 : 2;
    const part = Array.from(this.tris.subarray(first, first + count)).sort((a, b) => centers[a * 3 + axis] - centers[b * 3 + axis]);
    this.tris.set(part, first);
    const half = count >> 1;
    this.Split(first, half, centers, mins, maxs);
    this.links[index * 3 + 1] = 0;
    this.links[index * 3 + 2] = this.Split(first + half, count - half, centers, mins, maxs);
    return index;
  }

  /** The nearest triangle the ray meets closer than `best.Distance`, which it then holds; with anyHit the first one found. */
  Hit(positions: Float32Array, indices: Uint32Array, from: Vec3, dir: Vec3, best: { Distance: number }, anyHit: boolean): boolean {
    if (this.used === 0) return false;
    const inv = (v: number) => 1 / (Math.abs(v) < 1e-12 ? 1e-12 : v);
    const ix = inv(dir[0]), iy = inv(dir[1]), iz = inv(dir[2]);
    const stack = hitStack;
    let top = 0, found = false;
    stack[top++] = 0;
    const b = this.boxes, L = this.links;
    while (top > 0) {
      const at = stack[--top];
      // slab test
      let a = (b[at * 6] - from[0]) * ix, c = (b[at * 6 + 3] - from[0]) * ix;
      let enter = Math.min(a, c), leave = Math.max(a, c);
      a = (b[at * 6 + 1] - from[1]) * iy; c = (b[at * 6 + 4] - from[1]) * iy;
      enter = Math.max(enter, Math.min(a, c)); leave = Math.min(leave, Math.max(a, c));
      a = (b[at * 6 + 2] - from[2]) * iz; c = (b[at * 6 + 5] - from[2]) * iz;
      enter = Math.max(enter, Math.min(a, c), 0); leave = Math.min(leave, Math.max(a, c), best.Distance);
      if (enter > leave) continue;
      const count = L[at * 3 + 1];
      if (count > 0) {
        const first = L[at * 3], n = positions.length / 3;
        for (let i = first; i < first + count; i++) {
          const t3 = this.tris[i] * 3, ia = indices[t3], ib = indices[t3 + 1], ic = indices[t3 + 2];
          if (ia >= n || ib >= n || ic >= n) continue;
          const t = RayTriangle(from, dir, positions, ia, ib, ic);
          if (t > 0 && t < best.Distance) { best.Distance = t; found = true; if (anyHit) return true; }
        }
        continue;
      }
      // the first child follows its parent
      stack[top++] = L[at * 3 + 2];
      stack[top++] = at + 1;
    }
    return found;
  }
}
const hitStack = new Int32Array(128);

/** PNG / JPEG / WebP through CanvasKit's codecs, as unpremultiplied RGBA; undefined when not an image. */
export function DecodeImage(encoded: Uint8Array | undefined): Image3D | undefined {
  if (!encoded || encoded.length === 0) return undefined;
  const CK = Super.CK;
  const image = CK.MakeImageFromEncoded(encoded);
  if (!image) return undefined;
  try { return ImagePixels(image); } finally { image.delete(); }
}

/** A CanvasKit image's pixels as unpremultiplied RGBA; undefined when it has none to read. */
export function ImagePixels(image: { width(): number; height(): number; readPixels(x: number, y: number, info: object): Uint8Array | Float32Array | null }): Image3D | undefined {
  const CK = Super.CK;
  const w = image.width(), h = image.height();
  const px = image.readPixels(0, 0, { width: w, height: h, colorType: CK.ColorType.RGBA_8888, alphaType: CK.AlphaType.Unpremul, colorSpace: CK.ColorSpace.SRGB });
  return px instanceof Uint8Array ? { Rgba: px, Width: w, Height: h } : undefined;
}

const WHITE: Image3D = { Rgba: new Uint8Array([255, 255, 255, 255]), Width: 1, Height: 1 };

const MESHOPT_EXT = "EXT_meshopt_compression", MESHOPT_KHR = "KHR_meshopt_compression", BASISU = "KHR_texture_basisu";
/** Bounds the memory compressed, untrusted files may ask for (DrawnUI for Rust meshopt.rs). */
const MAX_EXPANSION = 256 * 1024 * 1024;

class GltfReader {
  private readonly buffers: Uint8Array[] = [];
  /** Images read as KTX2, and fallback images no texture uses any more (never fetched). */
  private readonly basis = new Set<number>();
  private readonly unused = new Set<number>();
  private readonly accessors: any[];
  private readonly views: any[];
  private readonly textures: any[];
  private animationIndex = 0;

  /** The material each primitive uses with the chosen finish, by mesh. */
  private readonly finish: number[][];

  constructor(private readonly root: any, private readonly bin: Uint8Array | undefined, private readonly resolve?: (uri: string) => Uint8Array | undefined, variant?: string) {
    this.accessors = root.accessors ?? [];
    this.views = root.bufferViews ?? [];
    this.textures = this.SelectBasis(root);
    this.finish = FinishPlan(root, variant);
  }

  /** KHR_texture_basisu (DrawnUI for Rust basis.rs select): the KTX2 image with a decoder, else the core fallback. */
  private SelectBasis(root: any): any[] {
    const textures: any[] = root.textures ?? [], count = (root.images ?? []).length;
    const required = (root.extensionsRequired ?? []).includes(BASISU);
    if (required && !Codecs3D.Ktx2) throw new Error(`${BASISU} needs a KTX2 decoder: set Codecs3D.Ktx2`);
    const out = textures.map((t, i) => {
      const ext = t?.extensions?.[BASISU];
      if (!ext) return t;
      const index = ext.source;
      if (!Number.isInteger(index) || index < 0 || index >= count) throw new Error(`${BASISU} texture ${i} has invalid image source`);
      const core = t.source;
      if (core !== undefined && (!Number.isInteger(core) || core < 0 || core >= count)) throw new Error(`invalid fallback source for texture ${i}`);
      if (Codecs3D.Ktx2) {
        if (core !== undefined && !this.basis.has(core)) this.unused.add(core);
        this.basis.add(index);
        this.unused.delete(index);
        return { ...t, source: index };
      }
      if (core === undefined) throw new Error(`${BASISU} texture ${i} has no fallback image: set Codecs3D.Ktx2`);
      if (!this.basis.has(index)) this.unused.add(index);
      return t;
    });
    // another texture can still use a skipped image; image indices stay as in the file
    for (const t of out) if (typeof t?.source === "number") this.unused.delete(t.source);
    return out;
  }

  /** A buffer with no data of its own whose views all decode from Meshopt (DrawnUI for Rust meshopt.rs placeholder). */
  private Placeholder(index: number): boolean {
    let used = false;
    for (const v of this.views) {
      const ext = v.extensions?.[MESHOPT_EXT] ?? v.extensions?.[MESHOPT_KHR];
      if ((v.buffer ?? 0) === index) { if (!ext) return false; used = true; }
      if (ext && ext.buffer === index) return false;
    }
    return used;
  }

  /** Meshopt views decoded into their buffers before anything reads them (DrawnUI for Rust meshopt.rs expand). */
  private ExpandMeshopt(): void {
    let budget = MAX_EXPANSION;
    const owned = new Set<number>();
    this.views.forEach((view: any, i: number) => {
      const khr = view.extensions?.[MESHOPT_KHR], old = view.extensions?.[MESHOPT_EXT];
      if (khr && old) throw new Error(`ambiguous meshopt view ${i}`);
      const ext = khr ?? old;
      if (!ext) return;
      const name = khr ? MESHOPT_KHR : MESHOPT_EXT;
      const fail = (why: string) => new Error(`${name} view ${i}: ${why}`);
      const number = (key: string) => { const v = ext[key]; if (!Number.isInteger(v) || v < 0) throw fail(key); return v as number; };
      const start = ext.byteOffset === undefined ? 0 : number("byteOffset");
      const length = number("byteLength"), stride = number("byteStride"), count = number("count");
      const viewLength = view.byteLength ?? 0;
      if (count === 0 || stride === 0 || stride > 256 || count * stride !== viewLength || (view.byteStride !== undefined && view.byteStride !== stride)) throw fail("inconsistent stride or count");
      const src = number("buffer"), dst = view.buffer ?? 0, offset = view.byteOffset ?? 0;
      const total = this.root.buffers?.[dst]?.byteLength ?? 0;
      if (offset + viewLength > total) throw fail("decoded range exceeds buffer");
      budget -= viewLength;
      if (budget < 0) throw fail("decoded size limit");
      const input = this.buffers[src]?.subarray(start, start + length);
      if (!input || input.length < length) throw fail("truncated compressed data");
      const mode = ext.mode;
      if (typeof mode !== "string") throw fail("missing mode");
      const filter = ext.filter ?? "NONE";
      if (typeof filter !== "string") throw fail("invalid filter");
      if (mode === "TRIANGLES" && count % 3 !== 0) throw fail("incomplete triangle");
      if (!["ATTRIBUTES", "TRIANGLES", "INDICES"].includes(mode) || (mode === "ATTRIBUTES" && stride % 4 !== 0) || (mode !== "ATTRIBUTES" && stride !== 2 && stride !== 4)) throw fail("invalid mode");
      if (!["NONE", "OCTAHEDRAL", "QUATERNION", "EXPONENTIAL", "COLOR"].includes(filter) || (filter === "COLOR" && !khr) || (filter !== "NONE" && mode !== "ATTRIBUTES")) throw fail("invalid filter");
      if (!Codecs3D.Meshopt) throw fail("needs a Meshopt decoder: set Codecs3D.Meshopt (meshoptimizer's MeshoptDecoder.decodeGltfBuffer)");
      // the app's own bytes are never written: a buffer is copied before its first decoded view
      if (!owned.has(dst)) { this.buffers[dst] = this.buffers[dst].slice(); owned.add(dst); }
      const out = new Uint8Array(viewLength);
      try { Codecs3D.Meshopt(out, count, stride, input, mode, filter); } catch (e) { throw fail(`could not decode (${(e as Error).message})`); }
      this.buffers[dst].set(out, offset);
    });
  }

  /** An external file of the asset by its URI: a data: URI, else what the app resolves. */
  private Resource(uri: string): Uint8Array {
    if (uri.startsWith("data:")) { const d = DataUri(uri); if (!d) throw new Error("expected base64 glTF data URI"); return d; }
    const d = this.resolve?.(uri);
    if (!d) throw new Error(`missing glTF resource ${uri} (provide it with FromGltf's resolve)`);
    return d;
  }

  Read(): Scene3D {
    (this.root.buffers ?? []).forEach((b: any, i: number) => {
      // a buffer Meshopt fills (no data of its own): zeros of its declared size
      if (b.uri === undefined && (i > 0 || !this.bin) && this.Placeholder(i)) {
        if ((b.byteLength ?? 0) > MAX_EXPANSION) throw new Error("placeholder size limit");
        this.buffers.push(new Uint8Array(b.byteLength ?? 0));
        return;
      }
      const data = b.uri === undefined ? this.bin : this.Resource(b.uri);
      if (!data) throw new Error("no binary chunk");
      if (data.length < (b.byteLength ?? 0)) throw new Error(`glTF buffer ${i} needs ${b.byteLength} bytes, got ${data.length}`);
      this.buffers.push(data);
    });
    this.views.forEach((v: any, i: number) => {
      const buffer = this.root.buffers?.[v.buffer ?? 0];
      if (!buffer || (v.byteOffset ?? 0) + (v.byteLength ?? 0) > (buffer.byteLength ?? 0)) throw new Error(`glTF buffer view ${i} exceeds declared buffer`);
    });
    this.ExpandMeshopt();
    this.ValidateRanges();
    const scene = new Scene3D();
    const named = this.root.scenes?.[this.root.scene ?? 0]?.name;
    if (typeof named === "string") scene.Name = named;
    scene.Images = (this.root.images ?? []).map((i: any, k: number) => (this.unused.has(k) ? WHITE : this.ReadImage(i, this.basis.has(k))));
    scene.Materials = (this.root.materials ?? []).map((m: any) => this.ReadMaterial(m));
    scene.Meshes = (this.root.meshes ?? []).map((m: any, i: number) => this.ReadMesh(m, i));
    scene.Skins = (this.root.skins ?? []).map((s: any) => this.ReadSkin(s));
    const nodes: any[] = this.root.nodes ?? [];
    scene.Nodes = nodes.map((n) => this.ReadNode(n));
    nodes.forEach((n, i) => { for (const c of n.children ?? []) if (c >= 0 && c < scene.Nodes.length && c !== i) scene.Nodes[c].Parent = i; });
    const baseMeshes = scene.Meshes.slice();
    this.BakeMorphs(scene, nodes);
    scene.Animations = (this.root.animations ?? []).map((a: any) => this.ReadAnimation(a, nodes));
    this.LoadClips(scene, nodes, baseMeshes);
    scene.Finish();
    return scene;
  }

  private ReadImage(image: any, ktx2 = false): Image3D {
    let encoded: Uint8Array | undefined;
    if (typeof image.bufferView === "number") { const v = this.View(image.bufferView); encoded = v.Bytes.subarray(v.Offset, v.Offset + v.Length); }
    else if (typeof image.uri === "string") {
      if (ktx2 || image.uri.startsWith("data:")) encoded = image.uri.startsWith("data:") ? DataUri(image.uri) : this.Resource(image.uri);
      else {
        const decoded = DecodeImage(this.Resource(image.uri));
        if (!decoded) throw new Error(`cannot decode glTF image ${image.uri}`);
        return decoded;
      }
    }
    if (ktx2) {
      const decoded = encoded ? Codecs3D.Ktx2!(encoded) : undefined;
      if (!decoded || decoded.Width < 1 || decoded.Height < 1 || decoded.Rgba.length !== decoded.Width * decoded.Height * 4) throw new Error(`invalid or unsupported ${BASISU} image ${image.uri ?? ""}`.trim());
      return decoded;
    }
    return DecodeImage(encoded) ?? WHITE;
  }

  /** Every accessor (and its sparse parts) inside its buffer view, checked before any geometry is read. */
  private ValidateRanges(): void {
    const SIZE: Record<number, number> = { 5120: 1, 5121: 1, 5122: 2, 5123: 2, 5125: 4, 5126: 4 };
    const COMPONENTS: Record<string, number> = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT2: 4, MAT3: 9, MAT4: 16 };
    this.accessors.forEach((a: any, i: number) => {
      const size = (SIZE[a.componentType ?? 5126] ?? 4) * (COMPONENTS[a.type] ?? 1);
      const check = (viewIndex: number, offset: number, count: number, elementSize: number) => {
        const view = this.views[viewIndex];
        if (!view) throw new Error(`glTF accessor ${i} outside view ${viewIndex}`);
        const stride = view.byteStride ?? elementSize;
        if (stride < elementSize || (count > 0 && (count - 1) * stride + offset + elementSize > (view.byteLength ?? 0))) throw new Error(`glTF accessor ${i} outside view ${viewIndex}`);
      };
      if (typeof a.bufferView === "number") check(a.bufferView, a.byteOffset ?? 0, a.count ?? 0, size);
      const sparse = a.sparse;
      if (sparse) {
        if (sparse.count > a.count || a.count * size > 256 * 1024 * 1024) throw new Error(`invalid or oversized sparse accessor ${i}`);
        check(sparse.indices.bufferView, sparse.indices.byteOffset ?? 0, sparse.count, SIZE[sparse.indices.componentType] ?? 4);
        check(sparse.values.bufferView, sparse.values.byteOffset ?? 0, sparse.count, size);
      }
    });
  }

  /** The image a texture info points to, -1 when none. */
  private ImageOf(info: any): number {
    const texture = info?.index;
    return typeof texture === "number" && texture >= 0 && texture < this.textures.length && typeof this.textures[texture].source === "number" ? this.textures[texture].source : -1;
  }

  private ReadMaterial(m: any): Material3D {
    const pbr = m.pbrMetallicRoughness ?? {};
    const c = pbr.baseColorFactor;
    const ext = m.extensions ?? {};
    const num = (v: unknown, d: number) => (typeof v === "number" && Number.isFinite(v) ? v : d);
    const clamp01 = (v: number) => Math.min(Math.max(v, 0), 1);
    const image = (info: any) => { const i = this.ImageOf(info); return i >= 0 ? i : undefined; };
    const normal = image(m.normalTexture), occlusion = image(m.occlusionTexture);
    const e = Array.isArray(m.emissiveFactor) && m.emissiveFactor.length === 3 ? m.emissiveFactor : [0, 0, 0];
    const strength = num(ext.KHR_materials_emissive_strength?.emissiveStrength, 1);
    const coat = ext.KHR_materials_clearcoat, aniso = ext.KHR_materials_anisotropy;
    const transmission: [number, number, number] = [
      clamp01(num(ext.KHR_materials_transmission?.transmissionFactor, 0)),
      Math.max(num(ext.KHR_materials_ior?.ior, 1.5), 1),
      Math.max(num(ext.KHR_materials_volume?.thicknessFactor, 0), 0),
    ];
    const maps: Maps3D = {
      Normal: normal === undefined ? undefined : [normal, num(m.normalTexture.scale, 1)],
      MetalRough: image(pbr.metallicRoughnessTexture),
      Metallic: num(pbr.metallicFactor, 1),
      Emissive: [e[0] * strength, e[1] * strength, e[2] * strength],
      EmissiveMap: image(m.emissiveTexture),
      Occlusion: occlusion === undefined ? undefined : [occlusion, num(m.occlusionTexture.strength, 1)],
      Clearcoat: coat ? [clamp01(num(coat.clearcoatFactor, 0)), clamp01(num(coat.clearcoatRoughnessFactor, 0))] : [0, 0],
      Anisotropy: aniso ? [clamp01(num(aniso.anisotropyStrength, 0)), num(aniso.anisotropyRotation, 0)] : [0, 0],
      Transmission: transmission,
    };
    return {
      Name: m.name ?? "",
      DoubleSided: m.doubleSided === true,
      // seen-through surfaces draw with the blended ones, over what is behind them
      Blend: m.alphaMode === "BLEND" || transmission[0] > 0,
      Mask: m.alphaMode === "MASK" ? num(m.alphaCutoff, 0.5) : undefined,
      Maps: maps,
      Unlit: m.extensions?.KHR_materials_unlit !== undefined,
      Color: Array.isArray(c) && c.length === 4 ? [c[0], c[1], c[2], c[3]] : [1, 1, 1, 1],
      Roughness: typeof pbr.roughnessFactor === "number" ? Math.min(Math.max(pbr.roughnessFactor, 0), 1) : 1,
      Texture: this.ImageOf(pbr.baseColorTexture),
    };
  }

  private ReadMesh(mesh: any, meshIndex: number): Primitive3D[] {
    const result: Primitive3D[] = [];
    let k = -1;
    for (const p of mesh.primitives ?? []) {
      k++;
      if ((p.mode ?? 4) !== 4 || !p.attributes || typeof p.attributes.POSITION !== "number") continue;
      const a = p.attributes;
      const primitive = new Primitive3D();
      primitive.Positions = this.Accessor(a.POSITION, 3);
      const n = primitive.VertexCount;
      primitive.Normals = typeof a.NORMAL === "number" ? this.Accessor(a.NORMAL, 3) : new Float32Array(0);
      if (typeof a.TANGENT === "number") { const t = this.Accessor(a.TANGENT, 4); if (t.length === n * 4) primitive.Tangents = t; }
      if (typeof a.COLOR_0 === "number") primitive.Colors = this.VertexColors(a.COLOR_0, n);
      if (primitive.Normals.length !== n * 3) { primitive.Normals = new Float32Array(n * 3); for (let i = 0; i < n; i++) primitive.Normals[i * 3 + 1] = 1; }
      const material = this.finish[meshIndex]?.[k] ?? (typeof p.material === "number" ? p.material : -1);
      const uv = BaseColorUv(this.root.materials?.[material]);
      const set = a[`TEXCOORD_${uv.Set}`];
      if (typeof set !== "number" && uv.Set !== 0) throw new Error(`missing TEXCOORD_${uv.Set}`);
      primitive.Uvs = typeof set === "number" ? this.Accessor(set, 2) : new Float32Array(n * 2);
      if (typeof set === "number" && primitive.Uvs.length !== n * 2) throw new Error("UV count differs from POSITION");
      if (primitive.Uvs.length !== n * 2) primitive.Uvs = new Float32Array(n * 2);
      const [ma, mb, mc, md, mu, mv] = uv.M;
      if (ma !== 1 || mb !== 0 || mc !== 0 || md !== 1 || mu !== 0 || mv !== 0) {
        for (let i = 0; i < n; i++) {
          const x = primitive.Uvs[i * 2], y = primitive.Uvs[i * 2 + 1];
          primitive.Uvs[i * 2] = ma * x + mb * y + mu; primitive.Uvs[i * 2 + 1] = mc * x + md * y + mv;
        }
      }
      if (typeof a.JOINTS_0 === "number" && typeof a.WEIGHTS_0 === "number") {
        const j = this.Accessor(a.JOINTS_0, 4), w = this.Accessor(a.WEIGHTS_0, 4);
        if (j.length === n * 4 && w.length === n * 4) { primitive.Joints = j; primitive.Weights = w; }
      }
      if (typeof p.indices === "number") primitive.Indices = Uint32Array.from(this.Accessor(p.indices, 1));
      else { primitive.Indices = new Uint32Array(n); for (let i = 0; i < n; i++) primitive.Indices[i] = i; }
      primitive.Material = material;
      result.push(primitive);
    }
    return result;
  }

  /** The primitives of a glTF mesh this reader keeps (triangles with positions), in order. */
  private Triangles(mesh: any): any[] {
    return (mesh?.primitives ?? []).filter((p: any) => (p.mode ?? 4) === 4 && p.attributes && typeof p.attributes.POSITION === "number");
  }

  /** A morph target attribute's deltas (VEC3 floats, one per vertex); undefined when the target has none. */
  private Deltas(index: unknown, count: number): Float32Array | undefined {
    if (typeof index !== "number") return undefined;
    const a = this.accessors[index];
    if (!a || a.count !== count || a.type !== "VEC3" || (a.componentType ?? 5126) !== 5126) throw new Error(`invalid morph accessor ${index}`);
    return this.Accessor(index, 3);
  }

  /**
   * Bakes the morph weights a node rests with into a mesh of its own (DrawnUi.Rust morph.rs bake): nodes with the same
   * mesh and weights share it, a base mesh no node uses any more is emptied.
   */
  private BakeMorphs(scene: Scene3D, nodes: any[]): void {
    const variants = new Map<string, number>();
    let budget = 256 * 1024 * 1024;
    nodes.forEach((n, ni) => {
      if (typeof n.mesh !== "number") return;
      const mesh = this.root.meshes?.[n.mesh];
      const weights: number[] | undefined = n.weights ?? mesh?.weights;
      if (!Array.isArray(weights) || weights.every((w) => w === 0)) return;
      const key = `${n.mesh}|${weights.join(",")}`;
      const known = variants.get(key);
      if (known !== undefined) { scene.Nodes[ni].Mesh = known; return; }
      const sources = this.Triangles(mesh), base = scene.Meshes[n.mesh];
      if (sources.length !== base.length) throw new Error("missing morph base mesh");
      const shape = base.map((b, k) => {
        budget -= b.Positions.length / 3 * 128 + b.Indices.length * 4;
        if (budget < 0) throw new Error("morph variants exceed memory budget");
        const targets: any[] = sources[k].targets ?? [];
        if (targets.length !== weights.length) throw new Error("morph weight count mismatch");
        const p = Object.assign(new Primitive3D(), b, { Positions: b.Positions.slice(), Normals: b.Normals.slice(), Tangents: b.Tangents.slice(), Tree: undefined, OutlineNormals: undefined });
        const count = p.VertexCount;
        targets.forEach((t, j) => {
          const w = weights[j];
          if (w === 0) return;
          for (const [attr, dst] of [[t.POSITION, p.Positions], [t.NORMAL, p.Normals]] as const) {
            const d = this.Deltas(attr, count);
            if (!d) continue;
            for (let i = 0; i < d.length; i++) { dst[i] += d[i] * w; if (!Number.isFinite(dst[i])) throw new Error("non-finite morph result"); }
          }
          // tangent deltas are xyz; the tangents keep their w (the bitangent's sign)
          const dt = p.Tangents.length ? this.Deltas(t.TANGENT, count) : undefined;
          if (dt) for (let v = 0; v < count; v++) for (let c = 0; c < 3; c++) p.Tangents[v * 4 + c] += dt[v * 3 + c] * w;
        });
        for (let v = 0; v < count; v++) {
          const at = v * 3, l = Math.hypot(p.Normals[at], p.Normals[at + 1], p.Normals[at + 2]);
          if (l > 0) { p.Normals[at] /= l; p.Normals[at + 1] /= l; p.Normals[at + 2] /= l; }
        }
        for (let v = 0; v < p.Tangents.length / 4; v++) {
          const at = v * 4, l = Math.hypot(p.Tangents[at], p.Tangents[at + 1], p.Tangents[at + 2]);
          if (l > 0) { p.Tangents[at] /= l; p.Tangents[at + 1] /= l; p.Tangents[at + 2] /= l; }
        }
        return p;
      });
      scene.Nodes[ni].Mesh = scene.Meshes.length;
      variants.set(key, scene.Meshes.length);
      scene.Meshes.push(shape);
    });
    if (variants.size === 0) return;
    // base meshes every node now replaces are not uploaded
    const replaced = new Set([...variants.keys()].map((k) => Number(k.split("|")[0])));
    for (const node of scene.Nodes) replaced.delete(node.Mesh);
    for (const i of replaced) scene.Meshes[i] = [];
  }

  /** The deltas of animated morph targets as GPU texels, and each animated node's rest weights (DrawnUi.Rust morph.rs Clips). */
  private LoadClips(scene: Scene3D, nodes: any[], baseMeshes: Primitive3D[][]): void {
    let budget = 128 * 1024 * 1024;
    for (const a of scene.Animations) for (const c of a.Channels) {
      if (c.Path !== ChannelPath.Weights) continue;
      const source = nodes[c.Node], mesh = this.root.meshes?.[source?.mesh];
      if (!mesh) throw new Error("morph channel without mesh");
      const primitives = this.Triangles(mesh);
      const count = primitives[0]?.targets?.length ?? 0;
      if (count < 1 || count > 8) throw new Error("expected 1..8 morph targets and matching animation output");
      const rest: number[] = source.weights ?? mesh.weights ?? new Array(count).fill(0);
      if (rest.length !== count) throw new Error("invalid morph defaults");
      scene.MorphRest.set(c.Node, Float32Array.from(rest));
      const id = scene.Nodes[c.Node].Mesh;
      primitives.forEach((src, pi) => {
        const key = `${id}:${pi}`;
        if (scene.MorphSurfaces.has(key)) return;
        const p = scene.Meshes[id]?.[pi] ?? baseMeshes[source.mesh]?.[pi];
        if (!p) throw new Error("missing animation base");
        const n = p.VertexCount;
        if (n === 0 || n > (2048 * 2048) / (count * 3) || (src.targets?.length ?? 0) !== count) throw new Error("invalid or oversized morph surface");
        budget -= n * count * 48;
        if (budget < 0) throw new Error("morph stream budget exceeded");
        const data = new Float32Array(n * count * 3 * 4);
        (src.targets as any[]).forEach((t, j) => {
          [t.POSITION, t.NORMAL, t.TANGENT].forEach((attr, k) => {
            const d = k === 2 && typeof attr === "number" && this.accessors[attr]?.type !== "VEC3" ? undefined : this.Deltas(attr, n);
            if (!d) return;
            for (let v = 0; v < n; v++) data.set(d.subarray(v * 3, v * 3 + 3), ((v * count + j) * 3 + k) * 4);
          });
        });
        scene.MorphSurfaces.set(key, data);
      });
    }
  }

  private ReadSkin(skin: any): Skin3D {
    const joints: number[] = skin.joints ?? [];
    const inverse = new Float32Array(joints.length * 16);
    for (let i = 0; i < joints.length; i++) inverse[i * 16] = inverse[i * 16 + 5] = inverse[i * 16 + 10] = inverse[i * 16 + 15] = 1;
    if (typeof skin.inverseBindMatrices === "number") {
      const values = this.Accessor(skin.inverseBindMatrices, 16);
      inverse.set(values.subarray(0, Math.min(values.length, inverse.length)));
    }
    return { Joints: joints, InverseBind: inverse };
  }

  private ReadNode(n: any): Node3D {
    const rest = new Float32Array([0, 0, 0, 0, 0, 0, 1, 1, 1, 1]);
    if (Array.isArray(n.matrix) && n.matrix.length === 16) {
      const d = Decompose(n.matrix);
      rest.set(d.T, 0); rest.set(d.R, 3); rest.set(d.S, 7);
    } else {
      if (Array.isArray(n.translation) && n.translation.length === 3) rest.set(n.translation, 0);
      if (Array.isArray(n.rotation) && n.rotation.length === 4) rest.set(QuatNormalize(n.rotation as Quat), 3);
      if (Array.isArray(n.scale) && n.scale.length === 3) rest.set(n.scale, 7);
    }
    return { Name: n.name ?? "", Parent: -1, Mesh: typeof n.mesh === "number" ? n.mesh : -1, Skin: typeof n.skin === "number" ? n.skin : -1, Rest: rest };
  }

  private ReadAnimation(a: any, nodes: any[]): Animation3D {
    const index = ++this.animationIndex;
    const samplers: any[] = a.samplers ?? [];
    let duration = 0;
    const channels: Channel3D[] = [];
    for (const c of a.channels ?? []) {
      const sampler = samplers[c.sampler];
      const node = c.target?.node;
      if (!sampler || typeof node !== "number" || node < 0) continue;
      const path = c.target.path;
      const kind = path === "translation" ? ChannelPath.Translation : path === "rotation" ? ChannelPath.Rotation : path === "scale" ? ChannelPath.Scale : path === "weights" ? ChannelPath.Weights : -1;
      if (kind < 0 || typeof sampler.input !== "number" || typeof sampler.output !== "number") continue;
      // weights: one value per morph target of the node's mesh
      const width = kind === ChannelPath.Rotation ? 4 : kind === ChannelPath.Weights ? (this.Triangles(this.root.meshes?.[nodes[node]?.mesh])[0]?.targets?.length ?? 0) : 3;
      if (width === 0) continue;
      const interpolation = sampler.interpolation ?? "LINEAR";
      const times = this.Accessor(sampler.input, 1);
      if (times.length > 0) duration = Math.max(duration, times[times.length - 1]);
      let values = kind === ChannelPath.Weights ? this.Accessor(sampler.output, 1) : this.Accessor(sampler.output, width);
      if (interpolation === "CUBICSPLINE") {
        // keys hold (in tangent, value, out tangent): keep the values
        const kept = new Float32Array(values.length / 3);
        for (let k = 0; (k + 1) * width * 3 <= values.length; k++) kept.set(values.subarray(k * width * 3 + width, k * width * 3 + 2 * width), k * width);
        values = kept;
      }
      channels.push({ Node: node, Path: kind as ChannelPath, Step: interpolation === "STEP", Times: times, Values: values });
    }
    return { Name: a.name ?? `Animation ${index}`, Duration: duration, Channels: channels };
  }

  private View(index: number): { Bytes: Uint8Array; Offset: number; Length: number; Stride: number } {
    const v = this.views[index];
    if (!v) throw new Error(`no buffer view ${index}`);
    const bytes = this.buffers[v.buffer ?? 0];
    if (!bytes) throw new Error(`no buffer ${v.buffer}`);
    const offset = v.byteOffset ?? 0, length = v.byteLength ?? 0;
    if (offset < 0 || length < 0 || offset + length > bytes.length) throw new Error(`buffer view ${index} out of its buffer`);
    return { Bytes: bytes, Offset: offset, Length: length, Stride: v.byteStride ?? 0 };
  }

  /** An accessor as floats, `width` per element (normalized integers mapped to 0..1 / -1..1). */
  /** COLOR_0: float, or byte / short as parts of their range (glTF requires them normalized), RGB with alpha 1 or RGBA (DrawnUI for Rust 7c872f9). */
  private VertexColors(index: number, n: number): Float32Array {
    const a = this.accessors[index];
    const rgb = a?.type === "VEC3";
    if (!a || (!rgb && a.type !== "VEC4") || a.count !== n || ![5121, 5123, 5126].includes(a.componentType ?? 5126)) throw new Error("Invalid COLOR_0");
    const c = this.Accessor(index, 4);
    const scale = a.normalized === true ? 1 : a.componentType === 5121 ? 1 / 255 : a.componentType === 5123 ? 1 / 65535 : 1;
    for (let i = 0; i < c.length; i++) c[i] = rgb && i % 4 === 3 ? 1 : c[i] * scale;
    return c;
  }

  private Accessor(index: number, width: number): Float32Array {
    const a = this.accessors[index];
    if (!a) throw new Error(`no accessor ${index}`);
    const count = a.count ?? 0;
    const components = ({ SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT2: 4, MAT3: 9, MAT4: 16 } as Record<string, number>)[a.type] ?? 1;
    const kind = a.componentType ?? 5126, normalized = a.normalized === true;
    const result = new Float32Array(count * width);
    if (typeof a.bufferView === "number") this.ReadElements(this.View(a.bufferView), a.byteOffset ?? 0, kind, normalized, components, width, count, index, result);
    const sparse = a.sparse;
    if (sparse) {
      // sparse substitutions over the base (zeros without a buffer view)
      const indices = new Float32Array(sparse.count);
      this.ReadElements(this.View(sparse.indices.bufferView), sparse.indices.byteOffset ?? 0, sparse.indices.componentType, false, 1, 1, sparse.count, index, indices);
      const values = new Float32Array(sparse.count * width);
      this.ReadElements(this.View(sparse.values.bufferView), sparse.values.byteOffset ?? 0, kind, normalized, components, width, sparse.count, index, values);
      for (let i = 0; i < sparse.count; i++) {
        const at = indices[i];
        if (at >= 0 && at < count) result.set(values.subarray(i * width, i * width + width), at * width);
      }
    }
    return result;
  }

  private ReadElements(v: { Bytes: Uint8Array; Offset: number; Length: number; Stride: number }, byteOffset: number, kind: number, normalized: boolean, components: number, width: number, count: number, index: number, result: Float32Array): void {
    const size = kind === 5120 || kind === 5121 ? 1 : kind === 5122 || kind === 5123 ? 2 : 4;
    const stride = v.Stride || size * components;
    const start = v.Offset + byteOffset;
    const take = Math.min(width, components);
    const dv = new DataView(v.Bytes.buffer, v.Bytes.byteOffset, v.Bytes.byteLength);
    const end = v.Offset + v.Length;
    for (let i = 0; i < count; i++) {
      const at = start + i * stride;
      if (at + size * take > end) throw new Error(`accessor ${index} out of its buffer view`);
      for (let c = 0; c < take; c++) {
        const o = at + c * size;
        let x: number;
        switch (kind) {
          case 5120: x = dv.getInt8(o); if (normalized) x = Math.max(x / 127, -1); break;
          case 5121: x = dv.getUint8(o); if (normalized) x /= 255; break;
          case 5122: x = dv.getInt16(o, true); if (normalized) x = Math.max(x / 32767, -1); break;
          case 5123: x = dv.getUint16(o, true); if (normalized) x /= 65535; break;
          case 5125: x = dv.getUint32(o, true); break;
          default: x = dv.getFloat32(o, true);
        }
        result[i * width + c] = x;
      }
    }
  }
}

/** data:...;base64, contents; undefined when not a base64 data URI. */
export function DataUri(uri: string): Uint8Array | undefined {
  if (!uri.startsWith("data:")) return undefined;
  const at = uri.indexOf(";base64,");
  if (at < 0) return undefined;
  try { const s = atob(uri.slice(at + 8)); const b = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) b[i] = s.charCodeAt(i); return b; }
  catch { return undefined; }
}

/** The finishes of KHR_materials_variants, in the author's order; a name given twice is an error. */
export function VariantList(root: any): string[] {
  const ext = root?.extensions?.KHR_materials_variants;
  if (!ext) return [];
  if (!Array.isArray(ext.variants)) throw new Error("invalid variants");
  const seen = new Set<string>();
  return ext.variants.map((v: any) => {
    if (typeof v?.name !== "string") throw new Error("missing variant name");
    if (seen.has(v.name)) throw new Error(`ambiguous variant ${v.name}`);
    seen.add(v.name);
    return v.name;
  });
}

/**
 * The material each primitive uses with the finish `variant` (DrawnUi.Rust finishes.rs plan), by mesh; undefined variant
 * = the file's materials. Throws for an unknown finish or a broken mapping.
 */
function FinishPlan(root: any, variant: string | undefined): number[][] {
  const list = VariantList(root), materials = root.materials?.length ?? 0;
  const chosen = variant === undefined ? -1 : list.indexOf(variant);
  if (variant !== undefined && chosen < 0) throw new Error(`unknown variant ${variant}`);
  return (root.meshes ?? []).map((mesh: any) => (mesh.primitives ?? []).map((p: any) => {
    let material = typeof p.material === "number" ? p.material : -1;
    const ext = p.extensions?.KHR_materials_variants;
    if (ext) {
      if (!Array.isArray(ext.mappings)) throw new Error("invalid mappings");
      const assigned = new Set<number>();
      for (const m of ext.mappings) {
        if (!Number.isInteger(m.material) || m.material < 0 || m.material >= materials) throw new Error("invalid variant material");
        if (!Array.isArray(m.variants)) throw new Error("missing variants");
        for (const v of m.variants) {
          if (!Number.isInteger(v) || v < 0 || v >= list.length) throw new Error("invalid variant index");
          if (assigned.has(v)) throw new Error("duplicate variant mapping");
          assigned.add(v);
          if (v === chosen) material = m.material;
        }
      }
    }
    return material;
  }));
}

/** The base color texture's UV set and its KHR_texture_transform as [a, b, c, d, u, v]: (a x + b y + u, c x + d y + v). */
function BaseColorUv(material: any): { Set: number; M: [number, number, number, number, number, number] } {
  const t = material?.pbrMetallicRoughness?.baseColorTexture;
  let set = Number.isInteger(t?.texCoord) ? t.texCoord : 0;
  const e = t?.extensions?.KHR_texture_transform;
  if (!e) return { Set: set, M: [1, 0, 0, 1, 0, 0] };
  if (typeof e !== "object") throw new Error("invalid UV transform");
  const num = (v: unknown) => { if (typeof v !== "number" || !Number.isFinite(v)) throw new Error("invalid UV component"); return v; };
  const pair = (key: string, d: number): [number, number] => {
    const v = e[key];
    if (v === undefined) return [d, d];
    if (!Array.isArray(v) || v.length !== 2) throw new Error("expected UV pair");
    return [num(v[0]), num(v[1])];
  };
  const [x, y] = pair("scale", 1), [u, v] = pair("offset", 0);
  const r = e.rotation === undefined ? 0 : num(e.rotation), sn = Math.sin(r), cs = Math.cos(r);
  if (e.texCoord !== undefined) { if (!Number.isInteger(e.texCoord) || e.texCoord < 0) throw new Error("invalid texCoord"); set = e.texCoord; }
  return { Set: set, M: [x * cs, -y * sn, x * sn, y * cs, u, v] };
}
