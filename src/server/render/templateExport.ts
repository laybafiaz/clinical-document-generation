// The server's Word export of a test document (GET /api/skills/{skillId}/iterations/{iterationId}/export): the
// document written into the skill's own Word template (templateDocx.ts). A skill with no Word template is refused
// with 409 no_template, and the browser builds its own Word file instead (lib/render/testDocument.ts).
//
// Access is the iteration's and the files' (skills/access.ts toDetail, skills/service.ts downloadSkillFile): the
// owner any test document; an assigned tester only their own, seen as their detail view shows it (a creator's file
// named only as a skill document, its figures not shown); a reviewing business administrator only the document
// attached to the publication request. Anyone else is refused.
//
// DECIDED (until the product owner decides whether a tester may see the creator's template): the template is
// read only from the files this viewer may open, as downloadSkillFile would serve them. A tester's export uses their
// own file of kind "test-template" when they have one, else the skill's template only when it is one of their
// files; otherwise 409 no_template, and the browser builds the file. The owner and a reviewer use the skill's
// template. Of several, the one the run followed (the iteration's `template`, skills/runTemplates.ts) when it is
// still there, else the most recent.
//
// The template's guidance follows the skill's instruction_text, by default a comment beside each section
// (templateDocx.ts instructionMode). The comments the viewer is shown on this document (as their detail view shows
// them, skills/access.ts) are carried into the file, each beside the section it was left on, with its replies.
// A section placed when the colleague confirmed the mapping to this template keeps that place.
import { marked } from "marked";
import type { Deps } from "../deps";
import { HttpError } from "../errors";
import type { User } from "../users/store";
import { attestation as configuredAttestation } from "../../lib/render/attestation";
import { parseAttestationImage, type Attestation } from "../../lib/render/attestationFooter";
import { cleanDocument, pageSections } from "../../lib/render/testDocument";
import { readSampleUnits, unitHeading, withoutSampleContent, withVisibleFigures, withVisibleSources, type SampleUnit } from "../../lib/sampleRun";
import type { SkillComment, SkillFile, SkillIteration, SkillRecord } from "../../shared/api/skills";
import { SKILL_EXPORT_NO_TEMPLATE, type SkillTemplateExportReport } from "../../shared/api/skills";
import { generatedByTester, iterationVisibleToTester, roleOn, visibleToTester, type Viewer } from "../skills/access";
import { figureBytes, figuresAppendix, sectionFigures, type Figure } from "../skills/figures";
import { loadSkill, viewerOf } from "../skills/service";
import { sectionMetadataByAnchor } from "../skills/workspace";
import { instructionMode, renderTemplateDocx, TemplateRenderError, type FigureImage, type InstructionText, type TemplateComment, type TemplateSection } from "./templateDocx";
import { normalHeading } from "./templateMap";
import { confirmedAnchor, loadTemplate } from "./templateMapping";

export interface TemplateExport {
  data: Uint8Array;
  fileName: string;
  report: SkillTemplateExportReport;
}

export interface TemplateExportOptions {
  instructionText?: InstructionText;
  // The attestation footer; the configured one (lib/render/attestation.ts) when not given.
  attestation?: Attestation | null;
}

const noTemplate = (message: string) => new HttpError(409, SKILL_EXPORT_NO_TEMPLATE, message);
const notFound = () => new HttpError(404, "iteration_not_found", "Test document not found.");

// --- access ---------------------------------------------------------------------------------------------------

interface Viewing {
  role: ReturnType<typeof roleOn>;
  viewer: Viewer;
  // The skill files this viewer may open.
  files: SkillFile[];
}

// The test documents this viewer is shown, as their detail view lists them.
function listed(skill: SkillRecord, viewing: Viewing): SkillIteration[] {
  if (viewing.role === "tester") return skill.iterations.filter((item) => iterationVisibleToTester(item, viewing.viewer));
  return skill.iterations;
}

// The test document as this viewer may read it, or a refusal: as toDetail shows it to them.
function readable(skill: SkillRecord, viewing: Viewing, iterationId: string): SkillIteration {
  const { role, viewer } = viewing;
  if (role !== "owner" && role !== "tester" && role !== "reviewer") throw new HttpError(403, "skill_not_visible", "Not allowed to view this skill.");
  const item = listed(skill, viewing).find((iteration) => iteration.id === iterationId);
  if (!item) throw notFound();
  if (role === "reviewer" && item.id !== skill.publication_document) throw notFound();
  if (role !== "tester") return item;
  const names = new Set(viewing.files.map((file) => file.name));
  const own = (item as { generated_by_email?: string }).generated_by_email?.trim().toLowerCase() === viewer.email.trim().toLowerCase();
  const shown = { ...item, input_files: item.input_files.filter((name) => names.has(name)) };
  return withVisibleSources(own && generatedByTester(item, viewer) ? shown : withoutSampleContent(shown), names, skill.id);
}

// --- the template ---------------------------------------------------------------------------------------------

// The template this viewer's export uses, from the files they may open: a tester's own "test-template" first, then
// the skill's file of kind "template"; of several, the one the run followed, else the most recent.
function boundTemplate(viewing: Viewing, followed: string | undefined): { file: SkillFile; count: number } {
  const ofKind = (kind: string) => viewing.files.filter((file) => file.kind === kind);
  const own = viewing.role === "tester" ? ofKind("test-template") : [];
  const templates = own.length ? own : ofKind("template");
  const file = templates.find((item) => followed?.trim() && item.name === followed.trim()) ?? templates.at(-1);
  if (!file) throw noTemplate("This skill has no template, so the document is built in the browser.");
  if (!/\.docx$/i.test(file.name)) throw noTemplate("The skill's template is not a Word file, so the document is built in the browser.");
  return { file, count: templates.length };
}

// --- figures --------------------------------------------------------------------------------------------------

// A figure block as skills/figures.ts figureBlock writes it, with its caption line.
const FIGURE_BLOCK =
  /!\[Figure (\d+) from ((?:\\.|[^\]\\\n])*)\]\(\/api\/skills\/([A-Za-z0-9_-]{1,128})\/files\/([A-Za-z0-9_-]{1,128})\/figures\/(\d{1,3})\)(?:\n\n\*(?:Source:|Page (\d+) of) )?/g;

// The figures a stored document shows, read back from its page view, so they go to the sections sectionFigures
// gives them (each figure's section depends only on its file and the units, not on the other figures).
export function storedFigures(skill: SkillRecord, output: string): Figure[] {
  const figures = new Map<string, Figure>();
  for (const match of output.matchAll(FIGURE_BLOCK)) {
    const [, number, name, skillId, fileId, index, page] = match;
    if (skillId !== skill.id || figures.has(number)) continue;
    const fileName = skill.files.find((file) => file.id === fileId)?.name ?? name.replace(/\\(.)/g, "$1");
    figures.set(number, { id: `F${number}`, fileId, fileName, index: Number(index), mime: "image/png", data: new Uint8Array(), ...(page ? { page: Number(page) } : {}) });
  }
  return [...figures.values()];
}

// The same links lib/render/testDocument.ts shows as figures.
const FIGURE_URL = /^\/api\/skills\/([A-Za-z0-9_-]{1,128})\/files\/([A-Za-z0-9_-]{1,128})\/figures\/(\d{1,3})$/;

function figureLinks(markdown: string): string[] {
  const links = new Set<string>();
  marked.walkTokens(marked.lexer(cleanDocument(markdown), { gfm: true }), (token) => {
    if (token.type === "image" && FIGURE_URL.test(token.href)) links.add(token.href);
  });
  return [...links];
}

// Each figure the markdown shows, read as the figure route serves it to this viewer: a figure of a file the viewer
// may not open is a note, and one that cannot be read or is not a PNG or JPEG is left to its alt text.
async function figureImages(deps: Deps, skill: SkillRecord, viewing: Viewing, markdown: string): Promise<Map<string, FigureImage>> {
  const images = new Map<string, FigureImage>();
  for (const href of figureLinks(markdown)) {
    const [, skillId, fileId, index] = FIGURE_URL.exec(href)!;
    const file = viewing.files.find((item) => item.id === fileId);
    if (skillId !== skill.id) continue;
    if (!file) {
      // To a tester, named as a figure only, never by its alt text, which can name a creator's file.
      images.set(href, viewing.role === "tester" ? { hidden: true, label: "A figure" } : { hidden: true });
      continue;
    }
    const figure = await figureBytes(deps.objects, skill.id, file, Number(index));
    const image = figure ? parseAttestationImage(figure.data) : null;
    if (image) images.set(href, { image });
  }
  return images;
}

// --- sections -------------------------------------------------------------------------------------------------

interface Sections {
  sections: TemplateSection[];
  appendix: string;
  basis: "sections" | "page";
}

// The stored document's units, each with the figures sectionFigures places in it. The figures are read from the
// stored page view, before a tester's view hides any (so each still goes to its section). The units' text and
// their figures are then shown to a tester as their page shows them: a creator's figure as a line naming no file.
function unitSections(skill: SkillRecord, storedOutput: string, units: SampleUnit[], viewing: Viewing): Sections {
  const names = new Set(viewing.files.map((file) => file.name));
  const shown = (markdown: string) => (viewing.role === "tester" ? withVisibleFigures(markdown, names) : markdown);
  const placed = sectionFigures(skill.id, units, storedFigures(skill, storedOutput));
  const sections = units.map((unit) => ({
    ...unit,
    heading: unitHeading(unit),
    contentMd: shown(unit.contentMd),
    after: shown(placed.blocks.get(unit.sectionId) ?? ""),
  }));
  // figuresAppendix's blocks without its "## Figures" heading: the template's own heading style takes its place.
  const appendix = shown(figuresAppendix(skill.id, placed.rest).replace(/^\s*## Figures\s*/, ""));
  return { sections, appendix, basis: "sections" };
}

// A document the model wrote in one call has no sections of its own: it is split at its headings
// (lib/render/testDocument.ts pageSections) and each part matched to the template by its heading. Best effort.
function pageSectionsOf(output: string): Sections {
  const sections = pageSections(output.replace(/\[\[PAGE BREAK\]\]/g, "\n\n")).flatMap((part, index): TemplateSection[] => {
    const contentMd = part.section ? part.markdown.replace(/^[ \t]*#{1,6}[^\n]*\n?/, "") : part.markdown;
    if (!contentMd.trim()) return [];
    const heading = part.section || "Text before the first heading";
    return [{ sectionId: `page-${index}`, heading, status: "FILLED_CITED", contentMd, note: "" }];
  });
  return { sections, appendix: "", basis: "page" };
}

// --- the export -----------------------------------------------------------------------------------------------

// The report travels in a response header, so its lists are kept short: at most 50 headings of 120 characters, the
// rest counted in a last entry.
const MAX_REPORTED = 50;
export function capped(headings: readonly string[]): string[] {
  const shown = headings.slice(0, MAX_REPORTED).map((text) => (text.length > 120 ? `${text.slice(0, 119)}…` : text));
  return headings.length > MAX_REPORTED ? [...shown, `and ${headings.length - MAX_REPORTED} more`] : shown;
}

function fileName(title: string, index: number): string {
  const stem = title.replace(/[^A-Za-z0-9 _-]+/g, "").trim().replace(/\s+/g, "_") || "Test_document";
  return `${stem}_Document_${index}.docx`;
}

// A tester's own upload is read from their folder (skills/workspace.ts fileBytes), a creator's file from the
// skill's documents.
async function templateOf(deps: Deps, skill: SkillRecord, viewing: Viewing, followed: string | undefined) {
  const { file, count } = boundTemplate(viewing, followed);
  const loaded = await loadTemplate(deps.objects, skill.id, file);
  if (!loaded) throw noTemplate("The skill's template could not be read as a Word document, so the document is built in the browser.");
  return { file, count, parts: loaded.parts, map: loaded.map };
}

// --- comments -------------------------------------------------------------------------------------------------

// The comments this viewer is shown on this document, as their detail view shows them (skills/access.ts toDetail):
// every comment to the owner and a reviewer; to a tester, theirs, those on their own documents, and replies in
// threads they started.
function shownComments(skill: SkillRecord, viewing: Viewing, item: SkillIteration): SkillComment[] {
  const onDocument = skill.comments.filter((comment) => comment.iteration_id === item.id);
  if (viewing.role !== "tester") return onDocument;
  const email = viewing.viewer.email.toLowerCase();
  const own = generatedByTester(item, viewing.viewer);
  const threads = new Set(onDocument.filter((comment) => !comment.parent_id && comment.author_email.toLowerCase() === email).map((comment) => comment.id));
  return onDocument.filter((comment) => own || comment.author_email.toLowerCase() === email || (Boolean(comment.parent_id) && threads.has(comment.parent_id)));
}

// The section a comment was left on: by its section id, else by the heading it names; none for one on the whole
// document or on a section the document no longer has.
function commentSection(comment: SkillComment, sections: readonly TemplateSection[]): string | undefined {
  const byId = comment.section_id && sections.find((section) => section.sectionId === comment.section_id);
  if (byId) return byId.sectionId;
  const key = comment.page && comment.section ? normalHeading(comment.section) : "";
  return key ? sections.find((section) => normalHeading(section.heading) === key)?.sectionId : undefined;
}

// Each thread the viewer is shown, its replies in order, as the export carries it.
export function documentComments(comments: readonly SkillComment[], sections: readonly TemplateSection[]): TemplateComment[] {
  const roots = comments.filter((comment) => !comment.parent_id);
  return roots.map((root) => {
    const sectionId = commentSection(root, sections);
    const replies = comments.filter((reply) => reply.parent_id === root.id).map((reply) => ({ author: reply.author_name || "Reviewer", body: reply.body }));
    return { ...(sectionId ? { sectionId } : {}), author: root.author_name || "Reviewer", body: root.body, resolved: root.status === "resolved", replies };
  });
}

// Each section's confirmed place in this template file (section.metadata.template_anchor), when it has one.
function withAnchors(skill: SkillRecord, sections: TemplateSection[], fileId: string): TemplateSection[] {
  const metadata = sectionMetadataByAnchor(skill);
  return sections.map((section) => {
    const anchor = confirmedAnchor(metadata.get(section.sectionId), fileId);
    return anchor ? { ...section, anchor } : section;
  });
}

export async function exportTestDocument(deps: Deps, user: User, skillId: string, iterationId: string, options: TemplateExportOptions = {}): Promise<TemplateExport> {
  const skill = await loadSkill(deps, skillId);
  const viewer = viewerOf(user);
  const role = roleOn(skill, viewer);
  const viewing: Viewing = { role, viewer, files: role === "tester" ? skill.files.filter((file) => visibleToTester(file, viewer.email)) : skill.files };
  const item = readable(skill, viewing, iterationId);
  const template = await templateOf(deps, skill, viewing, item.template);
  const units = readSampleUnits(item.units);
  const stored = skill.iterations.find((iteration) => iteration.id === item.id)?.output ?? "";
  const placed = units.length ? unitSections(skill, stored, units, viewing) : pageSectionsOf(item.output);
  const { appendix, basis } = placed;
  const sections = withAnchors(skill, placed.sections, template.file.id);
  const markdown = [...sections.flatMap((section) => [section.contentMd, section.after ?? ""]), appendix].join("\n\n");
  const figures = await figureImages(deps, skill, viewing, markdown);
  const footer = options.attestation !== undefined ? options.attestation : configuredAttestation();
  const instructionText = options.instructionText ?? instructionMode(skill.instruction_text, "test");
  const comments = documentComments(shownComments(skill, viewing, item), sections);
  let rendered;
  try {
    rendered = renderTemplateDocx(template.parts, template.map, sections, { instructionText, attestation: footer, figures, appendix, comments });
  } catch (error) {
    if (error instanceof TemplateRenderError) throw new HttpError(500, "template_export_failed", "The document could not be written into the skill's template.");
    throw error;
  }
  const index = listed(skill, viewing).findIndex((iteration) => iteration.id === item.id) + 1;
  return {
    data: rendered.data,
    fileName: fileName(skill.name || "Test document", index),
    report: {
      template_file_id: template.file.id,
      templates: template.count,
      basis,
      matched: rendered.matched.length,
      unmatched_sections: capped(rendered.unmatchedSections.map((section) => section.heading || section.sectionId)),
      unmatched_headings: capped(rendered.unmatchedHeadings),
      ...(rendered.commentsSkipped ? { comments_skipped: rendered.commentsSkipped } : {}),
    },
  };
}
