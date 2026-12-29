import type { SkiaControl } from "../core/SkiaControl";
import { type GestureEventProcessingInfo, SKPoint, type SkiaGesturesParameters } from "../core/Gestures";
import type { DrawerDirection, SkiaCacheType } from "../core/Types";
import { SnappingLayout } from "./SnappingLayout";

/**
 * Mirrors DrawnUi SkiaDrawer: a panel that slides from an edge (`Direction`), leaving `HeaderSize` points
 * visible when closed (or travelling `AmplitudeSize`), dragged by gestures and snapped open/closed with
 * velocity; `IsOpen` drives and reports the state. The drawer moves itself with TranslationX/Y (like C#),
 * so it must be aligned to its edge by the parent (VerticalOptions="End" for FromBottom, etc.).
 */
export class SkiaDrawer extends SnappingLayout {
  /** Takes mouse hover unless ReceivesHover is set false (C# ReceivesHoverByDefault). */
  protected override ReceivesHoverByDefault(): boolean { return true; }
  /** Edge the drawer comes from. Default: FromBottom. */
  Direction: DrawerDirection = "FromBottom";
  /** Points that stay visible when closed. */
  HeaderSize = 0;
  /** Travel distance override, points; -1 = size minus header. */
  AmplitudeSize = -1;
  /** Close when a touch lands outside the drawer while open. */
  AutoClose = false;
  /** Called when IsOpen changes. */
  IsOpenChanged?: (sender: SkiaDrawer, isOpen: boolean) => void;
  /** Called when the drawer has finished opening or closing. */
  StateTransitionComplete?: (sender: SkiaDrawer, isOpen: boolean) => void;

  private isOpen = false;
  private lastSize = { W: 0, H: 0 };
  private wasDrawn = false;
  private panningOffset = SKPoint.Empty;
  private childWasTapped = false;
  private hadDown = false;

  constructor() { super(); this.HorizontalOptions = "Fill"; this.AutoCache = true; }

  /** C# AutoCache: while it slides the drawer moves one picture of itself (Operations), at rest it uses the app's UseCache. */
  protected override AutoCacheType(): SkiaCacheType | undefined { return this.Views.length > 0 && this.MovesContent() ? "Operations" : undefined; }

  /** True when the drawer is open. Set it to open or close the drawer. */
  get IsOpen(): boolean { return this.isOpen; }
  set IsOpen(v: boolean) {
    if (this.isOpen === v) return;
    this.isOpen = v;
    this.IsOpenChanged?.(this, v);
    this.NotifyAccessibility();
    if (this.SnapPoints.length === 2) this.ScrollToOffset(v ? this.SnapPoints[0] : this.SnapPoints[1], SKPoint.Empty, this.Animated && this.wasDrawn);
  }
  /**
   * The drawer starts moving from open to closed (IsOpen = false, a swipe release, code): raised once the move is under
   * way, before it ends (C# internal ClosingStarted; SkiaShell takes a modal out of its stack here).
   */
  ClosingStarted?: (sender: SkiaDrawer) => void;

  // the state of the snap the drawer was last sent to; IsOpen catches up with it when the move ends (C# _headingOpen)
  private headingOpen = false;

  protected override ScrollToOffset(target: SKPoint, velocity: SKPoint, animate: boolean): boolean {
    const wasHeadingOpen = this.headingOpen;
    if (!super.ScrollToOffset(target, velocity, animate)) return false;
    const hidden = this.SnapPoints[1];
    this.headingOpen = this.SnapPoints.length < 2 || target.X !== hidden.X || target.Y !== hidden.Y;
    if (wasHeadingOpen && !this.headingOpen) this.ClosingStarted?.(this);
    return true;
  }

  Open(): void { this.IsOpen = true; }
  Close(): void { this.IsOpen = false; }

  /** True when the drawer comes from the left or the right. */
  get Horizontal(): boolean { return this.Direction === "FromLeft" || this.Direction === "FromRight"; }

  /** C# GetOffsetToHide: translation that hides everything but the header. */
  private OffsetToHide(): SKPoint {
    const w = this.DrawingRect.Width / this.RenderingScale, h = this.DrawingRect.Height / this.RenderingScale;
    const travelH = this.AmplitudeSize >= 0 ? this.AmplitudeSize : h - this.HeaderSize;
    const travelW = this.AmplitudeSize >= 0 ? this.AmplitudeSize : w - this.HeaderSize;
    switch (this.Direction) {
      case "FromLeft": return new SKPoint(-travelW, 0);
      case "FromRight": return new SKPoint(travelW, 0);
      case "FromTop": return new SKPoint(0, -travelH);
      default: return new SKPoint(0, travelH);
    }
  }

  protected override GetAutoVelocity(displacement: SKPoint): SKPoint {
    const v = 1500;
    return this.Horizontal ? new SKPoint(-v * Math.sign(displacement.X), 0) : new SKPoint(0, -v * Math.sign(displacement.Y));
  }

  /** C# ApplyOptions: SnapPoints = [open, hidden]; snap to the current IsOpen. */
  private ApplyOptions(): void {
    const hide = this.OffsetToHide();
    this.SnapPoints = [SKPoint.Empty, hide];
    this.ContentOffsetBounds = this.BoundsFromSnapPoints();
    this.CurrentSnap = new SKPoint(-1, -1);
    this.ScrollToOffset(this.isOpen ? this.SnapPoints[0] : this.SnapPoints[1], SKPoint.Empty, this.Animated && this.wasDrawn);
  }

  protected override OnLayoutChanged(): void {
    super.OnLayoutChanged();
    const w = this.DrawingRect.Width, h = this.DrawingRect.Height;
    if (w !== this.lastSize.W || h !== this.lastSize.H) { this.lastSize = { W: w, H: h }; this.ApplyOptions(); }
    this.wasDrawn = true;
  }

  override ApplyPosition(position: SKPoint): void {
    this.TranslationX = position.X;
    this.TranslationY = position.Y;
    super.ApplyPosition(position);
    this.RepaintComposition();
  }

  override UpdateReportedPosition(): void {
    if (this.InTransition) return;
    this.ReportFromSnap();
  }

  /** IsOpen from the anchor the drawer rests on / travels to. */
  private ReportFromSnap(): void {
    if (this.SnapPoints.length < 2) return;
    const hidden = this.SnapPoints[1];
    const open = !(Math.abs(hidden.X - this.CurrentSnap.X) <= 1 && Math.abs(hidden.Y - this.CurrentSnap.Y) <= 1);
    if (open !== this.isOpen) { this.isOpen = open; this.IsOpenChanged?.(this, open); this.NotifyAccessibility(); }
  }

  override CheckTransitionEnded(): boolean {
    const ended = super.CheckTransitionEnded();
    // the transition just ended: report the reached state first (a gesture-driven close has not been reported yet)
    if (ended && this.InTransition) { this.ReportFromSnap(); this.StateTransitionComplete?.(this, this.isOpen); }
    return ended;
  }

  // ---- gestures (port of C# SkiaDrawer.ProcessGestures, single pointer) ----
  override ProcessGestures(args: SkiaGesturesParameters, apply: GestureEventProcessingInfo): SkiaControl | null {
    const consumedDefault = this.BlockGesturesBelow ? this : null;
    const scale = this.RenderingScale;
    const e = args.Event;
    // touches outside its content are not ours, also when the drawer is larger than the panel it slides (C# hitContent:
    // CheckChildGestureHit(Content)); a press there closes it with AutoClose
    const point = new SKPoint(apply.MappedLocation.X + apply.ChildOffset.X, apply.MappedLocation.Y + apply.ChildOffset.Y);
    const hitContent = this.GetGestureListeners().some((c) => c.IsVisible && !c.InputTransparent && this.IsGestureForChild(c, point));
    if (!this.hadDown && args.Type !== "Up") {
      if (!hitContent) {
        if (this.AutoClose && this.isOpen && !this.InTransition && (args.Type === "Down" || args.Type === "Tapped")) this.IsOpen = false;
        return consumedDefault; // a drawer that blocks gestures below still does (C# OnSkiaGestureEvent)
      }
    }
    let passed = false;
    const passToChildren = () => { passed = true; return super.ProcessGestures(args, apply); };
    let consumed: SkiaControl | null = null;
    if (args.Type === "Up" || args.Type === "Tapped" || !this.IsUserPanning || !this.RespondsToGestures) {
      consumed = passToChildren();
      if (consumed === this) consumed = null;
      if (consumed && args.Type !== "Up") { if (args.Type === "Tapped") this.childWasTapped = true; return consumed; }
    }
    if (!this.RespondsToGestures) return consumed;
    const resetPan = () => {
      this.IsUserFocused = true; this.IsUserPanning = false; this.childWasTapped = false;
      this.StopSnapAnimators(); this.velocityAccumulator.Clear();
      this.panningOffset = new SKPoint(this.TranslationX, this.TranslationY);
    };
    switch (args.Type) {
      case "Tapped": case "LongPressing": consumed = this; break;
      case "Down": this.hadDown = true; resetPan(); break;
      case "Panning": {
        if (!this.hadDown) return consumedDefault;
        const horizontal = this.Horizontal;
        // dragging further open at the open edge: no rubber (C# lockBounce)
        const openEdge = this.SnapPoints[0], atOpen = openEdge && Math.abs(this.CurrentPosition.X - openEdge.X) <= 1 && Math.abs(this.CurrentPosition.Y - openEdge.Y) <= 1;
        const dx = e.Distance.Delta.X, dy = e.Distance.Delta.Y;
        const lockBounce = !!atOpen && ((this.Direction === "FromLeft" && dx > 0) || (this.Direction === "FromRight" && dx < 0) || (this.Direction === "FromBottom" && dy < 0) || (this.Direction === "FromTop" && dy > 0));
        if (!this.IsUserFocused) { resetPan(); this.panningOffset = new SKPoint(this.panningOffset.X - dx / scale, this.panningOffset.Y - dy / scale); }
        let x = this.panningOffset.X + dx / scale, y = this.panningOffset.Y + dy / scale;
        if (!this.IsUserPanning) {
          const tx = Math.abs(e.Distance.Total.X), ty = Math.abs(e.Distance.Total.Y);
          const mainHorizontal = tx > ty * 0.9, mainVertical = ty > tx * 0.9;
          if (this.IgnoreWrongDirection && ((horizontal && !mainHorizontal) || (!horizontal && !mainVertical))) break;
          if (horizontal ? tx < scale : ty < scale) break;
          this.IsUserPanning = true;
        }
        if (horizontal) { this.velocityAccumulator.CaptureVelocity(e.Distance.Velocity.X / scale, 0, args.ArrivedTimeNanos); y = 0; }
        else { this.velocityAccumulator.CaptureVelocity(0, e.Distance.Velocity.Y / scale, args.ArrivedTimeNanos); x = 0; }
        this.panningOffset = new SKPoint(x, y);
        const clamped = this.ClampOffset(x, y, this.Bounces && !lockBounce);
        if (!this.Bounces && lockBounce && Math.abs(clamped.X) <= 1 && Math.abs(clamped.Y) <= 1) { this.IsUserPanning = false; return null; } // let a parent scroll take it
        this.ApplyPosition(clamped);
        consumed = this;
        break;
      }
      case "Up": {
        this.hadDown = false;
        if (this.childWasTapped || !this.IsUserPanning) { this.FinishStoppedMove(); break; }
        const final = this.velocityAccumulator.CalculateFinalVelocity(3000);
        const v = this.Horizontal ? new SKPoint(final.X, 0) : new SKPoint(0, final.Y);
        this.CurrentSnap = this.CurrentPosition;
        this.ScrollToNearestAnchor(this.CurrentPosition, v);
        this.IsUserPanning = false; this.IsUserFocused = false;
        consumed = this;
        break;
      }
    }
    if (consumed || this.IsUserPanning) return consumed ?? (args.Type !== "Up" ? this : consumedDefault);
    if (!passed) return passToChildren();
    return consumedDefault;
  }

  /**
   * A Down stops a running move to a snap, so a pan can take the drawer from where it is. When the touch ends without a
   * pan, the drawer finishes that move to the snap it was sent to (IsOpen changed in code, or a released swipe), instead
   * of staying between its snaps (C# FinishStoppedMove).
   */
  private FinishStoppedMove(): void {
    const target = this.CurrentSnap, at = this.CurrentPosition;
    if (this.IsSnapAnimating || !this.SnapPoints.some((p) => p.X === target.X && p.Y === target.Y)
      || (Math.abs(at.X - target.X) <= 1 && Math.abs(at.Y - target.Y) <= 1)) return;
    this.CurrentSnap = at;
    this.ScrollToOffset(target, SKPoint.Empty, this.CanAnimate);
  }

  protected override DefaultAccessibilityLabel(): string | undefined { return this.isOpen ? "Drawer open" : "Drawer closed"; }
}
