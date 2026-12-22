// Shadow maps as DrawnUI for Rust (drawnui-add3d render.rs `shadows`, `reach_sphere`) and DrawnUi.Net Shadows3D.Of:
// a map for the first sun and the first spot of the app's lights, else for the look's own key light. Everything in field
// space, the lights' space.
import { LightKind, type Light3D } from "./lights";
import { Invert, LookAt, Mul, OrthographicGl, PerspectiveGl, Project, TransformPoint, Normalize, Length, Sub, type Mat4, type Vec3 } from "./math";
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
export function ShadowsOf(lights: readonly Light3D[] | undefined, ownLight: Vec3, lo: Vec3, hi: Vec3, soft: number, ground: number, groundToWorld: Mat4, width: number, height: number, reach?: [Mat4, number]): Shadows3D {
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
  const sun = (toLight: Vec3, light: number): Caster3D => {
    const l = Length(toLight) > 0 ? Normalize(toLight) : ([0, 0, 1] as Vec3);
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
    return { Light: light, ViewProj: Mul(new Float32Array(16), OrthographicGl(new Float32Array(16), -r, r, -r, r, r * 0.5, away + r * 11), view), Bias: bias(2 * r) };
  };
  const spot = (position: Vec3, direction: Vec3, range: number, outer: number, light: number): Caster3D => {
    const d = Length(direction) > 0 ? Normalize(direction) : ([0, 0, -1] as Vec3);
    const distance = Length(Sub(center, position));
    const far = range > 0 ? range : distance + radius * 8, nearZ = Math.max(far * 0.002, radius * 0.01);
    const fov = (Math.min(Math.max(outer * 2 + 4, 10), 160) * Math.PI) / 180;
    const view = LookAt(new Float32Array(16), position, add(position, d), up(d));
    return { Light: light, ViewProj: Mul(new Float32Array(16), PerspectiveGl(new Float32Array(16), fov, 1, nearZ, far), view), Bias: bias(2 * Math.max(distance, radius) * Math.tan(fov * 0.5)) };
  };
  const casters: Caster3D[] = [];
  let haveSun = false, haveSpot = false, index = 0;
  for (const l of lights ?? []) {
    if (l.Kind === LightKind.Sky) continue;
    if (l.Kind === LightKind.Directional && !haveSun) { haveSun = true; casters.push(sun(scale(l.Direction ?? [0, 0, -1], -1), index)); }
    else if (l.Kind === LightKind.Spot && !haveSpot) { haveSpot = true; casters.push(spot(l.Position ?? [0, 0, 0], l.Direction ?? [0, 0, -1], l.Range ?? 0, l.Outer ?? 0, index)); }
    index++;
  }
  if (!lights?.length) casters.push(sun(ownLight, -1));
  const x = center[0], y = center[1], z = lo[2], q = radius * 6;
  return {
    Casters: casters,
    Map: map,
    // reads up to 3 texels apart stay smooth (each is itself a 2 x 2 comparison); farther, steps show
    Soft: 0.5 + 2.5 * Math.min(Math.max(soft, 0), 1),
    Ground: ground,
    GroundQuad: new Float32Array([x - q, y - q, z, x + q, y - q, z, x + q, y + q, z, x - q, y + q, z]),
    GroundToWorld: groundToWorld,
  };
}

/** A mirror floor as a frame draws it: the reflection across the floor in the world, the floor's plane there, the fade (strength, 1 / the height where it is gone). */
export interface Mirror3D { Matrix: Mat4; Plane: [number, number, number, number]; Fade: [number, number] }

/**
 * The mirror floor under objects within lo..hi (ground space, z up), `groundToWorld` taking ground space to the world the
 * camera sees (DrawnUI for Rust mirror_of): flipped along their own up, the floor's plane the ground's, the fade a part of
 * their height.
 */
export function MirrorOf(m: { Strength?: number; Fade?: number }, lo: Vec3, hi: Vec3, groundToWorld: Mat4): Mirror3D {
  const reflect = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, -1, 0, 0, 0, 2 * lo[2], 1]);
  const c = scale(add(lo, hi), 0.5);
  const foot = TransformPoint(groundToWorld, [c[0], c[1], lo[2]]);
  const up = Sub(TransformPoint(groundToWorld, [c[0], c[1], hi[2]]), foot);
  const x: Vec3 = [groundToWorld[0], groundToWorld[1], groundToWorld[2]], y: Vec3 = [groundToWorld[4], groundToWorld[5], groundToWorld[6]];
  const cr: Vec3 = [x[1] * y[2] - x[2] * y[1], x[2] * y[0] - x[0] * y[2], x[0] * y[1] - x[1] * y[0]];
  let n = Length(cr) > 1e-12 ? Normalize(cr) : Length(up) > 0 ? Normalize(up) : ([0, 0, 1] as Vec3);
  if (dot(n, up) < 0) n = scale(n, -1);
  const back = new Float32Array(16);
  Invert(back, groundToWorld);
  const matrix = Mul(new Float32Array(16), Mul(new Float32Array(16), groundToWorld, reflect), back);
  return {
    Matrix: matrix,
    Plane: [n[0], n[1], n[2], -dot(n, foot)],
    Fade: [Math.min(Math.max(m.Strength ?? 0.35, 0), 1), 1 / (Math.max(m.Fade ?? 0.5, 0.01) * Math.max(dot(up, n), 1e-4))],
  };
}

/** The mirror pass's camera when the camera is above the floor (below it the floor hides the reflection), none at strength 0. */
export function MirrorViewProj(m: Mirror3D, viewProj: Mat4): Mat4 | undefined {
  const e = Eye(viewProj);
  const above = m.Plane[0] * e[0] + m.Plane[1] * e[1] + m.Plane[2] * e[2] + m.Plane[3] * e[3] > 0;
  return above && m.Fade[0] > 0 ? Mul(new Float32Array(16), viewProj, m.Matrix) : undefined;
}
