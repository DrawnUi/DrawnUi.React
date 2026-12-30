// SkiaRichLabel reads every text of markdown-samples.json (`npm run check:markdown-samples`) into the spans DrawnUi.Net
// gives (src/Net/Tests/DrawnUi.Net.Tests/MarkdownSamplesTests.cs, the same file in every engine, kept unchanged here).
// A span is [marks, text] or [marks, text, url]: b bold, i italic, s strikethrough, c code, k code block, l link,
// 1 2 3 heading. Neighbours with the same marks are one span, a line break belongs to the span before it.
import { readFileSync } from "node:fs";
import { SkiaRichLabel } from "../src/index.ts";

const samples = JSON.parse(readFileSync(`${process.cwd()}/dev/markdown-samples.json`, "utf8")) as { name: string; markdown: string; spans: string[][] }[];

function read(markdown: string): string[][] {
  const label = new SkiaRichLabel();
  label.FontSize = 16;
  label.CodeBackgroundColor = "#FF0000";
  label.Text = markdown;
  const all: string[][] = [];
  for (const span of label.Spans) {
    const heading = span.FontSize === 25 ? "1" : span.FontSize === 20 ? "2" : span.FontSize === 18 ? "3" : "";
    const url = span.Tag ?? "";
    const marks = heading
      + (span.IsBold && heading === "" ? "b" : "")
      + (span.IsItalic ? "i" : "")
      + (span.Strikeout ? "s" : "")
      + (span.BackgroundColor === "#FF0000" ? "c" : "")
      + (span.BackgroundColor === label.CodeBlockBackgroundColor ? "k" : "")
      + (url ? "l" : "");
    const last = all[all.length - 1];
    if (last && last[0] === marks && (last[2] ?? "") === url) last[1] += span.Text;
    else all.push(url ? [marks, span.Text, url] : [marks, span.Text]);
  }
  return all;
}

let fail = 0;
for (const s of samples) {
  const got = JSON.stringify(read(s.markdown)), expected = JSON.stringify(s.spans);
  if (got !== expected) { fail++; console.log(`FAIL ${s.name}\n  expected ${expected}\n  got      ${got}`); }
}
// not in the shared texts: HTML and images keep their words visible, MarkdownEnabled = false is one literal span
const extra: [string, string, string[][]][] = [
  ["inline HTML", "Use List<int> and <b>bold</b>", [["", "Use List<int> and <b>bold</b>"]]],
  ["HTML block", "<div>\nhi\n</div>", [["", "<div>\nhi\n</div>"]]],
  ["image", "See ![a cat](cat.png) here", [["", "See a cat here"]]],
];
for (const [name, markdown, spans] of extra) {
  const got = JSON.stringify(read(markdown)), expected = JSON.stringify(spans);
  if (got !== expected) { fail++; console.log(`FAIL ${name}\n  expected ${expected}\n  got      ${got}`); }
}
const literal = new SkiaRichLabel();
literal.MarkdownEnabled = false;
literal.Text = "**not** _parsed_";
if (literal.Spans.length !== 1 || literal.Spans[0].Text !== "**not** _parsed_") { fail++; console.log("FAIL MarkdownEnabled = false"); }
const total = samples.length + extra.length + 1;
console.log(`${total - fail} of ${total} pass`);
process.exit(fail ? 1 : 0);
