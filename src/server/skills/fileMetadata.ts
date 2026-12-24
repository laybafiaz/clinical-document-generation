// What an uploaded file says about itself, read without blocking the upload and never authoritative: a DOCX's core
// properties, its headings and instruction notes (read with the template map's own classifiers, render/templateMap.ts),
// how much it reads like a template or like a finished example, and the study, compound and registry ids in its text.
// It feeds intake proposals ("Template.docx looks like a template (24 headings, 31 instruction notes)") that the
// colleague confirms; it never settles an item (lib/intake.ts).
//
// Bounded: a file over METADATA_MAX_BYTES, or with an XML part over MAX_XML_BYTES, is not read; the unzip has its own
// cap (sources.ts unzipBounded); text is scanned linearly and never stored; a document with more than MAX_PARAGRAPHS
// paragraphs or MAX_STRUCTURE_TAGS tags, or a structure part over MAX_STRUCTURE_BYTES or not well formed, skips the structure read. A file that cannot be read gets { error: code }; the upload never fails. A PDF
// has no text in the web: its ids come from the cached /extract answer (extract.ts) once there is one, and until then
// it is marked pending (computeFileMetadata fills it in). What is kept is counts, scores, ids, the core properties
// that describe the document (title, subject, keywords, category, revision) and each heading's level and style: no
// author name and no excerpt of the file's text.
// An Excel workbook (.xlsx) is read here too, from xl/workbook.xml and its core properties alone: its sheet count, and
// neither a sheet's name nor a cell (workbookMetadata). It has no structure read, so it gives
// no template or example signal (server/skills/intake.ts fileSignalsOf).
import { cachedExtraction } from "./extract";
import { unzipBounded } from "../skill-sessions/sources";
import { fileBytes } from "./workspace";
import { nextParagraph, paragraphsOf } from "./wordParagraphs";
import { mapTemplateParts, templateParts, textOf, type TemplateMap } from "../render/templateMap";
import { wellFormedProblem } from "../render/xml";
import { plainText } from "../../lib/intake";
import type { ExtractResponse } from "../agents/contract";
import type { Deps } from "../deps";
import type { SkillFile, SkillFileMetadata, SkillRecord } from "../../shared/api/skills";

export const METADATA_MAX_BYTES = 25 * 1024 * 1024;
// Bounds on what is stored and scanned.
const MAX_HEADINGS = 100;
const PROPERTY_CHARS = 200;
const MAX_IDS = 10;
const MAX_HINTS = 3;
const MAX_SCAN_CHARS = 2_000_000;
// A part this large is not read, and a document with more paragraphs than this skips the structure read: the template
// map is not linear in a malformed file's size.
export const MAX_XML_BYTES = 8 * 1024 * 1024;
// Measured on a valid document: the template map reads about 5,000 paragraphs in well under a second, and its cost grows
// with size, so the structure read is bounded by paragraphs and by the size of the parts it reads.
export const MAX_PARAGRAPHS = 6_000;
export const MAX_STRUCTURE_BYTES = 2 * 1024 * 1024;
// The most tags a body can open and close and still be read for structure: one for every four bytes of a part at the
// cap (a tag is at least four bytes, "<a/>"). The template map reads a body tag by tag and a paragraph's runs once each
// (render/templateMap.ts), so it is linear in the part's size and this is a last line, never reached by a part that
// passed MAX_XML_BYTES; a 2 MiB paragraph of tens of thousands of one-word runs is read like any other body.
export const MAX_STRUCTURE_TAGS = MAX_XML_BYTES / 4;
const MAX_CORE_BYTES = 64 * 1024;
// How many files one backfill opens, and how long a file that could not be answered is left alone.
export const BACKFILL_LIMIT = 3;
export const RETRY_AFTER_MS = 10 * 60 * 1000;

// --- the identifier patterns ----------------------------------------------------------------------------------------

// DECIDED (open decision D5): every pattern below is a conservative guess at how a study, a compound or a trial is
// written. The client's exact patterns are to be confirmed; until then a miss is better than a wrong id, because a
// match is only ever shown as a proposal. To change one, edit its row: nothing else reads a pattern.
//   study_ids      a protocol number: one letter and seven digits ("C0000001"), or two to four capitals, a hyphen and
//                  three to six digits ("ZZ-0001"). STUDY_STOP lists capitals-and-digits that are not protocols.
//   compound_codes a compound code: "CX-" and seven or eight digits ("CX-00000001").
//   nct_ids        a ClinicalTrials.gov registry id: "NCT" and eight digits.
export const ID_PATTERNS = {
  study_ids: [/\b[A-Z]\d{7}\b/g, /\b[A-Z]{2,4}-\d{3,6}\b/g],
  compound_codes: [/\bCX-\d{7,8}\b/g],
  nct_ids: [/\bNCT\d{8}\b/g],
} as const;
type IdKind = keyof typeof ID_PATTERNS;

const STUDY_STOP = /^(?:ISO|ICH|GCP|SOP|RFC|CX|NCT|FDA|EMA|WHO|TBD|CTD|IND|NDA|MAA)-/;

// Phrases that name a document type, each as the type reads in everyday words. Matched over the title, the subject
// and the start of the text only: a type named deep in the body is usually a citation.
export const TYPE_HINTS: readonly { hint: string; pattern: RegExp }[] = [
  { hint: "Clinical study report", pattern: /\bclinical study report\b/i },
  { hint: "Clinical study protocol", pattern: /\bclinical (?:study|trial) protocol\b/i },
  { hint: "Statistical analysis plan", pattern: /\bstatistical analysis plan\b/i },
  { hint: "Study monitoring plan", pattern: /\bstudy monitoring plan\b/i },
  { hint: "Monitoring visit report", pattern: /\bmonitoring visit report\b/i },
  { hint: "Quality overall summary", pattern: /\bquality overall summary\b/i },
  { hint: "Nonclinical overview", pattern: /\bnon-?clinical overview\b/i },
  { hint: "Investigator brochure", pattern: /\binvestigator'?s? brochure\b/i },
  { hint: "Standard operating procedure", pattern: /\bstandard operating procedure\b/i },
];
const HINT_SCAN_CHARS = 4000;

// --- the text --------------------------------------------------------------------------------------------------------

const decoder = new TextDecoder("utf-8");

// How many paragraphs a part opens, counted in one pass.
function paragraphCount(xml: string): number {
  let count = 0;
  for (let at = nextParagraph(xml, 0); at !== -1; at = nextParagraph(xml, at + 4)) count += 1;
  return count;
}

// How many tags a part opens or closes, counted in one pass.
export function tagCount(xml: string): number {
  let count = 0;
  for (let at = xml.indexOf("<"); at !== -1; at = xml.indexOf("<", at + 1)) count += 1;
  return count;
}

const HEADER_FOOTER = /^word\/(?:header|footer)\d*\.xml$/;

// The body, headers and footers as one text, a paragraph to a line, cut to MAX_SCAN_CHARS. Never stored.
function scanText(parts: Readonly<Record<string, Uint8Array>>): string {
  const names = Object.keys(parts).filter((name) => name === "word/document.xml" || HEADER_FOOTER.test(name));
  const lines: string[] = [];
  let size = 0;
  for (const name of names) {
    for (const paragraph of paragraphsOf(decoder.decode(parts[name]))) {
      const line = textOf(paragraph).trim();
      if (!line) continue;
      lines.push(line);
      size += line.length + 1;
      if (size >= MAX_SCAN_CHARS) return lines.join("\n");
    }
  }
  return lines.join("\n");
}

export function idsIn(text: string, kind: IdKind): string[] {
  const found = new Set<string>();
  for (const pattern of ID_PATTERNS[kind]) {
    for (const match of text.matchAll(pattern)) {
      if (kind === "study_ids" && STUDY_STOP.test(match[0])) continue;
      found.add(match[0]);
      if (found.size >= MAX_IDS) return [...found];
    }
  }
  return [...found];
}

// The document types a title and a text name, the title first. Callers that need to know the source call it once per
// source (server/skills/intake.ts).
export function typeHintsIn(title: string, text: string): string[] {
  const head = `${title}\n${text.slice(0, HINT_SCAN_CHARS)}`;
  return TYPE_HINTS.filter((entry) => entry.pattern.test(head)).map((entry) => entry.hint).slice(0, MAX_HINTS);
}

type TextFields = Pick<SkillFileMetadata, "study_ids" | "compound_codes" | "nct_ids" | "document_type_hints">;

// The fields read from text, each present only when it found something. The type hints are the text's own.
function textFields(text: string): TextFields {
  const out: TextFields = {};
  for (const kind of Object.keys(ID_PATTERNS) as IdKind[]) {
    const found = idsIn(text, kind);
    if (found.length) out[kind] = found;
  }
  const hints = typeHintsIn("", text);
  if (hints.length) out.document_type_hints = hints;
  return out;
}

// --- the core properties ---------------------------------------------------------------------------------------------

const NS_DC = "http://purl.org/dc/elements/1.1/";
const NS_CP = "http://schemas.openxmlformats.org/package/2006/metadata/core-properties";

// Each property, by its namespace and local name: a package may bind any prefix to a namespace.
const CORE_PROPERTIES = [
  ["title", NS_DC, "title"],
  ["subject", NS_DC, "subject"],
  ["keywords", NS_CP, "keywords"],
  ["category", NS_CP, "category"],
  ["revision", NS_CP, "revision"],
] as const;

type Core = Partial<Record<(typeof CORE_PROPERTIES)[number][0], string>>;

// One start tag read from `at` (a "<"), respecting quoted attribute values (a ">" inside one does not end the tag).
// Null for markup that is not an element start tag, or a tag that never ends.
interface StartTag {
  name: string;
  end: number;
  empty: boolean;
  attributes: [string, string][];
}

const TAG_NAME = /[A-Za-z_][\w.-]*(?::[A-Za-z_][\w.-]*)?/y;
const ATTRIBUTE = /\s+([^\s=/>]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/y;

function startTagAt(xml: string, at: number): StartTag | null {
  TAG_NAME.lastIndex = at + 1;
  const named = TAG_NAME.exec(xml);
  if (!named) return null;
  const attributes: [string, string][] = [];
  let pos = at + 1 + named[0].length;
  for (;;) {
    ATTRIBUTE.lastIndex = pos;
    const attribute = ATTRIBUTE.exec(xml);
    if (!attribute) break;
    attributes.push([attribute[1], attribute[2] ?? attribute[3] ?? ""]);
    pos += attribute[0].length;
  }
  while (xml[pos] === " " || xml[pos] === "\n" || xml[pos] === "\t" || xml[pos] === "\r") pos += 1;
  const empty = xml[pos] === "/";
  if (empty) pos += 1;
  return xml[pos] === ">" ? { name: named[0], end: pos + 1, empty, attributes } : null;
}

// The namespace declarations among a tag's attributes, by prefix ("" for the default namespace).
function declarations(tag: StartTag): Map<string, string> {
  const out = new Map<string, string>();
  for (const [name, value] of tag.attributes) {
    if (name === "xmlns") out.set("", value);
    else if (name.startsWith("xmlns:")) out.set(name.slice(6), value);
  }
  return out;
}

// The start of the next element at or after `from`: comments, CDATA sections, processing instructions and declarations
// are skipped. A comment or CDATA section is skipped to its own end with one indexOf, so markup inside one is never read
// as an element, and one that never ends ends the walk.
// The sections whose content is text, never markup, each by its opening and its closing.
const TEXT_SECTIONS: readonly (readonly [string, string])[] = [
  ["<!--", "-->"],
  ["<![CDATA[", "]]>"],
];

// Where the walk goes on after `at` (a "<"): past a comment or CDATA section that opens there (the last character
// of its closing), -1 when one opens there and never closes, and `at` itself for anything else.
function pastTextSection(xml: string, at: number): number {
  for (const [open, close] of TEXT_SECTIONS) {
    if (!xml.startsWith(open, at)) continue;
    const end = xml.indexOf(close, at + open.length);
    return end === -1 ? -1 : end + close.length - 1;
  }
  return at;
}

const NOT_A_START_TAG = new Set(["!", "?", "/"]);

function nextElement(xml: string, from: number): { at: number; tag: StartTag } | null {
  for (let at = xml.indexOf("<", from); at !== -1; at = xml.indexOf("<", at + 1)) {
    const past = pastTextSection(xml, at);
    if (past === -1) return null;
    if (past !== at || NOT_A_START_TAG.has(xml[at + 1])) {
      at = past;
      continue;
    }
    const tag = startTagAt(xml, at);
    if (!tag) return null; // a tag that never ends: the rest of the part is not read
    return { at, tag };
  }
  return null;
}

const WANTED = new Set(CORE_PROPERTIES.map(([, uri, local]) => `${uri}|${local}`));
// A core part has a handful of elements; a longer walk is not read further.
const MAX_CORE_ELEMENTS = 2000;

// The text of every wanted property of the part, named by namespace and local name, whatever prefix the package binds
// (on the root or a wrapper element, or on the property's own element), found in one pass over the tags. First
// occurrence wins. A closing tag is searched for only when the element is a wanted property not yet found, and the walk
// stops once all are found or after MAX_CORE_ELEMENTS elements, so a part of unclosed elements costs one pass.
function propertyTexts(xml: string): Map<string, string> {
  const found = new Map<string, string>();
  const inherited = new Map<string, string>();
  let seen = 0;
  for (let item = nextElement(xml, 0); item && seen < MAX_CORE_ELEMENTS && found.size < WANTED.size; item = nextElement(xml, item.tag.end)) {
    seen += 1;
    const { tag } = item;
    const own = declarations(tag);
    for (const [prefix, uri] of own) inherited.set(prefix, uri);
    const colon = tag.name.indexOf(":");
    const prefix = colon === -1 ? "" : tag.name.slice(0, colon);
    const local = colon === -1 ? tag.name : tag.name.slice(colon + 1);
    const key = `${own.get(prefix) ?? inherited.get(prefix)}|${local}`;
    if (tag.empty || !WANTED.has(key) || found.has(key)) continue;
    const close = xml.indexOf(`</${tag.name}>`, tag.end);
    if (close !== -1) found.set(key, xml.slice(tag.end, close));
  }
  return found;
}

// The core properties that describe the document. Each is cleaned (lib/intake.ts plainText): entities decoded,
// control and direction characters dropped, one line, no quote or fence characters, cut short.
function coreProperties(parts: Readonly<Record<string, Uint8Array>>): Core {
  const raw = parts["docProps/core.xml"];
  if (!raw || raw.byteLength > MAX_CORE_BYTES) return {};
  const texts = propertyTexts(decoder.decode(raw));
  const out: Core = {};
  for (const [key, uri, local] of CORE_PROPERTIES) {
    const cleaned = plainText(texts.get(`${uri}|${local}`) ?? "", PROPERTY_CHARS);
    if (cleaned) out[key] = cleaned;
  }
  return out;
}

// --- the structure ---------------------------------------------------------------------------------------------------

const clamp = (value: number): number => Math.round(Math.min(1, Math.max(0, value)) * 100) / 100;
const PROSE_CHARS = 60;

interface Shape {
  headings: number;
  instructions: number;
  prose: number;
}

function shapeOf(map: TemplateMap): Shape {
  const notes = map.blocks.filter((block) => block.kind === "instruction" || block.kind === "placeholder");
  const prose = map.blocks.filter((block) => (block.kind === "body" || block.kind === "boilerplate") && block.text.length >= PROSE_CHARS);
  return { headings: map.anchors.length, instructions: notes.length, prose: prose.length };
}

// Many headings, much instruction text and little prose read as a template.
export function templateLikeness(shape: Shape): number {
  const total = shape.headings + shape.instructions + shape.prose;
  if (!total) return 0;
  const proseShare = shape.prose / total;
  return clamp(0.3 * Math.min(1, shape.headings / 8) + 0.45 * Math.min(1, shape.instructions / 6) + 0.25 * (1 - proseShare));
}

// Much prose under the same headings and no instruction text read as a finished example.
export function trainingLikeness(shape: Shape): number {
  return clamp(0.6 * Math.min(1, shape.prose / 10) + 0.2 * Math.min(1, shape.headings / 4) + 0.2 * (1 - Math.min(1, shape.instructions / 4)));
}

function structureFields(map: TemplateMap): SkillFileMetadata {
  const shape = shapeOf(map);
  return {
    headings: map.anchors.slice(0, MAX_HEADINGS).map((anchor) => ({ level: anchor.level, style_id: anchor.styleId })),
    heading_count: shape.headings,
    instructional_paragraphs: shape.instructions,
    prose_paragraphs: shape.prose,
    template_likeness: templateLikeness(shape),
    training_likeness: trainingLikeness(shape),
  };
}

// --- the file --------------------------------------------------------------------------------------------------------

const readParts = (parts: Readonly<Record<string, Uint8Array>>): string[] =>
  Object.keys(parts).filter((name) => name === "word/document.xml" || name === "word/styles.xml" || name === "word/numbering.xml" || HEADER_FOOTER.test(name));

// Whether a styles or numbering part is small enough and well formed: the template map reads them with scans that are
// not linear in a malformed part's size, so a part that fails is not given to it.
function readablePart(raw: Uint8Array | undefined): boolean {
  return !raw || (raw.byteLength <= MAX_STRUCTURE_BYTES && wellFormedProblem(decoder.decode(raw)) === "");
}

// The structure of the body: none when the package has no body part or has too many paragraphs, or parts too large or
// malformed, to read in bounded time; an error when the body is there and cannot be parsed.
function structureOf(parts: Readonly<Record<string, Uint8Array>>): SkillFileMetadata | null | "unreadable" {
  const body = parts["word/document.xml"];
  if (!body || body.byteLength > MAX_STRUCTURE_BYTES || !readablePart(parts["word/styles.xml"]) || !readablePart(parts["word/numbering.xml"])) return null;
  const xml = decoder.decode(body);
  if (paragraphCount(xml) > MAX_PARAGRAPHS || tagCount(xml) > MAX_STRUCTURE_TAGS) return null;
  const map = mapTemplateParts(parts);
  return map ? structureFields(map) : "unreadable";
}

function docxMetadata(data: Uint8Array): SkillFileMetadata {
  const parts = templateParts(data);
  if (!parts) return { error: "unreadable" };
  if (readParts(parts).some((name) => parts[name].byteLength > MAX_XML_BYTES)) return { error: "too_large" };
  const structure = structureOf(parts);
  if (structure === "unreadable") return { error: "unreadable" };
  return { source: "docx", ...coreProperties(parts), ...structure, ...textFields(scanText(parts)) };
}

// --- a workbook -------------------------------------------------------------------------------------------------------

const WORKBOOK_PART = "xl/workbook.xml";
const SML_NAMESPACES: ReadonlySet<string> = new Set(["http://schemas.openxmlformats.org/spreadsheetml/2006/main", "http://purl.oclc.org/ooxml/spreadsheetml/main"]);
// A workbook part this large is not read, and the walk over the part's elements stops after MAX_WORKBOOK_ELEMENTS.
export const MAX_WORKBOOK_BYTES = MAX_STRUCTURE_BYTES;
const MAX_WORKBOOK_ELEMENTS = 50_000;

// How many sheets the workbook part declares (counted to the end of the walk). One pass over the start tags
// (nextElement), resolving each element's prefix to its namespace as propertyTexts does, so a `<x:sheet>` under a bound
// prefix counts and a `<sheet>` of another vocabulary does not. No sheet's name is read.
// A start tag's namespace and local name, its prefix resolved through its own declarations, then those in scope
// (`inherited`, which takes the tag's own for the elements after it).
function qualified(tag: StartTag, inherited: Map<string, string>): { namespace: string; local: string } {
  const own = declarations(tag);
  for (const [prefix, uri] of own) inherited.set(prefix, uri);
  const colon = tag.name.indexOf(":");
  const prefix = colon === -1 ? "" : tag.name.slice(0, colon);
  return { namespace: own.get(prefix) ?? inherited.get(prefix) ?? "", local: tag.name.slice(colon + 1) };
}

function sheetCount(xml: string): number {
  const inherited = new Map<string, string>();
  let count = 0;
  let seen = 0;
  for (let item = nextElement(xml, 0); item && seen < MAX_WORKBOOK_ELEMENTS; item = nextElement(xml, item.tag.end)) {
    seen += 1;
    const { namespace, local } = qualified(item.tag, inherited);
    if (local === "sheet" && SML_NAMESPACES.has(namespace)) count += 1;
  }
  return count;
}

// DECIDED: a workbook's upload metadata is its core properties and its sheet count (as page_count and sheet_count), read
// from the workbook part and docProps/core.xml only: no worksheet and no shared string is inflated, so no cell text is
// ever read or kept here. The sheet names are outline text, which upload metadata never holds (Decision Log C19); they
// are in the extraction answer's `toc`, in the extraction cache, as a PDF's outline is. Its ids and type phrases come from nowhere else: a workbook's cells reach
// a run through /extract and are never scanned into upload metadata.
// The parts a workbook's metadata reads, each with the most it may expand to.
const WORKBOOK_PART_LIMITS: Readonly<Record<string, number>> = { [WORKBOOK_PART]: MAX_WORKBOOK_BYTES, "docProps/core.xml": MAX_CORE_BYTES };

function workbookMetadata(data: Uint8Array): SkillFileMetadata {
  let oversized = false;
  const parts = unzipBounded(data, MAX_WORKBOOK_BYTES + MAX_CORE_BYTES, (file) => {
    const limit = WORKBOOK_PART_LIMITS[file.name];
    const fits = limit !== undefined && file.originalSize <= limit;
    oversized ||= file.name === WORKBOOK_PART && !fits;
    return fits;
  });
  if (oversized) return { error: "too_large" };
  const workbook = parts?.[WORKBOOK_PART];
  if (!parts || !workbook) return { error: "unreadable" };
  const count = sheetCount(decoder.decode(workbook));
  if (!count) return { error: "unreadable" };
  return { source: "xlsx", ...coreProperties(parts), page_count: count, sheet_count: count };
}

const suffixOf = (name: string): string => name.toLowerCase().slice(name.lastIndexOf("."));
const METADATA_SUFFIXES: ReadonlySet<string> = new Set([".docx", ".pdf", ".xlsx"]);

// The metadata of a stored file's bytes. Never throws: a file that cannot be read is { error: code }.
export function metadataFor(name: string, data: Uint8Array): SkillFileMetadata | undefined {
  const suffix = suffixOf(name);
  if (!METADATA_SUFFIXES.has(suffix)) return undefined;
  if (data.byteLength > METADATA_MAX_BYTES) return { error: "too_large" };
  try {
    if (suffix === ".pdf") return { source: "pdf", pending: true };
    return suffix === ".xlsx" ? workbookMetadata(data) : docxMetadata(data);
  } catch (error) {
    const code = (error as { code?: unknown }).code;
    return { error: typeof code === "string" && code ? code : "unreadable" };
  }
}

// --- the backfill ----------------------------------------------------------------------------------------------------

// A file that has no metadata yet, or a PDF still waiting for its text.
export const wantsMetadata = (file: SkillFile): boolean => {
  if (file.size > METADATA_MAX_BYTES) return false;
  const suffix = suffixOf(file.name);
  if (suffix === ".docx" || suffix === ".xlsx") return !file.metadata;
  return suffix === ".pdf" && (!file.metadata || file.metadata.pending === true);
};

// When each file was last tried and could not be answered (no cached extraction yet, an object that could not be
// read), by skill and file, so a read does not try again within RETRY_AFTER_MS. Per instance and best effort: nothing
// is written for it, and a restart only costs one more attempt.
const tried = new Map<string, number>();
const MAX_TRIED = 2000;

const recentlyTried = (key: string, now: number): boolean => {
  const at = tried.get(key);
  return at !== undefined && now - at < RETRY_AFTER_MS;
};

function markTried(key: string, now: number): void {
  if (tried.size >= MAX_TRIED) tried.clear();
  tried.set(key, now);
}

// What was computed for one file, and the size of the bytes it was computed from.
export interface ComputedMetadata {
  id: string;
  size: number;
  metadata: SkillFileMetadata;
}

// What a PDF's cached extraction says: the properties that describe the document (title, subject, keywords), its page
// count and the levels of its outline (no outline text), and the ids and type phrases in its text. Never the author, creator or producer. An extraction
// from the agents' first contract has no `metadata`, so only the text's own fields are present.
export function pdfMetadata(extraction: Pick<ExtractResponse, "text" | "pages" | "metadata">): SkillFileMetadata {
  const meta = extraction.metadata;
  const out: SkillFileMetadata = { source: "pdf" };
  if (meta) {
    for (const key of ["title", "subject", "keywords"] as const) {
      const cleaned = plainText(meta[key] ?? "", PROPERTY_CHARS);
      if (cleaned) out[key] = cleaned;
    }
    const pages = meta.page_count ?? extraction.pages;
    if (pages > 0) out.page_count = pages;
    if (meta.has_toc !== undefined) out.has_toc = meta.has_toc;
    const toc = meta.toc ?? [];
    if (toc.length) {
      out.headings = toc.slice(0, MAX_HEADINGS).map((entry) => ({ level: entry.level, style_id: "" }));
      out.heading_count = toc.length;
    }
  }
  return { ...out, ...textFields(extraction.text.slice(0, MAX_SCAN_CHARS)) };
}

// The metadata of one stored file, or null when it cannot be answered now: a PDF with no cached extraction, an object
// that is missing. Only a file that was read and could not be parsed is an error. A tester's file is read from its
// own folder, and from the creator's documents for one stored before the folders (workspace.ts fileBytes).
async function metadataOfStored(deps: Deps, skillId: string, file: SkillFile): Promise<SkillFileMetadata | null> {
  if (suffixOf(file.name) === ".pdf") {
    const hit = await cachedExtraction(deps.objects, skillId, file);
    return hit ? pdfMetadata(hit) : null;
  }
  const data = await fileBytes(deps.objects, skillId, file);
  return data ? (metadataFor(file.name, new Uint8Array(data)) ?? null) : null;
}

// The metadata for up to BACKFILL_LIMIT of the skill's files that lack it (uploaded before metadata existed, PDFs
// whose text is now cached). Reads and computes only: the caller applies it under the skill's lock
// (applyFileMetadata), so the lock is never held while a file is read. Never throws.
export async function computeFileMetadata(deps: Deps, skill: SkillRecord): Promise<ComputedMetadata[]> {
  const now = deps.now().getTime();
  const wanted = skill.files.filter((file) => wantsMetadata(file) && !recentlyTried(`${skill.id}:${file.id}`, now));
  // Files with nothing yet come before PDFs that are only waiting for their text.
  wanted.sort((a, b) => Number(Boolean(a.metadata)) - Number(Boolean(b.metadata)));
  const out: ComputedMetadata[] = [];
  for (const file of wanted.slice(0, BACKFILL_LIMIT)) {
    let metadata: SkillFileMetadata | null = null;
    try {
      metadata = await metadataOfStored(deps, skill.id, file);
    } catch {
      metadata = null; // a storage failure is not a verdict on the file: nothing is stored, a later read tries again
    }
    if (metadata) out.push({ id: file.id, size: file.size, metadata });
    else markTried(`${skill.id}:${file.id}`, now);
  }
  return out;
}

// The current record with computed metadata applied to the files whose bytes are unchanged (same id, which a replaced
// upload never keeps, and the same size) and that still want it, or null when nothing applies.
export function applyFileMetadata(current: SkillRecord, computed: readonly ComputedMetadata[]): SkillRecord | null {
  const next = structuredClone(current);
  let changed = false;
  for (const entry of computed) {
    const target = next.files.find((file) => file.id === entry.id);
    if (!target || target.size !== entry.size || !wantsMetadata(target)) continue;
    if (JSON.stringify(target.metadata) === JSON.stringify(entry.metadata)) continue;
    target.metadata = entry.metadata;
    changed = true;
  }
  return changed ? next : null;
}
