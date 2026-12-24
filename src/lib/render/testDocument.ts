import { Marked, marked, type Token, type Tokens } from "marked";
import {
  AlignmentType,
  CommentRangeEnd,
  CommentRangeStart,
  CommentReference,
  Document,
  HeadingLevel,
  ImageRun,
  Packer,
  PageBreak,
  Paragraph,
  Table,
  TableCell,
  TableLayoutType,
  TableRow,
  TextRun,
  WidthType,
  type ICommentOptions,
  type ParagraphChild,
} from "docx";
import type { SkillComment } from "@/lib/client/backend";
import { buildFooter, parseAttestationImage, type Attestation, type AttestationImage } from "./attestationFooter";
import { BODY_SIZE, BULLETS, CELL_BORDERS, CELL_MARGINS, CONTENT_DXA, FONT, HEADER_SHADING, housePage, houseNumbering, houseStyles, LIST_AFTER, LIST_INDENT, PARAGRAPH_AFTER } from "./houseStyle";
import { htmlPieces, htmlText, isLineBreak, scriptHtml, scriptParts, tableTextSize, tidyMarkup } from "./markup";

export const PAGE_BREAK = "[[PAGE BREAK]]";

export type PageSection = { section: string; markdown: string };

// --- cleaning model output -------------------------------------------------
//
// A test document is prose, headings, lists and tables. Models sometimes draw
// boxes and grids with ASCII or box-drawing characters, or wrap content in code
// fences; both render as monospace art. These are rewritten to markdown the
// page and the Word export already handle.

const FENCE = /^\s*(```|~~~)/;
const BOX_EDGE = /^\s*[+┌└├╔╚╠╭╰┏┗┣][-=─━═+┬┴┼╦╩╬┳┻╋\s]*[+┐┘┤╗╝╣╮╯┓┛┫]\s*$/;
const BOX_ROW = /^\s*[|│┃║].*[|│┃║]\s*$/;
const RULE_ONLY = /^\s*[─━═]{3,}\s*$/;
const PIPE_ROW = /^\s*\|.*\|\s*$/;
const PIPE_SEPARATOR = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/;
const ASCII_SEPARATOR = /^\s*[|│┃║][\s:+=─━═┼╋-]*[-=─━═][\s:+=─━═┼╋-]*[|│┃║]\s*$/;

function dedent(lines: string[]): string[] {
  const indents = lines.filter((line) => line.trim()).map((line) => line.match(/^\s*/)?.[0].length ?? 0);
  const cut = indents.length ? Math.min(...indents) : 0;
  return lines.map((line) => line.slice(cut));
}

function unwrapFences(lines: string[]): string[] {
  const out: string[] = [];
  let inner: string[] | null = null;
  for (const line of lines) {
    if (FENCE.test(line)) {
      if (inner) {
        out.push("", ...dedent(inner), "");
        inner = null;
      } else {
        inner = [];
      }
    } else if (inner) {
      inner.push(line);
    } else {
      out.push(line);
    }
  }
  if (inner) out.push(...dedent(inner));
  return out;
}

function boxCells(line: string): string[] {
  const cells = line.trim().split(/[|│┃║]/).slice(1, -1).map((cell) => cell.trim());
  return cells.length ? cells : [line.trim()];
}

function tidyTitle(text: string): string {
  const plain = text.replace(/[*_`]/g, "").trim();
  if (plain !== plain.toUpperCase() || !/[A-Z]/.test(plain)) return plain;
  return plain.toLowerCase().replace(/\b\w/g, (letter) => letter.toUpperCase());
}

function pipeCell(text: string): string {
  return text.replace(/\|/g, "\\|") || " ";
}

/** One drawn box: a single column becomes a titled bullet list, a grid becomes a markdown table. */
function boxMarkdown(block: string[]): string[] {
  const sections: string[][][] = [[]];
  for (const line of block) {
    if (BOX_EDGE.test(line) || ASCII_SEPARATOR.test(line)) {
      if (sections[sections.length - 1].length) sections.push([]);
    } else {
      sections[sections.length - 1].push(boxCells(line));
    }
  }
  const rows = sections.flat().filter((cells) => cells.some(Boolean));
  if (!rows.length) return [];
  const columns = Math.max(...rows.map((cells) => cells.length));

  if (columns === 1) {
    const filled = sections.filter((section) => section.some((cells) => cells[0]));
    const hasTitle = filled.length > 1 && filled[0].length === 1;
    const title = hasTitle ? tidyTitle(filled[0][0][0]) : "";
    const items = (hasTitle ? filled.slice(1).flat() : rows).map((cells) => cells[0]).filter(Boolean);
    return [
      "",
      ...(title ? [`**${title}**`, ""] : []),
      ...items.map((item) => {
        const labelled = item.match(/^([^:]{1,60}):\s+(.+)$/);
        return labelled ? `- **${labelled[1].trim()}:** ${labelled[2].trim()}` : `- ${item}`;
      }),
      "",
    ];
  }

  const padded = rows.map((cells) => Array.from({ length: columns }, (_, index) => pipeCell(cells[index] ?? "")));
  const [header, ...body] = padded;
  return [
    "",
    `| ${header.join(" | ")} |`,
    `| ${header.map(() => "---").join(" | ")} |`,
    ...body.map((cells) => `| ${cells.join(" | ")} |`),
    "",
  ];
}

function redrawBoxes(lines: string[]): string[] {
  const out: string[] = [];
  let index = 0;
  while (index < lines.length) {
    let end = index;
    while (end < lines.length && (BOX_EDGE.test(lines[end]) || BOX_ROW.test(lines[end]))) end += 1;
    const block = lines.slice(index, end);
    if (block.length >= 2 && block.some((line) => BOX_EDGE.test(line)) && block.some((line) => BOX_ROW.test(line))) {
      out.push(...boxMarkdown(block));
      index = end;
    } else {
      if (!RULE_ONLY.test(lines[index])) out.push(lines[index]);
      index += 1;
    }
  }
  return out;
}

/** Pipe rows with no `| --- |` line under the first are not a table to markdown; add the line. */
function repairPipeTables(input: string[]): string[] {
  const lines = input.map((line) => (ASCII_SEPARATOR.test(line) ? line.replace(/\+/g, "|").replace(/=/g, "-") : line));
  const out: string[] = [];
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    out.push(line);
    const startsTable = PIPE_ROW.test(line) && !PIPE_ROW.test(lines[index - 1] ?? "");
    const next = lines[index + 1] ?? "";
    if (startsTable && PIPE_ROW.test(next) && !PIPE_SEPARATOR.test(next) && !PIPE_SEPARATOR.test(line)) {
      const columns = Math.max(1, line.trim().replace(/^\||\|$/g, "").split("|").length);
      out.push(`| ${Array.from({ length: columns }, () => "---").join(" | ")} |`);
    }
  }
  return out;
}

export function cleanDocument(markdown: string): string {
  const lines = tidyMarkup(markdown.replace(/\r\n?/g, "\n")).split("\n");
  return repairPipeTables(redrawBoxes(unwrapFences(lines))).join("\n").replace(/\n{3,}/g, "\n\n");
}

function headingTitle(heading: Tokens.Heading): string {
  return scriptParts(heading.text)
    .map((part) => part.text)
    .join("")
    .replace(/\\(?=[^\w\s])/g, "")
    .replace(/[*_`~]/g, "").replace(/\s+/g, " ").trim().slice(0, 200);
}

/** Splits a page at its headings; text before the first heading has an empty section. */
export function pageSections(markdown: string): PageSection[] {
  const sections: PageSection[] = [{ section: "", markdown: "" }];
  for (const token of marked.lexer(cleanDocument(markdown), { gfm: true })) {
    if (token.type === "heading") sections.push({ section: headingTitle(token as Tokens.Heading), markdown: token.raw });
    else sections[sections.length - 1].markdown += token.raw;
  }
  return sections.filter((item) => item.markdown.trim());
}

export function commentPlace(comment: Pick<SkillComment, "page" | "section">): string {
  if (!comment.page) return "Whole document";
  return comment.section ? `Page ${comment.page} · ${comment.section}` : `Page ${comment.page}`;
}

export function splitPages(markdown: string): string[] {
  const pages = markdown
    .split(PAGE_BREAK)
    .map((page) => page.trim())
    .filter(Boolean);
  return pages.length ? pages : [markdown.trim()];
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

// The only links and images a test document shows: one of the skill's own source files, and a figure copied from
// one (server/skills/figures.ts). Each segment is an id (a slug or hex), so no dot segment, escape or backslash can
// move the request elsewhere. Any other link or image stays plain text.
const SKILL_FILE_URL = /^\/api\/skills\/([A-Za-z0-9_-]{1,128})\/files\/([A-Za-z0-9_-]{1,128})(\/figures\/\d{1,3})?$/;
// Alt text never carries the subscript and superscript marks scriptHtml turns into tags.
const MARKS = /[\uE000-\uE002]/g;
// marked keeps a link's and an image's text as written; a backslash before punctuation is markdown, not text.
const unescaped = (text: string) => text.replace(/\\([!-/:-@[-`{-~])/g, "$1");

export interface PageOptions {
  // The skill the page belongs to. A link or figure to another skill's files is shown as text.
  skillId?: string;
  // The ids of the skill files this viewer can open. A link or figure whose file is not among them is shown as
  // text instead of a dead link or a broken image: removed or replaced since the test document was written, or one
  // of the creator's files on a tester's screen.
  files?: ReadonlySet<string>;
}

function skillFile(href: string | undefined, options: PageOptions): { fileId: string; figure: boolean } | null {
  const match = href ? SKILL_FILE_URL.exec(href) : null;
  if (!match || (options.skillId !== undefined && match[1] !== options.skillId)) return null;
  return { fileId: match[2], figure: Boolean(match[3]) };
}

function pageRenderer(options: PageOptions): Marked {
  const unavailable = (fileId: string) => options.files !== undefined && !options.files.has(fileId);
  const markdown = new Marked({ gfm: true });
  markdown.use({
    renderer: {
      html(token: { text: string } | string) {
        return htmlText(typeof token === "string" ? token : token.text, escapeHtml);
      },
      link(token: { text: string; href?: string }) {
        const text = unescaped(token.text);
        const target = skillFile(token.href, options);
        if (!target || target.figure || unavailable(target.fileId)) return escapeHtml(text);
        return `<a href="${escapeHtml(token.href!)}" target="_blank" rel="noopener noreferrer">${escapeHtml(text)}</a>`;
      },
      image(token: { text: string; href?: string }) {
        const alt = unescaped(token.text || "").replace(MARKS, "");
        const target = skillFile(token.href, options);
        if (!target?.figure) return escapeHtml(alt);
        if (unavailable(target.fileId)) return `<em>${escapeHtml(alt || "A figure")} is not available here.</em>`;
        return `<img class="doc-figure" src="${escapeHtml(token.href!)}" alt="${escapeHtml(alt)}" loading="lazy">`;
      },
      // An indented block is still document text, not code.
      code(token: { text: string }) {
        return `<p>${escapeHtml(token.text).replace(/\n/g, "<br>")}</p>`;
      },
      codespan(token: { text: string }) {
        return token.text;
      },
    },
  });
  return markdown;
}

const pageMarkdown = pageRenderer({});
const renderers = new WeakMap<ReadonlySet<string>, Map<string, Marked>>();

function rendererFor(options: PageOptions): Marked {
  if (!options.files && options.skillId === undefined) return pageMarkdown;
  if (!options.files) return pageRenderer(options);
  const bySkill = renderers.get(options.files) ?? new Map<string, Marked>();
  renderers.set(options.files, bySkill);
  const key = options.skillId ?? "";
  const renderer = bySkill.get(key) ?? pageRenderer(options);
  bySkill.set(key, renderer);
  return renderer;
}

export function pageHtml(markdown: string, options: PageOptions = {}): string {
  try {
    return scriptHtml(rendererFor(options).parse(cleanDocument(markdown), { async: false }) as string);
  } catch {
    return `<p>${escapeHtml(markdown)}</p>`;
  }
}

// --- Word export -----------------------------------------------------------
//
// Written in the house style (houseStyle.ts), the real document's too, so the two look the same when the skill
// has no Word template.

const HEADINGS = [HeadingLevel.TITLE, HeadingLevel.HEADING_1, HeadingLevel.HEADING_2, HeadingLevel.HEADING_3];

type Style = { bold?: boolean; italics?: boolean; size?: number };

// The figures a Word export shows, fetched before it is built (figureImages), and the page options that say which
// the viewer may see. A figure not among them is its alt text, as on a page that cannot show it.
export interface WordFigures {
  options: PageOptions;
  images: ReadonlyMap<string, AttestationImage>;
}

const NO_FIGURES: WordFigures = { options: {}, images: new Map() };
// A figure fits the page's content width (6.5 in at 96 px an inch) and leaves room under it for its source line.
const FIGURE_MAX_WIDTH_PX = Math.floor((CONTENT_DXA / 1440) * 96);
const FIGURE_MAX_HEIGHT_PX = 800;

const hiddenFigure = (fileId: string, options: PageOptions) => options.files !== undefined && !options.files.has(fileId);

// The bytes of each figure the document shows, read the way the page's <img> reads it: the same origin, with the
// viewer's session. A figure that cannot be read, or is not a PNG or JPEG Word can embed, is left out, and the
// export shows its alt text instead.
export async function figureImages(
  markdown: string,
  options: PageOptions,
  fetchBytes: (href: string) => Promise<Uint8Array | null> = async (href) => {
    const response = await fetch(href, { credentials: "same-origin" });
    return response.ok ? new Uint8Array(await response.arrayBuffer()) : null;
  },
): Promise<Map<string, AttestationImage>> {
  const hrefs = new Set<string>();
  for (const page of splitPages(markdown)) {
    marked.walkTokens(marked.lexer(cleanDocument(page), { gfm: true }), (token) => {
      if (token.type !== "image") return;
      const target = skillFile(token.href, options);
      if (target?.figure && !hiddenFigure(target.fileId, options)) hrefs.add(token.href);
    });
  }
  const images = new Map<string, AttestationImage>();
  await Promise.all(
    [...hrefs].map(async (href) => {
      try {
        const bytes = await fetchBytes(href);
        const image = bytes ? parseAttestationImage(bytes) : null;
        if (image) images.set(href, image);
      } catch {
        // Left out: the export shows the figure's alt text.
      }
    }),
  );
  return images;
}

function figureRun(image: AttestationImage, alt: string): ImageRun {
  const scale = Math.min(1, FIGURE_MAX_WIDTH_PX / image.widthPx, FIGURE_MAX_HEIGHT_PX / image.heightPx);
  const name = alt || "Figure";
  return new ImageRun({
    type: image.type,
    data: image.data,
    transformation: { width: Math.max(1, Math.round(image.widthPx * scale)), height: Math.max(1, Math.round(image.heightPx * scale)) },
    altText: { name, title: name, description: name },
  });
}

function decode(text: string): string {
  return text
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");
}

function textRuns(text: string, style: Style): TextRun[] {
  return scriptParts(text).map(
    (part) =>
      new TextRun({
        text: part.text,
        font: FONT,
        size: BODY_SIZE,
        ...style,
        subScript: part.script === "sub" || undefined,
        superScript: part.script === "sup" || undefined,
      }),
  );
}

function htmlRuns(raw: string, style: Style): TextRun[] {
  return htmlPieces(raw).flatMap((piece) => textRuns(piece.text, piece.note ? { ...style, italics: true } : style));
}

function runs(tokens: Token[] | undefined, style: Style = {}, figures: WordFigures = NO_FIGURES): ParagraphChild[] {
  const out: ParagraphChild[] = [];
  for (const token of tokens ?? []) {
    if (token.type === "strong") out.push(...runs((token as Tokens.Strong).tokens, { ...style, bold: true }, figures));
    else if (token.type === "em") out.push(...runs((token as Tokens.Em).tokens, { ...style, italics: true }, figures));
    else if (token.type === "br") out.push(new TextRun({ break: 1 }));
    else if (token.type === "image") {
      // As the page shows it: a figure is the image, one whose source file this viewer cannot open is a note, and
      // anything else, or a figure that could not be read, is its alt text.
      const image = token as Tokens.Image;
      const alt = unescaped(image.text || "").replace(MARKS, "");
      const target = skillFile(image.href, figures.options);
      const fetched = figures.images.get(image.href);
      if (target?.figure && hiddenFigure(target.fileId, figures.options)) {
        out.push(...textRuns(`${alt || "A figure"} is not available here.`, { ...style, italics: true }));
      } else if (target?.figure && fetched) out.push(figureRun(fetched, alt));
      else if (alt) out.push(...textRuns(alt, style));
      else out.push(...runs(image.tokens, style, figures));
    }
    else if (token.type === "html") {
      // A tag is markup, not text: a line break stays one, a drawn or embedded image is an italic note, and any
      // other tag keeps only the text it holds.
      if (isLineBreak(token.raw)) out.push(new TextRun({ break: 1 }));
      else out.push(...htmlRuns(token.raw, style));
    } else if ("tokens" in token && Array.isArray(token.tokens) && token.tokens.length) out.push(...runs(token.tokens, style, figures));
    else {
      const text = "text" in token && typeof token.text === "string" ? token.text : token.raw;
      if (text) out.push(...textRuns(decode(text), style));
    }
  }
  return out;
}

function table(token: Tokens.Table, figures: WordFigures): Table {
  const columns = Math.max(1, token.header.length);
  const width = Math.floor(CONTENT_DXA / columns);
  const size = tableTextSize(columns, BODY_SIZE);
  const cell = (item: Tokens.TableCell, header: boolean) =>
    new TableCell({
      width: { size: width, type: WidthType.DXA },
      borders: CELL_BORDERS,
      shading: header ? HEADER_SHADING : undefined,
      margins: CELL_MARGINS,
      children: [new Paragraph({ children: runs(item.tokens, header ? { bold: true, size } : { size }, figures) })],
    });
  return new Table({
    // Fixed, so a long cell wraps inside its column instead of widening the table past the page.
    layout: TableLayoutType.FIXED,
    width: { size: CONTENT_DXA, type: WidthType.DXA },
    columnWidths: Array.from({ length: columns }, () => width),
    rows: [
      new TableRow({ tableHeader: true, children: token.header.map((item) => cell(item, true)) }),
      ...token.rows.map((row) => new TableRow({ children: row.map((item) => cell(item, false)) })),
    ],
  });
}

function anchored(ids: number[], children: ParagraphChild[]): ParagraphChild[] {
  if (!ids.length) return children;
  return [
    ...ids.map((id) => new CommentRangeStart(id)),
    ...children,
    ...ids.flatMap((id) => [new CommentRangeEnd(id), new TextRun({ children: [new CommentReference(id)] })]),
  ];
}

/** `commentIds("")` holds the page's own comments; they attach to the page's first paragraph. */
function blocks(markdown: string, commentIds: (section: string) => number[] = () => [], figures: WordFigures = NO_FIGURES): (Paragraph | Table)[] {
  const out: (Paragraph | Table)[] = [];
  let pending = commentIds("");
  const used = new Set<number>();
  const take = (extra: number[] = []) => {
    const ids = [...pending, ...extra].filter((id) => !used.has(id));
    ids.forEach((id) => used.add(id));
    pending = [];
    return ids;
  };
  for (const token of marked.lexer(cleanDocument(markdown), { gfm: true })) {
    if (token.type === "heading") {
      const heading = token as Tokens.Heading;
      out.push(
        new Paragraph({
          heading: HEADINGS[Math.min(heading.depth, 4) - 1],
          children: anchored(take(commentIds(headingTitle(heading))), runs(heading.tokens, {}, figures)),
        })
      );
    } else if (token.type === "paragraph") {
      out.push(new Paragraph({ spacing: { after: PARAGRAPH_AFTER }, children: anchored(take(), runs((token as Tokens.Paragraph).tokens, {}, figures)) }));
    } else if (token.type === "list") {
      const list = token as Tokens.List;
      list.items.forEach((item, index) => {
        const prefix = list.ordered ? `${Number(list.start || 1) + index}. ` : "";
        const inline = item.tokens.flatMap((child) => ("tokens" in child && Array.isArray(child.tokens) ? child.tokens : [child]));
        out.push(
          new Paragraph({
            numbering: list.ordered ? undefined : { reference: BULLETS, level: 0 },
            indent: list.ordered ? LIST_INDENT : undefined,
            spacing: { after: LIST_AFTER },
            children: anchored(take(), [
              ...(prefix ? [new TextRun({ text: prefix, font: FONT, size: BODY_SIZE })] : []),
              ...runs(inline, {}, figures),
            ]),
          })
        );
      });
    } else if (token.type === "table") {
      out.push(table(token as Tokens.Table, figures));
      out.push(new Paragraph({ children: [] }));
    } else if (token.type === "blockquote") {
      out.push(
        new Paragraph({ indent: { left: 720 }, children: anchored(take(), runs((token as Tokens.Blockquote).tokens, { italics: true }, figures)) })
      );
    } else if (token.type === "html") {
      // Block HTML shows what the page shows (pageHtml's html renderer): its text, and a note for a drawn image.
      const children = htmlRuns(token.raw, {});
      if (children.length && htmlText(token.raw).trim()) out.push(new Paragraph({ spacing: { after: PARAGRAPH_AFTER }, children: anchored(take(), children) }));
    } else if (token.type === "code") {
      out.push(
        new Paragraph({
          spacing: { after: PARAGRAPH_AFTER },
          children: anchored(
            take(),
            (token as Tokens.Code).text
              .split("\n")
              .map((line, index) => new TextRun({ text: line, font: FONT, size: BODY_SIZE, break: index ? 1 : undefined })),
          ),
        })
      );
    }
  }
  if (pending.length) out.unshift(new Paragraph({ children: anchored(take(), []) }));
  return out;
}

function initials(name: string): string {
  return name
    .split(/\s+/)
    .filter(Boolean)
    .map((part) => part[0]!.toUpperCase())
    .join("")
    .slice(0, 3);
}

function commentParagraphs(text: string): Paragraph[] {
  return text.split(/\n+/).map((line) => new Paragraph({ children: [new TextRun(line)] }));
}

/** Word comment threads for one document, keyed by the page and section they sit on. */
function wordComments(comments: SkillComment[], pages: string[]) {
  const threads: ICommentOptions[] = [];
  const placed = new Map<string, number[]>();
  const roots = comments.filter((item) => !item.parent_id);
  roots.forEach((root) => {
    const page = root.page && root.page <= pages.length ? root.page : 1;
    const sections = new Set(pageSections(pages[page - 1] ?? "").map((item) => item.section));
    const section = root.page && root.section && sections.has(root.section) ? root.section : "";
    const id = threads.length;
    threads.push({
      id,
      author: root.author_name,
      initials: initials(root.author_name),
      resolved: root.status === "resolved",
      children: commentParagraphs(root.body),
    });
    const ids = [id];
    comments
      .filter((reply) => reply.parent_id === root.id)
      .forEach((reply) => {
        const replyId = threads.length;
        threads.push({
          id: replyId,
          parentId: id,
          author: reply.author_name,
          initials: initials(reply.author_name),
          children: commentParagraphs(reply.body),
        });
        ids.push(replyId);
      });
    const key = `${page}|${section}`;
    placed.set(key, [...(placed.get(key) ?? []), ...ids]);
  });
  return { threads, idsFor: (page: number, section: string) => placed.get(`${page}|${section}`) ?? [] };
}

function fileName(title: string, index: number): string {
  const stem = title.replace(/[^A-Za-z0-9 _-]+/g, "").trim().replace(/\s+/g, "_") || "Test_document";
  return `${stem}_Document_${index}.docx`;
}

// Browser side of the attestation: the sentence is inlined at build time from
// NEXT_PUBLIC_DOCGEN_WEB_ATTESTATION_TEXT (the same value as the server's
// DOCGEN_WEB_ATTESTATION_TEXT) and the image is the static /branding/footer.png.
// Unset text means nothing is shown; a missing or non-PNG/JPG image is skipped.
export async function browserAttestation(
  text: string | undefined = process.env.NEXT_PUBLIC_DOCGEN_WEB_ATTESTATION_TEXT,
  fetchImage: () => Promise<Uint8Array | null> = async () => {
    const response = await fetch("/branding/footer.png");
    return response.ok ? new Uint8Array(await response.arrayBuffer()) : null;
  },
): Promise<Attestation | null> {
  const sentence = (text ?? "").trim();
  if (!sentence) return null;
  try {
    const bytes = await fetchImage();
    if (!bytes) {
      console.warn("Footer image could not be fetched; the footer image is skipped.");
      return { text: sentence };
    }
    const image = parseAttestationImage(bytes);
    if (!image) {
      console.warn("Footer image is not a complete PNG or JPG image (Word cannot embed SVG); the footer image is skipped.");
      return { text: sentence };
    }
    return { text: sentence, image };
  } catch {
    console.warn("Footer image fetch failed; the footer image is skipped.");
    return { text: sentence };
  }
}

// The Word document of a test document, as downloadTestDocument saves it.
export function testDocumentDocx(
  markdown: string,
  title: string,
  comments: SkillComment[],
  footer: Attestation | null,
  figures: WordFigures = NO_FIGURES,
): Document {
  const pages = splitPages(markdown);
  const { threads, idsFor } = wordComments(comments, pages);
  const children = pages.flatMap((page, pageIndex) => [
    ...(pageIndex > 0 ? [new Paragraph({ children: [new PageBreak()] })] : []),
    ...blocks(page, (section) => idsFor(pageIndex + 1, section), figures),
  ]);
  return new Document({
    creator: "DocGen Skill Studio",
    title,
    ...(threads.length ? { comments: { children: threads } } : {}),
    styles: houseStyles(),
    numbering: houseNumbering(),
    sections: [
      {
        properties: housePage(),
        footers: { default: buildFooter(footer) },
        children: children.length ? children : [new Paragraph({ alignment: AlignmentType.LEFT, children: [] })],
      },
    ],
  });
}

export async function downloadTestDocument(
  markdown: string,
  title: string,
  index: number,
  comments: SkillComment[] = [],
  attestation?: Attestation | null,
  // The page's options, so the export shows the figures the page shows and no other.
  options: PageOptions = {},
): Promise<void> {
  const footer = attestation !== undefined ? attestation : await browserAttestation();
  const images = await figureImages(markdown, options);
  const blob = await Packer.toBlob(testDocumentDocx(markdown, title, comments, footer, { options, images }));
  const url = URL.createObjectURL(blob);
  const link = window.document.createElement("a");
  link.href = url;
  link.download = fileName(title, index);
  window.document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}
