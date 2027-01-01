import { Colors, Thickness } from "./Types";
import { StylesCollection } from "./Styles";
// the "full" build: same API plus Skottie (SkiaLottie) and the paragraph module; +0.9 MB raw over the default build
import CanvasKitInit from "canvaskit-wasm/bin/full/canvaskit.js";
import type { CanvasKit, Font, Typeface, TypefaceFontProvider } from "canvaskit-wasm";
import wasmUrl from "canvaskit-wasm/bin/full/canvaskit.wasm?url";

/** Mirrors DrawnUi.Net IFontCollection: fonts.AddFont(source, alias[, weight]), plus the Blazor-head AddSymbols/AddEmojis. */
export class FontCollection {
  /** Where the shipped subset fonts are served from (the demo copies them to public/fonts). */
  static ContentRoot = "fonts/";
  readonly Fonts: { Source: string; Alias: string; Weight: number }[] = [];

  /** Noto Sans Math + Symbols 2 subsets as "FontSymbols" / "FontSymbols2" (arrows, math, misc symbols) — DrawnUi.Blazor AddSymbols. */
  AddSymbols(): FontCollection {
    return this.AddFont(FontCollection.ContentRoot + "NotoSansMathSymbols-Subset.ttf", "FontSymbols")
      .AddFont(FontCollection.ContentRoot + "NotoSansSymbols2-Subset.ttf", "FontSymbols2");
  }

  /** Noto Color Emoji subset (faces, hands, skin tones and a few objects) as "FontEmoji" — DrawnUi.Blazor AddEmojis. */
  AddEmojis(): FontCollection {
    return this.AddFont(FontCollection.ContentRoot + "NotoColorEmoji-Subset.ttf", "FontEmoji");
  }
  /** Registers a face under an alias; weight 100..900 lets FontWeight / FontAttributes=Bold pick the right file. */
  AddFont(source: string, alias: string, weight = 400): FontCollection {
    this.Fonts.push({ Source: source, Alias: alias, Weight: weight });
    return this;
  }
}

/** Mirrors DrawnUi.Net DrawnUiBuilder: Super.UseDrawnUi().ConfigureFonts(...).ConfigureStyles(...).BuildAsync(). */
export class DrawnUiBuilder {
  private readonly fonts = new FontCollection();

  ConfigureFonts(configure: (fonts: FontCollection) => void): DrawnUiBuilder {
    configure(this.fonts);
    return this;
  }

  /**
   * Mirrors DrawnUi.Net ConfigureStyles: property defaults per control type, applied to every control unless the app
   * sets that property itself. The usual one, same as the .NET Blazor / Fiddle hosts:
   * `styles.AddStyle({ TargetType: SkiaLabel, ApplyToDerivedTypes: true, Setters: { FontFamily: "FontText" } })`.
   */
  ConfigureStyles(configure: (styles: StylesCollection) => void): DrawnUiBuilder {
    configure(new StylesCollection());
    return this;
  }

  /** Loads CanvasKit + registered fonts. Must complete before the first Canvas is created. */
  async BuildAsync(): Promise<void> {
    Super.CK = await CanvasKitInit({ locateFile: () => wasmUrl });
    const loaded = new Map<string, Typeface>(); // same file registered twice = one face
    for (const f of this.fonts.Fonts) {
      let face = loaded.get(f.Source);
      if (!face) {
        const data = await (await fetch(Super.ResolveAssetUrl(f.Source))).arrayBuffer();
        face = Super.LoadFace(data);
        if (!face) throw new Error(`DrawnUi: cannot load font '${f.Source}'`);
        loaded.set(f.Source, face);
      }
      let weights = Super.Fonts.get(f.Alias);
      if (!weights) { weights = new Map(); Super.Fonts.set(f.Alias, weights); }
      weights.set(f.Weight, face);
      Super.DefaultTypeface ??= face;
      if (!Super.DefaultFontAlias) Super.DefaultFontAlias = f.Alias;
    }
    Super.SkiaDefaultTypeface ??= Super.CK.Typeface.GetDefault() ?? undefined;
    Super.DefaultTypeface ??= Super.SkiaDefaultTypeface;
  }
}

/** Mirrors DrawnUi static Super: global engine state. */

export class Super {
  // ---- insets (C# Super.Insets / InsetsChanged): the browser's safe area from env(safe-area-inset-*) ----
  private static insets?: Thickness;
  private static insetsProbe?: HTMLDivElement;
  private static readonly insetsChanged = new Set<() => void>();
  /** Safe-area insets in CSS px (points), measured once and on resize; zero outside a browser. */
  static get Insets(): Thickness {
    if (!Super.insets) Super.MeasureInsets();
    return Super.insets ?? Thickness.Zero;
  }
  /** Subscribe to inset changes (orientation / resize); returns the unsubscribe. */
  static OnInsetsChanged(handler: () => void): () => void { Super.insetsChanged.add(handler); return () => Super.insetsChanged.delete(handler); }
  static MeasureInsets(): void {
    if (typeof document === "undefined") { Super.insets = Thickness.Zero; return; }
    let probe = Super.insetsProbe;
    if (!probe) {
      probe = document.createElement("div");
      probe.style.cssText = "position:fixed;left:0;top:0;width:0;height:0;visibility:hidden;pointer-events:none;padding:env(safe-area-inset-top) env(safe-area-inset-right) env(safe-area-inset-bottom) env(safe-area-inset-left);";
      document.body.appendChild(probe);
      Super.insetsProbe = probe;
      window.addEventListener("resize", () => Super.MeasureInsets());
    }
    const cs = getComputedStyle(probe);
    const next = new Thickness(parseFloat(cs.paddingLeft) || 0, parseFloat(cs.paddingTop) || 0, parseFloat(cs.paddingRight) || 0, parseFloat(cs.paddingBottom) || 0);
    const prev = Super.insets;
    Super.insets = next;
    if (prev && (prev.Left !== next.Left || prev.Top !== next.Top || prev.Right !== next.Right || prev.Bottom !== next.Bottom)) for (const h of [...Super.insetsChanged]) h();
  }

  /** CanvasKit instance, valid after BuildAsync(). */
  static CK: CanvasKit;
  /** Registered typefaces by alias (FontFamily) and weight. */
  static readonly Fonts = new Map<string, Map<number, Typeface>>();
  /** First registered font, or CanvasKit's built-in one. */
  static DefaultTypeface?: Typeface;
  /**
   * App-wide opt-in (drawnui-cross 6ar): a control without a `Tooltip` shows its `AccessibilityHint` as tooltip, else its
   * `AccessibilityLabel` when it shows no text of its own, so icon buttons get their screen-reader name as tooltip.
   */
  static TooltipsFromAccessibility = false;
  /** Look and timing of the tooltips (a `TooltipStyle`), for every canvas without its own. Read when a tooltip is built. */
  static TooltipStyle?: import("./Tooltips").TooltipStyleLike;
  /** CanvasKit's built-in face: what an empty FontFamily resolves to, like C# SKTypeface.CreateDefault(). */
  static SkiaDefaultTypeface?: Typeface;
  private static readonly fontCache = new Map<string, Font>();

  /** Every face loaded from data, each under a family of its own: the paragraph module shapes text with them (`Shaping`). */
  static ShapingFonts?: TypefaceFontProvider;
  private static readonly shapingFamilyOfFace = new Map<Typeface, string>();
  private static readonly shapingFamilyOfFont = new WeakMap<Font, string>();

  /**
   * A face from font file data, also usable for shaping (complex scripts, emoji sequences, right to left). Register fonts
   * by alias with `Super.Fonts` / ConfigureFonts; this only makes the face. Undefined when the data is no font.
   */
  static LoadFace(data: ArrayBuffer | Uint8Array): Typeface | undefined {
    const CK = Super.CK;
    Super.ShapingFonts ??= CK.TypefaceFontProvider.Make();
    const family = `drawnui-shaping-${Super.shapingFamilyOfFace.size}`;
    Super.ShapingFonts.registerFont(data, family);
    const face = Super.ShapingFonts.matchFamilyStyle(family, { weight: CK.FontWeight.Normal, width: CK.FontWidth.Normal, slant: CK.FontSlant.Upright });
    if (face) { Super.shapingFamilyOfFace.set(face, family); return face; }
    return CK.Typeface.MakeFreeTypeFaceFromData(data instanceof Uint8Array ? data.slice().buffer : data) ?? undefined;
  }

  /** The shaping family of a font made by GetFont, undefined for faces without shaping data (CanvasKit's built-in face). */
  static ShapingFamilyOf(font: Font): string | undefined { return Super.shapingFamilyOfFont.get(font); }
  /** Any shaping family (the bidirectional pass needs one, its font does not matter). */
  static AnyShapingFamily(): string | undefined { for (const f of Super.shapingFamilyOfFace.values()) return f; return undefined; }

  static UseDrawnUi(): DrawnUiBuilder { return new DrawnUiBuilder(); }

  /** C# Super.SetClipboardText: puts text on the clipboard (selection copies go through it; replace it to observe or redirect them). */
  static SetClipboardText: (text: string) => void = (text) => { void navigator.clipboard?.writeText(text).catch(() => {}); };
  /** C# Super.OpenLink: opens an address in a new browser tab (noopener: the opened page gets no handle on this one). */
  static OpenLink(url: string): void { window.open(url, "_blank", "noopener"); }

  // ---- fullscreen (C# Super.SetFullscreen / IsFullscreen / FullscreenChanged, DrawnUi.Rust b2503af) ----
  private static fullscreenListening = false;
  private static fullscreenState = false;
  private static readonly fullscreenChanged = new Set<(on: boolean) => void>();
  /** The page is fullscreen now (also when the user or the browser made it so). */
  static get IsFullscreen(): boolean {
    if (typeof document === "undefined") return false;
    return !!(document.fullscreenElement ?? (document as { webkitFullscreenElement?: Element | null }).webkitFullscreenElement);
  }
  /**
   * Runs once per change of the page's fullscreen state: SetFullscreen, the browser's Esc and its own controls alike
   * (C# Super.FullscreenChanged). Returns the unsubscribe.
   */
  static OnFullscreenChanged(handler: (on: boolean) => void): () => void {
    Super.ListenFullscreen();
    Super.fullscreenChanged.add(handler);
    return () => Super.fullscreenChanged.delete(handler);
  }
  /**
   * The page fills the screen (true) or leaves it (false). Call it from a tap or a key handler: browsers allow it only
   * right after user input. A refused request (no user input, a browser without the API such as iPhone Safari) logs a
   * warning and leaves IsFullscreen as the page really is.
   */
  static SetFullscreen(on: boolean): void {
    if (typeof document === "undefined") return;
    Super.ListenFullscreen();
    if (on === Super.IsFullscreen) return;
    type Webkit = { webkitRequestFullscreen?: () => Promise<void> | void; webkitExitFullscreen?: () => Promise<void> | void };
    const page = document.documentElement as HTMLElement & Webkit;
    const call = on ? (page.requestFullscreen ?? page.webkitRequestFullscreen) : (document.exitFullscreen ?? (document as Document & Webkit).webkitExitFullscreen);
    const refused = (e: unknown) => { console.warn("DrawnUi fullscreen request refused", e); Super.ReportFullscreen(); };
    if (!call) { refused("not supported by this browser"); return; }
    try {
      const done = on ? call.call(page) : call.call(document);
      if (done && typeof (done as Promise<void>).catch === "function") (done as Promise<void>).catch(refused);
    } catch (e) { refused(e); }
  }
  private static ListenFullscreen(): void {
    if (Super.fullscreenListening || typeof document === "undefined") return;
    Super.fullscreenListening = true;
    Super.fullscreenState = Super.IsFullscreen;
    const changed = () => Super.ReportFullscreen();
    document.addEventListener("fullscreenchange", changed);
    document.addEventListener("webkitfullscreenchange", changed);
  }
  /** Raises FullscreenChanged when the page's state differs from the last one reported: once per change. */
  private static ReportFullscreen(): void {
    const now = Super.IsFullscreen;
    if (now === Super.fullscreenState) return;
    Super.fullscreenState = now;
    for (const h of [...Super.fullscreenChanged]) h(now);
  }

  /** Master switch: false makes every control render uncached (DrawnUi Super.CacheEnabled). */
  static CacheEnabled = true;

  /**
   * Skia GPU resource cache of each accelerated canvas (DrawnUi Super.GpuResourceCacheBytes): -1 (default) = 12 screens
   * of the canvas's 4-byte pixels, never below Skia's own 256 MB, so cached images fit and are not uploaded again every
   * frame; 0 = Skia's default; above 0 = that many bytes. Read when a canvas makes or resizes its surface.
   */
  static GpuResourceCacheBytes = -1;

  /** The budget Super.GpuResourceCacheBytes gives a canvas of `w` x `h` device pixels. */
  static GpuResourceCacheBudget(w: number, h: number): number {
    const v = Super.GpuResourceCacheBytes, skia = 256 * 1024 * 1024;
    return v > 0 ? v : v === 0 ? skia : Math.max(skia, w * h * 48);
  }

  /**
   * Address every engine loader fetches a source from (images, sprites, fonts, SVG, GIF, Lottie, shaders); caches
   * stay keyed by the source itself. Web-only, no C# counterpart. Default: a file listed in
   * `globalThis.DrawnUiAssetStamps` (written into index.html by the `drawnUiAssetStamps()` Vite plugin) gets
   * `?v=<content hash>`, so a browser never keeps an old copy of a changed file. Replace it to map sources elsewhere.
   */
  static ResolveAssetUrl = (source: string): string => {
    const stamps = (globalThis as { DrawnUiAssetStamps?: Record<string, string> }).DrawnUiAssetStamps;
    if (!stamps) return source;
    const q = source.indexOf("?");
    const v = stamps[(q < 0 ? source : source.slice(0, q)).replace(/^\.?\//, "")];
    return v ? `${source}${q < 0 ? "?" : "&"}v=${v}` : source;
  };

  private static readonly colorCache = new Map<string, Float32Array>();

  /**
   * Color string -> CanvasKit color. Hex follows the MAUI/DrawnUi convention: #RGB, #ARGB, #RRGGBB, #AARRGGBB
   * (alpha FIRST — CSS puts it last, CanvasKit's own parser would read "#22FFFFFF" as opaque cyan).
   * rgb()/rgba() strings are passed to CanvasKit as is.
   */
  private static readonly namedColors = new Map<string, string>(Object.entries(Colors).map(([k, v]) => [k.toLowerCase(), v]));
  static ParseColor(color: string): Float32Array {
    let c = Super.colorCache.get(color);
    if (c) return c;
    const text = Super.namedColors.get(color.toLowerCase()) ?? color; // MAUI color names, any case, as .NET reads them
    if (text.startsWith("#")) {
      let h = text.slice(1);
      if (h.length === 3 || h.length === 4) h = [...h].map((ch) => ch + ch).join("");
      let a = 1, rgb = h;
      if (h.length === 8) { a = parseInt(h.slice(0, 2), 16) / 255; rgb = h.slice(2); }
      const r = parseInt(rgb.slice(0, 2), 16) / 255, g = parseInt(rgb.slice(2, 4), 16) / 255, b = parseInt(rgb.slice(4, 6), 16) / 255;
      c = Super.CK.Color4f(r, g, b, a);
    } else {
      c = Super.CK.parseColorString(text);
    }
    Super.colorCache.set(color, c);
    return c;
  }

  /** Typeface for an alias at a weight: exact, else the nearest registered weight, else the default face. */
  /** Alias of the first registered font: what an empty FontFamily resolves to (weights included). */
  static DefaultFontAlias = "";

  static GetTypeface(alias?: string, weight = 0): Typeface | null {
    return Super.ResolveTypeface(alias, weight).Typeface;
  }

  /** Nearest registered weight of the alias (empty alias = the first registered family); reports the weight actually used. */
  private static ResolveTypeface(alias: string | undefined, weight: number): { Typeface: Typeface | null; Weight: number } {
    // No family: the Skia built-in face, like C# SkiaFontManager.GetFont("") -> SKTypeface.CreateDefault(). An app that
    // wants its own font everywhere registers it as a style default (ConfigureStyles), exactly as the .NET hosts do.
    if (!alias) return { Typeface: Super.SkiaDefaultTypeface ?? Super.DefaultTypeface ?? null, Weight: 400 };
    const weights = Super.Fonts.get(alias);
    const target = weight > 0 ? weight : 400;
    if (weights && weights.size > 0) {
      if (weights.has(target)) return { Typeface: weights.get(target)!, Weight: target };
      let best: number | undefined;
      for (const w of weights.keys()) if (best === undefined || Math.abs(w - target) < Math.abs(best - target)) best = w;
      return { Typeface: weights.get(best!)!, Weight: best! };
    }
    return { Typeface: Super.DefaultTypeface ?? null, Weight: 400 };
  }

  /** Shared Font (typeface + pixel size + synthetic italic), cached across all labels. */
  static GetFont(alias: string, weight: number, italic: boolean, sizePx: number): Font {
    const key = `${alias}|${weight}|${italic ? 1 : 0}|${sizePx}`;
    let font = Super.fontCache.get(key);
    if (!font) {
      const resolved = Super.ResolveTypeface(alias, weight);
      font = new Super.CK.Font(resolved.Typeface, sizePx);
      font.setSubpixel(true);
      // unhinted advances: the same text widths on every platform and engine (drawnui-cross 6f, DrawnUi.Rust fonts.rs)
      font.setLinearMetrics(true);
      if (italic) font.setSkewX(-0.25);
      // no bold face registered: synthetic bold, like C# Font.Embolden = IsBold
      if (weight >= 600 && resolved.Weight < 600) font.setEmbolden(true);
      const family = resolved.Typeface ? Super.shapingFamilyOfFace.get(resolved.Typeface) : undefined;
      if (family) Super.shapingFamilyOfFont.set(font, family);
      Super.fontCache.set(key, font);
    }
    return font;
  }
}
