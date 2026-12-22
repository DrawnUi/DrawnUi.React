import { ColorSrgb } from "./colors";
import { Transform4, TransformDir, type Mat4, type Vec3 } from "./math";
import type { LightShafts } from "./types";

/** The kinds of Light3D. */
export const enum LightKind {
  /** Parallel rays shining toward Direction (a sun). */
  Directional = 0,
  /** A bulb at Position, fading out to nothing at Range points (0 = no limit). */
  Point = 1,
  /** A point light shining toward Direction in a cone: full inside Inner degrees from its axis, fading to nothing at Outer. */
  Spot = 2,
  /** Light from all around: Color on surfaces facing up, Bottom on those facing down. */
  Sky = 3,
}

/**
 * One light, in field space: points, x right, y down the field (toward the viewer: nearer), z = height above the ground. A
 * SkiaScene3D places its objects in its own points, so its field space is its layer's points; a SkiaModel3D takes its lights
 * around the model as framed (center 0, radius 1) with the same axes: x right, y toward its front, z up. Colors are sRGB;
 * Intensity multiplies them. Same as DrawnUi.Net Light and DrawnUI for Rust drawnui::lights::Light.
 */
export interface Light3D {
  Kind: LightKind;
  Position?: Vec3;
  Direction?: Vec3;
  /** The light's color; for Sky the color from above. */
  Color: string;
  /** For Sky: the color from below. */
  Bottom?: string;
  Intensity?: number;
  Range?: number;
  Inner?: number;
  Outer?: number;
}

/** Lights made the way DrawnUi.Net's Light factory makes them. */
export const Light = {
  Directional: (direction: Vec3, color: string, intensity = 1): Light3D => ({ Kind: LightKind.Directional, Direction: direction, Color: color, Intensity: intensity }),
  Point: (position: Vec3, color: string, intensity = 1, range = 0): Light3D => ({ Kind: LightKind.Point, Position: position, Color: color, Intensity: intensity, Range: range }),
  Spot: (position: Vec3, direction: Vec3, color: string, intensity: number, range: number, inner: number, outer: number): Light3D =>
    ({ Kind: LightKind.Spot, Position: position, Direction: direction, Color: color, Intensity: intensity, Range: range, Inner: inner, Outer: outer }),
  Sky: (top: string, bottom: string): Light3D => ({ Kind: LightKind.Sky, Color: top, Bottom: bottom }),
};

/** Lights at most, per control. */
export const MAX_LIGHTS = 8;

/**
 * The light library: uniforms and functions, valid SkSL, compiled into 3D programs. lightSurface is the Lit look with these
 * lights; everything is linear color. Same text as DrawnUI for Rust LIGHTS_SKSL and DrawnUi.Net Lights.Sksl.
 */
export const LIGHTS_SKSL = "\nuniform float iLightCount;\nuniform float iLightKind[8];\nuniform float3 iLightPosition[8];\nuniform float3 iLightDirection[8];\nuniform float3 iLightColor[8];\nuniform float iLightRange[8];\nuniform float2 iLightCone[8];\nuniform float3 iSkyTop;\nuniform float3 iSkyBottom;\nuniform float2 iFieldOrigin;\nuniform float iFieldScale;\nuniform float iFieldTilt;\n\nfloat3 toLinear(float3 c) { return pow(max(c, float3(0.0)), float3(2.2)); }\nfloat3 fromLinear(float3 c) { return pow(max(c, float3(0.0)), float3(1.0 / 2.2)); }\n\n// A ground point from a 2D pixel: `coord` in the same pixels as iFieldOrigin, `height` in points.\nfloat3 fieldFromScreen(float2 coord, float height) {\n    float2 p = (coord - iFieldOrigin) / iFieldScale;\n    return float3(p.x, p.y + height * cos(radians(iFieldTilt)), height);\n}\n\n// Toward the viewer from a 2D layer, in field space.\nfloat3 fieldToEye() {\n    float t = radians(iFieldTilt);\n    return float3(0.0, cos(t), sin(t));\n}\n\n// A sprite's normal map as drawn (rgb = n * 0.5 + 0.5: red right, green up on screen, blue toward\n// the viewer), as a field-space normal under iFieldTilt (90 = seen from straight above).\nfloat3 normalFromMap(half4 map) {\n    float3 m = float3(map.rgb) * 2.0 - 1.0;\n    float t = radians(iFieldTilt);\n    return normalize(float3(m.x, m.z * cos(t) - m.y * sin(t), m.y * cos(t) + m.z * sin(t)));\n}\n\n// A light at `position`: the direction toward it and how much of it arrives (fall-off and cone).\n// Its values are passed in: portable SkSL indexes uniform arrays only with the loop's own index.\nfloat4 lightAt(float kind, float3 at, float3 direction, float range, float2 cone, float3 position) {\n    float3 toLight = -direction;\n    float amount = 1.0;\n    if (kind > 0.5) {\n        float3 d = at - position;\n        float dist = length(d);\n        toLight = d / max(dist, 0.0001);\n        if (range > 0.0) {\n            float f = saturate(1.0 - dist / range);\n            amount = f * f;\n        }\n        if (kind > 1.5) {\n            amount *= smoothstep(cone.y, cone.x, dot(-toLight, direction));\n        }\n    }\n    return float4(normalize(toLight), amount);\n}\n\n// How much of light i reaches `position` past what stands in its way: 1 here; a 3D surface with\n// shadows swaps in its shadow maps.\nfloat lightShadow(int i, float3 position) { return 1.0; }\n\n// The Lit look: the sky, then each light's diffuse and a highlight as glossy as the surface is\n// smooth (roughness 1 = none). `metal` 0..1 (glTF metallic): the diffuse part fades to nothing\n// (albedo * (1 - metal)) and the highlight takes the surface's color and grows, as add3d's own\n// light shades metal. Linear in, linear out.\nfloat3 lightSurface(float3 position, float3 normal, float3 toEye, float3 albedo, float roughness, float metal) {\n    metal = saturate(metal);\n    float3 matte = albedo * (1.0 - metal);\n    float3 lit = matte * mix(iSkyBottom, iSkyTop, 0.5 + 0.5 * normal.z);\n    float gloss = 1.0 - saturate(roughness);\n    float3 shine = mix(float3(1.0), albedo, metal) * ((0.55 + 0.45 * metal) * gloss * gloss);\n    for (int i = 0; i < 8; i++) {\n        if (float(i) >= iLightCount) { break; }\n        float4 l = lightAt(iLightKind[i], iLightPosition[i], iLightDirection[i], iLightRange[i], iLightCone[i], position);\n        float diffuse = max(dot(normal, l.xyz), 0.0);\n        if (diffuse <= 0.0 || l.w <= 0.0) { continue; }\n        float3 light = iLightColor[i] * l.w * lightShadow(i, position);\n        lit += matte * light * diffuse;\n        if (gloss > 0.01) {\n            float s = pow(max(dot(normal, normalize(l.xyz + toEye)), 0.0), mix(6.0, 90.0, gloss * gloss));\n            lit += light * shine * s;\n        }\n    }\n    return lit;\n}\n\n// The Lit look of a surface that is not metal.\nfloat3 lightSurface(float3 position, float3 normal, float3 toEye, float3 albedo, float roughness) {\n    return lightSurface(position, normal, toEye, albedo, roughness, 0.0);\n}\n\n// The Toon look: two tones, lit and shade, from the sky plus the strongest light arriving here.\nfloat3 lightToon(float3 position, float3 normal, float3 albedo) {\n    float best = 0.0;\n    float3 color = float3(0.0);\n    float tone = 1.0;\n    for (int i = 0; i < 8; i++) {\n        if (float(i) >= iLightCount) { break; }\n        float4 l = lightAt(iLightKind[i], iLightPosition[i], iLightDirection[i], iLightRange[i], iLightCone[i], position);\n        float strength = l.w * dot(iLightColor[i], float3(0.2126, 0.7152, 0.0722));\n        if (strength > best) {\n            best = strength;\n            color = iLightColor[i] * l.w;\n            // A shadowed surface takes the shade tone.\n            float shade = lightShadow(i, position);\n            tone = max(dot(normal, l.xyz), 0.0) * shade > 0.35 ? 1.0 : 0.62;\n        }\n    }\n    return albedo * (0.5 * (iSkyTop + iSkyBottom) + color) * tone;\n}\n";

/** The shadow hook's definition in LIGHTS_SKSL, exactly: a 3D program with shadow maps replaces this line with its own. */
export const LIGHT_SHADOW_SKSL = "float lightShadow(int i, float3 position) { return 1.0; }";

const unit = (v: Vec3): Vec3 => { const l = Math.max(Math.hypot(v[0], v[1], v[2]), 1e-6); return [v[0] / l, v[1] / l, v[2] / l]; };
const linear = (c: string, intensity: number): number[] => ColorSrgb(c).slice(0, 3).map((v) => v ** 2.2 * intensity);

/** The library's light uniforms for `lights` (the first MAX_LIGHTS that are not Sky; the last Sky gives the sky, none = no sky light). */
export function LightUniforms(lights: readonly Light3D[]): [string, number[]][] {
  const kind = Array(MAX_LIGHTS).fill(0), position = Array(MAX_LIGHTS * 3).fill(0), direction = Array(MAX_LIGHTS * 3).fill(0);
  const color = Array(MAX_LIGHTS * 3).fill(0), range = Array(MAX_LIGHTS).fill(0), cone = Array(MAX_LIGHTS * 2).fill(0);
  let top = [0, 0, 0], bottom = [0, 0, 0], n = 0;
  for (const l of lights) {
    if (l.Kind === LightKind.Sky) { top = linear(l.Color, 1); bottom = linear(l.Bottom ?? l.Color, 1); continue; }
    if (n === MAX_LIGHTS) continue;
    const spot = l.Kind === LightKind.Spot, inner = spot ? l.Inner ?? 0 : 0, outer = spot ? Math.max(l.Outer ?? 0, inner + 0.01) : 0.01;
    kind[n] = l.Kind;
    position.splice(n * 3, 3, ...(l.Kind === LightKind.Directional ? [0, 0, 0] : l.Position ?? [0, 0, 0]));
    direction.splice(n * 3, 3, ...(l.Kind === LightKind.Point ? [0, 0, -1] : unit(l.Direction ?? [0, 0, -1])));
    color.splice(n * 3, 3, ...linear(l.Color, l.Intensity ?? 1));
    range[n] = l.Kind === LightKind.Directional ? 0 : l.Range ?? 0;
    cone[n * 2] = Math.cos((inner * Math.PI) / 180);
    cone[n * 2 + 1] = Math.cos((outer * Math.PI) / 180);
    n++;
  }
  return [["iLightCount", [n]], ["iLightKind", kind], ["iLightPosition", position], ["iLightDirection", direction], ["iLightColor", color],
    ["iLightRange", range], ["iLightCone", cone], ["iSkyTop", top], ["iSkyBottom", bottom]];
}

/** How many shadow maps these lights make: the first sun and the first spot; none = the look's own key light. */
export function ShadowMapCount(lights: readonly Light3D[] | undefined): number {
  if (!lights?.length) return 1;
  return (lights.some((l) => l.Kind === LightKind.Directional) ? 1 : 0) + (lights.some((l) => l.Kind === LightKind.Spot) ? 1 : 0);
}

/** Light shafts as a frame draws them: the sun on screen (uv, 0 at the bottom left as GL draws), its light (linear), the length, the disc. */
export interface Shafts3D { Sun: [number, number]; Color: [number, number, number]; Length: number; Disc: number }

/**
 * The light shafts of a frame (DrawnUI for Rust shafts_of): the first directional light of `lights` (field space, `toWorld`
 * turns its direction into what `viewProj` takes) is the sun, seen where its rays come from. Undefined while it is behind
 * the camera or far off screen, or without a sun: the pass is left out, its images stay.
 */
export function ShaftsOf(s: LightShafts, lights: readonly Light3D[] | undefined, toWorld: Mat4, viewProj: Mat4): Shafts3D | undefined {
  const sun = lights?.find((l) => l.Kind === LightKind.Directional);
  const strength = s.Strength ?? 0.6;
  if (!sun || strength <= 0) return undefined;
  // the rays shine toward its direction: the sun is the other way, at the end of the view
  const d = TransformDir(toWorld, sun.Direction ?? [0, 0, -1]), l = Math.hypot(d[0], d[1], d[2]);
  if (l <= 0) return undefined;
  const clip = Transform4(viewProj, -d[0] / l, -d[1] / l, -d[2] / l, 0);
  if (clip[3] <= 1e-4) return undefined;
  const nx = clip[0] / clip[3], ny = clip[1] / clip[3];
  // full while the sun is within half a screen of the edge, none from two screens out
  const near = 1 - Math.min(Math.max(Math.max(Math.abs(nx), Math.abs(ny)) - 1.5, 0) / 2.5, 1);
  if (near <= 0) return undefined;
  const c = linear(sun.Color, Math.max(sun.Intensity ?? 1, 0) * strength * near);
  return { Sun: [nx * 0.5 + 0.5, ny * 0.5 + 0.5], Color: [c[0], c[1], c[2]], Length: Math.min(Math.max(s.Length ?? 0.8, 0), 1), Disc: Math.max(s.SunSize ?? 0.06, 1e-3) };
}
