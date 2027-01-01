// Mirrors DrawnUi (.NET) value types with the same names. Units: points unless a name says Pixels.

/** MAUI LayoutOptions subset used by DrawnUi. */
export type LayoutOptions = "Start" | "Center" | "End" | "Fill";

/** MAUI Thickness with the same ctor overloads: (all) / (horizontal, vertical) / (l, t, r, b). */
/** What a Thickness-typed property accepts: a Thickness, a number (every side) or the C# string form "12" / "12,6" / "l,t,r,b". */
export type ThicknessValue = Thickness | number | string;

export class Thickness {
  Left: number;
  Top: number;
  Right: number;
  Bottom: number;
  constructor(a = 0, b?: number, c?: number, d?: number) {
    if (b === undefined) { this.Left = this.Top = this.Right = this.Bottom = a; }
    else if (c === undefined) { this.Left = this.Right = a; this.Top = this.Bottom = b; }
    else { this.Left = a; this.Top = b; this.Right = c; this.Bottom = d ?? 0; }
  }
  static readonly Zero = new Thickness();
  /** The same four sides. */
  static Same(a: Thickness, b: Thickness): boolean { return a === b || (a.Left === b.Left && a.Top === b.Top && a.Right === b.Right && a.Bottom === b.Bottom); }
  private static warned?: Set<string>;
  /**
   * What a Thickness-typed property (Margin, Padding) is given, as a Thickness: a number is the same on every side
   * (C# XAML `Padding="12"`), the C# string forms "12", "12,6" (horizontal, vertical) and "1,2,3,4" (left, top, right,
   * bottom) are read the same way. Anything else is Zero with a one-time console warning: never NaN, which would
   * blank the control.
   */
  static From(value: unknown): Thickness {
    if (value instanceof Thickness) return value;
    if (typeof value === "number" && Number.isFinite(value)) return new Thickness(value);
    if (typeof value === "string") {
      const n = value.split(",").map((s) => Number(s.trim()));
      if (n.every((x) => Number.isFinite(x))) {
        if (n.length === 1) return new Thickness(n[0]);
        if (n.length === 2) return new Thickness(n[0], n[1]);
        if (n.length === 4) return new Thickness(n[0], n[1], n[2], n[3]);
      }
    }
    if (value == null) return Thickness.Zero;
    const key = String(value);
    if (!(Thickness.warned ??= new Set()).has(key)) {
      Thickness.warned.add(key);
      console.warn(`[DrawnUi] ${key} is not a thickness (a Thickness, a number, or "h,v" / "l,t,r,b"): 0 is used.`);
    }
    return Thickness.Zero;
  }
  get HorizontalThickness() { return this.Left + this.Right; }
  get VerticalThickness() { return this.Top + this.Bottom; }
}

/** SKRect: left/top/right/bottom in pixels. */
export class SKRect {
  constructor(
    public Left = 0,
    public Top = 0,
    public Right = 0,
    public Bottom = 0,
  ) {}
  get Width() { return this.Right - this.Left; }
  get Height() { return this.Bottom - this.Top; }
  static Create(x: number, y: number, w: number, h: number) { return new SKRect(x, y, x + w, y + h); }
  static readonly Empty = new SKRect();
}

/** DrawnUi ScaledSize: same size in points (Units) and pixels. */
export class ScaledSize {
  constructor(public Pixels: { Width: number; Height: number }, public Units: { Width: number; Height: number }) {}
  static FromPixels(w: number, h: number, scale: number) {
    return new ScaledSize({ Width: w, Height: h }, { Width: w / scale, Height: h / scale });
  }
  static readonly Default = new ScaledSize({ Width: 0, Height: 0 }, { Width: 0, Height: 0 });
}

/** MAUI Color: a CSS "#RRGGBB" / "#RRGGBBAA" / "rgb()" / "rgba()" string (what CanvasKit parses). */
export type Color = string;

/** MAUI Colors: the 148 named colors of Microsoft.Maui.Graphics.Colors (the CSS names). A color string can be any of
 * these names, any case ("Red", "red"), as in .NET. */
export const Colors = {
  AliceBlue: "#F0F8FF",
  AntiqueWhite: "#FAEBD7",
  Aqua: "#00FFFF",
  Aquamarine: "#7FFFD4",
  Azure: "#F0FFFF",
  Beige: "#F5F5DC",
  Bisque: "#FFE4C4",
  Black: "#000000",
  BlanchedAlmond: "#FFEBCD",
  Blue: "#0000FF",
  BlueViolet: "#8A2BE2",
  Brown: "#A52A2A",
  BurlyWood: "#DEB887",
  CadetBlue: "#5F9EA0",
  Chartreuse: "#7FFF00",
  Chocolate: "#D2691E",
  Coral: "#FF7F50",
  CornflowerBlue: "#6495ED",
  Cornsilk: "#FFF8DC",
  Crimson: "#DC143C",
  Cyan: "#00FFFF",
  DarkBlue: "#00008B",
  DarkCyan: "#008B8B",
  DarkGoldenrod: "#B8860B",
  DarkGray: "#A9A9A9",
  DarkGreen: "#006400",
  DarkGrey: "#A9A9A9",
  DarkKhaki: "#BDB76B",
  DarkMagenta: "#8B008B",
  DarkOliveGreen: "#556B2F",
  DarkOrange: "#FF8C00",
  DarkOrchid: "#9932CC",
  DarkRed: "#8B0000",
  DarkSalmon: "#E9967A",
  DarkSeaGreen: "#8FBC8F",
  DarkSlateBlue: "#483D8B",
  DarkSlateGray: "#2F4F4F",
  DarkSlateGrey: "#2F4F4F",
  DarkTurquoise: "#00CED1",
  DarkViolet: "#9400D3",
  DeepPink: "#FF1493",
  DeepSkyBlue: "#00BFFF",
  DimGray: "#696969",
  DimGrey: "#696969",
  DodgerBlue: "#1E90FF",
  Firebrick: "#B22222",
  FloralWhite: "#FFFAF0",
  ForestGreen: "#228B22",
  Fuchsia: "#FF00FF",
  Gainsboro: "#DCDCDC",
  GhostWhite: "#F8F8FF",
  Gold: "#FFD700",
  Goldenrod: "#DAA520",
  Gray: "#808080",
  Green: "#008000",
  GreenYellow: "#ADFF2F",
  Grey: "#808080",
  Honeydew: "#F0FFF0",
  HotPink: "#FF69B4",
  IndianRed: "#CD5C5C",
  Indigo: "#4B0082",
  Ivory: "#FFFFF0",
  Khaki: "#F0E68C",
  Lavender: "#E6E6FA",
  LavenderBlush: "#FFF0F5",
  LawnGreen: "#7CFC00",
  LemonChiffon: "#FFFACD",
  LightBlue: "#ADD8E6",
  LightCoral: "#F08080",
  LightCyan: "#E0FFFF",
  LightGoldenrodYellow: "#FAFAD2",
  LightGray: "#D3D3D3",
  LightGreen: "#90EE90",
  LightGrey: "#D3D3D3",
  LightPink: "#FFB6C1",
  LightSalmon: "#FFA07A",
  LightSeaGreen: "#20B2AA",
  LightSkyBlue: "#87CEFA",
  LightSlateGray: "#778899",
  LightSlateGrey: "#778899",
  LightSteelBlue: "#B0C4DE",
  LightYellow: "#FFFFE0",
  Lime: "#00FF00",
  LimeGreen: "#32CD32",
  Linen: "#FAF0E6",
  Magenta: "#FF00FF",
  Maroon: "#800000",
  MediumAquamarine: "#66CDAA",
  MediumBlue: "#0000CD",
  MediumOrchid: "#BA55D3",
  MediumPurple: "#9370DB",
  MediumSeaGreen: "#3CB371",
  MediumSlateBlue: "#7B68EE",
  MediumSpringGreen: "#00FA9A",
  MediumTurquoise: "#48D1CC",
  MediumVioletRed: "#C71585",
  MidnightBlue: "#191970",
  MintCream: "#F5FFFA",
  MistyRose: "#FFE4E1",
  Moccasin: "#FFE4B5",
  NavajoWhite: "#FFDEAD",
  Navy: "#000080",
  OldLace: "#FDF5E6",
  Olive: "#808000",
  OliveDrab: "#6B8E23",
  Orange: "#FFA500",
  OrangeRed: "#FF4500",
  Orchid: "#DA70D6",
  PaleGoldenrod: "#EEE8AA",
  PaleGreen: "#98FB98",
  PaleTurquoise: "#AFEEEE",
  PaleVioletRed: "#DB7093",
  PapayaWhip: "#FFEFD5",
  PeachPuff: "#FFDAB9",
  Peru: "#CD853F",
  Pink: "#FFC0CB",
  Plum: "#DDA0DD",
  PowderBlue: "#B0E0E6",
  Purple: "#800080",
  Red: "#FF0000",
  RosyBrown: "#BC8F8F",
  RoyalBlue: "#4169E1",
  SaddleBrown: "#8B4513",
  Salmon: "#FA8072",
  SandyBrown: "#F4A460",
  SeaGreen: "#2E8B57",
  SeaShell: "#FFF5EE",
  Sienna: "#A0522D",
  Silver: "#C0C0C0",
  SkyBlue: "#87CEEB",
  SlateBlue: "#6A5ACD",
  SlateGray: "#708090",
  SlateGrey: "#708090",
  Snow: "#FFFAFA",
  SpringGreen: "#00FF7F",
  SteelBlue: "#4682B4",
  Tan: "#D2B48C",
  Teal: "#008080",
  Thistle: "#D8BFD8",
  Tomato: "#FF6347",
  Transparent: "#00000000",
  Turquoise: "#40E0D0",
  Violet: "#EE82EE",
  Wheat: "#F5DEB3",
  White: "#FFFFFF",
  WhiteSmoke: "#F5F5F5",
  Yellow: "#FFFF00",
  YellowGreen: "#9ACD32",
} as const;

/** DrawnUi DrawTextAlignment (Fill* variants are accepted and currently align Start). */
export type DrawTextAlignment = "Start" | "Center" | "End" | "FillWords" | "FillWordsFull" | "FillCharacters" | "FillCharactersFull";

/** MAUI TextAlignment. */
export type TextAlignment = "Start" | "Center" | "End";

/** MAUI LineBreakMode. Head/Middle truncation currently behave like TailTruncation. */
export type LineBreakMode = "NoWrap" | "WordWrap" | "CharacterWrap" | "HeadTruncation" | "MiddleTruncation" | "TailTruncation";

/** MAUI FontAttributes flags. */
export type FontAttributes = "None" | "Bold" | "Italic" | "BoldItalic";

/** MAUI TextTransform. */
export type TextTransform = "None" | "Lowercase" | "Uppercase" | "Titlecase";

/** DrawnUi DrawerDirection: the edge a SkiaDrawer slides from. */
export type DrawerDirection = "FromBottom" | "FromTop" | "FromLeft" | "FromRight";

/** DrawnUi LayoutType. */
export type LayoutType = "Absolute" | "Column" | "Row" | "Wrap" | "Grid" | "Masonry";
/** MAUI ReturnType: what the keyboard's return key means (SkiaEditor: Send submits a multiline editor). */
export type ReturnType = "Default" | "Done" | "Go" | "Next" | "Search" | "Send";
/** DrawnUi SkiaEditor.SkiaEditorKeyboard. */
export type SkiaEditorKeyboard = "Default" | "Numeric" | "Decimal" | "Phone" | "Email";

/** DrawnUi BevelType: None, Bevel (light top/left, shadow bottom/right), Emboss (the opposite). */
export type BevelType = "None" | "Bevel" | "Emboss";
/** DrawnUi SkiaBevel: bevel / emboss edge parameters of a SkiaShape (Depth in points). */
export class SkiaBevel {
  Depth = 2;
  LightColor: Color = "#FFFFFF";
  ShadowColor: Color = "#000000";
  /** Applies to both the light and the shadow edge. */
  Opacity = 0.5;
  constructor(init?: Partial<SkiaBevel>) { if (init) Object.assign(this, init); }
  static From(v: SkiaBevel | Partial<SkiaBevel>): SkiaBevel { return v instanceof SkiaBevel ? v : new SkiaBevel(v); }
}

/** DrawnUi SkiaShadow: a drop shadow painted with the shape (offset and blur in points; Color alpha 1 = use Opacity). */
export class SkiaShadow {
  X = 2;
  Y = 2;
  /** Blur sigma, points. */
  Blur = 5;
  Opacity = 0.5;
  Color: Color = "#00000000";
  /** Draw only the shadow, not the shape itself. */
  ShadowOnly = false;
  constructor(init?: Partial<SkiaShadow>) { if (init) Object.assign(this, init); }
  /** Accepts class instances or plain `{ X, Y, Blur, Opacity, Color }` literals from JSX. */
  static From(v: SkiaShadow | Partial<SkiaShadow>): SkiaShadow { return v instanceof SkiaShadow ? v : new SkiaShadow(v); }
}

/** MAUI GridLength: absolute points, "Auto", "*" or "N*" (weighted star). */
export type GridLength = number | "Auto" | "*" | `${number}*`;

/** DrawnUi ShapeType (Squricle/Custom draw as Rectangle for now). */
export type ShapeType = "Rectangle" | "Circle" | "Ellipse" | "Arc" | "Squricle" | "Path" | "Polygon" | "Line" | "Custom";

/** SKStrokeCap. */
export type StrokeCap = "Butt" | "Round" | "Square";

/** MAUI CornerRadius: uniform or per corner (points). */
export class CornerRadius {
  readonly TopLeft: number; readonly TopRight: number; readonly BottomLeft: number; readonly BottomRight: number;
  constructor(topLeft: number, topRight?: number, bottomLeft?: number, bottomRight?: number) {
    this.TopLeft = topLeft;
    this.TopRight = topRight ?? topLeft;
    this.BottomLeft = bottomLeft ?? topLeft;
    this.BottomRight = bottomRight ?? topLeft;
  }
  static readonly Zero = new CornerRadius(0);
}

/** DrawnUi SkiaPoint: a vertex as ratios (0..1) of the shape rect. */
export class SkiaPoint {
  constructor(public X = 0, public Y = 0) {}
}

/** DrawnUi TransformAspect: how an image/svg is scaled into its box. */
export type TransformAspect = "None" | "Fill" | "Fit" | "AspectFit" | "AspectFill" | "AspectFitFill" | "FitFill" | "Cover" | "AspectCover" | "Tile";

/** DrawnUi DrawImageAlignment. */
export type DrawImageAlignment = "Start" | "Center" | "End";

/** MAUI/DrawnUi ScrollOrientation. */
export type ScrollOrientation = "Vertical" | "Horizontal" | "Both" | "Neither";

/**
 * DrawnUi SkiaCacheType. Operations / OperationsFull = recorded draw commands (SkPicture) replayed each frame.
 * Image = offscreen surface snapshot blitted each frame (GPU-backed when the canvas is WebGL).
 * ImageDoubleBuffered = an Image cache that keeps the previous one and draws it — or DrawPlaceholder when there is
 * none — while a new one cannot be produced yet.
 * ImageComposite / ImageCompositeGPU = an Image cache whose offscreen surface survives between records: when only
 * children changed, their old and new bounds plus the siblings those overlap are erased and only those children are
 * painted again.
 * GPU resolves to Image and ImageCompositeGPU to ImageComposite; the browser has no separate GPU-only path.
 */
export type SkiaCacheType = "None" | "Operations" | "OperationsFull" | "Image" | "ImageDoubleBuffered" | "ImageComposite" | "ImageCompositeGPU" | "GPU";

/** DrawnUi GradientType (Conical accepted, drawn as Circular). */
export type GradientType = "None" | "Linear" | "Circular" | "Oval" | "Sweep" | "Conical";
/** SKShaderTileMode. */
export type ShaderTileMode = "Clamp" | "Repeat" | "Mirror" | "Decal";

/**
 * DrawnUi SkiaGradient: colors spread over the control's rect. Linear from Start to End (ratios, or `Angle` in CSS
 * degrees), Circular / Oval centered at Start, Sweep around the center (Value1 start angle, Value2 sweep on the
 * control). `ColorPositions` (0..1, one per color), `TileMode`, `Light` (< 1 darker, > 1 lighter), `Opacity`, `BlendMode`.
 */
export interface SkiaGradient {
  Type?: GradientType;
  Colors: Color[];
  ColorPositions?: number[];
  StartXRatio?: number;
  StartYRatio?: number;
  EndXRatio?: number;
  EndYRatio?: number;
  /** CSS-style angle in degrees; overrides the Start/End ratios for Linear. */
  Angle?: number;
  TileMode?: ShaderTileMode;
  Light?: number;
  Opacity?: number;
  BlendMode?: string;
}

/** DrawnUi RecyclingTemplate: Enabled = pool of cells for the visible range, Disabled = one view per item. */
export type RecyclingTemplate = "Enabled" | "Disabled";

/** DrawnUi MeasuringStrategy (MeasureVisible not ported yet). */
export type MeasuringStrategy = "MeasureAll" | "MeasureFirst" | "MeasureVisible";

/** DrawnUi SnapToChildrenType: snap the scroll to a child after scrolling stops. */
export type SnapToChildrenType = "Disabled" | "Center" | "Side";
/** DrawnUi RelativePositionType for ScrollToIndex. */
export type RelativePositionType = "None" | "Start" | "Center" | "End";

/** DrawnUi SkiaTouchAnimation (Shimmer declared for parity, not ported). */
export type SkiaTouchAnimation = "None" | "Ripple" | "Shimmer";

/** DrawnUi RenderingModeType subset. */
export type RenderingModeType = "Default" | "Accelerated";
