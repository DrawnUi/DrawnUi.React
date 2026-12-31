import type { Font } from "canvaskit-wasm";
import { type DrawingContext, SkiaControl } from "../core/SkiaControl";
import { ControlTappedEventArgs, GestureEventProcessingInfo, SKPoint, SkiaGesturesParameters, TouchActionEventArgs } from "../core/Gestures";
import { KeyboardManager, type InputKey } from "../core/KeyboardManager";
import { Super } from "../core/Super";
import {
  type Color, Colors, type DrawTextAlignment, type FontAttributes, type LineBreakMode, ScaledSize, SKRect, type SkiaGradient, type TextAlignment,
  type TextTransform, Thickness, type ThicknessValue,
} from "../core/Types";
import { TextSpan } from "./TextSpan";
import { BidiRuns, type BidiMap, HasCodePoint, IsRtl, JoinsPrevious, NeedsShaping, Shape, type Shaped } from "../core/Shaping";

/** Resolved faces for one style (the label itself or one span): main font + FontFamilyFallback chain + metrics. */
interface SpanFonts { Key: string; Main: Font; Fallbacks: Font[]; Ascent: number; Descent: number; Leading: number; SizePx: number }
/**
 * A run of text drawn with one font (main, or a fallback for glyphs the main font lacks) and one span style. After the
 * layout, a run that needs shaping carries its shaped glyphs, and on a line with right-to-left text its bidirectional
 * level and its x from the line start (runs stay in logical order).
 */
interface TextRun { Text: string; Font: Font; Width: number; Span?: TextSpan; Fonts: SpanFonts; Shaped?: Shaped; Level?: number; X?: number; /** Rank of its visual run and its offset in the line text (bidirectional lines). */ Rank?: number; At?: number }
/** A drawn line as the selection sees it (pixels relative to DrawingRect): its source range, caret slots and glyph boxes. */
interface SelectionLine { Start: number; Length: number; Left: number; Right: number; Top: number; Bottom: number; Rtl: boolean; Slots: { Offset: number; X: number }[]; Boxes: { Offset: number; Length: number; Left: number; Right: number }[] }
/** One laid-out line: runs, total advance, max ascent above / descent below the baseline (pixels). */
interface TextLine { Runs: TextRun[]; Width: number; Ascent: number; Descent: number; /** Starts a paragraph after the first one (ParagraphSpacing above it). */ Para?: boolean; /** Its paragraph runs right to left (first strong letter). */ Rtl?: boolean; /** Continues the line before it in the same paragraph (a wrap); `true`: a space was dropped at the break. */ Wrap?: boolean | "space" }
/** A paragraph of wrap tokens; `LineBreak`: it follows a U+2028 line separator, not a new paragraph. */
type Paragraph = Token[] & { LineBreak?: boolean };

/** One code point of the laid-out text: its UTF-16 index/length in Text and its box in pixels relative to DrawingRect. */
export interface GlyphBox { Index: number; Length: number; Line: number; Left: number; Top: number; Width: number; Height: number; /** The code point runs right to left (its box is in visual place). */ Rtl?: boolean }
/** A laid-out line: first text index, box in pixels relative to DrawingRect. */
export interface LineBox { Line: number; Start: number; End: number; Left: number; Top: number; Width: number; Height: number }
/**
 * A wrap unit: a word (or glued span fragment) with its style. `Carried`: the space the fragment before it ends with,
 * in that fragment's style (a space keeps the style of the span it was written in, as C#).
 */
interface Token { Text: string; Fonts: SpanFonts; Span?: TextSpan; SpaceBefore: boolean; TrailingSpace?: boolean; Carried?: { Fonts: SpanFonts; Span?: TextSpan } }

/**
 * Mirrors DrawnUi SkiaLabel: multi-line text with word wrapping, MaxLines + tail ellipsis, horizontal /
 * vertical alignment, LineSpacing / LineHeight, weights and attributes resolved through the font registry,
 * the opt-in per-codepoint FontFamilyFallback (symbols/emoji missing from the main face) and `Spans`
 * (TextSpan children: per-fragment color/size/weight/italic/underline/strikeout/background/Tapped).
 * Cached as Operations by default, like DrawnUi. Every text property invalidates like a bindable property.
 */
export class SkiaLabel extends SkiaControl {
  private text = "";
  private fontSize = 12;
  private textColor: Color = Colors.GreenYellow;
  private fontFamily = "";
  private fontFamilyFallback = "";
  private fontWeight = 0;
  private fontAttributes: FontAttributes = "None";
  private maxLines = -1;
  private lineBreakMode: LineBreakMode = "TailTruncation";
  private horizontalTextAlignment: DrawTextAlignment = "Start";
  private verticalTextAlignment: TextAlignment = "Start";
  private lineSpacing = 1;
  private lineHeight = 1;
  private paragraphSpacing = 0.25;
  private lineHeightUniform = false;
  /** The height every line takes under LineHeightUniform: the tallest laid-out line's (C# MeasuredLineHeight). */
  private uniformLineHeight = 0;
  private characterSpacing = 1;
  private textTransform: TextTransform = "None";
  private padding: Thickness = Thickness.Zero;

  /** Styled fragments; when not empty they replace `Text` (same precedence as C#). */
  readonly Spans: TextSpan[] = [];

  /** Set to `Aria.RoleText` to expose every label to screen readers (React extension; C# is opt-in per control). */
  static override DefaultAccessibilityRole?: string;
  /** Highlight drawn over selected text (AccessibilityTextSelectable), for every label (C# SkiaLabel.TextSelectionColor). */
  static TextSelectionColor: Color = "rgba(13,110,253,0.353)";
  /** Caption of the Copy button shown over a touch selection (C# SkiaLabel.CopyButtonText). */
  static CopyButtonText = "Copy";
  /** Like C# OnTextInternalChanged: the spoken label is the text (or the joined spans) unless AccessibilityLabel is set. */
  protected override DefaultAccessibilityLabel(): string | undefined {
    return this.Spans.length > 0 ? this.Spans.map((s) => s.Text).join("") : this.text || undefined;
  }

  constructor() {
    super();
    this.UseCache = "Operations";
  }

  // ---- invalidating accessors (DrawnUi bindable properties) ----
  private Set<K extends keyof this>(key: K, v: this[K]): void { if (this[key] !== v) { this[key] = v; this.Update(); } }
  /** A property that changes only the look (a color): no layout change, see UpdateDraw. */
  private SetLook<K extends keyof this>(key: K, v: this[K]): void { if (this[key] !== v) { this[key] = v; this.UpdateDraw(); } }

  /** Text to show. */
  get Text(): string { return this.text; }
  set Text(v: string) { if (v !== this.text && this.selLength > 0) this.ClearSelection(); this.Set("text" as keyof this, v as this[keyof this]); }

  /** Size of the text in points. Default: 12. */
  get FontSize(): number { return this.fontSize; }
  set FontSize(v: number) { this.Set("fontSize" as keyof this, v as this[keyof this]); }
  /** Color of the text. */
  get TextColor(): Color { return this.textColor; }
  set TextColor(v: Color) { this.SetLook("textColor" as keyof this, v as this[keyof this]); }

  /** Name of a registered font. Empty = the default font. */
  get FontFamily(): string { return this.fontFamily; }
  set FontFamily(v: string) { this.Set("fontFamily" as keyof this, v as this[keyof this]); }
  /**
   * Alias (or comma-separated chain of aliases) tried per codepoint when the main font has no glyph,
   * e.g. "FontSymbols,FontSymbols2" from `AddSymbols()`. Same idea as C# FontFamilyFallback, extended to a chain.
   */
  get FontFamilyFallback(): string { return this.fontFamilyFallback; }
  set FontFamilyFallback(v: string) { this.Set("fontFamilyFallback" as keyof this, v as this[keyof this]); }

  /** Weight of the font, 100 to 900. 0 = the font's own weight. */
  get FontWeight(): number { return this.fontWeight; }
  set FontWeight(v: number) { this.Set("fontWeight" as keyof this, v as this[keyof this]); }
  /** Bold, Italic or both. Default: None. */
  get FontAttributes(): FontAttributes { return this.fontAttributes; }
  set FontAttributes(v: FontAttributes) { this.Set("fontAttributes" as keyof this, v as this[keyof this]); }

  /** Most lines to show. -1 = no limit. */
  get MaxLines(): number { return this.maxLines; }
  set MaxLines(v: number) { this.Set("maxLines" as keyof this, v as this[keyof this]); }
  /** What happens to text that does not fit: TailTruncation (default) ends it with an ellipsis. */
  get LineBreakMode(): LineBreakMode { return this.lineBreakMode; }
  set LineBreakMode(v: LineBreakMode) { this.Set("lineBreakMode" as keyof this, v as this[keyof this]); }
  /** Horizontal place of each line: Start (default), Center, End or one of the Fill modes that stretch it to the width. */
  get HorizontalTextAlignment(): DrawTextAlignment { return this.horizontalTextAlignment; }
  set HorizontalTextAlignment(v: DrawTextAlignment) { this.Set("horizontalTextAlignment" as keyof this, v as this[keyof this]); }
  /** Vertical place of the text inside the label. Default: Start. */
  get VerticalTextAlignment(): TextAlignment { return this.verticalTextAlignment; }
  set VerticalTextAlignment(v: TextAlignment) { this.Set("verticalTextAlignment" as keyof this, v as this[keyof this]); }

  /** Space between lines, as a multiple of the font's line height. Default: 1. */
  get LineSpacing(): number { return this.lineSpacing; }
  set LineSpacing(v: number) { this.Set("lineSpacing" as keyof this, v as this[keyof this]); }
  /** Multiplier applied to the natural line height (ascent + descent). */
  get LineHeight(): number { return this.lineHeight; }
  set LineHeight(v: number) { this.Set("lineHeight" as keyof this, v as this[keyof this]); }
  /**
   * Space above each paragraph after the first, in lines of the label's font. Default: 0.25. "\n" starts a new
   * paragraph, U+2028 only a new line.
   */
  get ParagraphSpacing(): number { return this.paragraphSpacing; }
  set ParagraphSpacing(v: number) { this.Set("paragraphSpacing" as keyof this, v as this[keyof this]); }
  /** LineHeightUniform: true = every line as tall as the tallest one; false (default in every engine) = each line its own height. */
  get LineHeightUniform(): boolean { return this.lineHeightUniform; }
  set LineHeightUniform(v: boolean) { this.Set("lineHeightUniform" as keyof this, v as this[keyof this]); }
  /** Space between letters. 1 = as the font defines it. Above 1 adds points after each letter, below 1 removes them. */
  get CharacterSpacing(): number { return this.characterSpacing; }
  set CharacterSpacing(v: number) { this.Set("characterSpacing" as keyof this, v as this[keyof this]); }
  /** Shows the text in upper, lower or title case without changing Text. Default: None. */
  get TextTransform(): TextTransform { return this.textTransform; }
  set TextTransform(v: TextTransform) { this.Set("textTransform" as keyof this, v as this[keyof this]); }
  /** Space in points between the label's edges and its text. */
  get Padding(): Thickness { return this.padding; }
  set Padding(v: ThicknessValue) { this.Set("padding" as keyof this, Thickness.From(v) as this[keyof this]); }

  /** A label with text, in Text or in its spans, shows text of its own (no accessibility-label tooltip). */
  override ShowsText(): boolean { return !!this.text || this.Spans.some((s) => !!s.Text); }

  /** Number of laid-out lines after the last measure. */
  get LinesCount(): number { return this.lines.length; }

  // ---- spans as children (reconciler AddSubView / InsertSubView / RemoveSubView) ----
  override AddSubView(control: SkiaControl | TextSpan): void { this.InsertSubView(this.Spans.length, control); }
  override InsertSubView(index: number, control: SkiaControl | TextSpan): void {
    if (!(control instanceof TextSpan)) throw new Error("DrawnUi: SkiaLabel children must be <TextSpan>");
    const at = control.Parent === this ? this.Spans.indexOf(control) : -1; // already a span: a move, never a 2nd copy
    if (at >= 0) { this.Spans.splice(at, 1); if (at < index) index--; }
    control.Parent = this;
    this.Spans.splice(Math.min(Math.max(0, index), this.Spans.length), 0, control);
    this.Update();
  }
  override RemoveSubView(control: SkiaControl | TextSpan): void {
    const i = this.Spans.indexOf(control as TextSpan);
    if (i < 0) return;
    this.Spans.splice(i, 1);
    (control as TextSpan).Parent = undefined;
    this.Update();
  }

  // ---- layout ----
  private lines: TextLine[] = [];
  private mainFonts?: SpanFonts;
  private readonly fontsCache = new Map<string, SpanFonts>();
  /** Runs of a text per style (Segment), and the same runs carrying a span; cleared when the glyph spacing changes. */
  private runCache = new Map<SpanFonts, Map<string, TextRun[]>>();
  private spanRunCache = new WeakMap<TextSpan, Map<SpanFonts, Map<string, TextRun[]>>>();
  /** Wrap tokens of the text, kept while the label has not changed (NeedMeasure) at the same scale. */
  private tokens?: { Scale: number; Paragraphs: Paragraph[] };
  /** CharacterSpacing in pixels at the measured scale: added after every glyph of a run (its Width includes them). */
  private glyphSpacing = 0;

  private ResolveFonts(family: string, weight: number, italic: boolean, sizePx: number): SpanFonts {
    const key = `${family}|${this.fontFamilyFallback}|${weight}|${italic}|${sizePx}`;
    let f = this.fontsCache.get(key);
    if (f) return f;
    const main = Super.GetFont(family, weight, italic, sizePx);
    const m = main.getMetrics();
    f = {
      Key: key, Main: main, SizePx: sizePx, Ascent: -m.ascent, Descent: m.descent, Leading: m.leading,
      Fallbacks: this.fontFamilyFallback
        ? this.fontFamilyFallback.split(",").map((a) => a.trim()).filter(Boolean).map((a) => Super.GetFont(a, weight, italic, sizePx))
        : [],
    };
    this.fontsCache.set(key, f);
    return f;
  }

  /** The label's own style, and the base every span inherits from. */
  private ResolveMainFonts(scale: number): SpanFonts {
    const bold = this.fontAttributes === "Bold" || this.fontAttributes === "BoldItalic";
    const italic = this.fontAttributes === "Italic" || this.fontAttributes === "BoldItalic";
    const weight = this.fontWeight > 0 ? this.fontWeight : bold ? 700 : 0;
    return this.ResolveFonts(this.fontFamily, weight, italic, this.fontSize * scale);
  }

  private ResolveSpanFonts(span: TextSpan, scale: number): SpanFonts {
    const bold = span.IsBold || this.fontAttributes === "Bold" || this.fontAttributes === "BoldItalic";
    const italic = span.IsItalic || this.fontAttributes === "Italic" || this.fontAttributes === "BoldItalic";
    const weight = span.FontWeight > 0 ? span.FontWeight : span.IsBold ? 700 : this.fontWeight > 0 ? this.fontWeight : bold ? 700 : 0;
    return this.ResolveFonts(span.FontFamily ?? this.fontFamily, weight, italic, (span.FontSize ?? this.fontSize) * scale);
  }

  private static NeedsShapingOrRtl(cp: number): boolean { return NeedsShaping(cp) || IsRtl(cp); }

  /** Width of a text in one font: the shaped glyphs where the text needs shaping (Arabic joins, emoji sequences), else glyph by glyph. */
  private Advance(font: Font, text: string): number {
    if (HasCodePoint(text, SkiaLabel.NeedsShapingOrRtl)) {
      const shaped = Shape(font, text, HasCodePoint(text, IsRtl), this.glyphSpacing);
      if (shaped) return shaped.Width;
    }
    let w = 0;
    for (const adv of font.getGlyphWidths(font.getGlyphIDs(text))) w += adv + this.glyphSpacing;
    return w;
  }

  private static readonly Ignorable = /[\u200B-\u200F\u2060-\u2064\uFE00-\uFE0F\u{E0000}-\u{E0FFF}]/u;
  /**
   * Default-ignorable code points (zero width space, joiners, direction marks, word joiners, variation selectors such
   * as U+FE0F after an emoji, tags) that none of the fonts has draw nothing and take no room, never the missing-glyph
   * box (DrawnUi.Rust label_ignorables; text is not shaped here, C# hides them by shaping).
   */
  private static DropIgnorables(text: string, main: Font, fallbacks: readonly Font[]): string {
    if (!SkiaLabel.Ignorable.test(text)) return text;
    const has = (cp: string) => main.getGlyphIDs(cp)[0] !== 0 || fallbacks.some((f) => f.getGlyphIDs(cp)[0] !== 0);
    return Array.from(text).filter((cp) => !SkiaLabel.Ignorable.test(cp) || has(cp)).join("");
  }

  /**
   * Splits text into runs by glyph availability: the main font, or the first fallback that has a glyph where the
   * main font has glyph 0. Spaces always stay on the main font (fallback faces often carry very wide spaces). A joiner,
   * a variation selector, a skin tone or a tag keeps the font of the glyph before it: an emoji sequence is one run.
   */
  private Segment(text: string, fonts: SpanFonts, span?: TextSpan): TextRun[] {
    if (text.length === 0) return [];
    let byText = this.runCache.get(fonts);
    if (!byText) { byText = new Map(); this.runCache.set(fonts, byText); }
    let cached = byText.get(text);
    const cacheKey = text;
    if (!cached) {
      const main = fonts.Main;
      const fbs = fonts.Fallbacks;
      cached = [];
      text = SkiaLabel.DropIgnorables(text, main, fbs);
      if (text.length === 0) { byText.set(cacheKey, cached); return cached; }
      if (fbs.length === 0) {
        cached.push({ Text: text, Font: main, Width: this.Advance(main, text), Fonts: fonts });
      } else {
        const cps = Array.from(text);
        const mainIds = main.getGlyphIDs(text, cps.length);
        const fbIds = fbs.map((f) => f.getGlyphIDs(text, cps.length));
        const fontFor = (i: number): Font => {
          if (cps[i] === " " || mainIds[i] !== 0) return main;
          for (let k = 0; k < fbs.length; k++) if (fbIds[k][i] !== 0) return fbs[k];
          return main;
        };
        let start = 0, current = fontFor(0);
        for (let i = 1; i < cps.length; i++) {
          const f = JoinsPrevious(cps[i].codePointAt(0)!) ? current : fontFor(i);
          if (f !== current) {
            const t = cps.slice(start, i).join("");
            cached.push({ Text: t, Font: current, Width: this.Advance(current, t), Fonts: fonts });
            start = i; current = f;
          }
        }
        const t = cps.slice(start).join("");
        cached.push({ Text: t, Font: current, Width: this.Advance(current, t), Fonts: fonts });
      }
      byText.set(cacheKey, cached);
    }
    if (!span) return cached;
    // the same runs carrying the span, made once per span, style and text
    let bySpan = this.spanRunCache.get(span);
    if (!bySpan) { bySpan = new Map(); this.spanRunCache.set(span, bySpan); }
    let spanByText = bySpan.get(fonts);
    if (!spanByText) { spanByText = new Map(); bySpan.set(fonts, spanByText); }
    let withSpan = spanByText.get(cacheKey);
    if (!withSpan) { withSpan = cached.map((r) => ({ ...r, Span: span })); spanByText.set(cacheKey, withSpan); }
    return withSpan;
  }

  private Width(runs: TextRun[]): number { let w = 0; for (const r of runs) w += r.Width; return w; }

  /** A line never starts with these (closing punctuation, small kana, the long vowel mark): JIS X 4051 kinsoku (C#). */
  private static readonly NoBreakBefore = "、。，．・：；？！゛゜ヽヾゝゞ々〻ー」』）〕］｝〉》】〗〙〟｠»’”‐゠–〜～ぁぃぅぇぉっゃゅょゎゕゖァィゥェォッャュョヮヵヶㇰㇱㇲㇳㇴㇵㇶㇷㇸㇹㇺㇻㇼㇽㇾㇿ｡｣､･ｰｧｨｩｪｫｬｭｮｯ)]},.!?:;%";
  /** A line never ends with these (opening brackets and quotes). */
  private static readonly NoBreakAfter = "「『（〔［｛〈《【〖〘〝｟«‘“｢([{";
  /** Chinese / Japanese: ideographs, kana, CJK punctuation, full-width forms (C# IsCjkAt). Korean breaks at spaces only. */
  private static readonly Cjk = /[\u3000-\u312F\u3190-\u33FF\u3400-\u4DBF\u4E00-\u9FFF\uF900-\uFAFF\uFF00-\uFFEF\u{20000}-\u{3FFFF}]/u;

  private static CanBreakBetween(before: string, after: string): boolean {
    return (SkiaLabel.Cjk.test(before) || SkiaLabel.Cjk.test(after)) && !SkiaLabel.NoBreakBefore.includes(after) && !SkiaLabel.NoBreakAfter.includes(before);
  }

  /**
   * C# CanBreakInsideWord: whether a line may break between text[index - 1] and text[index] (UTF-16 indexes) inside a
   * space-free run: next to a Chinese or Japanese character, never before closing punctuation or small kana, never
   * after an opening bracket, never inside a surrogate pair.
   */
  static CanBreakInsideWord(text: string, index: number): boolean {
    if (index <= 0 || index >= text.length) return false;
    const hi = (k: number) => { const c = text.charCodeAt(k); return c >= 0xD800 && c <= 0xDBFF; };
    if (hi(index - 1)) return false; // inside a surrogate pair
    const before = String.fromCodePoint(text.codePointAt(hi(index - 2) && index >= 2 ? index - 2 : index - 1)!);
    const after = String.fromCodePoint(text.codePointAt(index)!);
    return SkiaLabel.CanBreakBetween(before, after);
  }

  /**
   * C# FitAtBreak: the last place inside the word where a Chinese / Japanese line may break and `prefix` plus the word
   * up to there still fits; code points from the word's start, 0 = none.
   */
  private FitCjk(word: TextRun[], prefix: number, maxWidth: number): number {
    if (!word.some((r) => SkiaLabel.Cjk.test(r.Text))) return 0;
    const sp = this.glyphSpacing;
    let x = prefix, best = 0, before = "", k = 0;
    for (const r of word) {
      const cps = Array.from(r.Text), widths = r.Font.getGlyphWidths(r.Font.getGlyphIDs(r.Text, cps.length));
      for (let i = 0; i < cps.length; i++) {
        if (k > 0 && SkiaLabel.CanBreakBetween(before, cps[i])) {
          if (x - sp - maxWidth > 1) return best; // C# FitAtBreak: 1 px of room, as a word
          best = k;
        }
        x += widths[i] + sp; before = cps[i]; k++;
      }
    }
    return best;
  }

  /** The word cut after `count` code points: the head goes on a line, the rest follows. */
  private SplitWord(word: TextRun[], count: number): [TextRun[], TextRun[]] {
    const head: TextRun[] = [], rest: TextRun[] = [];
    let left = count;
    for (const r of word) {
      const cps = Array.from(r.Text);
      if (left >= cps.length) { head.push(r); left -= cps.length; continue; }
      if (left > 0) {
        const a = cps.slice(0, left).join(""), b = cps.slice(left).join("");
        head.push({ ...r, Text: a, Width: this.Advance(r.Font, a) });
        rest.push({ ...r, Text: b, Width: this.Advance(r.Font, b) });
        left = 0;
        continue;
      }
      rest.push(r);
    }
    return [head, rest];
  }

  private Transform(text: string): string {
    switch (this.textTransform) {
      case "Uppercase": return text.toUpperCase();
      case "Lowercase": return text.toLowerCase();
      case "Titlecase": return text.replace(/(^|\s)(\S)/g, (_, s, c) => s + c.toUpperCase());
      default: return text;
    }
  }

  /**
   * Paragraphs (split on "\n") of wrap tokens, built from Spans when present, else from Text.
   * A fragment that does not start with a space glues to the previous word (no break opportunity is added).
   */
  private Tokenize(scale: number): Paragraph[] {
    const paragraphs: Paragraph[] = [[]];
    const add = (text: string, fonts: SpanFonts, span?: TextSpan) => {
      // "\n" starts a paragraph, U+2028 breaks the line inside one
      const pieces = this.Transform(text).split(/(\n|\u2028)/);
      const parts = pieces.filter((_, i) => i % 2 === 0), seps = pieces.filter((_, i) => i % 2 === 1);
      for (let p = 0; p < parts.length; p++) {
        if (p > 0) { const next: Paragraph = []; if (seps[p - 1] === "\u2028") next.LineBreak = true; paragraphs.push(next); }
        const para = paragraphs[paragraphs.length - 1];
        const words = parts[p].split(" ");
        // every space is kept: one is the gap before a word, more go into the word's text (at a paragraph's start all)
        let prev = -1, last: Token | undefined;
        for (let w = 0; w < words.length; w++) {
          if (words[w] === "") continue;
          const spaces = prev < 0 ? w : w - prev;
          prev = w;
          const lead = para.length === 0 ? spaces : spaces - 1;
          last = { Text: lead > 0 ? " ".repeat(lead) + words[w] : words[w], Fonts: fonts, Span: span, SpaceBefore: para.length > 0 && spaces > 0 };
          para.push(last);
        }
        const trailing = prev < 0 ? 0 : words.length - 1 - prev;
        // one trailing space stays the gap before the next span's word; several are text
        if (trailing > 1 && last) last.Text += " ".repeat(trailing);
        else if (trailing === 1 && last) last.TrailingSpace = true;
        else if (parts[p].endsWith(" ") && para.length > 0) para[para.length - 1].TrailingSpace = true;
      }
    };
    if (this.Spans.length > 0) {
      for (const s of this.Spans) if (s.IsVisible && s.Text) add(s.Text, this.ResolveSpanFonts(s, scale), s);
    } else if (this.text) {
      add(this.text, this.mainFonts!);
    }
    // a fragment ending with a space puts that space, in its own style, before the NEXT token
    for (const para of paragraphs) {
      for (let i = 0; i < para.length; i++) {
        if (para[i].TrailingSpace && i + 1 < para.length) para[i + 1].Carried = { Fonts: para[i].Fonts, Span: para[i].Span };
      }
    }
    return paragraphs;
  }

  private NewLine(): TextLine { return { Runs: [], Width: 0, Ascent: 0, Descent: 0 }; }

  private Append(line: TextLine, runs: TextRun[]): void {
    for (const r of runs) {
      const last = line.Runs[line.Runs.length - 1];
      if (last && last.Font === r.Font && last.Span === r.Span) { last.Text += r.Text; last.Width += r.Width; }
      else line.Runs.push({ ...r });
      line.Width += r.Width;
      if (r.Fonts.Ascent > line.Ascent) line.Ascent = r.Fonts.Ascent;
      if (r.Fonts.Descent > line.Descent) line.Descent = r.Fonts.Descent;
    }
  }

  /**
   * Word-wraps tokens into lines that fit maxWidth (Infinity = no wrap); keeps the lines that fit maxHeight (at least one)
   * and MaxLines, the last kept one ending with a tail ellipsis (C# / DrawnUi.Rust: a label in a box too short for its
   * text cuts it, not only MaxLines).
   */
  /** The last layout broke a line because the text did not fit: its max-content is wider than the constraint. */
  private wrapped = false;

  /** The last layout cut lines (MaxLines, height, an ellipsis): its lines depend on the room it had. */
  private truncated = false;
  /**
   * Lines laid out without wrapping or cutting stay the same for any room that holds them: reused, while nothing in the
   * label changed (NeedMeasure), for a later measure with at least that width and height (C# 5f24f577 label line reuse).
   */
  private reusable?: { Scale: number; Spacing: number; Width: number; Height: number };

  private LayoutLines(maxWidth: number, scale: number, maxHeight = Infinity): TextLine[] {
    this.wrapped = false; this.truncated = false;
    const wrap = this.lineBreakMode !== "NoWrap" && isFinite(maxWidth);
    // run widths carry the gap after every glyph; the one after a line's last glyph is not drawn
    const sp = this.glyphSpacing;
    const out: TextLine[] = [];
    const empty = (fonts: SpanFonts): TextLine => { const l = this.NewLine(); l.Ascent = fonts.Ascent; l.Descent = fonts.Descent; return l; };

    // the text's wrap tokens change only with the label (NeedMeasure) or the scale
    if (this.NeedMeasure || !this.tokens || this.tokens.Scale !== scale) this.tokens = { Scale: scale, Paragraphs: this.Tokenize(scale) };
    for (const para of this.tokens.Paragraphs) {
      let line = this.NewLine();
      if (out.length > 0 && !para.LineBreak) line.Para = true;
      let lastFonts = this.mainFonts!;
      for (let i = 0; i < para.length; i++) {
        const tok = para[i];
        lastFonts = tok.Fonts;
        // glued fragments (no space between spans) wrap as one word
        let word = this.Segment(tok.Text, tok.Fonts, tok.Span);
        while (i + 1 < para.length && !para[i + 1].SpaceBefore && !para[i + 1].Carried) { i++; word = word.concat(this.Segment(para[i].Text, para[i].Fonts, para[i].Span)); }
        for (;;) {
          // the space the fragment before ends with, then the word's own one, each in its style
          const space = line.Runs.length === 0 ? [] : [
            ...(tok.Carried ? this.Segment(" ", tok.Carried.Fonts, tok.Carried.Span) : []),
            ...(tok.SpaceBefore ? this.Segment(" ", tok.Fonts, tok.Span) : []),
          ];
          const spaceW = this.Width(space), wordW = this.Width(word);
          // C#: a word fits with 1 px of tolerance (the label reports its width in whole pixels, rounded)
          if (!wrap || line.Width + spaceW + wordW - sp - maxWidth <= 1 || (line.Runs.length === 0 && wordW - sp - maxWidth <= 1)) {
            this.Append(line, space); this.Append(line, word);
            break;
          }
          // Chinese / Japanese: the word fills the line up to its last break that fits (C# FitAtBreak)
          const k = this.FitCjk(word, line.Width + spaceW, maxWidth);
          if (k > 0) {
            const [head, rest] = this.SplitWord(word, k);
            this.Append(line, space); this.Append(line, head);
            out.push(line); line = this.NewLine(); line.Wrap = true; word = rest; this.wrapped = true;
            continue;
          }
          if (line.Runs.length > 0) { out.push(line); line = this.NewLine(); line.Wrap = space.length > 0 ? "space" : true; this.wrapped = true; continue; }
          // word longer than the line: break by code points
          for (const r of word) {
            for (const ch of Array.from(r.Text)) {
              const run = this.Segment(ch, r.Fonts, r.Span);
              const chW = this.Width(run);
              if (line.Runs.length > 0 && Math.round(line.Width + chW - sp) > maxWidth) { out.push(line); line = this.NewLine(); line.Wrap = true; this.wrapped = true; }
              this.Append(line, run);
            }
          }
          break;
        }
      }
      out.push(line.Runs.length > 0 ? line : empty(lastFonts));
    }

    let kept = this.maxLines > 0 ? Math.min(out.length, this.maxLines) : out.length;
    if (isFinite(maxHeight)) {
      let used = 0, fit = 0;
      for (let i = 0; i < out.length; i++) {
        const lh = this.OwnLineHeight(out[i]);
        // the block height of the first i + 1 lines: spacing after every line but the last, paragraph space above
        const total = used + lh + (i > 0 ? this.ParagraphSpace(out[i]) : 0);
        if (total > maxHeight && fit > 0) break;
        fit++;
        used = total + this.LineGap(lh);
      }
      kept = Math.min(kept, fit);
    }
    if (kept < out.length) {
      this.truncated = true;
      const last = out[kept - 1];
      // tail truncation cuts the last line by characters (C#: the rest of the paragraph plus the trail, cut to the line):
      // the paragraph's following lines join it, only as much as can still show
      if (this.lineBreakMode === "TailTruncation" && last.Runs.length > 0) {
        const { Ascent, Descent } = last;
        for (let j = kept; j < out.length && out[j].Wrap && Math.round(last.Width - sp) <= maxWidth; j++) {
          const next = out[j];
          if (next.Wrap === "space" && next.Runs.length > 0) this.Append(last, this.Segment(" ", next.Runs[0].Fonts, next.Runs[0].Span));
          this.Append(last, next.Runs);
        }
        last.Ascent = Ascent; last.Descent = Descent;
      }
      out.length = kept;
      const truncates = this.lineBreakMode === "TailTruncation" || this.lineBreakMode === "HeadTruncation" || this.lineBreakMode === "MiddleTruncation";
      if (truncates) {
        const tailRun = last.Runs[last.Runs.length - 1];
        const fonts = tailRun ? tailRun.Fonts : this.mainFonts!;
        const ell = this.Segment("…", fonts, tailRun?.Span);
        const ellW = this.Width(ell);
        // C# CutLineToFit: the line with its ellipsis stays within the width
        while (last.Runs.length > 0 && last.Width + ellW - sp > maxWidth) {
          const r = last.Runs[last.Runs.length - 1];
          const cps = Array.from(r.Text);
          cps.pop();
          while (cps.length > 0 && cps[cps.length - 1] === " ") cps.pop();
          last.Width -= r.Width;
          if (cps.length === 0) { last.Runs.pop(); continue; }
          r.Text = cps.join(""); r.Width = this.Advance(r.Font, r.Text);
          last.Width += r.Width;
        }
        this.Append(last, ell);
      }
    }
    if (sp !== 0) for (const l of out) if (l.Runs.length > 0) l.Width -= sp;
    return out;
  }

  /** A paragraph is right to left when its first strong letter is (DrawnUi.Rust split_bidi). */
  static FirstStrongIsRtl(text: string): boolean {
    for (const ch of text) {
      const cp = ch.codePointAt(0)!;
      // direction marks count as the first strong letter: LRM left to right, RLM and ALM right to left
      if (cp === 0x200e) return false;
      if (cp === 0x200f || cp === 0x061c) return true;
      if (IsRtl(cp)) return true;
      if (/\p{L}/u.test(ch)) return false;
    }
    return false;
  }

  /** The runs of a line cut where its visual run changes; `map` per UTF-16 index of the line text. */
  private SplitByRuns(runs: TextRun[], map: BidiMap): TextRun[] {
    const out: TextRun[] = [];
    let at = 0;
    for (const r of runs) {
      const piece = (from: number, to: number) => {
        const text = r.Text.slice(from, to);
        out.push({ ...r, Text: text, Width: from === 0 && to === r.Text.length ? r.Width : this.Advance(r.Font, text), Level: map.Rtl[at + from] ? 1 : 0, Rank: map.Rank[at + from], At: at + from, Shaped: undefined, X: undefined });
      };
      let from = 0;
      for (let i = 0; i < r.Text.length;) {
        if (i > 0 && map.Rank[at + i] !== map.Rank[at + from]) { piece(from, i); from = i; }
        i += r.Text.codePointAt(i)! > 0xFFFF ? 2 : 1;
      }
      if (r.Text.length > 0) piece(from, r.Text.length);
      at += r.Text.length;
    }
    return out;
  }

  /**
   * After the layout, lines whose text needs shaping or runs right to left (DrawnUi.Rust build_blobs): with
   * right-to-left text every run is cut where its bidirectional run changes (Unicode bidirectional algorithm, ICU, the
   * paragraph direction from its first strong letter); runs that are right to left or need shaping get shaped glyphs;
   * runs are placed in visual order. Lines without such text are left as they are (plain path).
   */
  private ShapeLines(lines: TextLine[]): void {
    const sp = this.glyphSpacing;
    const lineText = (l: TextLine) => l.Runs.map((r) => r.Text).join("");
    const anyRtl = lines.some((l) => l.Runs.some((r) => HasCodePoint(r.Text, IsRtl)));
    let rtlParagraph = false;
    for (let li = 0; li < lines.length; li++) {
      const line = lines[li];
      let bidi = false;
      if (anyRtl) {
        if (li === 0 || line.Para) {
          let end = li + 1;
          while (end < lines.length && !lines[end].Para) end++;
          rtlParagraph = SkiaLabel.FirstStrongIsRtl(lines.slice(li, end).map(lineText).join(""));
        }
        line.Rtl = rtlParagraph;
        const map = BidiRuns(lineText(line), rtlParagraph);
        if (map) { line.Runs = this.SplitByRuns(line.Runs, map); bidi = line.Runs.some((r) => (r.Level ?? 0) > 0); }
      }
      let shaped = false;
      for (const run of line.Runs) {
        const rtl = (run.Level ?? 0) % 2 === 1;
        if (!rtl && !HasCodePoint(run.Text, NeedsShaping)) continue;
        const s = Shape(run.Font, run.Text, rtl, sp);
        if (s) { run.Shaped = s; run.Width = s.Width; shaped = true; }
      }
      if (!shaped && !bidi) continue;
      let width = 0;
      for (const run of line.Runs) width += run.Width;
      line.Width = line.Runs.length > 0 ? width - sp : 0;
      if (bidi) SkiaLabel.PlaceRuns(line.Runs);
    }
  }

  /**
   * Where each run of a line with right-to-left text goes: visual runs left to right; inside a run, pieces (spans, fonts)
   * in logical order, reversed in a right-to-left run.
   */
  private static PlaceRuns(runs: TextRun[]): void {
    const order = runs.map((_, i) => i).sort((a, b) => {
      const ra = runs[a], rb = runs[b];
      if ((ra.Rank ?? 0) !== (rb.Rank ?? 0)) return (ra.Rank ?? 0) - (rb.Rank ?? 0);
      return ((ra.Level ?? 0) % 2 === 1 ? -1 : 1) * ((ra.At ?? 0) - (rb.At ?? 0));
    });
    let x = 0;
    for (const k of order) { runs[k].X = x; x += runs[k].Width; }
  }

  /** A line's own height: its spans' largest ascent plus largest descent, times LineHeight, rounded once to whole pixels. */
  private OwnLineHeight(line: TextLine): number { return Math.round((line.Ascent + line.Descent) * this.lineHeight); }

  private LineHeightPx(line: TextLine): number { return this.lineHeightUniform ? this.uniformLineHeight : this.OwnLineHeight(line); }

  /** C# GetSpaceBetweenLines: the label font's Leading times LineSpacing when it has one, else (LineSpacing - 1) lines. */
  private LineGap(lh: number): number {
    const leading = this.mainFonts?.Leading ?? 0;
    return leading > 0 ? leading * this.lineSpacing : lh * (this.lineSpacing - 1);
  }

  /**
   * As DrawnUi.Net: the baseline sits at the line's bottom minus its descent, the extra space of LineHeight split above and
   * below the text (a line of lh pixels holds lh / LineHeight of text).
   */
  private BaselineIn(line: TextLine, lh: number): number { return lh - (lh - lh / this.lineHeight) / 2 - line.Descent; }

  /** ParagraphSpacing above a line that starts a paragraph (after the first): that many lines of the label's font, with their gap. */
  private ParagraphSpace(line: TextLine): number {
    if (!line.Para || !this.paragraphSpacing) return 0;
    const f = this.mainFonts!, lh = Math.round((f.Ascent + f.Descent) * this.lineHeight);
    return (lh + this.LineGap(lh)) * this.paragraphSpacing;
  }

  private BlockHeight(): number {
    let h = 0;
    for (let i = 0; i < this.lines.length; i++) {
      const lh = this.LineHeightPx(this.lines[i]);
      h += lh + (i < this.lines.length - 1 ? this.LineGap(lh) : 0) + this.ParagraphSpace(this.lines[i]);
    }
    return h;
  }

  /** Pixels of ink outside the lines' advance boxes, at their left and right ends (side bearings, italic slant). */
  private inkLeft = 0;
  private inkRight = 0;

  /** Ink drawn outside the label's box (a "j" hook, an italic slant) is recorded by caches too, as C# draws it whole. */
  override ComputeEffectsMargin(scale: number): Thickness {
    const m = super.ComputeEffectsMargin(scale);
    if (this.inkRight === 0 && this.inkLeft === 0) return m;
    return new Thickness(m.Left + this.inkLeft, m.Top, m.Right + this.inkRight, m.Bottom);
  }

  /**
   * C# (after 106e768a): the ink bounds of the first glyph of each line's leftmost run and the last glyph of its
   * rightmost run, beyond the advance box of that run. Two glyph bounds per line, at measure.
   */
  private MeasureInkOverhang(): [number, number] {
    const sp = this.glyphSpacing;
    let left = 0, right = 0;
    for (const line of this.lines) {
      const runs = line.Runs.filter((r) => r.Text.trim().length > 0);
      if (runs.length === 0) continue;
      const first = runs.reduce((a, b) => ((b.X ?? 0) < (a.X ?? 0) ? b : a)), last = runs.reduce((a, b) => ((b.X ?? 0) >= (a.X ?? 0) ? b : a));
      const firstX = first.X ?? 0, lastEnd = (last.X ?? line.Width) + (last.X === undefined ? 0 : last.Width - sp);
      // ink x of a run's visually first / last glyph, from the line start
      const ends = (r: TextRun, x0: number): [number, number] => {
        if (r.Shaped) {
          const g = r.Shaped.Glyphs, n = g.length;
          if (n === 0) return [x0, x0];
          const b = r.Font.getGlyphBounds([g[0], g[n - 1]]);
          return [x0 + r.Shaped.Positions[0] + b[0], x0 + r.Shaped.Positions[(n - 1) * 2] + b[6]];
        }
        // only the first and the last character matter
        const first = String.fromCodePoint(r.Text.codePointAt(0)!);
        const lastAt = r.Text.length - (r.Text.length > 1 && r.Text.charCodeAt(r.Text.length - 1) >= 0xDC00 && r.Text.charCodeAt(r.Text.length - 1) <= 0xDFFF ? 2 : 1);
        const ids = r.Font.getGlyphIDs(first + r.Text.slice(lastAt));
        const n = ids.length;
        const b = r.Font.getGlyphBounds([ids[0], ids[n - 1]]);
        const lastAdvance = r.Font.getGlyphWidths([ids[n - 1]])[0];
        return [x0 + b[0], x0 + r.Width - sp - lastAdvance + b[6]];
      };
      // a line without placed runs (no bidi): its runs follow each other from x 0, the last ends at the line width
      const lastX0 = last.X ?? (line.Width - (last.Width - sp));
      left = Math.max(left, firstX - ends(first, firstX)[0]);
      right = Math.max(right, ends(last, lastX0)[1] - (last.X === undefined ? line.Width : lastEnd));
    }
    // the box is rounded to whole pixels, so the widest line can end up to half a pixel past it
    let widest = 0;
    for (const line of this.lines) widest = Math.max(widest, line.Width);
    return [Math.max(0, left), Math.max(0, right) + Math.max(0, widest - Math.round(widest))];
  }

  /**
   * Where a line starts inside [left, right] (drawnui-cross 6am): Start and End follow the paragraph's direction (in a
   * right-to-left paragraph Start is the right edge); Center is centered; Fill* lines are not stretched here and sit
   * at the paragraph's start. A line wider than the label starts where its paragraph starts.
   */
  private LineX(line: TextLine, left: number, right: number, lineW: number): number {
    // a line wider than the label (NoWrap) starts where its paragraph starts (the right edge for right-to-left text) and
    // is cut at its end, whatever the alignment (DrawnUi.Net d8f8ad11b)
    if (lineW > right - left) return line.Rtl ? right - lineW : left;
    const a = this.horizontalTextAlignment;
    if (a === "Center") return left + (right - left - lineW) / 2;
    const atEnd = a === "End" ? !line.Rtl : !!line.Rtl;
    return atEnd ? right - lineW : left;
  }

  protected override MeasureAbsolute(widthConstraint: number, heightConstraint: number, scale: number): ScaledSize {
    this.mainFonts = this.ResolveMainFonts(scale);
    const glyphSpacing = scale * (this.characterSpacing - 1);
    if (glyphSpacing !== this.glyphSpacing) { this.glyphSpacing = glyphSpacing; this.runCache = new Map(); this.spanRunCache = new WeakMap(); }
    const px = this.padding.HorizontalThickness * scale, py = this.padding.VerticalThickness * scale;
    const extraH = this.EffectsExtra(scale).H;
    const roomW = widthConstraint - px, roomH = heightConstraint - py - extraH;
    const r = this.reusable;
    if (this.NeedMeasure || !r || r.Scale !== scale || r.Spacing !== glyphSpacing || roomW < r.Width - 0.01 || roomH < r.Height - 0.01) {
      this.lines = this.text || this.Spans.length > 0 ? this.LayoutLines(roomW, scale, roomH) : [];
      this.uniformLineHeight = 0;
      for (const l of this.lines) this.uniformLineHeight = Math.max(this.uniformLineHeight, this.OwnLineHeight(l));
      this.ShapeLines(this.lines);
      // ink past the lines' ends (a "j" hook, an italic slant) is drawing room for caches; widths unchanged
      const [inkLeft, inkRight] = this.MeasureInkOverhang();
      if (inkLeft !== this.inkLeft || inkRight !== this.inkRight) { this.inkLeft = inkLeft; this.inkRight = inkRight; this.InvalidateEffectsMargin(); }
      let widest = 0;
      for (const l of this.lines) widest = Math.max(widest, l.Width);
      this.reusable = this.wrapped || this.truncated ? undefined : { Scale: scale, Spacing: glyphSpacing, Width: widest, Height: this.BlockHeight() };
    }
    let width = 0;
    for (const l of this.lines) width = Math.max(width, l.Width);
    const extra = this.EffectsExtra(scale);
    this.LayoutVersion++;
    // whole pixels rounded, as C#: "Tab" at 16 px (27.56) is 28 wide, "Left" (28.35) 28
    const size = ScaledSize.FromPixels(Math.round(width + extra.W) + px, Math.ceil(this.BlockHeight() + extra.H) + py, scale);
    // fit-content (drawnui-cross 6an): text that had to wrap needs the whole width it was given (min of max-content and it)
    if (this.wrapped && isFinite(widthConstraint)) this.fitContentPixels = { Width: widthConstraint, Height: size.Pixels.Height };
    return size;
  }

  /** True (default): the gradient starts again on every line. False: it runs once over the whole text. */
  GradientByLines = true;
  /**
   * @internal Set by SkiaEditor. A label does not need it: GetGlyphBoxes always returns the position of every letter.
   */
  KeepSpacesOnLineBreaks = false;
  /**
   * @internal Set by SkiaEditor. A label does not need it: GetGlyphBoxes always returns the position of every letter.
   */
  NeedsGlyphPositions = false;
  /** Bumped on every measure: consumers cache GetGlyphBoxes() against it. */
  LayoutVersion = 0;
  /** Height of the first laid-out line in pixels (C# MeasuredLineHeight); 0 before the first measure. */
  get MeasuredLineHeight(): number { return this.lines.length ? this.LineHeightPx(this.lines[0]) : 0; }

  /** Line origins relative to DrawingRect, same alignment math as Paint. */
  private LineGeometry(): { x: number; y: number; w: number; h: number; text: string }[] {
    const scale = this.RenderingScale, d = this.DrawingRect, p = this.padding;
    const left = p.Left * scale, right = d.Width - p.Right * scale, top = p.Top * scale, bottom = d.Height - p.Bottom * scale;
    const extra = this.EffectsExtra(scale);
    const blockH = this.BlockHeight() + extra.H;
    let y = top;
    if (this.verticalTextAlignment === "Center") y = top + (bottom - top - blockH) / 2;
    else if (this.verticalTextAlignment === "End") y = bottom - blockH;
    y += extra.Stroke / 2;
    const out: { x: number; y: number; w: number; h: number; text: string }[] = [];
    for (const line of this.lines) {
      y += this.ParagraphSpace(line);
      const lh = this.LineHeightPx(line);
      const lineW = line.Width + extra.W;
      let x = this.LineX(line, left, right, lineW);
      x += extra.Stroke / 2;
      out.push({ x, y, w: line.Width, h: lh, text: line.Runs.map((r) => r.Text).join("") });
      y += lh + this.LineGap(lh);
    }
    return out;
  }

  /** Laid-out lines with their text index range (a wrapped-away space or line break sits between two lines). */
  GetLineBoxes(): LineBox[] {
    const geo = this.LineGeometry();
    const out: LineBox[] = [];
    let cursor = 0;
    geo.forEach((g, i) => {
      let start = g.text.length ? this.text.indexOf(g.text, cursor) : cursor;
      if (start < 0) start = cursor;
      const end = start + g.text.length;
      out.push({ Line: i, Start: start, End: end, Left: g.x, Top: g.y, Width: g.w, Height: g.h });
      cursor = end;
    });
    return out;
  }

  /** Every code point of the laid-out text with its box (editor caret / selection / hit testing). */
  GetGlyphBoxes(): GlyphBox[] {
    const out: GlyphBox[] = [];
    const geo = this.LineGeometry();
    let cursor = 0;
    this.lines.forEach((line, li) => {
      const g = geo[li];
      let start = g.text.length ? this.text.indexOf(g.text, cursor) : cursor;
      if (start < 0) start = cursor;
      // boxes in logical order, each at its visual place: a right-to-left run fills from its right edge
      let x = g.x, index = start;
      const sp = this.glyphSpacing;
      for (const run of line.Runs) {
        if (run.X !== undefined) x = g.x + run.X;
        const cps = Array.from(run.Text);
        const widths = run.Shaped ? run.Shaped.Advances.map((a) => a - sp) : run.Font.getGlyphWidths(run.Font.getGlyphIDs(run.Text, cps.length));
        const rtl = (run.Level ?? 0) % 2 === 1;
        let right = x + run.Width - sp;
        cps.forEach((cp, k) => {
          const w = widths[k] ?? 0;
          if (rtl) { out.push({ Index: index, Length: cp.length, Line: li, Left: right - w, Top: g.y, Width: w, Height: g.h, Rtl: true }); right -= w + sp; }
          else { out.push({ Index: index, Length: cp.length, Line: li, Left: x, Top: g.y, Width: w, Height: g.h }); x += w + sp; }
          index += cp.length;
        });
        if (rtl) x += run.Width;
      }
      cursor = start + g.text.length;
    });
    return out;
  }
  /** Outline around the letters, drawn behind the fill, StrokeWidth points wide. Transparent = none. */
  StrokeColor: Color = Colors.Transparent;
  /** Width of the outline around the letters in points. Default: 1. */
  StrokeWidth = 1;
  /** Gradient for the outline, used instead of StrokeColor. */
  StrokeGradient?: SkiaGradient;
  /** Color of the text shadow. DropShadowOffsetX and DropShadowOffsetY move it, in points. */
  DropShadowColor: Color = Colors.Transparent;
  /** Blur of the text shadow in points. 0 = no shadow. Default: 2. */
  DropShadowSize = 2;
  /** Horizontal offset of the text shadow in points. Default: 2. */
  DropShadowOffsetX = 2;
  /** Vertical offset of the text shadow in points. Default: 2. */
  DropShadowOffsetY = 2;

  private HasStroke(): boolean { return this.StrokeWidth > 0 && this.StrokeColor !== Colors.Transparent; }
  private HasDropShadow(): boolean { return this.DropShadowSize > 0 && this.DropShadowColor !== Colors.Transparent; }
  /** C# measurement: stroke adds StrokeWidth*2 on each axis, the shadow adds DropShadowSize + offset (pixels). */
  private EffectsExtra(scale: number): { W: number; H: number; Stroke: number } {
    const stroke = this.HasStroke() ? this.StrokeWidth * 2 * scale : 0;
    const sw = this.HasDropShadow() ? (this.DropShadowSize + this.DropShadowOffsetX) * scale : 0;
    const sh = this.HasDropShadow() ? (this.DropShadowSize + this.DropShadowOffsetY) * scale : 0;
    return { W: stroke + sw, H: stroke + sh, Stroke: stroke };
  }
  /**
   * FillGradient goes to one place (C# 9637994b, as DrawnUi.Rust): the background of a label that paints one (a
   * BackgroundColor with alpha above 0), whose glyphs keep TextColor; else the glyphs.
   */
  protected override FillGradientPaintsBackground(): boolean { return this.HasBackground(); }
  private HasBackground(): boolean { return !!this.BackgroundColor && Super.ParseColor(this.BackgroundColor)[3] > 0; }
  /** The gradient the glyphs are painted with: none when the label's background takes FillGradient. */
  protected get TextFillGradient(): SkiaGradient | undefined { return this.HasBackground() ? undefined : this.FillGradient; }

  /**
   * Text alone (no background, stroke, drop shadow, span backgrounds, underline, strikeout or selection) takes a folded
   * opacity into its fill instead of a layer (drawnui-cross 5l); a subclass that paints more keeps the layer.
   */
  protected override FoldsOpacity(): boolean {
    return !this.BackgroundColor && !this.HasStroke() && !this.HasDropShadow() && this.selLength === 0
      && this.Spans.every((s) => !s.BackgroundColor && !s.HasDecorations)
      && this.Paint === SkiaLabel.prototype.Paint && this.PaintBackground === SkiaLabel.prototype.PaintBackground && this.PaintContent === SkiaLabel.prototype.PaintContent;
  }

  protected override Paint(ctx: DrawingContext): void {
    if (this.lines.length === 0 || !this.mainFonts) return;
    const scale = ctx.Scale;
    const d = ctx.Destination;
    const p = this.padding;
    const left = d.Left + p.Left * scale, right = d.Right - p.Right * scale;
    const top = d.Top + p.Top * scale, bottom = d.Bottom - p.Bottom * scale;
    const extra = this.EffectsExtra(scale);
    const blockH = this.BlockHeight() + extra.H;
    let y = top;
    if (this.verticalTextAlignment === "Center") y = top + (bottom - top - blockH) / 2;
    else if (this.verticalTextAlignment === "End") y = bottom - blockH;
    // C#: the glyphs sit strokeOffset in from the left/top of the inflated box, the shadow band stays below/right
    y += extra.Stroke / 2;
    const CKp = Super.CK;
    let strokePaint: InstanceType<typeof CKp.Paint> | undefined, shadowPaint: InstanceType<typeof CKp.Paint> | undefined;
    if (this.HasStroke()) { strokePaint = new CKp.Paint(); strokePaint.setAntiAlias(true); strokePaint.setStyle(CKp.PaintStyle.Stroke); strokePaint.setStrokeWidth(this.StrokeWidth * 2 * scale); strokePaint.setColor(Super.ParseColor(this.StrokeColor)); }
    if (this.HasDropShadow()) { shadowPaint = new CKp.Paint(); shadowPaint.setAntiAlias(true); shadowPaint.setStyle(CKp.PaintStyle.Stroke); shadowPaint.setStrokeWidth(this.DropShadowSize * 2 * scale); shadowPaint.setColor(Super.ParseColor(this.DropShadowColor)); }
    const shadowDx = Math.trunc(this.DropShadowOffsetX * scale), shadowDy = Math.trunc(this.DropShadowOffsetY * scale);

    for (const s of this.Spans) s.Rects.length = 0;

    const CK = Super.CK;
    const paints = new Map<string, InstanceType<typeof CK.Paint>>();
    // `fill`: the glyphs' own paint, which takes a folded opacity (drawnui-cross 5l)
    const paintFor = (color: Color, stroke = 0, fill = false) => {
      const key = color + "|" + stroke + (fill ? "|f" : "");
      let paint = paints.get(key);
      if (!paint) {
        paint = new CK.Paint();
        paint.setColor(Super.ParseColor(color));
        if (fill && this.PaintAlpha < 1) paint.setAlphaf(paint.getColor()[3] * this.PaintAlpha);
        paint.setAntiAlias(true);
        if (stroke > 0) { paint.setStyle(CK.PaintStyle.Stroke); paint.setStrokeWidth(stroke); }
        paints.set(key, paint);
      }
      return paint;
    };
    const canvas = ctx.Context.Canvas;
    const sp = this.glyphSpacing;
    // spaced text: every glyph placed with the gap after it (C# MeasureLineGlyphs positions)
    const drawRun = (run: TextRun, rx: number, ry: number, paint: InstanceType<typeof CK.Paint>) => {
      if (run.Shaped) { canvas.drawGlyphs(run.Shaped.Glyphs, run.Shaped.Positions, rx, ry, run.Font, paint); return; }
      if (sp === 0) { canvas.drawText(run.Text, rx, ry, paint, run.Font); return; }
      const ids = run.Font.getGlyphIDs(run.Text), widths = run.Font.getGlyphWidths(ids);
      const positions = new Float32Array(ids.length * 2);
      for (let k = 0, gx = 0; k < ids.length; k++) { positions[k * 2] = gx; gx += widths[k] + sp; }
      canvas.drawGlyphs(ids, positions, rx, ry, run.Font, paint);
    };
    const gradient = this.TextFillGradient;
    const textRect = new SKRect(left, top, right, bottom);
    for (const line of this.lines) {
      y += this.ParagraphSpace(line);
      const lh = this.LineHeightPx(line);
      const lineW = line.Width + extra.W;
      let x = this.LineX(line, left, right, lineW);
      x += extra.Stroke / 2;
      const baseline = y + this.BaselineIn(line, lh);
      // C# paintDefault gets the gradient over rectDraw, or over line.Bounds per line (GradientByLines)
      const gradientRect = gradient ? (this.GradientByLines ? new SKRect(x, y, x + line.Width, y + lh) : textRect) : undefined;
      if (strokePaint && this.StrokeGradient) this.SetupGradient(strokePaint, this.StrokeGradient, gradientRect ?? new SKRect(x, y, x + line.Width, y + lh));
      const lineX = x;
      for (const run of line.Runs) {
        // a line with right-to-left text places its runs in visual order
        if (run.X !== undefined) x = lineX + run.X;
        const span = run.Span;
        const drawnW = run.Width - sp; // the gap after the run's last glyph is not part of it
        if (span) {
          span.Rects.push(new SKRect(x - d.Left, y - d.Top, x + drawnW - d.Left, y + lh - d.Top));
          if (span.BackgroundColor) canvas.drawRect(CK.LTRBRect(x, y, x + drawnW, y + lh), paintFor(span.BackgroundColor));
        }
        const color = span?.TextColor ?? this.textColor;
        if (run.Text) {
          // C# DrawText order: drop shadow, stroke, fill
          if (shadowPaint) drawRun(run, x + shadowDx, baseline + shadowDy, shadowPaint);
          if (strokePaint) drawRun(run, x, baseline, strokePaint);
          const paint = paintFor(color, 0, true);
          if (gradient && gradientRect) { this.SetupGradient(paint, gradient, gradientRect); if (this.PaintAlpha < 1) paint.setAlphaf(this.PaintAlpha); }
          drawRun(run, x, baseline, paint);
        }
        if (span?.HasDecorations) {
          // same geometry as C# DrawSpanDecorations; CanvasKit exposes no underline/strikeout/x-height metrics,
          // so the C# fallbacks apply: underline 1 scaled px under the baseline, strikeout at half an estimated x-height
          if (span.Underline && span.UnderlineWidth !== 0) {
            const w = span.UnderlineWidth > 0 ? span.UnderlineWidth * scale : -span.UnderlineWidth;
            const yl = Math.round(baseline + scale);
            canvas.drawLine(x, yl, x + drawnW, yl, paintFor(color, w));
          }
          if (span.Strikeout) {
            const yl = Math.round(baseline - (run.Fonts.SizePx * 0.52) / 2);
            canvas.drawLine(x, yl, x + drawnW, yl, paintFor(span.StrikeoutColor, span.StrikeoutWidth * scale));
          }
        }
        x += run.Width;
      }
      y += lh + this.LineGap(lh);
    }
    for (const paint of paints.values()) paint.delete();
    strokePaint?.delete(); shadowPaint?.delete();
    if (this.AccessibilityTextSelectable && this.selLength > 0) this.DrawTextSelection(ctx);
  }

  // ---- span taps (port of C# SkiaLabel.ProcessGestures) ----
  override ProcessGestures(args: SkiaGesturesParameters, apply: GestureEventProcessingInfo): SkiaControl | null {
    if (this.AccessibilityTextSelectable) {
      const consumed = this.ProcessTextSelection(args, apply);
      if (consumed) return consumed;
    }
    if (args.Type === "Tapped" && this.Spans.length > 0) {
      const x = apply.MappedLocation.X + apply.ChildOffset.X - this.DrawingRect.Left;
      const y = apply.MappedLocation.Y + apply.ChildOffset.Y - this.DrawingRect.Top;
      for (const span of this.Spans) {
        if (span.HasTapHandler && span.HitIsInside(x, y)) {
          if (SkiaControl.IsPrimaryPointer(args)) this.PlayRippleAnimation(this.TouchEffectColor, x / this.RenderingScale, y / this.RenderingScale);
          return this.OnSpanTapped(span, args, apply);
        }
      }
    }
    return super.ProcessGestures(args, apply);
  }

  /** Pointer cursor over a tappable span (the label itself may not be tappable). */
  override WantsPointerCursor(x: number, y: number): boolean {
    if (super.WantsPointerCursor(x, y)) return true;
    for (const span of this.Spans) if (span.HasTapHandler && span.HitIsInside(x, y)) return true;
    return false;
  }

  /**
   * Enter, Space or a screen reader's activation: a label whose whole text is a link follows it, wherever the text lies
   * in the label's box. Any other label is tapped as every control.
   */
  override OnAccessibilityActivated(): void {
    const texts = this.Spans.filter((span) => span.Text.trim() !== "");
    if (texts.length === 0 || !texts.every((span) => span.HasTapHandler)) { super.OnAccessibilityActivated(); return; }
    const r = this.OwnPixelRect();
    const center = new SKPoint((r.Left + r.Right) / 2, (r.Top + r.Bottom) / 2);
    const args = new TouchActionEventArgs();
    args.Type = "Released"; args.Location = center; args.StartingLocation = center; args.Scale = this.RenderingScale;
    this.OnSpanTapped(texts[0], SkiaGesturesParameters.Create("Tapped", args), new GestureEventProcessingInfo(center));
    this.Repaint();
  }

  /** Return null to not consume the tap. */
  protected OnSpanTapped(span: TextSpan, args: SkiaGesturesParameters, apply: GestureEventProcessingInfo): SkiaControl | null {
    span.FireTap(new ControlTappedEventArgs(this, args, apply));
    return this;
  }

  // ---- text selection (port of C# SkiaLabel TEXT SELECTION, drawnui-cross 6cb / 6cc) ----

  override get AccessibilityTextSelectable(): boolean { return super.AccessibilityTextSelectable; }
  /**
   * The text can be selected and copied, drawn by the label. Mouse: drag, double
   * click for a word. Touch: long press picks a word, keep the finger down and drag to extend, a Copy button appears.
   * Ctrl+C (Cmd+C) copies and Ctrl+A selects all while the label holds the selection; a click elsewhere drops it. The label
   * takes the mouse press for this, so it no longer reaches controls under it. Free when off. Copies through
   * Super.SetClipboardText.
   */
  override set AccessibilityTextSelectable(v: boolean) { super.AccessibilityTextSelectable = v; if (!v) this.ClearSelection(); }

  private selStart = 0;
  private selLength = 0;
  private anchorStart = 0;
  private anchorEnd = 0;
  private selecting = false;
  private touchSelection = false;
  private copyPressed = false;
  private selectionKeysAttached = false;
  private lastClickMs = 0;
  private lastClickX = 0;
  private lastClickY = 0;
  /** The drawn Copy button of a touch selection, relative to DrawingRect (pixels); empty when none. */
  private copyButton = new SKRect(0, 0, 0, 0);
  private selectionMap?: { Key: string; Source: string; Lines: SelectionLine[] };

  /** Start of the selection in the selection's source: the label's text when the lines are taken from it verbatim, else the drawn lines joined. */
  get SelectionStart(): number { return this.selStart; }
  /** Length of the selection, 0 when nothing is selected. */
  get SelectionLength(): number { return this.selLength; }
  /** The selected text, empty when nothing is selected. */
  get SelectedText(): string {
    if (this.selLength <= 0) return "";
    const source = this.SelectionMap().Source;
    const start = Math.min(Math.max(this.selStart, 0), source.length);
    return source.substr(start, Math.min(Math.max(this.selLength, 0), source.length - start));
  }
  /** Selects a range of the text (see SelectionStart for what the indexes count). */
  Select(start: number, length: number): void {
    const n = this.SelectionMap().Source.length;
    start = Math.min(Math.max(start, 0), n);
    length = Math.min(Math.max(length, 0), n - start);
    if (start === this.selStart && length === this.selLength) return;
    this.selStart = start; this.selLength = length;
    this.UpdateDraw();
  }
  /** Selects all of the text. */
  SelectAll(): void { this.Select(0, this.SelectionMap().Source.length); }
  /** Drops the selection. */
  ClearSelection(): void {
    this.selecting = false; this.copyPressed = false;
    if (this.selLength === 0 && !this.touchSelection) return;
    this.selLength = 0; this.touchSelection = false;
    this.UpdateDraw();
  }
  /** The app showed its own context menu for a touch selection: the drawn Copy button steps aside, the selection stays. */
  HideCopyButton(): void {
    if (!this.touchSelection) return;
    this.touchSelection = false;
    this.copyButton = new SKRect(0, 0, 0, 0);
    this.UpdateDraw();
  }
  /** Puts the selected text on the clipboard through Super.SetClipboardText. False when nothing is selected. */
  CopySelection(): boolean {
    const text = this.SelectedText;
    if (!text) return false;
    Super.SetClipboardText(text);
    return true;
  }

  /** A selectable label takes the canvas focus while text is selected and drops the selection when the focus moves elsewhere. */
  override SetFrameworkFocus(focus: boolean): boolean {
    if (!this.AccessibilityTextSelectable) return super.SetFrameworkFocus(focus);
    if (!focus) this.ClearSelection();
    this.AttachSelectionKeys(focus);
    return true;
  }

  protected override OnDisposing(): void { this.AttachSelectionKeys(false); super.OnDisposing(); }

  private AttachSelectionKeys(attach: boolean): void {
    if (attach === this.selectionKeysAttached) return;
    this.selectionKeysAttached = attach;
    if (attach) KeyboardManager.Subscribe(this.onSelectionKey, SkiaLabel.noChar);
    else KeyboardManager.Unsubscribe(this.onSelectionKey, SkiaLabel.noChar);
  }
  private static readonly noChar = () => {};
  private readonly onSelectionKey = (key: InputKey, e: KeyboardEvent) => {
    // Ctrl+C in a page input or a focused element is that element's copy, not this selection's
    if (KeyboardManager.IsOwnedByElement(e)) return;
    // a drag selected page text: the page copies it
    if (this.Superview?.OwnsTextSelectionKeys) return;
    if (!KeyboardManager.IsControlPressed) return;
    if (key === "KeyC") this.CopySelection();
    else if (key === "KeyA") { e.preventDefault(); this.SelectAll(); }
  };
  private ClaimSelectionFocus(): void { this.Superview?.ReportFocus(this, this); this.AttachSelectionKeys(true); }

  /**
   * The drawn lines mapped onto a source string: the label's text when every line is found in it in order (spaces
   * dropped at wraps are then copied too), else the lines joined, a new line between paragraphs. Each line keeps its
   * caret slots (x of each text index, relative to DrawingRect) and its glyph boxes.
   */
  private SelectionMap(): { Source: string; Lines: SelectionLine[] } {
    const d = this.DrawingRect;
    const key = `${this.LayoutVersion}|${d.Width}|${d.Height}|${this.text}`;
    if (this.selectionMap?.Key === key) return this.selectionMap;
    const boxes = this.GetLineBoxes(), glyphs = this.GetGlyphBoxes();
    const texts = this.lines.map((l) => l.Runs.map((r) => r.Text).join(""));
    const starts: number[] = [];
    let source = this.text ?? "", position = 0, verbatim = true;
    for (const t of texts) {
      const at = source.indexOf(t, position);
      if (at < 0) { verbatim = false; break; }
      starts.push(at); position = at + t.length;
    }
    if (!verbatim) {
      starts.length = 0; source = "";
      texts.forEach((t, i) => { if (i > 0 && this.lines[i].Para) source += "\n"; starts.push(source.length); source += t; });
    }
    const lines: SelectionLine[] = boxes.map((b, i) => {
      const own = glyphs.filter((g) => g.Line === i);
      const rtl = own.some((g) => g.Rtl);
      const slots: { Offset: number; X: number }[] = own.map((g) => ({ Offset: g.Index - b.Start, X: g.Rtl ? g.Left + g.Width : g.Left }));
      slots.push({ Offset: texts[i].length, X: this.lines[i].Rtl ? b.Left : b.Left + b.Width });
      return { Start: starts[i] ?? 0, Length: texts[i].length, Left: b.Left, Right: b.Left + b.Width, Top: b.Top, Bottom: b.Top + b.Height, Rtl: rtl, Slots: slots,
        Boxes: own.map((g) => ({ Offset: g.Index - b.Start, Length: g.Length, Left: g.Left, Right: g.Left + g.Width })) };
    });
    this.selectionMap = { Key: key, Source: source, Lines: lines };
    return this.selectionMap;
  }

  /** Text index under a point relative to DrawingRect (pixels). */
  private IndexAt(x: number, y: number): number {
    const lines = this.SelectionMap().Lines;
    if (lines.length === 0) return 0;
    const line = lines.find((l) => y <= l.Bottom) ?? lines[lines.length - 1];
    let best = 0, bestDistance = Infinity;
    for (const s of line.Slots) { const dx = Math.abs(s.X - x); if (dx < bestDistance) { bestDistance = dx; best = s.Offset; } }
    return line.Start + best;
  }

  private WordAt(index: number): [number, number] {
    const text = this.SelectionMap().Source;
    if (text.length === 0) return [0, 0];
    index = Math.min(Math.max(index, 0), text.length - 1);
    const isWord = (c: string) => /[\p{L}\p{N}_']/u.test(c);
    if (!isWord(text[index]) && index > 0 && isWord(text[index - 1])) index--;
    if (!isWord(text[index])) return [index, index + 1];
    let start = index; while (start > 0 && isWord(text[start - 1])) start--;
    let end = index + 1; while (end < text.length && isWord(text[end])) end++;
    return [start, end];
  }

  /** Text index under a canvas point (pixels), for a selection a page drag makes across labels. */
  TextIndexAtCanvas(x: number, y: number): number {
    const r = this.GetAccessibilityPixelRect();
    if (r.Width <= 0 || r.Height <= 0) return 0;
    return this.IndexAt(x - r.Left, y - r.Top);
  }
  /** Length of the text a selection counts in (see SelectionStart). */
  get SelectableLength(): number { return this.SelectionMap().Source.length; }

  private SelectBetween(index: number): void {
    const start = Math.min(this.anchorStart, index), end = Math.max(this.anchorEnd, index);
    this.Select(start, end - start);
  }

  /** Pointer handling of AccessibilityTextSelectable; null lets the gesture go on as usual. */
  protected ProcessTextSelection(args: SkiaGesturesParameters, apply: GestureEventProcessingInfo): SkiaControl | null {
    const x = apply.MappedLocation.X + apply.ChildOffset.X - this.DrawingRect.Left;
    const y = apply.MappedLocation.Y + apply.ChildOffset.Y - this.DrawingRect.Top;
    const pointer = args.Event.Pointer;
    const mouse = pointer?.DeviceType === "Mouse";
    const onCopy = () => { const b = this.copyButton; return x >= b.Left && x < b.Right && y >= b.Top && y < b.Bottom; };
    switch (args.Type) {
      case "Down": {
        if (this.touchSelection && this.selLength > 0 && onCopy()) { this.copyPressed = true; return this; }
        if (!mouse) return null; // touch: a long press selects, a drag keeps scrolling
        // only the main button selects: a right click keeps the selection for its context menu
        if (pointer && pointer.Button !== "Left") return this.selLength > 0 ? this : null;
        const index = this.IndexAt(x, y);
        // when the click happened (stamped at arrival), not when a frame got to process it
        const now = args.Event.Timestamp;
        const second = now - this.lastClickMs < 450 && Math.hypot(x - this.lastClickX, y - this.lastClickY) < 8 * this.RenderingScale;
        this.lastClickMs = second ? 0 : now; this.lastClickX = x; this.lastClickY = y;
        [this.anchorStart, this.anchorEnd] = second ? this.WordAt(index) : [index, index];
        this.touchSelection = false;
        this.selecting = true;
        this.Select(this.anchorStart, this.anchorEnd - this.anchorStart);
        this.ClaimSelectionFocus();
        return this;
      }
      case "LongPressing": {
        if (mouse) return this.selecting ? this : null;
        const pressed = this.IndexAt(x, y);
        // a long press on the selection keeps it, for the context menu that follows
        if (this.selLength > 0 && pressed >= this.selStart && pressed < this.selStart + this.selLength) {
          [this.anchorStart, this.anchorEnd] = [this.selStart, this.selStart + this.selLength];
          this.touchSelection = true; this.selecting = true;
          this.ClaimSelectionFocus();
          this.UpdateDraw();
          return this;
        }
        [this.anchorStart, this.anchorEnd] = this.WordAt(pressed);
        this.touchSelection = true; this.selecting = true;
        this.Select(this.anchorStart, this.anchorEnd - this.anchorStart);
        this.ClaimSelectionFocus();
        this.UpdateDraw();
        return this;
      }
      case "Panning":
        if (!this.selecting) return null;
        this.SelectBetween(this.IndexAt(x, y));
        return this;
      case "Up":
        if (this.copyPressed) {
          this.copyPressed = false;
          if (onCopy()) { this.CopySelection(); this.ClearSelection(); }
          return this;
        }
        if (this.selecting) { this.selecting = false; return this; }
        return null;
      case "Tapped":
        if (this.copyPressed) return this; // the tap on the Copy button: its Up (after the tap) copies
        if (this.selLength <= 0) return null; // nothing selected: span links and Tapped still get the tap
        if (!mouse) this.ClearSelection(); // a tap drops a touch selection
        // a click that selected (double click) is the label's: unconsumed, the canvas would read it as a tap on empty
        // space and take the focus, and with it the selection
        return this;
    }
    return null;
  }

  /** Draws the selection over the lines just drawn, and the Copy button of a touch selection. */
  protected DrawTextSelection(ctx: DrawingContext): void {
    const CK = Super.CK, map = this.SelectionMap(), canvas = ctx.Context.Canvas, d = ctx.Destination, scale = ctx.Scale;
    const paint = new CK.Paint();
    paint.setAntiAlias(true);
    paint.setColor(Super.ParseColor(SkiaLabel.TextSelectionColor));
    const start = this.selStart, end = this.selStart + this.selLength;
    let first: SKRect | undefined, last: SKRect | undefined;
    map.Lines.forEach((line, i) => {
      const lineEnd = line.Start + line.Length;
      const a = Math.max(start, line.Start), b = Math.min(end, lineEnd);
      const continues = end > lineEnd && i < map.Lines.length - 1;
      if (a > b || (a === b && !continues)) return;
      let rect: SKRect | undefined;
      if (line.Rtl) {
        // right-to-left text: the selected characters' boxes, blocks across a direction change
        for (const g of line.Boxes) {
          if (g.Offset < a - line.Start || g.Offset >= b - line.Start) continue;
          const block = new SKRect(d.Left + g.Left, d.Top + line.Top, d.Left + g.Right, d.Top + line.Bottom);
          canvas.drawRect(CK.LTRBRect(block.Left, block.Top, block.Right, block.Bottom), paint);
          rect = rect ? new SKRect(Math.min(rect.Left, block.Left), block.Top, Math.max(rect.Right, block.Right), block.Bottom) : block;
        }
        if (!rect) return;
      } else {
        const slotX = (offset: number) => line.Slots.find((s) => s.Offset >= offset)?.X ?? line.Right;
        const x0 = slotX(a - line.Start), x1 = continues && b === lineEnd ? line.Right : slotX(b - line.Start);
        rect = new SKRect(d.Left + x0, d.Top + line.Top, d.Left + Math.max(x1, x0 + scale), d.Top + line.Bottom);
        canvas.drawRect(CK.LTRBRect(rect.Left, rect.Top, rect.Right, rect.Bottom), paint);
      }
      first ??= rect; last = rect;
    });
    this.copyButton = new SKRect(0, 0, 0, 0);
    if (!this.touchSelection || !first || !last) { paint.delete(); return; }

    // the Copy button inside the label (its cache clips and its hit box is the label): above the selection, else below
    // it, else beside it on the same line, overlapping only when none fits
    const font = Super.GetFont(this.fontFamily || Super.DefaultFontAlias, 400, false, 14 * scale);
    const caption = SkiaLabel.CopyButtonText;
    const textWidth = font.getGlyphWidths(font.getGlyphIDs(caption)).reduce((s: number, w: number) => s + w, 0);
    const height = 32 * scale, width = textWidth + 28 * scale, gap = 6 * scale;
    const clamp = (v: number, lo: number, hi: number) => Math.min(Math.max(v, lo), Math.max(lo, hi));
    const centered = clamp((first.Left + first.Right) / 2 - width / 2, d.Left, d.Right - width);
    const middle = clamp((first.Top + first.Bottom) / 2 - height / 2, d.Top, d.Bottom - height);
    let bx: number, by: number;
    if (first.Top - gap - height >= d.Top) [bx, by] = [centered, first.Top - gap - height];
    else if (last.Bottom + gap + height <= d.Bottom) [bx, by] = [centered, last.Bottom + gap];
    else if (first.Right + gap + width <= d.Right) [bx, by] = [first.Right + gap, middle];
    else if (first.Left - gap - width >= d.Left) [bx, by] = [first.Left - gap - width, middle];
    else [bx, by] = [centered, Math.max(d.Top, d.Bottom - height)];
    paint.setColor(CK.Color(33, 37, 41, 235 / 255));
    canvas.drawRRect(CK.RRectXY(CK.LTRBRect(bx, by, bx + width, by + height), height / 2, height / 2), paint);
    paint.setColor(CK.WHITE);
    const m = font.getMetrics();
    canvas.drawText(caption, bx + width / 2 - textWidth / 2, by + height / 2 - (m.ascent + m.descent) / 2, paint, font);
    paint.delete();
    this.copyButton = new SKRect(bx - d.Left, by - d.Top, bx + width - d.Left, by + height - d.Top);
  }
}
