import type { SkiaControl } from "../core/SkiaControl";
import type { GestureEventProcessingInfo, SkiaGesturesParameters } from "../core/Gestures";
import { type Color, Colors } from "../core/Types";
import { SkiaLabel } from "./SkiaLabel";
import { TextSpan } from "./TextSpan";
import { fromMarkdown } from "mdast-util-from-markdown";
import { gfmStrikethroughFromMarkdown } from "mdast-util-gfm-strikethrough";
import { gfmStrikethrough } from "micromark-extension-gfm-strikethrough";
import type { Definition, Nodes, PhrasingContent, RootContent } from "mdast";

/** Inline emphasis state while walking markdown (C# isBold / isItalic / isStrikethrough / heading flags). */
interface InlineState { bold: boolean; italic: boolean; strike: boolean; heading: 0 | 1 | 2 | 3; code: boolean }

/**
 * Mirrors DrawnUi SkiaRichLabel: a SkiaLabel whose Text is markdown, rendered as TextSpans.
 * Reads CommonMark, as C# (CommonMark.NET) does, plus ~~strikethrough~~: headings, paragraphs, quotes, bullet and
 * numbered lists, fenced and indented code, inline code, bold, italic, links (tap -> LinkTapped). HTML and
 * images show as text.
 */
export class SkiaRichLabel extends SkiaLabel {
  // DrawnUi static defaults
  static ColorLink: Color = "#6495ED";
  static ColorCodeBackground: Color = "#696969";
  static ColorCodeBlock: Color = "#222222";
  static ColorCode: Color = Colors.White;
  static ColorStrikeout: Color = Colors.Red;
  static MaskPrefixBullet = "• ";
  static MaskPrefixNumbered = "{0}. ";

  private markdownEnabled = true;
  private linkColor: Color = SkiaRichLabel.ColorLink;
  private codeTextColor: Color = SkiaRichLabel.ColorCode;
  private headingTextColor: Color = SkiaRichLabel.ColorCode;
  private codeBlockBackgroundColor: Color = SkiaRichLabel.ColorCodeBlock;
  private codeBackgroundColor: Color = SkiaRichLabel.ColorCodeBackground;
  private strikeoutColor: Color = SkiaRichLabel.ColorStrikeout;
  private prefixBullet = SkiaRichLabel.MaskPrefixBullet;
  private prefixNumbered = SkiaRichLabel.MaskPrefixNumbered;
  private underlineLink = true;
  private underlineWidth = -1;

  /** Called with the address when the user taps a [text](url) link. */
  LinkTapped?: (sender: SkiaRichLabel, url: string) => void;

  private Style<K extends keyof this>(key: K, v: this[K]): void { if (this[key] !== v) { this[key] = v; this.RebuildSpans(); } }

  /** false = one literal span, no parsing (unicode/emoji without formatting). */
  get MarkdownEnabled(): boolean { return this.markdownEnabled; }
  set MarkdownEnabled(v: boolean) { this.Style("markdownEnabled" as keyof this, v as this[keyof this]); }
  get LinkColor(): Color { return this.linkColor; }
  set LinkColor(v: Color) { this.Style("linkColor" as keyof this, v as this[keyof this]); }
  get CodeTextColor(): Color { return this.codeTextColor; }
  set CodeTextColor(v: Color) { this.Style("codeTextColor" as keyof this, v as this[keyof this]); }
  get HeadingTextColor(): Color { return this.headingTextColor; }
  set HeadingTextColor(v: Color) { this.Style("headingTextColor" as keyof this, v as this[keyof this]); }
  get CodeBlockBackgroundColor(): Color { return this.codeBlockBackgroundColor; }
  set CodeBlockBackgroundColor(v: Color) { this.Style("codeBlockBackgroundColor" as keyof this, v as this[keyof this]); }
  get CodeBackgroundColor(): Color { return this.codeBackgroundColor; }
  set CodeBackgroundColor(v: Color) { this.Style("codeBackgroundColor" as keyof this, v as this[keyof this]); }
  get StrikeoutColor(): Color { return this.strikeoutColor; }
  set StrikeoutColor(v: Color) { this.Style("strikeoutColor" as keyof this, v as this[keyof this]); }
  get PrefixBullet(): string { return this.prefixBullet; }
  set PrefixBullet(v: string) { this.Style("prefixBullet" as keyof this, v as this[keyof this]); }
  /** `{0}` is replaced by the item number. */
  get PrefixNumbered(): string { return this.prefixNumbered; }
  set PrefixNumbered(v: string) { this.Style("prefixNumbered" as keyof this, v as this[keyof this]); }
  get UnderlineLink(): boolean { return this.underlineLink; }
  set UnderlineLink(v: boolean) { this.Style("underlineLink" as keyof this, v as this[keyof this]); }
  get UnderlineWidth(): number { return this.underlineWidth; }
  set UnderlineWidth(v: number) { this.Style("underlineWidth" as keyof this, v as this[keyof this]); }

  // C# SetTextInternal: spans are rebuilt on every change.
  /** Text with Markdown formatting. */
  override get Text(): string { return super.Text; }
  override set Text(v: string) { super.Text = v; this.RebuildSpans(); }

  // headings scale from the label's FontSize, so rebuild when it changes
  override get FontSize(): number { return super.FontSize; }
  override set FontSize(v: number) { super.FontSize = v; this.RebuildSpans(); }

  /** C# OnLinkTapped: raises LinkTapped; override to open the url yourself. */
  OnLinkTapped(url: string, _text: string): void { this.LinkTapped?.(this, url); }

  protected override OnSpanTapped(span: TextSpan, args: SkiaGesturesParameters, apply: GestureEventProcessingInfo): SkiaControl | null {
    if (span.Tag) { this.OnLinkTapped(span.Tag, span.Text); return this; }
    return super.OnSpanTapped(span, args, apply);
  }

  // ---- markdown -> spans ----
  private hadParagraph = false;
  /** Link reference definitions of the document: identifier -> address. */
  private readonly definitions = new Map<string, string>();

  private RebuildSpans(): void {
    for (const s of this.Spans) s.Parent = undefined;
    this.Spans.length = 0;
    this.hadParagraph = false;
    const text = super.Text;
    if (text) {
      if (!this.markdownEnabled) this.AddTextSpan(text, SkiaRichLabel.Plain());
      else this.RenderDocument(text);
    }
    this.Update();
  }

  private static Plain(): InlineState { return { bold: false, italic: false, strike: false, heading: 0, code: false }; }

  /** C# AddTextSpan + SpanWithAttributes: one span per fragment carrying the current inline state. */
  private AddTextSpan(text: string, state: InlineState, modify?: (span: TextSpan) => void): TextSpan | undefined {
    if (!text) return undefined;
    const span = new TextSpan();
    span.Parent = this;
    span.Text = text;
    span.IsBold = state.bold;
    span.IsItalic = state.italic;
    span.Strikeout = state.strike;
    if (state.strike) span.StrikeoutColor = this.strikeoutColor;
    if (state.heading === 1) { span.IsBold = true; span.FontSize = this.FontSize + 9; span.TextColor = this.headingTextColor; }
    else if (state.heading === 2) { span.IsBold = true; span.FontSize = this.FontSize + 4; span.TextColor = this.headingTextColor; }
    else if (state.heading === 3) { span.IsBold = true; span.FontSize = this.FontSize + 2; span.TextColor = this.headingTextColor; }
    modify?.(span);
    this.Spans.push(span);
    return span;
  }

  /** C# RenderInline(LineBreak): a "\n" appended to the last span (or a span of its own). */
  private LineBreak(): void {
    const last = this.Spans[this.Spans.length - 1];
    if (last) last.Text += "\n";
    else this.AddTextSpan("\n", SkiaRichLabel.Plain());
  }

  private RenderDocument(text: string): void {
    const tree = fromMarkdown(text, {
      extensions: [gfmStrikethrough({ singleTilde: false })],
      mdastExtensions: [gfmStrikethroughFromMarkdown()],
    });
    this.definitions.clear();
    const collect = (node: Nodes) => {
      if (node.type === "definition") this.definitions.set((node as Definition).identifier, (node as Definition).url);
      else if ("children" in node) for (const child of node.children) collect(child as Nodes);
    };
    collect(tree);
    for (const block of tree.children) this.RenderBlock(block, SkiaRichLabel.Plain());
  }

  /** C# RenderBlock: every block starts on a line of its own; a list item's first block carries its prefix. */
  private RenderBlock(block: RootContent, state: InlineState, prefix?: string): void {
    switch (block.type) {
      case "heading":
        this.BeginBlock();
        this.RenderInlines(block.children, { ...state, heading: Math.min(3, block.depth) as 1 | 2 | 3 });
        break;
      case "paragraph":
        this.BeginBlock();
        if (prefix) this.AddTextSpan(prefix, state);
        this.RenderInlines(block.children, state);
        break;
      case "code":
        this.BeginBlock();
        if (prefix) this.AddTextSpan(prefix, state);
        block.value.split("\n").forEach((line, n) => {
          if (n > 0) this.LineBreak();
          this.AddTextSpan(line, { ...state, code: true }, (s) => { s.TextColor = this.codeTextColor; s.BackgroundColor = this.codeBlockBackgroundColor; });
        });
        break;
      case "html": // shown as written, not interpreted
        this.BeginBlock();
        if (prefix) this.AddTextSpan(prefix, state);
        this.AddText(block.value, state);
        break;
      case "list": {
        let number = block.start ?? 1;
        for (const item of block.children) {
          const mark = block.ordered ? this.prefixNumbered.replace("{0}", String(number++)) : this.prefixBullet;
          item.children.forEach((child, n) => this.RenderBlock(child, state, n === 0 ? mark : undefined));
        }
        break;
      }
      case "blockquote":
        block.children.forEach((child, n) => this.RenderBlock(child, state, n === 0 ? prefix : undefined));
        break;
      default: // thematic break, link definitions: nothing to draw
        break;
    }
  }

  /** Blocks are separated by one line break once something was emitted (C# hadParagraph). */
  private BeginBlock(): void {
    if (this.hadParagraph) this.LineBreak();
    this.hadParagraph = true;
  }

  /** Text where every "\n" (a soft line break) ends the span before it, as C# RenderInline(SoftBreak). */
  private AddText(text: string, state: InlineState): void {
    text.split("\n").forEach((part, n) => {
      if (n > 0) this.LineBreak();
      this.AddTextSpan(part, state);
    });
  }

  /** C# RenderInline: emphasis, strong and strikethrough add to the state of their children. */
  private RenderInlines(nodes: PhrasingContent[], state: InlineState): void {
    for (const node of nodes) {
      switch (node.type) {
        case "text":
        case "html": // shown as written, not interpreted
          this.AddText(node.value, state);
          break;
        case "break":
          this.LineBreak();
          break;
        case "inlineCode":
          this.AddTextSpan(node.value, { ...state, code: true }, (s) => { s.TextColor = this.codeTextColor; s.BackgroundColor = this.codeBackgroundColor; });
          break;
        case "strong":
          this.RenderInlines(node.children, { ...state, bold: true });
          break;
        case "emphasis":
          this.RenderInlines(node.children, { ...state, italic: true });
          break;
        case "delete":
          this.RenderInlines(node.children, { ...state, strike: true });
          break;
        case "image":
        case "imageReference":
          this.AddText(node.alt ?? "", state);
          break;
        case "link":
        case "linkReference": {
          const url = node.type === "link" ? node.url : this.definitions.get(node.identifier) ?? "";
          if (node.type === "linkReference" && !url) { this.RenderInlines(node.children, state); break; }
          const label = SkiaRichLabel.LabelText(node.children) || url;
          this.AddTextSpan(label, state, (s) => { s.Tag = url; s.TextColor = this.linkColor; s.Underline = this.underlineLink; s.UnderlineWidth = this.underlineWidth; s.ForceCaptureInput = true; });
          break;
        }
        default:
          break;
      }
    }
  }

  /** C# GetLinkLabelText: the words of a link label without their markup. */
  private static LabelText(nodes: PhrasingContent[]): string {
    let text = "";
    for (const node of nodes) {
      if (node.type === "text" || node.type === "inlineCode" || node.type === "html") text += node.value;
      else if (node.type === "break") text += "\n";
      else if (node.type === "image" || node.type === "imageReference") text += node.alt ?? "";
      else if ("children" in node) text += SkiaRichLabel.LabelText(node.children as PhrasingContent[]);
    }
    return text;
  }
}
