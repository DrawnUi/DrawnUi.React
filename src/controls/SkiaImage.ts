import type { Blender, ColorFilter, Image, ImageFilter, Shader } from "canvaskit-wasm";
import { CanvasLeaveWatchers, type DrawingContext, SkiaControl } from "../core/SkiaControl";
import { type LoadPriority, SkiaImageManager } from "../core/SkiaImageManager";
import { Super } from "../core/Super";
import { type Color, Colors, type DrawImageAlignment, SKRect, ScaledSize, type TransformAspect } from "../core/Types";
import { type BlendMode, type SkiaImageEffect, SkiaImageEffects } from "../core/ImageEffects";

/**
 * Mirrors DrawnUi SkiaImage: async Source -> decoded image, drawn into DrawingRect with Aspect
 * (default AspectCover = fill and crop) and alignment. Content larger than the box is clipped.
 */
export class SkiaImage extends SkiaControl {
  /** How the picture fits the control. Default: AspectCover, fills it and crops. */
  Aspect: TransformAspect = "AspectCover";
  /** Horizontal place of the picture when it does not fill the width. Default: Center. */
  HorizontalAlignment: DrawImageAlignment = "Center";
  /** Vertical place of the picture when it does not fill the height. Default: Center. */
  VerticalAlignment: DrawImageAlignment = "Center";

  // ---- effects (DrawnUi SkiaImage: AddEffect + parameters, same defaults) ----
  AddEffect: SkiaImageEffect = "None";
  /** Color for the Tint effect. */
  ColorTint: Color = Colors.Transparent;
  /** How the tint color blends with the picture. Default: SrcIn. */
  EffectBlendMode: BlendMode = "SrcIn";
  /** For the Darken effect: the share of black added, 0 = as it is, 1 = black. Default: 0.2. */
  Darken = 0.2;
  /** For the Lighten effect: the share of white added, 0 = as it is, 1 = white. Default: 0.2. */
  Lighten = 0.2;
  /** Amount for the Contrast effect. 1 = unchanged. */
  Contrast = 1;
  /** Amount for the Brightness effect. 1 = unchanged. */
  Brightness = 1;
  /** Amount for the Gamma effect. 1 = unchanged. */
  Gamma = 1;
  /** Blur sigma (points); 0 = off. */
  Blur = 0;
  /** Amount for the Saturation effect. 0 = gray. */
  Saturation = 0;
  /** Horizontal zoom of the picture inside the control. 1 = unchanged. */
  ZoomX = 1;
  /** Vertical zoom of the picture inside the control. 1 = unchanged. */
  ZoomY = 1;
  /** Points, shifts the drawn image inside the box. */
  HorizontalOffset = 0;
  /** Points, shifts the drawn image up or down inside the box. */
  VerticalOffset = 0;

  /**
   * Your own CanvasKit filters, with PaintImageFilter. The color filter is used instead of AddEffect, the image filter
   * instead of Blur. You create them and delete them.
   */
  PaintColorFilter?: ColorFilter;
  /** Your own CanvasKit image filter, used instead of Blur. You create it and delete it. */
  PaintImageFilter?: ImageFilter;

  /** C# PaintColorFilter selection (null = no filter). */
  /** The Gamma effect: the exact curve, set on the paint as a blender (C# table color filter). */
  protected CreateBlender(): Blender | null {
    return this.AddEffect === "Gamma" && !this.PaintColorFilter && this.Gamma >= 0 ? SkiaImageEffects.GammaBlender(this.Gamma) : null;
  }

  protected CreateColorFilter(): ColorFilter | null {
    if (this.PaintColorFilter) return null; // custom filter applied as is
    switch (this.AddEffect) {
      case "Tint": return this.ColorTint !== Colors.Transparent ? SkiaImageEffects.Tint(this.ColorTint, this.EffectBlendMode) : null;
      case "Darken": return this.Darken !== 0 ? SkiaImageEffects.Darken(this.Darken) : null;
      case "BlackAndWhite": return SkiaImageEffects.Grayscale();
      case "Grayscale": return SkiaImageEffects.Grayscale2();
      case "Pastel": return SkiaImageEffects.Pastel();
      case "Lighten": return this.Lighten !== 0 ? SkiaImageEffects.Lighten(this.Lighten) : null;
      case "Sepia": return SkiaImageEffects.Sepia();
      case "InvertColors": return SkiaImageEffects.InvertColors();
      case "Gamma": return null; // drawn with CreateBlender
      case "Contrast": return this.Contrast >= 1 ? SkiaImageEffects.Contrast(this.Contrast) : null;
      case "Saturation": return this.Saturation >= 0 ? SkiaImageEffects.Saturation(this.Saturation) : null;
      case "Brightness": return this.Brightness >= 1 ? SkiaImageEffects.Brightness(this.Brightness - 1) : null; // 1 = as it is, 1.2 = 20% of white added
      case "TSL": return this.BackgroundColor && this.BackgroundColor !== Colors.Transparent ? SkiaImageEffects.TintSL(this.BackgroundColor, this.Saturation, this.Brightness, this.EffectBlendMode) : null;
      case "Recolor": return this.ColorTint !== Colors.Transparent ? SkiaImageEffects.Recolor(this.ColorTint, this.Contrast) : null;
      case "HSL": return this.BackgroundColor && this.BackgroundColor !== Colors.Transparent ? SkiaImageEffects.HSL(this.Gamma, this.Saturation, this.Brightness, this.EffectBlendMode) : null;
      default: return null; // None, Custom (PaintColorFilter)
    }
  }

  /** Fired after the image decoded and the control invalidated. */
  Success?: (sender: SkiaImage, source: string) => void;
  /** Called when the picture could not be loaded. */
  Error?: (sender: SkiaImage, error: Error) => void;

  /** Decoded image currently shown. */
  LoadedSource?: Image;
  /** C# ImageBitmap: show an already decoded image (shared, not owned) instead of loading a Source. */
  get ImageBitmap(): Image | undefined { return this.LoadedSource; }
  set ImageBitmap(image: Image | undefined) {
    if (this.LoadedSource === image) return;
    this.loadGeneration++; this.IsLoading = false;
    this.Show(image);
    this.Update();
  }

  /**
   * Shows an image: the control holds it while it draws it (the image manager never deletes an image a control holds,
   * and deletes a copy of its own once the control lets it go: SkiaImageManager.Hold / Free).
   */
  private Show(image: Image | undefined): void {
    if (this.LoadedSource === image) return;
    const old = this.LoadedSource;
    this.LoadedSource = image;
    SkiaImageManager.Instance.Hold(image);
    SkiaImageManager.Instance.Free(old);
  }
  /** True while the picture loads. */
  IsLoading = false;
  /** Where the scaled image was drawn last frame, canvas pixels. */
  DisplayRect: SKRect = SKRect.Empty;
  /** Scale applied to the source per axis at the last measure/draw (DrawnUi AspectScale). */
  AspectScale = { X: 0, Y: 0 };

  /** Which pictures load first when many are waiting. */
  LoadPriority: LoadPriority = "Normal";

  private source = "";
  private loadGeneration = 0;
  /** Cancels the load of the source shown before: a recycled cell's old picture leaves the queue or stops downloading. */
  private loadCancel?: AbortController;

  /**
   * Retries after a failed load (DrawnUI for Rust `retry_loading`): 0 = none, N = up to N tries after the first
   * failure, -1 = until the source changes. Waits from each failure: 1 s, 4 s, 15 s, then 15 s. Every control showing
   * the same source shares one timer and one request. The browser's `online` event reloads every failed image whatever
   * this value. Error is raised once per failed try.
   */
  RetryLoading = 1;
  /** The last try of the current source failed. */
  HasError = false;

  /** URL of the image; setting it starts loading, the control redraws when the image arrives. */
  get Source(): string { return this.source; }
  set Source(value: string) {
    if (this.source === value) return;
    if (this.source) ImageRetries.Leave(this.source, this);
    this.source = value;
    this.Load();
  }

  /** Left its canvas with a failed load: out of the retries; drawn again, it tries once more. */
  private retryParked = false;
  override OnLeftCanvas(): void {
    if (!this.source) return;
    ImageRetries.Leave(this.source, this);
    this.retryParked = this.HasError;
  }

  /** @internal Loads the current source again (a retry, the network back). */
  Reload(): void { if (this.source && !this.IsDisposed) this.Load(); }

  private Failed(value: string, generation: number, error: Error): void {
    if (generation !== this.loadGeneration || this.IsDisposed) return;
    this.IsLoading = false;
    this.HasError = true;
    this.Error?.(this, error);
    ImageRetries.Failed(value, this);
  }

  private Load(): void {
    const value = this.source;
    this.HasError = false;
    const generation = ++this.loadGeneration;
    this.loadCancel?.abort(); this.loadCancel = undefined;
    this.Show(undefined);
    if (!value) { this.IsLoading = false; this.Update(); return; }
    this.IsLoading = true;
    const cancel = this.loadCancel = new AbortController();
    SkiaImageManager.Instance.LoadImageManagedAsync(value, cancel.signal, this.LoadPriority).then((image) => {
      if (generation !== this.loadGeneration || this.IsDisposed) {
        // a load nobody shows: a copy of its own goes at once, a shared image stays in the cache
        SkiaImageManager.Instance.Hold(image); SkiaImageManager.Instance.Free(image);
        return;
      }
      if (!image) { this.Failed(value, generation, new Error(`DrawnUi: cannot load image '${value}'`)); return; }
      this.IsLoading = false;
      ImageRetries.Loaded(value, this);
      this.Show(image);
      this.Update();
      this.Success?.(this, value);
    }, (e) => {
      if (cancel.signal.aborted) return; // this control let the load go (another source, disposed)
      this.Failed(value, generation, e instanceof Error ? e : new Error(String(e)));
    });
  }

  /** Port of DrawnUi SkiaControl.RescaleAspect: per-axis scale to apply to (width, height) inside dest. */
  static RescaleAspect(width: number, height: number, dest: SKRect, stretch: TransformAspect): { X: number; Y: number } {
    let aspectX = 1, aspectY = 1;
    const s1 = dest.Width / width;
    const s2 = dest.Height / height;
    switch (stretch) {
      case "None": break;
      case "Fit":
        aspectX = dest.Width < width ? dest.Width / width : 1;
        aspectY = dest.Height < height ? dest.Height / height : 1;
        break;
      case "Fill":
        aspectX = width < dest.Width ? s1 : 1;
        aspectY = height < dest.Height ? s2 : 1;
        break;
      case "FitFill":
        aspectX = width < dest.Width ? s1 : 1;
        aspectY = height < dest.Height ? s2 : 1;
        if (width * aspectX > dest.Width || height * aspectY > dest.Height) {
          aspectX = dest.Width < width ? dest.Width / width : 1;
          aspectY = dest.Height < height ? dest.Height / height : 1;
        }
        break;
      case "Cover": aspectX = s1; aspectY = s2; break;
      case "AspectCover": aspectX = aspectY = Math.max(s1, s2); break;
      case "AspectFill": aspectX = aspectY = width < dest.Width ? Math.max(s1, s2) : 1; break;
      case "AspectFit": aspectX = aspectY = Math.min(s1, s2); break;
      case "AspectFitFill":
        aspectX = aspectY = width < dest.Width ? Math.max(s1, s2) : 1;
        if (width * aspectX > dest.Width || height * aspectY > dest.Height) aspectX = aspectY = Math.min(s1, s2);
        break;
      case "Tile": break; // natural size, repeated over the destination when drawn
    }
    return { X: aspectX, Y: aspectY };
  }

  /** Port of DrawnUi CalculateDisplayRect: places a (bmpWidth x bmpHeight) box inside dest by alignment. */
  static CalculateDisplayRect(dest: SKRect, bmpWidth: number, bmpHeight: number, horizontal: DrawImageAlignment, vertical: DrawImageAlignment): SKRect {
    let x = 0, y = 0;
    if (horizontal === "Center") x = (dest.Width - bmpWidth) / 2;
    else if (horizontal === "End") x = dest.Width - bmpWidth;
    if (vertical === "Center") y = (dest.Height - bmpHeight) / 2;
    else if (vertical === "End") y = dest.Height - bmpHeight;
    return SKRect.Create(dest.Left + x, dest.Top + y, bmpWidth, bmpHeight);
  }

  /**
   * DrawnUi sizing: a finite box is taken as is; an unbounded axis follows the source aspect from the
   * bounded one; with nothing loaded or nothing bounded the image measures empty.
   */
  protected override MeasureAbsolute(widthConstraint: number, heightConstraint: number, scale: number): ScaledSize {
    const img = this.LoadedSource;
    let w = widthConstraint, h = heightConstraint;
    // nothing loaded: the box it is offered (C# OnMeasuring), an unbounded side 0
    if (!img) { this.AspectScale = { X: 0, Y: 0 }; return ScaledSize.FromPixels(isFinite(w) ? w : 0, isFinite(h) ? h : 0, scale); }
    const iw = img.width(), ih = img.height();
    if (!isFinite(w) && isFinite(h)) w = h * iw / ih;
    else if (!isFinite(h) && isFinite(w)) h = w * ih / iw;
    if (!isFinite(w) || !isFinite(h) || iw <= 0 || ih <= 0) { this.AspectScale = { X: 0, Y: 0 }; return ScaledSize.FromPixels(0, 0, scale); }
    // C# OnMeasuring / DrawnUi.Rust: an auto-sized side is the bitmap's pixels scaled by the aspect for this box, never
    // more than the box (a Fill or requested side still takes its box in Measure)
    const s = SkiaImage.RescaleAspect(iw, ih, SKRect.Create(0, 0, w, h), this.Aspect);
    this.AspectScale = s;
    return ScaledSize.FromPixels(Math.min(iw * s.X, w), Math.min(ih * s.Y, h), scale);
  }

  protected override Paint(ctx: DrawingContext): void {
    if (this.retryParked) { this.retryParked = false; if (this.HasError) this.Reload(); }
    const img = this.LoadedSource;
    if (!img) return;
    const dest = ctx.Destination;
    const scaled = SkiaImage.RescaleAspect(img.width(), img.height(), dest, this.Aspect);
    this.AspectScale = scaled;
    let display = SkiaImage.CalculateDisplayRect(dest, img.width() * scaled.X, img.height() * scaled.Y, this.HorizontalAlignment, this.VerticalAlignment);
    // ZoomX/ZoomY scale around the center, offsets shift (points)
    const scale = ctx.Scale;
    if (this.ZoomX !== 1 || this.ZoomY !== 1 || this.HorizontalOffset !== 0 || this.VerticalOffset !== 0) {
      const cx = (display.Left + display.Right) / 2 + this.HorizontalOffset * scale, cy = (display.Top + display.Bottom) / 2 + this.VerticalOffset * scale;
      const hw = (display.Width * this.ZoomX) / 2, hh = (display.Height * this.ZoomY) / 2;
      display = new SKRect(cx - hw, cy - hh, cx + hw, cy + hh);
    }
    this.DisplayRect = display;

    const CK = Super.CK;
    const canvas = ctx.Context.Canvas;
    const overflows = this.Blur > 0 || !!this.PaintImageFilter || display.Left < dest.Left || display.Top < dest.Top || display.Right > dest.Right || display.Bottom > dest.Bottom;
    const saved = canvas.save();
    if (overflows) canvas.clipRect(CK.LTRBRect(dest.Left, dest.Top, dest.Right, dest.Bottom), CK.ClipOp.Intersect, true);
    const paint = new CK.Paint();
    paint.setAntiAlias(true);
    const colorFilter = this.CreateColorFilter();
    if (colorFilter) paint.setColorFilter(colorFilter);
    const blender = this.CreateBlender();
    if (blender) paint.setBlender(blender);
    const blur = !this.PaintImageFilter && this.Blur > 0 ? CK.ImageFilter.MakeBlur(this.Blur * scale, this.Blur * scale, CK.TileMode.Mirror, null) : null;
    if (this.PaintImageFilter) paint.setImageFilter(this.PaintImageFilter); else if (blur) paint.setImageFilter(blur);
    if (this.PaintColorFilter) paint.setColorFilter(this.PaintColorFilter);
    if (this.Aspect === "Tile") {
      // C# DrawSourceRegion: the image at its natural size repeats over the whole destination from the aligned copy
      if (!overflows) canvas.clipRect(CK.LTRBRect(dest.Left, dest.Top, dest.Right, dest.Bottom), CK.ClipOp.Intersect, true);
      paint.setShader(this.TileShader(img, display));
      canvas.drawRect(CK.LTRBRect(dest.Left, dest.Top, dest.Right, dest.Bottom), paint);
    } else {
      canvas.drawImageRectOptions(
        img,
        CK.LTRBRect(0, 0, img.width(), img.height()),
        CK.LTRBRect(display.Left, display.Top, display.Right, display.Bottom),
        CK.FilterMode.Linear, CK.MipmapMode.Linear, paint,
      );
    }
    colorFilter?.delete();
    blender?.delete();
    blur?.delete();
    paint.delete();
    canvas.restoreToCount(saved);
  }

  private tileShader?: Shader;
  private tileShaderKey?: { Image: Image; Left: number; Top: number; Width: number; Height: number };
  /** Repeat shader of the image placed at `display`, kept until the image or its placement changes (C# cached fill shader). */
  private TileShader(img: Image, display: SKRect): Shader {
    const k = this.tileShaderKey;
    if (this.tileShader && k && k.Image === img && k.Left === display.Left && k.Top === display.Top && k.Width === display.Width && k.Height === display.Height) return this.tileShader;
    this.tileShader?.delete();
    const CK = Super.CK, M = CK.Matrix;
    const local = M.multiply(M.translated(display.Left, display.Top), M.scaled(display.Width / img.width(), display.Height / img.height()));
    this.tileShader = img.makeShaderOptions(CK.TileMode.Repeat, CK.TileMode.Repeat, CK.FilterMode.Linear, CK.MipmapMode.None, local);
    this.tileShaderKey = { Image: img, Left: display.Left, Top: display.Top, Width: display.Width, Height: display.Height };
    return this.tileShader;
  }

  protected override OnDisposing(): void {
    this.tileShader?.delete(); this.tileShader = undefined; this.tileShaderKey = undefined;
    this.loadGeneration++;
    this.loadCancel?.abort(); this.loadCancel = undefined;
    if (this.source) ImageRetries.Leave(this.source, this);
    this.Show(undefined);
    super.OnDisposing();
  }
}

/** The wait before try `done + 1`: 1 s, 4 s, 15 s, then 15 s. */
const retryDelayMs = (done: number): number => [1000, 4000][done] ?? 15000;

/**
 * Retries of failed image loads (DrawnUI for Rust `Images::retries`): one timer per source, shared by the controls
 * that show it with an error; plus every failed control, reloaded when the browser is back online.
 */
export const ImageRetries = {
  /** Source to { tries made, pending timer, controls waiting for it, controls whose retry is out }. */
  entries: new Map<string, { done: number; timer?: ReturnType<typeof setTimeout>; controls: Set<SkiaImage>; out: Set<SkiaImage> }>(),
  /** Controls whose current source failed: reloaded on `online`. */
  failed: new Set<SkiaImage>(),
  listening: false,

  Failed(source: string, control: SkiaImage): void {
    this.failed.add(control);
    CanvasLeaveWatchers.add(control); // removed from the tree without Dispose: OnLeftCanvas takes it out
    if (!this.listening && typeof window !== "undefined" && typeof window.addEventListener === "function") {
      this.listening = true;
      window.addEventListener("online", () => this.Online());
    }
    let r = this.entries.get(source);
    if (!r) this.entries.set(source, r = { done: 0, controls: new Set(), out: new Set() });
    r.out.delete(control);
    const n = control.RetryLoading;
    if (n < 0 || r.done < n) r.controls.add(control);
    if (r.controls.size === 0) { if (r.out.size === 0) this.Drop(source); return; }
    if (r.timer === undefined) r.timer = setTimeout(() => this.Due(source), retryDelayMs(r.done));
  },

  Due(source: string): void {
    const r = this.entries.get(source);
    if (!r) return;
    r.timer = undefined;
    r.done++;
    const controls = [...r.controls];
    r.controls.clear();
    for (const c of controls) {
      if (c.HasError && c.Source === source && !c.IsDisposed) { r.out.add(c); c.Reload(); }
    }
    if (r.out.size === 0 && r.controls.size === 0) this.Drop(source);
  },

  /** The control moved on from `source` or went: out of its retries at once; the timer goes with its last control. */
  Leave(source: string, control: SkiaImage): void {
    this.failed.delete(control);
    CanvasLeaveWatchers.delete(control);
    const r = this.entries.get(source);
    if (!r) return;
    r.controls.delete(control); r.out.delete(control);
    if (r.controls.size === 0 && r.out.size === 0) this.Drop(source);
  },

  /** The source loaded: its timer goes, and controls still waiting on it with an error take the picture now. */
  Loaded(source: string, control: SkiaImage): void {
    this.failed.delete(control);
    CanvasLeaveWatchers.delete(control);
    const waiting = [...(this.entries.get(source)?.controls ?? [])];
    this.Drop(source);
    for (const c of waiting) if (c !== control && c.HasError && c.Source === source && !c.IsDisposed) c.Reload();
  },

  Drop(source: string): void {
    const r = this.entries.get(source);
    if (r?.timer !== undefined) clearTimeout(r.timer);
    this.entries.delete(source);
  },

  /** The network is back: every image whose load failed asks for its source again. */
  Online(): void {
    const controls = [...this.failed];
    this.failed.clear();
    for (const c of controls) if (c.HasError && !c.IsDisposed) c.Reload();
  },
};
