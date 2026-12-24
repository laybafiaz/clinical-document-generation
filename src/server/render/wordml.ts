// A section's markdown as WordprocessingML in a template's own styles: paragraphs in its body style, bullets and
// numbered lists in its list styles, tables in its table style, captions in its caption style. Runs carry only
// bold, italic, subscript, superscript and an optional highlight, so every font, size and colour comes from the
// template. The markdown is read as the browser's Word export reads it (lib/render/testDocument.ts cleanDocument
// and the same token rules), so the two exports say the same thing.
import { marked, type Token, type Tokens } from "marked";
import { cleanDocument } from "../../lib/render/testDocument";
import { htmlPieces, htmlText, isLineBreak, scriptParts } from "../../lib/render/markup";
import type { TemplateStyles } from "./templateMap";
import { escapeXml } from "./xml";

export interface RunStyle {
  bold?: boolean;
  italic?: boolean;
  highlight?: boolean;
}

export interface WordContext {
  styles: TemplateStyles;
  // The width a table spans, in twentieths of a point.
  widthTwips: number;
  // Every run highlighted (yellow), for a section left for an author.
  highlight?: boolean;
  // A figure image as a run: the drawing, or a note when it cannot be shown. Without it, an image is its alt text.
  figure?: (href: string, alt: string, style: RunStyle) => string;
}

// --- runs -----------------------------------------------------------------------------------------------------

function runProperties(style: RunStyle, script?: "sub" | "sup"): string {
  const parts = [
    style.bold ? "<w:b/>" : "",
    style.italic ? "<w:i/>" : "",
    style.highlight ? '<w:highlight w:val="yellow"/>' : "",
    script ? `<w:vertAlign w:val="${script === "sub" ? "subscript" : "superscript"}"/>` : "",
  ].join("");
  return parts ? `<w:rPr>${parts}</w:rPr>` : "";
}

// Text as runs: a tab and a line break as themselves, subscript and superscript marks (markup.ts) as raised and
// lowered runs.
export function textRuns(text: string, style: RunStyle = {}): string {
  return scriptParts(text)
    .map((part) => {
      const body = part.text
        .split(/(\t|\r?\n)/)
        .map((piece) => (piece === "\t" ? "<w:tab/>" : /^\r?\n$/.test(piece) ? "<w:br/>" : piece ? `<w:t xml:space="preserve">${escapeXml(piece)}</w:t>` : ""))
        .join("");
      return `<w:r>${runProperties(style, part.script)}${body}</w:r>`;
    })
    .join("");
}

export const breakRun = (style: RunStyle = {}): string => `<w:r>${runProperties(style)}<w:br/></w:r>`;

function decode(text: string): string {
  return text.replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'");
}

// marked keeps a link's and an image's text as written; a backslash before punctuation is markdown, not text.
const unescaped = (text: string) => text.replace(/\\([!-/:-@[-`{-~])/g, "$1");
const MARKS = /[-]/g;

function imageRuns(image: Tokens.Image, style: RunStyle, context: WordContext): string {
  const alt = unescaped(image.text || "").replace(MARKS, "");
  if (context.figure) return context.figure(image.href, alt, style);
  return alt ? textRuns(alt, style) : "";
}

function htmlRuns(raw: string, style: RunStyle): string {
  if (isLineBreak(raw)) return breakRun(style);
  return htmlPieces(raw)
    .map((piece) => textRuns(piece.text, piece.note ? { ...style, italic: true } : style))
    .join("");
}

function tokenText(token: Token): string {
  const text = "text" in token && typeof token.text === "string" ? token.text : token.raw;
  return decode(text);
}

// Inline tokens as runs, as testDocument.ts runs() reads them.
export function inlineRuns(tokens: readonly Token[] | undefined, style: RunStyle, context: WordContext): string {
  return (tokens ?? []).map((token) => inlineRun(token, style, context)).join("");
}

function inlineRun(token: Token, style: RunStyle, context: WordContext): string {
  switch (token.type) {
    case "strong":
      return inlineRuns((token as Tokens.Strong).tokens, { ...style, bold: true }, context);
    case "em":
      return inlineRuns((token as Tokens.Em).tokens, { ...style, italic: true }, context);
    case "br":
      return breakRun(style);
    case "image":
      return imageRuns(token as Tokens.Image, style, context);
    case "html":
      return htmlRuns(token.raw, style);
    default:
      if ("tokens" in token && Array.isArray(token.tokens) && token.tokens.length) return inlineRuns(token.tokens, style, context);
      return tokenText(token) ? textRuns(tokenText(token), style) : "";
  }
}

// --- blocks ---------------------------------------------------------------------------------------------------

export function paragraphXml(styleId: string, runs: string, properties = ""): string {
  return `<w:p><w:pPr><w:pStyle w:val="${escapeXml(styleId)}"/>${properties}</w:pPr>${runs}</w:p>`;
}

const base = (context: WordContext): RunStyle => (context.highlight ? { highlight: true } : {});

function listXml(list: Tokens.List, context: WordContext): string {
  const { styles } = context;
  return list.items
    .map((item, index) => {
      const nested = item.tokens.filter((child) => child.type === "list") as Tokens.List[];
      const inline = item.tokens.filter((child) => child.type !== "list").flatMap((child) => ("tokens" in child && Array.isArray(child.tokens) ? child.tokens : [child]));
      const prefix = list.ordered ? `${Number(list.start || 1) + index}. ` : styles.defined.bullet ? "" : "• ";
      const runs = `${prefix ? textRuns(prefix, base(context)) : ""}${inlineRuns(inline, base(context), context)}`;
      return `${listParagraph(list.ordered, runs, styles)}${nested.map((child) => listXml(child, context)).join("")}`;
    })
    .join("");
}

// A bullet takes the template's bullet style and its numbering. A numbered item is numbered by hand ("1. "), in
// the template's numbered-list style with that style's own numbering turned off: Word continues a list style's
// numbering across every list in the document, so each list here would not start at 1.
function listParagraph(ordered: boolean, runs: string, styles: TemplateStyles): string {
  if (!ordered) return paragraphXml(styles.defined.bullet ? styles.bullet : styles.body, runs);
  if (!styles.defined.number) return paragraphXml(styles.body, runs);
  return paragraphXml(styles.number, runs, '<w:numPr><w:ilvl w:val="0"/><w:numId w:val="0"/></w:numPr>');
}

const BORDERS = ["top", "left", "bottom", "right", "insideH", "insideV"]
  .map((side) => `<w:${side} w:val="single" w:sz="4" w:space="0" w:color="BFBFBF"/>`)
  .join("");

function cellXml(cell: Tokens.TableCell, header: boolean, width: number, context: WordContext): string {
  const style = header ? { ...base(context), bold: true } : base(context);
  return `<w:tc><w:tcPr><w:tcW w:w="${width}" w:type="dxa"/></w:tcPr>${paragraphXml(context.styles.body, inlineRuns(cell.tokens, style, context))}</w:tc>`;
}

// A table in the template's table style, as wide as the text, its first row repeated as a header on each page.
// Without a table style in the template, it is drawn with thin grey borders as the browser export draws it.
function tableXml(table: Tokens.Table, context: WordContext): string {
  const columns = Math.max(1, table.header.length);
  const width = Math.floor(context.widthTwips / columns);
  const { styles } = context;
  const properties = [
    `<w:tblStyle w:val="${escapeXml(styles.table)}"/>`,
    '<w:tblW w:w="5000" w:type="pct"/>',
    styles.defined.table ? "" : `<w:tblBorders>${BORDERS}</w:tblBorders>`,
    '<w:tblLayout w:type="fixed"/>',
    '<w:tblLook w:val="04A0" w:firstRow="1" w:lastRow="0" w:firstColumn="1" w:lastColumn="0" w:noHBand="0" w:noVBand="1"/>',
  ].join("");
  const grid = Array.from({ length: columns }, () => `<w:gridCol w:w="${width}"/>`).join("");
  const row = (cells: Tokens.TableCell[], header: boolean) => {
    const padded = Array.from({ length: columns }, (_, at) => cells[at] ?? { text: "", tokens: [], header, align: null });
    return `<w:tr>${header ? "<w:trPr><w:tblHeader/></w:trPr>" : ""}${padded.map((cell) => cellXml(cell as Tokens.TableCell, header, width, context)).join("")}</w:tr>`;
  };
  const rows = [row(table.header, true), ...table.rows.map((cells) => row(cells, false))].join("");
  // An empty paragraph after it keeps it from joining a table that follows.
  return `<w:tbl><w:tblPr>${properties}</w:tblPr><w:tblGrid>${grid}</w:tblGrid>${rows}</w:tbl>${paragraphXml(styles.body, "")}`;
}

const isFigureOnly = (token: Token): boolean =>
  token.type === "paragraph" && (token as Tokens.Paragraph).tokens.filter((child) => child.raw.trim()).every((child) => child.type === "image");

function blockXml(token: Token, context: WordContext, caption: boolean): string {
  const { styles } = context;
  switch (token.type) {
    case "heading":
      // A heading inside a section's content is bold body text: the template's headings are its own outline.
      return paragraphXml(styles.body, inlineRuns((token as Tokens.Heading).tokens, { ...base(context), bold: true }, context));
    case "paragraph":
      return paragraphXml(caption && styles.defined.caption ? styles.caption : styles.body, inlineRuns((token as Tokens.Paragraph).tokens, base(context), context));
    case "list":
      return listXml(token as Tokens.List, context);
    case "table":
      return tableXml(token as Tokens.Table, context);
    case "blockquote":
      return paragraphXml(styles.body, inlineRuns((token as Tokens.Blockquote).tokens, { ...base(context), italic: true }, context));
    case "html":
      return htmlText(token.raw).trim() ? paragraphXml(styles.body, htmlRuns(token.raw, base(context))) : "";
    case "code":
      return paragraphXml(styles.body, textRuns((token as Tokens.Code).text, base(context)));
    default:
      return "";
  }
}

// A section's markdown as the template's blocks. The paragraph after a figure is its caption.
export function markdownXml(markdown: string, context: WordContext): string {
  const tokens = marked.lexer(cleanDocument(markdown), { gfm: true }).filter((token) => token.type !== "space");
  return tokens.map((token, index) => blockXml(token, context, index > 0 && token.type === "paragraph" && isFigureOnly(tokens[index - 1]))).join("");
}

// One line in the template's body style.
export const lineXml = (text: string, styles: TemplateStyles, style: RunStyle = {}): string => paragraphXml(styles.body, textRuns(text, style));
