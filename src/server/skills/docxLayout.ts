// A Word document as the skill builder reads it: every paragraph whole, with its style and font, tables as rows,
// images, endnote and footnote markers, and blank separator paragraphs, under a summary of the fonts, styles and
// caption positions used. A plain-text reading loses all of that, and with it the formatting a skill must teach.
import { unescapeXml, unzipBounded } from "../skill-sessions/sources";
import { elementsOf, innerOf, nextElement, paragraphsOf, scanElements, tagsOf, type WordElement } from "./wordParagraphs";

interface RunFormat {
  font: string;
  size: number;
  bold: boolean;
}

interface Paragraph {
  kind: "p";
  style: string;
  format: RunFormat;
  text: string;
  image: boolean;
  spacing: boolean;
}

interface Table {
  kind: "tbl";
  rows: string[][];
  format: RunFormat;
}

type Block = Paragraph | Table;

const NONE: RunFormat = { font: "", size: 0, bold: false };

function attr(xml: string, tag: string, name: string): string {
  const pattern = new RegExp(String.raw`\b${name}="([^"]*)"`);
  for (const attrs of tagsOf(xml, tag)) {
    const match = pattern.exec(attrs);
    if (match) return match[1];
  }
  return "";
}

function formatOf(rPr: string, base: RunFormat): RunFormat {
  const font = attr(rPr, "w:rFonts", "w:ascii") || attr(rPr, "w:rFonts", "w:hAnsi");
  const size = Number(attr(rPr, "w:sz", "w:val")) / 2;
  const boldTag = tagsOf(rPr, "w:b")[0];
  const bold = boldTag !== undefined ? !/w:val="(?:0|false)"/.test(boldTag) : base.bold;
  return { font: font || base.font, size: size || base.size, bold };
}

interface Styles {
  names: Map<string, string>;
  formats: Map<string, RunFormat>;
  defaults: RunFormat;
}

function readStyles(xml: string): Styles {
  const names = new Map<string, string>();
  const raw = new Map<string, { basedOn: string; rPr: string }>();
  for (const match of elementsOf(xml, "w:style")) {
    const id = /w:styleId="([^"]*)"/.exec(match.attrs)?.[1];
    if (!id) continue;
    names.set(id, attr(match.inner, "w:name", "w:val") || id);
    raw.set(id, { basedOn: attr(match.inner, "w:basedOn", "w:val"), rPr: innerOf(match.inner, "w:rPr") });
  }
  const defaultsXml = innerOf(xml, "w:rPrDefault");
  const defaults = formatOf(defaultsXml, NONE);
  const formats = new Map<string, RunFormat>();
  const resolve = (id: string, depth = 0): RunFormat => {
    const known = formats.get(id);
    if (known) return known;
    const style = raw.get(id);
    if (!style || depth > 10) return defaults;
    const format = formatOf(style.rPr, style.basedOn ? resolve(style.basedOn, depth + 1) : defaults);
    formats.set(id, format);
    return format;
  };
  for (const id of raw.keys()) resolve(id);
  return { names, formats, defaults };
}

const RUN_TOKENS = ["w:t", "w:tab", "w:br", "w:endnoteReference", "w:footnoteReference"];

// What one thing inside a run reads as: its text, a tab, a line break, or a note marker (one with no id reads as nothing).
function tokenText(token: WordElement): string {
  if (token.name === "w:t") return unescapeXml(token.inner);
  if (token.name === "w:tab") return token.whole === "<w:tab/>" ? "\t" : "";
  if (token.name === "w:br") return token.whole === "<w:br/>" ? " / " : "";
  const id = /w:id="(\d+)"/.exec(token.attrs)?.[1];
  if (!id) return "";
  return token.name === "w:endnoteReference" ? `[^${id}]` : `[fn ${id}]`;
}

function paragraphOf(xml: string, styles: Styles): Paragraph {
  const pPr = innerOf(xml, "w:pPr");
  const styleId = attr(pPr, "w:pStyle", "w:val");
  const base = (styleId && styles.formats.get(styleId)) || styles.formats.get("Normal") || styles.defaults;
  let format: RunFormat | null = null;
  let text = "";
  for (const run of elementsOf(xml, "w:r")) {
    const body = run.inner;
    const rPr = innerOf(body, "w:rPr");
    let piece = "";
    for (const token of scanElements(body, RUN_TOKENS, ["w:tab", "w:br", "w:endnoteReference", "w:footnoteReference"])) piece += tokenText(token);
    if (piece.trim() && !format) format = formatOf(rPr, base);
    text += piece.trim() && tagsOf(rPr, "w:vertAlign").some((attrs) => attrs.includes(`w:val="superscript"`)) ? `^(${piece.trim()})` : piece;
  }
  return {
    kind: "p",
    style: styles.names.get(styleId) ?? (styleId || "Normal"),
    format: format ?? base,
    text: text.replace(/\s+/g, " ").trim(),
    image: /<w:drawing\b|<w:pict\b/.test(xml),
    spacing: tagsOf(pPr, "w:spacing").some((attrs) => /w:(?:before|after)="\d+"/.test(attrs)),
  };
}

// The elements called `name` that are not inside another of the same name, in order, each to its matching closing tag
// (the same name opened inside it counted), so a cell holding a table keeps what follows that table. One forward pass:
// the opener and closer are each looked for again only once passed. An opener that never closes ends the scan, as it
// would swallow the rest.
function topLevel(xml: string, name: string): WordElement[] {
  const found: WordElement[] = [];
  const close = `</${name}>`;
  let at = nextElement(xml, 0, name);
  while (at !== -1) {
    const tagEnd = xml.indexOf(">", at);
    if (tagEnd === -1) break;
    const attrs = xml.slice(at + name.length + 1, tagEnd);
    if (xml[tagEnd - 1] === "/") {
      found.push({ name, start: at, whole: xml.slice(at, tagEnd + 1), attrs, inner: "" });
      at = nextElement(xml, tagEnd + 1, name);
      continue;
    }
    const end = matchingEnd(xml, tagEnd + 1, name);
    if (end === -1) break;
    found.push({ name, start: at, whole: xml.slice(at, end), attrs, inner: xml.slice(tagEnd + 1, end - close.length) });
    at = nextElement(xml, end, name);
  }
  return found;
}

function tableOf(xml: string, styles: Styles): Table {
  let format: RunFormat = NONE;
  const rows = topLevel(xml, "w:tr").map((row) =>
    topLevel(row.inner, "w:tc").map((cell) => {
      // A nested table's paragraphs read in place, between the ones before and after it.
      const paragraphs = paragraphsOf(cell.inner).map((p) => paragraphOf(p, styles));
      const first = paragraphs.find((p) => p.text);
      if (first && !format.font) format = first.format;
      return paragraphs.map((p) => p.text).filter(Boolean).join(" / ");
    }),
  );
  return { kind: "tbl", rows, format };
}

// Where the element called `name` opened just before `from` ends: after its matching closing tag (the same name opened
// inside it counted), or -1 when it never closes. The next opener and the next closer are each looked for again only
// once passed.
function matchingEnd(body: string, from: number, name: string): number {
  const closer = `</${name}>`;
  let depth = 1;
  let open = nextElement(body, from, name);
  let close = body.indexOf(closer, from);
  while (close !== -1) {
    if (open !== -1 && open < close) {
      const tagEnd = body.indexOf(">", open);
      // An opener with no ">" is not a tag, and no later one is either.
      open = tagEnd === -1 ? -1 : nextElement(body, tagEnd + 1, name);
      // A self-closing opener (<w:tr/>) is an empty element: it opens nothing to match and no closer is read with it.
      if (tagEnd !== -1 && body[tagEnd - 1] !== "/") {
        depth += 1;
        // A closing tag inside the opener just read was read with it.
        if (close < tagEnd) close = body.indexOf(closer, tagEnd + 1);
      }
      continue;
    }
    depth -= 1;
    if (depth === 0) return close + closer.length;
    close = body.indexOf(closer, close + closer.length);
  }
  return -1;
}

// Where the table opened just before `from` ends, or the end of the body when it never closes.
function tableEnd(body: string, from: number): number {
  const end = matchingEnd(body, from, "w:tbl");
  return end === -1 ? body.length : end;
}

// Top-level paragraphs and tables of the body, in order; a table's own paragraphs stay inside it. One forward pass: the
// next table and paragraph opener are each looked for again only once passed, and a tag is read to its own ">".
function blocksOf(body: string, styles: Styles): Block[] {
  const blocks: Block[] = [];
  let at = 0;
  let nextTable = -2;
  let nextPara = -2;
  for (;;) {
    if (nextTable !== -1 && nextTable < at) nextTable = nextElement(body, at, "w:tbl");
    if (nextPara !== -1 && nextPara < at) nextPara = nextElement(body, at, "w:p");
    const isTable = nextTable !== -1 && (nextPara === -1 || nextTable < nextPara);
    const start = isTable ? nextTable : nextPara;
    if (start === -1) break;
    const tagEnd = body.indexOf(">", start);
    if (tagEnd === -1) break;
    at = tagEnd + 1;
    if (isTable) {
      at = tableEnd(body, at);
      blocks.push(tableOf(body.slice(start, at), styles));
    } else if (body[tagEnd - 1] === "/") {
      blocks.push({ kind: "p", style: "Normal", format: styles.defaults, text: "", image: false, spacing: false });
    } else {
      const close = body.indexOf("</w:p>", at);
      at = close === -1 ? body.length : close + 6;
      blocks.push(paragraphOf(body.slice(start, at), styles));
    }
  }
  return blocks;
}

function describe(format: RunFormat): string {
  return [format.font, format.size ? `${format.size}pt` : "", format.bold ? "bold" : ""].filter(Boolean).join(" ");
}

function notesOf(xml: string | undefined, tag: "w:endnote" | "w:footnote"): string[] {
  if (!xml) return [];
  const notes: string[] = [];
  for (const match of elementsOf(xml, tag)) {
    const id = Number(/w:id="(-?\d+)"/.exec(match.attrs)?.[1] ?? "0");
    if (id <= 0) continue;
    const text = elementsOf(match.inner, "w:t").map((t) => unescapeXml(t.inner)).join("").replace(/\s+/g, " ").trim();
    if (text) notes.push(`[^${id}] ${text}`);
  }
  return notes;
}

const CAPTION = /^(table|figure|fig\.)\s*\d+/i;

function tally(values: string[]): string {
  const counts = new Map<string, number>();
  for (const value of values) if (value) counts.set(value, (counts.get(value) ?? 0) + 1);
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 12)
    .map(([value, count]) => `${value} (${count})`)
    .join(", ");
}

export function docxLayout(data: Buffer): string {
  const entries = unzipBounded(new Uint8Array(data), undefined, (file) => /^word\/(document|styles|endnotes|footnotes)\.xml$/.test(file.name));
  const documentXml = entries?.["word/document.xml"];
  if (!entries || !documentXml) return "";
  const decode = (bytes: Uint8Array | undefined) => (bytes ? new TextDecoder("utf-8").decode(bytes) : undefined);
  const styles = readStyles(decode(entries["word/styles.xml"]) ?? "");
  const xml = decode(documentXml) ?? "";
  // From the first <w:body> to the last </w:body>; indexOf, because a greedy pattern retries from every opener.
  const open = xml.indexOf("<w:body>");
  const close = xml.lastIndexOf("</w:body>");
  const body = open !== -1 && close >= open + 8 ? xml.slice(open + 8, close) : xml;
  const blocks = blocksOf(body, styles);

  const paragraphs = blocks.filter((block): block is Paragraph => block.kind === "p");
  const written = paragraphs.filter((p) => p.text);
  const blank = paragraphs.filter((p) => !p.text && !p.image).length;
  const captions = { above: 0, below: 0 };
  blocks.forEach((block, index) => {
    if (block.kind !== "p" || !CAPTION.test(block.text)) return;
    const isObject = (other?: Block) => other && (other.kind === "tbl" || (other.kind === "p" && other.image));
    const next = blocks.slice(index + 1).find((other) => other.kind === "tbl" || other.text || (other.kind === "p" && other.image));
    const previous = [...blocks.slice(0, index)].reverse().find((other) => other.kind === "tbl" || other.text || (other.kind === "p" && other.image));
    if (isObject(next)) captions.above += 1;
    else if (isObject(previous)) captions.below += 1;
  });
  const endnotes = notesOf(decode(entries["word/endnotes.xml"]), "w:endnote");
  const footnotes = notesOf(decode(entries["word/footnotes.xml"]), "w:footnote");

  const summary = [
    "LAYOUT SUMMARY",
    `Paragraph styles used: ${tally(written.map((p) => p.style)) || "none"}`,
    `Fonts used: ${tally(written.map((p) => describe(p.format))) || "not set"}`,
    `Tables: ${blocks.filter((b) => b.kind === "tbl").length} (Word tables). Images: ${paragraphs.filter((p) => p.image).length}.`,
    `Captions starting "Table n" or "Figure n": ${captions.above} placed above their table or figure, ${captions.below} below.`,
    `Endnotes: ${endnotes.length}. Footnotes: ${footnotes.length}.`,
    `Blank separator paragraphs: ${blank}. Paragraphs with explicit spacing before or after: ${paragraphs.filter((p) => p.spacing).length}.`,
    "Each line below is one paragraph: [style · font] text. ^(x) is superscript text, [^n] an endnote reference, [fn n] a footnote, [IMAGE] a picture.",
  ];

  const lines: string[] = [];
  let lastFormat = "";
  for (const block of blocks) {
    if (block.kind === "tbl") {
      const columns = Math.max(0, ...block.rows.map((row) => row.length));
      lines.push(`[TABLE ${block.rows.length}x${columns}${block.format.font ? ` · ${describe(block.format)}` : ""}]`, ...block.rows.map((row) => `| ${row.join(" | ")} |`), "[END TABLE]");
      continue;
    }
    if (!block.text && !block.image) {
      lines.push("[blank paragraph]");
      continue;
    }
    const format = describe(block.format);
    const label = format && format !== lastFormat ? `${block.style} · ${format}` : block.style;
    lastFormat = format || lastFormat;
    lines.push(`[${label}]${block.image ? " [IMAGE]" : ""} ${block.text}`.trimEnd());
  }
  const notes = [...(endnotes.length ? ["ENDNOTES", ...endnotes] : []), ...(footnotes.length ? ["FOOTNOTES", ...footnotes] : [])];
  return [...summary, "", ...lines, ...(notes.length ? ["", ...notes] : [])].join("\n");
}
