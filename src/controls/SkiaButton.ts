import type { Path } from "canvaskit-wasm";
import { SkiaControl } from "../core/SkiaControl";
import { type Color, Colors, type CornerRadius, SKRect, ScaledSize, SkiaShadow, type SkiaTouchAnimation, Thickness } from "../core/Types";
import { SKPoint, type GestureEventProcessingInfo, type SkiaGesturesParameters } from "../core/Gestures";
import { SkiaLayout } from "./SkiaLayout";
import { SkiaLabel } from "./SkiaLabel";
import { SkiaShape } from "./SkiaShape";
import { DefaultAccent, type PrebuiltControlStyle, ResolveControlStyle, type ResolvedControlStyle } from "../core/ControlStyle";

/**
 * Mirrors DrawnUi SkiaButton (default style): a SkiaShape frame tagged "BtnShape" + a centered SkiaLabel
 * tagged "BtnText". Consumes Down/Up/Tapped inside its rect; releases the pressed state when a pan exceeds
 * PanThreshold. Press feedback = ApplyEffect (ripple), no darkening.
 */
export class SkiaButton extends SkiaLayout {
  /** Takes mouse hover unless ReceivesHover is set false (C# ReceivesHoverByDefault). */
  protected override ReceivesHoverByDefault(): boolean { return true; }
  static PanThreshold = 5;

  /** Caption of the default content. */
  Text = "";
  /** Platform look of the button: background, corners, font and minimum size. Values you set yourself always win. */
  ControlStyle: PrebuiltControlStyle = "Unset";
  /** Color of the caption. Default: White. */
  TextColor: Color = Colors.White;
  /** Size of the caption in points. Default: 15. */
  FontSize = 15;
  /** Font of the caption. Empty = the default font. */
  FontFamily = "";
  /** Glyph fallback chain for the label (React extension, same semantics as SkiaLabel.FontFamilyFallback). */
  FontFamilyFallback = "";
  /** Frame corner radius, points (DrawnUi default look uses 8). */
  CornerRadius: CornerRadius | number = 8;
  /** Color of the outline. Default: Transparent, no outline. */
  StrokeColor: Color = Colors.Transparent;
  /** Width of the outline in points. Default: 0. */
  StrokeWidth = 0;
  /** True while a finger or the mouse holds the button. */
  IsPressed = false;
  private respondsToGestures = true;
  /**
   * False switches the button off for the user: taps, presses and keyboard activation do nothing (no Tapped, Down, Up),
   * a tap on it does not reach controls under it, and screen readers report it disabled. Code can still change it.
   * Same property as on toggles, sliders, scrolls and drawers (drawnui-cross 6w). Default true.
   */
  get RespondsToGestures(): boolean { return this.respondsToGestures; }
  set RespondsToGestures(v: boolean) { if (this.respondsToGestures !== v) { this.respondsToGestures = v; this.NotifyAccessibility(); } }
  /** @deprecated The opposite of RespondsToGestures, which every control uses: set `RespondsToGestures = false`. */
  get IsDisabled(): boolean { return !this.respondsToGestures; }
  set IsDisabled(v: boolean) { this.RespondsToGestures = !v; }
  /** Keeps a drag that starts on the button, so the scroll around it does not move. */
  LockPanning = false;
  /** Touch feedback played on Down (DrawnUi SkiaButton.ApplyEffect). */
  ApplyEffect: SkiaTouchAnimation = "Ripple"; // C# default
  /** Number of times the button was pressed. */
  TotalDown = 0;
  /** Number of times the button was tapped. */
  TotalTapped = 0;
  /** Called when a finger or the mouse presses the button. */
  Down?: (sender: SkiaButton, args: SkiaGesturesParameters) => void;
  /** Called when the press is released. */
  Up?: (sender: SkiaButton, args: SkiaGesturesParameters) => void;

  private readonly frame = new SkiaShape();
  private readonly label = new SkiaLabel();
  private lastDownPts = SKPoint.Empty;
  private hadDown = false;

  constructor() {
    super();
    this.Type = "Absolute";
    this.Padding = new Thickness(16, 10);
    this.frame.Tag = "BtnShape";
    this.frame.HorizontalOptions = "Fill";
    this.frame.VerticalOptions = "Fill";
    this.label.Tag = "BtnText";
    this.label.AccessibilityRole = "presentation"; // the button is the accessible node, not its inner label (C# MainLabel.AccessibilityRole = null)
    this.label.HorizontalOptions = "Center";
    this.label.VerticalOptions = "Center";
    this.AddSubView(this.frame);
    this.AddSubView(this.label);
    // C# ButtonLabel is styled when the button builds its content, and ApplyProperties then overwrites FontFamily with
    // the button's own (empty by default) value, which the style no longer touches. Same order here: style the caption
    // now, MeasureAbsolute below pushes SkiaButton.FontFamily over it every measure.
    this.frame.ApplyInitialStyles(true);
    this.label.ApplyInitialStyles(true);
  }

  /** Set to `Aria.RoleButton` to expose every button (React extension). */
  static override DefaultAccessibilityRole?: string;
  protected override DefaultAccessibilityLabel(): string | undefined { return this.Text || undefined; }
  protected override DefaultAccessibilityCanInteract(): boolean { return this.respondsToGestures; }
  /** With RespondsToGestures = false the button ignores taps, keyboard navigation skips it and it is reported disabled. */
  protected override AcceptsInput(): boolean { return this.respondsToGestures; }

  /** The button's own BackgroundColor/CornerRadius/Stroke are the frame's; the button itself paints nothing. */
  protected override PaintBackground(): void {}

  /** The look in use, with Unset resolved for this platform. */
  get UsingControlStyle(): ResolvedControlStyle { return ResolveControlStyle(this.ControlStyle); }

  /**
   * C# Create*StyleContent defaults: accent, corner radius, font size/weight, minimum content size.
   * Every C# style calls SetDefaultMinimumContentSize(100, minH), so the width floor is 100 everywhere.
   */
  private static Look(s: ResolvedControlStyle): { bg: Color; radius: number; font: number; weight: number; minW: number; minH: number; shadow?: SkiaShadow } {
    switch (s) {
      case "Cupertino": return { bg: "#007AFF", radius: 8, font: 17, weight: 600, minW: 100, minH: 36, shadow: new SkiaShadow({ X: 0, Y: 1, Blur: 2, Opacity: 0.2, Color: Colors.Black }) };
      case "Material": return { bg: "#2196F3", radius: 4, font: 14, weight: 0, minW: 100, minH: 40, shadow: new SkiaShadow({ X: 0, Y: 2, Blur: 4, Opacity: 0.3, Color: Colors.Black }) };
      case "Material3": return { bg: "#6750A4", radius: 20, font: 14, weight: 0, minW: 100, minH: 40 };
      case "Windows": return { bg: "#0078D7", radius: 4, font: 15, weight: 500, minW: 100, minH: 32, shadow: new SkiaShadow({ X: 0, Y: 1, Blur: 1, Opacity: 0.2, Color: Colors.Black }) };
      default: return { bg: DefaultAccent, radius: 8, font: 15, weight: 0, minW: 100, minH: 41 };
    }
  }

  protected override MeasureAbsolute(w: number, h: number, scale: number): ScaledSize {
    const look = SkiaButton.Look(this.UsingControlStyle);
    this.frame.BackgroundColor = this.BackgroundColor ?? look.bg;
    this.frame.CornerRadius = this.CornerRadius === 8 ? look.radius : this.CornerRadius; // C#: 8 = "not customized"
    this.frame.StrokeColor = this.StrokeColor;
    this.frame.StrokeWidth = this.StrokeWidth;
    if ((this.frame.Shadows[0] as SkiaShadow | undefined) !== look.shadow) this.frame.Shadows = look.shadow ? [look.shadow] : [];
    // C# SetDefaultMinimumContentSize(100, minH) from the style builder: a style default only where the app left the
    // size unset, skipped on a Fill axis. C# adds Margins because it compares the minimum against a margin-inclusive
    // size; here Measure applies it to the margin-excluded size and adds the margin after, so the plain value is used.
    if (this.WidthRequest < 0 && this.MinimumWidthRequest < 0 && this.HorizontalOptions !== "Fill") this.MinimumWidthRequest = look.minW;
    if (this.HeightRequest < 0 && this.MinimumHeightRequest < 0 && this.VerticalOptions !== "Fill") this.MinimumHeightRequest = look.minH;
    this.label.Text = this.Text;
    this.label.TextColor = this.TextColor;
    this.label.FontSize = this.FontSize === 15 ? look.font : this.FontSize;
    this.label.FontWeight = look.weight;
    this.label.FontFamily = this.FontFamily;
    this.label.FontFamilyFallback = this.FontFamilyFallback;
    // Size comes from the label + Padding; the Fill frame follows whatever the button is arranged to.
    const px = this.Padding.HorizontalThickness * scale, py = this.Padding.VerticalThickness * scale;
    const l = this.label.Measure(isFinite(w) ? w - px : w, isFinite(h) ? h - py : h, scale);
    return ScaledSize.FromPixels(l.Pixels.Width + px, l.Pixels.Height + py, scale);
  }

  /** The frame sits under the padding box: arrange children in the full rect, the label centered inside padding. */
  protected override OnLayoutChanged(): void {
    const scale = this.RenderingScale;
    const r = this.DrawingRect;
    this.frame.Arrange(r, -1, -1, scale);
    const p = this.Padding;
    this.label.Arrange(new SKRect(r.Left + p.Left * scale, r.Top + p.Top * scale, r.Right - p.Right * scale, r.Bottom - p.Bottom * scale), -1, -1, scale);
  }

  /** Ripple clipped to the rounded frame. */
  override CreateClip(): Path { return this.frame.CreateClip(); }

  /** DrawnUi SkiaButton.OnDown: press feedback; true = consume Down. */
  protected OnDown(args: SkiaGesturesParameters, apply: GestureEventProcessingInfo): boolean {
    if (this.ApplyEffect === "Ripple" && SkiaControl.IsPrimaryPointer(args)) {
      const pts = this.GetOffsetInsideControlInPoints(apply.MappedLocation, apply.ChildOffset);
      this.PlayRippleAnimation(this.TouchEffectColor, pts.X, pts.Y);
    }
    return true;
  }

  private SetUp(args: SkiaGesturesParameters): void {
    this.IsPressed = false;
    this.hadDown = false;
    this.Up?.(this, args);
    this.Repaint();
  }

  override ProcessGestures(args: SkiaGesturesParameters, apply: GestureEventProcessingInfo): SkiaControl | null {
    if (!this.respondsToGestures) return this.BlockedGestureResult(args); // no press, no Down / Up / Tapped; a tap on it stops here
    const point = args.Event.Location;

    if (args.Type === "Down") {
      this.IsPressed = true;
      this.lastDownPts = point;
      this.hadDown = true;
      this.TotalDown++;
      this.Down?.(this, args);
      this.Repaint();
      return this.OnDown(args, apply) ? this : null;
    }
    if (args.Type === "Panning") {
      if (this.LockPanning) return this;
      const t = SkiaButton.PanThreshold * this.RenderingScale;
      if (Math.abs(point.X - this.lastDownPts.X) > t || Math.abs(point.Y - this.lastDownPts.Y) > t) {
        if (this.hadDown) this.SetUp(args);
        this.hadDown = false;
        return null;
      }
    } else if (args.Type === "Up") {
      this.SetUp(args);
    } else if (args.Type === "Tapped") {
      this.TotalTapped++;
      return this.SendTapped(args, apply) ? this : null;
    }
    return this.hadDown ? this : null;
  }
}
