// Snow, rain, confetti, fire and smoke (Particles on SkiaModel3D and SkiaScene3D), as DrawnUI for Rust's particles.rs and
// DrawnUi.Net's Particles3D: many small shapes falling through a box, placed every frame on the GPU from time alone, as
// games do weather. One mesh holds them all, one quad each, known by its texture coordinate; a movement slot places it
// (fall, wind, sway, wrapping inside the box) and turns it to the camera (a flake) or along its fall (a drop), confetti
// also flipping and spinning, and an alpha slot shapes it and fades it in at the top, out at the bottom and at the sides it
// wraps over. No state per particle, two vectors per frame from the CPU.
import { Invert, Normalize, TransformDir, type Mat4, type Vec3 } from "./math";
import type { MaterialOverride, Scene3D } from "./scene";
import { Mesh3D, Model3D } from "./shapes";
import { Slot } from "./sksl";

/** What falls. */
export enum ParticleKind {
  /** Flakes drifting down, swaying. */
  Snow,
  /** Thin streaks falling fast, leaning with the wind. */
  Rain,
  /** Strips of colored paper fluttering down, flipping and spinning. */
  Confetti,
  /** Flames rising from the bottom of the box, turning to smoke near its top. */
  Fire,
  /** Puffs rising from the bottom of the box, growing and thinning out. */
  Smoke,
}

/** Kinds one control draws at once (Particles3D.And); more are left out, with a log. */
export const MAX_PARTICLE_KINDS = 8;

/**
 * Snow, rain, confetti, fire or smoke over a 3D control (Particles): how many, where, how fast, the wind. Units are the
 * scene's own (a model's units; a layer's points). By default the particles fill the box around the scene, raised a quarter
 * of its height, and their size and speed follow that box: give Area, Size and Speed to set them. Immutable: each setter
 * returns a new set.
 */
export class Particles3D {
  private constructor(
    readonly Kind: ParticleKind,
    readonly Count: number,
    private readonly color: string,
    private readonly opacity: number,
    private readonly area?: [Vec3, Vec3],
    private readonly speed?: number,
    private readonly wind: [number, number] = [0, 0],
    private readonly size?: number,
    /** Other kinds drawn with these (And), each with its own settings. */
    private readonly more: readonly Particles3D[] = [],
  ) {}

  private With(change: Partial<{ color: string; opacity: number; area: [Vec3, Vec3]; speed: number; wind: [number, number]; size: number; more: readonly Particles3D[] }>): Particles3D {
    const c = { color: this.color, opacity: this.opacity, area: this.area, speed: this.speed, wind: this.wind, size: this.size, more: this.more, ...change };
    return new Particles3D(this.Kind, this.Count, c.color, c.opacity, c.area, c.speed, c.wind, c.size, c.more);
  }

  /** `count` snowflakes, white. */
  static Snow(count: number): Particles3D { return new Particles3D(ParticleKind.Snow, count, "#FFFFFF", 0.95); }
  /** `count` raindrops, pale blue grey streaks. */
  static Rain(count: number): Particles3D { return new Particles3D(ParticleKind.Rain, count, "#BECDE1", 0.45); }
  /** `count` strips of paper in bright colors (pink, yellow, green, blue, violet). */
  static Confetti(count: number): Particles3D { return new Particles3D(ParticleKind.Confetti, count, "#FFFFFF", 1); }
  /** `count` flames rising from the bottom of the box, narrowing as they climb and turning to dark smoke near the top; they glow in the dark. */
  static Fire(count: number): Particles3D { return new Particles3D(ParticleKind.Fire, count, "#000000", 0.9); }
  /** `count` puffs of grey smoke rising from the bottom of the box, growing and thinning out; Color tints them. */
  static Smoke(count: number): Particles3D { return new Particles3D(ParticleKind.Smoke, count, "#96969B", 0.45); }

  /** Draws `other` together with these (fire and smoke, rain and snow), each with its own settings. Up to MAX_PARTICLE_KINDS sets. */
  And(other: Particles3D): Particles3D { return this.With({ more: [...this.more, other.With({ more: [] }), ...other.more] }); }
  /** The box they fall through (fire and smoke rise from the footprint of its bottom), lowest corner and highest. */
  Area(min: Vec3, max: Vec3): Particles3D { return this.With({ area: [min, max] }); }
  /** How fast they fall, units per second (each particle a little faster or slower). */
  Speed(unitsPerSecond: number): Particles3D { return this.With({ speed: Math.max(0, unitsPerSecond) }); }
  /** The wind along x and z, units per second: snow drifts with it, rain leans into it. */
  Wind(x: number, z: number): Particles3D { return this.With({ wind: [x, z] }); }
  /** A flake's width or a drop's length, in units. */
  Size(units: number): Particles3D { return this.With({ size: Math.max(0, units) }); }
  Color(color: string): Particles3D { return this.With({ color }); }
  /** 0 to 1. */
  Opacity(opacity: number): Particles3D { return this.With({ opacity: Math.min(Math.max(opacity, 0), 1) }); }

  /** These and the sets joined with And, in order, at most MAX_PARTICLE_KINDS. */
  Sets(): Particles3D[] { return [this, ...this.more].slice(0, MAX_PARTICLE_KINDS); }
  /** How many sets were joined (before the cap). */
  get SetCount(): number { return 1 + this.more.length; }

  /** The box they fall through, given or made from the scene's. */
  private AreaIn(lo: Vec3, hi: Vec3): [Vec3, Vec3] {
    if (this.area) return this.area;
    const sx = hi[0] - lo[0], sy = hi[1] - lo[1], sz = hi[2] - lo[2];
    if (this.Kind === ParticleKind.Fire || this.Kind === ParticleKind.Smoke) {
      // a column on the middle of the scene's floor, a fifth as wide as the scene
      const cx = (lo[0] + hi[0]) * 0.5, cz = (lo[2] + hi[2]) * 0.5;
      const r = Math.max(sx, sz, 1e-3) * 0.1;
      const height = Math.max(sy, Math.max(sx, sz) * 0.5, 1e-3) * (this.Kind === ParticleKind.Fire ? 1.6 : 1.5);
      return [[cx - r, lo[1], cz - r], [cx + r, lo[1] + height, cz + r]];
    }
    const height = Math.max(sy, Math.max(sx, sz) * 0.5, 1e-3);
    return [lo, [hi[0], lo[1] + height * 1.25, hi[2]]];
  }

  /** Size and speed: given, or from the box. */
  private SizeSpeed(lo: Vec3, hi: Vec3): [number, number] {
    const x = hi[0] - lo[0], y = hi[1] - lo[1], z = hi[2] - lo[2], wide = Math.max(x, z);
    const [s, v] = {
      [ParticleKind.Snow]: [wide / 160, y / 9],
      [ParticleKind.Rain]: [y / 14, y / 0.8],
      [ParticleKind.Confetti]: [wide / 60, y / 6],
      // a fire's life takes about two seconds: a short flame (its first fifth), then smoke rising high; a smoke puff
      // climbs its column in four
      [ParticleKind.Fire]: [wide * 0.7, y / 2.2],
      [ParticleKind.Smoke]: [wide * 0.8, y / 4],
    }[this.Kind];
    return [this.size ?? s, this.speed ?? v];
  }

  /** Ready to draw over a scene whose box is lo..hi; `old` is kept when its mesh still fits. */
  Build(lo: Vec3, hi: Vec3, old: BuiltParticles | undefined, index: number): BuiltParticles {
    const [alo, ahi] = this.AreaIn(lo, hi);
    const [size, speed] = this.SizeSpeed(alo, ahi);
    const key = `${this.Count}|${this.color}|${this.Kind}`;
    const box: Vec3 = [Math.max(ahi[0] - alo[0], 1e-3), Math.max(ahi[1] - alo[1], 1e-3), Math.max(ahi[2] - alo[2], 1e-3)];
    const [vary, sway] = ({
      [ParticleKind.Snow]: [[0.6, 0.8], size * 4],
      [ParticleKind.Rain]: [[0.9, 0.2], 0],
      [ParticleKind.Confetti]: [[0.7, 0.6], size * 3],
      [ParticleKind.Fire]: [[0.8, 0.4], size * 0.15],
      [ParticleKind.Smoke]: [[0.7, 0.6], size * 0.3],
    } as Record<ParticleKind, [[number, number], number]>)[this.Kind];
    const n = Names(Math.min(index, MAX_PARTICLE_KINDS - 1));
    const uniforms: [string, number[]][] = [
      [n[0], [alo[0], alo[1], alo[2]]],
      [n[1], box],
      [n[2], [speed, this.wind[0], this.wind[1], sway]],
      [n[3], [vary[0], vary[1], ParticleGrid(this.Count)]],
      [n[4], [this.opacity, this.Kind]],
      [n[5], [0, 0, 0]],
      [n[6], [0, 0, 0]],
    ];
    let half: [number, number], fall: Vec3 | undefined;
    switch (this.Kind) {
      case ParticleKind.Rain: {
        half = [size * 0.04, size * 0.5];
        const f: Vec3 = [this.wind[0], -speed, this.wind[1]];
        fall = Math.hypot(...f) > 0 ? Normalize(f) : [0, -1, 0];
        break;
      }
      case ParticleKind.Confetti: half = [size * 0.5, size * 0.22]; break;
      default: half = [size * 0.5, size * 0.5];
    }
    if (old && old.Key === key) { old.Uniforms = uniforms; old.Half = half; old.Fall = fall; return old; }
    const scene = new Model3D().Part("particles", ParticlesMesh(this.Count), this.color).ToScene();
    const pose = new Float32Array(16);
    pose[0] = pose[5] = pose[10] = pose[15] = 1;
    return { Key: key, Scene: scene, Half: half, Fall: fall, Pose: pose, Hidden: [false], Materials: ParticleMaterials(this.Kind, index), Uniforms: uniforms };
  }
}

/** The particles made ready for a control: their scene (rebuilt when count, look or color change), its pose, the material with the slots, and the slots' inputs. */
export interface BuiltParticles {
  Key: string;
  Scene: Scene3D;
  /** Half the width and height, the fall in mesh units (Face). */
  Half: [number, number];
  Fall?: Vec3;
  /** The one node's world matrix. */
  Pose: Float32Array;
  Hidden: boolean[];
  Materials: MaterialOverride[];
  Uniforms: [string, number[]][];
}

const toMesh = new Float32Array(16);

/** Turns the quads for this frame's camera: a flake faces it, a drop lies along its fall and turns about it toward the camera. Pose must be set first. */
export function FaceParticles(b: BuiltParticles, viewProj: Mat4): void {
  const row = (r: number): Vec3 => { const v: Vec3 = [viewProj[r], viewProj[4 + r], viewProj[8 + r]]; return Math.hypot(...v) > 0 ? Normalize(v) : r === 0 ? [1, 0, 0] : [0, 1, 0]; };
  // the screen's right and up in the world, and the way toward the viewer
  const right = row(0), up = row(1), toward = Cross(right, up);
  let r = right, u = up;
  if (b.Fall) {
    const a = TransformDir(b.Pose, [-b.Fall[0], -b.Fall[1], -b.Fall[2]]);
    const along = Math.hypot(...a) > 0 ? Normalize(a) : up;
    const c = Cross(along, toward);
    let side = Math.hypot(...c) > 0 ? Normalize(c) : right;
    // the same turn as right and up, so the quad faces the camera
    if (Dot(Cross(side, along), toward) < 0) side = [-side[0], -side[1], -side[2]];
    r = side; u = along;
  }
  if (!Invert(toMesh, b.Pose)) toMesh.set(b.Pose);
  const mr = TransformDir(toMesh, r), mu = TransformDir(toMesh, u);
  b.Uniforms[5][1] = [mr[0] * b.Half[0], mr[1] * b.Half[0], mr[2] * b.Half[0]];
  b.Uniforms[6][1] = [mu[0] * b.Half[1], mu[1] * b.Half[1], mu[2] * b.Half[1]];
}

/** Builds every set of `p` into `built` (kept per place while it fits), then `ready` on each. */
export function BuildParticleSets(built: BuiltParticles[], p: Particles3D, lo: Vec3, hi: Vec3, ready: (b: BuiltParticles) => void): void {
  const sets = p.Sets();
  if (p.SetCount > MAX_PARTICLE_KINDS && built.length !== sets.length)
    console.warn(`[add3d] ${p.SetCount} particle kinds on one control, ${MAX_PARTICLE_KINDS} are drawn`);
  built.length = Math.min(built.length, sets.length);
  sets.forEach((s, i) => { const b = s.Build(lo, hi, built[i], i); ready(b); built[i] = b; });
}

/** The app's slot inputs with the particles' added (a new map only when the app's map or the names change). */
export function MergedParticleUniforms(cache: { App?: Map<string, number[]>; Map?: Map<string, number[]> }, app: Map<string, number[]> | undefined, sets: BuiltParticles[]): Map<string, number[]> {
  if (!cache.Map || cache.App !== app) { cache.Map = new Map(app); cache.App = app; }
  for (const b of sets) for (const [name, v] of b.Uniforms) cache.Map.set(name, v);
  return cache.Map;
}

/** The material of the particles: the movement and fade slots, confetti's colors, fire's glow (the slots replace the control's). */
export function ParticleMaterials(kind: ParticleKind, index: number): MaterialOverride[] {
  // a set after the first reads its own inputs (iParticle2Low...)
  const text = (t: string) => (index === 0 ? t : t.replaceAll("iParticle", `iParticle${index + 1}`));
  const slots: (string | undefined)[] = [];
  slots[Slot.Movement] = text(MOVE);
  slots[Slot.Alpha] = text(FADE);
  if (kind === ParticleKind.Confetti) slots[Slot.Color] = text(COLOR);
  if (kind === ParticleKind.Fire) slots[Slot.Glow] = text(GLOW);
  return [{ Slots: slots, OwnSlots: true }];
}

/** The side of the grid of cells the particles' texture coordinates are laid on. */
export function ParticleGrid(count: number): number { return Math.max(1, Math.ceil(Math.sqrt(Math.max(count, 1)))); }

/**
 * `count` particles: one quad each, its four corners all at 0 and facing up (all lit alike); the movement slot spreads them
 * toward the camera. Particle i owns the cell (i % grid, i / grid) of a grid x grid square, its corners inside it.
 */
function ParticlesMesh(count: number): Mesh3D {
  const mesh = new Mesh3D(), grid = ParticleGrid(count);
  // inside the cell, clear of its edges: the cell is found again with floor() on the GPU
  const lo = 0.05, hi = 0.95;
  for (let i = 0; i < count; i++) {
    const cx = i % grid, cy = Math.floor(i / grid);
    const at = (u: number, v: number) => [(cx + u) / grid, (cy + v) / grid];
    const k = mesh.Positions.length / 3;
    mesh.Positions.push(0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0);
    mesh.Normals.push(0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0);
    // bottom left, bottom right, top right, top left (v down)
    mesh.Uvs.push(...at(lo, hi), ...at(hi, hi), ...at(hi, lo), ...at(lo, lo));
    mesh.Indices.push(k, k + 1, k + 2, k, k + 2, k + 3);
  }
  return mesh;
}

const names: string[][] = [];
/** The slot inputs of set i: iParticleLow... for the first, iParticle2Low... for the second. */
function Names(i: number): string[] {
  return (names[i] ??= ["Low", "Box", "Motion", "Vary", "Look", "Right", "Up"].map((n) => (i === 0 ? `iParticle${n}` : `iParticle${i + 1}${n}`)));
}

const Cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const Dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

// Every slot hashes a particle's id the same way and must get the same numbers in the vertex and the fragment stage: the
// hash is the sine-free one (Dave Hoskins), multiplies, adds and fract only. Texts as DrawnUI for Rust's.

/** The slot that places a particle: from its id (its texture coordinate), time and the box. */
const MOVE = `
uniform float iTime;
uniform float2 iResolution;
uniform float3 iParticleLow;
uniform float3 iParticleBox;
uniform float4 iParticleMotion;
uniform float3 iParticleVary;
uniform float3 iParticleRight;
uniform float3 iParticleUp;
uniform float2 iParticleLook;
float hash(float2 p) { float3 q = fract(float3(p.xyx) * float3(443.897, 441.423, 437.195)); q += dot(q, q.yzx + 19.19); return fract((q.x + q.y) * q.z); }
half4 main(float2 fragCoord) {
    float2 cell = fragCoord / iResolution * iParticleVary.z;
    float2 id = (floor(cell) + 0.5) / iParticleVary.z;
    // the corner, -1 to 1 across the particle (v down)
    float2 p = (fract(cell) - 0.5) / 0.45;
    float h = hash(id);
    float k = hash(id.yx + 0.31);
    float kind = iParticleLook.y;
    if (kind > 1.5 && kind < 2.5) {
        // confetti: the strip flips about its length and spins in view
        float flip = iTime * (3.0 + 5.0 * hash(id + 0.71)) + h * 6.2832;
        float spin = iTime * (0.6 + 1.6 * k) * (k > 0.5 ? 1.0 : -1.0) + k * 6.2832;
        p.y *= cos(flip);
        p = float2(p.x * cos(spin) - p.y * sin(spin), p.x * sin(spin) + p.y * cos(spin));
    }
    float t = iTime * (iParticleVary.x + iParticleVary.y * k);
    float fall = fract(h + t * iParticleMotion.x / iParticleBox.y);
    float sx = t * iParticleMotion.y + iParticleMotion.w * sin(t * 1.7 + h * 6.2832);
    float sz = t * iParticleMotion.z + iParticleMotion.w * cos(t * 1.3 + k * 6.2832);
    float3 at = iParticleLow + float3(fract(hash(id + 0.17) + sx / iParticleBox.x) * iParticleBox.x, (1.0 - fall) * iParticleBox.y,
        fract(hash(id + 0.53) + sz / iParticleBox.z) * iParticleBox.z);
    if (kind > 2.5) {
        // fire and smoke: born on the floor of the box, rising (life 0 to 1), carried by the wind;
        // a flame narrows and shrinks, then (fire's top, all of smoke) a puff spreads and grows
        float life = fall;
        float puff = kind > 3.5 ? 1.0 : smoothstep(0.15, 0.3, life);
        // a flame starts anywhere on a round hearth and leans in to a tip
        // fire's smoke spreads wider than a smoke column as it rises high
        float grow = kind > 3.5 ? 1.0 : 2.0;
        float spread = mix(max(1.0 - 3.8 * life, 0.12), 0.3 + 1.2 * grow * life, puff);
        float ang = hash(id + 0.17) * 6.2832;
        float2 off = float2(cos(ang), sin(ang)) * sqrt(hash(id + 0.53)) * 0.5 * iParticleBox.xz * spread;
        float2 drift = iParticleMotion.yz * life * iParticleBox.y / max(iParticleMotion.x, 1e-3)
            + iParticleMotion.w * life * float2(sin(t * 1.7 + h * 6.2832), cos(t * 1.3 + k * 6.2832));
        float2 xz = iParticleLow.xz + iParticleBox.xz * 0.5 + off + drift;
        at = float3(xz.x, iParticleLow.y + life * iParticleBox.y, xz.y);
        p *= mix(1.0 - 1.35 * life, 0.4 + 1.6 * mix(1.0, 1.5, grow - 1.0) * life, puff);
    }
    // the corner, spread across the camera's view (a flake) or along the fall (a drop)
    return half4(at + iParticleRight * p.x - iParticleUp * p.y, 0.0);
}`;

/** The slot that shapes a particle (a soft round flake, a streak thinning at its ends) and fades it in at the top, out at the bottom and where it wraps around a side. */
const FADE = `
uniform float iTime;
uniform float2 iResolution;
uniform float3 iParticleBox;
uniform float4 iParticleMotion;
uniform float3 iParticleVary;
uniform float2 iParticleLook;
float hash(float2 p) { float3 q = fract(float3(p.xyx) * float3(443.897, 441.423, 437.195)); q += dot(q, q.yzx + 19.19); return fract((q.x + q.y) * q.z); }
half4 main(float2 fragCoord) {
    float2 cell = fragCoord / iResolution * iParticleVary.z;
    float2 id = (floor(cell) + 0.5) / iParticleVary.z;
    // the place on the particle, -1 to 1 across it
    float2 p = (fract(cell) - 0.5) / 0.45;
    float h = hash(id);
    float k = hash(id.yx + 0.31);
    float t = iTime * (iParticleVary.x + iParticleVary.y * k);
    float fall = fract(h + t * iParticleMotion.x / iParticleBox.y);
    float sx = t * iParticleMotion.y + iParticleMotion.w * sin(t * 1.7 + h * 6.2832);
    float sz = t * iParticleMotion.z + iParticleMotion.w * cos(t * 1.3 + k * 6.2832);
    float ex = fract(hash(id + 0.17) + sx / iParticleBox.x);
    float ez = fract(hash(id + 0.53) + sz / iParticleBox.z);
    float edge = min(min(ex, 1.0 - ex), min(ez, 1.0 - ez));
    float kind = iParticleLook.y;
    if (kind > 2.5) {
        // fire and smoke: a soft round puff, in as it is born, out as it reaches the top; fire's
        // smoke is thinner than its flame and thins on as it rises
        float life = fall;
        float smoke = kind > 3.5 ? 1.0 : 0.0;
        float puff = kind > 3.5 ? 1.0 : smoothstep(0.15, 0.3, life);
        float soft = 1.0 - smoothstep(0.0, 1.0, length(p));
        float flame = kind > 3.5 ? 1.0 : 1.0 - 0.55 * smoothstep(0.07, 0.2, life);
        float thin = mix(mix(1.0, 0.45, puff) * (1.0 - 0.6 * smoothstep(0.25, 0.8, life)), 1.0, smoke);
        return half4(iParticleLook.x * soft * soft * flame * thin
            * smoothstep(0.0, mix(0.04, 0.08, smoke), life) * (1.0 - smoothstep(mix(0.75, 0.55, smoke), 1.0, life)));
    }
    // a flake: round, soft at its rim; a streak: soft across, thinning toward both ends;
    // confetti: a strip with crisp edges
    float shape = kind > 1.5 ? 1.0 - smoothstep(0.85, 1.0, max(abs(p.x), abs(p.y)))
        : kind > 0.5 ? (1.0 - smoothstep(0.2, 1.0, abs(p.x))) * (1.0 - smoothstep(0.3, 1.0, abs(p.y)))
        : 1.0 - smoothstep(0.35, 1.0, length(p));
    float a = iParticleLook.x * shape * smoothstep(0.0, 0.05, fall) * (1.0 - smoothstep(0.9, 1.0, fall)) * smoothstep(0.0, 0.03, edge);
    return half4(a);
}`;

/** The slot that colors confetti: one of five bright colors per strip, darker while it turns its edge to the viewer. */
const COLOR = `
uniform float iTime;
uniform float2 iResolution;
uniform float3 iParticleBox;
uniform float4 iParticleMotion;
uniform float3 iParticleVary;
float hash(float2 p) { float3 q = fract(float3(p.xyx) * float3(443.897, 441.423, 437.195)); q += dot(q, q.yzx + 19.19); return fract((q.x + q.y) * q.z); }
half4 main(float2 fragCoord) {
    float2 id = (floor(fragCoord / iResolution * iParticleVary.z) + 0.5) / iParticleVary.z;
    float h = hash(id);
    float flip = iTime * (3.0 + 5.0 * hash(id + 0.71)) + h * 6.2832;
    float n = floor(hash(id + 0.91) * 5.0);
    half3 c = n < 1.0 ? half3(1.0, 0.39, 0.52) : n < 2.0 ? half3(1.0, 0.77, 0.24) : n < 3.0 ? half3(0.30, 0.79, 0.55)
        : n < 4.0 ? half3(0.36, 0.55, 1.0) : half3(0.70, 0.40, 1.0);
    return half4(c * (0.55 + 0.45 * abs(cos(flip))), 1.0);
}`;

/**
 * The slot that draws fire on its black particles: a flame white-yellow at its birth, orange, then deep red, brighter at its
 * heart, then thin grey smoke. Added after the scene's light and tone, so fire glows in the dark.
 */
const GLOW = `
uniform float iTime;
uniform float2 iResolution;
uniform float3 iParticleBox;
uniform float4 iParticleMotion;
uniform float3 iParticleVary;
float hash(float2 p) { float3 q = fract(float3(p.xyx) * float3(443.897, 441.423, 437.195)); q += dot(q, q.yzx + 19.19); return fract((q.x + q.y) * q.z); }
half4 main(float2 fragCoord) {
    float2 cell = fragCoord / iResolution * iParticleVary.z;
    float2 id = (floor(cell) + 0.5) / iParticleVary.z;
    float2 p = (fract(cell) - 0.5) / 0.45;
    float h = hash(id);
    float k = hash(id.yx + 0.31);
    float life = fract(h + iTime * (iParticleVary.x + iParticleVary.y * k) * iParticleMotion.x / iParticleBox.y);
    half3 c = mix(half3(1.0, 0.92, 0.6), half3(1.0, 0.55, 0.12), smoothstep(0.02, 0.15, life));
    c = mix(c, half3(0.7, 0.12, 0.03), smoothstep(0.09, 0.2, life));
    float heart = 1.0 - 0.35 * smoothstep(0.0, 1.0, length(p));
    // then thin grey smoke
    float smoke = smoothstep(0.15, 0.3, life);
    return half4(mix(c * heart, half3(0.46 + 0.1 * k), smoke), 1.0);
}`;
