import type { Canvas as SkCanvas, Image, Paint, Path, SkPicture, Surface } from "canvaskit-wasm";
import { Super } from "./Super";
import { SkiaStyles } from "./Styles";
import { type Color, Colors, type LayoutOptions, SKRect, ScaledSize, type SkiaCacheType, type SkiaGradient, type SkiaTouchAnimation, Thickness, type ThicknessValue } from "./Types";
import { ActionOnTickAnimator, type AnimatorBase, type IOverlayEffect, RippleAnimator, SkiaValueAnimator } from "./Animators";
import { Easing } from "./Easing";
import type { Canvas } from "./Canvas";
import type { InputKey } from "./KeyboardManager";
import type { BlendMode } from "./ImageEffects";
import { AccessibilityModals, Aria } from "./Accessibility";
import { ContextMenuEventArgs, ControlTappedEventArgs, GestureEventProcessingInfo, type LockTouch, SKPoint, SkiaGesturesInfo, SkiaGesturesParameters, TouchActionEventArgs } from "./Gestures";
import { type CachedTexture, type IPostRendererEffect, IsPostRendererEffect, type SkiaEffect } from "./SkiaEffect";

/** Mirrors DrawnUi DrawingContext: ctx.Context.Canvas / Surface, ctx.Destination (pixels), ctx.Scale. */
export interface DrawingContext {
  /**
   * Surface = where the pixels end up (an Image cache surface or the on-screen one), Origin = that surface's top-left
   * in canvas pixels (caches are translated to their own origin), Recording = the canvas records a picture
   * (Operations cache) that is replayed on Surface later.
   */
  Context: {
    Canvas: SkCanvas; Surface?: Surface; Origin?: { X: number; Y: number }; Recording?: boolean;
    /** The picture being recorded is drawn scaled, turned, skewed or projected: images blitted into it sample smoothly (C#). */
    PlaybackDistorted?: boolean;
    /** An image cache (or a picture holding one) was blitted here (C#): the picture is recorded again when its playback distortion changes. */
    HasImageBlits?: boolean;
  };
  Destination: SKRect;
  Scale: number;
  /**
   * Opacity folded into the draws instead of a layer (drawnui-cross 5l): the control painting multiplies it into its
   * paints, an Image cache takes it at its blit. Absent = 1.
   */
  Alpha?: number;
}

/** Mirrors DrawnUi CachedObject: what a cached control replays instead of repainting. */
export class CachedObject {
  constructor(
    readonly Type: SkiaCacheType,
    /** Rect the content was recorded for, canvas pixels at recording time. */
    readonly Bounds: SKRect,
    readonly Scale: number,
    readonly Picture?: SkPicture,
    /** The pixels; an Image cache's surface is rounded up to a size step (`Bucket`), its content is the top-left `Width` x `Height`. */
    readonly Image?: Image,
    /** The cache's own pixel size (the image's size unless it was rounded up). */
    readonly Width = Image?.width() ?? 0,
    readonly Height = Image?.height() ?? 0,
  ) {}

  /**
   * Image caches record into surfaces rounded up to a step (32 px up to 256, 64 up to 1024, 128 above): Skia reuses a
   * freed GPU texture only at the same size, so rows of uneven heights share textures instead of each new height
   * allocating one (drawnui-cross 5m).
   */
  static Bucket(n: number): number {
    const step = n <= 256 ? 32 : n <= 1024 ? 64 : 128;
    return Math.ceil(n / step) * step;
  }

  /** The image is bigger than the cache's own pixels. */
  get IsBucketed(): boolean { return !!this.Image && (this.Image.width() !== this.Width || this.Image.height() !== this.Height); }

  /**
   * The cache's pixels at exactly its size, for readers of it as a texture (shader effects): the image itself, or a
   * copy of its top-left part made on the first call (on `main`'s GPU context when given) and kept while the cache lives.
   */
  GetExactImage(main?: Surface): Image | undefined {
    if (!this.Image || !this.IsBucketed) return this.Image;
    if (this.exactImage) return this.exactImage;
    const CK = Super.CK;
    const surface = main?.makeSurface({ ...main.imageInfo(), width: this.Width, height: this.Height }) ?? CK.MakeSurface(this.Width, this.Height);
    if (!surface) return undefined;
    const canvas = surface.getCanvas();
    canvas.clear(CK.TRANSPARENT);
    canvas.drawImage(this.Image, 0, 0);
    this.exactImage = surface.makeImageSnapshot();
    surface.dispose();
    return this.exactImage;
  }
  private exactImage?: Image;

  /** Canvas.GpuEpoch it was made in: after a WebGL context restore it is remade (a picture may replay old GPU images). */
  Epoch = 0;
  /** A picture recorded to be drawn distorted: the images in it sample smoothly (C# CachedObject.PlaybackDistorted). */
  PlaybackDistorted = false;
  /** A picture holding image blits, whose sampling was fixed when it was recorded (C# CachedObject.HasImageBlits). */
  HasImageBlits = false;
  /** The folded opacity a picture was recorded with (drawnui-cross 5l); 1 for an image, whose blit takes it instead. */
  Alpha = 1;

  /** C# PaintRenderObject: the blit paint is antialiased (else a turned bitmap keeps stair steps along its own border), dithered when distorted. */
  private static blitPaint?: Paint;
  private static blitPaintDithered?: Paint;
  private static blitPaintAlpha?: Paint;
  private static blitPaintAlphaDithered?: Paint;
  private static BlitPaint(dither: boolean, alpha = 1): Paint {
    const CK = Super.CK;
    const make = () => { const p = new CK.Paint(); p.setAntiAlias(true); p.setDither(dither); return p; };
    if (alpha < 1) {
      // a folded opacity (drawnui-cross 5l): the blit takes it
      const p = dither ? (CachedObject.blitPaintAlphaDithered ??= make()) : (CachedObject.blitPaintAlpha ??= make());
      p.setAlphaf(alpha);
      return p;
    }
    return dither ? (CachedObject.blitPaintDithered ??= make()) : (CachedObject.blitPaint ??= make());
  }

  /**
   * Replays the cache with its top-left moved to (left, top); `smooth` = an image drawn distorted (linear + mipmaps),
   * `main` = the surface whose GPU context makes the exact-size copy a rounded-up image needs for that.
   */
  Draw(canvas: SkCanvas, left: number, top: number, smooth = false, main?: Surface, alpha = 1): void {
    const CK = Super.CK;
    if (this.Image) {
      // nearest keeps a bitmap blitted 1:1 sharp; once scaled, turned or projected it needs smooth sampling (C# 1e4610f6)
      if (smooth) {
        // CanvasKit samples a source rect strictly only with nearest (drawImageRect): a rounded-up image drawn smooth
        // would blend in its transparent rest at the edges, so that draw uses the exact-size copy (as DrawnUi.Net)
        const image = this.GetExactImage(main) ?? this.Image;
        canvas.drawImageOptions(image, left, top, CK.FilterMode.Linear, CK.MipmapMode.Linear, CachedObject.BlitPaint(true, alpha));
      } else if (this.IsBucketed) {
        canvas.drawImageRect(this.Image, CK.LTRBRect(0, 0, this.Width, this.Height), CK.LTRBRect(left, top, left + this.Width, top + this.Height), CachedObject.BlitPaint(false, alpha), false);
      } else canvas.drawImageOptions(this.Image, left, top, CK.FilterMode.Nearest, CK.MipmapMode.None, CachedObject.BlitPaint(false, alpha));
    } else if (this.Picture) {
      const saved = canvas.save();
      canvas.translate(left - this.Bounds.Left, top - this.Bounds.Top);
      canvas.drawPicture(this.Picture);
      canvas.restoreToCount(saved);
    }
  }

  /**
   * C# GetPictureImage: the picture of a picture cache (Operations, OperationsFull) drawn into an image, made on the
   * first call (on `main`'s GPU context when given) and kept as long as this cache lives. Shader effects read it as
   * their input, so on such a control they work on its own content, as on an Image cache.
   */
  GetPictureImage(main?: Surface): Image | undefined {
    if (this.pictureImage || !this.Picture) return this.pictureImage;
    const w = Math.ceil(this.Bounds.Width), h = Math.ceil(this.Bounds.Height);
    if (w <= 0 || h <= 0) return undefined;
    const surface = main?.makeSurface({ ...main.imageInfo(), width: w, height: h }) ?? Super.CK.MakeSurface(w, h);
    if (!surface) return undefined;
    const canvas = surface.getCanvas();
    canvas.clear(Super.CK.TRANSPARENT);
    canvas.translate(-this.Bounds.Left, -this.Bounds.Top);
    canvas.drawPicture(this.Picture);
    this.pictureImage = surface.makeImageSnapshot();
    surface.dispose(); // a CK.MakeSurface fallback owns its pixels
    return this.pictureImage;
  }
  private pictureImage?: Image;
  /** The picture drawn into an image, once GetPictureImage made it. */
  get PictureImage(): Image | undefined { return this.pictureImage; }

  Dispose(): void {
    this.Picture?.delete();
    this.Image?.delete();
    this.exactImage?.delete();
    this.exactImage = undefined;
    this.pictureImage?.delete();
    this.pictureImage = undefined;
  }
}

/**
 * Base of every drawn control. Same contract as DrawnUi SkiaControl:
 * Measure(constraints px, scale) -> MeasuredSize (includes Margin),
 * Arrange(destination px) -> DrawingRect,
 * Render(ctx) -> background + Paint(ctx),
 * ProcessGestures(args, apply) -> consumer or null.
 */
/**
 * Controls holding something outside the tree while they are on a canvas (a focused editor's keys and caret timer, a
 * game's keys): the canvas calls their OnLeftCanvas when they leave it with a removed or disposed subtree.
 */
export const CanvasLeaveWatchers = new Set<SkiaControl>();

export class SkiaControl {
  // ---- layout properties (points) ----
  // a change of these measures the control again, as the C# bindable properties do (NeedInvalidateMeasure)
  private _horizontalOptions: LayoutOptions = "Start";
  get HorizontalOptions(): LayoutOptions { return this._horizontalOptions; }
  set HorizontalOptions(v: LayoutOptions) { if (this._horizontalOptions === v) return; this._horizontalOptions = v; this.LayoutPropertyChanged(); }
  private _verticalOptions: LayoutOptions = "Start";
  get VerticalOptions(): LayoutOptions { return this._verticalOptions; }
  set VerticalOptions(v: LayoutOptions) { if (this._verticalOptions === v) return; this._verticalOptions = v; this.LayoutPropertyChanged(); }
  private _widthRequest: number = -1;
  /** -1 = auto. */
  get WidthRequest(): number { return this._widthRequest; }
  set WidthRequest(v: number) { if (this._widthRequest === v) return; this._widthRequest = v; this.LayoutPropertyChanged(); }
  private _heightRequest: number = -1;
  get HeightRequest(): number { return this._heightRequest; }
  set HeightRequest(v: number) { if (this._heightRequest === v) return; this._heightRequest = v; this.LayoutPropertyChanged(); }
  private _maximumWidthRequest: number = -1;
  /** Caps the available size (points); a Fill control fills only up to it and stays start-aligned, like DrawnUi. -1 = none. */
  get MaximumWidthRequest(): number { return this._maximumWidthRequest; }
  set MaximumWidthRequest(v: number) { if (this._maximumWidthRequest === v) return; this._maximumWidthRequest = v; this.LayoutPropertyChanged(); }
  private _maximumHeightRequest: number = -1;
  get MaximumHeightRequest(): number { return this._maximumHeightRequest; }
  set MaximumHeightRequest(v: number) { if (this._maximumHeightRequest === v) return; this._maximumHeightRequest = v; this.LayoutPropertyChanged(); }
  private _minimumWidthRequest: number = -1;
  /** Floors the measured size (points). -1 = none. */
  get MinimumWidthRequest(): number { return this._minimumWidthRequest; }
  set MinimumWidthRequest(v: number) { if (this._minimumWidthRequest === v) return; this._minimumWidthRequest = v; this.LayoutPropertyChanged(); }
  private _minimumHeightRequest: number = -1;
  get MinimumHeightRequest(): number { return this._minimumHeightRequest; }
  set MinimumHeightRequest(v: number) { if (this._minimumHeightRequest === v) return; this._minimumHeightRequest = v; this.LayoutPropertyChanged(); }
  // Port of the C# attached properties SkiaLayout.Column / Row / ColumnSpan / RowSpan.
  /** Place of the control in its parent SkiaGrid: Column and Row count from 0, ColumnSpan and RowSpan count tracks. */
  Column = 0;
  Row = 0;
  ColumnSpan = 1;
  RowSpan = 1;
  private margin: Thickness = Thickness.Zero;
  /** Space around the control in points. A single number applies to every side. */
  get Margin(): Thickness { return this.margin; }
  set Margin(v: ThicknessValue) { const t = Thickness.From(v); if (Thickness.Same(this.margin, t)) return; this.margin = t; this.LayoutPropertyChanged(); }
  /**
   * DrawnUi LockRatio: 0 = off; positive = square of the LARGER of the two sizes (requests or constraints),
   * negative = square of the SMALLER one. Infinite sides are ignored, so WidthRequest=150 + LockRatio=1 = 150x150.
   */
  private _lockRatio = 0;
  get LockRatio(): number { return this._lockRatio; }
  set LockRatio(v: number) { if (this._lockRatio === v) return; this._lockRatio = v; this.LayoutPropertyChanged(); }
  /** Set while the React reconciler applies props: it measures the control again once, after all of them. */
  static applyingProps = false;
  /** A layout property changed: measure again (nothing while it is being built: NeedMeasure is still true). */
  protected LayoutPropertyChanged(): void { if (!SkiaControl.applyingProps && !this.NeedMeasure) this.InvalidateMeasure(); }
  BackgroundColor?: Color;
  /** Gradient painted as the background (over BackgroundColor). */
  FillGradient?: SkiaGradient;
  /**
   * How the background blends with what is behind it, for example "Multiply" or "Screen". A FillGradient uses its own
   * BlendMode, except on a SkiaShape, where this one applies.
   */
  FillBlendMode: BlendMode = "SrcOver";
  IsVisible = true;
  Tag?: string;

  // ---- render transforms (MAUI VisualElement names; points, applied at render around DrawingRect) ----
  TranslationX = 0;
  TranslationY = 0;
  /** Degrees, around (AnchorX, AnchorY). */
  Rotation = 0;
  ScaleX = 1;
  ScaleY = 1;
  /** Degrees. */
  SkewX = 0;
  SkewY = 0;
  /** Tilt around the horizontal axis in degrees, seen with perspective. */
  RotationX = 0;
  /** Turn around the vertical axis in degrees, seen with perspective. */
  RotationY = 0;
  /** Rotation in the screen plane in degrees, applied after RotationX and RotationY. */
  RotationZ = 0;
  /**
   * Moves the control toward the viewer (positive, bigger) or away (negative, smaller). The scale is 576 / (576 -
   * TranslationZ).
   */
  TranslationZ = 0;
  /** Pivot for Rotation/Scale/Skew as a fraction of the box (MAUI default 0.5). */
  AnchorX = 0.5;
  AnchorY = 0.5;
  /** 0..1, applied as a layer alpha over the whole subtree (MAUI VisualElement.Opacity). */
  Opacity = 1;
  /** Clip everything this control draws (content, children, effects per ClipEffects) to its DrawingRect. */
  IsClippedToBounds = false;
  /** Offset in points applied when the control is drawn, with Top. It does not change the layout. */
  Left = 0;
  Top = 0;
  private zIndex = 0;
  /** Order among siblings. A higher value is drawn on top and receives gestures first. */
  get ZIndex(): number { return this.zIndex; }
  set ZIndex(v: number) { if (this.zIndex !== v) { this.zIndex = v; this.Parent?.InvalidateViewsOrder(); this.RepaintComposition(); } }
  /** A layout re-sorts its children by ZIndex on the next draw (C# _orderedChildren reset). */
  InvalidateViewsOrder(): void {}
  // C# DefineAvailableSize.
  /**
   * Part of the available space a Fill control takes, from 0 to 1 (VerticalFillRatio for the height). Alignment still
   * uses the full space.
   */
  HorizontalFillRatio = 1;
  VerticalFillRatio = 1;

  /** Sets ScaleX and ScaleY together (MAUI Scale). */
  get Scale(): number { return this.ScaleX; }
  set Scale(v: number) { this.ScaleX = v; this.ScaleY = v; }
  get HasTransform(): boolean {
    return this.TranslationX !== 0 || this.TranslationY !== 0 || this.Left !== 0 || this.Top !== 0 || this.Rotation !== 0 || this.ScaleX !== 1 || this.ScaleY !== 1 || this.SkewX !== 0 || this.SkewY !== 0 || this.Has3d;
  }
  private get Has3d(): boolean { return this.RotationX !== 0 || this.RotationY !== 0 || this.RotationZ !== 0 || this.TranslationZ !== 0; }
  /** Matrix applied at the last render (canvas space), undefined when none; gestures map through its inverse. */
  RenderTransformMatrix?: number[];
  /** Generic numeric parameters (DrawnUi Value1/Value2): SkiaShape Arc uses start angle / sweep angle in degrees. */
  Value1 = 0;
  Value2 = 0;
  /** Extra points beyond the viewport a virtualized layout keeps realized (DrawnUi VirtualisationInflated). */
  VirtualisationInflated = 0;

  // ---- data binding (MAUI BindableObject subset) ----
  private bindingContext: unknown = undefined;
  /** Bound item; recycled cells get a new one on every rebind. */
  get BindingContext(): unknown { return this.bindingContext; }
  set BindingContext(value: unknown) {
    if (this.bindingContext === value) return;
    this.bindingContext = value;
    this.OnBindingContextChanged();
    this.Superview?.Hover?.RequestCheck(); // a recycled cell under a still mouse now shows another item
  }
  /** Index of the bound item inside its ItemsSource, -1 when not templated. */
  ContextIndex = -1;
  /** Override to react to a new BindingContext (DrawnUi ContextPropertyChanged / cell SetContent). */
  protected OnBindingContextChanged(): void {}

  // ---- caching (same names as DrawnUi) ----
  /** What to cache for this subtree; see SkiaCacheType. Layouts default to None, SkiaLabel/SkiaSvg to Operations. */
  UseCache: SkiaCacheType = "None";
  /**
   * The control chooses its cache by its state instead of UseCache alone (C# AutoCache), and gives the app's UseCache
   * back whenever it does not choose, or when AutoCache is set to false. On by default on SkiaScroll (Operations at rest)
   * and SkiaDrawer (Operations while it moves).
   */
  AutoCache = false;
  /** With AutoCache: the cache type for the control's current state; undefined = the app's UseCache. */
  protected AutoCacheType(): SkiaCacheType | undefined { return undefined; }
  private autoCacheLast?: SkiaCacheType;
  /** The cache type actually applied (None while caching is disabled globally). */
  get UsingCacheType(): SkiaCacheType {
    if (!Super.CacheEnabled) return "None";
    let use = this.UseCache;
    if (this.AutoCache) {
      const auto = this.AutoCacheType();
      // another type than in the frame before: what the old one recorded is not this state
      if (auto !== this.autoCacheLast) { this.autoCacheLast = auto; this.cacheDirty = true; }
      if (auto) use = auto;
    }
    switch (use) {
      case "None": return "None";
      case "Operations": case "OperationsFull": return "Operations";
      case "ImageDoubleBuffered": return "ImageDoubleBuffered";
      case "ImageComposite": case "ImageCompositeGPU": return "ImageComposite";
      default: return "Image"; // Image, GPU -> single offscreen image
    }
  }
  /** @internal True when the control uses the ImageComposite cache: only changed children are drawn again. */
  get IsCacheComposite(): boolean { return this.UsingCacheType === "ImageComposite"; }
  /** Children reported dirty since the last composite record (C# DirtyChildrenInternal, filled by RepaintComposition). */
  readonly DirtyChildrenInternal = new Set<SkiaControl>();
  /** True while a composite re-record paints only the dirty children (C# IsRenderingWithComposition). */
  IsRenderingWithComposition = false;
  /** Composite surface kept across records; its size follows the expanded cache rect. */
  private compositeSurface?: Surface;
  /** Own content or structure changed: the next composite record is a full one. */
  private compositeFull = true;
  /** Where the kept composite surface starts relative to DrawingRect (the effects margin it was laid out with). */
  private compositeInsetX = 0;
  private compositeInsetY = 0;
  /** Canvas-pixel bounds this control covered when its parent last recorded it (composite erase region). */
  private lastCompositeBounds?: SKRect;
  /**
   * What the last composite record did (diagnostics): "full" or "partial", the number of children re-recorded and which
   * ones; Areas: the pixels erased and drawn again for changes deeper than a child (C# Areas), Changed: the controls
   * those areas belong to (C# Changed).
   */
  LastCompositeRecord: { Mode: "full" | "partial"; Children: number; Dirty: readonly SkiaControl[]; Areas: readonly SKRect[]; Changed: readonly SkiaControl[] } =
    { Mode: "full", Children: 0, Dirty: [], Areas: [], Changed: [] };
  /** C# MaxCompositionAreas: more areas than this in one composite record draw it whole instead. */
  static MaxCompositionAreas = 16;
  /** C# MaxCompositionShare: areas covering more than this share of a composite draw it whole instead. */
  static MaxCompositionShare = 0.5;
  /**
   * Changes deeper than a direct child since the last composite record (drawnui-cross 6m): the control, the direct child
   * it is in, where it was drawn before the change (its own drawn bounds, as drawn) and its rect then.
   */
  private compositeDeep?: { Origin: SkiaControl; Child: SkiaControl; Before: SKRect; Rect: SKRect }[];
  /** Set while an UpdateDraw climbs: the ancestors re-measure but an ImageComposite among them keeps its partial record. */
  private static drawOrigin: SkiaControl | null = null;
  /** The children a composite record can re-record individually; layouts return their views. */
  protected GetCompositeChildren(): readonly SkiaControl[] { return []; }
  /** C# TrackChildAsDirty (DirtyChildrenTracker): the child changed without a remeasure of this control. */
  TrackChildAsDirty(child: SkiaControl): void { if (this.IsCacheComposite) this.DirtyChildrenInternal.add(child); }
  private static readonly rejectRect = new Float32Array(4);
  /** Its cache must be recorded before it can be drawn (none, dirty, another type, scale, size or GPU context). */
  private CacheStale(scale: number, alpha = 1): boolean {
    const cacheType = this.UsingCacheType;
    if (cacheType === "None") return false;
    const o = this.RenderObject, r = cacheType === "Operations" ? this.ExpandedCacheRect(scale) : this.AlignedCacheRect(scale);
    // a picture holds the folded opacity it was recorded with: recorded again when it changes (a fade)
    return this.cacheDirty || !o || o.Type !== cacheType || o.Epoch !== (this.Superview?.GpuEpoch ?? 0) || o.Scale !== scale
      || (cacheType === "Operations" && o.Alpha !== alpha)
      || Math.round(o.Bounds.Width) !== Math.round(r.Width) || Math.round(o.Bounds.Height) !== Math.round(r.Height);
  }

  /** Its rect grown by its effects margin, through the matrix it is drawn with, lies outside the canvas clip. */
  private OutsideClip(canvas: SkCanvas, scale: number): boolean {
    const b = SkiaControl.MapRect(this.RenderTransformMatrix, this.ExpandedCacheRect(scale)), q = SkiaControl.rejectRect;
    q[0] = b.Left; q[1] = b.Top; q[2] = b.Right; q[3] = b.Bottom;
    return canvas.quickReject(q);
  }
  /** Drawn bounds in canvas pixels including transforms and effects margins (C# GetTransformedDirtyBounds). */
  GetTransformedDirtyBounds(): SKRect { return this.MapBounds(this.RenderTransformMatrix); }
  /**
   * Where the control will be drawn next, from its current transform values: a translation set since the last render is
   * already in (a composite parent erases and clips to this area before the child renders again).
   */
  GetCurrentDirtyBounds(): SKRect { return this.MapBounds(this.CurrentMatrix(this.RenderingScale)); }
  private MapBounds(m: number[] | undefined): SKRect {
    const r = this.ExpandedCacheRect(this.RenderingScale);
    if (!m) return r;
    const pts = Super.CK.Matrix.mapPoints(m, [r.Left, r.Top, r.Right, r.Top, r.Right, r.Bottom, r.Left, r.Bottom]);
    const xs = [pts[0], pts[2], pts[4], pts[6]], ys = [pts[1], pts[3], pts[5], pts[7]];
    return new SKRect(Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys));
  }
  /** Current cache, if any. */
  RenderObject?: CachedObject;
  private cacheDirty = true;

  // ---- gesture properties ----
  /** Control itself ignores input (things below it still get it). */
  InputTransparent = false;
  /** Consume every gesture that lands on this control so nothing below (z-order) receives it. */
  BlockGesturesBelow = false;
  LockChildrenGestures: LockTouch = "Disabled";

  // ---- focus on a completed tap (drawnui-cross 6ap, C# CanBeFocused / LockFocus / SetFrameworkFocus) ----
  /**
   * A tap this control takes moves the canvas focus to it, and whatever had it (an editor) lets it go. Default false: a
   * plain control declines the focus, so tapping it (a Send button) leaves the current focus alone.
   */
  CanBeFocused = false;
  /** While this control has the canvas focus, taps elsewhere do not move it. */
  LockFocus = false;
  /** The canvas gives (true) or takes (false) the focus; returns whether the control takes it. */
  SetFrameworkFocus(_focus: boolean): boolean { return this.CanBeFocused; }

  // ---- hover (drawnui-cross 6m, C# ReceivesHover / IsHovered / HoverChanged) ----
  private receivesHover?: boolean;
  /**
   * Whether this control takes mouse hover: the canvas sets IsHovered while the mouse is over it. Opt-in: false by
   * default, true by default only in the controls that always had hover (SkiaButton, SkiaSlider, the toggles,
   * SkiaRadioButton, SkiaCarousel, SkiaDrawer), never because a control has a tap handler. A HoverChanged handler turns
   * it on (C# fluent OnHovered) unless it is set.
   */
  get ReceivesHover(): boolean { return this.receivesHover ?? (this.HoverChanged ? true : this.ReceivesHoverByDefault()); }
  set ReceivesHover(value: boolean) { this.receivesHover = value; }
  /** The value of ReceivesHover until it is set. */
  protected ReceivesHoverByDefault(): boolean { return false; }
  private isHovered = false;
  /**
   * True while the mouse is over this control and it takes hover. Every such control under the pointer is hovered at
   * once (a card and the button inside it, as CSS :hover); it stays as it is while content moves under the pointer and
   * is checked again when that stops. Touch never hovers.
   */
  get IsHovered(): boolean { return this.isHovered; }
  /** Called with true when the mouse enters the control and with false when it leaves. */
  HoverChanged?: (sender: SkiaControl, hovered: boolean) => void;
  /** Set by the canvas's HoverManager. */
  ApplyHover(on: boolean): void {
    if (this.isHovered === on) return;
    this.isHovered = on;
    this.HoverChanged?.(this, on);
  }
  /** A scroll, carousel or drawer moving its content right now: hover waits until it stops (C# IsScrolling / InTransition). */
  MovesContent(): boolean { return false; }

  /**
   * Hover hit path (HoverManager): this control is under the point (in its own space), its children under it follow,
   * top-most first, by the routing rules of ProcessGestures. True when this subtree blocks gestures below it, so the
   * controls under it get no hover (a popup over a list).
   */
  CollectHovered(point: SKPoint, into: SkiaControl[], xs?: number[], ys?: number[]): boolean {
    into.push(this);
    xs?.push(point.X); ys?.push(point.Y);
    if (!this.CheckChildrenGesturesLocked("Pointer")) {
      const listeners = this.GetGestureListeners();
      for (let i = listeners.length - 1; i >= 0; i--) {
        const child = listeners[i];
        if (!child.IsVisible || child.InputTransparent || !this.IsGestureForChild(child, point)) continue;
        if (child.CollectHovered(child.TransformPointToLocalSpace(point), into, xs, ys)) return true;
      }
    }
    return this.BlockGesturesBelow;
  }

  // ---- touch feedback (same names as DrawnUi) ----
  TouchEffectColor: Color = Colors.White;
  /** Plays a ripple (from the tap point) when Tapped fires. */
  AnimationTapped: SkiaTouchAnimation = "None";
  /** Ripple duration ms, 0 = animator default (500). */
  AnimationTappedSpeed = 0;
  /** Overlay effects drawn above this control's content every frame (ripple etc). */
  readonly PostAnimators: IOverlayEffect[] = [];
  // C# starts them in SuperViewChanged.
  /** @internal Animators started before the control was on a canvas. They begin when it is first arranged. */
  PendingUnattachedAnimators?: AnimatorBase[];

  // ---- visual effects (C# VisualEffects: attached SkiaEffect objects) ----
  private visualEffects: SkiaEffect[] = [];
  /** Post-renderer effects among VisualEffects (C# EffectPostRenderers). */
  EffectPostRenderers: (SkiaEffect & IPostRendererEffect)[] = [];
  /** Turns off every effect attached to the control. */
  DisableEffects = false;
  /** Effects attached to this control; assign a new array to change them (they are attached/detached here). */
  get VisualEffects(): readonly SkiaEffect[] { return this.visualEffects; }
  set VisualEffects(v: readonly SkiaEffect[] | undefined) {
    const next = v ? [...v] : [];
    for (const e of this.visualEffects) if (!next.includes(e)) e.Dettach();
    for (const e of next) if (e.Parent !== this) e.Attach(this);
    this.visualEffects = next;
    this.OnVisualEffectsChanged();
  }
  protected OnVisualEffectsChanged(): void {
    this.EffectPostRenderers = this.visualEffects.filter(IsPostRendererEffect);
    this.InvalidateEffectsMargin();
    this.InvalidateCache();
    this.RepaintComposition();
  }
  /** Post renderers that can render this frame (compiled shaders); an unready effect leaves the control drawn plainly. */
  private ActivePostRenderers(): (SkiaEffect & IPostRendererEffect)[] {
    if (this.DisableEffects || this.EffectPostRenderers.length === 0) return [];
    return this.EffectPostRenderers.filter((e) => e.NeedApply);
  }
  /**
   * C# CachedImage: the cached texture (Image caches only) and the canvas rect it covers NOW. Scrolled content is
   * re-arranged here, not drawn through a translated canvas, so a cache recorded before its control moved is blitted
   * at the control's current aligned rect (RenderContent) and its record-time Bounds are stale: an effect sampling it
   * there (the slides of a SkiaShaderCarousel after the page scrolled) was off by the scroll amount.
   */
  get CachedImage(): CachedTexture | undefined {
    const c = this.RenderObject;
    if (!c) return undefined;
    if (c.Image) {
      const r = this.AlignedCacheRect(c.Scale);
      const image = c.GetExactImage(this.Superview?.SurfaceInternal);
      return image ? { Image: image, Bounds: SKRect.Create(r.Left, r.Top, c.Bounds.Width, c.Bounds.Height) } : undefined;
    }
    // a picture cache: its picture drawn into an image (made in RenderContent), so effects work on this control's
    // content instead of a snapshot of what is behind it (C# caa1c8c1)
    const image = c.PictureImage;
    if (!image) return undefined;
    const r = this.ExpandedCacheRect(c.Scale);
    return { Image: image, Bounds: SKRect.Create(r.Left, r.Top, image.width(), image.height()) };
  }
  /** Clip overlay effects to the control's shape (CreateClip). */
  ClipEffects = true;

  // ---- gesture events (single handler each; C# events map to one callback prop) ----
  Tapped?: (sender: SkiaControl, e: ControlTappedEventArgs) => void;
  /**
   * Runs on the last tap of a series of NumberOfTaps quick taps (C# OnTapped(numberOfTaps, ...)); counting then starts
   * over, so four quick taps are two doubles. Tapped still runs on every tap at once. Two taps follow each other when the
   * pause between them is at most MultiTapGapMs, they land within 40 points of each other and, in a recycled cell, on the
   * same item.
   */
  MultiTapped?: (sender: SkiaControl, e: ControlTappedEventArgs) => void;
  private numberOfTaps = 2;
  /** Taps in a MultiTapped series, 1 or more. Default: 2. */
  get NumberOfTaps(): number { return this.numberOfTaps; }
  set NumberOfTaps(v: number) { if (!(v >= 1)) throw new RangeError(`NumberOfTaps must be 1 or more, got ${v}`); this.numberOfTaps = Math.floor(v); }
  /** Longest pause between two taps of a MultiTapped series, ms; negative = SkiaControl.MultiTapGapMsDefault. Default: -1. */
  MultiTapGapMs = -1;
  /** App-wide pause between two taps of a series, ms (C# TouchEffect.MultiTapGapMsDefault). Default: 350. */
  static MultiTapGapMsDefault = 350;
  private multiTap?: { count: number; time: number; x: number; y: number; item: unknown };
  /**
   * Context-menu request over this control (right click, long press on touch, Menu key). Return true to handle it:
   * the browser's own canvas menu is suppressed. Routed deepest child first, then parents, then Canvas.ContextMenu.
   * Not in DrawnUi.Net (a web concept).
   */
  ContextMenu?: (sender: SkiaControl, e: ContextMenuEventArgs) => boolean | void;
  ChildTapped?: (sender: SkiaControl, e: ControlTappedEventArgs) => void;
  /** Raw gesture hook: set e.Consumed = true to stop propagation (not for Up). */
  ConsumeGestures?: (sender: SkiaControl, e: SkiaGesturesInfo) => void;

  // ---- tree ----
  Parent?: SkiaControl;
  /** Containers override; a leaf control cannot host children. */
  private styledInitially = false;

  /**
   * C# ApplyInitialStyles: takes the property defaults registered with `ConfigureStyles` for this control's class.
   * The reconciler calls it with `atConstruction` right after `new`, before the JSX props, so props win; a control
   * built in code-behind is styled on its first measure and keeps whatever the code already set.
   */
  ApplyInitialStyles(atConstruction = false): void {
    this.styledInitially = true;
    if (!SkiaStyles.IsEmpty) SkiaStyles.Apply(this, atConstruction);
  }

  /**
   * @internal True for children added by the app, false for parts the control created itself. A new Children list
   * replaces only the app's children.
   */
  IsChildrenItem = false;

  /**
   * C# UpdateNonStop (fluent): keeps frames coming while this control is on a canvas, for visuals that change by
   * themselves (a time-driven shader, a clock drawn in code). An endless no-op animator, as C#; it waits for the canvas
   * when the control is not on one yet and stops when the control is disposed. It holds the canvas at full frame rate.
   */
  UpdateNonStop(): this { new ActionOnTickAnimator(this, () => {}).Start(); return this; }

  AddSubView(_control: SkiaControl): void { throw new Error(`DrawnUi: ${this.constructor.name} cannot host children`); }
  InsertSubView(_index: number, control: SkiaControl): void { this.AddSubView(control); }
  RemoveSubView(_control: SkiaControl): void {}
  /** Set by Canvas on its Content. Children resolve through Parent. */
  _superview?: Canvas;
  get Superview(): Canvas | undefined {
    return this.Parent ? this.Parent.Superview : this._superview;
  }

  // ---- state (pixels) ----
  MeasuredSize: ScaledSize = ScaledSize.Default;
  /**
   * The size the control's content needs, in pixels with its margins, after the last measure: as MeasuredSize but a Fill
   * axis keeps the content's size instead of taking the whole constraint (fit-content: requests, min / max applied). A
   * stack that sizes itself to its children on the cross axis reads it (drawnui-cross 6an).
   */
  FitPixels = { Width: 0, Height: 0 };
  /** Set by MeasureAbsolute when the content's fit size differs from the size it returns (a layout with Fill children). */
  protected fitContentPixels?: { Width: number; Height: number };
  DrawingRect: SKRect = SKRect.Empty;
  RenderingScale = 1;
  NeedMeasure = true;

  private lastWidthConstraint = NaN;
  private lastHeightConstraint = NaN;

  /**
   * Public non-virtual entry like DrawnUi: applies Margin/requests, then MeasureAbsolute for content.
   * A control that was not invalidated and gets the same constraints + scale returns its previous size —
   * this is what keeps a cached tree from re-measuring text every frame.
   */
  private lastWidthRequest = -1;
  private lastHeightRequest = -1;
  Measure(widthConstraint: number, heightConstraint: number, scale: number): ScaledSize {
    if (!this.styledInitially) this.ApplyInitialStyles(false);
    // the size requests are plain fields: one set by code (a recycled cell's SetContent) is seen here too
    if (!this.NeedMeasure && this.RenderingScale === scale
      && Object.is(this.lastWidthConstraint, widthConstraint) && Object.is(this.lastHeightConstraint, heightConstraint)
      && this.lastWidthRequest === this.WidthRequest && this.lastHeightRequest === this.HeightRequest) {
      return this.MeasuredSize;
    }
    this.lastWidthConstraint = widthConstraint;
    this.lastHeightConstraint = heightConstraint;
    this.lastWidthRequest = this.WidthRequest;
    this.lastHeightRequest = this.HeightRequest;
    this.RenderingScale = scale;
    const mx = this.Margin.HorizontalThickness * scale;
    const my = this.Margin.VerticalThickness * scale;

    // DrawnUi CalculateSizeRequest: with LockRatio a single set request drives BOTH sides
    // (WidthRequest=42 + LockRatio=1 => 42x42 whatever the cell is), requests then win over locked constraints.
    let reqW = this.WidthRequest, reqH = this.HeightRequest;
    if (this.LockRatio !== 0 && (reqW >= 0 || reqH >= 0)) {
      const both = reqW >= 0 && reqH >= 0;
      reqW = reqH = both ? (this.LockRatio > 0 ? Math.max(reqW, reqH) : Math.min(reqW, reqH)) : Math.max(reqW, reqH);
    }

    let w = widthConstraint - mx;
    let h = heightConstraint - my;
    if (reqW >= 0) w = reqW * scale;
    else if (this.MaximumWidthRequest >= 0) w = Math.min(w, this.MaximumWidthRequest * scale);
    if (reqH >= 0) h = reqH * scale;
    else if (this.MaximumHeightRequest >= 0) h = Math.min(h, this.MaximumHeightRequest * scale);

    // DrawnUi CreateMeasureRequest: no request set -> the constraints themselves are locked (SmartMax/SmartMin * |ratio|)
    let locked = false;
    if (this.LockRatio !== 0 && reqW < 0 && reqH < 0) {
      const lock = (this.LockRatio > 0 ? SkiaControl.SmartMax(w, h) : SkiaControl.SmartMin(w, h)) * Math.abs(this.LockRatio);
      if (lock > 0 && isFinite(lock)) { w = h = lock; locked = true; }
    }

    this.fitContentPixels = undefined;
    const content = this.MeasureAbsolute(w, h, scale);

    let rw = locked || reqW >= 0 ? w : this.HorizontalOptions === "Fill" && isFinite(w) ? w : content.Pixels.Width;
    let rh = locked || reqH >= 0 ? h : this.VerticalOptions === "Fill" && isFinite(h) ? h : content.Pixels.Height;
    if (this.MinimumWidthRequest >= 0) rw = Math.max(rw, this.MinimumWidthRequest * scale);
    if (this.MinimumHeightRequest >= 0) rh = Math.max(rh, this.MinimumHeightRequest * scale);
    if (this.MaximumWidthRequest >= 0 && reqW < 0) rw = Math.min(rw, this.MaximumWidthRequest * scale);
    if (this.MaximumHeightRequest >= 0 && reqH < 0) rh = Math.min(rh, this.MaximumHeightRequest * scale);

    this.MeasuredSize = ScaledSize.FromPixels(rw + mx, rh + my, scale);
    // fit-content: what the content needs (never more than the constraint), with the requests and min / max
    const fit = this.fitContentPixels ?? { Width: content.Pixels.Width, Height: content.Pixels.Height };
    let fw = locked || reqW >= 0 ? w : Math.min(fit.Width, isFinite(w) ? w : fit.Width);
    let fh = locked || reqH >= 0 ? h : Math.min(fit.Height, isFinite(h) ? h : fit.Height);
    if (this.MinimumWidthRequest >= 0) fw = Math.max(fw, this.MinimumWidthRequest * scale);
    if (this.MinimumHeightRequest >= 0) fh = Math.max(fh, this.MinimumHeightRequest * scale);
    if (this.MaximumWidthRequest >= 0 && reqW < 0) fw = Math.min(fw, this.MaximumWidthRequest * scale);
    if (this.MaximumHeightRequest >= 0 && reqH < 0) fh = Math.min(fh, this.MaximumHeightRequest * scale);
    this.FitPixels = { Width: fw + mx, Height: fh + my };
    this.NeedMeasure = false;
    return this.MeasuredSize;
  }

  /** Override to measure own content, constraints already exclude Margin. */
  protected MeasureAbsolute(_widthConstraint: number, _heightConstraint: number, scale: number): ScaledSize {
    return ScaledSize.FromPixels(0, 0, scale);
  }

  /** Places MeasuredSize inside destination per Margin + Horizontal/VerticalOptions -> DrawingRect. */
  Arrange(destination: SKRect, _widthRequest: number, _heightRequest: number, scale: number): void {
    this.arrangedIn = destination;
    const m = this.Margin;
    const availL = destination.Left + m.Left * scale;
    const availT = destination.Top + m.Top * scale;
    let availW = destination.Width - m.HorizontalThickness * scale;
    let availH = destination.Height - m.VerticalThickness * scale;
    // DrawnUi DefineAvailableSize: a Maximum*Request caps the available box; a Fill control then fills only that.
    if (this.WidthRequest < 0 && this.MaximumWidthRequest >= 0) availW = Math.min(availW, this.MaximumWidthRequest * scale);
    if (this.HeightRequest < 0 && this.MaximumHeightRequest >= 0) availH = Math.min(availH, this.MaximumHeightRequest * scale);
    if (this.HorizontalFillRatio !== 1) availW = Math.ceil(availW * this.HorizontalFillRatio);
    if (this.VerticalFillRatio !== 1) availH = Math.ceil(availH * this.VerticalFillRatio);

    // Fill stretches only an axis without a size request: with one, the requested size stays at the start (as DrawnUI for
    // Rust and .NET; with LockRatio a single request sizes both axes)
    const fillX = this.HorizontalOptions === "Fill" && this.WidthRequest < 0 && !(this.LockRatio !== 0 && this.HeightRequest >= 0);
    const fillY = this.VerticalOptions === "Fill" && this.HeightRequest < 0 && !(this.LockRatio !== 0 && this.WidthRequest >= 0);
    const w = fillX ? availW : Math.min(availW, this.MeasuredSize.Pixels.Width - m.HorizontalThickness * scale);
    const h = fillY ? availH : Math.min(availH, this.MeasuredSize.Pixels.Height - m.VerticalThickness * scale);

    // Alignment happens inside the ORIGINAL box (Center/End of a capped control still center/end in the parent).
    const fullW = destination.Width - m.HorizontalThickness * scale, fullH = destination.Height - m.VerticalThickness * scale;
    const x = this.HorizontalOptions === "Center"
      ? SkiaControl.Centered(destination.Left, destination.Width, w, (m.Left - m.Right) * scale)
      : availL + SkiaControl.Align(this.HorizontalOptions, fullW, w);
    const y = this.VerticalOptions === "Center"
      ? SkiaControl.Centered(destination.Top, destination.Height, h, (m.Top - m.Bottom) * scale)
      : availT + SkiaControl.Align(this.VerticalOptions, fullH, h);
    const old = this.DrawingRect;
    this.DrawingRect = SKRect.Create(x, y, w, h);
    this.FollowMatrix(old);
    this.OnLayoutChanged();
    if (this.PendingUnattachedAnimators) this.StartPendingAnimators();
    // DrawnUi OnLayoutReady: an accessible control registers itself on its first layout
    if (!this.registeredWithAccessibility && this.IsAccessibilityElement) this.NotifyAccessibility();
  }

  /**
   * A cached ancestor replays its picture where a re-arrange moved it (a scroll) without rendering this control again,
   * so the matrix made at its last Render moves with its rect: taps, hover and the accessibility rect stay on what is
   * drawn (C# offsets the cached render tree instead). A control that renders again gets a fresh matrix there.
   */
  private FollowMatrix(old: SKRect): void {
    const m = this.RenderTransformMatrix, r = this.DrawingRect;
    if (!m || (old.Left === r.Left && old.Top === r.Top)) return;
    const M = Super.CK.Matrix, dx = r.Left - old.Left, dy = r.Top - old.Top;
    this.RenderTransformMatrix = M.multiply(M.translated(dx, dy), m, M.translated(-dx, -dy));
  }

  /** C# SuperViewChanged: starts the animators queued before this control was attached. */
  private StartPendingAnimators(): void {
    if (!this.Superview) return;
    const pending = this.PendingUnattachedAnimators!;
    this.PendingUnattachedAnimators = undefined;
    for (const animator of pending) animator.Start();
  }

  // ---- accessibility (DrawnUi ISkiaAccessibilityNode) ----
  private static nextAccessibilityId = 1;
  /** Stable identity for the DOM overlay. */
  readonly AccessibilityId = SkiaControl.nextAccessibilityId++;
  private registeredWithAccessibility = false;
  private accessibilityRole?: string;
  private accessibilityLabel?: string;
  private accessibilityHint?: string;
  private accessibilityCanInteract?: boolean;
  private accessibilityIsPressed?: boolean;
  private accessibilityLive?: string;

  /**
   * ARIA role; setting it exposes the control to assistive technology (use `Aria` constants). Unset = the class
   * default (`SkiaLabel.DefaultAccessibilityRole` etc.), which is itself unset unless the app opts in.
   */
  get AccessibilityRole(): string | undefined {
    return this.accessibilityRole ?? (this.accessibilityModal ? Aria.RoleDialog : (this.constructor as typeof SkiaControl).DefaultAccessibilityRole);
  }
  set AccessibilityRole(v: string | undefined) { if (this.accessibilityRole !== v) { this.accessibilityRole = v; this.AccessibilityChanged(); } }
  /**
   * On an arrow-key group (a container with a composite role such as `Aria.RoleMenu` or `Aria.RoleList`): the arrows go
   * round, from the last item to the first and back, instead of stopping at the ends, as in desktop menus. Home / End
   * unchanged. Default false (C# KeyboardWrap, Rust keyboard_wrap).
   */
  KeyboardWrap = false;
  private accessibilityModal = false;
  /**
   * A modal overlay, such as a dialog drawn over the screen: while it shows,
   * screen readers and Tab reach only its controls (and open popup windows); the content around it leaves accessibility
   * until it goes. With several, the one drawn on top wins. The keyboard moves into it when it appears while the
   * keyboard is in use, and back when it goes. Taps are not affected: blocking them is the backdrop's job. Without a role
   * of its own it reads as a dialog. Default false: nothing changes unless an app sets it.
   */
  get AccessibilityModal(): boolean { return this.accessibilityModal; }
  set AccessibilityModal(v: boolean) {
    if (this.accessibilityModal === v) return;
    this.accessibilityModal = v;
    if (v) AccessibilityModals.add(this); else AccessibilityModals.delete(this);
    this.AccessibilityChanged();
    this.Superview?.Update();
  }
  /** Per-class default role (React extension): e.g. `SkiaLabel.DefaultAccessibilityRole = Aria.RoleText` reads every label. */
  static DefaultAccessibilityRole?: string;

  /** Spoken label; unset = the control's own text (SkiaLabel.Text, SkiaButton.Text). */
  get AccessibilityLabel(): string | undefined { return this.accessibilityLabel ?? this.DefaultAccessibilityLabel(); }
  set AccessibilityLabel(v: string | undefined) { if (this.accessibilityLabel !== v) { this.accessibilityLabel = v; this.AccessibilityChanged(); } }
  protected DefaultAccessibilityLabel(): string | undefined { return undefined; }

  get AccessibilityHint(): string | undefined { return this.accessibilityHint; }
  set AccessibilityHint(v: string | undefined) { if (this.accessibilityHint !== v) { this.accessibilityHint = v; this.AccessibilityChanged(); } }

  /** Text shown when the mouse rests on the control. Undefined = no tooltip. */
  Tooltip?: string;
  /** The control may have tooltip text: the cheap check made on every mouse move. */
  get MayHaveTooltip(): boolean {
    return !!this.Tooltip || (Super.TooltipsFromAccessibility && (this.accessibilityHint != null || this.accessibilityLabel != null));
  }
  /**
   * The text of this control's tooltip, undefined for none: `Tooltip`, else with `Super.TooltipsFromAccessibility` its
   * `AccessibilityHint`, else its own `AccessibilityLabel` when it shows no text of its own (icon buttons).
   */
  GetTooltipText(): string | undefined {
    if (this.Tooltip) return this.Tooltip;
    if (!Super.TooltipsFromAccessibility) return undefined;
    if (this.accessibilityHint) return this.accessibilityHint;
    if (this.accessibilityLabel && !this.ShowsText()) return this.accessibilityLabel;
    return undefined;
  }
  /** The control shows text of its own (a label with text, spans included, inside it). */
  ShowsText(): boolean { return false; }

  /**
   * Whether keyboard navigation and assistive technology may focus and use this node: the explicit value, else the class
   * default (true when the control handles Tapped), and in both cases only while a tap could reach the control
   * (CanReceiveGesture), so Tab, Enter / Space and screen-reader activation never use a control the pointer cannot.
   */
  get AccessibilityCanInteract(): boolean { return (this.accessibilityCanInteract ?? this.DefaultAccessibilityCanInteract()) && this.CanReceiveGesture("Tapped"); }
  set AccessibilityCanInteract(v: boolean) { if (this.accessibilityCanInteract !== v) { this.accessibilityCanInteract = v; this.AccessibilityChanged(); } }
  protected DefaultAccessibilityCanInteract(): boolean { return !!this.Tapped || !!this.MultiTapped; }
  /**
   * Whether the mouse at this point (pixels, relative to DrawingRect's origin) is over something tappable, for the
   * host's pointer cursor. Default: the control as a whole (AccessibilityCanInteract); SkiaLabel adds its tappable spans.
   */
  WantsPointerCursor(_x: number, _y: number): boolean { return this.AccessibilityCanInteract; }

  /**
   * Current value for screen readers, given by controls with a range such as a slider or a progress bar. Undefined for
   * other controls.
   */
  get AccessibilityValue(): import("./Accessibility").AccessibilityValue | undefined { return undefined; }
  /** The typed text of a text field, its value as a screen reader reads it; undefined for every other control. */
  GetAccessibilityText(): string | undefined { return undefined; }

  /** aria-pressed for toggles; undefined = not a toggle. */
  get AccessibilityIsPressed(): boolean | undefined { return this.accessibilityIsPressed; }
  set AccessibilityIsPressed(v: boolean | undefined) { if (this.accessibilityIsPressed !== v) { this.accessibilityIsPressed = v; this.AccessibilityChanged(); } }
  private accessibilityExpanded?: boolean;
  /** A control that opens something, such as a menu title: whether it is open now (aria-expanded). Unset: it opens nothing. */
  get AccessibilityExpanded(): boolean | undefined { return this.accessibilityExpanded; }
  set AccessibilityExpanded(v: boolean | undefined) { if (this.accessibilityExpanded !== v) { this.accessibilityExpanded = v; this.AccessibilityChanged(); } }

  /** aria-live: `Aria.LivePolite` / `Aria.LiveAssertive`; changes are announced immediately. */
  get AccessibilityLive(): string | undefined { return this.accessibilityLive; }
  set AccessibilityLive(v: string | undefined) { if (this.accessibilityLive !== v) { this.accessibilityLive = v; this.AccessibilityChanged(); } }

  get IsAccessibilityElement(): boolean { const r = this.AccessibilityRole; return r != null && r !== Aria.RolePresentation; }

  private accessibilityTextSelectable = false;
  /**
   * Opt-in (React extension, off by default): the control's text is rendered as real, invisible DOM text in the
   * accessibility overlay with pointer events, so the browser selects / copies it like HTML. Pointer input over the
   * text then goes to the selection, not to the drawn control — never enable it on gesture-driven controls.
   */
  get AccessibilityTextSelectable(): boolean { return this.accessibilityTextSelectable; }
  set AccessibilityTextSelectable(v: boolean) { if (this.accessibilityTextSelectable !== v) { this.accessibilityTextSelectable = v; this.AccessibilityChanged(); } }

  /**
   * Rect in canvas pixels where the control is on screen, used to position the overlay element: the drawn bounds through
   * its own transform and those of every parent (a sliding drawer, a translated layout), like C# HitBoxWithTransforms.
   */
  GetAccessibilityPixelRect(): SKRect {
    let pts: number[] | undefined;
    for (let c: SkiaControl | undefined = this; c; c = c.Parent) {
      const m = c.RenderTransformMatrix;
      if (!m) continue;
      if (!pts) { const r = this.DrawingRect; pts = [r.Left, r.Top, r.Right, r.Top, r.Right, r.Bottom, r.Left, r.Bottom]; }
      pts = Super.CK.Matrix.mapPoints(m, pts) as number[];
    }
    if (!pts) return this.DrawingRect;
    return SkiaControl.BoundsOf(pts);
  }

  /** Bounds in canvas pixels through the control's own transform only: the space its gestures arrive in. */
  protected OwnPixelRect(): SKRect {
    const r = this.DrawingRect, m = this.RenderTransformMatrix;
    if (!m) return r;
    return SkiaControl.BoundsOf(Super.CK.Matrix.mapPoints(m, [r.Left, r.Top, r.Right, r.Top, r.Right, r.Bottom, r.Left, r.Bottom]) as number[]);
  }

  private static BoundsOf(pts: number[]): SKRect {
    const xs = [pts[0], pts[2], pts[4], pts[6]], ys = [pts[1], pts[3], pts[5], pts[7]];
    return new SKRect(Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys));
  }

  /** Registers on first call, marks the snapshot dirty afterwards. */
  NotifyAccessibility(): void {
    if (!this.IsAccessibilityElement) return;
    const mgr = this.Superview?.AccessibilityManager;
    if (!mgr) return;
    if (!this.registeredWithAccessibility) { mgr.Register(this); this.registeredWithAccessibility = true; }
    else mgr.NotifyUpdated(this);
  }

  UnregisterAccessibility(): void {
    this.Superview?.AccessibilityManager.Unregister(this);
    this.registeredWithAccessibility = false;
  }

  AccessibilityChanged(): void {
    if (!this.IsAccessibilityElement && this.registeredWithAccessibility) this.UnregisterAccessibility();
    else this.NotifyAccessibility();
  }

  OnAccessibilityUnregistered(): void { this.registeredWithAccessibility = false; }

  /** Platform layer (overlay click / Enter): injects a synthetic Tapped at the control's center into the gesture pipeline. */
  OnAccessibilityActivated(): void {
    const r = this.OwnPixelRect();
    const center = new SKPoint((r.Left + r.Right) / 2, (r.Top + r.Bottom) / 2);
    const args = new TouchActionEventArgs();
    args.Type = "Released";
    args.Location = center;
    args.StartingLocation = center;
    args.Scale = this.RenderingScale;
    this.OnSkiaGestureEvent(SkiaGesturesParameters.Create("Tapped", args), new GestureEventProcessingInfo(center));
    this.Repaint();
  }

  /** Overlay focus arrives on / leaves this node (inputs may activate their sink here). */
  OnAccessibilityFocused(_focused: boolean): void {}

  /**
   * Keyboard navigation hands this control the keys it may use while it holds keyboard focus (ArrowLeft / Right / Up /
   * Down, Home, End, PageUp, PageDown, DOM `event.code` names). Return true when the key was used; the default uses none,
   * so the key moves focus inside the arrow-key group around the control.
   */
  OnAccessibilityKey(_key: InputKey): boolean { return false; }

  /**
   * Whether a pointer gesture of this kind would reach this control, by the rules the gesture dispatch applies: the
   * control and every ancestor draw, none of them is InputTransparent, no ancestor keeps this gesture from its children
   * (LockChildrenGestures, PassNone included) and the control accepts input (AcceptsInput). Opacity does not count, as
   * for the pointer. Keyboard navigation uses it: Tapped for Tab and Enter / Space, Panning for the arrow keys.
   */
  CanReceiveGesture(gesture: SkiaGesturesParameters["Type"]): boolean {
    if (!this.IsVisible || this.IsDisposed || this.InputTransparent || !this.AcceptsInput()) return false;
    for (let p = this.Parent; p; p = p.Parent) if (!p.IsVisible || p.IsDisposed || p.InputTransparent || p.CheckChildrenGesturesLocked(gesture)) return false;
    return true;
  }

  /**
   * False while the control ignores input itself: RespondsToGestures = false on a button, toggle, slider, scroll...
   * Taps, keyboard and the accessibility state (reported disabled) all follow it (drawnui-cross 6w). Default true.
   */
  protected AcceptsInput(): boolean { return true; }

  /**
   * What a control that takes no input returns for a gesture that reached it (C# BlockedGestureResult): it keeps a
   * press, tap or long press, so nothing under it reacts to them, and lets moves and wheel go on to the controls around
   * it (a scroll behind it still scrolls).
   */
  protected BlockedGestureResult(args: SkiaGesturesParameters): SkiaControl | null {
    return args.Type === "Down" || args.Type === "Tapped" || args.Type === "LongPressing" ? this : null;
  }

  NotifyAccessibilityFocused(focused: boolean): void { this.Superview?.AccessibilityManager.NotifyFocused(focused ? this : undefined); }

  /** DrawnUi SmartMax: larger of two sizes, an infinite one loses. */
  protected static SmartMax(a: number, b: number): number {
    if (!isFinite(a) || (isFinite(b) && b > a)) return b;
    return a;
  }

  /** DrawnUi SmartMin: smaller of two sizes, an infinite one loses. */
  protected static SmartMin(a: number, b: number): number {
    if (!isFinite(a) || (isFinite(b) && b < a)) return b;
    return a;
  }

  /**
   * Center (as DrawnUI for Rust and .NET): the box centered in the whole space, then moved by the full margin difference
   * (start minus end), kept inside the space when it fits.
   */
  private static Centered(start: number, space: number, size: number, shift: number): number {
    let at = start + (space - size) / 2 + shift;
    if (size <= space) at = Math.min(Math.max(at, start), start + space - size);
    return at;
  }

  private static Align(o: LayoutOptions, avail: number, size: number): number {
    if (o === "Center") return (avail - size) / 2;
    if (o === "End") return avail - size;
    return 0;
  }

  /** Called after DrawingRect changed; layouts arrange children here. */
  protected OnLayoutChanged(): void {}

  /** A control in CanvasLeaveWatchers left its canvas (removed or disposed): it lets go of what it held there. */
  OnLeftCanvas(): void {}

  /** Part of DrawingRect that can actually be seen: intersected with every ancestor (a scroll's box clips its content). */
  GetVisibleViewport(): SKRect {
    const r = this.DrawingRect;
    if (!this.Parent) return r;
    const p = this.Parent.GetVisibleViewport();
    return new SKRect(Math.max(r.Left, p.Left), Math.max(r.Top, p.Top), Math.min(r.Right, p.Right), Math.min(r.Bottom, p.Bottom));
  }

  /** Draws the control: from its cache when it has one, else background + Paint(); overlays always live. */
  /**
   * Pixels the control paints OUTSIDE its DrawingRect (shadows, effects): caches record that much more and the
   * blit is offset accordingly (DrawnUi ComputeEffectsMargin / GetRenderingExpandPixels). Base: nothing.
   */
  ComputeEffectsMargin(_scale: number): Thickness { return Thickness.Zero; }

  private effectsMarginCache?: { scale: number; margin: Thickness };
  /** Cached ComputeEffectsMargin (reset by InvalidateMeasure) — C# AggregatedEffectsMarginPixels. */
  EffectsMargin(scale: number): Thickness {
    if (!this.effectsMarginCache || this.effectsMarginCache.scale !== scale) {
      let m = this.ComputeEffectsMargin(scale);
      if (!this.DisableEffects) for (const e of this.visualEffects) { // C# ComputeEffectsMargin: per-side max over the attached effects
        const em = e.GetEffectMargin(scale);
        if (em.Left > m.Left || em.Top > m.Top || em.Right > m.Right || em.Bottom > m.Bottom) m = new Thickness(Math.max(m.Left, em.Left), Math.max(m.Top, em.Top), Math.max(m.Right, em.Right), Math.max(m.Bottom, em.Bottom));
      }
      this.effectsMarginCache = { scale, margin: m };
    }
    return this.effectsMarginCache.margin;
  }

  /** DrawingRect grown by the effects margin, in pixels — the rect a cache is recorded for. */
  protected ExpandedCacheRect(scale: number): SKRect {
    const r = this.DrawingRect, m = this.EffectsMargin(scale);
    if (m.Left === 0 && m.Top === 0 && m.Right === 0 && m.Bottom === 0) return r;
    return new SKRect(r.Left - Math.ceil(m.Left), r.Top - Math.ceil(m.Top), r.Right + Math.ceil(m.Right), r.Bottom + Math.ceil(m.Bottom));
  }

  Render(ctx: DrawingContext): void {
    if (!this.IsVisible || this.Opacity <= 0 || this.IsDisposed) return;
    // parent-independent: its own change stopped at it (the parent does not lay out again), so it measures itself again
    // in the slot it was given, before it draws (C# IsParentIndependent)
    const slot = this.arrangedIn;
    if (this.IsParentIndependent && this.NeedMeasure && slot) {
      this.Measure(slot.Width, slot.Height, ctx.Scale);
      this.Arrange(slot, this.WidthRequest, this.HeightRequest, ctx.Scale);
    }
    const canvas = ctx.Context.Canvas;
    // opacity goes into the draws when they cannot overlap (FoldOpacity), else into a layer
    const fold = this.Opacity < 1 && this.FoldOpacity(ctx);
    const applyOpacity = this.Opacity < 1 && !fold;
    if (fold) ctx = { ...ctx, Alpha: (ctx.Alpha ?? 1) * Math.max(0, Math.min(1, this.Opacity)) };
    // C# Left/Top: a cached control is blitted at an offset, no matrix and no save/restore around the subtree
    const offsetOnly = (this.Left !== 0 || this.Top !== 0) && this.UsingCacheType !== "None" && this.TranslationX === 0 && this.TranslationY === 0
      && this.Rotation === 0 && this.ScaleX === 1 && this.ScaleY === 1 && this.SkewX === 0 && this.SkewY === 0 && !this.Has3d;
    const needTransform = this.HasTransform && !offsetOnly;
    let dx = 0, dy = 0;
    if (needTransform) {
      this.RenderTransformMatrix = this.CreateRenderTransformMatrix(this.DrawingRect, ctx.Scale);
    } else if (offsetOnly) {
      dx = this.Left * ctx.Scale; dy = this.Top * ctx.Scale;
      this.RenderTransformMatrix = Super.CK.Matrix.translated(dx, dy); // gestures / accessibility still map through it
    } else {
      this.RenderTransformMatrix = undefined;
    }
    // drawn entirely outside the clip: skipped with its subtree (C# layout Virtualisation, DrawnUi.Rust); the matrix
    // above stays current for hit tests. A cache that must be recorded is still recorded here, as before, so its cost
    // does not move into the frame where the control scrolls in (DrawnUi.Rust records it then)
    if (this.OutsideClip(canvas, ctx.Scale) && !this.CacheStale(ctx.Scale, ctx.Alpha)) return;
    let saved = false;
    // same as DrawnUi: opacity = a layer with alpha, transforms = canvas matrix around the whole subtree (cache included)
    if (applyOpacity) {
      const paint = new Super.CK.Paint();
      paint.setAlphaf(Math.max(0, Math.min(1, this.Opacity)));
      canvas.saveLayer(paint);
      paint.delete();
      saved = true;
    } else if (needTransform) {
      canvas.save();
      saved = true;
    }
    if (needTransform) canvas.concat(this.RenderTransformMatrix!);
    if (this.IsClippedToBounds) {
      if (!saved) { canvas.save(); saved = true; }
      const c = this.ClipEffects ? this.DrawingRect : this.ExpandedCacheRect(ctx.Scale);
      canvas.clipRect(Super.CK.LTRBRect(c.Left + dx, c.Top + dy, c.Right + dx, c.Bottom + dy), Super.CK.ClipOp.Intersect, true);
    }
    this.RenderContent(ctx, dx, dy);
    if (saved) canvas.restore();
  }

  /**
   * Opacity without a layer (Flutter's opacity peephole, DrawnUi.Rust 0b34795, drawnui-cross 5l): a layer per
   * translucent control is an offscreen pass on the GPU, the largest cost of a list whose rows show translucent text. It
   * is folded into the draws when they cannot overlap each other: an Image cache (its blit takes the alpha, its content
   * records at full opacity), or a control without children that draws text alone or a fill alone (FoldsOpacity; its
   * picture cache records with the alpha and again when it changes). Anything else keeps the layer: children that may
   * overlap, post renderers and post animators (a ripple), double-buffered and composite caches.
   */
  private FoldOpacity(ctx: DrawingContext): boolean {
    if (this.PostAnimators.length > 0 || this.ActivePostRenderers().length > 0) return false;
    switch (this.UsingCacheType) {
      case "Image": return !!ctx.Context.Surface;
      case "None": case "Operations": return this.FoldsOpacity();
      default: return false;
    }
  }

  /**
   * Draws only content that cannot overlap itself (text alone, a fill alone) and has no children, so its opacity can go
   * into its paints (`PaintAlpha`) instead of a layer. Default: no.
   */
  protected FoldsOpacity(): boolean { return false; }

  /** The folded opacity (drawnui-cross 5l) of the PaintContent running now: a control that FoldsOpacity multiplies it into its paints. */
  protected PaintAlpha = 1;

  /** Port of DrawnUi ApplyTransforms: T(-pivot) · rotation · scale/skew · 3D · T(pivot) · translation, in canvas pixels. */
  protected CreateRenderTransformMatrix(destination: SKRect, scale: number): number[] {
    const M = Super.CK.Matrix;
    const moveX = (this.TranslationX + this.Left) * scale, moveY = (this.TranslationY + this.Top) * scale;
    const has3d = this.Has3d;
    if (this.Rotation === 0 && this.ScaleX === 1 && this.ScaleY === 1 && this.SkewX === 0 && this.SkewY === 0 && !has3d) return M.translated(moveX, moveY);
    const px = destination.Left + destination.Width * this.AnchorX;
    const py = destination.Top + destination.Height * this.AnchorY;
    const kx = this.SkewX !== 0 ? Math.tan((Math.PI * this.SkewX) / 180) : 0;
    const ky = this.SkewY !== 0 ? Math.tan((Math.PI * this.SkewY) / 180) : 0;
    const scaleSkew = [this.ScaleX, kx, 0, ky, this.ScaleY, 0, 0, 0, 1];
    const rotation = this.Rotation !== 0 ? M.rotated((Math.PI * this.Rotation) / 180) : M.identity();
    // multiply(a, b, c) = a·b·c, the right-most applies first
    if (!has3d) return M.multiply(M.translated(px + moveX, py + moveY), scaleSkew, rotation, M.translated(-px, -py));
    return M.multiply(M.translated(px + moveX, py + moveY), SkiaControl.Create3dMatrix(this.RotationX, this.RotationY, this.RotationZ, this.TranslationZ), scaleSkew, rotation, M.translated(-px, -py));
  }

  /** C# camera distance of the 3D transforms (Sk3dView.CameraDistance): 8 inches at 72 dpi, in canvas pixels. */
  static readonly CameraDistance = 576;

  /**
   * C# Create3dMatrix (Sk3dView): RotationX, then RotationY, then RotationZ (negated) around the pivot, projected from
   * the camera; TranslationZ is depth, a flat control at depth z draws at camera / (camera − z).
   */
  static Create3dMatrix(rotationX: number, rotationY: number, rotationZ: number, translationZ: number): number[] {
    const d = Math.PI / 180, camera = SkiaControl.CameraDistance;
    const sx = Math.sin(rotationX * d), cx = Math.cos(rotationX * d), sy = Math.sin(rotationY * d), cy = Math.cos(rotationY * d);
    const sz = Math.sin(-rotationZ * d), cz = Math.cos(-rotationZ * d);
    return [
      cy * cz, cy * sz, 0,
      sx * sy * cz - cx * sz, sx * sy * sz + cx * cz, 0,
      (cx * sy * cz + sx * sz) / camera, (cx * sy * sz - sx * cz) / camera, Math.max(camera - translationZ, 1) / camera,
    ];
  }

  /** C# SkiaSamplingOptions.IsMoveOnly: the matrix only moves (or mirrors), so a bitmap keeps its pixels 1:1. */
  static IsMoveOnly(m: ArrayLike<number>): boolean {
    return m[1] === 0 && m[3] === 0 && m[6] === 0 && m[7] === 0 && m[8] === 1 && Math.abs(m[0]) === 1 && Math.abs(m[4]) === 1;
  }

  /**
   * C# WillDrawDistorted: what this control draws here ends up scaled, turned, skewed or projected, by its own transforms
   * or a live ancestor's (both in the canvas matrix) or by the picture it is recorded into. Images then sample smoothly.
   */
  protected WillDrawDistorted(ctx: DrawingContext): boolean {
    return !!ctx.Context.PlaybackDistorted || !SkiaControl.IsMoveOnly(ctx.Context.Canvas.getTotalMatrix());
  }

  /** Maps a point given in the parent's space into this control's untransformed space (DrawnUi TransformPointToLocalSpace). */
  TransformPointToLocalSpace(point: SKPoint): SKPoint {
    const m = this.RenderTransformMatrix;
    if (!m) return point;
    const inv = Super.CK.Matrix.invert(m);
    if (!inv) return point;
    const p = Super.CK.Matrix.mapPoints(inv, [point.X, point.Y]);
    return new SKPoint(p[0], p[1]);
  }

  /**
   * Image caches are rasterized over whole device pixels: the expanded rect snapped outward to integers, so the blit
   * lands 1:1 (no sub-pixel resample) and effects sampling the cache at `fragCoord - iOffset` hit texel centers.
   */
  private AlignedCacheRect(scale: number): SKRect {
    const r = this.ExpandedCacheRect(scale);
    return new SKRect(Math.floor(r.Left), Math.floor(r.Top), Math.ceil(r.Right), Math.ceil(r.Bottom));
  }

  /** Cache blit or live paint, then post animators — the part a transform/opacity layer wraps. */
  private RenderContent(ctx: DrawingContext, dx = 0, dy = 0): void {
    const dest = dx !== 0 || dy !== 0 ? new SKRect(this.DrawingRect.Left + dx, this.DrawingRect.Top + dy, this.DrawingRect.Right + dx, this.DrawingRect.Bottom + dy) : this.DrawingRect;
    const own: DrawingContext = { ...ctx, Destination: dest };
    const cacheType = this.UsingCacheType;
    const post = this.ActivePostRenderers();
    if (cacheType === "None") {
      this.DestroyRenderingObject();
      this.PaintContent(own);
      // C# DrawDirectInternal: post renderers run after the direct paint, snapshotting what was painted
      for (const e of post) e.Render(own);
    } else {
      const r = cacheType === "Operations" ? this.ExpandedCacheRect(ctx.Scale) : this.AlignedCacheRect(ctx.Scale);
      const epoch = this.Superview?.GpuEpoch ?? 0;
      if (this.RenderObjectPrevious && this.RenderObjectPrevious.Epoch !== epoch) this.DisposePrevious(); // made on a lost GPU context
      // a picture replays its image blits with the sampling chosen when it was recorded: recorded again once its
      // playback turns distorted or straight (C# SamplingMismatch), else a cached child of a turning card stays jagged
      const o = this.RenderObject;
      if (this.CacheStale(ctx.Scale, ctx.Alpha) || (o?.Picture && o.HasImageBlits && o.PlaybackDistorted !== this.WillDrawDistorted(ctx))) this.CreateRenderingObject({ ...ctx, Destination: this.DrawingRect }, cacheType);
      if (this.RenderObject) {
        // C# DrawRenderObject: with post renderers a cache is not blitted, the effects sample it (CachedImage) and paint
        // the result, so the shader replaces the control; a picture cache hands them its picture drawn into an image
        // (made once per cache, C# GetPictureImage); drawn as before only when that image could not be made
        const cache = this.RenderObject;
        if (post.length > 0 && cache.Picture) cache.GetPictureImage(ctx.Context.Surface);
        if (post.length === 0 || !(cache.Image ?? cache.PictureImage)) this.DrawCache(cache, ctx, r.Left + dx, r.Top + dy);
        for (const e of post) e.Render(own);
      }
      else if (this.RenderObjectPrevious) this.DrawCache(this.RenderObjectPrevious, ctx, r.Left + dx, r.Top + dy); // double buffer: last good frame
      else this.DrawPlaceholder(own);
    }
    this.ExecutePostAnimators(own);
  }

  /** Blits a cache: an image samples smoothly when drawn distorted; a picture being recorded learns it holds image blits. */
  private DrawCache(cache: CachedObject, ctx: DrawingContext, left: number, top: number): void {
    if (cache.Image || cache.HasImageBlits) ctx.Context.HasImageBlits = true;
    // a picture holds the folded opacity (drawnui-cross 5l), an image takes it at its blit
    cache.Draw(ctx.Context.Canvas, left, top, !!cache.Image && this.WillDrawDistorted(ctx), ctx.Context.Surface ?? this.Superview?.SurfaceInternal, cache.Image ? ctx.Alpha ?? 1 : 1);
  }

  /** Background + Paint(): the part of the control that a cache captures. */
  protected PaintContent(ctx: DrawingContext): void {
    this.PaintAlpha = ctx.Alpha ?? 1;
    if (this.BackgroundColor || (this.FillGradient && this.FillGradientPaintsBackground()) || this.PaintsBackgroundWithoutColor()) this.PaintBackground(ctx);
    this.Paint(ctx);
  }
  /** Subclasses whose PaintBackground has something to draw without a BackgroundColor (shape shadows). */
  protected PaintsBackgroundWithoutColor(): boolean { return false; }

  /**
   * ImageDoubleBuffered: the last cache is kept while a new one is produced and shown when producing fails
   * (no surface yet); no background thread in the browser, so recording itself stays synchronous like DrawnUi.Blazor.
   */
  RenderObjectPrevious?: CachedObject;

  /** Drawn when a cache is expected but none exists yet (DrawnUi DrawPlaceholder, ImageDoubleBuffered only). Default: nothing. */
  protected DrawPlaceholder(_ctx: DrawingContext): void {}

  /** An Image cache that could not be made draws live; a folded opacity then takes a layer, as children ignore it. */
  private PaintLive(ctx: DrawingContext): void {
    const alpha = ctx.Alpha ?? 1;
    if (alpha >= 1) { this.PaintContent(ctx); return; }
    const canvas = ctx.Context.Canvas, paint = new Super.CK.Paint();
    paint.setAlphaf(alpha);
    const saved = canvas.saveLayer(paint);
    paint.delete();
    this.PaintContent({ ...ctx, Alpha: 1 });
    canvas.restoreToCount(saved);
  }

  /** Records/renders the content into a new CachedObject for the current DrawingRect. */
  protected CreateRenderingObject(ctx: DrawingContext, cacheType: SkiaCacheType): void {
    const CK = Super.CK;
    // includes what shadows/effects paint outside the box; image caches on whole pixels
    const r = cacheType === "Operations" ? this.ExpandedCacheRect(ctx.Scale) : this.AlignedCacheRect(ctx.Scale);
    const w = Math.max(1, Math.round(r.Width)), h = Math.max(1, Math.round(r.Height));
    // clean from here on: a change made while the content records (a child shows a sibling as it paints, an event raised
    // as a control draws) leaves the cache stale, and the next frame records it again
    this.cacheDirty = false;
    if (cacheType === "ImageDoubleBuffered") {
      // keep the previous frame as the fallback until the new cache exists
      if (this.RenderObject) { this.DisposePrevious(); this.RenderObjectPrevious = this.RenderObject; this.RenderObject = undefined; }
    } else if (cacheType !== "ImageComposite") { // a composite keeps its previous object to patch it
      this.DestroyRenderingObject();
    }
    if (cacheType === "Operations") {
      const recorder = new CK.PictureRecorder();
      const playbackDistorted = this.WillDrawDistorted(ctx);
      const canvas = recorder.beginRecording(CK.LTRBRect(r.Left, r.Top, r.Right, r.Bottom));
      const recording = { ...ctx.Context, Canvas: canvas, Recording: true, PlaybackDistorted: playbackDistorted, HasImageBlits: false };
      this.PaintContent({ ...ctx, Context: recording });
      const picture = recorder.finishRecordingAsPicture();
      recorder.delete();
      this.RenderObject = new CachedObject("Operations", r, ctx.Scale, picture);
      this.RenderObject.Epoch = this.Superview?.GpuEpoch ?? 0;
      this.RenderObject.PlaybackDistorted = playbackDistorted;
      this.RenderObject.HasImageBlits = recording.HasImageBlits;
      this.RenderObject.Alpha = ctx.Alpha ?? 1;
    } else if (cacheType === "ImageComposite") {
      this.CreateCompositeRenderingObject(ctx, r, w, h);
    } else {
      const main = ctx.Context.Surface;
      if (!main) { this.cacheDirty = true; this.PaintLive(ctx); return; } // no surface to derive from (e.g. recording): draw live
      this.WarnTextureLimit(w, h);
      const offscreen = main.makeSurface({ ...main.imageInfo(), width: CachedObject.Bucket(w), height: CachedObject.Bucket(h) });
      if (!offscreen) { this.cacheDirty = true; if (!this.RenderObjectPrevious) this.PaintLive(ctx); return; }
      const canvas = offscreen.getCanvas();
      canvas.clear(CK.TRANSPARENT);
      canvas.translate(-r.Left, -r.Top);
      // at full opacity: a folded opacity is taken by the blit (drawnui-cross 5l)
      this.PaintContent({ ...ctx, Alpha: 1, Context: { Canvas: canvas, Surface: offscreen, Origin: { X: r.Left, Y: r.Top } } });
      const image = offscreen.makeImageSnapshot();
      offscreen.delete();
      this.RenderObject = new CachedObject(cacheType, r, ctx.Scale, undefined, image, w, h);
      this.RenderObject.Epoch = this.Superview?.GpuEpoch ?? 0;
    }
  }

  /**
   * C# ImageComposite (SetupRenderingWithComposition + CreateRenderingObject reuse): the offscreen surface survives
   * between records; when only some children changed (RepaintComposition from a child, no remeasure of this control)
   * their old and new bounds — plus every sibling they overlap — are erased and just those children are painted
   * again. Anything else (own content, structure, size, scale) records fully.
   */
/** Largest texture side many phone GPUs accept; a bigger cache can cost a whole frame to draw. */
  static readonly GpuTextureLimit = 8192;
  private warnedTextureLimit = false;
  private WarnTextureLimit(w: number, h: number): void {
    if (this.warnedTextureLimit || (w <= SkiaControl.GpuTextureLimit && h <= SkiaControl.GpuTextureLimit)) return;
    this.warnedTextureLimit = true;
    console.warn(`[Cache] ${this.constructor.name} ${this.Tag ?? ""} caches ${w}x${h} px, past the ${SkiaControl.GpuTextureLimit} px GPU texture limit of many phones, which can cost a whole frame to draw. For tall scroll content use UseCache="Operations".`);
  }

    private CreateCompositeRenderingObject(ctx: DrawingContext, r: SKRect, w: number, h: number): void {
    const CK = Super.CK;
    const main = ctx.Context.Surface;
    if (!main) { this.PaintContent(ctx); return; }
    let surface = this.compositeSurface;
    const prev = this.RenderObject;
    const epoch = this.Superview?.GpuEpoch ?? 0;
    // the kept surface belongs to the GPU context it was made on: after a context restore it is made again
    const sameGeometry = !!surface && !!prev && prev.Type === "ImageComposite" && prev.Scale === ctx.Scale && prev.Epoch === epoch
      && Math.round(prev.Bounds.Width) === w && Math.round(prev.Bounds.Height) === h;
    if (!sameGeometry) this.WarnTextureLimit(w, h);
    if (!sameGeometry) { surface?.delete(); surface = main.makeSurface({ ...main.imageInfo(), width: w, height: h }) ?? undefined; this.compositeSurface = surface; }
    if (!surface) { this.PaintContent(ctx); return; }
    const canvas = surface.getCanvas();
    const children = this.GetCompositeChildren();
    const deep = this.compositeDeep;
    // the same size with another effects margin moves the content inside the surface: record whole (C# 97683f19)
    const insetX = r.Left - this.DrawingRect.Left, insetY = r.Top - this.DrawingRect.Top;
    const sameInset = insetX === this.compositeInsetX && insetY === this.compositeInsetY;
    this.compositeInsetX = insetX; this.compositeInsetY = insetY;
    let partial = sameGeometry && sameInset && !this.compositeFull && children.length > 0 && (this.DirtyChildrenInternal.size > 0 || !!deep?.length);
    // changes deeper than a child: only their areas, the child they are in drawn clipped to them (drawnui-cross 6m)
    const areas: SKRect[] = [], changed: SkiaControl[] = [], inside = new Set<SkiaControl>();
    if (partial && deep?.length) {
      let covered = 0;
      for (const d of deep) {
        if (!children.includes(d.Child) || this.DirtyChildrenInternal.has(d.Child)) continue;
        const area = SkiaControl.DeepArea(d, this, ctx.Scale);
        if (area === null) { partial = false; break; }
        if (!area) { this.DirtyChildrenInternal.add(d.Child); continue; }
        areas.push(area); changed.push(d.Origin); inside.add(d.Child);
        covered += area.Width * area.Height;
      }
      if (areas.length > SkiaControl.MaxCompositionAreas || covered > r.Width * r.Height * SkiaControl.MaxCompositionShare) partial = false;
    }
    if (deep) deep.length = 0;
    const offset = prev && sameGeometry ? { X: r.Left - prev.Bounds.Left, Y: r.Top - prev.Bounds.Top } : { X: 0, Y: 0 };
    const saved = canvas.save();
    canvas.translate(-r.Left, -r.Top);
    if (partial) {
      // dirty = reported children + siblings intersecting their old or new bounds (C# makes intersecting children dirty too)
      const dirty = new Set<SkiaControl>();
      const rects: SKRect[] = [...areas];
      const boundsOf = (c: SkiaControl): SKRect[] => {
        const out = [c.GetCurrentDirtyBounds()]; // where it goes, from its current values, and where it was
        if (c.lastCompositeBounds) out.push(new SKRect(c.lastCompositeBounds.Left + offset.X, c.lastCompositeBounds.Top + offset.Y, c.lastCompositeBounds.Right + offset.X, c.lastCompositeBounds.Bottom + offset.Y));
        return out;
      };
      for (const c of this.DirtyChildrenInternal) if (children.includes(c)) { dirty.add(c); rects.push(...boundsOf(c)); }
      let grew = true;
      while (grew) {
        grew = false;
        for (const c of children) {
          if (dirty.has(c) || inside.has(c) || !c.IsVisible) continue;
          const own = boundsOf(c);
          if (rects.some((d) => own.some((o) => o.Left < d.Right && d.Left < o.Right && o.Top < d.Bottom && d.Top < o.Bottom))) { dirty.add(c); rects.push(...own); grew = true; }
        }
      }
      const clip = new CK.PathBuilder();
      const erase = new CK.Paint(); erase.setBlendMode(CK.BlendMode.Clear);
      for (const d of rects) { const l = Math.floor(d.Left), t = Math.floor(d.Top), rr = Math.ceil(d.Right), b = Math.ceil(d.Bottom); clip.addRect(CK.LTRBRect(l, t, rr, b)); canvas.drawRect(CK.LTRBRect(l, t, rr, b), erase); }
      erase.delete();
      const path = clip.detach(); clip.delete();
      canvas.clipPath(path, CK.ClipOp.Intersect, false);
      path.delete();
      this.IsRenderingWithComposition = true;
      this.DirtyChildrenInternal.clear();
      for (const c of dirty) this.DirtyChildrenInternal.add(c);
      for (const c of inside) this.DirtyChildrenInternal.add(c);
      // children entirely outside the redrawn areas are skipped by their own clip check (Render)
      this.PaintContent({ ...ctx, Context: { Canvas: canvas, Surface: surface, Origin: { X: r.Left, Y: r.Top } } });
      this.IsRenderingWithComposition = false;
      const redrawn = children.filter((c) => this.DirtyChildrenInternal.has(c));
      this.LastCompositeRecord = { Mode: "partial", Children: redrawn.length, Dirty: redrawn, Areas: areas, Changed: changed };
    } else {
      canvas.clear(CK.TRANSPARENT);
      this.PaintContent({ ...ctx, Context: { Canvas: canvas, Surface: surface, Origin: { X: r.Left, Y: r.Top } } });
      this.LastCompositeRecord = { Mode: "full", Children: children.length, Dirty: children, Areas: [], Changed: [] };
    }
    canvas.restoreToCount(saved);
    for (const c of children) c.lastCompositeBounds = c.IsVisible ? c.GetTransformedDirtyBounds() : undefined;
    this.DirtyChildrenInternal.clear();
    this.compositeFull = false;
    const image = surface.makeImageSnapshot();
    const old = this.RenderObject;
    this.RenderObject = new CachedObject("ImageComposite", r, ctx.Scale, undefined, image);
    this.RenderObject.Epoch = epoch;
    if (old) { const sv = this.Superview; if (sv) sv.DisposeObject(old); else old.Dispose(); }
  }

  private DisposePrevious(): void {
    const old = this.RenderObjectPrevious;
    if (!old) return;
    this.RenderObjectPrevious = undefined;
    const sv = this.Superview;
    if (sv) sv.DisposeObject(old); else old.Dispose();
  }

  /** Drops the cache (disposed after the frame, never mid-draw). */
  DestroyRenderingObject(): void {
    this.DisposePrevious();
    const old = this.RenderObject;
    if (!old) return;
    this.RenderObject = undefined;
    const sv = this.Superview;
    if (sv) sv.DisposeObject(old); else old.Dispose();
  }

  /** Marks the cache stale; re-recorded on the next frame (a composite records fully: its own content changed). */
  InvalidateCache(): void { this.cacheDirty = true; this.compositeFull = true; }
  /** Effects margin recomputed on the next use (C# InvalidateEffectsMargin). */
  InvalidateEffectsMargin(): void {
    // a layout's margin aggregates what its children paint outside it: every ancestor recomputes too (C# 97683f19)
    for (let c: SkiaControl | undefined = this; c; c = c.Parent) c.effectsMarginCache = undefined;
  }

  /** Draws PostAnimators above content; an effect returning true asks for another frame. */
  ExecutePostAnimators(ctx: DrawingContext): void {
    if (this.PostAnimators.length === 0) return;
    for (const effect of [...this.PostAnimators]) if (effect.Render(ctx, this)) this.Repaint();
  }

  /** Clip path of this control in canvas pixels (rect; shapes override). Caller deletes it. */
  CreateClip(): Path {
    const r = this.DrawingRect;
    const b = new Super.CK.PathBuilder();
    b.addRect(Super.CK.LTRBRect(r.Left, r.Top, r.Right, r.Bottom));
    const path = b.detach();
    b.delete();
    return path;
  }

  /** Fills DrawingRect with BackgroundColor / FillGradient; shapes override for rounded corners etc. */
  protected PaintBackground(ctx: DrawingContext): void {
    const paint = this.CreateBackgroundPaint(ctx.Destination);
    const r = ctx.Destination;
    ctx.Context.Canvas.drawRect(Super.CK.LTRBRect(r.Left, r.Top, r.Right, r.Bottom), paint);
    paint.delete();
  }

  /** Paint for the background: solid BackgroundColor, or FillGradient shader over the given rect. Caller deletes. */
  protected CreateBackgroundPaint(rect: SKRect): import("canvaskit-wasm").Paint {
    const CK = Super.CK;
    const paint = new CK.Paint();
    paint.setAntiAlias(true);
    if (this.BackgroundColor) paint.setColor(Super.ParseColor(this.BackgroundColor));
    if (this.FillBlendMode !== "SrcOver") paint.setBlendMode(CK.BlendMode[this.FillBlendMode]);
    if (this.FillGradient && this.FillGradientPaintsBackground()) this.SetupGradient(paint, this.FillGradient, rect);
    if (this.PaintAlpha < 1) paint.setAlphaf(paint.getColor()[3] * this.PaintAlpha); // a folded opacity (drawnui-cross 5l)
    return paint;
  }

  /** Whether FillGradient fills the background (C# base: yes, even without BackgroundColor; SkiaLabel: only the glyphs unless BackgroundColor is set). */
  protected FillGradientPaintsBackground(): boolean { return true; }

  /** Shaders built for a gradient object, keyed by the rect they were built for (C# cached SetupGradient overload). */
  private gradientShaders?: Map<SkiaGradient, Map<string, import("canvaskit-wasm").Shader>>;

  /** C# SetupGradient: white base color, the gradient's BlendMode and a (cached) shader on the paint. */
  SetupGradient(paint: import("canvaskit-wasm").Paint, gradient: SkiaGradient, rect: SKRect): boolean {
    const CK = Super.CK;
    const key = `${rect.Left},${rect.Top},${rect.Width},${rect.Height}|${this.Value1},${this.Value2}`;
    this.gradientShaders ??= new Map();
    let byRect = this.gradientShaders.get(gradient);
    if (!byRect) {
      // a new gradient object (React re-render literal) replaces the old ones: drop their shaders
      for (const m of this.gradientShaders.values()) for (const s of m.values()) s.delete();
      this.gradientShaders.clear();
      byRect = new Map();
      this.gradientShaders.set(gradient, byRect);
    }
    let shader = byRect.get(key);
    if (!shader) {
      const made = this.CreateGradient(rect, gradient);
      if (!made) return false;
      if (byRect.size >= 32) { for (const s of byRect.values()) s.delete(); byRect.clear(); } // GradientByLines on long text
      byRect.set(key, made);
      shader = made;
    }
    paint.setColor(CK.WHITE);
    const blend = gradient.BlendMode ? (CK.BlendMode as unknown as Record<string, import("canvaskit-wasm").BlendMode>)[gradient.BlendMode] : undefined;
    if (blend) paint.setBlendMode(blend);
    paint.setShader(shader);
    return true;
  }

  /** Port of C# CreateGradient: Linear / Circular / Oval / Sweep shader over the rect (pixels); null for None. */
  CreateGradient(rect: SKRect, g: SkiaGradient): import("canvaskit-wasm").Shader | null {
    const type = g.Type ?? "Linear";
    if (type === "None" || !g.Colors || g.Colors.length === 0) return null;
    const CK = Super.CK;
    const light = g.Light ?? 1, opacity = g.Opacity ?? 1;
    const colors = g.Colors.map((c) => {
      const p = Super.ParseColor(c);
      let rgb: [number, number, number] = [p[0], p[1], p[2]];
      if (light !== 1) rgb = SkiaControl.AdjustLightness(rgb, light);
      return Float32Array.of(rgb[0], rgb[1], rgb[2], p[3] * opacity);
    });
    const positions = g.ColorPositions && g.ColorPositions.length === colors.length ? g.ColorPositions : null;
    const tile = (CK.TileMode as unknown as Record<string, import("canvaskit-wasm").TileMode>)[g.TileMode ?? "Clamp"] ?? CK.TileMode.Clamp;
    switch (type) {
      case "Sweep":
        return CK.Shader.MakeSweepGradient(rect.Left + rect.Width / 2, rect.Top + rect.Height / 2, colors, positions, tile, null, 0, this.Value1, this.Value1 + (this.Value2 || 360));
      case "Circular": case "Conical": case "Oval": {
        const cx = rect.Left + (g.StartXRatio ?? 0) * rect.Width, cy = rect.Top + (g.StartYRatio ?? 0) * rect.Height;
        if (type !== "Oval") return CK.Shader.MakeRadialGradient([cx, cy], Math.min(rect.Width / 2, rect.Height / 2), colors, positions, tile);
        const scaleX = rect.Width >= rect.Height ? 1 : rect.Width / rect.Height;
        const scaleY = rect.Height >= rect.Width ? 1 : rect.Height / rect.Width;
        return CK.Shader.MakeRadialGradient([cx, cy], Math.max(rect.Width / 2, rect.Height / 2), colors, positions, tile, CK.Matrix.scaled(scaleX, scaleY, cx, cy));
      }
      default: {
        let sx = g.StartXRatio ?? 0, sy = g.StartYRatio ?? 0, ex = g.EndXRatio ?? 0, ey = g.EndYRatio ?? 1;
        if (g.Angle != null) [sx, sy, ex, ey] = SkiaControl.LinearGradientAngleToPoints(g.Angle);
        return CK.Shader.MakeLinearGradient([rect.Left + rect.Width * sx, rect.Top + rect.Height * sy], [rect.Left + rect.Width * ex, rect.Top + rect.Height * ey], colors, positions, tile);
      }
    }
  }

  /** C# SkiaGradient.LinearGradientAngleToPoints (CSS angle -> start/end ratios). */
  static LinearGradientAngleToPoints(direction: number): [number, number, number, number] {
    direction -= 90;
    if (direction < 0) direction = 360 + direction;
    if (direction > 360) direction = 360;
    const eps = Math.pow(2, -52);
    const angle = direction % 360;
    const rad = (d: number) => (d * Math.PI) / 180;
    let sx = Math.cos(rad(180 - angle)), sy = Math.sin(rad(180 - angle)), ex = Math.cos(rad(360 - angle)), ey = Math.sin(rad(360 - angle));
    if (sx <= 0 || Math.abs(sx) <= eps) sx = 0;
    if (sy <= 0 || Math.abs(sy) <= eps) sy = 0;
    if (ex <= 0 || Math.abs(ex) <= eps) ex = 0;
    if (ey <= 0 || Math.abs(ey) <= eps) ey = 0;
    return [sx, sy, ex, ey];
  }

  /**
   * A gradient's Light: below 1 red, green and blue multiplied by Light (C# MakeDarker, as Rust); above 1 the HSL
   * lightness multiplied by Light, clamped to 1, hue and saturation kept (.NET MAUI Color.AddLuminosity, C# f77136c4).
   */
  static AdjustLightness(rgb: [number, number, number], light: number): [number, number, number] {
    const [r, g, b] = rgb;
    if (light < 1) { const k = Math.max(0, light); return [r * k, g * k, b * k]; }
    const max = Math.max(r, g, b), min = Math.min(r, g, b);
    let h = 0, s = 0;
    let l = (max + min) / 2;
    if (max !== min) {
      const d = max - min;
      s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
      if (max === r) h = (g - b) / d + (g < b ? 6 : 0); else if (max === g) h = (b - r) / d + 2; else h = (r - g) / d + 4;
      h /= 6;
    }
    l = l * light;
    l = Math.max(0, Math.min(1, l));
    if (s === 0) return [l, l, l];
    const hue = (p: number, q: number, t: number) => { if (t < 0) t += 1; if (t > 1) t -= 1; if (t < 1 / 6) return p + (q - p) * 6 * t; if (t < 1 / 2) return q; if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6; return p; };
    const q = l < 0.5 ? l * (1 + s) : l + s - l * s, p = 2 * l - q;
    return [hue(p, q, h + 1 / 3), hue(p, q, h), hue(p, q, h - 1 / 3)];
  }

  /** Override to draw own content into ctx.Destination. */
  protected Paint(_ctx: DrawingContext): void {}

  // ---- invalidation (same names as DrawnUi) ----

  // ---- disposal (C# Dispose / OnDisposing) ----
  IsDisposed = false;

  /**
   * Frees what the control owns: caches, gradient shaders, running animations and overlay effects, the accessibility
   * node, then the children. Called by the React renderer when the element leaves the tree (detachDeletedInstance).
   */
  Dispose(): void {
    if (this.IsDisposed) return;
    // disposed while still on a canvas: its subtree's animators stop, once, from the top disposed control
    if (!this.Parent?.IsDisposed) this.Superview?.ControlLeft(this, true);
    this.IsDisposed = true;
    if (this.accessibilityModal) AccessibilityModals.delete(this);
    this.OnDisposing();
    for (const c of this.ownAnimations.values()) c.abort();
    this.ownAnimations.clear();
    for (const e of [...this.PostAnimators]) (e as { Stop?: () => void }).Stop?.();
    for (const a of [...(this.PendingUnattachedAnimators ?? [])]) a.Stop(); // waiting since it was removed: they end with it
    this.PendingUnattachedAnimators = undefined;
    this.PostAnimators.length = 0;
    this.DestroyRenderingObject();
    this.compositeSurface?.delete(); this.compositeSurface = undefined;
    for (const e of this.visualEffects) e.Dispose(); // C# disposes attached effects with the control
    this.visualEffects = []; this.EffectPostRenderers = [];
    if (this.gradientShaders) { for (const m of this.gradientShaders.values()) for (const s of m.values()) s.delete(); this.gradientShaders.clear(); }
    this.UnregisterAccessibility();
    this.DisposeChildren();
    this.Parent = undefined;
  }
  /** Subclasses release their own native objects here (before the base frees caches and children). */
  protected OnDisposing(): void {}
  /** Layouts dispose their children here. */
  protected DisposeChildren(): void {}

  /** Content changed: cache invalidated + remeasure + redraw (bubbles to every ancestor, whose caches go stale too). */
  Update(): void {
    this.InvalidateMeasure();
  }

  /** Redraw without remeasure and WITHOUT dropping caches (position/overlay changes). */
  Repaint(): void {
    if (!this.UnderHiddenParent()) this.Superview?.Update();
  }

  /**
   * A parent (not the control itself) is hidden: a change here asks for no frame and the latest state shows when the
   * parent is shown again (C# 329f6c44 HiddenUpdateTests, DrawnUi.Rust hidden_updates). The control's own visibility
   * change still draws: it is the one that hides or shows it.
   */
  UnderHiddenParent(): boolean {
    for (let p = this.Parent; p; p = p.Parent) if (!p.IsVisible) return true;
    return false;
  }

  /** The control or a parent is hidden: its animators pause until it shows again. */
  HiddenInTree(): boolean { return !this.IsVisible || this.UnderHiddenParent(); }

  /** The control an invalidation started at while it climbs (InvalidateMeasure): a hidden parent of it wakes no frame. */
  private static invalidateOrigin: SkiaControl | null = null;

  /**
   * Transform / Opacity changed: this control's own cache is still valid (content unchanged) but every ancestor
   * cache holds its composited output, so those are staled before redrawing (DrawnUi RedrawCanvas + parent invalidation).
   */
  RepaintComposition(): void {
    this.ReportToComposites();
    for (let p = this.Parent; p; p = p.Parent) p.cacheDirty = true;
    this.Repaint();
  }

  /**
   * Update() for a change of how this control looks, not of its size (a color set through props, C# NeedDraw): the same
   * re-measure and cache invalidation, but an ImageComposite above redraws only this control's area instead of
   * recording whole (drawnui-cross 6m). The record still goes whole when the control's rect changed after all.
   */
  UpdateDraw(): void {
    this.ReportToComposites();
    const outer = SkiaControl.drawOrigin;
    SkiaControl.drawOrigin = this;
    try { this.InvalidateMeasure(); } finally { SkiaControl.drawOrigin = outer; }
  }

  /**
   * A change of this control that keeps its layout, to every ImageComposite above: a direct child is drawn again whole
   * (C# TrackChildAsDirty), a deeper control by its area, read now as it was drawn (its last matrix and effects margin).
   */
  private ReportToComposites(): void {
    let before: SKRect | undefined;
    let child: SkiaControl = this;
    for (let p = this.Parent; p; child = p, p = p.Parent) {
      if (!p.IsCacheComposite) continue;
      if (child === this) { p.TrackChildAsDirty(child); continue; }
      const deep = p.compositeDeep ??= [];
      if (deep.some((d) => d.Origin === this)) continue;
      before ??= this.GetTransformedDirtyBounds();
      const r = this.DrawingRect;
      deep.push({ Origin: this, Child: child, Before: before, Rect: new SKRect(r.Left, r.Top, r.Right, r.Bottom) });
    }
  }

  /** The matrix this control will be drawn with (Render), from its current properties; undefined when none. */
  private CurrentMatrix(scale: number): number[] | undefined {
    return this.HasTransform ? this.CreateRenderTransformMatrix(this.DrawingRect, scale) : undefined;
  }

  /** Where this control will be drawn: its rect grown by its effects margin, through its current matrix. */
  private DrawnBoundsNow(scale: number): SKRect { return SkiaControl.MapRect(this.CurrentMatrix(scale), this.ExpandedCacheRect(scale)); }

  private static MapRect(m: number[] | undefined, r: SKRect): SKRect {
    if (!m) return r;
    const pts = Super.CK.Matrix.mapPoints(m, [r.Left, r.Top, r.Right, r.Top, r.Right, r.Bottom, r.Left, r.Bottom]);
    return new SKRect(Math.min(pts[0], pts[2], pts[4], pts[6]), Math.min(pts[1], pts[3], pts[5], pts[7]), Math.max(pts[0], pts[2], pts[4], pts[6]), Math.max(pts[1], pts[3], pts[5], pts[7]));
  }

  /** Its output depends on all of its content (a visual effect; a backdrop samples below): a change inside redraws it whole. */
  protected get SamplesContent(): boolean { return !this.DisableEffects && this.visualEffects.length > 0; }

  /**
   * Where a deep change shows inside the composite (drawnui-cross 6m rule b): the control as drawn before and as drawn
   * now, then through the transform of every ancestor up to the composite. undefined: draw the child whole (an effect
   * or a backdrop on the way, the control gone from the child); null: the layout changed, record whole.
   */
  private static DeepArea(d: { Origin: SkiaControl; Child: SkiaControl; Before: SKRect; Rect: SKRect }, composite: SkiaControl, scale: number): SKRect | null | undefined {
    const o = d.Origin, r = o.DrawingRect;
    if (r.Left !== d.Rect.Left || r.Top !== d.Rect.Top || r.Right !== d.Rect.Right || r.Bottom !== d.Rect.Bottom) return null;
    if (!o.IsVisible) return undefined;
    const now = o.DrawnBoundsNow(scale);
    let area = new SKRect(Math.min(now.Left, d.Before.Left), Math.min(now.Top, d.Before.Top), Math.max(now.Right, d.Before.Right), Math.max(now.Bottom, d.Before.Bottom));
    let p = o.Parent, child: SkiaControl = o;
    for (; p && p !== composite; child = p, p = p.Parent) {
      if (p.SamplesContent || !p.IsVisible) return undefined;
      area = SkiaControl.MapRect(p.CurrentMatrix(scale), area);
    }
    return p === composite && child === d.Child ? area : undefined;
  }

  /**
   * DrawnUi IsParentIndependent: this control's size never changes the layout around it, so its own invalidation
   * stops here (ancestors composite again, nothing above re-measures). It measures itself again in its last slot when it
   * draws with NeedMeasure set. Used by SkiaScroll for its scroll bars and by SkiaLabelFps.
   */
  IsParentIndependent = false;
  /** The slot its parent last arranged it in (a parent-independent control measures itself again there). */
  private arrangedIn?: SKRect;

  /** Size or content may have changed: this control and all ancestors remeasure and re-record. */
  InvalidateMeasure(): void {
    this.NeedMeasure = true;
    this.cacheDirty = true;
    // structure may change: a composite cannot patch it; a draw-only change (UpdateDraw) reported its area instead
    if (SkiaControl.drawOrigin === null || SkiaControl.drawOrigin === this) this.compositeFull = true;
    this.effectsMarginCache = undefined;
    const outer = SkiaControl.invalidateOrigin;
    SkiaControl.invalidateOrigin ??= this;
    try {
      if (this.Parent && this.IsParentIndependent) this.RepaintComposition();
      else if (this.Parent) this.Parent.InvalidateMeasure();
      else if (!SkiaControl.invalidateOrigin.UnderHiddenParent()) this.Superview?.Update();
    } finally { SkiaControl.invalidateOrigin = outer; }
  }

  // ---- gestures (same names as DrawnUi) ----

  /** Hit rect in pixels (no transforms in this port, so it is DrawingRect). */
  get HitBoxAuto(): SKRect { return this.DrawingRect; }

  HitIsInside(x: number, y: number): boolean {
    const r = this.HitBoxAuto;
    return x >= r.Left && x < r.Right && y >= r.Top && y < r.Bottom;
  }

  IsGestureForChild(child: SkiaControl, point: SKPoint): boolean {
    const local = child.TransformPointToLocalSpace(point);
    return child.HitIsInside(local.X, local.Y);
  }

  /**
   * Routes a context-menu request like a tap: visible, non-transparent children under the point first (top-most
   * first, each in its own transformed space), then this control's ContextMenu handler. True = handled.
   */
  ProcessContextMenu(point: SKPoint, e: ContextMenuEventArgs): boolean {
    const listeners = this.GetGestureListeners();
    for (let i = listeners.length - 1; i >= 0; i--) {
      const listener = listeners[i];
      if (!listener.IsVisible || listener.InputTransparent || !this.IsGestureForChild(listener, point)) continue;
      if (listener.ProcessContextMenu(listener.TransformPointToLocalSpace(point), e)) return true;
    }
    if (!this.ContextMenu) return false;
    e.Control = this;
    e.Local = new SKPoint(point.X - this.DrawingRect.Left, point.Y - this.DrawingRect.Top);
    return this.ContextMenu(this, e) === true;
  }

  /** Children that may receive gestures, top-most LAST (layouts return their Views). */
  protected GetGestureListeners(): readonly SkiaControl[] { return SkiaControl.NoListeners; }
  private static readonly NoListeners: readonly SkiaControl[] = [];

  /** ISkiaGestureListener entry, same as DrawnUi: routes to ProcessGestures. */
  OnSkiaGestureEvent(args: SkiaGesturesParameters, apply: GestureEventProcessingInfo): SkiaControl | null {
    return this.ProcessGestures(args, apply);
  }

  protected CheckChildrenGesturesLocked(type: SkiaGesturesParameters["Type"]): boolean {
    switch (this.LockChildrenGestures) {
      case "Enabled": return true;
      case "PassNone": return true;
      case "PassTap": return type !== "Tapped";
      case "PassTapAndLongPress": return type !== "Tapped" && type !== "LongPressing";
      default: return false;
    }
  }

  /**
   * Port of DrawnUi SkiaControl.ProcessGestures (non-render-tree branch):
   * ConsumeGestures hook -> children top-most first -> own Tapped. Returns the consumer or null.
   */
  ProcessGestures(args: SkiaGesturesParameters, apply: GestureEventProcessingInfo): SkiaControl | null {
    if (!this.Superview) return null;

    const consumedDefault = this.BlockGesturesBelow ? this : null;

    if (this.ConsumeGestures) {
      const sent = new SkiaGesturesInfo(args, apply);
      this.ConsumeGestures(this, sent);
      if (args.Type !== "Up" && sent.Consumed) { args.Event.Handled = true; return this; }
    }

    // C# EffectsGestureProcessors: attached effects that process gestures (ISkiaGestureProcessor) see them first
    if (!this.DisableEffects) for (const e of this.visualEffects) {
      const p = (e as unknown as { ProcessGestures?: (a: SkiaGesturesParameters, i: GestureEventProcessingInfo) => SkiaControl | null }).ProcessGestures;
      if (typeof p === "function" && p.call(e, args, apply) && args.Type !== "Up") { args.Event.Handled = true; return this; }
    }

    if (this.CheckChildrenGesturesLocked(args.Type)) return consumedDefault;

    let consumed: SkiaControl | null = null;
    const wasConsumed = apply.AlreadyConsumed;
    const point = new SKPoint(apply.MappedLocation.X + apply.ChildOffset.X, apply.MappedLocation.Y + apply.ChildOffset.Y);
    const listeners = this.GetGestureListeners();

    for (let i = listeners.length - 1; i >= 0; i--) {
      const listener = listeners[i];
      if (!listener.IsVisible || listener.InputTransparent) continue;
      if (!this.IsGestureForChild(listener, point)) continue;

      let breakForChild: SkiaControl | null = null;
      if (args.Type === "Tapped") {
        if (this.ChildTapped) { breakForChild = listener; this.ChildTapped(this, new ControlTappedEventArgs(listener, args, apply)); }
      }
      // the child sees the location in its own untransformed space (DrawnUi maps through the inverse RenderTransformMatrix)
      const local = listener.TransformPointToLocalSpace(point);
      consumed = listener.OnSkiaGestureEvent(args, new GestureEventProcessingInfo(local, SKPoint.Empty, apply.ChildOffsetDirect, wasConsumed));
      if (consumed) break;
      if (breakForChild) { consumed = breakForChild; break; }
    }
    if (wasConsumed) consumed = wasConsumed;

    if (args.Type === "Tapped" && !consumed && this.SendTapped(args, apply)) return this;

    return consumed ?? consumedDefault;
  }

  /**
   * The gesture comes from a finger, a pen or the primary (left) mouse button (C# IsPrimaryPointer). Tap and press
   * animations (Ripple) play only for those: a right or middle click raises its events but shows no tap feedback.
   */
  static IsPrimaryPointer(args: SkiaGesturesParameters): boolean { return (args.Event.Pointer?.Button ?? "Left") === "Left"; }

  /** Fires Tapped (after AnimationTapped feedback); true when a handler existed (= consumed), like DrawnUi SendTapped. */
  protected SendTapped(args: SkiaGesturesParameters, apply: GestureEventProcessingInfo): boolean {
    if (!this.Tapped && !this.MultiTapped) return false;
    if (!this.Tapped) { this.CountMultiTap(args, apply); return true; }
    if (this.AnimationTapped === "Ripple" && SkiaControl.IsPrimaryPointer(args)) {
      const pts = this.GetOffsetInsideControlInPoints(apply.MappedLocation, apply.ChildOffset);
      this.PlayRippleAnimation(this.TouchEffectColor, pts.X, pts.Y, true, this.AnimationTappedSpeed);
    }
    this.Tapped(this, new ControlTappedEventArgs(this, args, apply));
    if (this.MultiTapped) this.CountMultiTap(args, apply);
    return true;
  }

  /** C# MultiTapCounter: adds the tap, runs MultiTapped when it completes a series. */
  private CountMultiTap(args: SkiaGesturesParameters, apply: GestureEventProcessingInfo): void {
    const tap = args.Event, last = this.multiTap;
    let item: unknown; for (let p: SkiaControl | undefined = this; p && item === undefined; p = p.Parent as SkiaControl | undefined) item = p.BindingContext;
    const gap = this.MultiTapGapMs < 0 ? SkiaControl.MultiTapGapMsDefault : this.MultiTapGapMs;
    const distance = 40 * (this.RenderingScale || 1), dx = tap.Location.X - (last?.x ?? 0), dy = tap.Location.Y - (last?.y ?? 0);
    const follows = !!last && last.count > 0 && tap.Timestamp - last.time <= gap && dx * dx + dy * dy <= distance * distance && item === last.item;
    const count = follows ? last!.count + 1 : 1;
    this.multiTap = { count: count >= this.numberOfTaps ? 0 : count, time: tap.Timestamp, x: tap.Location.X, y: tap.Location.Y, item };
    if (count >= this.numberOfTaps) this.MultiTapped?.(this, new ControlTappedEventArgs(this, args, apply));
  }

  /** Canvas-pixel touch location -> points relative to this control's top-left. */
  GetOffsetInsideControlInPoints(location: SKPoint, childOffset: SKPoint): SKPoint {
    return new SKPoint(
      (location.X + childOffset.X - this.DrawingRect.Left) / this.RenderingScale,
      (location.Y + childOffset.Y - this.DrawingRect.Top) / this.RenderingScale,
    );
  }

  // ---- animations (DrawnUi AnimateAsync family, Promise-based; AbortSignal instead of CancellationTokenSource) ----
  private ownAnimations = new Map<string, AbortController>();

  /** Runs callback(0..1) over ms with easing on the canvas frame loop; rejects with AbortError when cancelled. */
  AnimateAsync(callback: (value: number) => void, onCancel?: () => void, ms = 250, easing: Easing = Easing.Linear, cancel?: AbortSignal): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      const animator = new SkiaValueAnimator(this);
      animator.mMinValue = 0;
      animator.mMaxValue = 1;
      animator.Speed = ms;
      animator.Easing = easing;
      let cancelled = false;
      const abort = () => { cancelled = true; animator.Stop(); };
      if (cancel?.aborted) { onCancel?.(); reject(new DOMException("Aborted", "AbortError")); return; }
      cancel?.addEventListener("abort", abort, { once: true });
      animator.OnUpdated = (v) => { callback(v); this.RepaintComposition(); };
      animator.OnStop = () => {
        cancel?.removeEventListener("abort", abort);
        if (cancelled) { onCancel?.(); reject(new DOMException("Aborted", "AbortError")); } else resolve();
      };
      animator.Start();
    });
  }

  /** callback(start..end) over ms. */
  AnimateRangeAsync(callback: (value: number) => void, start: number, end: number, ms = 250, easing: Easing = Easing.Linear, cancel?: AbortSignal): Promise<void> {
    return this.AnimateAsync((v) => callback(start + (end - start) * v), undefined, ms, easing, cancel);
  }

  /**
   * One running animation per kind, like the per-property CancellationTokenSources in C#. A replaced animation rejects
   * with an AbortError for code that awaits it, and is quiet otherwise (as a cancelled, unobserved Task in .NET): no
   * "Uncaught (in promise)" in the console for fire-and-forget calls.
   */
  private RunOwnAnimation(kind: string, run: (signal: AbortSignal) => Promise<void>, cancel?: AbortSignal): Promise<void> {
    this.ownAnimations.get(kind)?.abort();
    const controller = new AbortController();
    this.ownAnimations.set(kind, controller);
    cancel?.addEventListener("abort", () => controller.abort(), { once: true });
    const done = run(controller.signal).finally(() => { if (this.ownAnimations.get(kind) === controller) this.ownAnimations.delete(kind); });
    done.catch((e) => { if ((e as { name?: string })?.name !== "AbortError") throw e; }); // only the abort is quiet
    return done;
  }

  FadeToAsync(end: number, ms = 250, easing: Easing = Easing.Linear, cancel?: AbortSignal): Promise<void> {
    const start = this.Opacity;
    return this.RunOwnAnimation("fade", (s) => this.AnimateAsync((v) => { this.Opacity = start + (end - start) * v; }, undefined, ms, easing, s).then(() => { this.Opacity = end; }), cancel);
  }

  ScaleToAsync(x: number, y: number, ms = 250, easing: Easing = Easing.Linear, cancel?: AbortSignal): Promise<void> {
    const sx = this.ScaleX, sy = this.ScaleY;
    return this.RunOwnAnimation("scale", (s) => this.AnimateAsync((v) => { this.ScaleX = sx + (x - sx) * v; this.ScaleY = sy + (y - sy) * v; }, undefined, ms, easing, s).then(() => { this.ScaleX = x; this.ScaleY = y; }), cancel);
  }

  TranslateToAsync(x: number, y: number, ms = 250, easing: Easing = Easing.Linear, cancel?: AbortSignal): Promise<void> {
    const tx = this.TranslationX, ty = this.TranslationY;
    return this.RunOwnAnimation("translate", (s) => this.AnimateAsync((v) => { this.TranslationX = tx + (x - tx) * v; this.TranslationY = ty + (y - ty) * v; }, undefined, ms, easing, s).then(() => { this.TranslationX = x; this.TranslationY = y; }), cancel);
  }

  RotateToAsync(end: number, ms = 250, easing: Easing = Easing.Linear, cancel?: AbortSignal): Promise<void> {
    const start = this.Rotation;
    return this.RunOwnAnimation("rotate", (s) => this.AnimateAsync((v) => { this.Rotation = start + (end - start) * v; }, undefined, ms, easing, s).then(() => { this.Rotation = end; }), cancel);
  }

  /** Starts a ripple at (x, y) points inside this control; speedMs 0 = RippleAnimator default. */
  PlayRippleAnimation(color: Color, x: number, y: number, _removePrevious = true, speedMs = 0): void {
    const animation = new RippleAnimator(this);
    animation.Color = color;
    animation.X = x;
    animation.Y = y;
    if (speedMs > 0) animation.Speed = speedMs;
    animation.Start();
  }
}
