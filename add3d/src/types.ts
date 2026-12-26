// Public types of the 3D add-on (DrawnUi.Add3d Add3dTypes, drawnui-add3d).
import type { Image } from "canvaskit-wasm";
import { DecodeImage, ImagePixels, type Image3D } from "./scene";
import { LookAt, Mul, PerspectiveGl, Radians, type Mat4, type Vec3 } from "./math";

/** How 3D is drawn (SkiaModel3D.Look, SkiaScene3D.Look). */
export enum Look {
  /** Shaded by a light and the sky (the default). */
  Lit = 0,
  /** Two tones, lit and shade, like a cartoon. */
  Toon = 1,
  /** Each color as it is, no shading: an illustration (with an outline). */
  Flat = 2,
}

/** What a tap on a SkiaModel3D hit: the node and the material under the finger, and the point in the scene (scene units). */
export interface ModelHit { Node: string; Material: string; Point: [number, number, number]; /** Texture coordinate there. */ Uv: [number, number] }

/** Where loading a model's Source stands. */
export enum LoadState3D {
  /** The file is on its way. */
  Loading = "Loading",
  /** The model is shown (also a model given as bytes or made in code). */
  Ready = "Ready",
  /** It could not be loaded or read: the reason is in Error. */
  Failed = "Failed",
}

/** Where a 3D point of a model shows in its control: points from its top left, and whether the model's own surface hides it. */
export interface PointOnScreen { X: number; Y: number; Occluded: boolean }

/**
 * A camera the app places, in world units (y up, as in glTF): where it stands, the point it looks at, its vertical field
 * of view in degrees and its near / far planes (SkiaScene3D.Camera).
 */
export interface Camera3D { Position: Vec3; LookAt: Vec3; FovDeg: number; Near: number; Far: number }

/**
 * One frame of a camera trailing `target`: it glides toward target + offset and turns toward target, `stiffness` per
 * second (about 5: catches up in under a second), the same on any frame rate.
 */
export function FollowCamera(camera: Camera3D, target: Vec3, offset: Vec3, seconds: number, stiffness: number): Camera3D {
  const k = 1 - Math.exp(-Math.max(stiffness, 0) * Math.max(seconds, 0));
  const lerp = (a: Vec3, b: Vec3): Vec3 => [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k, a[2] + (b[2] - a[2]) * k];
  return { ...camera, Position: lerp(camera.Position, [target[0] + offset[0], target[1] + offset[1], target[2] + offset[2]]), LookAt: lerp(camera.LookAt, target) };
}

/** The scene seen through a camera at this width / height. */
export function CameraViewProj(out: Mat4, c: Camera3D, aspect: number): Mat4 {
  let tx = c.LookAt[0] - c.Position[0], ty = c.LookAt[1] - c.Position[1], tz = c.LookAt[2] - c.Position[2];
  const l = Math.hypot(tx, ty, tz);
  if (l > 0) { tx /= l; ty /= l; tz /= l; } else { tx = 0; ty = 0; tz = -1; }
  // looking straight up or down: z is up on screen instead of y
  const up: Vec3 = tx * tx + tz * tz < 1e-6 ? [0, 0, -Math.sign(ty)] : [0, 1, 0];
  const near = Math.max(c.Near, 1e-4);
  LookAt(out, c.Position, [c.Position[0] + tx, c.Position[1] + ty, c.Position[2] + tz], up);
  return Mul(out, PerspectiveGl(viewProjScratch, Radians(Math.min(Math.max(c.FovDeg, 1), 179)), aspect, near, Math.max(c.Far, near * 1.001)), out);
}
const viewProjScratch = new Float32Array(16);

/** What a tap on a SkiaScene3D hit: the object by its name, and the node and material of its model under the finger. */
export interface SceneHit { Object: string; Node: string; Material: string; /** Texture coordinate there. */ Uv: [number, number] }

/** An object's animation played with PlayOnce or Hold ended (SkiaScene3D.AnimationEnded). */
export interface SceneAnimationEnded { Object: string; Animation: string }

/**
 * An image to put on a material (SetMaterialImage): a PNG / JPEG / WebP file, or any CanvasKit image (a photo, a pattern
 * drawn in code). One copy of its pixels is uploaded once per GPU context, however many materials and controls show it.
 * It wraps by the surface's texture coordinates and is multiplied by the material's color: a white material shows it
 * as it is.
 */
export class Texture3D {
  private constructor(readonly Pixels: Image3D) {}

  /** From encoded bytes (PNG, JPEG, WebP); undefined when they are not an image. */
  static Decode(encoded: Uint8Array | ArrayBuffer): Texture3D | undefined {
    const pixels = DecodeImage(encoded instanceof Uint8Array ? encoded : new Uint8Array(encoded));
    return pixels ? new Texture3D(pixels) : undefined;
  }

  /** From a CanvasKit image (decoded, or drawn on a surface); undefined when its pixels cannot be read. */
  static FromImage(image: Image): Texture3D | undefined {
    const pixels = ImagePixels(image);
    return pixels ? new Texture3D(pixels) : undefined;
  }

  /** From RGBA pixels (unpremultiplied, 4 bytes per pixel, rows top down). */
  static FromPixels(rgba: Uint8Array, width: number, height: number): Texture3D {
    return new Texture3D({ Rgba: rgba, Width: width, Height: height });
  }

  get Width(): number { return this.Pixels.Width; }
  get Height(): number { return this.Pixels.Height; }
}

/** How lit colors become screen colors (three.js toneMapping), after `Exposure`. */
export enum ToneMapping {
  /** As they are, clipped at white (the default). */
  None = 0,
  /** The ACES filmic curve: highlights roll off instead of clipping. */
  AcesFilmic = 1,
}

/**
 * A glow around the bright parts of the image (three.js UnrealBloomPass). Strength: how much glow is added (1 by default);
 * Radius: how far it spreads, 0 to 1 (0.4); Threshold: linear brightness a part needs to glow (1 = brighter than white).
 */
export interface Bloom { Strength?: number; Radius?: number; Threshold?: number }

/**
 * The kind of shadows a SkiaScene3D with Shadows on draws: Add3dSettings.Shadows for every layer that does not set its
 * own ShadowQuality. A player setting too, as in a game's graphics menu. As DrawnUi.Net and DrawnUI for Rust.
 */
export const enum ShadowQuality3D {
  /** No shadows. */
  Off = 0,
  /** A soft dark disc on the ground under each object: about as fast as no shadows. */
  Blob = 1,
  /** Each object casts its real shape from the light (shadow maps). */
  Maps = 2,
}

const layers = new Set<WeakRef<{ Redraw(): void }>>();
let shadowLevel = ShadowQuality3D.Maps;

/** Settings shared by every 3D control of the app. */
export const Add3dSettings = {
  /** The kind of shadows of every SkiaScene3D that does not set its own ShadowQuality (Maps in the browser); every layer redraws. */
  get Shadows(): ShadowQuality3D { return shadowLevel; },
  set Shadows(value: ShadowQuality3D) {
    if (shadowLevel === value) return;
    shadowLevel = value;
    for (const r of layers) { const l = r.deref(); if (l) l.Redraw(); else layers.delete(r); }
  },
  /** A layer that follows Shadows (SkiaScene3D registers itself). */
  Follow(layer: { Redraw(): void }): void { layers.add(new WeakRef(layer)); },
};

/**
 * Ambient occlusion: surfaces close to others get less of the sky's light (corners, folds, where objects meet). Radius:
 * how far a surface shades the ones around it, a part of the scene's size (0.05 by default); Intensity: how dark (1 by
 * default, up to about 3). As DrawnUi.Net and DrawnUI for Rust AmbientOcclusion.
 */
export interface AmbientOcclusion { Radius?: number; Intensity?: number }

/**
 * Light shafts (three.js god rays): the sun's light streaming through the gaps between objects and across the air in front
 * of them. The sun is the first Directional light of Lights, seen where nothing is drawn; while it is behind the camera there
 * are none. Strength: times the sun's own light (0.6); Length: how far the shafts reach from the sun, a part of the way to
 * each pixel (0.8); SunSize: the sun's size as a part of the control's height (0.06). As DrawnUi.Net and DrawnUI for Rust.
 */
export interface LightShafts { Strength?: number; Length?: number; SunSize?: number }

/**
 * A polished floor under the model that mirrors it: the model drawn a second time upside down below the floor (the bottom of
 * its bounds), fading out with the height above the floor; seen from above the floor only. Strength: how much the floor
 * mirrors where the model touches it (0.35; 1 = a perfect mirror); Fade: the height where the reflection is gone, a part of
 * the model's height (0.5). As DrawnUi.Net and DrawnUI for Rust MirrorFloor.
 */
export interface MirrorFloor { Strength?: number; Fade?: number }

/**
 * Motion blur: what moves on screen between two frames (the camera, a turning model, a running mob) is smeared along its
 * path, as a camera with an open shutter sees it. Shutter: how long it stays open, a part of the time between frames
 * (0.5; 1 = the whole move); Samples: reads along each pixel's path (4 to 16, 8). As DrawnUi.Net and DrawnUI for Rust.
 */
export interface MotionBlur { Shutter?: number; Samples?: number }

/** The kinds of Fog. */
export const enum FogKind { None = 0, Linear = 1, Exp2 = 2 }

/**
 * Distance fog (three.js Fog / FogExp2): far surfaces fade toward the fog color, as air does over a city or a
 * landscape, after tone mapping. Linear: clear up to Near, fully the color from Far on. Exp2: thicker with distance,
 * 1 - exp(-(Density * distance)^2). Distances in scene units from the camera. As DrawnUi.Net and DrawnUI for Rust Fog.
 */
export interface Fog { Kind: FogKind; Color: string; Near?: number; Far?: number; Density?: number }
export const Fog = {
  None: undefined as Fog | undefined,
  Linear: (color: string, near: number, far: number): Fog => ({ Kind: FogKind.Linear, Color: color, Near: near, Far: far }),
  Exp2: (color: string, density: number): Fog => ({ Kind: FogKind.Exp2, Color: color, Density: density }),
};

/**
 * Depth of field: what is nearer or farther than the focus blurs, as through a camera lens. FocusDistance and FocusRange
 * (the sharp depth around it, 0.36 by default) in scene units; Aperture (0.087) and MaxBlur (0.035) as parts of the
 * image height.
 */
export interface DepthOfField { FocusDistance: number; FocusRange?: number; Aperture?: number; MaxBlur?: number }
