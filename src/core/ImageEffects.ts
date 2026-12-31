import type { Blender, ColorFilter, RuntimeEffect } from "canvaskit-wasm";
import { Super } from "./Super";
import type { Color } from "./Types";

/** DrawnUi SkiaImageEffect. */
export type SkiaImageEffect = "None" | "BlackAndWhite" | "Pastel" | "Tint" | "Darken" | "Lighten" | "Grayscale" | "Sepia" | "InvertColors" | "Contrast" | "Saturation" | "Brightness" | "Gamma" | "TSL" | "HSL" | "Custom" | "Recolor";

/** SKBlendMode names understood by CanvasKit (`CK.BlendMode[name]`). */
export type BlendMode = "Clear" | "Src" | "Dst" | "SrcOver" | "DstOver" | "SrcIn" | "DstIn" | "SrcOut" | "DstOut" | "SrcATop" | "DstATop" | "Xor" | "Plus" | "Modulate" | "Screen" | "Overlay" | "Darken" | "Lighten" | "ColorDodge" | "ColorBurn" | "HardLight" | "SoftLight" | "Difference" | "Exclusion" | "Multiply" | "Hue" | "Saturation" | "Color" | "Luminosity";

// the C# byte table: the color in bytes (unpremultiplied, as the table filter reads it), its curve value cut to a byte,
// then drawn over what is below as a normal paint would
const GAMMA_SKSL = `uniform float gamma;
half4 main(half4 src, half4 dst) {
  half3 c = src.a > 0 ? src.rgb / src.a : half3(0);
  c = floor(pow(floor(c * 255 + 0.5) / 255, half3(gamma)) * 255) / 255;
  return half4(c * src.a, src.a) + dst * (1 - src.a);
}`;
let gammaEffect: RuntimeEffect | undefined;

/**
 * Port of DrawnUi SkiaImageEffects (color matrices). C# matrices use 0..255 translation values (SkiaSharp);
 * CanvasKit's MakeMatrix takes 0..1, so every translation is divided by 255 here to keep the same look.
 */
export const SkiaImageEffects = {
  Matrix(m: number[]): ColorFilter { return Super.CK.ColorFilter.MakeMatrix(m); },
  Tint(color: Color, mode: BlendMode): ColorFilter {
    const CK = Super.CK;
    return CK.ColorFilter.MakeBlend(Super.ParseColor(color), CK.BlendMode[mode] ?? CK.BlendMode.SrcIn);
  },
  /**
   * The picture's brightness (0.30 R + 0.57 G + 0.13 B) painted in the tint color, stretched around 0.5 by contrast
   * (1 = as is, 2 = twice the contrast). Alpha is kept.
   */
  Recolor(tint: Color, contrast: number): ColorFilter {
    const [r, g, b] = Super.ParseColor(tint), o = 0.5 * (1 - contrast);
    return SkiaImageEffects.Matrix([
      0.30 * r * contrast, 0.57 * r * contrast, 0.13 * r * contrast, 0, o * r,
      0.30 * g * contrast, 0.57 * g * contrast, 0.13 * g * contrast, 0, o * g,
      0.30 * b * contrast, 0.57 * b * contrast, 0.13 * b * contrast, 0, o * b,
      0, 0, 0, 1, 0,
    ]);
  },
  /** `amount` is the share of black added: 0 = as it is, 1 = black. */
  Darken(amount: number): ColorFilter { const a = -amount; return SkiaImageEffects.Matrix([1, 0, 0, 0, a, 0, 1, 0, 0, a, 0, 0, 1, 0, a, 0, 0, 0, 1, 0]); },
  /** `amount` is the share of white added: 0 = as it is, 1 = white. */
  Lighten(amount: number): ColorFilter { const a = amount; return SkiaImageEffects.Matrix([1, 0, 0, 0, a, 0, 1, 0, 0, a, 0, 0, 1, 0, a, 0, 0, 0, 1, 0]); },
  Grayscale(): ColorFilter { return SkiaImageEffects.Matrix([0.2989, 0.587, 0.114, 0, 0, 0.2989, 0.587, 0.114, 0, 0, 0.2989, 0.587, 0.114, 0, 0, 0, 0, 0, 1, 0]); },
  /** C# Grayscale2: the luminance weights the Grayscale effect uses (BlackAndWhite keeps Grayscale's). */
  Grayscale2(): ColorFilter { return SkiaImageEffects.Matrix([0.21, 0.72, 0.07, 0, 0, 0.21, 0.72, 0.07, 0, 0, 0.21, 0.72, 0.07, 0, 0, 0, 0, 0, 1, 0]); },
  Pastel(): ColorFilter { return SkiaImageEffects.Matrix([0.75, 0.25, 0.25, 0, 0, 0.25, 0.75, 0.25, 0, 0, 0.25, 0.25, 0.75, 0, 0, 0, 0, 0, 1, 0]); },
  Sepia(): ColorFilter { return SkiaImageEffects.Matrix([0.393, 0.769, 0.189, 0, 0, 0.349, 0.686, 0.168, 0, 0, 0.272, 0.534, 0.131, 0, 0, 0, 0, 0, 1, 0]); },
  InvertColors(): ColorFilter { return SkiaImageEffects.Matrix([-1, 0, 0, 0, 1, 0, -1, 0, 0, 1, 0, 0, -1, 0, 1, 0, 0, 0, 1, 0]); },
  Contrast(amount: number): ColorFilter {
    const c = amount + 1, l = (0.5 * (1 - amount)) / 255;
    return SkiaImageEffects.Matrix([c, 0, 0, 0, l, 0, c, 0, 0, l, 0, 0, c, 0, l, 0, 0, 0, 1, 0]);
  },
  Saturation(amount: number): ColorFilter {
    const rr = 0.213 * (1 - amount), rg = 0.715 * (1 - amount), rb = 0.072 * (1 - amount);
    return SkiaImageEffects.Matrix([rr + amount, rg, rb, 0, 0, rr, rg + amount, rb, 0, 0, rr, rg, rb + amount, 0, 0, 0, 0, 0, 1, 0]);
  },
  Brightness(amount: number): ColorFilter { return SkiaImageEffects.Matrix([1, 0, 0, 0, amount, 0, 1, 0, 0, amount, 0, 0, 1, 0, amount, 0, 0, 0, 1, 0]); },
  Lightness(amount: number): ColorFilter { const a = amount / 255; return SkiaImageEffects.Matrix([1, 0, 0, 0, a, 0, 1, 0, 0, a, 0, 0, 1, 0, a, 0, 0, 0, 1, 0]); },
  /**
   * Gamma as a color filter: a straight-line fit of the curve, for code that needs a ColorFilter. The controls draw
   * gamma with GammaBlender, which gives the exact curve.
   */
  Gamma(gamma: number): ColorFilter {
    if (gamma < 1) gamma += 1; else if (gamma > 1) gamma -= 1;
    const g = Math.max(0.01, gamma);
    // best linear fit of x^g on [0,1]: slope/offset from the endpoints and midpoint
    const mid = Math.pow(0.5, g), slope = 2 * (mid - 0) , offset = 0.5 - slope * 0.5 + (mid - 0.5) * 0;
    return SkiaImageEffects.Matrix([slope, 0, 0, 0, offset, 0, slope, 0, 0, offset, 0, 0, slope, 0, offset, 0, 0, 0, 1, 0]);
  },
  /**
   * The exact gamma curve of DrawnUi.Net (SKColorFilter.CreateTable with byte(pow(i / 255, gamma) * 255)), drawn as a
   * blender because CanvasKit has no table color filter: set it with paint.setBlender in place of a color filter. A
   * value below 1 is raised by 1 and a value above 1 lowered by 1 (C#): 0.55 darkens (x^1.55), 1.5 brightens (x^0.5).
   */
  GammaBlender(gamma: number): Blender | null {
    if (gamma < 1) gamma += 1; else if (gamma > 1) gamma -= 1;
    if (gamma <= 0) return null;
    gammaEffect ??= Super.CK.RuntimeEffect.MakeForBlender(GAMMA_SKSL) ?? undefined;
    return gammaEffect?.makeBlender([gamma]) ?? null;
  },
  /** C# HSL: saturation + lightness matrices, then a tint with the color at (hue, 1, lightness) (MAUI Color.FromHsla). */
  HSL(hue: number, saturation: number, lightness: number, mode: BlendMode): ColorFilter {
    const CK = Super.CK;
    const h = ((hue % 1) + 1) % 1, l = Math.max(0, Math.min(1, lightness));
    const q = l < 0.5 ? l * 2 : 1, p = 2 * l - q; // s = 1
    const ch = (t: number) => { t = ((t % 1) + 1) % 1; return t < 1 / 6 ? p + (q - p) * 6 * t : t < 0.5 ? q : t < 2 / 3 ? p + (q - p) * (2 / 3 - t) * 6 : p; };
    const toHex = (v: number) => Math.round(v * 255).toString(16).padStart(2, "0");
    const tint = `#${toHex(ch(h + 1 / 3))}${toHex(ch(h))}${toHex(ch(h - 1 / 3))}`;
    const combined = CK.ColorFilter.MakeCompose(SkiaImageEffects.Saturation(saturation), SkiaImageEffects.Lightness(lightness));
    return CK.ColorFilter.MakeCompose(combined, SkiaImageEffects.Tint(tint, mode));
  },
  TintSL(tint: Color, saturation: number, lightness: number, mode: BlendMode): ColorFilter {
    const CK = Super.CK;
    const a = CK.ColorFilter.MakeCompose(SkiaImageEffects.Lightness(lightness), SkiaImageEffects.Saturation(saturation));
    return CK.ColorFilter.MakeCompose(SkiaImageEffects.Tint(tint, mode), a);
  },
};
