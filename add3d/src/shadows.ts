// Shadow maps as DrawnUI for Rust (drawnui-add3d render.rs `shadows`, `reach_sphere`) and DrawnUi.Net Shadows3D.Of:
// the look's own key light casts them (app lights are not in React yet). Everything in field space, the lights' space.
import { Invert, LookAt, Mul, OrthographicGl, Project, TransformPoint, Normalize, Length, Sub, type Mat4, type Vec3 } from "./math";
import { Eye } from "./renderer";

/** A light casting shadows: its index among the app's lights (-1 = the look's own), field space to its map, its bias. */
export interface Caster3D { Light: number; ViewProj: Mat4; Bias: number }

/** A control's shadows: casters, map side in texels, edge softness, the floor's darkness, its corners and placement. */
export interface Shadows3D { Casters: Caster3D[]; Map: number; Soft: number; Ground: number; GroundQuad: Float32Array; GroundToWorld: Mat4 }

/** The look's own key light, toward it, in world space (the shader's u_light before normalizing). */
export const OWN_LIGHT: Vec3 = [0.4, 0.8, 0.6];

/** Adds a blob's disc to a triangle strip: 4 corners (x, y, corner index + darkness), joined by repeats (DrawnUI for Rust push_blob). */
export function PushBlob(strip: number[], x: number, y: number, radius: number, darkness: number): void {
  const dark = Math.min(Math.max(darkness, 0), 1) * 0.999;
  const corner = (c: number) => [x + (c % 2 === 1 ? radius : -radius), y + (c >= 2 ? radius : -radius), c + dark];
  if (strip.length >= 3) { strip.push(strip[strip.length - 3], strip[strip.length - 2], strip[strip.length - 1]); strip.push(...corner(0)); }
  for (let c = 0; c < 4; c++) strip.push(...corner(c));
}

/** The 6 planes of a view-projection, normalized: inside where dot(xyz, p) + w >= 0 (DrawnUI for Rust frustum). */
export function Frustum(vp: Mat4): number[][] {
  const row = (i: number) => [vp[i], vp[4 + i], vp[8 + i], vp[12 + i]];
  const [x, y, z, w] = [row(0), row(1), row(2), row(3)];
  return [0, 1, 2, 3, 4, 5].map((k) => {
    const o = [x, x, y, y, z, z][k], s = k % 2 === 0 ? 1 : -1;
    const p = w.map((v, i) => v + s * o[i]);
    const l = Math.max(Math.hypot(p[0], p[1], p[2]), 1e-12);
    return p.map((v) => v / l);
  });
}

/** The box around `lo`..`hi` moved by `m` (DrawnUI for Rust moved_bounds). */
export function MovedBounds(m: Mat4, lo: Vec3, hi: Vec3): [Vec3, Vec3] {
  const a: Vec3 = [Infinity, Infinity, Infinity], b: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < 8; i++) {
    const p = TransformPoint(m, [i & 1 ? hi[0] : lo[0], i & 2 ? hi[1] : lo[1], i & 4 ? hi[2] : lo[2]]);
    for (let k = 0; k < 3; k++) { a[k] = Math.min(a[k], p[k]); b[k] = Math.max(b[k], p[k]); }
  }
  return [a, b];
}

const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const scale = (a: Vec3, k: number): Vec3 => [a[0] * k, a[1] * k, a[2] * k];
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const pow2 = (n: number) => 2 ** Math.ceil(Math.log2(Math.max(n, 1)));

/** The sphere (field space) around what `viewProj` sees up to `reach` from its camera; undefined without a camera place. */
function ReachSphere(viewProj: Mat4, reach: number, field: Mat4): [Vec3, number] | undefined {
  const e = Eye(viewProj);
  if (e[3] === 0 || reach <= 0) return undefined;
  const inverse = new Float32Array(16);
  if (!Invert(inverse, viewProj)) return undefined;
  const eye: Vec3 = [e[0], e[1], e[2]];
  const at = (x: number, y: number, z: number) => Project(inverse, [x, y, z]);
  const ahead = Normalize(Sub(at(0, 0, 1), eye));
  const depth = (p: Vec3) => dot(Sub(p, eye), ahead);
  const end = Math.min(reach, depth(at(0, 0, 1)));
  const center = TransformPoint(field, add(eye, scale(ahead, end * 0.5)));
  let radius = 0;
  for (const [x, y] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
    const n = at(x, y, -1), f = at(x, y, 1);
    const t = Math.min(Math.max((end - depth(n)) / Math.max(depth(f) - depth(n), 1e-6), 0), 1);
    for (const p of [n, add(n, scale(Sub(f, n), t))]) radius = Math.max(radius, Length(Sub(TransformPoint(field, p), center)));
  }
  return [center, radius];
}

/**
 * The shadows of objects within `lo`..`hi` (field space) lit by the look's own light (`ownLight` toward it, field
 * space). `soft` 0 hard to 1 soft, `ground` the floor's darkness (0 = none), `width` x `height` the control's pixels.
 * `reach`: the camera and how far from it the sun's shadows go (undefined = the map covers the whole model).
 */
export function ShadowsOf(ownLight: Vec3, lo: Vec3, hi: Vec3, soft: number, ground: number, groundToWorld: Mat4, width: number, height: number, reach?: [Mat4, number]): Shadows3D {
  const center = scale(add(lo, hi), 0.5);
  const radius = Math.max(Length(Sub(hi, lo)) * 0.5, 1e-4);
  let near: [Vec3, number] | undefined;
  if (reach) {
    const toField = new Float32Array(16);
    if (Invert(toField, groundToWorld)) near = ReachSphere(reach[0], reach[1], toField);
    if (near && near[1] >= radius) near = undefined;
  }
  // a reach's map covers far less than the model: 1024 is already sharper, and a quarter of the fill
  const map = Math.min(Math.max(pow2(Math.floor((Math.max(width, height) * 3) / 2)), 512), near ? 1024 : 2048);
  const bias = (extent: number) => (extent / map) * 1.5;
  const up = (d: Vec3): Vec3 => (Math.abs(d[2]) < 0.95 ? [0, 0, 1] : [0, 1, 0]);
  const l = Length(ownLight) > 0 ? Normalize(ownLight) : ([0, 0, 1] as Vec3);
  let [at, r] = near ?? [center, radius];
  if (near) {
    // on whole texels of the map across the light: the shadows' edges hold still while the camera moves
    const turn = LookAt(new Float32Array(16), [0, 0, 0], scale(l, -1), up(l)), back = new Float32Array(16);
    const texel = (2 * r) / map, c = TransformPoint(turn, at);
    Invert(back, turn);
    at = TransformPoint(back, [Math.round(c[0] / texel) * texel, Math.round(c[1] / texel) * texel, c[2]]);
  }
  // back far enough toward the light to keep every caster of the model in the map
  const away = Math.max(r * 3, dot(Sub(center, at), l) + radius + r * 0.5);
  const view = LookAt(new Float32Array(16), add(at, scale(l, away)), at, up(l));
  // deep enough to reach the floor where long shadows fall
  const viewProj = Mul(new Float32Array(16), OrthographicGl(new Float32Array(16), -r, r, -r, r, r * 0.5, away + r * 11), view);
  const x = center[0], y = center[1], z = lo[2], q = radius * 6;
  return {
    Casters: [{ Light: -1, ViewProj: viewProj, Bias: bias(2 * r) }],
    Map: map,
    // reads up to 3 texels apart stay smooth (each is itself a 2 x 2 comparison); farther, steps show
    Soft: 0.5 + 2.5 * Math.min(Math.max(soft, 0), 1),
    Ground: ground,
    GroundQuad: new Float32Array([x - q, y - q, z, x + q, y - q, z, x + q, y + q, z, x - q, y + q, z]),
    GroundToWorld: groundToWorld,
  };
}
