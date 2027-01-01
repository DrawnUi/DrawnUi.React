import { type DrawingContext, SkiaControl } from "../core/SkiaControl";
import { Super } from "../core/Super";
import { type Color, type RelativePositionType, SKRect, ScaledSize, type ScrollOrientation, type SkiaCacheType, type SnapToChildrenType } from "../core/Types";
import { SkiaLayout } from "./SkiaLayout";
import { type IScrollBar, type ScrollBarVisibility, SkiaScrollBar } from "./SkiaScrollBar";
import type { IRefreshIndicator } from "./RefreshIndicator";
import { type GestureEventProcessingInfo, SKPoint, type SkiaGesturesParameters } from "../core/Gestures";
import {
  type DecelerationTimingParameters, RubberBandUtils, ScrollFlingAnimator, Spring, SpringWithVelocityAnimator, VelocityAccumulator,
} from "../core/ScrollAnimators";
import { Easing } from "../core/Easing";
import { SkiaImageManager } from "../core/SkiaImageManager";

/** DrawnUi ScaledPoint: same point in points and pixels. */
export interface ScaledPoint { Units: SKPoint; Pixels: SKPoint }

/**
 * Mirrors DrawnUi SkiaScroll (plain content, no header/footer/refresh/virtualization yet).
 * Offsets are in POINTS and <= 0 while inside bounds (content moves up/left as you scroll).
 * Physics ported 1:1: deceleration fling (rate = 1 - FrictionScrolled/100) cut at the content edge,
 * rubber-band overscroll while dragging, spring bounce back on release, wheel = WheelLineSize per notch (an event moves by its share of a notch).
 */
export class SkiaScroll extends SkiaControl {
  static WheelLineSize = 150;
  /**
   * Wheel events closer than this (ms) are one wheel gesture: they keep the scroll they started on, as browsers latch a
   * scroller (C# SkiaScroll.WheelGestureGapMs, drawnui-cross 6bo).
   */
  static WheelGestureGapMs = 300;
  static ThesholdSwipeOnUp = 20;
  static ScrollVelocityThreshold = 5;

  /** Direction the content scrolls: Vertical (default), Horizontal or Both. */
  Orientation: ScrollOrientation = "Vertical";
  /** Content springs back after it is pulled past an edge. Default: true. */
  Bounces = true;
  /** Damping of the spring back from an edge. Default: 0.55. */
  RubberDamping = 0.55;
  /** How far content follows a pull past an edge. Default: 0.55. */
  RubberEffect = 0.55;
  /** 0.1..1, lower = longer fling. */
  FrictionScrolled = 0.3;
  /** Multiplies the speed of a fling. Default: 1.33. */
  ChangeVelocityScrolled = 1.33;
  /** Multiplies the distance content moves with the finger. Default: 1. */
  ChangeDistancePanned = 1;
  /** Highest fling speed in points per second. Default: 3000. */
  MaxVelocity = 3000;
  /** Highest speed when content springs back from an edge. Default: 500. */
  MaxBounceVelocity = 500;
  /** Time in milliseconds of automatic scrolls, such as snapping. Default: 600. */
  AutoScrollingSpeedMs = 600;
  /** Time in milliseconds of an animated ScrollToIndex. Default: 400. */
  ScrollingSpeedMs = 400;
  /** Lets a drag across the scroll direction go to the parent. Default: false. */
  IgnoreWrongDirection = false;
  private respondsToGestures = true;
  /**
   * Set to false to stop dragging, the wheel and the keyboard. Code can still scroll, and the content keeps its own
   * taps. Screen readers hear it as disabled.
   */
  get RespondsToGestures(): boolean { return this.respondsToGestures; }
  set RespondsToGestures(v: boolean) { if (this.respondsToGestures !== v) { this.respondsToGestures = v; this.NotifyAccessibility(); } }
  protected override AcceptsInput(): boolean { return this.respondsToGestures; }

  // ---- header / footer (C# SkiaScroll.Header / Footer) ----
  private header?: SkiaControl;
  private footer?: SkiaControl;
  /** A view before the content along the scroll axis; `Tag="Header"` on a JSX child sets it. */
  get Header(): SkiaControl | undefined { return this.header; }
  set Header(v: SkiaControl | undefined) { if (this.header === v) return; if (this.header) { this.Superview?.ControlLeft(this.header, false); this.header.Parent = undefined; } this.header = v; if (v) { v.Parent = this; v.ZIndex = 1; } this.InvalidateMeasure(); }
  /** A view after the content along the scroll axis; `Tag="Footer"` on a JSX child sets it. */
  get Footer(): SkiaControl | undefined { return this.footer; }
  set Footer(v: SkiaControl | undefined) { if (this.footer === v) return; if (this.footer) { this.Superview?.ControlLeft(this.footer, false); this.footer.Parent = undefined; } this.footer = v; if (v) v.Parent = this; this.InvalidateMeasure(); }
  /** The header stays at the viewport start while the content scrolls under it (drawn over the content unless HeaderBehind). */
  HeaderSticky = false;
  /** The header is drawn behind the content (the content covers it as it scrolls, parallax covers). */
  HeaderBehind = false;
  /** 1 = the header scrolls with the content, 0.5 = at half speed (parallax), 0 = stays. */
  HeaderParallaxRatio = 1;
  /** Apply the parallax while overscrolling at the start too (false: the header follows the content there). */
  ParallaxOverscrollEnabled = true;
  /** Extra space in points between a HeaderBehind or HeaderSticky header and the content. */
  ContentOffset = 0;
  private headerSize: ScaledSize = ScaledSize.Default;
  private footerSize: ScaledSize = ScaledSize.Default;

  // ---- scroll bars (C# ScrollBar / ScrollBarHorizontal / ScrollBarsVisibility) ----
  private scrollBar?: IScrollBar & SkiaControl;
  private scrollBarHorizontal?: IScrollBar & SkiaControl;
  private scrollBarsVisibility: ScrollBarVisibility = "None";
  /** Creates default SkiaScrollBar overlays for the given axes (matched against Orientation). */
  get ScrollBarsVisibility(): ScrollBarVisibility { return this.scrollBarsVisibility; }
  set ScrollBarsVisibility(v: ScrollBarVisibility) { if (this.scrollBarsVisibility === v) return; this.scrollBarsVisibility = v; this.ApplyScrollBarsVisibility(); }
  /** Custom vertical bar (IScrollBar control); `Tag="ScrollBar"` on a JSX child sets it. */
  get ScrollBar(): (IScrollBar & SkiaControl) | undefined { return this.scrollBar; }
  set ScrollBar(v: (IScrollBar & SkiaControl) | undefined) { if (this.scrollBar === v) return; if (this.scrollBar) { this.scrollBar.Parent = undefined; this.scrollBar.Dispose(); } this.scrollBar = v; if (v) { v.Parent = this; this.ApplyScrollBarColors(v); } this.scrollBarLast = undefined; this.Repaint(); }
  /** Scroll bar shown for horizontal scrolling. */
  get ScrollBarHorizontal(): (IScrollBar & SkiaControl) | undefined { return this.scrollBarHorizontal; }
  set ScrollBarHorizontal(v: (IScrollBar & SkiaControl) | undefined) { if (this.scrollBarHorizontal === v) return; if (this.scrollBarHorizontal) { this.scrollBarHorizontal.Parent = undefined; this.scrollBarHorizontal.Dispose(); } this.scrollBarHorizontal = v; if (v) { v.Parent = this; this.ApplyScrollBarColors(v); } this.scrollBarHLast = undefined; this.Repaint(); }
  private scrollBarThumbColor?: Color;
  private scrollBarTrackColor?: Color;
  /** Color of the default scroll bar's thumb; ScrollBarTrackColor colors its track. */
  get ScrollBarThumbColor(): Color | undefined { return this.scrollBarThumbColor; }
  set ScrollBarThumbColor(v: Color | undefined) { this.scrollBarThumbColor = v; if (this.scrollBar) this.ApplyScrollBarColors(this.scrollBar); if (this.scrollBarHorizontal) this.ApplyScrollBarColors(this.scrollBarHorizontal); }
  /** Color of the default scroll bar's track. */
  get ScrollBarTrackColor(): Color | undefined { return this.scrollBarTrackColor; }
  set ScrollBarTrackColor(v: Color | undefined) { this.scrollBarTrackColor = v; if (this.scrollBar) this.ApplyScrollBarColors(this.scrollBar); if (this.scrollBarHorizontal) this.ApplyScrollBarColors(this.scrollBarHorizontal); }
  private scrollBarLast?: string;
  private scrollBarHLast?: string;
  private ApplyScrollBarColors(bar: SkiaControl): void {
    if (!(bar instanceof SkiaScrollBar)) return;
    if (this.scrollBarThumbColor) bar.ThumbColor = this.scrollBarThumbColor;
    if (this.scrollBarTrackColor) bar.TrackColor = this.scrollBarTrackColor;
  }
  /** C# ApplyScrollBarsVisibility: a default bar per wanted axis, none otherwise. */
  protected ApplyScrollBarsVisibility(): void {
    const wantV = this.scrollBarsVisibility === "Vertical" || this.scrollBarsVisibility === "Both";
    const wantH = this.scrollBarsVisibility === "Horizontal" || this.scrollBarsVisibility === "Both";
    if (wantV && !this.scrollBar) this.ScrollBar = new SkiaScrollBar();
    else if (!wantV && this.scrollBar instanceof SkiaScrollBar) this.ScrollBar = undefined;
    if (wantH && !this.scrollBarHorizontal) this.ScrollBarHorizontal = new SkiaScrollBar();
    else if (!wantH && this.scrollBarHorizontal instanceof SkiaScrollBar) this.ScrollBarHorizontal = undefined;
  }
  /** C# UpdateScrollBarIndicator: pushes progress / thumb ratio / overscroll / scrolling state when any changed. */
  protected UpdateScrollBarIndicator(): void {
    const isScrolling = this.IsScrolling || this.IsUserPanning || !!this.draggedScrollBar;
    const scale = this.RenderingScale;
    const viewportH = this.DrawingRect.Height / scale, viewportW = this.DrawingRect.Width / scale;
    const extentH = this.ContentSize.Units.Height + this.HeaderExtentPts + this.FooterExtentPts, extentW = this.ContentSize.Units.Width + this.HeaderExtentPts + this.FooterExtentPts;
    if (this.scrollBar && this.Orientation !== "Horizontal") {
      const min = this.ContentOffsetBounds.Top;
      const progress = min !== 0 ? this.offsetY / min : 0;
      const ratio = extentH > 0 ? viewportH / extentH : 1;
      const key = `${progress.toFixed(4)}|${ratio.toFixed(4)}|${this.OverscrollDistance.Y.toFixed(1)}|${isScrolling}`;
      if (key !== this.scrollBarLast) { this.scrollBarLast = key; this.scrollBar.SetScrollProgress("Vertical", progress, ratio, this.OverscrollDistance.Y, isScrolling); }
    }
    if (this.scrollBarHorizontal && this.Orientation !== "Vertical") {
      const min = this.ContentOffsetBounds.Left;
      const progress = min !== 0 ? this.offsetX / min : 0;
      const ratio = extentW > 0 ? viewportW / extentW : 1;
      const key = `${progress.toFixed(4)}|${ratio.toFixed(4)}|${this.OverscrollDistance.X.toFixed(1)}|${isScrolling}`;
      if (key !== this.scrollBarHLast) { this.scrollBarHLast = key; this.scrollBarHorizontal.SetScrollProgress("Horizontal", progress, ratio, this.OverscrollDistance.X, isScrolling); }
    }
  }

  // ---- pull to refresh (C# RefreshEnabled / RefreshIndicator / RefreshCommand) ----
  RefreshEnabled = false;
  /** Called when the user pulls down far enough to refresh. Set IsRefreshing to false when your data is loaded. */
  RefreshCommand?: (sender: SkiaScroll) => void;
  /** Pull distance (points) that triggers the refresh. */
  RefreshDistanceLimit = 150;
  /** Distance (points) where the indicator stops moving and stays while refreshing. */
  RefreshShowDistance = 50;
  private refreshIndicator?: IRefreshIndicator & SkiaControl;
  /** The pull-to-refresh view (IRefreshIndicator control); `Tag="RefreshIndicator"` on a JSX child sets it. */
  get RefreshIndicator(): (IRefreshIndicator & SkiaControl) | undefined { return this.refreshIndicator; }
  set RefreshIndicator(v: (IRefreshIndicator & SkiaControl) | undefined) { if (this.refreshIndicator === v) return; if (this.refreshIndicator) { this.Superview?.ControlLeft(this.refreshIndicator, false); this.refreshIndicator.Parent = undefined; } this.refreshIndicator = v; if (v) v.Parent = this; this.InvalidateMeasure(); }
  private isRefreshing = false;
  private wasRefreshing = false;
  private scrollLocked = false;
  /** True while the refresh indicator shows. Set it to false when your data is loaded. */
  get IsRefreshing(): boolean { return this.isRefreshing; }
  set IsRefreshing(v: boolean) { if (this.isRefreshing === v) return; this.SetIsRefreshing(v, false); }
  private get UsingRefreshDistanceLimit(): number { return Math.max(this.RefreshDistanceLimit, this.RefreshShowDistance); }
  /** C# SetIsRefreshing: true locks the scroll at RefreshShowDistance and runs RefreshCommand; false hides the indicator. */
  SetIsRefreshing(state: boolean, initial: boolean): void {
    this.isRefreshing = state;
    if (state) {
      this.wasRefreshing = true; this.scrollLocked = true;
      this.ShowRefreshIndicatorForced();
      this.RefreshCommand?.(this);
    } else {
      this.scrollLocked = false;
      if (initial || (this.offsetX === 0 && this.offsetY === 0)) this.HideRefreshIndicator();
      else { this.wasRefreshing = false; this.ScrollTo(this.Orientation === "Horizontal" ? 0 : this.offsetX, this.Orientation === "Horizontal" ? this.offsetY : 0, this.AutoScrollingSpeedMs / 1000, false); }
    }
    this.Repaint();
  }
  protected HideRefreshIndicator(): void {
    this.refreshIndicator?.SetDragRatio(0, 0, this.RefreshShowDistance, this.RefreshDistanceLimit);
    this.scrollLocked = false; this.wasRefreshing = false;
  }
  /** C# ShowRefreshIndicatorForced: parks the offset at RefreshShowDistance and shows the indicator fully. */
  protected ShowRefreshIndicatorForced(): void {
    const ind = this.refreshIndicator;
    if (!ind) return;
    ind.IsVisible = true;
    if (this.Orientation === "Horizontal") { if (this.offsetX < this.RefreshShowDistance) this.ViewportOffsetX = this.RefreshShowDistance; ind.SetDragRatio(1, this.offsetX, this.RefreshShowDistance, this.RefreshDistanceLimit); }
    else { if (this.offsetY < this.RefreshShowDistance) this.ViewportOffsetY = this.RefreshShowDistance; ind.SetDragRatio(1, this.offsetY, this.RefreshShowDistance, this.RefreshDistanceLimit); }
  }
  /** C# CheckNeedRefresh + ApplyScrollPositionToRefreshViewUnsafe: called from every scroll change. */
  protected CheckNeedRefresh(): void {
    const ind = this.refreshIndicator;
    if (this.isRefreshing) { if (ind && !ind.IsVisible) this.ShowRefreshIndicatorForced(); return; }
    if (!this.RefreshEnabled || !ind) return;
    const horizontal = this.Orientation === "Horizontal";
    const over = horizontal ? this.OverscrollDistance.X : this.OverscrollDistance.Y;
    const offset = horizontal ? this.offsetX : this.offsetY;
    if (over > 0) {
      const ratio = over / this.RefreshShowDistance;
      ind.SetDragRatio(ratio, offset, this.RefreshShowDistance, this.RefreshDistanceLimit);
      const canRefresh = offset > this.UsingRefreshDistanceLimit;
      if (this.IsUserPanning && canRefresh && !this.isRefreshing && this.RefreshCommand && !this.wasRefreshing && !this.scrollLocked) this.IsRefreshing = true;
    } else if (ind.IsVisible && !this.wasRefreshing) this.HideRefreshIndicator();
    else if (over <= 0 && this.wasRefreshing && !this.isRefreshing) { this.wasRefreshing = false; this.HideRefreshIndicator(); }
  }

  // ---- snapping / index tracking (C# SnapToChildren / TrackIndexPosition) ----
  /** Snap to the child at the tracked position after scrolling stops: Center = centered in the viewport, Side = aligned to the viewport start (or end when TrackIndexPosition is End). */
  SnapToChildren: SnapToChildrenType = "Disabled";
  /** The viewport position whose child index is reported as CurrentIndex (None = off). */
  TrackIndexPosition: RelativePositionType = "None";
  /** Moves the point where CurrentIndex is read, in points. Default: 8. */
  TrackIndexPositionOffset = 8;
  /** Index of the content child at the tracked position, -1 when none. */
  CurrentIndex = -1;
  /** Called with the new CurrentIndex. */
  CurrentIndexChanged?: (sender: SkiaScroll, index: number) => void;
  private isSnapping = false;
  private snapped = false;
  /** The content child covering the tracked viewport point (C# CurrentIndexHit): index, its rect and the point, canvas px. */
  protected GetIndexHit(position: RelativePositionType): { Index: number; Area: SKRect; Point: SKPoint } | undefined {
    const layout = this.content instanceof SkiaLayout ? this.content : undefined;
    if (!layout || position === "None") return undefined;
    const r = this.DrawingRect, scale = this.RenderingScale, off = this.TrackIndexPositionOffset * scale;
    const horizontal = this.Orientation === "Horizontal";
    const along = position === "Start" ? off : position === "End" ? (horizontal ? r.Width : r.Height) - off : (horizontal ? r.Width : r.Height) / 2;
    const point = horizontal ? new SKPoint(r.Left + along, r.Top + r.Height / 2) : new SKPoint(r.Left + r.Width / 2, r.Top + along);
    const views = layout.Views;
    for (let i = 0; i < views.length; i++) {
      const v = views[i], a = v.DrawingRect;
      if (!v.IsVisible || a.Width <= 0 || a.Height <= 0) continue;
      const inside = horizontal ? point.X >= a.Left && point.X < a.Right : point.Y >= a.Top && point.Y < a.Bottom;
      if (inside) return { Index: v.ContextIndex >= 0 ? v.ContextIndex : i, Area: a, Point: point };
    }
    return undefined;
  }
  private TrackIndex(): void {
    if (this.TrackIndexPosition === "None") return;
    const hit = this.GetIndexHit(this.TrackIndexPosition);
    const index = hit ? hit.Index : -1;
    if (index !== this.CurrentIndex) { this.CurrentIndex = index; this.CurrentIndexChanged?.(this, index); }
  }
  /** C# CheckNeedToSnap: after the fling stopped, not panning, no bounce, no ordered scroll. */
  protected CheckNeedToSnap(): boolean {
    return !(this.isSnapping || this.snapped || this.IsUserFocused || this.SnapToChildren === "Disabled" || this.bounceX.IsRunning || this.bounceY.IsRunning || this.animatorFlingX.IsRunning || this.animatorFlingY.IsRunning);
  }
  /** C# Snap: scroll so the tracked child is centered / aligned to the side. */
  Snap(maxTimeSecs: number): void {
    if (this.isSnapping) return;
    this.isSnapping = true;
    try {
      const position = this.SnapToChildren === "Center" ? "Center" : this.TrackIndexPosition === "End" ? "End" : "Start";
      const hit = this.GetIndexHit(position);
      if (!hit) return;
      const horizontal = this.Orientation === "Horizontal", scale = this.RenderingScale, r = this.DrawingRect, content = this.content!;
      // geometry from the last paint (child and content rects are consistent there): where the child's anchor sits from the content start
      const contentStart = horizontal ? content.DrawingRect.Left : content.DrawingRect.Top;
      const anchor = this.SnapToChildren === "Center" ? (horizontal ? hit.Area.Left + hit.Area.Width / 2 : hit.Area.Top + hit.Area.Height / 2) : position === "End" ? (horizontal ? hit.Area.Right : hit.Area.Bottom) : (horizontal ? hit.Area.Left : hit.Area.Top);
      const relPts = (anchor - contentStart) / scale;
      const pointPts = ((horizontal ? hit.Point.X - r.Left : hit.Point.Y - r.Top)) / scale;
      const target = pointPts - this.HeaderExtentPts - relPts; // content start + header + rel must land on the tracked point
      const current = horizontal ? this.offsetX : this.offsetY;
      if (Math.abs(target - current) * scale <= scale * 2) return;
      this.snapped = true;
      this.StopAnimators();
      this.ScrollTo(horizontal ? target : this.offsetX, horizontal ? this.offsetY : target, maxTimeSecs, true);
    } finally { this.isSnapping = false; }
  }

  private get HeaderExtentPts(): number {
    if (!this.header) return 0;
    const size = this.Orientation === "Horizontal" ? this.headerSize.Units.Width : this.headerSize.Units.Height;
    return size + (this.HeaderBehind || this.HeaderSticky ? this.ContentOffset : 0);
  }
  private get FooterExtentPts(): number { return this.footer ? (this.Orientation === "Horizontal" ? this.footerSize.Units.Width : this.footerSize.Units.Height) : 0; }

  /** Offset changed (drag, fling, bounce, ScrollTo). */
  Scrolled?: (sender: SkiaScroll, e: ScaledPoint) => void;

  // ---- LoadMore (DrawnUi SkiaScroll.LoadMoreCommand / LoadMoreTopCommand, callbacks instead of ICommand) ----
  /** Called when scrolling within LoadMoreOffset points of the end (bottom / right), or when the content underfills the viewport; a fling counts from where it will stop. */
  LoadMoreCommand?: (sender: SkiaScroll) => void;
  /** Called when scrolling within LoadMoreTopOffset points of the start (top / left). */
  LoadMoreTopCommand?: (sender: SkiaScroll) => void;
  /** Distance in points from the end at which LoadMoreCommand is called. */
  LoadMoreOffset = 0;
  /** Distance in points from the start at which LoadMoreTopCommand is called. */
  LoadMoreTopOffset = 0;
  /**
   * Milliseconds a page takes to arrive after LoadMoreCommand asked for it; 0 = measured from the pages this scroll got.
   * During a fling the command fires when a fling as fast as this one would reach the end zone from where this one stops
   * within that time.
   */
  LoadMoreLatencyMs = 0;
  private loadMoreBottomAt = NaN;   // content extent (points) when the bottom command last fired; NaN = armed
  private loadMoreBottomTime = 0;
  /** Milliseconds the last page took from the call to the content changing (0 = none yet). */
  private loadMoreTripMs = 0;
  /** Top fires only after the user has actually left the top edge and comes back (a fresh list at offset 0 is not a "reached the top"). */
  private loadMoreTopArmed = false;

  /** C# CheckNeedToLoadMore: fires once per content extent near an edge; re-arms when the content grows or the user moves away (>offset+100pt, >2 s). */
  private CheckLoadMore(): void {
    if (this.indexOrder) return; // an open ScrollToIndex has the viewport on its way: the edges are looked at after it
    const vertical = this.Orientation !== "Horizontal";
    const offset = vertical ? this.offsetY : this.offsetX;
    const min = vertical ? this.ContentOffsetBounds.Top : this.ContentOffsetBounds.Left; // most negative offset
    const extent = vertical ? this.ContentSize.Units.Height : this.ContentSize.Units.Width;
    const now = performance.now();
    if (this.LoadMoreCommand) {
      const underfills = min >= 0; // nothing to scroll: keep paging until the viewport is filled
      // A fling toward the end is judged where it will stop, plus how far a fling as fast goes while a page is on its way
      // (DrawnUi.Rust 440aa27, a8a795f): the next page is asked for early enough to be there when the viewport gets to the end.
      const fling = vertical ? this.animatorFlingY : this.animatorFlingX;
      const p = this.flinging && fling.IsRunning ? fling.Parameters : undefined;
      const stop = p ? p.ValueAt(fling.Speed) : offset;
      let reach = offset;
      if (p && stop < offset) {
        const latency = this.LoadMoreLatencyMs > 0 ? this.LoadMoreLatencyMs : this.loadMoreTripMs;
        reach = stop - (latency > 0 ? Math.abs(p.ValueAt(latency / 1000) - p.ValueAt(0)) : 0);
      }
      if (!isNaN(this.loadMoreBottomAt) && this.loadMoreBottomAt !== extent) {
        this.loadMoreTripMs = now - this.loadMoreBottomTime; // ponytail: the last trip only; smooth it if pages vary a lot
        this.loadMoreBottomAt = NaN;
      }
      else if (!isNaN(this.loadMoreBottomAt) && !underfills && reach - min > this.LoadMoreOffset + 100 && now - this.loadMoreBottomTime > 2000) this.loadMoreBottomAt = NaN;
      if (isNaN(this.loadMoreBottomAt) && (underfills || reach <= min + this.LoadMoreOffset)) {
        this.loadMoreBottomAt = extent; this.loadMoreBottomTime = now;
        this.LoadMoreCommand(this);
      }
    }
    if (this.LoadMoreTopCommand) {
      if (-offset > this.LoadMoreTopOffset + 100) this.loadMoreTopArmed = true;
      else if (this.loadMoreTopArmed && min < 0 && offset >= -this.LoadMoreTopOffset) {
        this.loadMoreTopArmed = false;
        this.LoadMoreTopCommand(this);
      }
    }
  }

  /** True while the user drags the content. */
  IsUserPanning = false;
  /** This press moved the content (set when panning starts, cleared on Down; C# _pannedThisPress). */
  private pannedThisPress = false;
  /** This press landed on a list still flinging: it stops it and taps nothing, as native lists (C# _stoppedFlingThisPress). */
  private stoppedFlingThisPress = false;
  /** True while a finger or the mouse is down on the scroll. */
  IsUserFocused = false;
  /** True while the content moves, by the user or by an animation. */
  IsScrolling = false;
  /** Size of the content. */
  ContentSize: ScaledSize = ScaledSize.Default;
  /** Points: Left/Top = most negative allowed offset, Right/Bottom = 0. */
  ContentOffsetBounds: SKRect = SKRect.Empty;
  /** How far the content is pulled past its edges, in points. */
  OverscrollDistance = SKPoint.Empty;
  /** True while the content is pulled past an edge. */
  get OverScrolled(): boolean { return this.OverscrollDistance.X !== 0 || this.OverscrollDistance.Y !== 0; }

  private content?: SkiaControl;
  /** The control that scrolls. */
  get Content(): SkiaControl | undefined { return this.content; }
  set Content(value: SkiaControl | undefined) {
    if (this.content === value) return;
    if (this.content) { this.Superview?.ControlLeft(this.content, false); this.content.Parent = undefined; if (this.content instanceof SkiaLayout) this.content.ItemsInsertedAtStart = undefined; }
    this.content = value;
    if (value) {
      value.Parent = this;
      // items prepended (chat history): move the offset by the inserted extent so the visible rows stay put
      if (value instanceof SkiaLayout) value.ItemsInsertedAtStart = (_, px) => {
        const d = px / this.RenderingScale;
        if (this.Orientation === "Horizontal") this.offsetX -= d; else this.offsetY -= d;
      };
    }
    this.InvalidateMeasure();
  }

  // ---- offsets (points) ----
  private offsetX = 0;
  private offsetY = 0;
  /** Horizontal scroll position in points. */
  get ViewportOffsetX(): number { return this.offsetX; }
  set ViewportOffsetX(value: number) { if (this.offsetX !== value) { this.offsetX = value; this.OnScrolled(); this.OffsetJumped(); } }
  /** Vertical scroll position in points. */
  get ViewportOffsetY(): number { return this.offsetY; }
  set ViewportOffsetY(value: number) { if (this.offsetY !== value) { this.offsetY = value; this.OnScrolled(); this.OffsetJumped(); } }
  /** An offset set without a glide or a pan (a jump, a touchpad step): the controls under a still mouse changed. */
  private OffsetJumped(): void { if (!this.MovesContent()) this.Superview?.Hover?.RequestCheck(); }
  /** Hover waits while the content glides, flings, bounces or follows a pan (C# IsScrolling). */
  override MovesContent(): boolean { return this.IsScrolling || this.IsUserPanning || !!this.draggedScrollBar; }
  /**
   * C# AutoCache: at rest the scroll keeps what the viewport shows as one picture (Operations), while it moves it draws
   * with the app's own UseCache. ScrollBy and other code-driven moves count as moving.
   */
  protected override AutoCacheType(): SkiaCacheType | undefined { return this.content && !this.MovesContent() ? "Operations" : undefined; }

  private readonly animatorFlingX = new ScrollFlingAnimator(this);
  private readonly animatorFlingY = new ScrollFlingAnimator(this);
  private readonly bounceX = new SpringWithVelocityAnimator(this);
  private readonly bounceY = new SpringWithVelocityAnimator(this);

  protected override OnDisposing(): void {
    this.animatorFlingX.Stop(); this.animatorFlingY.Stop(); this.bounceX.Stop(); this.bounceY.Stop();
    clearTimeout(this.wheelHoldTimer);
    if (this.holdingImages) { this.holdingImages = false; SkiaImageManager.Instance.ReleaseLoading(this); } // a scroll that goes holds nothing
  }
  protected override DisposeChildren(): void {
    this.content?.Dispose(); this.content = undefined;
    this.header?.Dispose(); this.header = undefined;
    this.footer?.Dispose(); this.footer = undefined;
    this.refreshIndicator?.Dispose(); this.refreshIndicator = undefined;
    this.scrollBar?.Dispose(); this.scrollBar = undefined;
    this.scrollBarHorizontal?.Dispose(); this.scrollBarHorizontal = undefined;
  }
  private readonly velocity = new VelocityAccumulator();
  private panningCurrentOffsetPts = SKPoint.Empty;
  private panningLastDelta = SKPoint.Empty;
  private hadDown = false;
  private childWasPanning = false;
  private velocityX = 0;
  private velocityY = 0;
  private static readonly MinVelocity = 1.5;
  /** Set when a fling was cut to stop at the edge: the edge offset it lands on (DrawnUi _axis / _changeSpeed). */
  private flingEdgeX: number | null = null;
  private flingEdgeY: number | null = null;

  /**
   * Scroll speed in points per second above which new pictures wait to load. They load once scrolling slows down. A
   * finger drag never holds them back. 0 = off, default: 2500.
   */
  VelocityImageLoaderLock = 2500;
  /** The fling animators run a fling from a release (not a ScrollTo or a wheel glide). */
  private flinging = false;
  /** Until when the wheel moved fast (ms, performance.now), and when it last moved. */
  private wheelFastUntil = 0;
  private wheelLastAt = 0;
  private wheelHoldTimer = 0;
  private holdingImages = false;
  /** Holds or lets go of new picture loads from how fast the content moves now. */
  private UpdateImageHold(): void {
    const limit = this.VelocityImageLoaderLock;
    const fast = limit > 0 && !this.IsDisposed && (
      (this.flinging && ((this.animatorFlingX.IsRunning && Math.abs(this.animatorFlingX.CurrentVelocity) > limit) || (this.animatorFlingY.IsRunning && Math.abs(this.animatorFlingY.CurrentVelocity) > limit)))
      || performance.now() < this.wheelFastUntil);
    if (fast === this.holdingImages) return;
    this.holdingImages = fast;
    if (fast) SkiaImageManager.Instance.HoldLoading(this); else SkiaImageManager.Instance.ReleaseLoading(this);
  }
  /** A wheel move of `distance` points (clamped to the content): its speed, from the move before when it came within 250 ms. */
  private NoteWheelMove(distance: number): void {
    const now = performance.now(), since = now - this.wheelLastAt;
    this.wheelLastAt = now;
    if (since > SkiaScroll.WheelSpeedWindowMs || since <= 0 || this.VelocityImageLoaderLock <= 0) return; // one move alone gives no speed
    if (Math.abs(distance) / (since / 1000) <= this.VelocityImageLoaderLock) return;
    this.wheelFastUntil = now + SkiaScroll.WheelSpeedWindowMs; // the next move may still come
    this.UpdateImageHold();
    clearTimeout(this.wheelHoldTimer);
    this.wheelHoldTimer = setTimeout(() => this.UpdateImageHold(), SkiaScroll.WheelSpeedWindowMs + 1) as unknown as number;
  }
  /** How long a wheel move counts toward the next one's speed, and holds pictures after the last fast one (ms). */
  static WheelSpeedWindowMs = 250;

  constructor() {
    super();
    this.AutoCache = true;
    this.animatorFlingX.OnUpdated = (v) => { this.ViewportOffsetX = this.ClampOffset(v, 0, this.ContentOffsetBounds).X; this.UpdateImageHold(); };
    this.animatorFlingY.OnUpdated = (v) => { this.ViewportOffsetY = this.ClampOffset(0, v, this.ContentOffsetBounds).Y; this.UpdateImageHold(); };
    this.bounceX.OnUpdated = (v) => { this.ViewportOffsetX = v; };
    this.bounceY.OnUpdated = (v) => { this.ViewportOffsetY = v; };
    for (const a of [this.animatorFlingX, this.animatorFlingY, this.bounceX, this.bounceY]) {
      a.OnStart = () => { this.IsScrolling = true; };
      a.OnStop = () => {
        this.IsScrolling = this.animatorFlingX.IsRunning || this.animatorFlingY.IsRunning || this.bounceX.IsRunning || this.bounceY.IsRunning;
        this.UpdateImageHold();
        if (!this.IsScrolling) { this.Repaint(); queueMicrotask(() => { if (this.CheckNeedToSnap()) this.Snap(this.AutoScrollingSpeedMs / 1000); }); }
      };
    }
    // DrawnUi OnScrollerStopped: a fling that was cut at the edge hands its remaining velocity to the bounce.
    const flingStop = this.animatorFlingY.OnStop!;
    this.animatorFlingY.OnStop = () => { this.LandScrollTo(this.animatorFlingY, false); flingStop(); if (this.animatorFlingY.WasStarted) this.BounceIfNeeded(this.animatorFlingY, false); };
    const flingStopX = this.animatorFlingX.OnStop!;
    this.animatorFlingX.OnStop = () => { this.LandScrollTo(this.animatorFlingX, true); flingStopX(); if (this.animatorFlingX.WasStarted) this.BounceIfNeeded(this.animatorFlingX, true); };
  }

  /** DrawnUi BounceIfNeeded: after an edge-cut fling finishes, bounce with the velocity it still had. */
  private BounceIfNeeded(animator: ScrollFlingAnimator, horizontal: boolean): void {
    const edge = horizontal ? this.flingEdgeX : this.flingEdgeY;
    if (!this.Bounces || edge === null || !animator.SelfFinished || !animator.Parameters) return;
    if (horizontal) this.flingEdgeX = null; else this.flingEdgeY = null;
    const remaining = animator.Parameters.VelocityAt(animator.Speed);
    const velocity = Math.sign(remaining) * Math.min(Math.abs(remaining), this.MaxBounceVelocity);
    if (Math.abs(velocity) <= SkiaScroll.ThesholdSwipeOnUp * this.RenderingScale) return;
    if (horizontal) this.Bounce(this.bounceX, this.animatorFlingX, this.offsetX, edge, velocity);
    else this.Bounce(this.bounceY, this.animatorFlingY, this.offsetY, edge, velocity);
  }

  // ---- tree: one Content, plus tagged extras (JSX children with Tag Header / Footer / RefreshIndicator / ScrollBar / ScrollBarHorizontal) ----
  override AddSubView(control: SkiaControl): void {
    switch (control.Tag) {
      case "Header": this.Header = control; return;
      case "Footer": this.Footer = control; return;
      case "RefreshIndicator": this.RefreshIndicator = control as IRefreshIndicator & SkiaControl; return;
      case "ScrollBar": this.ScrollBar = control as IScrollBar & SkiaControl; return;
      case "ScrollBarHorizontal": this.ScrollBarHorizontal = control as IScrollBar & SkiaControl; return;
    }
    this.Content = control;
  }
  override InsertSubView(_index: number, control: SkiaControl): void { this.AddSubView(control); }
  override RemoveSubView(control: SkiaControl): void {
    this.Superview?.Hover?.RequestCheck();
    if (this.content === control) this.Content = undefined;
    else if (this.header === control) this.Header = undefined;
    else if (this.footer === control) this.Footer = undefined;
    else if (this.refreshIndicator === control) this.RefreshIndicator = undefined;
    else if (this.scrollBar === control) this.scrollBar = undefined;
    else if (this.scrollBarHorizontal === control) this.scrollBarHorizontal = undefined;
  }
  /** Draw order: behind header, content, flow / sticky header, footer (the base walks it top-most first for gestures). */
  protected override GetGestureListeners(): readonly SkiaControl[] {
    const list: SkiaControl[] = [];
    if (this.header && this.HeaderBehind) list.push(this.header);
    if (this.content) list.push(this.content);
    if (this.header && !this.HeaderBehind) list.push(this.header);
    if (this.footer) list.push(this.footer);
    return list;
  }

  // ---- measure / arrange ----

  /** Content gets an infinite constraint along the scroll axis; the scroll itself takes the box it is given. */
  protected override MeasureAbsolute(widthConstraint: number, heightConstraint: number, scale: number): ScaledSize {
    const c = this.content;
    if (c && c.IsVisible) {
      const w = this.Orientation === "Horizontal" || this.Orientation === "Both" ? Infinity : widthConstraint;
      const h = this.Orientation === "Vertical" || this.Orientation === "Both" ? Infinity : heightConstraint;
      this.ContentSize = c.Measure(w, h, scale);
    } else this.ContentSize = ScaledSize.Default;
    // C#: header / footer measured with the scroll's constraints (they span the viewport across the axis)
    this.headerSize = this.header && this.header.IsVisible ? this.header.Measure(widthConstraint, heightConstraint, scale) : ScaledSize.Default;
    this.footerSize = this.footer && this.footer.IsVisible ? this.footer.Measure(widthConstraint, heightConstraint, scale) : ScaledSize.Default;
    if (this.refreshIndicator) this.refreshIndicator.Measure(widthConstraint, heightConstraint, scale);
    // C# SetMeasuredAdaptToContentSize: the scroll's own size is its content's, up to the space it is given; a side with
    // a request or Fill takes its box in Measure (NeedAutoWidth / NeedAutoHeight)
    const extra = (this.HeaderExtentPts + this.FooterExtentPts) * scale;
    const cw = this.ContentSize.Pixels.Width + (this.Orientation === "Horizontal" ? extra : 0);
    const ch = this.ContentSize.Pixels.Height + (this.Orientation !== "Horizontal" ? extra : 0);
    return ScaledSize.FromPixels(Math.min(cw, widthConstraint), Math.min(ch, heightConstraint), scale);
  }

  protected override OnLayoutChanged(): void {
    const scale = this.RenderingScale;
    const viewportW = this.DrawingRect.Width / scale, viewportH = this.DrawingRect.Height / scale;
    const extra = this.HeaderExtentPts + this.FooterExtentPts;
    const width = Math.max(0, this.ContentSize.Units.Width + (this.Orientation === "Horizontal" ? extra : 0) - viewportW);
    // with the keyboard up (AdaptToKeyboardAuto), its cover of the viewport is room at the content end
    const height = Math.max(0, this.ContentSize.Units.Height + (this.Orientation !== "Horizontal" ? extra + this.keyboardInset : 0) - viewportH);
    this.ContentOffsetBounds = new SKRect(-width, -height, 0, 0);
    // C# InitializeViewport: pull an offset the new bounds no longer contain back inside them, here where
    // the bounds change. Shrinking content (fewer items) otherwise leaves the viewport parked past its end
    // with nothing on screen. Skipped under a live pan, a fling / bounce or pull-to-refresh, where being
    // past the edge is intentional (rubber band, refresh indicator).
    if (!this.IsUserPanning && !this.IsScrolling && !this.isRefreshing) {
      const c = this.ClampOffset(this.offsetX, this.offsetY, this.ContentOffsetBounds, true);
      this.ViewportOffsetX = c.X;
      this.ViewportOffsetY = c.Y;
    }
    this.ArrangeContent();
    this.CheckLoadMore();
  }

  // ---- the on-screen keyboard (C# SkiaScroll ScrollViewKeyboardAwareBehavior, drawnui-cross 6cj) ----
  /**
   * When true, the canvas keeps the focused text field of this scroll above the on-screen keyboard by itself (it sets
   * AdaptToKeyboardFor and AdaptToKeyboardSize), and while the keyboard is up the part of the viewport it covers is room at
   * the content end, so the last fields rise above it too. Off by default: an app that wires those two itself keeps doing so.
   */
  AdaptToKeyboardAuto = false;
  /** Points kept between the bottom of AdaptToKeyboardFor and the keyboard's top (8 by default). */
  AdaptToKeyboardGap = 8;
  private adaptFor?: SkiaControl;
  private adaptSize = 0;
  private keyboardInset = 0;
  private adaptPending = false;
  /** The field to keep above the keyboard (set by the app, or by the canvas with AdaptToKeyboardAuto). */
  get AdaptToKeyboardFor(): SkiaControl | undefined { return this.adaptFor; }
  set AdaptToKeyboardFor(v: SkiaControl | undefined) { if (this.adaptFor !== v) { this.adaptFor = v; this.AdaptToKeyboard(); } }
  /** Points of the canvas, from its bottom, the keyboard covers (0 = no keyboard). */
  get AdaptToKeyboardSize(): number { return this.adaptSize; }
  set AdaptToKeyboardSize(v: number) { if (this.adaptSize !== v) { this.adaptSize = v; this.AdaptToKeyboard(); } }

  /**
   * After the keyboard or the focused field changed: scrolls so the field shows above the keyboard. A field already
   * visible, or the keyboard closing, leaves the page where it is (the keyboard closing settles a page scrolled into the
   * keyboard's room at the content end). One adaptation for the field and the size set together.
   */
  AdaptToKeyboard(): void {
    if (this.adaptPending) return;
    this.adaptPending = true;
    setTimeout(() => {
      this.adaptPending = false;
      if (this.IsDisposed) return;
      this.UpdateKeyboardInset();
      const to = this.CalculateNeededScrollForKeyboard();
      if (!Number.isNaN(to)) { this.ViewportOffsetY = to; this.Repaint(); }
    }, 150);
  }

  /** The keyboard's top in canvas points, from AdaptToKeyboardSize; NaN without one. */
  private KeyboardTopPts(): number {
    const canvas = this.Superview;
    if (!canvas || this.adaptSize <= 0) return Number.NaN;
    return canvas.Element.height / (this.RenderingScale || 1) - this.adaptSize;
  }

  private UpdateKeyboardInset(): void {
    let inset = 0;
    const top = this.KeyboardTopPts();
    if (this.AdaptToKeyboardAuto && !Number.isNaN(top) && this.Orientation === "Vertical") {
      const covered = this.GetAccessibilityPixelRect().Bottom / (this.RenderingScale || 1) - top;
      // the gap too: the last field rests that far above the keyboard
      if (covered > 0) inset = covered + Math.max(0, this.AdaptToKeyboardGap);
    }
    if (Math.abs(inset - this.keyboardInset) < 0.5) return;
    const shrinking = inset < this.keyboardInset;
    this.keyboardInset = inset;
    const viewportH = this.DrawingRect.Height / (this.RenderingScale || 1);
    const height = Math.max(0, this.ContentSize.Units.Height + this.HeaderExtentPts + this.FooterExtentPts + inset - viewportH);
    this.ContentOffsetBounds = new SKRect(this.ContentOffsetBounds.Left, -height, this.ContentOffsetBounds.Right, 0);
    // the keyboard closed: content past the new end settles at the end, animated, as native scroll views do
    if (shrinking && this.offsetY < -height && !this.IsUserPanning) this.ScrollTo(this.offsetX, -height, this.AutoScrollingSpeedMs / 1000, true);
    this.Repaint();
  }

  /** Where the scroll must go so the field's bottom sits AdaptToKeyboardGap above the keyboard; NaN = nothing to move. */
  CalculateNeededScrollForKeyboard(): number {
    const field = this.adaptFor, top = this.KeyboardTopPts();
    if (!field || Number.isNaN(top) || !this.Superview) return Number.NaN;
    this.StopScrolling();
    const k = this.RenderingScale || 1;
    const f = field.GetAccessibilityPixelRect(), viewport = this.GetAccessibilityPixelRect();
    if (f.Width <= 0 || f.Height <= 0) return Number.NaN;
    const visibleBottom = Math.min(viewport.Bottom, top * k);
    // the gap only as far as the field still fits under the viewport's top: a field taller than the room keeps its bottom on
    // the keyboard's top, never its top under what sits above the scroll (C# gap used = clamp(room - field, 0, gap))
    const gap = Math.max(0, Math.min(this.AdaptToKeyboardGap, (visibleBottom - viewport.Top - f.Height) / k));
    const need = (f.Bottom - visibleBottom) / k + gap;
    return need > 0 ? this.offsetY - need : Number.NaN;
  }

  /** Places Content at the current offset; called on layout and every frame while the offset moves. */
  private ArrangeContent(): void {
    const c = this.content;
    if (!c) return;
    const scale = this.RenderingScale;
    const r = this.DrawingRect;
    const alongX = this.Orientation === "Horizontal" || this.Orientation === "Both";
    const alongY = this.Orientation === "Vertical" || this.Orientation === "Both";
    const w = alongX ? Math.max(this.ContentSize.Pixels.Width, r.Width) : r.Width;
    const h = alongY ? Math.max(this.ContentSize.Pixels.Height, r.Height) : r.Height;
    // Offsets are snapped to whole device pixels: a fractional offset would rasterize every glyph at a
    // different sub-pixel phase each frame (text shimmer while scrolling). DrawnUi gets the same result from
    // nearest-sampled cached cells; here the snap applies to the whole content, cached or not.
    const headerPx = Math.round(this.HeaderExtentPts * scale);
    const x = r.Left + (alongX ? Math.round(this.offsetX * scale) + (this.Orientation === "Horizontal" ? headerPx : 0) : 0);
    const y = r.Top + (alongY ? Math.round(this.offsetY * scale) + (this.Orientation !== "Horizontal" ? headerPx : 0) : 0);
    c.Arrange(SKRect.Create(x, y, w, h), c.WidthRequest, c.HeightRequest, scale);
    this.OverscrollDistance = this.CalculateOverscrollDistance(this.offsetX, this.offsetY);
    this.ArrangeHeaderFooter(r, scale);
  }

  /** Header: sticky = pinned at the viewport start, else scrolled at HeaderParallaxRatio of the offset; footer after the content. */
  private ArrangeHeaderFooter(r: SKRect, scale: number): void {
    const horizontal = this.Orientation === "Horizontal";
    const offset = horizontal ? this.offsetX : this.offsetY;
    if (this.header) {
      let pos = 0;
      if (!this.HeaderSticky) {
        const overscrollStart = (horizontal ? this.OverscrollDistance.X : this.OverscrollDistance.Y) > 0;
        pos = !this.ParallaxOverscrollEnabled && overscrollStart ? offset : offset * this.HeaderParallaxRatio;
      }
      const hw = horizontal ? this.headerSize.Pixels.Width : r.Width, hh = horizontal ? r.Height : this.headerSize.Pixels.Height;
      const rect = horizontal ? SKRect.Create(r.Left + Math.round(pos * scale), r.Top, hw, hh) : SKRect.Create(r.Left, r.Top + Math.round(pos * scale), hw, hh);
      this.header.Arrange(rect, this.header.WidthRequest, this.header.HeightRequest, scale);
    }
    if (this.footer) {
      const contentEnd = (this.HeaderExtentPts + (horizontal ? this.ContentSize.Units.Width : this.ContentSize.Units.Height)) * scale;
      const fw = horizontal ? this.footerSize.Pixels.Width : r.Width, fh = horizontal ? r.Height : this.footerSize.Pixels.Height;
      const rect = horizontal ? SKRect.Create(r.Left + Math.round(offset * scale) + contentEnd, r.Top, fw, fh) : SKRect.Create(r.Left, r.Top + Math.round(offset * scale) + contentEnd, fw, fh);
      this.footer.Arrange(rect, this.footer.WidthRequest, this.footer.HeightRequest, scale);
    }
    if (this.refreshIndicator) {
      const ind = this.refreshIndicator;
      const m = ind.MeasuredSize.Pixels;
      const rect = horizontal ? SKRect.Create(r.Left, r.Top, m.Width, r.Height) : SKRect.Create(r.Left, r.Top, r.Width, m.Height);
      ind.Arrange(rect, ind.WidthRequest, ind.HeightRequest, scale);
    }
    for (const bar of [this.scrollBar, this.scrollBarHorizontal]) if (bar) { bar.Measure(r.Width, r.Height, scale); bar.Arrange(r, bar.WidthRequest, bar.HeightRequest, scale); }
  }

  protected override Paint(ctx: DrawingContext): void {
    // ScrollBy calls frame after frame scroll too; a draw without a call ends it (one more frame to come back to rest in)
    if (this.scrollByFrames > 0 && --this.scrollByFrames === 0) {
      this.IsScrolling = this.animatorFlingX.IsRunning || this.animatorFlingY.IsRunning || this.bounceX.IsRunning || this.bounceY.IsRunning;
      this.Repaint();
    } else if (this.scrollByFrames > 0) this.Repaint();
    this.Superview?.Hover?.RegisterMover(this);
    this.PursueIndexOrder();
    const c = this.content;
    if (!c) return;
    this.ArrangeContent();
    const canvas = ctx.Context.Canvas;
    const d = ctx.Destination;
    const saved = canvas.save();
    canvas.clipRect(Super.CK.LTRBRect(d.Left, d.Top, d.Right, d.Bottom), Super.CK.ClipOp.Intersect, true);
    const header = this.header, onScreen = (v: SkiaControl) => { const a = v.DrawingRect; return a.Right > d.Left && a.Left < d.Right && a.Bottom > d.Top && a.Top < d.Bottom; };
    // C# order: a HeaderBehind header first (under the content), the content, a flow / sticky header over it, the footer
    if (header && header.IsVisible && this.HeaderBehind && onScreen(header)) header.Render(ctx);
    c.Render(ctx);
    if (header && header.IsVisible && !this.HeaderBehind && onScreen(header)) header.Render(ctx);
    if (this.footer && this.footer.IsVisible && onScreen(this.footer)) this.footer.Render(ctx);
    if (this.RefreshEnabled && this.refreshIndicator && this.refreshIndicator.IsVisible && (this.OverScrolled || this.isRefreshing)) this.refreshIndicator.Render(ctx);
    this.UpdateScrollBarIndicator();
    for (const bar of [this.scrollBar, this.scrollBarHorizontal]) {
      if (!bar || !bar.IsVisible || bar.Opacity <= 0) continue;
      // the bar is parent-independent: its thumb resizing (squash on a bounce) invalidates the bar alone, so it is
      // re-measured here on draw instead of dragging the scroll and every ancestor through a measure each frame
      if (bar.NeedMeasure) { const r = this.DrawingRect; bar.Measure(r.Width, r.Height, this.RenderingScale); bar.Arrange(r, bar.WidthRequest, bar.HeightRequest, this.RenderingScale); }
      bar.Render(ctx);
    }
    canvas.restoreToCount(saved);
  }

  private OnScrolled(): void {
    this.CheckLoadMore();
    this.OverscrollDistance = this.CalculateOverscrollDistance(this.offsetX, this.offsetY);
    this.CheckNeedRefresh();
    this.TrackIndex();
    this.InvalidateCache(); // its own picture (AutoCache at rest) shows another part of the content now
    this.RepaintComposition(); // a scroll inside a cached parent: that parent must re-record (its own cache is None by default)
    this.Scrolled?.(this, { Units: new SKPoint(this.offsetX, this.offsetY), Pixels: new SKPoint(this.offsetX * this.RenderingScale, this.offsetY * this.RenderingScale) });
  }

  // ---- clamping ----

  ClampOffset(x: number, y: number, bounds: SKRect, strict = false): { X: number; Y: number } {
    if (!this.Bounces || strict) {
      return { X: Math.max(bounds.Left, Math.min(bounds.Right, x)), Y: Math.max(bounds.Top, Math.min(bounds.Bottom, y)) };
    }
    const scale = this.RenderingScale;
    return RubberBandUtils.ClampOnTrack(x, y, bounds, this.RubberEffect, this.DrawingRect.Width / scale, this.DrawingRect.Height / scale);
  }

  private CalculateOverscrollDistance(x: number, y: number): SKPoint {
    const b = this.ContentOffsetBounds;
    const dx = x < b.Left ? x - b.Left : x > b.Right ? x - b.Right : 0;
    const dy = y < b.Top ? y - b.Top : y > b.Bottom ? y - b.Bottom : 0;
    return new SKPoint(dx, dy);
  }

  // ---- programmatic scrolling ----

  /** Scroll to an offset in points; maxSpeedSecs > 0 animates along the deceleration curve. */
  /**
   * Scrolls every SkiaScroll ancestor of `control` so its DrawingRect lies inside the viewport (React extension,
   * used by the accessibility overlay when keyboard focus lands on an off-screen node). Offsets are points. Returns the
   * scrolls that move.
   */
  static EnsureVisible(control: SkiaControl, maxTimeSecs = 0.25, paddingPts = 8): SkiaScroll[] {
    const moved: SkiaScroll[] = [];
    let p = control.Parent;
    while (p) {
      if (p instanceof SkiaScroll) {
        const scale = p.RenderingScale;
        const r = control.DrawingRect, v = p.DrawingRect;
        let dx = 0, dy = 0;
        if (r.Top < v.Top) dy = (v.Top - r.Top) / scale + paddingPts;
        else if (r.Bottom > v.Bottom) dy = -((r.Bottom - v.Bottom) / scale + paddingPts);
        if (r.Left < v.Left) dx = (v.Left - r.Left) / scale + paddingPts;
        else if (r.Right > v.Right) dx = -((r.Right - v.Right) / scale + paddingPts);
        if (dx !== 0 || dy !== 0) { p.ScrollTo(p.offsetX + dx, p.offsetY + dy, maxTimeSecs); moved.push(p); }
      }
      p = p.Parent;
    }
    return moved;
  }

  /** Destination of the running ScrollTo per axis: the deceleration curve stops within its threshold, the exact value is applied when it finishes. */
  private scrollToTargetX: number | null = null;
  private scrollToTargetY: number | null = null;
  private LandScrollTo(animator: ScrollFlingAnimator, horizontal: boolean): void {
    const target = horizontal ? this.scrollToTargetX : this.scrollToTargetY;
    if (target === null) return;
    if (horizontal) this.scrollToTargetX = null; else this.scrollToTargetY = null;
    if (!animator.SelfFinished) return;
    if (horizontal) this.ViewportOffsetX = target; else this.ViewportOffsetY = target;
  }

  /**
   * Moves the content by `dx`, `dy` points from where it is, at once, kept inside the content (C# ScrollBy). Positive
   * values move toward the end (down, right), as a finger dragging up or left. Calls made frame after frame (an
   * auto-scroll, a ticker, an animator of the app) count as scrolling, as a fling does: IsScrolling stays true until a
   * frame passes without a call. Ignored while the scroll is locked (refreshing).
   */
  ScrollBy(dx: number, dy: number): void {
    if (this.scrollLocked) return;
    const c = this.ClampOffset(this.offsetX - dx, this.offsetY - dy, this.ContentOffsetBounds, true);
    this.ViewportOffsetX = c.X;
    this.ViewportOffsetY = c.Y;
    this.scrollByFrames = 2; // this frame and one more: a call per frame keeps it scrolling
    this.IsScrolling = true;
    this.Repaint();
  }
  /** Draws left that count as scrolling after the last ScrollBy. */
  private scrollByFrames = 0;

  ScrollTo(x: number, y: number, maxSpeedSecs: number, clamp = true): void {
    if (!this.pursuing) this.indexOrder = undefined; // another scroll drops an open ScrollToIndex
    this.StopAnimators(); // also forgets any pending edge bounce: a programmatic scroll never bounces
    this.flinging = false; this.UpdateImageHold();
    let tx = x, ty = y;
    if (clamp) { const c = this.ClampOffset(x, y, this.ContentOffsetBounds, true); tx = c.X; ty = c.Y; }
    const rate = 1 - this.DecelerationRatio;
    this.scrollToTargetX = maxSpeedSecs > 0 && this.Orientation !== "Vertical" && tx !== this.offsetX ? tx : null;
    this.scrollToTargetY = maxSpeedSecs > 0 && this.Orientation !== "Horizontal" && ty !== this.offsetY ? ty : null;
    if (maxSpeedSecs > 0) {
      if (this.Orientation !== "Vertical" && tx !== this.offsetX) { this.animatorFlingX.InitializeWithDestination(this.offsetX, tx, maxSpeedSecs, rate); this.animatorFlingX.Start(); }
      if (this.Orientation !== "Horizontal" && ty !== this.offsetY) { this.animatorFlingY.InitializeWithDestination(this.offsetY, ty, maxSpeedSecs, rate); this.animatorFlingY.Start(); }
    } else {
      this.ViewportOffsetX = tx;
      this.ViewportOffsetY = ty;
    }
  }

  ScrollToTop(maxTimeSecs: number): void { this.ScrollTo(this.Orientation === "Horizontal" ? 0 : this.offsetX, this.Orientation === "Horizontal" ? this.offsetY : 0, maxTimeSecs); }

  ScrollToBottom(maxTimeSecs: number): void {
    // a templated list sizes rows it has not measured by an estimate: the end is aimed again, as an index order, until
    // the last row is measured (padding and footer included, it is the end of the content)
    if (this.content instanceof SkiaLayout && this.content.IsTemplated && (this.content.ItemsSource?.length ?? 0) > 0) {
      this.indexOrder = { Index: this.content.ItemsSource!.length - 1, Option: "End", Secs: maxTimeSecs, Stalled: 0, ContentEnd: true };
      this.PursueIndexOrder();
      this.Repaint();
      return;
    }
    if (this.Orientation === "Horizontal") this.ScrollTo(this.ContentOffsetBounds.Left, this.offsetY, maxTimeSecs);
    else this.ScrollTo(this.offsetX, this.ContentOffsetBounds.Top, maxTimeSecs);
  }

  StopScrolling(): void { this.indexOrder = undefined; this.StopAnimators(); this.IsUserPanning = false; }

  /**
   * Scrolls so that item `index` is at the viewport start (or end). Like DrawnUi, Content must BE the
   * templated layout (the recycled list is the scroll's only child; a header goes above the scroll or in Header).
   */
  ScrollToIndex(index: number, animate: boolean, option: RelativePositionType = "Start"): void {
    this.indexOrder = { Index: index, Option: option, Secs: animate ? this.ScrollingSpeedMs / 1000 : 0, Stalled: 0 };
    this.PursueIndexOrder();
    this.Repaint();
  }

  /**
   * An open ScrollToIndex (C# OrderedScrollToIndex, DrawnUi.Rust scroll_to_index): a row not measured yet is gone to by
   * the sizes as they are estimated, and the order is aimed again every frame until the row has its real place and the
   * viewport stands on it; an animated move goes on to a moved target in the time it has left, later corrections jump.
   * A press, the wheel or another scroll drops it; while it is open LoadMore waits.
   */
  private indexOrder?: { Index: number; Option: RelativePositionType; Secs: number; Stalled: number; ContentEnd?: boolean };
  private pursuing = false;

  /** One step of the open order (C# ExecuteScrollToIndexOrder, Rust `pursue`), at the start of every paint. */
  private PursueIndexOrder(): void {
    const order = this.indexOrder;
    if (!order) return;
    const horizontal = this.Orientation === "Horizontal";
    const before = horizontal ? this.offsetX : this.offsetY;
    const running = horizontal ? this.animatorFlingX : this.animatorFlingY;
    let aim = this.AimIndex(order.Index, order.Option);
    // ScrollToBottom: the end of the content, exact once its last row is measured
    if (aim && order.ContentEnd) aim = { Offset: horizontal ? this.ContentOffsetBounds.Left : this.ContentOffsetBounds.Top, Exact: aim.Exact };
    let done = false;
    if (aim) {
      const c = this.ClampOffset(horizontal ? aim.Offset : this.offsetX, horizontal ? this.offsetY : aim.Offset, this.ContentOffsetBounds, true);
      const target = horizontal ? c.X : c.Y;
      const runningTo = horizontal ? this.scrollToTargetX : this.scrollToTargetY;
      const move = (to: number, secs: number) => {
        this.pursuing = true;
        try { this.ScrollTo(horizontal ? to : this.offsetX, horizontal ? this.offsetY : to, secs, true); } finally { this.pursuing = false; }
      };
      if (running.IsRunning && runningTo !== null) {
        if (Math.abs(runningTo - target) > 0.5) {
          // on the way: the move goes on to the new target in the time it has left
          const now = this.Superview?.FrameTimeNanos || performance.now() * 1_000_000;
          move(target, running.StartFrameTimeNanos ? Math.max(0.016, running.Speed - (now - running.StartFrameTimeNanos) / 1e9) : running.Speed);
          running.StartFrameTimeNanos = running.LastFrameTimeNanos = now;
        }
      } else if (Math.abs(before - target) <= 0.5) {
        if (horizontal) this.ViewportOffsetX = target; else this.ViewportOffsetY = target;
        done = aim.Exact;
      } else {
        move(target, order.Secs);
        order.Secs = 0;
      }
    }
    // no list yet, or a row that never gets its real place: not forever
    order.Stalled = (horizontal ? this.offsetX : this.offsetY) === before && !running.IsRunning ? order.Stalled + 1 : 0;
    if (done || order.Stalled >= 10) { this.indexOrder = undefined; this.CheckLoadMore(); return; }
    this.Repaint(); // the next frame aims again
  }

  /** The offset (points) that puts item `index` where `option` says, by the sizes the list knows now; Exact = its place is measured. */
  private AimIndex(index: number, option: RelativePositionType): { Offset: number; Exact: boolean } | undefined {
    const layout = this.content instanceof SkiaLayout && this.content.IsTemplated ? this.content : undefined;
    const items = layout?.ItemsSource;
    if (!layout || !items || items.length === 0 || !this.content) return undefined;
    const i = Math.max(0, Math.min(items.length - 1, index));
    const scale = this.RenderingScale;
    const horizontal = this.Orientation === "Horizontal";
    const viewport = (horizontal ? this.DrawingRect.Width : this.DrawingRect.Height) / scale;
    // Item start and size in points, relative to the content start along the scroll axis.
    let itemStart: number, itemSize: number;
    if (!horizontal && layout.Type === "Column" && layout.Split <= 1) {
      // The virtualized list: cells past the viewport are not realized, the structure knows their offsets.
      itemStart = (layout.DrawingRect.Top - this.content.DrawingRect.Top + layout.GetItemOffsetPixels(i)) / scale;
      itemSize = (layout.GetItemOffsetPixels(i + 1) - layout.GetItemOffsetPixels(i)) / scale - layout.Spacing; // the row, not its gap
    } else {
      // A templated Row / Wrap / Grid realizes every item (C# non-list layouts are not virtualized): read the cell's
      // arranged rect, like C# reads the structure cell's Destination.
      // recycled slots know every item's place, shown or not
      const r = layout.GetItemRect(i) ?? layout.ChildrenFactory.GetViewForIndex(i)?.DrawingRect;
      if (!r) return undefined;
      const c = this.content.DrawingRect;
      itemStart = (horizontal ? r.Left - c.Left : r.Top - c.Top) / scale;
      itemSize = (horizontal ? r.Width : r.Height) / scale;
    }
    // Center and End count the header before the content, as drawn; Start keeps the header before the row
    let target = itemStart;
    if (option === "End") target += this.HeaderExtentPts - (viewport - itemSize);
    else if (option === "Center") target += this.HeaderExtentPts - (viewport - itemSize) / 2;
    return { Offset: -target, Exact: layout.IsItemMeasured(i) };
  }

  private StopAnimators(): void {
    this.flingEdgeX = null; this.flingEdgeY = null;
    this.scrollToTargetX = null; this.scrollToTargetY = null;
    this.animatorFlingX.Stop(); this.animatorFlingY.Stop(); this.bounceX.Stop(); this.bounceY.Stop();
  }

  /** DrawnUi DecelerationRatio: FrictionScrolled / 100, floored at 0.1 friction. */
  private get DecelerationRatio(): number { return Math.max(0.1, this.FrictionScrolled) / 100; }

  // ---- gestures ----

  private ResetPan(): void {
    this.IsUserFocused = true;
    this.IsUserPanning = false;
    this.childWasPanning = false;
    this.velocity.Clear();
    this.panningLastDelta = SKPoint.Empty;
    this.panningCurrentOffsetPts = new SKPoint(this.offsetX, this.offsetY);
  }

  private draggedScrollBar?: IScrollBar & SkiaControl;
  private scrollBarOwnsGesture = false;
  /** The gesture going on started on a draggable scroll bar: it is the bar's (a page text selection does not start there). */
  get ScrollBarOwnsGesture(): boolean { return this.scrollBarOwnsGesture; }

  /**
   * Thumb drag and track press on a ScrollBar / ScrollBarHorizontal with IsDraggable set (C# ProcessScrollBarGestures).
   * A gesture that starts on the bar belongs to it until the next down: the content neither pans nor gets the tap.
   * True when the gesture was handled here.
   */
  protected ProcessScrollBarGestures(args: SkiaGesturesParameters, apply: GestureEventProcessingInfo): boolean {
    if (args.Type === "Down") {
      this.draggedScrollBar = undefined;
      this.scrollBarOwnsGesture = false;
      const draggable = (b?: IScrollBar & SkiaControl) => b && b.IsDraggable && b.BeginDrag && b.GetDragProgress ? b : undefined;
      const v = draggable(this.scrollBar), h = draggable(this.scrollBarHorizontal);
      if (!v && !h) return false;
      const x = apply.MappedLocation.X + apply.ChildOffset.X, y = apply.MappedLocation.Y + apply.ChildOffset.Y;
      if (v && v.BeginDrag!(x, y)) this.draggedScrollBar = v;
      else if (h && h.BeginDrag!(x, y)) this.draggedScrollBar = h;
      if (!this.draggedScrollBar) return false;
      this.scrollBarOwnsGesture = true;
      this.StopScrolling();
      this.ApplyScrollBarDrag(x, y);
      args.Event.Handled = true; // used: a touch on the bar is claimed, the page must not take the drag
      return true;
    }
    if (!this.scrollBarOwnsGesture) return false;
    if (!this.draggedScrollBar) return args.Type === "Tapped" || args.Type === "LongPressing"; // released already: only the tap that follows belongs to the bar
    if (args.Type === "Panning") {
      this.ApplyScrollBarDrag(apply.MappedLocation.X + apply.ChildOffset.X, apply.MappedLocation.Y + apply.ChildOffset.Y);
      args.Event.Handled = true;
    } else if (args.Type === "Up") {
      this.draggedScrollBar = undefined;
      this.scrollBarLast = undefined; // push the idle state so an auto-hiding bar fades again
      this.scrollBarHLast = undefined;
      this.Repaint();
    }
    return true;
  }

  private ApplyScrollBarDrag(x: number, y: number): void {
    const bar = this.draggedScrollBar;
    if (!bar) return;
    const progress = bar.GetDragProgress!(x, y);
    const b = this.ContentOffsetBounds;
    if (bar === this.scrollBarHorizontal) this.ViewportOffsetX = this.ClampOffset(-progress * b.Width, this.offsetY, b, true).X;
    else this.ViewportOffsetY = this.ClampOffset(this.offsetX, -progress * b.Height, b, true).Y;
    this.Repaint();
  }

  override ProcessGestures(args: SkiaGesturesParameters, apply: GestureEventProcessingInfo): SkiaControl | null {
    const consumedDefault = this.BlockGesturesBelow ? this : null;
    const scale = this.RenderingScale;
    const e = args.Event;

    if (this.ProcessScrollBarGestures(args, apply)) return this;

    if (args.Type === "Down") {
      this.indexOrder = undefined; // a press drops an open ScrollToIndex
      this.hadDown = true;
      this.snapped = false;
      this.pannedThisPress = false;
      this.stoppedFlingThisPress = this.animatorFlingX.IsRunning || this.animatorFlingY.IsRunning;
      if (this.RespondsToGestures) { this.StopAnimators(); this.ResetPan(); }
      return super.ProcessGestures(args, apply) ?? consumedDefault; // children see Down (buttons press)
    }

    if (args.Type === "Wheel") {
      // one wheel gesture keeps the scroll it started on (6bo): a scroll inside this one that took it keeps it, also at
      // its end (the page waits for the next gesture); one this scroll took is not given to a list that comes under the pointer
      const now = performance.now(), latch = SkiaScroll.wheelLatch;
      const latched = latch && now - latch.At < SkiaScroll.WheelGestureGapMs && !latch.Scroll.IsDisposed && latch.Scroll.Superview ? latch.Scroll : undefined;
      if (latched && latched !== this && SkiaScroll.Contains(this, latched)) {
        latch!.At = now;
        if (latched.WheelUsable(e.Wheel.IsHorizontal)) latched.ApplyWheelScroll(e.Wheel.Delta);
        e.Handled = true;
        return latched;
      }
      // a nested scroll under the pointer takes the wheel first; the outer one scrolls when the inner is at its edge
      const child = latched === this ? null : super.ProcessGestures(args, apply);
      if (child && child !== this) return child;
      if (!this.WheelUsable(e.Wheel.IsHorizontal)) return child ?? consumedDefault; // not used, a parent scroll may take it
      if (!this.ApplyWheelScroll(e.Wheel.Delta)) return consumedDefault; // at its edge: not used, the page may take it
      SkiaScroll.wheelLatch = { Scroll: this, At: now };
      e.Handled = true;
      return this;
    }

    this.velocityY = e.Distance.Velocity.Y / scale;
    this.velocityX = e.Distance.Velocity.X / scale;
    const wrongDirection =
      (this.Orientation === "Vertical" && Math.abs(e.Distance.Total.X) > Math.abs(e.Distance.Total.Y) && Math.abs(e.Distance.Total.X) > SkiaScroll.ScrollVelocityThreshold * scale) ||
      (this.Orientation === "Horizontal" && Math.abs(e.Distance.Total.Y) > Math.abs(e.Distance.Total.X) && Math.abs(e.Distance.Total.Y) > SkiaScroll.ScrollVelocityThreshold * scale);

    if (args.Type === "Panning" && this.RespondsToGestures && this.hadDown && this.Orientation !== "Neither") {
      if (!this.IsUserPanning) {
        // A child may own the pan (slider, nested horizontal scroll); ask once before taking over.
        const childConsumed = super.ProcessGestures(args, apply);
        if (childConsumed && childConsumed !== this) { this.childWasPanning = true; return childConsumed; }
        if (this.childWasPanning) return consumedDefault;
        if (this.IgnoreWrongDirection && wrongDirection) { this.IsUserFocused = false; return consumedDefault; }
        const v = this.Orientation === "Vertical" ? this.velocityY : this.Orientation === "Horizontal" ? this.velocityX : Math.max(Math.abs(this.velocityX), Math.abs(this.velocityY));
        if (Math.abs(v) <= SkiaScroll.ScrollVelocityThreshold) return consumedDefault;
        if (this.LeavesDragToOuter(e.Distance.Total)) return null; // not used: the scroll around it takes the whole drag
      }
      if (!this.IsUserFocused) this.ResetPan();
      this.IsUserPanning = true;
      this.pannedThisPress = true;
      this.velocity.CaptureVelocity(this.velocityX, this.velocityY, args.ArrivedTimeNanos);

      const movedX = (e.Distance.Delta.X / scale) * this.ChangeDistancePanned;
      const movedY = (e.Distance.Delta.Y / scale) * this.ChangeDistancePanned;
      const ix = this.panningLastDelta.X + (movedX - this.panningLastDelta.X) * 0.85;
      const iy = this.panningLastDelta.Y + (movedY - this.panningLastDelta.Y) * 0.85;
      this.panningLastDelta = new SKPoint(ix, iy);
      this.panningCurrentOffsetPts = new SKPoint(this.panningCurrentOffsetPts.X + ix, this.panningCurrentOffsetPts.Y + iy);
      const clamped = this.ClampOffset(this.panningCurrentOffsetPts.X, this.panningCurrentOffsetPts.Y, this.ContentOffsetBounds);
      if (this.Orientation !== "Horizontal") this.ViewportOffsetY = clamped.Y;
      if (this.Orientation !== "Vertical") this.ViewportOffsetX = clamped.X;
      return this;
    }

    if (args.Type === "Up") {
      const childConsumed = super.ProcessGestures(args, apply); // children release (buttons)
      this.hadDown = false;
      if (!this.RespondsToGestures || this.childWasPanning) { this.IsUserPanning = false; return childConsumed ?? consumedDefault; }
      const wasPanning = this.IsUserPanning;
      this.IsUserPanning = false;
      this.IsUserFocused = false;
      if (!wasPanning && !this.OverScrolled) return childConsumed ?? consumedDefault;

      const finalVelocity = this.velocity.CalculateFinalVelocity(this.MaxVelocity);
      const swipeThreshold = SkiaScroll.ThesholdSwipeOnUp * scale;
      let vx = finalVelocity.X * this.ChangeVelocityScrolled;
      let vy = finalVelocity.Y * this.ChangeVelocityScrolled;
      // a cancelled pointer (the browser took the pan to scroll the page, or a parent intercepted it) settles in place:
      // flinging from the few moves that arrived before the cancel would scroll the list while the page scrolls
      if (e.Type === "Cancelled") { vx = 0; vy = 0; }
      let fling = false;

      if (this.OverScrolled) {
        const rest = this.ClampOffset(this.offsetX, this.offsetY, this.ContentOffsetBounds, true);
        // refreshing: the bounce settles at RefreshShowDistance so the indicator stays in view (C# ScrollLocked)
        if (this.isRefreshing && this.scrollLocked) { if (this.Orientation === "Horizontal") rest.X = this.RefreshShowDistance; else rest.Y = this.RefreshShowDistance; }
        const bvx = Math.sign(vx) * Math.min(Math.abs(vx), this.MaxBounceVelocity);
        const bvy = Math.sign(vy) * Math.min(Math.abs(vy), this.MaxBounceVelocity);
        if (this.OverscrollDistance.Y !== 0) { this.Bounce(this.bounceY, this.animatorFlingY, this.offsetY, rest.Y, bvy); fling = true; }
        if (this.OverscrollDistance.X !== 0) { this.Bounce(this.bounceX, this.animatorFlingX, this.offsetX, rest.X, bvx); fling = true; }
        return this;
      }

      const swipe = Math.abs(vx) > swipeThreshold || Math.abs(vy) > swipeThreshold;
      if (swipe) {
        if (this.Orientation !== "Vertical" && Math.abs(vx) > SkiaScroll.MinVelocity) { this.bounceX.Stop(); fling = this.StartToFlingFrom(this.animatorFlingX, this.offsetX, vx, true) || fling; }
        if (this.Orientation !== "Horizontal" && Math.abs(vy) > SkiaScroll.MinVelocity) { this.bounceY.Stop(); fling = this.StartToFlingFrom(this.animatorFlingY, this.offsetY, vy, false) || fling; }
      }
      this.Repaint();
      if (!fling && wasPanning && this.CheckNeedToSnap()) this.Snap(this.AutoScrollingSpeedMs / 1000);
      return fling || wasPanning ? this : childConsumed ?? consumedDefault;
    }

    // a tap of a press this scroll panned (and maybe flung), or that stopped its fling, is no tap, also when it arrives
    // after Up (a host can send its own Tapped after Up for a press it saw as a micro-pan): Up already ended the pan.
    // A click with a tiny move is kept a tap by the input layer (no drag under its threshold), never here.
    if (args.Type === "Tapped" && (this.IsUserPanning || this.pannedThisPress || this.stoppedFlingThisPress)) return this;
    return super.ProcessGestures(args, apply) ?? consumedDefault;
  }

  private Bounce(animator: SpringWithVelocityAnimator, fling: ScrollFlingAnimator, offsetFrom: number, offsetTo: number, velocity: number): void {
    const displacement = offsetFrom - offsetTo;
    if (displacement === 0 && velocity === 0) return;
    if (fling.IsRunning) fling.Stop();
    const spring = new Spring(1 * (1 + this.RubberDamping), 200, 0.5 * (1 + this.RubberDamping));
    animator.Initialize(offsetTo, displacement, velocity, spring);
    animator.Start();
  }

  /** DrawnUi StartToFlingFrom + PrepareToFlingAfterInitialized: cut the curve so it stops exactly at the edge. */
  private StartToFlingFrom(animator: ScrollFlingAnimator, from: number, velocity: number, horizontal: boolean): boolean {
    this.flinging = true;
    animator.InitializeWithVelocity(from, velocity, 1 - this.DecelerationRatio);
    const p = animator.Parameters as DecelerationTimingParameters;
    const b = this.ContentOffsetBounds;
    const min = horizontal ? b.Left : b.Top, max = horizontal ? b.Right : b.Bottom;
    const destination = p.Destination;
    let edge: number | null = null;
    if (destination < min || destination > max) {
      edge = Math.max(min, Math.min(max, destination));
      animator.Speed = p.DurationToValue(edge);
    }
    if (horizontal) this.flingEdgeX = edge; else this.flingEdgeY = edge;
    if (animator.Speed <= 0) return false;
    animator.Start();
    return true;
  }

  /**
   * One wheel notch = WheelLineSize points, hard-clamped, gliding over ScrollingSpeedMs along SpringOut and never past its
   * target (as DrawnUi.Net ScrollToY and DrawnUi.Rust Step: the page rests 400 ms after the last notch). An event moves by its share
   * of a notch (Canvas.WheelDeltaPerNotch), so a touchpad's many small events scroll as far as the fingers moved (C#
   * aaa871c3); an event under half a notch moves the content at once (no glide). Events arriving while the previous one is still animating add onto its target, so a fast wheel spin
   * travels N steps instead of restarting from the barely-moved current offset.
   */
  /**
   * drawnui-cross 6bo (DrawnUi.Rust leaves_drag_to_outer), asked once, when this scroll would take a drag: already at its
   * end in the drag's direction (at its start dragged back, at its end dragged on) with a scroll around it moving on the
   * same axis, the outer scroll takes the whole drag. Never toward the start with pull to refresh on; a scroll with nothing
   * around it keeps its edge bounce. Otherwise this scroll keeps the drag to its end.
   */
  private LeavesDragToOuter(total: SKPoint): boolean {
    const vertical = this.Orientation === "Vertical" || (this.Orientation === "Both" && Math.abs(total.Y) >= Math.abs(total.X));
    const d = vertical ? total.Y : total.X; // finger down / right = toward the start (offset grows to 0)
    if (d === 0 || (d > 0 && this.RefreshEnabled)) return false;
    const b = this.ContentOffsetBounds;
    const offset = vertical ? this.offsetY : this.offsetX;
    if (d > 0 ? offset < (vertical ? b.Bottom : b.Right) : offset > (vertical ? b.Top : b.Left)) return false;
    for (let p = this.Parent; p; p = p.Parent)
      if (p instanceof SkiaScroll && p.RespondsToGestures && p.Orientation !== "Neither" && p.Orientation !== (vertical ? "Horizontal" : "Vertical")) return true;
    return false;
  }

  private static Contains(root: SkiaControl, c: SkiaControl): boolean { for (let p = c.Parent; p; p = p.Parent) if (p === root) return true; return false; }

  /** The scroll the current wheel gesture belongs to, and its last event time. */
  private static wheelLatch?: { Scroll: SkiaScroll; At: number };

  /** It scrolls with the wheel on this axis (a vertical scroll leaves the sideways part of a diagonal swipe to what is around it). */
  /** The wheel's glide to (x, y): ScrollingSpeedMs along SpringOut, never past the target (C# ScrollToY, Rust Step). */
  private WheelStepTo(x: number, y: number, horizontal: boolean): void {
    if (!this.pursuing) this.indexOrder = undefined;
    this.StopAnimators();
    this.flinging = false;
    const c = this.ClampOffset(x, y, this.ContentOffsetBounds, true);
    const from = horizontal ? this.offsetX : this.offsetY, to = horizontal ? c.X : c.Y;
    this.scrollToTargetX = horizontal && to !== from ? to : null;
    this.scrollToTargetY = !horizontal && to !== from ? to : null;
    if (to === from) return;
    const animator = horizontal ? this.animatorFlingX : this.animatorFlingY;
    animator.InitializeEasedStep(from, to, this.ScrollingSpeedMs / 1000, (t) => Easing.SpringOut.Ease(t));
    animator.Start();
  }

  private WheelUsable(horizontal?: boolean): boolean {
    return this.RespondsToGestures && this.Orientation !== "Neither" && !(horizontal && this.Orientation === "Vertical");
  }

  private ApplyWheelScroll(delta: number): boolean {
    const perNotch = this.Superview?.WheelDeltaPerNotch ?? 0;
    const lines = perNotch > 0 ? delta / perNotch : Math.sign(delta);
    const step = -SkiaScroll.WheelLineSize * lines; // wheel down = content up = more negative offset
    const horizontal = this.Orientation === "Horizontal";
    // the target the running wheel / ScrollTo move lands on: Parameters.Destination is where its deceleration curve would
    // end if it ran on, beyond that target, so continuing from it overshot more with every event (a touchpad swipe flew away)
    const running = horizontal ? this.animatorFlingX : this.animatorFlingY, target = horizontal ? this.scrollToTargetX : this.scrollToTargetY;
    const base = running.IsRunning && target !== null ? target : horizontal ? this.offsetX : this.offsetY;
    const b = this.ContentOffsetBounds;
    const min = horizontal ? b.Left : b.Top, max = horizontal ? b.Right : b.Bottom;
    if ((step < 0 && base <= min) || (step > 0 && base >= max)) return false; // at the edge: let an outer scroll take it
    let x = this.offsetX, y = this.offsetY;
    if (horizontal) x = base + step; else y = base + step;
    this.NoteWheelMove(Math.min(max, Math.max(min, base + step)) - base); // its speed holds the pictures when fast
    // a notch glides over AutoScrollingSpeedMs; smaller events (a touchpad, a free-spinning or high-resolution wheel) come
    // as a stream and move the content at once, as the browser scrolls a page: easing each one over 600 ms kept the
    // content behind the fingers, a visible delay before it started to move
    const glide = perNotch <= 0 || Math.abs(delta) >= perNotch / 2;
    if (glide) this.WheelStepTo(x, y, horizontal);
    else this.ScrollTo(x, y, 0, true);
    // a restarted glide starts at the event, not at its first frame: a fast trackpad swipe sends a notch-sized event
    // before every frame, and a glide drawn at progress 0 on each of them left the content standing still until the
    // events stopped, then it jumped (DrawnUi.Rust dfe36fe). Never before the last frame, at most one frame back.
    if (glide && running.IsRunning) {
      const event = performance.now() * 1_000_000;
      running.StartFrameTimeNanos = running.LastFrameTimeNanos = Math.max(this.Superview?.FrameTimeNanos ?? 0, event - 16_666_667);
    }
    return true;
  }
}
