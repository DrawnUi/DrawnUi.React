import type { Path } from "canvaskit-wasm";
import { type DrawingContext } from "../core/SkiaControl";
import { Super } from "../core/Super";
import { type BevelType, type Color, Colors, CornerRadius, SKRect, ScaledSize, type ShapeType, SkiaBevel, type SkiaGradient, SkiaShadow, type SkiaPoint, type StrokeCap, Thickness } from "../core/Types";
import { SkiaLayout } from "./SkiaLayout";

/**
 * Mirrors DrawnUi SkiaShape: a SkiaLayout (Absolute) that paints a geometric background, strokes its outline
 * INSIDE its bounds (the rect is deflated by half the stroke, so the outer stroke edge sits on DrawingRect),
 * and clips its children to the stroke-inset shape. Cached as Operations by default, like DrawnUi.
 */
export class SkiaShape extends SkiaLayout {
  /** Rectangle | Circle | Ellipse | Arc | Path | Polygon | Line (Squricle/Custom draw as Rectangle). Layout is always Absolute. */
  declare Type: ShapeType;
  private cornerRadius: CornerRadius = CornerRadius.Zero;
  /** Uniform number or per-corner CornerRadius, points. */
  get CornerRadius(): CornerRadius | number { return this.cornerRadius; }
  set CornerRadius(v: CornerRadius | number) { this.cornerRadius = typeof v === "number" ? new CornerRadius(v) : v; this.Update(); }
  /** Points; a negative value means device pixels. 0 = no stroke. */
  StrokeWidth = 0;
  /** Color of the outline. Default: Gray. */
  StrokeColor: Color = Colors.Gray;
  /** Ends of open lines and dashes: Round (default), Butt or Square. */
  StrokeCap: StrokeCap = "Round";
  /** Gradient along the outline, used instead of StrokeColor. */
  StrokeGradient?: SkiaGradient;
  /** Dash pattern in points: on, off, on, off. Empty = a solid line. */
  StrokePath?: number[];
  /** How the outline blends with what is behind it, for example "Multiply" or "Screen". */
  StrokeBlendMode = "SrcOver";
  /** Raised (Bevel) or pressed-in (Emboss) edges. Bevel sets their size and colors. */
  BevelType: BevelType = "None";
  private bevel?: SkiaBevel;
  /** Edge depth / colors / opacity; plain `{ Depth, LightColor, ShadowColor, Opacity }` literals accepted. */
  get Bevel(): SkiaBevel | Partial<SkiaBevel> | undefined { return this.bevel; }
  set Bevel(v: SkiaBevel | Partial<SkiaBevel> | undefined) { this.bevel = v ? SkiaBevel.From(v) : undefined; this.Update(); }
  /** Hollow shape: the background is not filled, only the stroke (and children) are drawn. */
  ClipBackgroundColor = false;
  /** Polygon / Line vertices as ratios (0..1) of the shape rect. */
  Points: SkiaPoint[] = [];
  /** SVG path data for Type=Path, fitted and centered inside the rect. */
  PathData?: string;

  private shadows: SkiaShadow[] = [];
  /** Drop shadows painted with the background. Accepts plain objects: `{X, Y, Blur, Opacity, Color}`. */
  get Shadows(): (SkiaShadow | Partial<SkiaShadow>)[] { return this.shadows; }
  set Shadows(v: (SkiaShadow | Partial<SkiaShadow>)[] | undefined) { this.shadows = (v ?? []).map(SkiaShadow.From); this.Update(); }

  protected override PaintsBackgroundWithoutColor(): boolean { return this.shadows.length > 0; }
  /**
   * A fill alone (no children, shadows, stroke or bevel) takes a folded opacity into its paint instead of a layer
   * (drawnui-cross 5l); a subclass that paints more keeps the layer.
   */
  protected override FoldsOpacity(): boolean {
    return this.Views.length === 0 && !this.IsTemplated && this.shadows.length === 0 && !this.UsesStroke() && (this.BevelType === "None" || !this.bevel)
      && this.Paint === SkiaShape.prototype.Paint && this.PaintBackground === SkiaShape.prototype.PaintBackground && this.PaintContent === SkiaShape.prototype.PaintContent;
  }

  /** C# MergeShadowMargin: spread = 3 * Blur * scale around the offset shadow. */
  override ComputeEffectsMargin(scale: number): Thickness {
    const inner = super.ComputeEffectsMargin(scale);
    let l = inner.Left, t = inner.Top, r = inner.Right, b = inner.Bottom;
    for (const s of this.shadows) {
      const spread = 3 * s.Blur * scale, dx = s.X * scale, dy = s.Y * scale;
      l = Math.max(l, spread - dx); t = Math.max(t, spread - dy); r = Math.max(r, spread + dx); b = Math.max(b, spread + dy);
    }
    return new Thickness(l, t, r, b);
  }

  /** C# GetShadowColor: the shadow's Color, with its Opacity as alpha when Color is opaque. */
  static ShadowColor(shadow: SkiaShadow): Float32Array {
    const c = Super.ParseColor(shadow.Color);
    return c[3] >= 0.999 ? Super.CK.Color4f(c[0], c[1], c[2], shadow.Opacity) : c;
  }

  /** C# CreateShadow: DropShadow (shape + shadow) or DropShadowOnly; a fully opaque Color takes the shadow's Opacity. */
  static ShadowFilter(shadow: SkiaShadow, scale: number) {
    const CK = Super.CK;
    const color = SkiaShape.ShadowColor(shadow);
    const make = shadow.ShadowOnly ? CK.ImageFilter.MakeDropShadowOnly : CK.ImageFilter.MakeDropShadow;
    return make(shadow.X * scale, shadow.Y * scale, shadow.Blur * scale, shadow.Blur * scale, color, null);
  }

  constructor() {
    super();
    this.Type = "Rectangle";
    this.UseCache = "Operations";
  }

  /** The blur of a solid fill's shadow, one per sigma in use (C# GetShadowMask); undefined for no blur. */
  private shadowMasks = new Map<number, import("canvaskit-wasm").MaskFilter>();
  private ShadowMask(sigma: number): import("canvaskit-wasm").MaskFilter | undefined {
    if (sigma <= 0) return undefined;
    let mask = this.shadowMasks.get(sigma);
    if (!mask) {
      if (this.shadowMasks.size >= 8) this.DisposeShadowMasks(); // sizes or shadows changed: drop the old ones
      mask = Super.CK.MaskFilter.MakeBlur(Super.CK.BlurStyle.Normal, sigma, true);
      this.shadowMasks.set(sigma, mask);
    }
    return mask;
  }
  private DisposeShadowMasks(): void {
    for (const m of this.shadowMasks.values()) m.delete();
    this.shadowMasks.clear();
  }
  protected override OnDisposing(): void { this.DisposeShadowMasks(); super.OnDisposing(); }

  // ---- geometry ----

  private StrokePixels(scale: number): number {
    if (this.StrokeWidth === 0 || this.StrokeColor === Colors.Transparent) return 0;
    return this.StrokeWidth > 0 ? this.StrokeWidth * scale : -this.StrokeWidth;
  }

  /**
   * The outline the stroke runs on (C# CalculateShapeSizeForStroke): the bounds inset by half the stroke rounded up, at
   * least a pixel, then on whole pixels inward, so a 1 px stroke on a plain rectangle sits on the line between two
   * pixels as upstream draws it.
   */
  private StrokeAwareRect(r: SKRect, scale: number): SKRect {
    if (!this.UsesStroke()) return r;
    const inset = this.StrokeInset(scale);
    return new SKRect(Math.ceil(r.Left + inset), Math.ceil(r.Top + inset), Math.floor(r.Right - inset), Math.floor(r.Bottom - inset));
  }

  /** The fill (C# MeasuredStrokeAwareClipSize): a third of the stroke inside the outline, so it does not show under the stroke's edge. */
  private BackgroundRect(r: SKRect, scale: number): SKRect {
    if (!this.UsesStroke()) return r;
    const o = this.StrokeAwareRect(r, scale), k = this.StrokePixels(scale) / 3;
    return new SKRect(o.Left + k, o.Top + k, o.Right - k, o.Bottom - k);
  }

  /** Pixels the stroke takes on each side (C# GetInflationForStroke): half the stroke rounded up, at least 1; 0 without a stroke. */
  private StrokeInset(scale: number): number {
    if (!this.UsesStroke()) return 0;
    const half = this.StrokePixels(scale) / 2;
    return half < 0.5 ? 1 : Math.ceil(half);
  }

  private UsesStroke(): boolean { return this.StrokeWidth !== 0 && this.StrokeColor !== Colors.Transparent; }

  /** Builds the outline path for rect (canvas pixels). Caller deletes it. */
  /** `radiusReduce`: pixels taken off every corner radius (the fill inside a thick stroke, C# GetCorrectedBackgroundRadii). */
  protected CreateShapePath(rect: SKRect, scale: number, radiusReduce = 0): Path {
    const CK = Super.CK;
    const b = new CK.PathBuilder();
    const type = this.Type;
    if (type === "Circle") {
      const d = Math.min(rect.Width, rect.Height);
      const cx = rect.Left + rect.Width / 2, cy = rect.Top + rect.Height / 2;
      b.addOval(CK.LTRBRect(cx - d / 2, cy - d / 2, cx + d / 2, cy + d / 2));
    } else if (type === "Ellipse") {
      b.addOval(CK.LTRBRect(rect.Left, rect.Top, rect.Right, rect.Bottom));
    } else if (type === "Arc") {
      b.addArc(CK.LTRBRect(rect.Left, rect.Top, rect.Right, rect.Bottom), this.Value1, this.Value2);
    } else if (type === "Polygon" || type === "Line") {
      const pts = this.Points;
      if (pts.length >= 2) {
        const p = (i: number) => [Math.round(rect.Left + pts[i].X * rect.Width), Math.round(rect.Top + pts[i].Y * rect.Height)] as const;
        b.moveTo(...p(0));
        for (let i = 1; i < pts.length; i++) b.lineTo(...p(i));
        if (type === "Polygon") b.close();
      }
    } else if (type === "Path" && this.PathData) {
      const src = CK.Path.MakeFromSVGString(this.PathData);
      if (src) {
        const bounds = src.getBounds(); // [l, t, r, b]
        const w = bounds[2] - bounds[0], h = bounds[3] - bounds[1];
        const s = w > 0 && h > 0 ? Math.min(rect.Width / w, rect.Height / h) : 1;
        const tx = rect.Left + (rect.Width - w * s) / 2 - bounds[0] * s;
        const ty = rect.Top + (rect.Height - h * s) / 2 - bounds[1] * s;
        b.addPath(src, s, 0, tx, 0, s, ty, 0, 0, 1); // addPath(path, 3x3 matrix)
        src.delete();
      }
    } else {
      const c = this.cornerRadius;
      if (c.TopLeft || c.TopRight || c.BottomLeft || c.BottomRight) {
        const k = (v: number) => Math.max(0, v * scale - radiusReduce);
        const tl = k(c.TopLeft), tr = k(c.TopRight), br = k(c.BottomRight), bl = k(c.BottomLeft);
        b.addRRect(Float32Array.of(rect.Left, rect.Top, rect.Right, rect.Bottom, tl, tl, tr, tr, br, br, bl, bl));
      } else {
        b.addRect(CK.LTRBRect(rect.Left, rect.Top, rect.Right, rect.Bottom));
      }
    }
    const path = b.detach();
    b.delete();
    return path;
  }

  /** Children live inside the stroke (C# CalculateContentSizeForStroke: the shape inset by StrokeInset) + Padding. */
  private ChildrenRect(): SKRect {
    const s = this.StrokeInset(this.RenderingScale);
    const r = this.DrawingRect;
    return new SKRect(r.Left + s, r.Top + s, r.Right - s, r.Bottom - s);
  }

  /**
   * C# GetContentSizeForAutosizeInPixels: a shape sized by its content adds its stroke (StrokeInset on each side), so the
   * children keep the room they measured inside the stroke; a shape given its size measures its children in that size minus
   * the stroke.
   */
  protected override MeasureAbsolute(widthConstraint: number, heightConstraint: number, scale: number): ScaledSize {
    const s = this.StrokeInset(scale);
    if (s === 0) return super.MeasureAbsolute(widthConstraint, heightConstraint, scale);
    const m = super.MeasureAbsolute(Math.max(0, widthConstraint - 2 * s), Math.max(0, heightConstraint - 2 * s), scale);
    if (this.fitContentPixels) this.fitContentPixels = { Width: this.fitContentPixels.Width + 2 * s, Height: this.fitContentPixels.Height + 2 * s };
    return ScaledSize.FromPixels(m.Pixels.Width + 2 * s, m.Pixels.Height + 2 * s, scale);
  }

  /** Clip for overlay effects (ripple) and children: the shape itself, inset by the stroke. */
  override CreateClip(): Path {
    return this.CreateShapePath(this.ChildrenRect(), this.RenderingScale);
  }

  // ---- layout ----

  protected override OnLayoutChanged(): void {
    // Absolute layout of children inside the stroke-inset rect, then Padding (handled by base via DrawingRect).
    const saved = this.DrawingRect;
    (this as { DrawingRect: SKRect }).DrawingRect = this.ChildrenRect();
    super.OnLayoutChanged();
    (this as { DrawingRect: SKRect }).DrawingRect = saved;
  }

  // ---- paint ----

  /** C# SkiaShape: the fill's blend mode is the shape's FillBlendMode, also over a FillGradient's own. */
  protected override CreateBackgroundPaint(rect: SKRect): import("canvaskit-wasm").Paint {
    const paint = super.CreateBackgroundPaint(rect);
    if (this.FillBlendMode !== "SrcOver") paint.setBlendMode(Super.CK.BlendMode[this.FillBlendMode]);
    return paint;
  }

  protected override PaintBackground(ctx: DrawingContext): void {
    const type = this.Type;
    if (type === "Arc" || type === "Line") return; // open shapes: stroke only
    const CK = Super.CK;
    const canvas = ctx.Context.Canvas;
    const rect = this.BackgroundRect(ctx.Destination, ctx.Scale);
    // inside a stroke wider than a point the corners of the fill are rounded less (C# GetCorrectedBackgroundRadii)
    const outline = this.StrokeAwareRect(ctx.Destination, ctx.Scale);
    const reduce = this.UsesStroke() && this.StrokeWidth > 1 ? Math.min((outline.Width - rect.Width) / 2, (outline.Height - rect.Height) / 2) : 0;
    const path = this.CreateShapePath(rect, ctx.Scale, reduce);
    // C# PaintWithShadowsInternal: the fill is drawn once per shadow with its shadow under it; a hollow shape
    // (ClipBackgroundColor) clips its own outline away so only the shadow outside remains. A solid fill takes a blurred
    // copy of its shape (a mask filter, Skia's fast path for rects and rounded rects); a drop-shadow image filter gives
    // the same pixels but blurs a whole layer the size of the shape. A fully opaque gradient takes the mask too (its shadow
    // is the shape's); other gradients and blend-mode fills keep the image filter: their shadow follows the fill's alpha
    // (C# 5eb55954e and its opaque-gradient rule).
    const gradient = this.FillGradient && this.FillGradientPaintsBackground() ? this.FillGradient : undefined;
    const solid = this.FillBlendMode === "SrcOver" && (!gradient || SkiaShape.OpaqueGradient(gradient));
    for (const shadow of this.shadows) {
      const paint = this.CreateBackgroundPaint(rect);
      if (this.ClipBackgroundColor) paint.setColor(Super.ParseColor(this.StrokeColor === Colors.Transparent ? Colors.Black : this.StrokeColor));
      const saved = canvas.save();
      if (this.ClipBackgroundColor) canvas.clipPath(path, CK.ClipOp.Difference, true);
      if (solid) {
        const fill = paint.getColor(), c = SkiaShape.ShadowColor(shadow);
        const shadowPaint = paint.copy();
        shadowPaint.setShader(null); // the shadow is the shape in the shadow color, the fill keeps its gradient
        shadowPaint.setColor(CK.Color4f(c[0], c[1], c[2], c[3] * fill[3]));
        const mask = this.ShadowMask(shadow.Blur * ctx.Scale);
        if (mask) shadowPaint.setMaskFilter(mask);
        const at = canvas.save();
        canvas.translate(shadow.X * ctx.Scale, shadow.Y * ctx.Scale);
        canvas.drawPath(path, shadowPaint);
        canvas.restoreToCount(at);
        shadowPaint.delete();
        if (!shadow.ShadowOnly) canvas.drawPath(path, paint);
      } else {
        const filter = SkiaShape.ShadowFilter(shadow, ctx.Scale);
        paint.setImageFilter(filter);
        canvas.drawPath(path, paint);
        filter.delete();
      }
      canvas.restoreToCount(saved);
      paint.delete();
    }
    if (!this.ClipBackgroundColor && (this.shadows.length === 0 || this.shadows.some((s) => s.ShadowOnly))) {
      const paint = this.CreateBackgroundPaint(rect);
      canvas.drawPath(path, paint);
      paint.delete();
    }
    path.delete();
  }

  /**
   * A gradient that paints every pixel of the shape fully opaque: every color alpha 255, opacity 1 or more, no Decal tile
   * mode (it leaves the outside empty), not Conical (a two-point conical gradient can leave parts unpainted), no blend mode.
   */
  private static OpaqueGradient(g: SkiaGradient): boolean {
    const type = g.Type ?? "Linear";
    if (type === "None" || type === "Conical" || g.TileMode === "Decal" || (g.Opacity ?? 1) < 1 || (g.BlendMode && g.BlendMode !== "SrcOver")) return false;
    return !!g.Colors?.length && g.Colors.every((c) => Super.ParseColor(c)[3] >= 1);
  }

  /** C# PaintBevelEffect: two stroked edge paths (top/left and bottom/right) in the light / shadow colors. */
  private PaintBevelEffect(ctx: DrawingContext, rect: SKRect, depth: number): void {
    const bevel = this.bevel;
    if (this.BevelType === "None" || !bevel || depth <= 0) return;
    const CK = Super.CK;
    const tl = new CK.PathBuilder(), br = new CK.PathBuilder();
    const half = depth / 2;
    const type = this.Type;
    const arc = (b: import("canvaskit-wasm").PathBuilder, l: number, t: number, r: number, bt: number, start: number, sweep: number) => b.addArc(CK.LTRBRect(l, t, r, bt), start, sweep);
    if (type === "Rectangle") {
      const c = this.cornerRadius, s = ctx.Scale;
      const rTL = c.TopLeft * s, rTR = c.TopRight * s, rBR = c.BottomRight * s, rBL = c.BottomLeft * s;
      if (rTL === 0 && rTR === 0 && rBR === 0 && rBL === 0) {
        tl.moveTo(rect.Left, rect.Top + half); tl.lineTo(rect.Right, rect.Top + half);
        tl.moveTo(rect.Left + half, rect.Top); tl.lineTo(rect.Left + half, rect.Bottom);
        br.moveTo(rect.Left, rect.Bottom - half); br.lineTo(rect.Right, rect.Bottom - half);
        br.moveTo(rect.Right - half, rect.Top); br.lineTo(rect.Right - half, rect.Bottom);
      } else {
        if (rTL > half) arc(tl, rect.Left + half, rect.Top + half, rect.Left + 2 * rTL - half, rect.Top + 2 * rTL - half, 180, 90);
        tl.moveTo(rect.Left + rTL, rect.Top + half); tl.lineTo(rect.Right - rTR, rect.Top + half);
        if (rTR > half) arc(tl, rect.Right - 2 * rTR + half, rect.Top + half, rect.Right - half, rect.Top + 2 * rTR - half, 270, 45);
        if (rBL > half) arc(tl, rect.Left + half, rect.Bottom - 2 * rBL + half, rect.Left + 2 * rBL - half, rect.Bottom - half, 135, 45);
        tl.moveTo(rect.Left + half, rect.Top + rTL); tl.lineTo(rect.Left + half, rect.Bottom - rBL);
        if (rTR > half) arc(br, rect.Right - 2 * rTR + half, rect.Top + half, rect.Right - half, rect.Top + 2 * rTR - half, 315, 45);
        br.moveTo(rect.Right - half, rect.Top + rTR); br.lineTo(rect.Right - half, rect.Bottom - rBR);
        if (rBR > half) arc(br, rect.Right - 2 * rBR + half, rect.Bottom - 2 * rBR + half, rect.Right - half, rect.Bottom - half, 0, 90);
        if (rBL > half) arc(br, rect.Left + half, rect.Bottom - 2 * rBL + half, rect.Left + 2 * rBL - half, rect.Bottom - half, 90, 45);
        br.moveTo(rect.Left + rBL, rect.Bottom - half); br.lineTo(rect.Right - rBR, rect.Bottom - half);
      }
    } else if (type === "Circle" || type === "Ellipse") {
      let l = rect.Left, t = rect.Top, r = rect.Right, b = rect.Bottom;
      if (type === "Circle") { const d = Math.min(rect.Width, rect.Height), cx = rect.Left + rect.Width / 2, cy = rect.Top + rect.Height / 2; l = cx - d / 2; r = cx + d / 2; t = cy - d / 2; b = cy + d / 2; }
      arc(tl, l + half, t + half, r - half, b - half, 135, 180);
      arc(br, l + half, t + half, r - half, b - half, 315, 180);
    } else if (type === "Path" && this.PathData) {
      // C# SKPathMeasure: first half of the outline is the light edge, second half the shadow edge
      const path = this.CreateShapePath(rect, ctx.Scale);
      const iter = new CK.ContourMeasureIter(path, false, 1);
      const contour = iter.next();
      if (contour) {
        const len = contour.length();
        const a = contour.getSegment(0, len / 2, true), b = contour.getSegment(len / 2, len, true);
        tl.addPath(a); br.addPath(b);
        a.delete(); b.delete(); contour.delete();
      }
      iter.delete(); path.delete();
    } else if (type === "Polygon" && this.Points.length >= 3) {
      const pts = this.Points, cx = rect.Left + rect.Width / 2, cy = rect.Top + rect.Height / 2;
      const p = (i: number) => [rect.Left + pts[i].X * rect.Width, rect.Top + pts[i].Y * rect.Height] as const;
      for (let i = 0; i < pts.length; i++) {
        const [x1, y1] = p(i), [x2, y2] = p((i + 1) % pts.length);
        const mx = (x1 + x2) / 2, my = (y1 + y2) / 2;
        const light = (mx <= cx && my <= cy) || (mx <= cx && my >= cy) || (mx >= cx && my <= cy);
        const b = light ? tl : br;
        b.moveTo(x1, y1); b.lineTo(x2, y2);
      }
    }
    const topLeft = tl.detach(), bottomRight = br.detach();
    tl.delete(); br.delete();
    const paint = new CK.Paint();
    paint.setAntiAlias(true);
    paint.setStyle(CK.PaintStyle.Stroke);
    paint.setStrokeWidth(depth);
    const withAlpha = (c: Color) => { const f = Super.ParseColor(c); return Float32Array.of(f[0], f[1], f[2], bevel.Opacity); };
    const light = withAlpha(bevel.LightColor), shadow = withAlpha(bevel.ShadowColor);
    const canvas = ctx.Context.Canvas;
    paint.setColor(this.BevelType === "Bevel" ? light : shadow); canvas.drawPath(topLeft, paint);
    paint.setColor(this.BevelType === "Bevel" ? shadow : light); canvas.drawPath(bottomRight, paint);
    paint.delete(); topLeft.delete(); bottomRight.delete();
  }

  protected override Paint(ctx: DrawingContext): void {
    const CK = Super.CK;
    const canvas = ctx.Context.Canvas;
    if (this.BevelType !== "None" && this.bevel) this.PaintBevelEffect(ctx, this.StrokeAwareRect(ctx.Destination, ctx.Scale), this.bevel.Depth * ctx.Scale);
    if (this.Views.length > 0) {
      const clip = this.CreateClip();
      const saved = canvas.save();
      canvas.clipPath(clip, CK.ClipOp.Intersect, true);
      super.Paint(ctx); // children
      canvas.restoreToCount(saved);
      clip.delete();
    }
    if (this.UsesStroke()) {
      const scale = ctx.Scale, px = this.StrokePixels(scale), type = this.Type;
      let rect = this.StrokeAwareRect(ctx.Destination, scale);
      const c = this.cornerRadius;
      const rounded = type === "Rectangle" && !!(c.TopLeft || c.TopRight || c.BottomLeft || c.BottomRight);
      // C# PaintStroke: on curves a stroke of a point or less is thinned (its antialiasing makes it look heavier than
      // the straight parts), a thin rounded rectangle runs through pixel centers, a line is at least a pixel wide
      const curved = rounded || type === "Circle" || type === "Ellipse" || type === "Arc" || type === "Path";
      const width = type === "Line" ? Math.max(1, px) : curved && px <= scale ? px * 0.55 : px;
      if (rounded && px <= 2 * scale) {
        const even = (v: number) => { const r = Math.round(v); return Math.abs(v % 1) === 0.5 && r % 2 !== 0 ? r - 1 : r; }; // C# Math.Round: ties to even
        rect = new SKRect(even(rect.Left) + 0.5, even(rect.Top) + 0.5, even(rect.Right) - 0.5, even(rect.Bottom) - 0.5);
      }
      const path = this.CreateShapePath(rect, scale);
      const paint = new CK.Paint();
      paint.setAntiAlias(true);
      paint.setStyle(CK.PaintStyle.Stroke);
      paint.setStrokeWidth(width);
      paint.setColor(Super.ParseColor(this.StrokeColor));
      if (this.StrokeGradient) this.SetupGradient(paint, this.StrokeGradient, rect);
      const blend = (CK.BlendMode as unknown as Record<string, import("canvaskit-wasm").BlendMode>)[this.StrokeBlendMode];
      if (blend && this.StrokeBlendMode !== "SrcOver") paint.setBlendMode(blend);
      paint.setStrokeCap(this.StrokeCap === "Butt" ? CK.StrokeCap.Butt : this.StrokeCap === "Square" ? CK.StrokeCap.Square : CK.StrokeCap.Round);
      paint.setStrokeJoin(this.StrokeCap === "Round" ? CK.StrokeJoin.Round : CK.StrokeJoin.Miter);
      const dash = this.StrokePath?.length ? CK.PathEffect.MakeDash(this.StrokePath.map((v) => Math.round(v * scale)), 0) : null;
      if (dash) paint.setPathEffect(dash);
      canvas.drawPath(path, paint);
      dash?.delete();
      paint.delete();
      path.delete();
    }
  }
}

/** DrawnUi SkiaFrame = SkiaShape Type=Rectangle (alias, not a layout type). */
export class SkiaFrame extends SkiaShape {}
