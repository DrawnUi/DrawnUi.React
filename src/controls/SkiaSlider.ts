import { type DrawingContext, SkiaControl } from "../core/SkiaControl";
import { Super } from "../core/Super";
import type { GestureEventProcessingInfo, SkiaGesturesParameters } from "../core/Gestures";
import { DefaultAccent, type PrebuiltControlStyle, ResolveControlStyle, type ResolvedControlStyle } from "../core/ControlStyle";
import { type Color, Colors, ScaledSize, SkiaShadow, Thickness } from "../core/Types";
import { SkiaShape } from "./SkiaShape";

type RangeZone = "Unknown" | "Start" | "End";

/**
 * Mirrors DrawnUi SkiaSlider: single or range (`EnableRange`) slider with Min/Max/Step, `Start`/`End` values,
 * thumb drag, click-on-trail, per-style looks (Default / Cupertino / Material / Material3 / Windows).
 * Track, selected trail and thumbs are painted directly; the C# thumb-position math (SliderHeight = thumb box) is kept.
 */
export class SkiaSlider extends SkiaControl {
  /** Takes mouse hover unless ReceivesHover is set false (C# ReceivesHoverByDefault). */
  protected override ReceivesHoverByDefault(): boolean { return true; }
  static override DefaultAccessibilityRole?: string = "slider";
  /** Platform look of the slider: thumb, track and colors. Values you set yourself always win. */
  ControlStyle: PrebuiltControlStyle = "Unset";
  /** Lowest value. Default: 0. */
  Min = 0;
  /** Highest value. Default: 100. */
  Max = 100;
  /** Values snap to multiples of this step from Min. 0 = no snapping. Default: 1. */
  Step = 1;
  /** Shows two thumbs, Start and End, to pick a range. Default: false, one thumb sets End. */
  EnableRange = false;
  /** Minimum distance between the two thumbs, in value units. */
  RangeMin = 0;
  /** A tap on the track moves a thumb there; in a range the left half moves Start, the right half End. Default: true. */
  ClickOnTrailEnabled = true;
  private respondsToGestures = true;
  /**
   * Set to false to stop dragging and the arrow keys. Code can still change the value. Screen readers hear it as
   * disabled.
   */
  get RespondsToGestures(): boolean { return this.respondsToGestures; }
  set RespondsToGestures(v: boolean) { if (this.respondsToGestures !== v) { this.respondsToGestures = v; this.NotifyAccessibility(); } }
  protected override AcceptsInput(): boolean { return this.respondsToGestures; }
  /** True while a finger or the mouse holds the slider. */
  IsPressed = false;
  /** True while the user drags a thumb. */
  IsUserPanning = false;
  /** Extra points around a thumb that still grab it. Default: 10. */
  MoreHotspotSize = 10;
  /** Called with the new value when Start changes. */
  StartChanged?: (sender: SkiaSlider, value: number) => void;
  /** Called with the new value when End changes. */
  EndChanged?: (sender: SkiaSlider, value: number) => void;

  private start = 0;
  private end = 0;
  private sliderHeight?: number;
  private thumbColor?: Color;
  private trackColor?: Color;
  private trackSelectedColor?: Color;
  private touchArea: RangeZone = "Unknown";
  private lastTouchX = 0;
  /** Thumb positions in points from the left edge (C# StartThumbX / EndThumbX). */
  StartThumbX = 0;
  EndThumbX = 0;

  constructor() {
    super();
    this.HorizontalOptions = "Fill";
    this.MinimumWidthRequest = 64;
    this.UseCache = "ImageDoubleBuffered";
  }

  /** The look in use, with Unset resolved for this platform. */
  get UsingControlStyle(): ResolvedControlStyle { return ResolveControlStyle(this.ControlStyle); }

  /** Value of the first thumb in a range. */
  get Start(): number { return this.start; }
  set Start(v: number) { v = this.Clamp(v); if (this.start !== v) { this.start = v; this.StartChanged?.(this, v); this.SyncThumbsFromValues(); } }
  /** Value of the slider, or of the second thumb in a range. */
  get End(): number { return this.end; }
  set End(v: number) { v = this.Clamp(v); if (this.end !== v) { this.end = v; this.EndChanged?.(this, v); this.SyncThumbsFromValues(); this.NotifyAccessibility(); } }

  /**
   * Size of the thumb in points. Unset = 35, or the size of the chosen ControlStyle: 28 Cupertino, 20 Material and
   * Windows, plus 8 for a range.
   */
  get SliderHeight(): number { return this.sliderHeight ?? this.Look().thumb + (this.EnableRange && this.UsingControlStyle !== "Unset" ? 8 : 0); }
  set SliderHeight(v: number) { this.sliderHeight = v; this.Update(); }
  /** Color of the thumbs. Unset = the color of the ControlStyle. */
  get ThumbColor(): Color { return this.thumbColor ?? this.Look().thumbColor; }
  set ThumbColor(v: Color) { this.thumbColor = v; this.UpdateDraw(); }
  /** Color of the track. Unset = the color of the ControlStyle. */
  get TrackColor(): Color { return this.trackColor ?? this.Look().track; }
  set TrackColor(v: Color) { this.trackColor = v; this.UpdateDraw(); }
  /** Color of the selected part of the track. Unset = the color of the ControlStyle. */
  get TrackSelectedColor(): Color { return this.trackSelectedColor ?? this.Look().selected; }
  set TrackSelectedColor(v: Color) { this.trackSelectedColor = v; this.UpdateDraw(); }

  /** C# style builders: thumb diameter, track height, palette, thumb shadow. */
  private Look(): { thumb: number; trackH: number; track: Color; selected: Color; thumbColor: Color; shadow: SkiaShadow } {
    switch (this.UsingControlStyle) {
      case "Cupertino": return { thumb: 28, trackH: 2, track: "#CCCCCC", selected: "#007AFF", thumbColor: Colors.White, shadow: new SkiaShadow({ X: 0, Y: 1, Blur: 3, Opacity: 0.2, Color: Colors.Gray }) };
      case "Material": return { thumb: 20, trackH: 4, track: "#E8EAED", selected: "#2196F3", thumbColor: "#2196F3", shadow: new SkiaShadow({ X: 0, Y: 1, Blur: 2, Opacity: 0.3, Color: Colors.Black }) };
      case "Material3": return { thumb: 20, trackH: 4, track: "#E6E0E9", selected: "#6750A4", thumbColor: "#6750A4", shadow: new SkiaShadow({ X: 0, Y: 1, Blur: 2, Opacity: 0.3, Color: Colors.Black }) };
      case "Windows": return { thumb: 20, trackH: 4, track: "#C6C6C6", selected: "#0078D4", thumbColor: "#0078D4", shadow: new SkiaShadow({ X: 0, Y: 1, Blur: 2, Opacity: 0.25, Color: Colors.Black }) };
      default: return { thumb: 35, trackH: 6, track: "#D7DBE0", selected: DefaultAccent, thumbColor: DefaultAccent, shadow: new SkiaShadow({ X: 0, Y: 1, Blur: 3, Opacity: 0.25, Color: Colors.Black }) };
    }
  }

  /** Thumb shadows paint outside the box: the cache must include them. */
  override ComputeEffectsMargin(scale: number): Thickness {
    const s = this.Look().shadow;
    const spread = 3 * s.Blur * scale;
    return new Thickness(Math.max(0, spread - s.X * scale), Math.max(0, spread - s.Y * scale), spread + s.X * scale, spread + s.Y * scale);
  }

  private Clamp(v: number): number { return Math.max(this.Min, Math.min(this.Max, v)); }
  private get WidthPts(): number { return this.DrawingRect.Width / (this.RenderingScale || 1); }
  private get TotalLength(): number { return Math.max(0, this.WidthPts - this.SliderHeight); }

  private PositionFromValue(v: number): number { return this.Max > this.Min ? ((v - this.Min) / (this.Max - this.Min)) * this.TotalLength : 0; }
  private ValueFromPosition(x: number): number { const t = this.TotalLength; return t <= 0 ? this.Min : this.Min + (x / t) * (this.Max - this.Min); }
  private AdjustToStep(v: number): number { return this.Step > 0 ? this.Min + Math.round((v - this.Min) / this.Step) * this.Step : v; }

  private SyncThumbsFromValues(): void {
    this.StartThumbX = this.PositionFromValue(this.start);
    this.EndThumbX = this.PositionFromValue(this.end);
    this.Update();
  }

  /** RangeMin as a distance between the thumbs in points (C# RangeMin / StepValue, the value of one point). */
  private get RangeGap(): number { return this.Max > this.Min ? (this.RangeMin / (this.Max - this.Min)) * this.TotalLength : 0; }
  private SetStartOffsetClamped(x: number): void {
    const max = this.EnableRange ? this.EndThumbX - this.RangeGap : this.TotalLength;
    this.StartThumbX = Math.max(0, Math.min(max, x));
  }
  private SetEndOffsetClamped(x: number): void {
    const min = this.EnableRange ? this.StartThumbX + this.RangeGap : 0;
    this.EndThumbX = Math.max(min, Math.min(this.TotalLength, x));
  }

  /** C# RecalculateValues: the moved thumb's position -> its stepped value, raising its *Changed callback; the other value stays. */
  private RecalculateValues(): void {
    if (this.EnableRange && this.touchArea !== "End") {
      const s = this.AdjustToStep(this.ValueFromPosition(this.StartThumbX));
      if (s !== this.start) { this.start = this.Clamp(s); this.StartChanged?.(this, this.start); }
    }
    if (!this.EnableRange || this.touchArea !== "Start") {
      const e = this.AdjustToStep(this.ValueFromPosition(this.EndThumbX));
      if (e !== this.end) { this.end = this.Clamp(e); this.EndChanged?.(this, this.end); this.NotifyAccessibility(); }
    }
    this.Update();
  }

  protected override MeasureAbsolute(w: number, _h: number, scale: number): ScaledSize {
    return ScaledSize.FromPixels(isFinite(w) ? w : 200 * scale, this.SliderHeight * scale, scale);
  }

  protected override OnLayoutChanged(): void { this.StartThumbX = this.PositionFromValue(this.start); this.EndThumbX = this.PositionFromValue(this.end); }

  protected override Paint(ctx: DrawingContext): void {
    const CK = Super.CK;
    const look = this.Look();
    const scale = ctx.Scale;
    const d = ctx.Destination;
    const H = this.SliderHeight * scale;
    const cy = d.Top + d.Height / 2;
    const trackH = look.trackH * scale, r = trackH / 2;
    const thumb = look.thumb * scale;
    const paint = new CK.Paint(); paint.setAntiAlias(true);
    const canvas = ctx.Context.Canvas;
    // track
    paint.setColor(Super.ParseColor(this.TrackColor));
    canvas.drawRRect(CK.RRectXY(CK.LTRBRect(d.Left, cy - r, d.Right, cy + r), r, r), paint);
    // selected trail between thumb centers (from the left edge in single mode)
    const endC = d.Left + this.EndThumbX * scale + H / 2;
    const startC = this.EnableRange ? d.Left + this.StartThumbX * scale + H / 2 : d.Left;
    paint.setColor(Super.ParseColor(this.TrackSelectedColor));
    if (endC > startC) canvas.drawRRect(CK.RRectXY(CK.LTRBRect(startC, cy - r, endC, cy + r), r, r), paint);
    const drawThumb = (c: number) => {
      const s = this.UsingControlStyle;
      // the thumb's body carries the style shadow (C# SliderThumb shape Shadows)
      const shadowed = (radius: number, color: Color) => {
        const filter = SkiaShape.ShadowFilter(look.shadow, scale);
        paint.setImageFilter(filter); paint.setColor(Super.ParseColor(color)); canvas.drawCircle(c, cy, radius, paint);
        paint.setImageFilter(null); filter.delete();
      };
      if (s === "Unset") {
        const inner = thumb - 10 * scale; // C# Margin 5 around the accent circle
        shadowed(inner / 2, this.ThumbColor);
        paint.setColor(Super.ParseColor(Colors.White)); canvas.drawCircle(c, cy, 3 * scale, paint);
      } else if (s === "Windows") {
        shadowed(thumb / 2, Colors.White);
        paint.setStyle(CK.PaintStyle.Stroke); paint.setStrokeWidth(scale); paint.setColor(Super.ParseColor("#E5E5E5")); canvas.drawCircle(c, cy, thumb / 2 - scale / 2, paint);
        paint.setStyle(CK.PaintStyle.Fill); paint.setColor(Super.ParseColor(this.ThumbColor)); canvas.drawCircle(c, cy, 5 * scale, paint);
      } else if (s === "Cupertino") {
        shadowed(thumb / 2, this.ThumbColor);
        paint.setStyle(CK.PaintStyle.Stroke); paint.setStrokeWidth(0.5 * scale); paint.setColor(Super.ParseColor("#CCCCCC")); canvas.drawCircle(c, cy, thumb / 2, paint);
        paint.setStyle(CK.PaintStyle.Fill);
      } else {
        shadowed(thumb / 2, this.ThumbColor);
      }
    };
    if (this.EnableRange) drawThumb(startC);
    drawThumb(endC);
    paint.delete();
  }

  // ---- gestures (port of C# SkiaSlider.ProcessGestures, single pointer) ----
  // pressed where both thumbs stand: the first move decides which one is dragged
  private thumbsTogether = false;
  override ProcessGestures(args: SkiaGesturesParameters, apply: GestureEventProcessingInfo): SkiaControl | null {
    if (!this.RespondsToGestures) return super.ProcessGestures(args, apply);
    const scale = this.RenderingScale || 1;
    const localX = (apply.MappedLocation.X + apply.ChildOffset.X - this.DrawingRect.Left) / scale;
    const H = this.SliderHeight, more = this.MoreHotspotSize;
    if (args.Type === "Down") {
      this.IsUserPanning = false;
      let onStart = this.EnableRange && localX >= this.StartThumbX - more && localX <= this.StartThumbX + H + more;
      const onEnd = localX >= this.EndThumbX - more && localX <= this.EndThumbX + H + more;
      this.thumbsTogether = false;
      if (onStart && onEnd) {
        // both under the finger: the nearer one; at the same place the way of the drag tells which
        this.thumbsTogether = Math.abs(this.StartThumbX - this.EndThumbX) < 1;
        const center = localX - H / 2;
        onStart = Math.abs(center - this.StartThumbX) <= Math.abs(center - this.EndThumbX);
      }
      this.touchArea = onStart ? "Start" : onEnd ? "End" : "Unknown";
      this.IsPressed = true;
      if (this.touchArea === "Unknown" && this.ClickOnTrailEnabled) {
        const half = H / 2;
        if (this.EnableRange && localX <= this.WidthPts / 2) { this.touchArea = "Start"; this.SetStartOffsetClamped(localX - half); }
        else { this.touchArea = "End"; this.SetEndOffsetClamped(localX - half); }
        this.RecalculateValues();
      }
      this.lastTouchX = this.touchArea === "Start" ? this.StartThumbX : this.EndThumbX;
      return this;
    }
    if (args.Type === "Panning") {
      if (this.touchArea === "Unknown") return null;
      if (this.thumbsTogether && args.Event.Distance.Total.X !== 0) {
        this.thumbsTogether = false;
        this.touchArea = args.Event.Distance.Total.X > 0 ? "End" : "Start";
        this.lastTouchX = this.touchArea === "Start" ? this.StartThumbX : this.EndThumbX;
      }
      this.IsUserPanning = true;
      const maybe = this.lastTouchX + args.Event.Distance.Total.X / scale;
      if (this.touchArea === "Start") this.SetStartOffsetClamped(maybe); else this.SetEndOffsetClamped(maybe);
      this.RecalculateValues();
      return this;
    }
    if (args.Type === "Up") { this.IsUserPanning = false; this.IsPressed = false; return null; }
    if (args.Type === "Tapped") return this.touchArea !== "Unknown" ? this : null;
    return super.ProcessGestures(args, apply);
  }

  protected override DefaultAccessibilityCanInteract(): boolean { return this.RespondsToGestures; }

  /** Enter / Space do nothing: the base taps the center, which would jump the value to the middle. */
  override OnAccessibilityActivated(): void {}

  /**
   * Keyboard adjustment while the slider holds keyboard focus (C# SkiaSlider.OnAccessibilityKey): Right / Up increase and
   * Left / Down decrease by Step (a hundredth of the range when Step is 0), PageUp / PageDown move a tenth of the range,
   * Home / End go to Min / Max. A ranged slider moves its End thumb, which stops RangeMin above Start.
   */
  override OnAccessibilityKey(key: string): boolean {
    if (!this.RespondsToGestures) return false;
    const range = this.Max - this.Min, small = this.Step > 0 ? this.Step : range / 100, large = Math.max(small, range / 10);
    const low = this.EnableRange ? Math.min(this.Start + this.RangeMin, this.Max) : this.Min;
    let value: number;
    switch (key) {
      case "ArrowRight": case "ArrowUp": value = this.End + small; break;
      case "ArrowLeft": case "ArrowDown": value = this.End - small; break;
      case "PageUp": value = this.End + large; break;
      case "PageDown": value = this.End - large; break;
      case "Home": value = low; break;
      case "End": value = this.Max; break;
      default: return false;
    }
    this.End = Math.min(this.Max, Math.max(low, value));
    return true;
  }
  /**
   * End between Min and Max, read as the number, or "20 – 80" in range mode; the step is the arrow key's. The name is
   * the app's AccessibilityLabel only (C# used to make the value the name, drawnui-cross 6c).
   */
  override get AccessibilityValue(): import("../core/Accessibility").AccessibilityValue {
    return { Now: this.end, Min: this.Min, Max: this.Max, Step: this.Step > 0 ? this.Step : (this.Max - this.Min) / 100, Text: this.EnableRange ? `${this.start} – ${this.end}` : "" };
  }
}
