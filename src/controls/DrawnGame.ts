import { ActionOnTickAnimator } from "../core/Animators";
import { type InputKey, KeyboardManager } from "../core/KeyboardManager";
import { SkiaLayout } from "./SkiaLayout";
import { CanvasLeaveWatchers } from "../core/SkiaControl";

/** What a game loop does while its tab or window is hidden. */
export type GameBackgroundMode = "None" | "Loop";

/**
 * Mirrors DrawnUi.Gaming DrawnGame (SharedGame/DrawnGame.cs + Game.Input.cs): a layout that runs a game loop.
 * `StartLoop()` / `StopLoop()`, override `GameLoop(deltaSeconds)` for the game and `OnKeyDown` / `OnKeyUp` for keys
 * (DOM `event.code` names, e.g. "ArrowLeft", "Space"). The loop is an `ActionOnTickAnimator`, ticked once per drawn
 * frame; started before the game is attached it waits for the first layout, like C#.
 * Not ported: `FrameTimeInterpolator` (C# disables it on BROWSER too, the raw frame delta is used).
 */
export class DrawnGame extends SkiaLayout {
  private appLoop?: ActionOnTickAnimator;
  protected LastFrameTimeNanos = 0;
  private isPaused = false;

  /**
   * While the tab or window is hidden: "None" (default), the game stops with the page's frames and goes on when it shows;
   * "Loop", GameLoop keeps being called on a timer of its own at its usual rate, its delta the real time between calls,
   * with no layout and no drawing (the rest of the page sleeps); shown again, one frame draws the state it reached and the
   * frames go on. Browsers slow timers in hidden tabs, so the calls there come as often as the browser allows.
   */
  AllowInBackground: GameBackgroundMode = "None";
  /** Milliseconds between background calls of GameLoop in "Loop" mode (60 a second). */
  static BackgroundIntervalMs = 1000 / 60;
  private backgroundTimer = 0;
  private readonly onVisibility = () => this.FollowVisibility();
  private visibilityOn = false;

  private readonly onKeyDown = (key: InputKey) => this.OnKeyDown(key);
  private readonly onKeyChar = () => {};
  private readonly onKeyUp = (key: InputKey) => this.OnKeyUp(key);

  private keysOn = false;

  /** The game gets keys while it is on a canvas: from its first layout there until it leaves it. */
  private ListenToKeys(on: boolean): void {
    if (on === this.keysOn) return;
    this.keysOn = on;
    if (on) { KeyboardManager.Subscribe(this.onKeyDown, this.onKeyChar, this.onKeyUp); CanvasLeaveWatchers.add(this); }
    else { KeyboardManager.Unsubscribe(this.onKeyDown, this.onKeyChar, this.onKeyUp); CanvasLeaveWatchers.delete(this); }
  }

  protected override OnLayoutChanged(): void {
    super.OnLayoutChanged();
    if (!this.keysOn && this.Superview) this.ListenToKeys(true);
  }

  override OnLeftCanvas(): void { this.ListenToKeys(false); this.ListenToVisibility(false); }

  private ListenToVisibility(on: boolean): void {
    if (on === this.visibilityOn || typeof document === "undefined") return;
    this.visibilityOn = on;
    if (on) document.addEventListener("visibilitychange", this.onVisibility); else document.removeEventListener("visibilitychange", this.onVisibility);
    if (!on) this.StopBackground();
  }

  /** "Loop": hidden, GameLoop runs on its own timer; shown, the timer stops and a frame draws what it reached. */
  private FollowVisibility(): void {
    const hidden = typeof document !== "undefined" && document.visibilityState === "hidden";
    if (hidden && this.AllowInBackground === "Loop" && this.appLoop?.IsRunning && !this.IsDisposed) {
      if (this.backgroundTimer) return;
      // each call is set for its due time (the one before + the interval), not a fixed delay: a coarse timer (WebKit on
      // Windows rounds 16.7 ms up to ~31) then comes early as often as late and the rate stays 60 a second
      let due = performance.now() + DrawnGame.BackgroundIntervalMs;
      const tick = () => {
        this.backgroundTimer = 0;
        if (document.visibilityState !== "hidden" || !this.appLoop?.IsRunning || this.IsDisposed) return;
        const now = performance.now();
        if (!this.appLoop.IsPaused) this.GameTick(Math.round(now * 1_000_000));
        due = Math.max(due + DrawnGame.BackgroundIntervalMs, now); // a throttled timer does not catch up with a burst
        this.backgroundTimer = setTimeout(tick, Math.max(0, due - performance.now())) as unknown as number;
      };
      this.backgroundTimer = setTimeout(tick, DrawnGame.BackgroundIntervalMs) as unknown as number;
    } else {
      const was = !!this.backgroundTimer;
      this.StopBackground();
      if (was && !hidden) this.Superview?.Update(); // one frame with the state it reached, then the frames go on
    }
  }

  private StopBackground(): void { if (this.backgroundTimer) { clearTimeout(this.backgroundTimer); this.backgroundTimer = 0; } }

  protected override OnDisposing(): void {
    this.ListenToVisibility(false);
    this.ListenToKeys(false);
    this.appLoop?.Dispose();
    this.appLoop = undefined;
    super.OnDisposing();
  }

  protected OnResumed(): void {}
  protected OnPaused(): void {}

  /** Override this for your game. `deltaSeconds` is the time elapsed between the previous frame and this one. */
  GameLoop(_deltaSeconds: number): void {}

  /** Stops the game loop. */
  StopLoop(): void { this.appLoop?.Stop(); this.StopBackground(); }

  /** Starts the game loop. */
  StartLoop(delayMs = 0): void {
    this.appLoop ??= new ActionOnTickAnimator(this, (t) => this.GameTick(t));
    this.LastFrameTimeNanos = 0; // the first frame of a (re)started loop has no previous one: its delta is 0
    this.appLoop.Start(delayMs);
    this.ListenToVisibility(true);
    this.FollowVisibility(); // started in a hidden tab
  }

  /**
   * Internal, override `GameLoop` for your game. Frame time is in nanoseconds. The first frame after StartLoop or
   * Resume gets a delta of 0, not the time since the clock's origin or since the stop (DrawnUi.Rust game_loop).
   */
  protected GameTick(frameTimeNanos: number): void {
    const deltaSeconds = this.LastFrameTimeNanos === 0 ? 0 : (frameTimeNanos - this.LastFrameTimeNanos) / 1_000_000_000;
    this.LastFrameTimeNanos = frameTimeNanos;
    this.GameLoop(deltaSeconds);
  }

  get IsPaused(): boolean { return this.isPaused; }
  set IsPaused(value: boolean) { this.isPaused = value; }

  Pause(): void {
    this.IsPaused = true;
    this.OnPaused();
  }

  Resume(): void {
    this.LastFrameTimeNanos = 0; // the frame clock restarts: the next delta is 0
    this.IsPaused = false;
    this.OnResumed();
  }

  /** Override this to process game keys. */
  OnKeyDown(_key: InputKey): void {}

  /** Override this to process game keys. */
  OnKeyUp(_key: InputKey): void {}
}
