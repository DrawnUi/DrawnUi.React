import { CanvasLeaveWatchers, type DrawingContext, SkiaControl } from "../core/SkiaControl";
import { type GestureEventProcessingInfo, SKPoint, type SkiaGesturesParameters } from "../core/Gestures";
import { Super } from "../core/Super";
import { DefaultAccent, type PrebuiltControlStyle, ResolveControlStyle } from "../core/ControlStyle";
import { type InputKey, KeyboardManager } from "../core/KeyboardManager";
import { TextInputProxy } from "../core/TextInputProxy";
import { type Color, Colors, type DrawTextAlignment, type ReturnType, ScaledSize, type SkiaEditorKeyboard, type SkiaGradient, SKRect, type TextAlignment, Thickness } from "../core/Types";
import { type GlyphBox, type LineBox, SkiaLabel } from "./SkiaLabel";
import { SkiaShape } from "./SkiaShape";

const ParagraphBreak = "\n";

/**
 * Mirrors DrawnUi SkiaEditor: a drawn text input. The text is a SkiaLabel inside a shape with padding, a
 * placeholder label, a blinking caret and a selection overlay painted by the editor; single line
 * (`MaxLines` 1, horizontal scrolling to the caret) or multiline (`MaxLines` != 1, `AutoHeight`). Keys come from
 * the window-level `KeyboardManager` like the DrawnUi.Blazor / Wasm heads (no DOM text input: no IME, no mobile
 * soft keyboard) and are applied by the same stub editing methods (`StubTypeText`, `StubBackspace`, arrows,
 * Home / End, Ctrl+A / C / X / V). Taps place the caret, drags select, a long press selects the word, Enter submits
 * (single line, or multiline with `ReturnType` Send).
 */
export class SkiaEditor extends SkiaShape {
  /** The editor currently holding the keyboard, if any. */
  static Focused?: SkiaEditor;
  static DefaultAccessibilityRole?: string = "textbox";

  /** Called with the new text after every change. */
  TextChanged?: (sender: SkiaEditor, text: string) => void;
  /** Called when the editor gets or loses the keyboard. */
  FocusChanged?: (sender: SkiaEditor, focused: boolean) => void;
  /** Called when the cursor moves. */
  CursorMoved?: (sender: SkiaEditor) => void;
  /** Called with the text when the user presses Enter to submit. */
  TextSubmitted?: (sender: SkiaEditor, text: string) => void;

  // ---- text / look (same names as C#) ----
  private text = "";
  private placeholderText = "";
  /** Color of the placeholder text. */
  PlaceholderColor: Color = "#9AA0A6";
  /** Horizontal place of the placeholder. Default: Start. */
  PlaceholderHorizontalAlignment: DrawTextAlignment = "Start";
  private fontSize = 12;
  private fontFamily = "";
  private fontWeight = 0;
  private textColor: Color = Colors.Black;
  /** Gradient for the text, used instead of TextColor. */
  TextGradient?: SkiaGradient;
  private lineHeight = 1;
  private horizontalTextAlignment: DrawTextAlignment = "Start";
  private verticalTextAlignment: TextAlignment = "Start";
  private maxLines = 1;
  /** A multiline editor grows with its text. Default: false. */
  AutoHeight = false;
  private isPassword = false;
  /** Enter on a multiline editor: Send submits, anything else inserts a line break. */
  ReturnType: ReturnType = "Done";
  /** Kind of keyboard a phone shows, for example Numeric or Email. */
  KeyboardType: SkiaEditorKeyboard = "Default";
  private fontFamilyFallback = "";
  /** Fallback font aliases for glyphs the main font lacks (symbols, emoji), forwarded to the text and placeholder labels. */
  get FontFamilyFallback(): string { return this.fontFamilyFallback; }
  set FontFamilyFallback(v: string) { if (this.fontFamilyFallback !== v) { this.fontFamilyFallback = v ?? ""; this.UpdateLabel(); } }
  /** Lets the browser check spelling. Default: true. */
  IsSpellCheckEnabled = true;
  /** @internal Reserved. The editor shows plain text with full Unicode support. */
  UseMarkdown = false;
  /** @internal Reserved. The editor shows plain text with full Unicode support. */
  UseUnicode = true;
  /** Color of the cursor. Default: Black. */
  CursorColor: Color = Colors.Black;
  /** Shows the cursor while the editor has the keyboard. Default: true. */
  CanShowCursor = true;
  /** Color behind selected text. */
  SelectionColor: Color = "#5590CFFE";
  private cursorPosition = 0;
  /** A caret position was given (by the app, a tap, a selection): focusing keeps it; otherwise focusing puts the caret at the end. */
  private cursorPlaced = false;
  private selectionLength = 0;
  private isFocused = false;
  private controlStyle: PrebuiltControlStyle = "Unset";

  // ---- children ----
  readonly Label = new SkiaLabel();
  private readonly placeholder = new SkiaLabel();
  private scrollX = 0;
  private scrollY = 0;
  /** The caret blinks on a timer, asleep between blinks: no frame runs while it waits (DrawnUi.Rust editor_rules). */
  private blinkTimer = 0;
  private caretVisible = true;
  private subscribed = false;
  private stubSelectionStop = -1;
  private selectionMovingEdge = -1;
  private readonly onKeyDown = (key: InputKey, e: KeyboardEvent) => this.OnKeyDown(key, e);
  private readonly onKeyChar = (ch: string, e: KeyboardEvent) => {
    if (KeyboardManager.IsOwnedByElement(e) || KeyboardManager.IsInputMethodKey(e)) return; // a page control or the IME owns it
    e.preventDefault(); this.StubTypeText(ch);
  };
  private selectionAnchor = -1;
  private dragSelecting = false;
  private styleApplied: Record<string, unknown> = {};
  private layoutVersion = -1;
  private boxes: GlyphBox[] = [];
  /** The glyph box starting at a text index, and the one ending at it. */
  private readonly boxAt = new Map<number, GlyphBox>();
  private readonly boxEnd = new Map<number, GlyphBox>();
  /** Grapheme boundaries of the text, the places a caret may stand. */
  private stops: number[] = [0];
  private stopsText = "";

  constructor() {
    super();
    this.Type = "Rectangle";
    this.UseCache = "Operations";
    this.HorizontalOptions = "Fill";
    this.Padding = new Thickness(12, 8);
    // styled now, as in SkiaButton: UpdateLabel then pushes the editor's own text props over the style, so the text and
    // the placeholder keep one font from the empty field on (C# styles them when they are created)
    this.Label.ApplyInitialStyles(true);
    this.placeholder.ApplyInitialStyles(true);
    this.Label.KeepSpacesOnLineBreaks = true;
    this.Label.NeedsGlyphPositions = true;
    this.Label.LineBreakMode = "NoWrap";
    this.Label.UseCache = "None";
    this.placeholder.UseCache = "None";
    this.placeholder.IsVisible = false;
    this.AddSubView(this.placeholder);
    this.AddSubView(this.Label);
    this.ApplyControlStyleVisuals();
    this.UpdateLabel();
  }

  // ---- properties ----
  get Text(): string { return this.text; }
  set Text(v: string) {
    const normalized = SkiaEditor.NormalizeLineBreaks(v ?? "");
    const value = this.IsMultiline ? normalized : normalized.replace(/\n/g, " ");
    if (this.text === value) return;
    this.text = value;
    if (this.cursorPosition > value.length) this.cursorPosition = value.length;
    if (this.cursorPosition + this.selectionLength > value.length) this.selectionLength = Math.max(0, value.length - this.cursorPosition);
    this.UpdateLabel();
    TextInputProxy.Sync(this);
    this.TextChanged?.(this, value);
  }
  /** Text shown while the editor is empty. */
  get PlaceholderText(): string { return this.placeholderText; }
  set PlaceholderText(v: string) { if (this.placeholderText !== v) { this.placeholderText = v ?? ""; this.UpdateLabel(); } }
  /** Size of the text in points. */
  get FontSize(): number { return this.fontSize; }
  set FontSize(v: number) { if (this.fontSize !== v) { this.fontSize = v; this.UpdateLabel(); } }
  /** Name of a registered font. Empty = the default font. */
  get FontFamily(): string { return this.fontFamily; }
  set FontFamily(v: string) { if (this.fontFamily !== v) { this.fontFamily = v ?? ""; this.UpdateLabel(); } }
  /** Weight of the font, 100 to 900. */
  get FontWeight(): number { return this.fontWeight; }
  set FontWeight(v: number) { if (this.fontWeight !== v) { this.fontWeight = v; this.UpdateLabel(); } }
  /** Color of the text. */
  get TextColor(): Color { return this.textColor; }
  set TextColor(v: Color) { if (this.textColor !== v) { this.textColor = v; this.UpdateLabel(); } }
  /** Height of a line, as a multiple of the font's line height. */
  get LineHeight(): number { return this.lineHeight; }
  set LineHeight(v: number) { if (this.lineHeight !== v) { this.lineHeight = v; this.UpdateLabel(); } }
  /** Horizontal place of the text. Default: Start. */
  get HorizontalTextAlignment(): DrawTextAlignment { return this.horizontalTextAlignment; }
  set HorizontalTextAlignment(v: DrawTextAlignment) { if (this.horizontalTextAlignment !== v) { this.horizontalTextAlignment = v; this.UpdateLabel(); } }
  /** Vertical place of the text inside the editor. */
  get VerticalTextAlignment(): TextAlignment { return this.verticalTextAlignment; }
  set VerticalTextAlignment(v: TextAlignment) { if (this.verticalTextAlignment !== v) { this.verticalTextAlignment = v; this.UpdateLabel(); } }
  /** 1 = single line (default); anything else = multiline, -1 unbounded. */
  get MaxLines(): number { return this.maxLines; }
  set MaxLines(v: number) { if (this.maxLines !== v) { this.maxLines = v; this.UpdateLabel(); } }
  /** Shows dots instead of the letters. */
  get IsPassword(): boolean { return this.isPassword; }
  set IsPassword(v: boolean) { if (this.isPassword !== v) { this.isPassword = v; this.UpdateLabel(); } }
  /** True when MaxLines allows more than one line. */
  get IsMultiline(): boolean { return this.maxLines !== 1; }
  /** True when some text is selected. */
  get HasSelection(): boolean { return this.selectionLength > 0; }
  /** True when Enter submits a multiline editor: ReturnType is Send. */
  get ShouldSubmitOnEnter(): boolean { return this.IsMultiline && this.ReturnType === "Send"; }

  /** Caret index (UTF-16 units) = the left edge of the selection when one exists. */
  get CursorPosition(): number { return this.cursorPosition; }
  /** A position from app code as a whole number: beyond the text (MAX_SAFE_INTEGER, Infinity) is the end, NaN is 0. */
  private static Whole(v: number): number { return Number.isNaN(v) ? 0 : Math.trunc(v); }

  set CursorPosition(v: number) {
    this.cursorPlaced = true;
    const p = Math.max(0, Math.min(this.text.length, SkiaEditor.Whole(v)));
    if (p === this.cursorPosition) return;
    this.cursorPosition = p;
    this.OnCursorMoved();
  }
  /** Number of selected characters. */
  get SelectionLength(): number { return this.selectionLength; }
  set SelectionLength(v: number) {
    const l = Math.max(0, Math.min(this.text.length - this.cursorPosition, SkiaEditor.Whole(v)));
    if (l === this.selectionLength) return;
    this.selectionLength = l;
    this.OnCursorMoved();
  }
  /** Shows the caret for a full half second, then blinks every 500 ms; while the window is inactive no caret, no timer. */
  private StartBlink(): void {
    this.StopBlink();
    const canvas = this.Superview;
    this.caretVisible = canvas?.IsWindowActive !== false;
    if (!this.caretVisible) return;
    this.blinkTimer = window.setInterval(() => { this.caretVisible = !this.caretVisible; this.InvalidateCache(); this.RepaintComposition(); }, 500);
  }
  private StopBlink(): void { if (this.blinkTimer) { clearInterval(this.blinkTimer); this.blinkTimer = 0; } }

  private OnCursorMoved(): void {
    this.ScrollToCaret();
    if (this.isFocused) this.StartBlink(); else this.caretVisible = true;
    TextInputProxy.Sync(this);
    this.CursorMoved?.(this);
    this.InvalidateCache(); this.RepaintComposition();
  }

  /** True while the editor has the keyboard. */
  get IsFocused(): boolean { return this.isFocused; }
  set IsFocused(v: boolean) {
    if (this.isFocused === v) { if (v) TextInputProxy.Refocus(this); return; }
    this.isFocused = v;
    if (v) {
      if (SkiaEditor.Focused && SkiaEditor.Focused !== this) SkiaEditor.Focused.IsFocused = false;
      SkiaEditor.Focused = this;
      // focused with no caret placed (from code, by the keyboard): the caret goes to the end of the text, as a tap after
      // the text does, and the native field takes that position when it attaches (C# 2285b422: typing appends)
      if (!this.cursorPlaced) { this.cursorPlaced = true; this.cursorPosition = this.text.length; this.selectionLength = 0; this.ScrollToCaret(); }
      this.SetFocusNative(true);
      this.StartBlink();
    } else {
      if (SkiaEditor.Focused === this) SkiaEditor.Focused = undefined;
      this.selectionLength = 0;
      this.dragSelecting = false;
      this.stubSelectionStop = -1; this.selectionMovingEdge = -1;
      this.StopBlink();
      this.SetFocusNative(false);
    }
    // the canvas focus follows the editor's own (a press, Tab, code), so a tap elsewhere can end the editing (6ap)
    const canvas = this.Superview;
    if (canvas) { if (v) canvas.ReportFocus(this, this); else if (canvas.FocusedChild === this) canvas.ReportFocus(undefined, this); }
    this.FocusChanged?.(this, v);
    this.NotifyAccessibility();
    this.InvalidateCache(); this.RepaintComposition();
  }

  /** Platform look of the editor. Values you set yourself always win. */
  get ControlStyle(): PrebuiltControlStyle { return this.controlStyle; }
  set ControlStyle(v: PrebuiltControlStyle) { if (this.controlStyle !== v) { this.controlStyle = v; this.ApplyControlStyleVisuals(); this.Update(); } }

  /** C# ApplyControlStyleVisuals: background, corners, border, cursor per style, applied only over values the app has not changed. */
  private ApplyControlStyleVisuals(): void {
    const style = ResolveControlStyle(this.controlStyle);
    const look = style === "Cupertino" ? { bg: "#FFFFFF", corner: 10, stroke: "#C7C7CC", strokeW: 1, cursor: "#007AFF" }
      : style === "Material" ? { bg: "#EFEBF4", corner: 4, stroke: Colors.Transparent, strokeW: 0, cursor: "#2196F3" }
      : style === "Material3" ? { bg: "#E6E0E9", corner: 4, stroke: Colors.Transparent, strokeW: 0, cursor: "#6750A4" }
      : style === "Windows" ? { bg: "#FFFFFF", corner: 2, stroke: "#8A8A8A", strokeW: 1, cursor: "#0078D4" }
      : { bg: "#F2F3F5", corner: 8, stroke: Colors.Transparent, strokeW: 0, cursor: DefaultAccent };
    const apply = <K extends string>(key: K, current: unknown, next: unknown, set: () => void) => {
      if (!(key in this.styleApplied) || this.styleApplied[key] === current) { set(); this.styleApplied[key] = next; }
    };
    apply("bg", this.BackgroundColor, look.bg, () => { this.BackgroundColor = look.bg; });
    apply("corner", this.CornerRadius, look.corner, () => { this.CornerRadius = look.corner; });
    apply("stroke", this.StrokeColor, look.stroke, () => { this.StrokeColor = look.stroke; });
    apply("strokeW", this.StrokeWidth, look.strokeW, () => { this.StrokeWidth = look.strokeW; });
    apply("cursor", this.CursorColor, look.cursor, () => { this.CursorColor = look.cursor; });
  }

  // ---- label ----
  private static NormalizeLineBreaks(v: string): string { return v.replace(/\r\n/g, "\n").replace(/\r/g, "\n").replace(/\u2029/g, ParagraphBreak); }

  /** C# UpdateLabel: pushes the editor's text props into the content and placeholder labels. */
  UpdateLabel(): void {
    let display = this.isPassword && this.text ? "•".repeat(this.text.length) : this.text;
    if (display.length === 0 || (this.IsMultiline && display.endsWith(ParagraphBreak))) display += "\u200B"; // C#: keeps the empty (last) line for the caret
    const l = this.Label;
    l.Text = display; l.FontFamily = this.fontFamily; l.FontFamilyFallback = this.fontFamilyFallback; l.FontSize = this.fontSize; l.TextColor = this.textColor; l.FontWeight = this.fontWeight;
    l.FillGradient = this.TextGradient; l.HorizontalTextAlignment = this.horizontalTextAlignment; l.VerticalTextAlignment = this.verticalTextAlignment; l.LineHeight = this.lineHeight;
    l.MaxLines = -1; l.LineBreakMode = this.IsMultiline ? "WordWrap" : "NoWrap"; l.HorizontalOptions = this.IsMultiline ? "Fill" : "Start";
    const p = this.placeholder;
    p.Text = this.placeholderText; p.TextColor = this.PlaceholderColor; p.HorizontalTextAlignment = this.PlaceholderHorizontalAlignment; p.FontFamily = this.fontFamily; p.FontFamilyFallback = this.fontFamilyFallback; p.FontSize = this.fontSize; p.FontWeight = this.fontWeight; p.LineHeight = this.lineHeight;
    p.MaxLines = this.IsMultiline ? -1 : 1; p.HorizontalOptions = "Fill";
    p.IsVisible = this.text.length === 0 && this.placeholderText.length > 0;
    this.Update();
  }

  /** Visual height of one line in points (C# GetSingleLineHeightPts). */
  GetSingleLineHeightPts(): number {
    const scale = this.RenderingScale || 1;
    const px = this.Label.MeasuredLineHeight || this.placeholder.MeasuredLineHeight;
    if (px > 0) return Math.ceil(px / scale);
    return Math.ceil((this.fontSize > 0 ? this.fontSize : 20) * 1.2 * Math.max(this.lineHeight, 1));
  }

  // ---- layout ----
  private Inner(rect: SKRect, scale: number): SKRect {
    const p = this.Padding;
    return new SKRect(rect.Left + p.Left * scale, rect.Top + p.Top * scale, rect.Right - p.Right * scale, rect.Bottom - p.Bottom * scale);
  }

  protected override MeasureAbsolute(w: number, h: number, scale: number): ScaledSize {
    const px = this.Padding.HorizontalThickness * scale, py = this.Padding.VerticalThickness * scale;
    const innerW = isFinite(w) ? Math.max(0, w - px) : Infinity;
    // Single-line: the label is Start-aligned and measures to its content, so Center / End alignment had nothing to
    // align in. Give it the field as a MINIMUM: short text centers in the field, longer text still grows past it and
    // scrolls (C# 2e334ddd). A right-to-left paragraph aligns even with Start (it starts at the right, drawnui-cross 6am,
    // C# 8e4b18ef).
    const aligns = this.horizontalTextAlignment !== "Start" || SkiaLabel.FirstStrongIsRtl(this.Label.Text);
    const minWidth = !this.IsMultiline && aligns && isFinite(innerW) && innerW > 0 ? innerW / scale : -1;
    if (this.Label.MinimumWidthRequest !== minWidth) { this.Label.MinimumWidthRequest = minWidth; this.Label.NeedMeasure = true; }
    this.labelWidthPx = this.IsMultiline ? innerW : Infinity;
    const labelSize = this.Label.Measure(this.labelWidthPx, Infinity, scale);
    if (this.placeholder.IsVisible) this.placeholder.Measure(innerW, Infinity, scale);
    const lineH = this.Label.MeasuredLineHeight || this.placeholder.MeasuredLineHeight || this.GetSingleLineHeightPts() * scale;
    let contentH = lineH * (this.maxLines > 0 ? this.maxLines : 1);
    if (this.AutoHeight && this.IsMultiline) {
      // the visible lines as the label lays them out: each its own height, with line and paragraph spacing between
      const boxes = this.Label.GetLineBoxes();
      const k = this.maxLines > 0 ? Math.min(boxes.length, this.maxLines) : boxes.length;
      contentH = k > 0 ? boxes[k - 1].Top + boxes[k - 1].Height - boxes[0].Top : lineH;
    }
    const width = isFinite(w) ? w : labelSize.Pixels.Width + px;
    return ScaledSize.FromPixels(width, Math.ceil(contentH) + py, scale);
  }

  protected override OnLayoutChanged(): void {
    const scale = this.RenderingScale;
    const inner = this.Inner(this.DrawingRect, scale);
    this.ClampScroll(inner);
    const l = this.Label.MeasuredSize.Pixels;
    const lw = this.IsMultiline ? inner.Width : Math.max(l.Width, inner.Width);
    // the text sits in the padded box by VerticalTextAlignment (as in Rust); taller than the box it starts at the top
    const free = inner.Height - l.Height;
    const y = this.verticalTextAlignment === "Center" ? Math.max(0, free / 2) : this.verticalTextAlignment === "End" ? Math.max(0, free) : 0;
    const lh = Math.max(l.Height, inner.Height - y);
    this.Label.Arrange(SKRect.Create(inner.Left - this.scrollX, inner.Top + y - this.scrollY, lw, lh), -1, -1, scale);
    if (this.placeholder.IsVisible) this.placeholder.Arrange(inner, -1, -1, scale);
  }

  private ClampScroll(inner: SKRect): void {
    const l = this.Label.MeasuredSize.Pixels;
    this.scrollX = Math.max(0, Math.min(this.scrollX, l.Width - inner.Width));
    this.scrollY = Math.max(0, Math.min(this.scrollY, l.Height - inner.Height));
  }

  /** Keeps the caret inside the padded box by scrolling the label (C#: SkiaScroll under the label). */
  private ScrollToCaret(): void {
    const rect = this.CaretRectLabelPx();
    if (!rect) return;
    const inner = this.Inner(this.DrawingRect, this.RenderingScale);
    if (inner.Width <= 0) return;
    const caretW = 2 * this.RenderingScale;
    if (rect.Left - this.scrollX < 0) this.scrollX = rect.Left;
    else if (rect.Left + caretW - this.scrollX > inner.Width) this.scrollX = rect.Left + caretW - inner.Width;
    if (rect.Top - this.scrollY < 0) this.scrollY = rect.Top;
    else if (rect.Bottom - this.scrollY > inner.Height) this.scrollY = rect.Bottom - inner.Height;
    this.ClampScroll(inner);
    this.OnLayoutChanged();
  }

  // ---- caret / selection geometry (pixels relative to the label's DrawingRect) ----
  // Rules shared with DrawnUi.Rust (drawnui-cross 6ak): boxes are visual, the caret at index i is the trailing edge of
  // character i - 1 on its line (the leading edge of the first character at a line start), taps and Left / Right go to
  // the grapheme boundary whose caret x is nearest.
  private labelWidthPx?: number;
  private Boxes(): GlyphBox[] {
    // text typed since the last frame: laid out now, so a key right after the letters moves over them (not the old layout)
    if (this.Label.NeedMeasure && this.labelWidthPx !== undefined) this.Label.Measure(this.labelWidthPx, Infinity, this.RenderingScale);
    if (this.layoutVersion !== this.Label.LayoutVersion) {
      this.boxes = this.Label.GetGlyphBoxes(); this.layoutVersion = this.Label.LayoutVersion;
      this.boxAt.clear(); this.boxEnd.clear();
      for (const b of this.boxes) { this.boxAt.set(b.Index, b); this.boxEnd.set(b.Index + b.Length, b); }
    }
    return this.boxes;
  }

  private Stops(): number[] {
    if (this.stopsText !== this.text) {
      this.stopsText = this.text;
      this.stops = SkiaEditor.Graphemes(this.text).map((g) => g.index);
      this.stops.push(this.text.length);
    }
    return this.stops;
  }

  /** The laid-out line a caret index belongs to: the line holding the character before it, else the one starting at it. */
  private static LineOf(index: number, lines: LineBox[]): LineBox {
    for (const l of lines) if (index > l.Start && index <= l.End) return l;
    for (const l of lines) if (index === l.Start) return l;
    let line = lines[0];
    for (const l of lines) if (l.Start <= index) line = l; // in a space wrapped away: the line before it
    return line;
  }

  /** Where the caret before character `index` stands (label pixels): its x, the direction of the text there, its line box. */
  private CaretPlace(index: number): { X: number; Rtl: boolean; Top: number; Height: number } | undefined {
    const lines = this.Label.GetLineBoxes();
    if (lines.length === 0) return undefined;
    const boxes = this.Boxes();
    const line = SkiaEditor.LineOf(index, lines);
    const trailing = (b: GlyphBox) => ({ X: b.Rtl ? b.Left : b.Left + b.Width, Rtl: !!b.Rtl, Top: b.Top, Height: b.Height });
    if (index > line.Start) {
      let prev = this.boxEnd.get(index);
      if (!prev || prev.Line !== line.Line) { prev = undefined; for (const b of boxes) if (b.Line === line.Line && b.Index < index) prev = b; }
      if (prev) return trailing(prev);
    }
    const cur = this.boxAt.get(index);
    if (cur && cur.Line === line.Line) return { X: cur.Rtl ? cur.Left + cur.Width : cur.Left, Rtl: !!cur.Rtl, Top: cur.Top, Height: cur.Height };
    return { X: line.Left, Rtl: false, Top: line.Top, Height: line.Height };
  }

  /** Rect of the caret before character `index` (label pixels), or undefined before the first layout. */
  private CaretRectLabelPx(index = this.cursorPosition + this.selectionLength): SKRect | undefined {
    const place = this.CaretPlace(index);
    if (!place) return undefined;
    const caretW = 2 * this.RenderingScale;
    return SKRect.Create(place.Rtl ? place.X - caretW : place.X, place.Top, caretW, place.Height);
  }

  /** The grapheme boundary of a line whose caret x is nearest to `x` (a tie: the smaller index). */
  private NearestStop(line: LineBox, x: number): number {
    let best = -1, bestD = Infinity;
    for (const i of this.Stops()) {
      if (i < line.Start || i > line.End) continue;
      const d = Math.abs((this.CaretPlace(i)?.X ?? 0) - x);
      if (d < bestD - 0.01) { best = i; bestD = d; }
    }
    return best >= 0 ? best : Math.min(line.Start, this.text.length);
  }

  /** C# GetCursorPosition: the text index nearest to a point in label pixels. */
  private HitTestIndex(x: number, y: number): number {
    const lines = this.Label.GetLineBoxes();
    if (lines.length === 0) return this.text.length;
    let line = lines[lines.length - 1];
    for (const l of lines) if (y < l.Top + l.Height) { line = l; break; }
    return this.NearestStop(line, x);
  }

  /**
   * Left / Right from a caret index: the grapheme boundary on its line whose caret x is nearest that way (equal x: the
   * one logically nearest); at the visual edge of the line one grapheme logically, forward for Right in a
   * left-to-right paragraph and backward in a right-to-left one (Left the other way round).
   */
  private VisualTarget(from: number, dir: -1 | 1): number {
    const lines = this.Label.GetLineBoxes();
    const stops = this.Stops();
    let line: LineBox | undefined;
    if (lines.length > 0) {
      line = SkiaEditor.LineOf(from, lines);
      const x0 = this.CaretPlace(from)?.X ?? 0;
      let best = -1, bestX = 0;
      for (const i of stops) {
        if (i < line.Start || i > line.End || i === from) continue;
        const x = this.CaretPlace(i)?.X ?? 0;
        if ((x - x0) * dir <= 0.01) continue;
        if (best < 0 || (x - bestX) * dir < -0.01 || (Math.abs(x - bestX) <= 0.01 && Math.abs(i - from) < Math.abs(best - from))) { best = i; bestX = x; }
      }
      if (best >= 0) return best;
    }
    const start = Math.max(this.text.lastIndexOf(ParagraphBreak, from - 1) + 1, 0);
    const end = this.text.indexOf(ParagraphBreak, from);
    const step = SkiaLabel.FirstStrongIsRtl(this.text.slice(start, end < 0 ? undefined : end)) ? -dir : dir;
    let to = from;
    if (step > 0) { for (const i of stops) if (i > from) { to = i; break; } }
    else for (let k = stops.length - 1; k >= 0; k--) if (stops[k] < from) { to = stops[k]; break; }
    // the step only crosses to the next or previous line: inside a mixed line the visual end stays put
    return line && lines.length > 0 && SkiaEditor.LineOf(to, lines) === line ? from : to;
  }

  private LabelPoint(args: SkiaGesturesParameters, apply: GestureEventProcessingInfo, starting = false): SKPoint {
    const loc = starting ? args.Event.StartingLocation : apply.MappedLocation;
    const r = this.Label.DrawingRect;
    return new SKPoint(loc.X + apply.ChildOffset.X - r.Left, loc.Y + apply.ChildOffset.Y - r.Top);
  }

  // ---- painting: selection under the text, caret above ----
  protected override Paint(ctx: DrawingContext): void {
    const CK = Super.CK;
    const canvas = ctx.Context.Canvas;
    const inner = this.Inner(ctx.Destination, ctx.Scale);
    const clip = CK.LTRBRect(inner.Left, inner.Top, inner.Right, inner.Bottom);
    const lr = this.Label.DrawingRect;
    if (this.isFocused && this.selectionLength > 0) {
      const saved = canvas.save();
      canvas.clipRect(clip, CK.ClipOp.Intersect, true);
      const paint = new CK.Paint(); paint.setColor(Super.ParseColor(this.SelectionColor));
      const end = this.cursorPosition + this.selectionLength;
      // every selected character's own visual box: across a direction boundary the highlight can be two blocks
      for (const b of this.Boxes()) if (b.Index >= this.cursorPosition && b.Index < end && b.Width > 0) canvas.drawRect(CK.LTRBRect(lr.Left + b.Left, lr.Top + b.Top, lr.Left + b.Left + b.Width, lr.Top + b.Top + b.Height), paint);
      paint.delete();
      canvas.restoreToCount(saved);
    }
    super.Paint(ctx);
    if (this.isFocused && this.CanShowCursor && this.caretVisible) {
      const rect = this.CaretRectLabelPx();
      if (rect) {
        const saved = canvas.save();
        canvas.clipRect(clip, CK.ClipOp.Intersect, true);
        const paint = new CK.Paint(); paint.setColor(Super.ParseColor(this.CursorColor));
        canvas.drawRect(CK.LTRBRect(lr.Left + rect.Left, lr.Top + rect.Top, lr.Left + rect.Right, lr.Top + rect.Bottom), paint);
        paint.delete();
        canvas.restoreToCount(saved);
      }
    }
  }

  // ---- gestures (C# ProcessGestures: tap places the caret, drag selects, long press selects the word) ----
  /** The press now down is not the main button's. */
  private otherButtonPress = false;
  override ProcessGestures(args: SkiaGesturesParameters, apply: GestureEventProcessingInfo): SkiaControl | null {
    // a press with another mouse button (a right click for the context menu) leaves the caret and the selection as they
    // are, also as it drags or is held; it still focuses the field (DrawnUi.Net b6d65b8b)
    if (args.Type === "Down") this.otherButtonPress = !SkiaControl.IsPrimaryPointer(args);
    if (this.otherButtonPress && (args.Type === "Down" || args.Type === "Panning" || args.Type === "LongPressing")) {
      if (args.Type === "Down") { this.dragSelecting = false; if (!this.isFocused) this.IsFocused = true; }
      return this;
    }
    switch (args.Type) {
      case "Down": {
        const p = this.LabelPoint(args, apply);
        const pos = this.HitTestIndex(p.X, p.Y);
        this.dragSelecting = true;
        if (KeyboardManager.IsShiftPressed && this.isFocused) {
          // C#: shift + tap extends the selection from the far edge of the current one
          const left = this.cursorPosition, right = this.cursorPosition + this.selectionLength;
          const anchor = this.selectionLength > 0 ? (pos - left <= right - pos ? right : left) : this.cursorPosition;
          this.selectionAnchor = anchor;
          this.cursorPosition = Math.min(anchor, pos); this.selectionLength = Math.abs(anchor - pos);
          this.stubSelectionStop = anchor; this.selectionMovingEdge = pos;
        } else {
          this.selectionAnchor = pos;
          this.selectionLength = 0;
          this.cursorPosition = pos;
          this.stubSelectionStop = -1; this.selectionMovingEdge = -1;
        }
        this.cursorPlaced = true;
        if (!this.isFocused) this.IsFocused = true;
        this.OnCursorMoved();
        return this;
      }
      case "Panning": {
        if (!this.dragSelecting) return this;
        const p = this.LabelPoint(args, apply);
        const pos = this.HitTestIndex(p.X, p.Y);
        const start = Math.min(pos, this.selectionAnchor), end = Math.max(pos, this.selectionAnchor);
        this.cursorPosition = start; this.selectionLength = end - start;
        this.OnCursorMoved();
        return this;
      }
      case "LongPressing": {
        const p = this.LabelPoint(args, apply, true);
        this.SelectWord(this.HitTestIndex(p.X, p.Y));
        this.dragSelecting = true;
        this.selectionAnchor = this.cursorPosition;
        this.cursorPlaced = true;
        if (!this.isFocused) this.IsFocused = true;
        return this;
      }
      case "Up": this.dragSelecting = false; this.otherButtonPress = false; return this;
      case "Tapped": return this;
      // the field scrolls its text only to follow the caret: the wheel is the page's, over the field too
      case "Wheel": return null;
    }
    return this;
  }

  /** The canvas gives or takes the focus (a tap elsewhere): an editor always takes it. */
  override SetFrameworkFocus(focus: boolean): boolean { this.IsFocused = focus; return true; }

  /** A text field is a Tab stop by default, like a native text box, with no Tapped handler needed. */
  protected override DefaultAccessibilityCanInteract(): boolean { return true; }
  /** Keyboard navigation reached the field (Tab) or left it: take the caret and the input sink like a native text box, or release them. */
  override OnAccessibilityFocused(focused: boolean): void { this.IsFocused = focused; }
  /** Enter / Space on the field while it has no caret start editing; while editing they are text. */
  override OnAccessibilityActivated(): void { if (!this.IsFocused) this.OnAccessibilityFocused(true); }
  /** While editing, arrows, Home / End and PageUp / PageDown belong to the text: they never move a surrounding group. */
  override OnAccessibilityKey(_key: string): boolean { return this.IsFocused; }
  /** The typed text, else the placeholder. A password field never exposes its text: only the placeholder (C# SkiaEditor). */
  /** A field is named by its placeholder unless the app gives it a name; the typed text is its value (GetAccessibilityText). */
  protected override DefaultAccessibilityLabel(): string | undefined { return this.placeholderText || undefined; }
  /** The typed text; undefined for a password, whose text is never given out. */
  override GetAccessibilityText(): string | undefined { return this.isPassword ? undefined : this.text; }

  // ---- editing API (C# names) ----
  Submit(): void {
    if (this.IsMultiline && !this.ShouldSubmitOnEnter) { this.InsertAtCursor(ParagraphBreak); return; }
    this.ExecuteSubmit(!this.IsMultiline);
  }
  private ExecuteSubmit(clearFocus: boolean): void {
    if (clearFocus) this.IsFocused = false;
    this.TextSubmitted?.(this, this.text);
  }
  SelectAll(): void { this.SetSelection(0, this.text.length); }
  SetSelection(start: number, end: number): void {
    this.cursorPlaced = true;
    const s = Math.max(0, Math.min(this.text.length, Math.min(start, end))), e = Math.max(0, Math.min(this.text.length, Math.max(start, end)));
    this.cursorPosition = s; this.selectionLength = e - s;
    this.OnCursorMoved();
  }
  /** Selects the word around a character index (C# SelectWord). */
  SelectWord(index: number): void {
    const t = this.text;
    if (t.length === 0) return;
    const i = Math.max(0, Math.min(t.length - 1, index));
    const isWord = (c: string) => /[\p{L}\p{N}_]/u.test(c);
    if (!isWord(t[i])) { this.SetSelection(i, i + 1); return; }
    let s = i, e = i + 1;
    while (s > 0 && isWord(t[s - 1])) s--;
    while (e < t.length && isWord(t[e])) e++;
    this.SetSelection(s, e);
  }
  GetSelectedText(): string { return this.text.substr(this.cursorPosition, this.selectionLength); }
  DeleteSelection(): void { if (this.selectionLength > 0) this.ReplaceSelection(""); }
  InsertAtCursor(value: string): void { this.ReplaceSelection(value ?? ""); }
  CutSelection(): void { const s = this.GetSelectedText(); if (s) { void navigator.clipboard?.writeText(s); this.DeleteSelection(); } }
  CopySelection(): void { const s = this.GetSelectedText(); if (s) void navigator.clipboard?.writeText(s); }
  PasteFromClipboard(): void { void navigator.clipboard?.readText().then((t) => { if (t) this.ReplaceSelection(t); }); }

  private ReplaceSelection(value: string): void {
    const start = this.cursorPosition, end = start + this.selectionLength;
    const next = this.text.slice(0, start) + value + this.text.slice(end);
    this.selectionLength = 0;
    this.cursorPosition = start + value.length;
    this.stubSelectionStop = -1; this.selectionMovingEdge = -1;
    this.Text = next;
    this.OnCursorMoved();
  }

  // ---- keyboard (port of SkiaEditor.Blazor.cs: KeyboardManager subscription + stub editing) ----
  private SetFocusNative(focus: boolean): void {
    if (focus === this.subscribed) return;
    this.subscribed = focus;
    if (focus) {
      KeyboardManager.Subscribe(this.onKeyDown, this.onKeyChar); KeyboardManager.BlurExternalTextInput(); TextInputProxy.Attach(this); CanvasLeaveWatchers.add(this);
      this.windowCanvas = this.Superview; this.windowCanvas?.WindowActiveChanged?.add(this.onWindowActive);
    } else {
      TextInputProxy.Detach(this); KeyboardManager.Unsubscribe(this.onKeyDown, this.onKeyChar); CanvasLeaveWatchers.delete(this);
      this.windowCanvas?.WindowActiveChanged?.delete(this.onWindowActive); this.windowCanvas = undefined;
    }
  }

  // the window the editor is focused in (C# WindowActiveChanged, subscribed only while focused)
  private windowCanvas?: SkiaControl["Superview"];
  /** The window lost the keyboard: the caret hides and stops blinking (no redraws); back: it shows again in this field. */
  private readonly onWindowActive = (active: boolean) => {
    if (!this.isFocused) return;
    if (active) this.StartBlink(); else { this.StopBlink(); this.caretVisible = false; }
    this.InvalidateCache(); this.RepaintComposition();
  };

  /** Removed from the canvas while focused: the editing ends (caret timer, keys, text proxy). */
  override OnLeftCanvas(): void { this.IsFocused = false; }

  private OnKeyDown(key: InputKey, e: KeyboardEvent): void {
    const shift = KeyboardManager.IsShiftPressed, ctrl = KeyboardManager.IsControlPressed, alt = KeyboardManager.IsAltPressed;
    // shortcuts need Ctrl or Cmd without Alt: on Windows AltGr arrives as Ctrl + Alt and types a letter ("ą")
    const shortcut = ctrl && !alt;
    const handled = () => e.preventDefault();
    // keys of another element (a page field or button, an overlay node) and of the input method are not the editor's:
    // a composition keeps its arrows, Escape and Backspace (C# 845b26e9, GitHub #231)
    if (KeyboardManager.IsInputMethodKey(e) || (KeyboardManager.IsOwnedByElement(e) && !TextInputProxy.IsProxyTarget(e.target))) return;
    // with the hidden textarea focused these keys become input / clipboard events there and are applied from those
    if (TextInputProxy.IsActive(this) && TextInputProxy.IsProxyTarget(e.target) && (key === "Backspace" || key === "Delete" || key === "Enter" || key === "NumpadEnter" || (shortcut && (key === "KeyC" || key === "KeyX" || key === "KeyV")))) return;
    switch (key) {
      case "Backspace": handled(); this.StubBackspace(); break;
      case "Delete": handled(); this.StubDelete(); break;
      case "Enter": case "NumpadEnter": handled(); this.StubPressEnter(alt, shift); break;
      case "ArrowLeft": handled(); this.MoveVisual(-1, shift); break;
      case "ArrowRight": handled(); this.MoveVisual(1, shift); break;
      case "ArrowUp": if (this.IsMultiline) { handled(); this.HandleVerticalArrow(true); } break;
      case "ArrowDown": if (this.IsMultiline) { handled(); this.HandleVerticalArrow(false); } break;
      case "Home": handled(); this.StubMoveCursor(-this.cursorPosition, shift); break;
      case "End": handled(); this.StubMoveCursor(this.text.length - this.cursorPosition, shift); break;
      case "Escape": handled(); this.IsFocused = false; break;
      case "KeyA": if (shortcut) { handled(); this.StubSelectAll(); } break;
      case "KeyC": if (shortcut) { handled(); this.CopySelection(); } break;
      case "KeyX": if (shortcut) { handled(); this.CutSelection(); } break;
      case "KeyV": if (shortcut) { handled(); this.PasteFromClipboard(); } break;
    }
  }

  StubTypeText(value: string): void { if (value) this.ReplaceSelection(value); }

  StubPressEnter(splitLine = false, shift = false): void {
    if (this.IsMultiline) {
      if (!splitLine && !shift && this.ShouldSubmitOnEnter) { this.ExecuteSubmit(false); return; }
      this.ReplaceSelection(ParagraphBreak);
      return;
    }
    this.ExecuteSubmit(false);
  }

  StubBackspace(count = 1): void {
    if (count <= 0) return;
    if (this.HasSelection) { this.ReplaceSelection(""); return; }
    if (this.text.length === 0) return;
    const remove = SkiaEditor.CodeUnitsBeforeCaret(this.text, this.cursorPosition, count);
    if (remove === 0) return;
    const start = this.cursorPosition - remove;
    this.cursorPosition = start; this.selectionLength = 0;
    this.Text = this.text.slice(0, start) + this.text.slice(start + remove);
    this.OnCursorMoved();
  }

  StubDelete(count = 1): void {
    if (count <= 0) return;
    if (this.HasSelection) { this.ReplaceSelection(""); return; }
    if (this.text.length === 0 || this.cursorPosition >= this.text.length) return;
    const remove = SkiaEditor.CodeUnitsAfterCaret(this.text, this.cursorPosition, count);
    if (remove === 0) return;
    this.selectionLength = 0;
    this.Text = this.text.slice(0, this.cursorPosition) + this.text.slice(this.cursorPosition + remove);
    this.OnCursorMoved();
  }

  /** Arrow / Home / End: the anchor stays, the moving edge follows (shift), or the selection collapses in the move direction. */
  StubMoveCursor(delta: number, extendSelection = false): void {
    const len = this.text.length;
    if (extendSelection) {
      if (!this.HasSelection) { this.stubSelectionStop = this.cursorPosition; this.selectionMovingEdge = this.cursorPosition; }
      this.selectionMovingEdge = Math.max(0, Math.min(len, this.selectionMovingEdge + delta));
      this.selectionLength = Math.abs(this.selectionMovingEdge - this.stubSelectionStop);
      this.cursorPosition = Math.min(this.selectionMovingEdge, this.stubSelectionStop);
      this.OnCursorMoved();
      return;
    }
    if (this.HasSelection) this.cursorPosition = delta < 0 ? this.cursorPosition : this.cursorPosition + this.selectionLength;
    else this.cursorPosition = Math.max(0, Math.min(len, this.cursorPosition + delta));
    this.selectionLength = 0;
    this.stubSelectionStop = -1; this.selectionMovingEdge = -1;
    this.OnCursorMoved();
  }

  /**
   * Arrow Left (-1) / Right (1): visual moves, as native text fields (see VisualTarget). Without Shift a selection
   * collapses to its visually left (Left) or right (Right) edge; with Shift its moving edge moves.
   */
  MoveVisual(dir: -1 | 1, extendSelection = false): void {
    if (!extendSelection && this.HasSelection) {
      const a = this.cursorPosition, b = this.cursorPosition + this.selectionLength;
      const xa = this.CaretPlace(a)?.X ?? 0, xb = this.CaretPlace(b)?.X ?? 0;
      const to = dir < 0 ? (xa <= xb ? a : b) : (xa >= xb ? a : b);
      this.cursorPosition = to; this.selectionLength = 0;
      this.stubSelectionStop = -1; this.selectionMovingEdge = -1;
      this.OnCursorMoved();
      return;
    }
    // a selection made by dragging has no moving edge yet: its end moves
    if (extendSelection && this.HasSelection && this.selectionMovingEdge < 0) { this.stubSelectionStop = this.cursorPosition; this.selectionMovingEdge = this.cursorPosition + this.selectionLength; }
    const from = extendSelection && this.HasSelection ? this.selectionMovingEdge : this.cursorPosition;
    if (extendSelection && !this.HasSelection) { this.stubSelectionStop = this.cursorPosition; this.selectionMovingEdge = this.cursorPosition; }
    const to = this.VisualTarget(from, dir);
    if (extendSelection) { this.StubMoveCursor(to - this.selectionMovingEdge, true); return; }
    this.StubMoveCursor(to - this.cursorPosition, false);
  }

  StubSelectRange(start: number, length: number): void {
    const len = this.text.length;
    const s = Math.max(0, Math.min(len, start)), l = Math.max(0, Math.min(len - s, length));
    this.cursorPosition = s; this.selectionLength = l;
    this.stubSelectionStop = s; this.selectionMovingEdge = s + l;
    this.OnCursorMoved();
  }
  StubSelectAll(): void { this.StubSelectRange(0, this.text.length); }

  /** Up / Down keep the caret x on the neighbouring line (C# HandleVerticalArrow). */
  protected HandleVerticalArrow(up: boolean): void {
    const lines = this.Label.GetLineBoxes();
    if (lines.length <= 1) return;
    const caret = this.CaretRectLabelPx(this.cursorPosition);
    if (!caret) return;
    const current = lines.findIndex((l) => caret.Top >= l.Top && caret.Top < l.Top + l.Height);
    const target = (current < 0 ? 0 : current) + (up ? -1 : 1);
    if (target < 0 || target >= lines.length) return;
    const line = lines[target];
    this.selectionLength = 0; this.stubSelectionStop = -1; this.selectionMovingEdge = -1;
    this.cursorPosition = this.HitTestIndex(caret.Left, line.Top + line.Height / 2);
    this.OnCursorMoved();
  }

  /** UTF-16 units of `count` grapheme clusters before the caret (C# CodeUnitsBeforeCaret). */
  static CodeUnitsBeforeCaret(text: string, caret: number, count: number): number {
    if (!text || caret <= 0 || count <= 0) return 0;
    caret = Math.min(caret, text.length);
    const starts: number[] = [];
    for (const seg of SkiaEditor.Graphemes(text)) { if (seg.index >= caret) break; starts.push(seg.index); }
    if (starts.length === 0) return caret;
    const idx = starts.length - count;
    return caret - (idx > 0 ? starts[idx] : 0);
  }
  static CodeUnitsAfterCaret(text: string, caret: number, count: number): number {
    if (!text || caret >= text.length || count <= 0) return 0;
    let pos = Math.max(0, caret), n = 0;
    for (const seg of SkiaEditor.Graphemes(text.slice(pos))) { if (n++ >= count) break; pos = caret + seg.index + seg.segment.length; }
    return pos - caret;
  }
  private static Graphemes(text: string): { index: number; segment: string }[] {
    const Seg = (Intl as unknown as { Segmenter?: new (l?: string, o?: { granularity: string }) => { segment(t: string): Iterable<{ index: number; segment: string }> } }).Segmenter;
    if (Seg) return [...new Seg(undefined, { granularity: "grapheme" }).segment(text)];
    const out: { index: number; segment: string }[] = []; let i = 0;
    for (const cp of Array.from(text)) { out.push({ index: i, segment: cp }); i += cp.length; }
    return out;
  }

  protected override OnDisposing(): void {
    this.StopBlink();
    if (SkiaEditor.Focused === this) SkiaEditor.Focused = undefined;
    this.SetFocusNative(false);
  }
}
