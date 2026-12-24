// A test document written into the skill's own Word template: every part of the template is kept as it is (styles,
// numbering, theme, headers, footers, settings, media) and only word/document.xml is rewritten, from the template
// map (templateMap.ts). For each template heading, in the template's order:
//   - the heading paragraph is kept byte for byte: its style, its numbering, its text;
//   - boilerplate and tables are kept as they are;
//   - placeholder and body paragraphs are replaced by the matching section's content, in the template's styles
//     (wordml.ts), written where the first of them stood (after the heading and any instructions when there is none);
//   - instruction paragraphs are kept, removed, or removed and shown as a Word comment beside the section's first
//     paragraph (instructionText "comment", comments.ts), so the reader sees the template's guidance beside the
//     content;
//   - a heading no section matches keeps the template's own text, less its instructions when they are not kept.
// A section is placed by its confirmed template anchor (the skill section's metadata.template_anchor, given as
// TemplateSection.anchor) while that still names the same heading, else by its normalised heading text.
// Sections that match no heading follow the last heading under "Sections not in the template", and figures no
// section asks for under "Figures", both in the template's own heading styles, so nothing is dropped silently.
//
// A part changes beyond word/document.xml only where the document needs it: a figure adds its image part, its
// relationship and, when the template has none, a content type for its image type; the attestation footer is
// added to each footer part the template has (and its image to that footer's relationships); a template with no
// footer gets one, as the browser export always has one. A comment adds the comments part (comments.ts).
import { classify, REASON_TEXT } from "../../lib/decisions";
import type { Attestation, AttestationImage } from "../../lib/render/attestationFooter";
import { footerImageSize } from "../../lib/render/attestationFooter";
import type { SampleUnitStatus } from "../../lib/sampleRun";
import { anchorComments, commentHolder, commentsProblem, CommentSheet } from "./comments";
import { RELATIONSHIP_TYPES, targetPart, WordPackage } from "./package";
import { normalHeading, textOf, type TemplateAnchor, type TemplateMap } from "./templateMap";
import { lineXml, markdownXml, paragraphXml, textRuns, type RunStyle, type WordContext } from "./wordml";
import { escapeXml } from "./xml";

// What happens to the template's instruction paragraphs: kept in the text, removed, or taken out of the text and
// shown as Word comments beside the content.
export const INSTRUCTION_TEXT_MODES = ["keep", "comment", "remove"] as const;
export type InstructionText = (typeof INSTRUCTION_TEXT_MODES)[number];

// DECIDED (until the product owner decides, design 10.1): with no setting on the skill, a test document shows the
// template's guidance as comments beside the content, for the SMEs who judge it, and a real document removes it.
// The owner's setting (SkillRecord.instruction_text) applies to both.
export function instructionMode(setting: string | undefined, document: "test" | "real"): InstructionText {
  if ((INSTRUCTION_TEXT_MODES as readonly string[]).includes(setting ?? "")) return setting as InstructionText;
  return document === "test" ? "comment" : "remove";
}

// A section's confirmed place in the template (skills/intake.ts confirmTemplateMapping): the index of its heading in
// the map's anchors and that heading's normalised text, or index null for a section the colleague placed outside
// the template on purpose.
export interface SectionAnchor {
  index: number | null;
  key: string;
}

// A comment a reader left on the document, with its replies, shown beside the section it was left on. Without a
// `sectionId` (or with one that names no section) it is on the whole document and sits beside the first section
// written.
export interface TemplateComment {
  sectionId?: string;
  author: string;
  body: string;
  resolved?: boolean;
  replies?: { author: string; body: string }[];
}

// One section of the document, as the export writes it under its heading.
export interface TemplateSection {
  sectionId: string;
  heading: string;
  status: SampleUnitStatus;
  contentMd: string;
  note: string;
  // Markdown shown after the section's text: the figures placed in it (skills/figures.ts sectionFigures).
  after?: string;
  // Its confirmed template heading, when the colleague confirmed the mapping for this template.
  anchor?: SectionAnchor;
  // A line naming its sources, written after its text (citationsLine): for a unit whose citations are not inline.
  sourcesLine?: string;
}

// A figure the document links to, as the export may show it.
// A hidden figure is a note; `label` names it in place of its alt text, which can name a file the viewer may not
// see.
export type FigureImage = { image: AttestationImage } | { hidden: true; label?: string };

export interface TemplateRenderOptions {
  // What happens to the template's instruction paragraphs. Default "remove". In "comment" mode a NEEDS_AUTHOR
  // section's reason is a comment too, in place of its highlighted line.
  instructionText?: InstructionText;
  // The readers' comments, carried into word/comments.xml.
  comments?: readonly TemplateComment[];
  attestation?: Attestation | null;
  // The figures the sections' markdown links to, by link. A figure not here is shown as its alt text.
  figures?: ReadonlyMap<string, FigureImage>;
  // Markdown for the figures no section asks for, shown under "Figures" after the sections.
  appendix?: string;
}

export interface TemplateMatch {
  sectionId: string;
  heading: string;
  // The template heading it is written under, with its number.
  anchor: string;
}

export interface TemplateRenderResult {
  data: Uint8Array;
  matched: TemplateMatch[];
  // Sections that match no heading of the template, written after the last heading.
  unmatchedSections: { sectionId: string; heading: string }[];
  // Template headings no section matches, with their numbers, kept as the template has them.
  unmatchedHeadings: string[];
  // Why the document was written without comments, when the template's own comments part could not take more
  // (comments.ts commentsProblem): its guidance removed and its reasons shown as lines instead.
  commentsSkipped?: string;
}

export class TemplateRenderError extends Error {}

export const NOT_IN_TEMPLATE = "Sections not in the template";
// Who the export's own comments are from.
export const GUIDANCE_AUTHOR = "Template guidance";
export const REASON_AUTHOR = "DocGen";
export const FIGURES_HEADING = "Figures";
const DOCUMENT = "word/document.xml";
// The browser export's caps (lib/render/testDocument.ts): a figure fits the text width and is at most 800 px tall.
const FIGURE_MAX_WIDTH_PX = 624;
const FIGURE_MAX_HEIGHT_PX = 800;
const EMU_PER_PX = 9525;
const MUTED = "5C6B7A";

// A heading with its number, once: a number typed into the text is already there.
export const anchorLabel = (anchor: TemplateAnchor): string => (anchor.number && !anchor.text.startsWith(anchor.number) ? `${anchor.number} ${anchor.text}` : anchor.text);

// --- matching -------------------------------------------------------------------------------------------------

// The heading a confirmed anchor names while it still names it: the same index with the same normalised text, else
// the first heading not yet taken with that text. "none" for a section the colleague placed outside the template;
// undefined when the section has no confirmed anchor or the template no longer has its heading.
function confirmedAnchor(anchors: readonly TemplateAnchor[], anchor: SectionAnchor | undefined, taken: ReadonlyMap<number, unknown>): number | "none" | undefined {
  if (!anchor) return undefined;
  if (anchor.index === null) return "none";
  if (anchors[anchor.index]?.key === anchor.key && !taken.has(anchor.index)) return anchor.index;
  const at = anchors.findIndex((item, index) => !taken.has(index) && item.key === anchor.key);
  return at === -1 ? undefined : at;
}

// Each section to its template heading. Confirmed anchors are placed first, in the sections' order; every other
// section goes to the first heading not yet taken whose normalised text matches its heading, or else its section id
// (normalHeading). Template order decides where it is written; a section matches at most one heading.
export function matchSections(anchors: readonly TemplateAnchor[], sections: readonly TemplateSection[]) {
  const byAnchor = new Map<number, TemplateSection>();
  const placed = new Map<TemplateSection, number | "none">();
  for (const section of sections) {
    const at = confirmedAnchor(anchors, section.anchor, byAnchor);
    if (at === undefined) continue;
    placed.set(section, at);
    if (at !== "none") byAnchor.set(at, section);
  }
  for (const section of sections) {
    if (placed.has(section)) continue;
    const keys = [normalHeading(section.heading), normalHeading(section.sectionId)].filter(Boolean);
    const at = anchors.findIndex((anchor, index) => !byAnchor.has(index) && keys.includes(anchor.key));
    placed.set(section, at === -1 ? "none" : at);
    if (at !== -1) byAnchor.set(at, section);
  }
  return { byAnchor, unmatched: sections.filter((section) => placed.get(section) === "none") };
}

// --- instructions ---------------------------------------------------------------------------------------------

const instructionText = (xml: string, block: TemplateMap["blocks"][number]): string => textOf(xml.slice(block.start, block.end)).replace(/[ \t]+/g, " ").trim();

// The text of each instruction block a heading owns (the blocks up to the next heading), in order.
export function anchorInstructions(xml: string, map: TemplateMap, anchor: TemplateAnchor): string[] {
  return map.blocks.slice(anchor.block + 1, anchor.end).flatMap((block) => (block.kind === "instruction" ? [instructionText(xml, block)] : [])).filter(Boolean);
}

// The instruction blocks before the first heading (a cover page's "delete this page before issue").
function preambleInstructions(xml: string, map: TemplateMap): string[] {
  const first = map.anchors[0]?.block ?? map.blocks.length;
  return map.blocks.slice(0, first).flatMap((block) => (block.kind === "instruction" ? [instructionText(xml, block)] : [])).filter(Boolean);
}

// --- figures --------------------------------------------------------------------------------------------------

function drawingXml(image: AttestationImage, alt: string, relationshipId: string, id: number, widthPx: number): string {
  const scale = Math.min(1, widthPx / image.widthPx, FIGURE_MAX_HEIGHT_PX / image.heightPx);
  const cx = Math.max(1, Math.round(image.widthPx * scale)) * EMU_PER_PX;
  const cy = Math.max(1, Math.round(image.heightPx * scale)) * EMU_PER_PX;
  const name = escapeXml(alt || "Figure");
  return (
    `<w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing">` +
    `<wp:extent cx="${cx}" cy="${cy}"/><wp:docPr id="${id}" name="${name}" descr="${name}"/>` +
    `<wp:cNvGraphicFramePr><a:graphicFrameLocks xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" noChangeAspect="1"/></wp:cNvGraphicFramePr>` +
    `<a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">` +
    `<pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:nvPicPr><pic:cNvPr id="${id}" name="${name}" descr="${name}"/><pic:cNvPicPr/></pic:nvPicPr>` +
    `<pic:blipFill><a:blip xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" r:embed="${relationshipId}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>` +
    `<pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic>` +
    `</a:graphicData></a:graphic></wp:inline></w:drawing>`
  );
}

const IMAGE_TYPES = { png: { extension: "png", contentType: "image/png" }, jpg: { extension: "jpeg", contentType: "image/jpeg" } } as const;

// An image as a new media part related from `part`, and the drawing that shows it.
function embedImage(pkg: WordPackage, part: string, image: AttestationImage, alt: string, widthPx: number): string {
  const type = IMAGE_TYPES[image.type];
  const media = pkg.addPart("word/media/docgen-figure", type.extension, image.data);
  pkg.ensureDefault(type.extension, type.contentType);
  // Relative to a part in word/ (the document, a footer), else from the package root.
  const target = /^word\/[^/]+$/.test(part) ? media.slice("word/".length) : `/${media}`;
  const relationshipId = pkg.relate(part, RELATIONSHIP_TYPES.image, target);
  return drawingXml(image, alt, relationshipId, pkg.nextDrawingId(), widthPx);
}

function figureRun(pkg: WordPackage, figures: ReadonlyMap<string, FigureImage>, widthPx: number) {
  return (href: string, alt: string, style: RunStyle): string => {
    const figure = figures.get(href);
    if (figure && "hidden" in figure) return textRuns(`${figure.label ?? (alt || "A figure")} is not available here.`, { ...style, italic: true });
    if (figure) return `<w:r>${embedImage(pkg, DOCUMENT, figure.image, alt, widthPx)}</w:r>`;
    return alt ? textRuns(alt, style) : "";
  };
}

// --- sections -------------------------------------------------------------------------------------------------

const HIGHLIGHT: RunStyle = { highlight: true };
export const NEEDS_AUTHOR_TEXT = "[Needs an author: the sources did not give this section's content.]";
export const NEEDS_VALIDATION_TEXT = "[Needs validation: no content was returned.]";
export const NOT_GENERATED_TEXT = "Not generated in this run.";

// Why a section was left for an author (lib/decisions.ts).
export const reasonText = (section: Pick<TemplateSection, "contentMd" | "note">): string => REASON_TEXT[classify({ contentMd: section.contentMd, note: section.note }).reason];

// What a not-applicable section says: the agents' note on it when there is one.
export function notApplicableText(section: Pick<TemplateSection, "note">): string {
  const rule = section.note.trim().replace(/\s+/g, " ");
  return `Not applicable: ${rule || "the skill's conditions exclude this section."}`;
}

// A section's content as the template's blocks, by its status:
//   FILLED_CITED, NEEDS_VALIDATION  its content (a highlighted note when there is none);
//   NEEDS_AUTHOR                    its placeholder text highlighted, then the reason (lib/decisions.ts) highlighted,
//                                   unless the reason is a comment instead (reasonLine false);
//   NOT_APPLICABLE                  one line, "Not applicable: <rule>";
//   NOT_GENERATED                   one highlighted line.
// Then the figures placed in it.
export function sectionXml(section: TemplateSection, context: WordContext, reasonLine = true): string {
  const { styles } = context;
  const content = section.contentMd.trim();
  if (section.status === "NOT_APPLICABLE") return lineXml(notApplicableText(section), styles);
  if (section.status === "NOT_GENERATED") return lineXml(NOT_GENERATED_TEXT, styles, HIGHLIGHT);
  let body: string;
  if (section.status === "NEEDS_AUTHOR") {
    const reason = reasonLine ? lineXml(reasonText(section), styles, HIGHLIGHT) : "";
    body = markdownXml(content || NEEDS_AUTHOR_TEXT, { ...context, highlight: true }) + reason;
  } else {
    body = content ? markdownXml(content, context) : lineXml(NEEDS_VALIDATION_TEXT, styles, HIGHLIGHT);
  }
  const sources = section.sourcesLine?.trim() ? lineXml(section.sourcesLine, styles) : "";
  return section.after?.trim() ? body + sources + markdownXml(section.after, context) : body + sources;
}

// DECIDED (director, 11 Oct 2026): a unit's citations are written inline by the document agents ("(locator; …)"),
// so nothing is added for them; a unit whose locators are not all in its text (edited by hand, or written without
// them) gets one compact line naming its sources, so its traceability is never lost in the template. "" otherwise.
export function citationsLine(contentMd: string, citations: readonly { sourceId: string; locator: string }[]): string {
  const located = citations.filter((citation) => citation.locator.trim());
  if (!located.length || located.every((citation) => contentMd.includes(citation.locator))) return "";
  const named = located.map((citation) => (citation.locator.startsWith(citation.sourceId) ? citation.locator : `${citation.sourceId} ${citation.locator}`));
  return `Sources: ${[...new Set(named)].join("; ")}`;
}

// --- the body -------------------------------------------------------------------------------------------------

// The comments being placed: the sheet they are written to, the readers' comments by section, and those on the
// whole document, which go beside the first section written.
interface Notes {
  sheet: CommentSheet;
  bySection: Map<string, number[]>;
  whole: number[];
}

interface BodyContext {
  xml: string;
  map: TemplateMap;
  mode: InstructionText;
  word: WordContext;
  notes: Notes;
}

const blockXml = (context: BodyContext, index: number) => context.xml.slice(context.map.blocks[index].start, context.map.blocks[index].end);

// Whether a block of the template stays: instructions only when kept; body text only where no section replaces it;
// a placeholder under a heading only where no section replaces it and instructions are kept (with instructions
// removed or made comments, an unfilled "[Insert …]" goes too). A placeholder before the first heading (a cover
// page) is kept.
function keeps(context: BodyContext, index: number, replaced: boolean, underHeading = true): boolean {
  const kind = context.map.blocks[index].kind;
  if (kind === "instruction") return context.mode === "keep";
  if (kind === "body") return !replaced;
  if (kind === "placeholder") return !replaced && (!underHeading || context.mode === "keep");
  return true;
}

// Where a section's content goes in its heading's blocks: where the first placeholder or body paragraph stood, or
// else after the heading and the instructions right under it.
function insertionPoint(context: BodyContext, anchor: TemplateAnchor): number {
  const { blocks } = context.map;
  for (let at = anchor.block + 1; at < anchor.end; at += 1) if (blocks[at].kind === "placeholder" || blocks[at].kind === "body") return at;
  let at = anchor.block + 1;
  while (at < anchor.end && blocks[at].kind === "instruction") at += 1;
  return at;
}

// The comments a written section carries: its reason when it was left for an author (in comment mode), the
// readers' comments on it, and the whole document's when it is the first section written.
function sectionComments(context: BodyContext, section: TemplateSection): number[] {
  const { notes } = context;
  const ids: number[] = [];
  if (context.mode === "comment" && section.status === "NEEDS_AUTHOR") ids.push(notes.sheet.add({ author: REASON_AUTHOR, text: reasonText(section) }));
  ids.push(...(notes.bySection.get(section.sectionId) ?? []), ...notes.whole.splice(0));
  return ids;
}

// A section's content with its comments on its first paragraph.
function writtenSection(context: BodyContext, section: TemplateSection, ids: number[] = []): string {
  const xml = sectionXml(section, context.word, context.mode !== "comment");
  const all = [...ids, ...sectionComments(context, section)];
  return anchorComments(xml, all) ?? `${commentHolder(context.word.styles.body, all)}${xml}`;
}

// What the export writes under a heading: the section's content with its comments, or, for a heading no section
// matches, an empty paragraph holding the template's guidance as a comment (comment mode only).
function anchorContent(context: BodyContext, anchor: TemplateAnchor, section: TemplateSection | undefined): string {
  const guidance = context.mode === "comment" ? anchorInstructions(context.xml, context.map, anchor) : [];
  const ids = guidance.length ? [context.notes.sheet.add({ author: GUIDANCE_AUTHOR, text: guidance.join("\n") })] : [];
  return section ? writtenSection(context, section, ids) : commentHolder(context.word.styles.body, ids);
}

function anchorXml(context: BodyContext, anchor: TemplateAnchor, section: TemplateSection | undefined): string {
  const out = [blockXml(context, anchor.block)];
  const content = anchorContent(context, anchor, section);
  const insertAt = content ? insertionPoint(context, anchor) : -1;
  for (let at = anchor.block + 1; at < anchor.end; at += 1) {
    if (at === insertAt) out.push(content);
    if (keeps(context, at, Boolean(section))) out.push(blockXml(context, at));
  }
  if (content && insertAt >= anchor.end) out.push(content);
  return out.join("");
}

// A heading this export adds, in the template's heading style with that style's numbering turned off: it is not
// one of the template's numbered sections, so it takes no number of theirs.
function headingXml(styleId: string, text: string): string {
  return paragraphXml(styleId, textRuns(text), '<w:numPr><w:ilvl w:val="0"/><w:numId w:val="0"/></w:numPr>');
}

// After the last heading: the sections that match no heading under "Sections not in the template", the figures no
// section asks for under "Figures", and the whole document's comments when no section took them.
function trailingXml(context: BodyContext, unmatched: readonly TemplateSection[], appendix: string): string {
  const { styles } = context.word;
  const out: string[] = [];
  if (unmatched.length) {
    out.push(headingXml(styles.heading1, NOT_IN_TEMPLATE));
    for (const section of unmatched) out.push(headingXml(styles.heading2, section.heading.trim() || section.sectionId), writtenSection(context, section));
  }
  if (appendix.trim()) out.push(headingXml(styles.heading1, FIGURES_HEADING), markdownXml(appendix, context.word));
  out.push(commentHolder(styles.body, context.notes.whole.splice(0)));
  return out.join("");
}

function bodyXml(context: BodyContext, byAnchor: ReadonlyMap<number, TemplateSection>, unmatched: readonly TemplateSection[], appendix: string): string {
  const { map } = context;
  const first = map.anchors[0]?.block ?? map.blocks.length;
  const out: string[] = [];
  for (let at = 0; at < first; at += 1) if (keeps(context, at, false, false)) out.push(blockXml(context, at));
  map.anchors.forEach((anchor, index) => out.push(anchorXml(context, anchor, byAnchor.get(index))));
  out.push(trailingXml(context, unmatched, appendix));
  return out.join("");
}

// The readers' comments on the sheet, each thread under its section (or the whole document), and, in comment mode,
// the guidance before the first heading as a comment on the whole document.
function placeComments(sheet: CommentSheet, xml: string, map: TemplateMap, sections: readonly TemplateSection[], options: TemplateRenderOptions, mode: InstructionText): Notes {
  const notes: Notes = { sheet, bySection: new Map(), whole: [] };
  const preamble = mode === "comment" ? preambleInstructions(xml, map) : [];
  if (preamble.length) notes.whole.push(sheet.add({ author: GUIDANCE_AUTHOR, text: preamble.join("\n") }));
  const ids = new Set(sections.map((section) => section.sectionId));
  for (const comment of options.comments ?? []) {
    const root = sheet.add({ author: comment.author, text: comment.body, done: Boolean(comment.resolved) });
    const thread = [root, ...(comment.replies ?? []).map((reply) => sheet.add({ author: reply.author, text: reply.body, parent: root }))];
    const target = comment.sectionId && ids.has(comment.sectionId) ? notes.bySection : null;
    if (target) target.set(comment.sectionId!, [...(target.get(comment.sectionId!) ?? []), ...thread]);
    else notes.whole.push(...thread);
  }
  return notes;
}

// --- footers --------------------------------------------------------------------------------------------------

const FOOTER_CONTENT_TYPE = "application/vnd.openxmlformats-officedocument.wordprocessingml.footer+xml";
const W_NS = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const R_NS = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";

function attestationXml(pkg: WordPackage, part: string, attestation: Attestation): string {
  const run = `<w:r><w:rPr><w:color w:val="${MUTED}"/><w:sz w:val="16"/></w:rPr><w:t xml:space="preserve">${escapeXml(attestation.text)}</w:t></w:r>`;
  const paragraphs = [`<w:p><w:pPr><w:jc w:val="left"/></w:pPr>${run}</w:p>`];
  if (attestation.image) {
    const size = footerImageSize(attestation.image);
    const drawing = embedImage(pkg, part, attestation.image, "System footer", size.width);
    paragraphs.push(`<w:p><w:pPr><w:jc w:val="left"/></w:pPr><w:r>${drawing}</w:r></w:p>`);
  }
  return paragraphs.join("");
}

const PAGE_NUMBER =
  `<w:p><w:pPr><w:jc w:val="right"/></w:pPr><w:r><w:rPr><w:color w:val="${MUTED}"/><w:sz w:val="16"/></w:rPr><w:t xml:space="preserve">Page </w:t></w:r>` +
  `<w:r><w:rPr><w:color w:val="${MUTED}"/><w:sz w:val="16"/></w:rPr><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:rPr><w:color w:val="${MUTED}"/><w:sz w:val="16"/></w:rPr><w:instrText xml:space="preserve"> PAGE </w:instrText></w:r>` +
  `<w:r><w:rPr><w:color w:val="${MUTED}"/><w:sz w:val="16"/></w:rPr><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:rPr><w:color w:val="${MUTED}"/><w:sz w:val="16"/></w:rPr><w:t>1</w:t></w:r>` +
  `<w:r><w:rPr><w:color w:val="${MUTED}"/><w:sz w:val="16"/></w:rPr><w:fldChar w:fldCharType="end"/></w:r></w:p>`;

// The template's footer parts, through the document's relationships.
function footerParts(pkg: WordPackage): string[] {
  return pkg
    .relationships(DOCUMENT)
    .filter((item) => item.type === RELATIONSHIP_TYPES.footer)
    .map((item) => targetPart(DOCUMENT, item.target))
    .filter((part, index, all) => pkg.has(part) && all.indexOf(part) === index);
}

// A footer, as the browser export's: the attestation when configured, then the page number. Referenced from every
// section of the document.
function addFooter(pkg: WordPackage, documentXml: string, attestation: Attestation | null): string {
  const part = pkg.addPart("word/footer-docgen", "xml", new Uint8Array());
  const content = `${attestation ? attestationXml(pkg, part, attestation) : ""}${PAGE_NUMBER}`;
  pkg.setText(part, `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<w:ftr xmlns:w="${W_NS}" xmlns:r="${R_NS}">${content}</w:ftr>`);
  pkg.addOverride(part, FOOTER_CONTENT_TYPE);
  const id = pkg.relate(DOCUMENT, RELATIONSHIP_TYPES.footer, part.slice("word/".length));
  const reference = `<w:footerReference w:type="default" xmlns:r="${R_NS}" r:id="${id}"/>`;
  // Every section's properties, but not the earlier properties a tracked change keeps (w:sectPrChange).
  // A self-closing <w:sectPr/> (or <w:sectPr w:rsidR="…"/>) is opened and closed around the reference.
  return documentXml.replace(/(<w:sectPrChange\b[^>]*>\s*)?<w:sectPr((?:\s[^>/]*?(?:"[^"]*"|'[^']*'))*)\s*(\/)?>/g, (whole, change?: string, attributes = "", selfClosing?: string) => {
    if (change) return whole;
    const open = `<w:sectPr${attributes}>${reference}`;
    return selfClosing ? `${open}</w:sectPr>` : open;
  });
}

// The attestation added to the end of each footer the template has, never replacing what it holds; a template
// with no footer gets one. With no attestation configured, a template's footers are left as they are.
function writeFooters(pkg: WordPackage, documentXml: string, attestation: Attestation | null): string {
  const footers = footerParts(pkg);
  if (!footers.length) return addFooter(pkg, documentXml, attestation);
  if (!attestation) return documentXml;
  for (const part of footers) {
    const xml = pkg.text(part) ?? "";
    const at = xml.lastIndexOf("</w:ftr>");
    if (at !== -1) pkg.setText(part, `${xml.slice(0, at)}${attestationXml(pkg, part, attestation)}${xml.slice(at)}`);
  }
  return documentXml;
}

// --- the document ---------------------------------------------------------------------------------------------

// The template's parts with the sections written into it. Throws TemplateRenderError when the template has no
// document part, or when a part it writes is not well formed (never expected; the file would not open).
export function renderTemplateDocx(
  parts: Readonly<Record<string, Uint8Array>>,
  map: TemplateMap,
  sections: readonly TemplateSection[],
  options: TemplateRenderOptions = {},
): TemplateRenderResult {
  const pkg = new WordPackage(parts);
  const xml = pkg.text(DOCUMENT);
  if (xml === null) throw new TemplateRenderError("The template has no document part.");
  const widthPx = Math.min(FIGURE_MAX_WIDTH_PX, map.contentWidthPx);
  const word: WordContext = { styles: map.styles, widthTwips: map.contentWidthPx * 15, figure: figureRun(pkg, options.figures ?? new Map(), widthPx) };
  const { byAnchor, unmatched } = matchSections(map.anchors, sections);
  // A template whose comments part cannot take more is written without comments, never with a reference to none.
  const skipped = commentsProblem(pkg);
  const requested = options.instructionText ?? "remove";
  const mode = skipped && requested === "comment" ? "remove" : requested;
  const sheet = new CommentSheet(pkg);
  const notes = placeComments(sheet, xml, map, sections, skipped ? { ...options, comments: [] } : options, mode);
  const context: BodyContext = { xml, map, mode, word, notes };
  const body = bodyXml(context, byAnchor, unmatched, options.appendix ?? "");
  const written = `${xml.slice(0, map.bodyStart)}${body}${xml.slice(map.bodyEnd)}`;
  pkg.setText(DOCUMENT, writeFooters(pkg, written, options.attestation ?? null));
  sheet.write();
  const problems = pkg.problems();
  if (problems.length) throw new TemplateRenderError(`The written document is not well formed: ${problems.map((item) => `${item.part} (${item.problem})`).join("; ")}`);
  return {
    data: pkg.toZip(),
    matched: [...byAnchor].map(([index, section]) => ({ sectionId: section.sectionId, heading: section.heading, anchor: anchorLabel(map.anchors[index]) })),
    unmatchedSections: unmatched.map((section) => ({ sectionId: section.sectionId, heading: section.heading })),
    unmatchedHeadings: map.anchors.filter((_anchor, index) => !byAnchor.has(index)).map(anchorLabel),
    ...(skipped ? { commentsSkipped: skipped } : {}),
  };
}
