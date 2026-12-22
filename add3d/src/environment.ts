/**
 * What lights a 3D control from all around, and what its polished parts mirror (three.js scene.environment /
 * scene.background): an HDR panorama, its Intensity (1 = as the picture holds it), turned by Rotation degrees around the
 * up axis, drawn behind the scene with Background. As DrawnUi.Net and DrawnUI for Rust Environment3D.
 */
export interface Environment3D { Image: EnvironmentImage; Intensity?: number; Rotation?: number; Background?: boolean }

/** A panorama ready for the GPU: its levels (RGBA floats, each half the one before) and its light as 9 harmonics x vec4. */
export interface EnvData {
  Id: number;
  Levels: { W: number; H: number; Px: Float32Array }[];
  /** The level 64 pixels wide: levels 1..RoughMip are blurred as a surface of their roughness mirrors them. */
  RoughMip: number;
  Sh: Float32Array;
}

/** The roughness three.js mirrors from a level 64 pixels wide, and the bands from it to 1 (DrawnUi.Net EnvReader). */
export const ROUGH_64 = 0.25 / 1.16;
export const ROUGH_BANDS = 7, BAND_W = 64, BAND_H = 32, BAND_SAMPLES = 128;
/** Samples per pixel of a blurred level `w` wide: fewer where the lobe is narrow and the level large. */
export const LevelSamples = (w: number) => (w > 256 ? 32 : w > 128 ? 64 : 128);
/** The roughness three.js mirrors from a level `w` wide. */
export const LevelRough = (w: number) => Math.sqrt(4 / w) / 1.16;
/** The roughness of rough band `b`, from ROUGH_64 to 1. */
export const BandRough = (b: number) => ROUGH_64 + ((1 - ROUGH_64) * b) / (ROUGH_BANDS - 1);

let next = 0;

/**
 * An equirectangular HDR panorama (a Radiance .hdr, as Poly Haven publishes them), read once and shared by every control
 * that shows it. Until it is ready the controls draw with their own light.
 */
export class EnvironmentImage {
  private data?: EnvData;
  private failed = false;
  private readonly watchers = new Set<() => void>();

  /** A Radiance .hdr panorama (2:1), shrunk to at most `maxWidth` pixels wide (1024 is plenty on a phone, 2048 on a desktop). Read after this frame. */
  static FromHdr(bytes: Uint8Array | ArrayBuffer, maxWidth = 1024): EnvironmentImage {
    const image = new EnvironmentImage(), id = ++next;
    const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    // ponytail: read in one go off the frame; split into frame steps if a large panorama shows as a hitch.
    setTimeout(() => {
      try {
        const t = performance.now();
        image.data = ReadHdr(b, Math.max(16, maxWidth), id);
        console.info(`[SkiaModel3D] environment ${image.data.Levels[0].W}x${image.data.Levels[0].H} ready in ${Math.round(performance.now() - t)} ms`);
      } catch (e) {
        image.failed = true;
        console.warn(`[SkiaModel3D] the environment could not be read: ${(e as Error).message}`);
      }
      for (const wake of image.watchers) wake();
      image.watchers.clear();
    }, 0);
    return image;
  }

  /** The panorama ready for the GPU, undefined while it is being read or when it could not be; `wake` runs once it is ready. */
  Data(wake?: () => void): EnvData | undefined {
    if (!this.data && !this.failed && wake) this.watchers.add(wake);
    return this.data;
  }
}

/** The shaders' u_env_look: intensity, the turn's cosine and sine, the level 64 wide. */
export function EnvLook(e: Environment3D, data: EnvData): [number, number, number, number] {
  const a = (-(e.Rotation ?? 0) * Math.PI) / 180;
  return [Math.max(0, e.Intensity ?? 1), Math.cos(a), Math.sin(a), data.RoughMip];
}

/** The panorama read, halved down to 1 x 1, its light (DrawnUi.Net EnvReader.Read without the CPU filter). */
export function ReadHdr(bytes: Uint8Array, maxWidth: number, id: number): EnvData {
  let [at, w, h] = Header(bytes);
  let rgb: Float32Array = new Float32Array(w * h * 3);
  for (let y = 0; y < h; y++) at = Scanline(bytes, at, w, rgb, y * w * 3);
  while (w > maxWidth) [rgb, w, h] = Halve(rgb, w, h);
  const src: [Float32Array, number, number][] = [[rgb, w, h]];
  while (src[src.length - 1][1] > 1 || src[src.length - 1][2] > 1) src.push(Halve(...src[src.length - 1]));
  const sh = src.find((l) => l[1] <= 64)!;
  const roughMip = Math.max(0, src.findIndex((l) => l[1] <= 64));
  return { Id: id, Levels: src.map(([p, lw, lh]) => ({ W: lw, H: lh, Px: Rgba(p) })), RoughMip: roughMip, Sh: DiffuseSh(...sh) };
}

/** The header of a Radiance file: where its pixels start, its width and height (rows top down). */
function Header(bytes: Uint8Array): [number, number, number] {
  if (bytes.length < 2 || bytes[0] !== 0x23 || bytes[1] !== 0x3f) throw new Error("not a Radiance .hdr file");
  let at = 0;
  for (;;) {
    const end = bytes.indexOf(0x0a, at);
    if (end < 0) throw new Error("the header has no end");
    const line = new TextDecoder("ascii").decode(bytes.subarray(at, end)).trim();
    at = end + 1;
    if (line.startsWith("FORMAT=") && line !== "FORMAT=32-bit_rle_rgbe") throw new Error(`unsupported ${line}`);
    if (line.startsWith("-Y ")) {
      const p = line.split(/\s+/);
      if (p.length === 4 && p[2] === "+X" && +p[1] > 0 && +p[3] > 0) return [at, +p[3], +p[1]];
      throw new Error("only -Y h +X w panoramas");
    }
    if (line.startsWith("+") || line.startsWith("-X")) throw new Error("only -Y h +X w panoramas");
  }
}

/** One row of RGBE pixels from `at` (run-length coded or flat) into `rgb` as linear RGB; where the next row starts. */
function Scanline(bytes: Uint8Array, at: number, w: number, rgb: Float32Array, to: number): number {
  const rgbe = new Uint8Array(w * 4);
  if (at + 4 > bytes.length) throw new Error("the pixels end early");
  if (w >= 8 && w < 0x8000 && bytes[at] === 2 && bytes[at + 1] === 2 && (bytes[at + 2] & 0x80) === 0) {
    // new run-length coding: each of the 4 bytes of the row on its own
    at += 4;
    for (let c = 0; c < 4; c++)
      for (let x = 0; x < w; ) {
        const count = bytes[at++];
        if (count > 128) {
          const v = bytes[at++];
          for (let n = Math.min(count - 128, w - x); n > 0; n--) rgbe[x++ * 4 + c] = v;
        } else {
          if (count === 0) throw new Error("bad run");
          const m = Math.min(count, w - x);
          for (let n = 0; n < m; n++) rgbe[(x + n) * 4 + c] = bytes[at + n];
          x += m;
          at += count;
        }
      }
  } else {
    rgbe.set(bytes.subarray(at, at + w * 4));
    at += w * 4;
  }
  for (let x = 0; x < w; x++) {
    const e = rgbe[x * 4 + 3], f = e === 0 ? 0 : 2 ** (e - 136);
    rgb[to++] = rgbe[x * 4] * f;
    rgb[to++] = rgbe[x * 4 + 1] * f;
    rgb[to++] = rgbe[x * 4 + 2] * f;
  }
  return at;
}

/** Half of a level: 2 x 2 pixels into one (wrapping around in x, the panorama's seam). */
function Halve(rgb: Float32Array, w: number, h: number): [Float32Array, number, number] {
  const nw = Math.max(1, w >> 1), nh = Math.max(1, h >> 1), o = new Float32Array(nw * nh * 3);
  for (let y = 0; y < nh; y++) {
    const y0 = Math.min(y * 2, h - 1), y1 = Math.min(y * 2 + 1, h - 1);
    for (let x = 0; x < nw; x++) {
      const x0 = (x * 2) % w, x1 = (x * 2 + 1) % w;
      for (let c = 0; c < 3; c++)
        o[(y * nw + x) * 3 + c] = 0.25 * (rgb[(y0 * w + x0) * 3 + c] + rgb[(y0 * w + x1) * 3 + c] + rgb[(y1 * w + x0) * 3 + c] + rgb[(y1 * w + x1) * 3 + c]);
    }
  }
  return [o, nw, nh];
}

/** The light a white surface facing each way shows, as 9 harmonics x vec4 (Ramamoorthi and Hanrahan 2001). */
function DiffuseSh(rgb: Float32Array, w: number, h: number): Float32Array {
  const sh = new Float32Array(36);
  for (let y = 0; y < h; y++) {
    const v = (y + 0.5) / h, solid = ((2 * Math.PI) / w) * (Math.PI / h) * Math.sin(v * Math.PI);
    const theta = v * Math.PI, st = Math.sin(theta), dy = Math.cos(theta);
    for (let x = 0; x < w; x++) {
      const phi = ((x + 0.5) / w - 0.5) * 2 * Math.PI, dx = st * Math.cos(phi), dz = st * Math.sin(phi);
      const b = [0.282095, 0.488603 * dy, 0.488603 * dz, 0.488603 * dx, 1.092548 * dx * dy, 1.092548 * dy * dz, 0.315392 * (3 * dz * dz - 1), 1.092548 * dx * dz, 0.546274 * (dx * dx - dy * dy)];
      for (let k = 0; k < 9; k++) for (let c = 0; c < 3; c++) sh[k * 4 + c] += rgb[(y * w + x) * 3 + c] * b[k] * solid;
    }
  }
  // the cosine lobe per band (pi, 2pi/3, pi/4), over pi
  const lobe = [1, 2 / 3, 2 / 3, 2 / 3, 0.25, 0.25, 0.25, 0.25, 0.25];
  for (let k = 0; k < 9; k++) for (let c = 0; c < 3; c++) sh[k * 4 + c] *= lobe[k];
  return sh;
}

/** Linear RGB as RGBA (alpha 1), capped at the largest half float. */
function Rgba(rgb: Float32Array): Float32Array {
  const o = new Float32Array((rgb.length / 3) * 4);
  for (let i = 0, j = 0; i < rgb.length; i += 3, j += 4) {
    o[j] = Math.min(rgb[i], 65504); o[j + 1] = Math.min(rgb[i + 1], 65504); o[j + 2] = Math.min(rgb[i + 2], 65504); o[j + 3] = 1;
  }
  return o;
}
