// The map of a Word template that a template-faithful export writes into (templateDocx.ts): the template body's
// top-level blocks in order, each classified, the headings among them as anchors, and the style ids the template
// gives body text, lists, tables and captions. Built from the template's own bytes with the bounded unzip
// (skill-sessions/sources.ts unzipBounded) and cached per stored template file.
//
// A block is one top-level child of w:body: a paragraph, a table, a block content control, or anything else Word
// keeps there (bookmarks, custom XML). The final w:sectPr is not a block; the body's blocks end where it starts.
//
// DECIDED: how a template's paragraphs are classified. Each rule is checked in this order.
//   heading      a paragraph with text whose style (or its ancestors) is "heading N" / HeadingN or has an outline
//                level, or with an outline level of its own; an anchor
//   boilerplate  a paragraph holding a drawing, an embedded object, a field, an equation or a section break (its
//                layout is the template's); a content control that is a document part (a table of contents, a
//                cover page) or bound to the document's properties; a heading inside a content control; any other
//                top-level element that is not a paragraph, table or content control
//   placeholder  a paragraph whose text is one bracketed span ("[Insert the study title]"), or a content control,
//                block or inline, that shows its placeholder or holds no text
//   instruction  a paragraph that starts with "[" (and is more than one bracketed span), Instruction, Guidance or
//                Insert, or is one bracketed span that starts with Instruction, Guidance or Note to author; a
//                paragraph all of whose text is italic, coloured (not black or grey), hidden or highlighted, by
//                its runs or its styles; a content control holding text that is not its placeholder
//   table        a top-level table, with its first row's text
//   boilerplate  prose that reads as fixed wording (skill-sessions/template.ts fixedWording); prose under a
//                heading whose section also holds a placeholder or an instruction (the template marks where the
//                content goes, so the rest is fixed); prose before the first heading (cover page, document control)
//   body         any other prose, and an empty paragraph, under a heading: replaced by the section's content
import { createHash } from "node:crypto";
import type { ObjectStore } from "../data/gcs";
import { extractPrefix } from "../skills/figures";
import { fixedWording } from "../skill-sessions/template";
import { unzipBounded } from "../skill-sessions/sources";
import { sectionAnchor } from "../skills/workspace";
import type { SkillFile } from "../../shared/api/skills";
import {
  defaultStyle,
  mergeFlags,
  NumberingCounter,
  parseNumbering,
  parseStyles,
  runFlags,
  styleFlags,
  styleHeadingLevel,
  styleNamed,
  styleChain,
  styleNumbering,
  type Numbering,
  type RunFlags,
  type Styles,
} from "./styles";
import { scanElements } from "../skills/wordParagraphs";
import { attribute, children, contentSpan, findElement, tagList, unescapeText, wellFormedProblem, XmlError, type Element } from "./xml";

// 2: a text node written <w:t/> is empty, not the text up to the next closing tag, so a map cached by version 1 may hold
// the wrong text and anchor keys for a template that has one.
export const TEMPLATE_MAP_VERSION = 2;

export type BlockKind = "heading" | "instruction" | "boilerplate" | "placeholder" | "table" | "body";

export interface TemplateBlock {
  // The block's span in word/document.xml.
  start: number;
  end: number;
  kind: BlockKind;
  // Its text, cut to 200 characters (a table's first row).
  text: string;
}

export interface TemplateAnchor {
  // The index of the heading's block.
  block: number;
  styleId: string;
  level: number;
  // The number Word shows before the heading ("2.1"), from its numbering or typed at the start of its text.
  number: string;
  text: string;
  // The heading as matched against a skill section's heading (normalHeading).
  key: string;
  // The blocks the heading owns: up to the next heading of any level (exclusive). Its content is written there.
  end: number;
  // The heading's whole range: up to the next heading at the same or a higher level (exclusive).
  rangeEnd: number;
}

export interface TemplateStyles {
  body: string;
  bullet: string;
  number: string;
  table: string;
  caption: string;
  heading1: string;
  heading2: string;
  // Whether the template defines each of these; a missing list or table style is drawn by hand instead.
  defined: { bullet: boolean; number: boolean; table: boolean; caption: boolean };
}

export interface TemplateMap {
  version: number;
  // Where w:body's blocks start and end in word/document.xml (the end is the final w:sectPr, or </w:body>).
  bodyStart: number;
  bodyEnd: number;
  blocks: TemplateBlock[];
  anchors: TemplateAnchor[];
  styles: TemplateStyles;
  // The width a figure may take: the last section's page width less its margins, in pixels at 96 an inch.
  contentWidthPx: number;
}

const DOCUMENT = "word/document.xml";
const decoder = new TextDecoder("utf-8");

// --- headings -------------------------------------------------------------------------------------------------

const TYPED_NUMBER = /^\s*((?:\d+(?:\.\d+)*\.?|[A-Za-z]\.|[IVXLCivxlc]+\.)(?:\)|:)?)\s+/;

// A heading as a skill section's heading is matched against it: its typed numbering dropped, then lower case with
// every run of punctuation and spaces one hyphen (skills/workspace.ts sectionAnchor, as skill.md anchors are made).
export function normalHeading(text: string): string {
  const plain = unescapeText(text).replace(/\s+/g, " ").trim();
  return sectionAnchor(0, plain.replace(TYPED_NUMBER, "")).replace(/^section-0$/, "");
}

// --- paragraphs -----------------------------------------------------------------------------------------------

interface Paragraph {
  styleId: string | null;
  outline: number | null;
  numPr: { numId: string; ilvl: number | null } | null;
  text: string;
  // The text outside inline content controls.
  ownText: string;
  structural: boolean;
  inlineControls: string[];
  runs: { text: string; flags: RunFlags }[];
}

const STRUCTURAL = /<w:(?:drawing|pict|object|fldChar|fldSimple|sectPr)\b|<m:oMath\b|<mc:AlternateContent\b/;

// What a paragraph's text is made of: its text nodes, tabs, line breaks and carriage returns, in order.
const TEXT_PARTS = ["w:t", "w:tab", "w:br", "w:cr"];
const TEXT_MARKS = ["w:tab", "w:br", "w:cr"];
const tokenText = (token: { name: string; inner: string }): string => (token.name === "w:t" ? unescapeText(token.inner) : token.name === "w:tab" ? "\t" : "\n");

// The text of a piece of WordprocessingML: text nodes as written, a tab as a tab, a line or carriage break as a newline.
export function textOf(xml: string): string {
  let text = "";
  for (const token of scanElements(xml, TEXT_PARTS, TEXT_MARKS)) text += tokenText(token);
  return text;
}

const valueIn = (xml: string, name: string): string | null => {
  const match = new RegExp(`<w:${name}\\s[^>]*/?>`).exec(xml);
  return match ? attribute(match[0], "w:val") : null;
};

function paragraphProperties(xml: string): string {
  return /^<w:p\b[^>]*>\s*(<w:pPr\b[\s\S]*?<\/w:pPr>)/.exec(xml)?.[1] ?? "";
}

function numberingOf(pPr: string): Paragraph["numPr"] {
  const numPr = /<w:numPr\b[\s\S]*?<\/w:numPr>/.exec(pPr)?.[0];
  const numId = numPr ? valueIn(numPr, "numId") : null;
  if (!numPr || numId === null) return null;
  const ilvl = valueIn(numPr, "ilvl");
  return { numId, ilvl: ilvl !== null && /^\d$/.test(ilvl) ? Number(ilvl) : null };
}

// The text and runs of a paragraph in one forward pass: each run's text is read once, and the paragraph's text, the text
// outside its inline content controls and its runs (those outside the controls) are all built from that reading. A run's
// flags depend only on its properties, so runs with the same properties share one reading of them.
function readText(xml: string, styles: Styles, paragraphFlags: RunFlags): Pick<Paragraph, "text" | "ownText" | "inlineControls" | "runs"> {
  const controls = scanElements(xml, ["w:sdt"]);
  const runs: Paragraph["runs"] = [];
  const known = new Map<string, RunFlags>();
  let text = "";
  let ownText = "";
  const read = (part: string) => {
    for (const item of scanElements(part, ["w:r", ...TEXT_PARTS], TEXT_MARKS)) {
      if (item.name !== "w:r") {
        text += tokenText(item);
        ownText += tokenText(item);
        continue;
      }
      const piece = textOf(item.inner);
      text += piece;
      ownText += piece;
      const rPr = item.inner.includes("<w:rPr") ? scanElements(item.inner, ["w:rPr"])[0]?.whole ?? "" : "";
      let flags = known.get(rPr);
      if (!flags) {
        flags = mergeFlags(mergeFlags(paragraphFlags, styleFlags(styles, valueIn(rPr, "rStyle"))), runFlags(rPr));
        known.set(rPr, flags);
      }
      runs.push({ text: piece, flags });
    }
  };
  let at = 0;
  for (const control of controls) {
    read(xml.slice(at, control.start));
    text += textOf(control.whole);
    at = control.start + control.whole.length;
  }
  read(at === 0 ? xml : xml.slice(at));
  return { text, ownText, inlineControls: controls.map((control) => control.whole), runs };
}

function readParagraph(xml: string, styles: Styles): Paragraph {
  const pPr = paragraphProperties(xml);
  const styleId = valueIn(pPr, "pStyle");
  const outline = valueIn(pPr, "outlineLvl");
  return {
    styleId,
    outline: outline !== null && /^\d$/.test(outline) ? Number(outline) : null,
    numPr: numberingOf(pPr),
    structural: STRUCTURAL.test(xml),
    ...readText(xml, styles, styleFlags(styles, styleId)),
  };
}

function headingLevel(paragraph: Paragraph, styles: Styles): number | null {
  if (paragraph.outline !== null) return paragraph.outline < 9 ? paragraph.outline + 1 : null;
  return styleHeadingLevel(styles, paragraph.styleId);
}

// --- classification -------------------------------------------------------------------------------------------

type Kind = BlockKind | "prose";

const INSTRUCTION_WORD = /^(?:instructions?|guidance|insert|note to (?:author|writer))\b/i;
const ONE_BRACKET = /^\[[^[\]]*\]$/;
// Inside one bracketed span, "Insert" asks for the content itself ("[Insert the study title]"): a placeholder.
const BRACKETED_INSTRUCTION = /^(?:instructions?|guidance|note to (?:author|writer))\b/i;

function controlKind(sdt: string): Kind {
  const properties = findElement(sdt, "w:sdtPr");
  const sdtPr = properties ? sdt.slice(properties.start, properties.end) : "";
  if (/<w:(?:docPartObj|dataBinding)\b/.test(sdtPr)) return "boilerplate";
  const content = findElement(sdt, "w:sdtContent");
  const text = content ? textOf(sdt.slice(content.start, content.end)).trim() : "";
  if (/<w:showingPlcHdr\b/.test(sdtPr) || !text) return "placeholder";
  return "instruction";
}

const marksInstruction = (flags: RunFlags) => Boolean(flags.italic || flags.coloured || flags.hidden || flags.highlight);

function formattedAsInstruction(paragraph: Paragraph): boolean {
  const shown = paragraph.runs.filter((run) => run.text.trim());
  return shown.length > 0 && shown.every((run) => marksInstruction(run.flags));
}

function textKind(text: string, paragraph: Paragraph): Kind {
  if (ONE_BRACKET.test(text)) return BRACKETED_INSTRUCTION.test(text.slice(1).trim()) ? "instruction" : "placeholder";
  if (text.startsWith("[") || INSTRUCTION_WORD.test(text) || formattedAsInstruction(paragraph)) return "instruction";
  return fixedWording(text).length ? "boilerplate" : "prose";
}

function paragraphKind(paragraph: Paragraph): Kind {
  if (paragraph.structural) return "boilerplate";
  if (paragraph.inlineControls.length && !paragraph.ownText.trim()) {
    const kinds = paragraph.inlineControls.map(controlKind);
    return kinds.includes("instruction") ? "instruction" : kinds.includes("boilerplate") ? "boilerplate" : "placeholder";
  }
  const text = paragraph.text.trim();
  return text ? textKind(text, paragraph) : "body";
}

// --- the map --------------------------------------------------------------------------------------------------

interface Draft {
  block: TemplateBlock;
  kind: Kind;
  heading?: { styleId: string; level: number; number: string; text: string };
}

interface Context {
  xml: string;
  styles: Styles;
  counter: NumberingCounter;
}

const cut = (text: string) => text.replace(/\s+/g, " ").trim().slice(0, 200);

function paragraphNumber(paragraph: Paragraph, context: Context): string {
  const numbering = paragraph.numPr ?? styleNumbering(context.styles, paragraph.styleId);
  if (!numbering || numbering.numId === "0") return "";
  const ilvl = numbering.ilvl ?? context.counter.levelFor(numbering.numId, paragraph.styleId);
  return context.counter.next(numbering.numId, ilvl);
}

function paragraphDraft(element: Element, context: Context): Draft {
  const xml = context.xml.slice(element.start, element.end);
  const paragraph = readParagraph(xml, context.styles);
  const number = paragraphNumber(paragraph, context);
  const block = { start: element.start, end: element.end, kind: "body" as BlockKind, text: cut(paragraph.text) };
  const level = headingLevel(paragraph, context.styles);
  const text = paragraph.text.replace(/\s+/g, " ").trim();
  if (level !== null && text) {
    const typed = TYPED_NUMBER.exec(text)?.[1] ?? "";
    const styleId = paragraph.styleId ?? `Heading${level}`;
    return { block, kind: "heading", heading: { styleId, level, number: number || typed.replace(/[):]$/, ""), text } };
  }
  return { block, kind: paragraphKind(paragraph) };
}

function controlDraft(element: Element, context: Context): Draft {
  const xml = context.xml.slice(element.start, element.end);
  const block = { start: element.start, end: element.end, kind: "body" as BlockKind, text: cut(textOf(xml)) };
  const holdsHeading = [...xml.matchAll(/<w:p\b[^>]*>[\s\S]*?<\/w:p>/g)].some((match) => {
    const paragraph = readParagraph(match[0], context.styles);
    return paragraph.text.trim() && headingLevel(paragraph, context.styles) !== null;
  });
  return { block, kind: holdsHeading ? "boilerplate" : controlKind(xml) };
}

function tableDraft(element: Element, context: Context): Draft {
  const xml = context.xml.slice(element.start, element.end);
  const firstRow = findElement(xml, "w:tr");
  const row = firstRow ? xml.slice(firstRow.start, firstRow.end) : "";
  const text = row.split("</w:tc>").map(textOf).filter((cell) => cell.trim()).join(" ");
  return { block: { start: element.start, end: element.end, kind: "table", text: cut(text) }, kind: "table" };
}

function draftOf(element: Element, context: Context): Draft {
  if (element.name === "w:p") return paragraphDraft(element, context);
  if (element.name === "w:tbl") return tableDraft(element, context);
  if (element.name === "w:sdt") return controlDraft(element, context);
  return { block: { start: element.start, end: element.end, kind: "boilerplate", text: "" }, kind: "boilerplate" };
}

// Prose is fixed wording where the template marks where content goes (a placeholder or an instruction in the same
// section) and before the first heading; otherwise it is body text the section's content replaces.
function settleSection(section: Draft[]): void {
  if (!section.length) return;
  const preamble = section[0].kind !== "heading";
  const fixed = preamble || section.some((draft) => draft.kind === "placeholder" || draft.kind === "instruction");
  for (const draft of section) {
    if (draft.kind === "prose") draft.kind = fixed ? "boilerplate" : "body";
    else if (preamble && draft.kind === "body") draft.kind = "boilerplate";
  }
}

function settleProse(drafts: Draft[]): void {
  const starts = [0, ...drafts.flatMap((draft, index) => (index > 0 && draft.kind === "heading" ? [index] : []))];
  starts.forEach((start, at) => settleSection(drafts.slice(start, starts[at + 1] ?? drafts.length)));
}

function anchorsOf(drafts: Draft[]): TemplateAnchor[] {
  const at = drafts.flatMap((draft, index) => (draft.heading ? [{ index, heading: draft.heading }] : []));
  return at.map(({ index, heading }, position) => {
    const next = at[position + 1]?.index ?? drafts.length;
    const peer = at.slice(position + 1).find((other) => other.heading.level <= heading.level)?.index ?? drafts.length;
    return { block: index, ...heading, key: normalHeading(heading.text), end: next, rangeEnd: peer };
  });
}

// Whether a paragraph is a list item: numbered directly or by its style, or in a style named as a list. A list
// style never becomes the body style, or every paragraph of the content would continue the template's list.
function listParagraph(paragraph: string, styles: Styles): boolean {
  const pPr = paragraphProperties(paragraph);
  const styleId = valueIn(pPr, "pStyle");
  if (numberingOf(pPr) || styleNumbering(styles, styleId)) return true;
  return styleChain(styles, styleId).some((style) => /^list\b/i.test(style.name));
}

// The style the template's prose under its headings uses most (fixed wording or body text), else the default.
// Only plain paragraphs vote: no list items, drawings, fields or section breaks.
function mostUsedStyle(xml: string, styles: Styles, blocks: TemplateBlock[], anchors: TemplateAnchor[], fallback: string): string {
  const counts = new Map<string, number>();
  const first = anchors[0]?.block ?? blocks.length;
  blocks.forEach((block, index) => {
    const paragraph = xml.slice(block.start, block.end);
    const prose = (block.kind === "body" || block.kind === "boilerplate") && block.text && paragraph.startsWith("<w:p") && !STRUCTURAL.test(paragraph);
    if (index < first || !prose || listParagraph(paragraph, styles)) return;
    const styleId = valueIn(paragraphProperties(paragraph), "pStyle") ?? fallback;
    counts.set(styleId, (counts.get(styleId) ?? 0) + 1);
  });
  return [...counts].sort((a, b) => b[1] - a[1])[0]?.[0] ?? fallback;
}

function headingStyle(styles: Styles, anchors: TemplateAnchor[], level: 1 | 2): string {
  return anchors.find((anchor) => anchor.level === level)?.styleId ?? styleNamed(styles, "paragraph", [`heading ${level}`]) ?? `Heading${level}`;
}

function templateStyles(xml: string, styles: Styles, blocks: TemplateBlock[], anchors: TemplateAnchor[]): TemplateStyles {
  const normal = defaultStyle(styles, "paragraph") ?? styleNamed(styles, "paragraph", ["Normal"]) ?? "Normal";
  const bullet = styleNamed(styles, "paragraph", ["List Bullet"]);
  const number = styleNamed(styles, "paragraph", ["List Number"]);
  const table = styleNamed(styles, "table", ["Table Grid"]);
  const caption = styleNamed(styles, "paragraph", ["caption"]);
  return {
    body: mostUsedStyle(xml, styles, blocks, anchors, normal),
    bullet: bullet ?? "ListBullet",
    number: number ?? "ListNumber",
    table: table ?? "TableGrid",
    caption: caption ?? "Caption",
    heading1: headingStyle(styles, anchors, 1),
    heading2: headingStyle(styles, anchors, 2),
    defined: { bullet: Boolean(bullet), number: Boolean(number), table: Boolean(table), caption: Boolean(caption) },
  };
}

const DEFAULT_WIDTH_PX = 624; // 6.5 in, a Letter page with 1-inch margins

function contentWidthPx(xml: string, bodyEnd: number): number {
  const sectPr = xml.slice(bodyEnd);
  const width = Number(attribute(/<w:pgSz\b[^>]*>/.exec(sectPr)?.[0] ?? "<x>", "w:w"));
  const margins = /<w:pgMar\b[^>]*>/.exec(sectPr)?.[0] ?? "<x>";
  const usable = width - Number(attribute(margins, "w:left") ?? 0) - Number(attribute(margins, "w:right") ?? 0);
  return Number.isFinite(usable) && usable > 1440 ? Math.floor((usable / 1440) * 96) : DEFAULT_WIDTH_PX;
}

// The largest document part a map is read from, and the most tags it may hold. The tags of a part are listed once (a
// Tag object and its name each), about 110 to 130 bytes a tag as measured, so 750,000 tags keep the list under about
// 100 MB; a real report of 8 MiB opens far fewer. A part over either is not read: no map, as for a part that is not
// well formed, and callers fall back to the house style.
export const MAX_MAP_PART_BYTES = 8 * 1024 * 1024;
export const MAX_MAP_TAGS = 750_000;

// How many "<" a part holds, counted in one pass: at least as many as it has tags.
function markupCount(xml: string): number {
  let count = 0;
  for (let at = xml.indexOf("<"); at !== -1; at = xml.indexOf("<", at + 1)) count += 1;
  return count;
}

// The body's span in document.xml, and its children. The part's tags are listed here and nowhere else, so the list is
// unreachable once the children are resolved. Null when the part is not well formed or has no body.
function bodyOf(xml: string): { bodyStart: number; bodyEnd: number; elements: Element[] } | null {
  const list = tagList(xml);
  if (!list || wellFormedProblem(xml, list)) return null;
  const body = findElement(xml, "w:body", 0, list);
  if (!body) return null;
  const { from, to } = contentSpan(xml, body);
  const elements = children(xml, from, to, list);
  const last = elements.at(-1);
  const sectPr = last?.name === "w:sectPr" ? last : null;
  return { bodyStart: from, bodyEnd: sectPr ? sectPr.start : to, elements: sectPr ? elements.slice(0, -1) : elements };
}

// The template map of a DOCX's parts, or null when it has no readable word/document.xml body: missing, without a
// body, or not well-formed XML.
export function mapTemplateParts(parts: Readonly<Record<string, Uint8Array>>): TemplateMap | null {
  try {
    return mapParts(parts);
  } catch (error) {
    if (error instanceof XmlError) return null;
    throw error;
  }
}

function mapParts(parts: Readonly<Record<string, Uint8Array>>): TemplateMap | null {
  const raw = parts[DOCUMENT];
  if (!raw || raw.byteLength > MAX_MAP_PART_BYTES) return null;
  const xml = decoder.decode(raw);
  // Not well formed (a bad tag, a stray "&", an element never closed): unreadable, as Word would find it.
  if (markupCount(xml) > MAX_MAP_TAGS) return null;
  const body = bodyOf(xml);
  if (!body) return null;
  const styles = parseStyles(parts["word/styles.xml"] ? decoder.decode(parts["word/styles.xml"]) : "");
  const numbering: Numbering = parseNumbering(parts["word/numbering.xml"] ? decoder.decode(parts["word/numbering.xml"]) : "");
  const context: Context = { xml, styles, counter: new NumberingCounter(numbering) };
  const drafts = body.elements.map((element) => draftOf(element, context));
  settleProse(drafts);
  const blocks = drafts.map((draft) => ({ ...draft.block, kind: draft.kind as BlockKind }));
  const anchors = anchorsOf(drafts);
  return {
    version: TEMPLATE_MAP_VERSION,
    bodyStart: body.bodyStart,
    bodyEnd: body.bodyEnd,
    blocks,
    anchors,
    styles: templateStyles(xml, styles, blocks, anchors),
    contentWidthPx: contentWidthPx(xml, body.bodyEnd),
  };
}

// The parts a template's map reads, through the bounded unzip. Null when the bytes are not a zip.
export function templateParts(data: Uint8Array): Record<string, Uint8Array> | null {
  return unzipBounded(data);
}

export function mapTemplate(data: Uint8Array): TemplateMap | null {
  const parts = templateParts(data);
  return parts ? mapTemplateParts(parts) : null;
}

// --- the cache ------------------------------------------------------------------------------------------------

// DECIDED: a template's map is cached beside its extraction, under the skill's figures/extract/<fileId>/ prefix
// (skills/extract.ts), keyed by the file's size and the map's version. A file id is new on every upload and
// replacement, and deleteFigures drops the prefix when the file is removed or replaced. The entry holds the bytes'
// SHA-256, checked against the bytes in hand, so a map is never applied to a document it was not read from.
export const templateMapPath = (skillId: string, file: Pick<SkillFile, "id" | "size">): string =>
  `${extractPrefix(skillId, file.id)}template-map-${Number(file.size) || 0}-v${TEMPLATE_MAP_VERSION}.json`;

const sha256 = (data: Uint8Array): string => createHash("sha256").update(data).digest("hex");

interface CacheEntry {
  sha256: string;
  map: TemplateMap;
}

async function cachedMap(objects: ObjectStore, key: string, digest: string): Promise<TemplateMap | null> {
  try {
    const raw = await objects.readText(key);
    if (!raw) return null;
    const entry = JSON.parse(raw) as Partial<CacheEntry>;
    const map = entry.map;
    const usable = entry.sha256 === digest && map?.version === TEMPLATE_MAP_VERSION && Array.isArray(map.blocks) && Array.isArray(map.anchors);
    return usable ? map : null;
  } catch {
    return null; // an unreadable entry is a miss
  }
}

// The map of a stored template file from its bytes: from the cache when it holds a map of exactly these bytes,
// otherwise read and cached. Null when the file is not a Word document with a body.
export async function templateMapFor(
  objects: ObjectStore,
  skillId: string,
  file: Pick<SkillFile, "id" | "size">,
  parts: Readonly<Record<string, Uint8Array>>,
  data: Uint8Array,
): Promise<TemplateMap | null> {
  const key = templateMapPath(skillId, file);
  const digest = sha256(data);
  const cached = await cachedMap(objects, key, digest);
  if (cached) return cached;
  const map = mapTemplateParts(parts);
  if (!map) return null;
  try {
    await objects.writeText(key, JSON.stringify({ sha256: digest, map } satisfies CacheEntry), "application/json");
  } catch {
    // A cache that cannot be written only costs the next export another reading.
  }
  return map;
}
