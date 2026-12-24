// Reads attached files so the skill builder can draft from a real document.
//
// There is no PDF text-extraction library in scope here (only `fflate`):
//   - `fileText` returns "" for `.pdf`, so a PDF excerpt always carries the
//     "Unreadable as text" note.
//   - `inlineAttachments` picks the PDF/image/video attachments (by
//     `INLINE_TYPES`) that fit a running byte budget, so the chat path can
//     send them as inline model parts instead of extracted text.
import { extname } from "node:path";
import { unzipSync, type UnzipFileInfo } from "fflate";
import type { ObjectStore } from "../data/gcs";
import { HttpError } from "../errors";
import { templateStance } from "../skills/intake";
import { SPREADSHEET_NAME } from "../../lib/intake";
import { elementsOf, paragraphsOf, scanElements } from "../skills/wordParagraphs";
import { creatorFiles, documentBytes } from "../skills/workspace";
import { cachedExtraction } from "../skills/extract";
import type { SkillFile, SkillRecord } from "../../shared/api/skills";

export const PER_FILE_CHARS = 4000;
export const TOTAL_CHARS = 12000;
export const CREATE_FROM_SOURCES = "Create a skill from the attached documents.";

// Sent as file parts by the chat path. Mirrors docgen_generate._INLINE_TYPES.
export const INLINE_TYPES: Record<string, string> = {
  ".pdf": "application/pdf",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".mp4": "video/mp4",
  ".mov": "video/quicktime",
  ".webm": "video/webm",
};

const FILE_MENTION = /\b[a-z0-9][- \w.()[\]]{1,100}\.(?:pdf|docx|doc|md|pptx|xlsx|txt)\b/gi;
const TEXT_SUFFIXES = new Set([".md", ".txt", ".csv", ".json", ".html", ".xml"]);
const TEMPLATE_HINT = /\b(?:output\s+)?template\b/i;
// A file becomes the template only when the message says one is (skills/intake.ts templateStance "is"): never on a
// message that says there is none or a file is not one, asks whether there is one, or says both; the intake reads the
// same message for the no-template decision (applyAnswers).
const affirmsTemplate = (text: string): boolean => templateStance(text) === "is";
const INPUT_HINT = /\b(?:input|source|reference)s?\b/i;
const OUTPUT_FILE_HINT =
  /\b(?:example\s+output|output\s*(?:files?|example|sample|docs?|documents?)|gold(?:en)?\s+(?:output|example|file)|finished\s+(?:document|output)|sample\s+output|is\s+(?:the\s+)?output(?!\s+template))\b/i;
const DOC_TAIL = String.raw`(?:an?\s+)?([a-z][-a-z0-9 /&]{2,50})`;
const OUTPUT_IS = new RegExp(String.raw`\boutput(?:\s+document)?\s+is\s+` + DOC_TAIL, "i");
const PRODUCES = new RegExp(String.raw`\bproduces\s+` + DOC_TAIL, "i");
const DRAFTS = new RegExp(String.raw`\bdrafts\s+` + DOC_TAIL, "i");
const JOB = /\b(?:start|write|create|draft)s?\s+(?:an?\s+)?([a-z][-a-z0-9 /&]{2,40})\s+skill/i;
const BULK_OUTPUT = /\bare\s+(?:the\s+)?output\s+files?\b/i;
const BULK_INPUT = /\bare\s+input(?:\s+only)?\b/i;
const BULK_TEMPLATE = /\bare\s+(?:the\s+)?templates?\b/i;
const EXAMPLE_NAME = /(?:example|gold|completed|sample[-_ ]output)/i;
const STOP = new Set([
  "the", "a", "an", "is", "this", "file", "output", "input", "only",
  "template", "example", "attached", "document", "and",
]);

// The skill's own documents the chat/offline paths draft from: creator files
// (no SME uploads, no test results) that also have a name.
export function creationFiles(skill: Pick<SkillRecord, "files">): SkillFile[] {
  return creatorFiles(skill).filter((item) => item.name && item.kind !== "test-result");
}

export function mentionNotes(skill: SkillRecord, text: string): string {
  const cleaned = (text || "").trim();
  if (!cleaned || cleaned === CREATE_FROM_SOURCES) return "";
  const files = creationFiles(skill);
  const names = files.map((item) => item.name).filter(Boolean);
  // A file whose kind the creator picked needs no question about what it is.
  const unchosen = files.filter((item) => !(item as { kind_chosen?: boolean }).kind_chosen).map((item) => item.name);
  const mentioned = [...cleaned.matchAll(FILE_MENTION)].map((m) => m[0].trim());
  // A message that says both that there is no template and that a file is one: nothing was labelled or recorded.
  const template = templateStance(cleaned) === "both" ? [TEMPLATE_UNCLEAR] : [];
  return [...template, ...missingFileNotes(names, mentioned), ...unlabeledFileNotes(unchosen, mentioned)].join(" ");
}

// A message that says there is no template (templateStance "none"): a file taken for the template from its name alone
// goes back to being an input, so the intake can record the colleague's no-template decision (applyAnswers); a template
// the colleague chose themselves is never unbound by a message, and they are asked which they mean. Returns the notes
// for the reply.
export function unbindGuessedTemplate(skill: SkillRecord, text: string): string[] {
  if (templateStance(text.trim()) !== "none") return [];
  const templates = creationFiles(skill).filter((item) => item.kind === "template");
  if (templates.some((item) => (item as { kind_chosen?: boolean }).kind_chosen)) return [TEMPLATE_UNCLEAR];
  for (const item of templates) item.kind = "reference";
  return templates.map((item) => `I had taken ${item.name} for the template from its name; it is an input now.`);
}

export const TEMPLATE_UNCLEAR = "You said there is no template and also that a file is the template, so I changed neither. Is there a template for this document, and if so which file is it?";

function missingFileNotes(names: string[], mentioned: string[]): string[] {
  const missing = mentioned.filter((name) => !names.some((attached) => sameFile(name, attached)));
  if (!missing.length) return [];
  const have = names.length ? names.join(", ") : "none";
  return [`I do not have ${missing.join(", ")} attached. Attached now: ${have}.`];
}

function unlabeledFileNotes(names: string[], mentioned: string[]): string[] {
  if (!mentioned.length || !names.length) return [];
  const unlabeled = names.filter((name) => !mentioned.some((item) => sameFile(name, item)));
  if (!unlabeled.length) return [];
  return [`You also attached ${unlabeled.join(", ")}. Is each one a template, input, or an output file?`];
}

function sameFile(left: string, right: string): boolean {
  if (mentionSpan(left.toLowerCase(), right)) return true;
  if (mentionSpan(right.toLowerCase(), left)) return true;
  return tokenHits(tokens(left), right) >= 2;
}

export function resolveUserText(skill: SkillRecord, text: string): string {
  const cleaned = text.trim();
  if (cleaned) return cleaned;
  if (creationFiles(skill).length > 0) return CREATE_FROM_SOURCES;
  return "";
}

// Labels the attached files' roles from the message and their names. Returns the document type the message
// proposes (captureJobType), for the caller to surface as a proposal; the skill's own type is never changed here.
// `refused` collects the spreadsheets the message names as the template, which are left as they are: the caller's
// reply says why (lib/intake.ts notTemplateNote).
export function applyFileRoles(skill: SkillRecord, text: string, refused: string[] = []): string | null {
  const cleaned = text.trim();
  const files = creationFiles(skill);
  // A kind the creator picked (kind_chosen) changes only when they name the file in the chat, never on a guess.
  const guessable = files.filter((item) => !(item as { kind_chosen?: boolean }).kind_chosen);
  const labeled = new Set<string>();
  const stance = templateStance(cleaned);
  const proposed = cleaned ? applyNamedRoles(skill, files, guessable, cleaned, labeled, stance === "is", refused) : null;
  // A message that says there is no template makes no file the template, not even one named "template".
  applyFilenameRoles(guessable, labeled, stance === "none" || stance === "both");
  return proposed;
}

// allowTemplate: whether the message says a file is the template at all (templateStance "is").
function applyNamedRoles(
  skill: SkillRecord,
  files: SkillFile[],
  guessable: SkillFile[],
  cleaned: string,
  labeled: Set<string>,
  allowTemplate: boolean,
  refused: string[],
): string | null {
  const lowered = cleaned.toLowerCase();
  labelMentions(files, lowered, labeled, allowTemplate, refused);
  labelTheRest(files, lowered, labeled);
  labelBulkClauses(guessable, lowered, labeled, allowTemplate, refused);
  labelImpliedOutput(guessable, lowered, labeled);
  if (allowTemplate) labelLoneTemplate(guessable, labeled);
  return captureJobType(skill, cleaned);
}

// Whether `role` would make the spreadsheet `name` the template, which it never does: then its name is in `refused`,
// once, for the reply to say why.
function refusedTemplate(role: string, name: string, refused: string[]): boolean {
  if (role !== "template" || !SPREADSHEET_NAME.test(name)) return false;
  if (!refused.includes(name)) refused.push(name);
  return true;
}

function labelMentions(files: SkillFile[], lowered: string, labeled: Set<string>, allowTemplate: boolean, refused: string[]): void {
  for (const item of files) {
    const name = item.name || "";
    const span = mentionSpan(lowered, name) ?? looseMention(lowered, name);
    if (!span) continue;
    const [start, end] = span;
    const role = nearestRole(lowered.slice(end, end + 36), lowered.slice(Math.max(0, start - 20), start));
    if (!role || (role === "template" && !allowTemplate) || refusedTemplate(role, name, refused)) continue;
    // Named in the chat: the creator's choice, which later guesses and "the rest are inputs" leave alone. A spreadsheet
    // is never the template, even named one; the Builder's reply says why (confirm.ts workbookTemplateNotes).
    Object.assign(item, { kind: role, kind_chosen: true });
    labeled.add(name);
  }
}

// A file named the way people type it: three or more of its name's words in a row ("srd_2_long term use" for
// "SRD_2_Long term use (UC).docx"), or all of them when the name has fewer.
function looseMention(lowered: string, name: string): [number, number] | null {
  const words = pathStem(name).toLowerCase().match(/[a-z0-9]+/g) ?? [];
  if (words.length < 2) return null;
  const need = Math.min(3, words.length);
  for (let size = words.length; size >= need; size--) {
    for (let start = 0; start + size <= words.length; start++) {
      const run = words.slice(start, start + size).map((word) => word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
      const found = new RegExp(`(?<![a-z0-9])${run.join("[^a-z0-9]+")}(?![a-z0-9])`).exec(lowered);
      if (found) return [found.index, found.index + found[0].length];
    }
  }
  return null;
}

const THE_REST_ARE_INPUTS =
  /\b(?:all\s+(?:the\s+)?others?|all\s+other\s+(?:files?|docs?|documents?)|the\s+rest|everything\s+else|(?:the\s+)?remaining(?:\s+(?:files?|docs?|documents?))?|other\s+(?:files?|docs?|documents?))\b[^.?!]{0,40}?\b(?:inputs?|sources?|references?)\b/;

// "All others are inputs": every file not named some other way, in this message or an earlier one, is an Input. An
// Output file or a template from before stays what it is.
function labelTheRest(files: SkillFile[], lowered: string, labeled: Set<string>): void {
  if (!THE_REST_ARE_INPUTS.test(lowered)) return;
  for (const item of files) {
    const name = item.name || "";
    const chosen = (item as { kind_chosen?: boolean }).kind_chosen;
    if (labeled.has(name) || (chosen && (item.kind === "training" || item.kind === "template"))) continue;
    item.kind = "reference";
    labeled.add(name);
  }
}

function labelBulkClauses(files: SkillFile[], lowered: string, labeled: Set<string>, allowTemplate: boolean, refused: string[]): void {
  for (const clause of clauses(lowered)) {
    const role = bulkRole(clause);
    if (!role || (role === "template" && !allowTemplate)) continue;
    assignClauseRole(files, clause, role, labeled, refused);
  }
}

function clauses(lowered: string): string[] {
  const result: string[] = [];
  for (const line of lowered.split(/\r\n|\r|\n/)) {
    for (const piece of line.split(/[.!?]+/)) {
      const clause = piece.trim();
      if (clause) result.push(clause);
    }
  }
  return result;
}

function bulkRole(clause: string): string | null {
  if (!clause) return null;
  if (BULK_TEMPLATE.test(clause)) return "template";
  if (BULK_OUTPUT.test(clause)) return "training";
  if (BULK_INPUT.test(clause)) return "reference";
  return null;
}

function assignClauseRole(files: SkillFile[], clause: string, role: string, labeled: Set<string>, refused: string[]): void {
  for (const item of files) {
    const name = item.name || "";
    if (!mentionSpan(clause, name)) continue;
    if ((role !== "template" && item.kind === "template") || refusedTemplate(role, name, refused)) continue;
    item.kind = role;
    labeled.add(name);
  }
}

function labelImpliedOutput(files: SkillFile[], lowered: string, labeled: Set<string>): void {
  if (!OUTPUT_FILE_HINT.test(lowered)) return;
  const already = files.some((item) => item.kind === "training" && labeled.has(item.name || ""));
  if (already) return;
  const found = bestFileForText(files, lowered);
  if (!found || found.kind === "template") return;
  found.kind = "training";
  labeled.add(found.name || "");
}

// The one attached file is the template when the message says it has one (the caller's check). A file the message
// names some other way keeps that role: the naming wins over this guess.
function labelLoneTemplate(files: SkillFile[], labeled: Set<string>): void {
  if (files.length !== 1 || labeled.has(files[0].name || "") || SPREADSHEET_NAME.test(files[0].name || "")) return;
  files[0].kind = "template";
  labeled.add(files[0].name || "");
}

// The document type a message names ("the output is an adverse event narrative"), as a proposal only: returned
// when the skill has no type yet, null otherwise, and never written to the skill. A type is set by the colleague
// (the Builder's turn or an edit) and is never overwritten by a phrase guessed from a later message.
export function captureJobType(skill: SkillRecord, text: string): string | null {
  if (skill.document_type.trim()) return null;
  const guessed = jobName(text.trim());
  const lowerGuessed = guessed.toLowerCase();
  if (!guessed || lowerGuessed.startsWith("the attached") || lowerGuessed.startsWith("this file")) return null;
  return guessed;
}

function jobName(cleaned: string): string {
  for (const pattern of [OUTPUT_IS, PRODUCES, DRAFTS, JOB]) {
    const match = pattern.exec(cleaned);
    if (match) return match[1].replace(/^[ .]+|[ .]+$/g, "");
  }
  return "";
}

function applyFilenameRoles(files: SkillFile[], labeled: Set<string>, noTemplate = false): void {
  for (const item of files) {
    const name = item.name || "";
    if (labeled.has(name)) continue;
    // A spreadsheet named "template" is still an input: no guess makes a workbook the template (lib/intake.ts SPREADSHEET_NAME).
    if (!noTemplate && name.toLowerCase().includes("template") && item.kind !== "training" && !SPREADSHEET_NAME.test(name)) {
      item.kind = "template";
    } else if (EXAMPLE_NAME.test(name) && item.kind !== "template") {
      item.kind = "training";
    }
  }
}

function nearestRole(after: string, before: string): string | null {
  const order: Array<[string, RegExp]> = [
    ["template", TEMPLATE_HINT],
    ["training", OUTPUT_FILE_HINT],
    ["reference", INPUT_HINT],
  ];
  let best: [number, string] | null = null;
  for (const [kind, pattern] of order) {
    const found = kind === "template" && !affirmsTemplate(after) ? null : pattern.exec(after);
    if (found && (!best || found.index < best[0])) best = [found.index, kind];
  }
  if (best) return best[1];
  if (affirmsTemplate(before)) return "template";
  if (INPUT_HINT.test(before)) return "reference";
  return null;
}

function mentionSpan(text: string, name: string): [number, number] | null {
  for (const needle of nameNeedles(name)) {
    const index = text.indexOf(needle);
    if (index >= 0) return [index, index + needle.length];
  }
  return null;
}

function pathStem(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? name;
  const dot = base.lastIndexOf(".");
  if (dot <= 0 || dot === base.length - 1) return base;
  return base.slice(0, dot);
}

function tokens(text: string): Set<string> {
  const parts = text.toLowerCase().match(/[a-z0-9]+/g) ?? [];
  const extra: string[] = [];
  for (const part of parts) {
    extra.push(...(part.match(/[a-z]+|\d+/g) ?? []));
  }
  const result = new Set<string>();
  for (const item of [...parts, ...extra]) {
    if (item && !STOP.has(item) && item.length >= 2) result.add(item);
  }
  return result;
}

function tokenHits(message: Set<string>, name: string): number {
  const fileTokens = tokens(name);
  let hits = 0;
  for (const token of message) {
    for (const other of fileTokens) {
      if (token === other || other.includes(token) || token.includes(other)) {
        hits += 1;
        break;
      }
    }
  }
  return hits;
}

function bestFileForText(files: SkillFile[], text: string): SkillFile | null {
  const message = tokens(text);
  if (message.size < 2) return null;
  const scored: Array<[number, SkillFile]> = [];
  for (const item of files) {
    const name = item.name || "";
    const hits = tokenHits(message, name);
    if (hits) scored.push([hits, item]);
  }
  if (!scored.length) return null;
  scored.sort((a, b) => b[0] - a[0]);
  if (scored[0][0] < 2) return null;
  if (scored.length > 1 && scored[1][0] === scored[0][0]) return null;
  return scored[0][1];
}

function nameNeedles(name: string): string[] {
  const raw = name.toLowerCase();
  const stem = pathStem(name).toLowerCase();
  const variants = new Set<string>([raw, stem]);
  for (const item of [...variants]) {
    variants.add(item.replace(/_/g, " "));
    variants.add(item.replace(/-/g, " "));
    variants.add(item.replace(/[\s_-]+/g, " ").trim());
    variants.add(item.replace(/[\s_-]+/g, "_").trim());
  }
  return [...variants].filter((item) => item.length >= 6).sort((a, b) => b.length - a.length);
}

export interface Excerpt {
  name: string;
  kind: string;
  text: string;
  note: string;
}

// DECIDED: an Excel workbook reaches the Builder's chat as a PDF's text does, never as an inline part (the model takes
// no workbook as one): its cells as the document agents read them for a test run (the extraction cache, extract.ts),
// a sheet to a page, when a run has read it; until then by its name, with WORKBOOK_NOTE. It is never skipped.
const WORKBOOK = /\.xlsx$/i;
export const WORKBOOK_NOTE = "An Excel workbook: its cells are read when a test run reads it. Until then, treat the filename as the document type only.";
export const UNREADABLE_NOTE = "Unreadable as text. Treat the filename as the document type only.";

async function extractFile(objects: ObjectStore, skillId: string, item: SkillFile): Promise<string> {
  const name = item.name || "";
  const data = await documentBytes(objects, skillId, name);
  if (data === null) return "";
  if (WORKBOOK.test(name)) return (await cachedExtraction(objects, skillId, item, new Uint8Array(data)))?.text ?? "";
  return fileText(name, data);
}

export async function sourceExcerpts(objects: ObjectStore, skill: SkillRecord): Promise<Excerpt[]> {
  const excerpts: Excerpt[] = [];
  let used = 0;
  let files = creationFiles(skill);
  if (skill.restrict_sources) files = files.filter((item) => item.kind === "reference");
  for (const item of files) {
    if (used >= TOTAL_CHARS) break;
    const raw = await extractFile(objects, skill.id, item);
    const text = clip(raw, Math.min(PER_FILE_CHARS, TOTAL_CHARS - used));
    const note = text ? "" : WORKBOOK.test(item.name || "") ? WORKBOOK_NOTE : UNREADABLE_NOTE;
    excerpts.push({ name: item.name || "", kind: item.kind || "reference", text, note });
    used += text.length;
  }
  return excerpts;
}

export function formatSourceExcerpts(excerpts: Excerpt[]): string {
  if (!excerpts.length) return "(none)";
  const blocks = excerpts.map((row) => `### ${row.name} (${row.kind})\n${row.text || row.note}`);
  return blocks.join("\n\n");
}

// The chat path's inline file parts: PDF/image/video attachments within a
// running byte budget across the whole request, in attachment order.
export async function inlineAttachments(
  objects: ObjectStore,
  skill: SkillRecord,
  budgetBytes: number,
): Promise<Array<{ name: string; kind: string; mimeType: string; data: Buffer }>> {
  const results: Array<{ name: string; kind: string; mimeType: string; data: Buffer }> = [];
  let used = 0;
  let files = creationFiles(skill);
  if (skill.restrict_sources) files = files.filter((item) => item.kind === "reference");
  for (const item of files) {
    const name = item.name || "";
    const mimeType = INLINE_TYPES[extname(name).toLowerCase()];
    if (!mimeType) continue;
    const data = await documentBytes(objects, skill.id, name);
    if (data === null) continue;
    if (used + data.length > budgetBytes) continue;
    results.push({ name, kind: item.kind || "reference", mimeType, data });
    used += data.length;
  }
  return results;
}

function clip(text: string, limit: number): string {
  const cleaned = text.replace(/\n{3,}/g, "\n\n").trim();
  if (cleaned.length <= limit) return cleaned;
  return cleaned.slice(0, limit - 3).trimEnd() + "...";
}

function decodeBytes(data: Buffer): string {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(data);
  } catch {
    return data.toString("latin1");
  }
}

export function unescapeXml(text: string): string {
  return text.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&");
}

// Whether fileText reads text out of a file of this name at all: the text types, .docx and .pptx. A PDF, an image,
// a video or any other type is never read as text here.
export function canExtractText(name: string): boolean {
  const suffix = extname(name).toLowerCase();
  return TEXT_SUFFIXES.has(suffix) || suffix === ".docx" || suffix === ".pptx";
}

export function fileText(name: string, data: Buffer): string {
  const suffix = extname(name).toLowerCase();
  if (TEXT_SUFFIXES.has(suffix)) return decodeBytes(data);
  if (suffix === ".pdf") return ""; // no PDF text extraction in Node here (see module doc comment)
  if (suffix === ".docx") return docxText(data);
  if (suffix === ".pptx") return pptxText(data);
  return "";
}

// A .docx or .pptx is a zip; a small one can declare gigabytes of content (a zip bomb). Each entry's declared
// uncompressed size is summed from the central directory before that entry is inflated, and fflate inflates into a
// buffer of exactly the declared size, so the total never passes the cap. Over it, a typed 413; an archive that is
// not a zip at all is null (unreadable), as before.
export const MAX_ARCHIVE_UNCOMPRESSED_BYTES = 100 * 1024 * 1024;

// `select` (optional) names the entries to inflate; the others are skipped and not counted. It sees each entry's
// declared size, so a caller can refuse an oversized one before it is inflated.
export function unzipBounded(data: Uint8Array, cap = MAX_ARCHIVE_UNCOMPRESSED_BYTES, select?: (file: UnzipFileInfo) => boolean): Record<string, Uint8Array> | null {
  let total = 0;
  try {
    return unzipSync(data, {
      filter: (file) => {
        if (select && !select(file)) return false;
        total += file.originalSize;
        if (total > cap) {
          throw new HttpError(413, "archive_too_large", `The file expands to more than ${cap / (1024 * 1024)} MB when opened.`);
        }
        return true;
      },
    });
  } catch (error) {
    if (error instanceof HttpError) throw error;
    return null;
  }
}

// Shared with skill-sessions/template.ts, which scans the same XML for
// w:tbl table blocks instead of flattening all w:t runs.
export function docxDocumentXml(data: Buffer): string | null {
  const entries = unzipBounded(new Uint8Array(data));
  if (!entries) return null;
  const xml = entries["word/document.xml"];
  if (!xml) return null;
  return new TextDecoder("utf-8").decode(xml);
}

// A paragraph's text: its runs joined as Word shows them (a run carries its own spaces), a tab and a line break as
// themselves.
function paragraphText(xml: string): string {
  return scanElements(xml, ["w:t", "w:tab", "w:br", "w:cr"], ["w:tab", "w:br", "w:cr"])
    .map((item) => (item.name === "w:t" ? unescapeXml(item.inner) : item.name === "w:tab" ? "\t" : "\n"))
    .join("")
    .trim();
}

// A table as one line per row, its cells separated by " | ", each cell's paragraphs joined by a space.
function tableText(xml: string): string {
  return elementsOf(xml, "w:tr")
    .map((row) =>
      elementsOf(row.whole, "w:tc")
        .map((cell) => paragraphsOf(cell.whole).map(paragraphText).filter(Boolean).join(" "))
        .join(" | "),
    )
    .filter((row) => row.replace(/[\s|]/g, ""))
    .join("\n");
}

// The top-level blocks of a body in order, as text: a table (to its first closing tag), an empty paragraph, or a
// paragraph to its closing tag (scanElements: one forward pass, whatever the part opens and never closes).
function blocksOf(xml: string): string[] {
  return scanElements(xml, ["w:tbl", "w:p"]).map((item) => (item.name === "w:tbl" ? tableText(item.whole) : paragraphText(item.whole)));
}

// DECIDED: a Word file's text keeps its structure, as the agents' /extract gives it: each paragraph (a heading is
// one) on its own, separated by a blank line, and each table as its rows. Joining every text run with a newline
// split words across lines and ran headings into their paragraphs. A document with no paragraph markup keeps its
// runs one per line, as before.
function docxText(data: Buffer): string {
  const decoded = docxDocumentXml(data);
  if (decoded === null) return "";
  const blocks = blocksOf(decoded);
  if (blocks.length) return blocks.filter(Boolean).join("\n\n");
  return elementsOf(decoded, "w:t")
    .map((item) => unescapeXml(item.inner))
    .filter(Boolean)
    .join("\n");
}

const SLIDE_NAME = /^ppt\/slides\/slide(\d+)\.xml$/;

function pptxText(data: Buffer): string {
  const entries = unzipBounded(new Uint8Array(data));
  if (!entries) return "";
  const slides = Object.keys(entries)
    .map((name) => {
      const match = SLIDE_NAME.exec(name);
      return match ? { number: Number(match[1]), name } : null;
    })
    .filter((item): item is { number: number; name: string } => item !== null)
    .sort((a, b) => a.number - b.number);

  const blocks: string[] = [];
  for (const { number, name } of slides) {
    const decoded = new TextDecoder("utf-8").decode(entries[name]);
    const texts = elementsOf(decoded, "a:t").map((item) => unescapeXml(item.inner)).filter(Boolean);
    const text = texts.join("\n");
    if (text) blocks.push(`Slide ${number}\n${text}`);
  }
  return blocks.join("\n\n");
}
