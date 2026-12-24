// The Word export of a real document (GET /api/documents/{id}/export?format=docx): written into the template its
// skill version was published with (templatePin.ts) when there is one, else in the house style
// (lib/render/documentDocx.ts renderDocumentDocx). The route keeps the access rules; this decides only how the file
// is written. Never logs a document's content or the template.
//
// DECIDED: in the template, a unit's citations stay inline as the document agents write them ("(locator; …)",
// drafting.py), so no separate "Sources:" line is added under a section whose locators are all in its text; one
// whose are not gets a compact line (templateDocx.ts citationsLine). The house style's title block and header
// (document id, skill revision, model) give way to the template's own title page and header.
//
// DECIDED: when a version was pinned but its copy is missing, is not the bytes pinned, or cannot be written into,
// the document is still exported, in the house style, and the export says so (template "unavailable"); a reader is
// never refused their document because its template went missing. One log line says why, by a reason code:
// missing, changed, unreadable, read_failed or not_written.
import type { Deps } from "../deps";
import { attestation as configuredAttestation } from "../../lib/render/attestation";
import type { Attestation } from "../../lib/render/attestationFooter";
import { renderDocumentDocx } from "../../lib/render/documentDocx";
import type { SampleUnitStatus } from "../../lib/sampleRun";
import type { DocumentMeta, Skill, Unit, UnitStatus } from "../../lib/types";
import type { TemplatePin } from "../../shared/api/skills";
import { citationsLine, instructionMode, renderTemplateDocx, TemplateRenderError, type TemplateSection } from "./templateDocx";
import { pinnedTemplate } from "./templatePin";

// Which way the file was written: into the version's pinned template, in the house style because the version has
// no template, or in the house style because its pinned template could not be used.
export type DocumentTemplateUse = "pinned" | "none" | "unavailable";

export interface DocumentExport {
  data: Uint8Array;
  template: DocumentTemplateUse;
}

export interface DocumentExportOptions {
  // The attestation footer; the configured one (lib/render/attestation.ts) when not given.
  attestation?: Attestation | null;
}

// A real document's unit statuses as the template export writes them: an accepted or edited unit is written as its
// content; a unit not yet generated is the highlighted "not generated" line.
const STATUS: Readonly<Record<UnitStatus, SampleUnitStatus>> = {
  PENDING: "NOT_GENERATED",
  FILLED_CITED: "FILLED_CITED",
  OVERRIDDEN: "FILLED_CITED",
  APPROVED: "FILLED_CITED",
  NEEDS_AUTHOR: "NEEDS_AUTHOR",
  NEEDS_VALIDATION: "NEEDS_VALIDATION",
};

// A unit as a template section, placed by the anchor its section had when the version was published.
export function unitSection(unit: Unit, pin: Pick<TemplatePin, "anchors">): TemplateSection {
  const anchor = pin.anchors[unit.sectionId];
  const sources = citationsLine(unit.contentMd, unit.citations ?? []);
  return {
    sectionId: unit.sectionId,
    heading: unit.heading,
    status: STATUS[unit.status] ?? "FILLED_CITED",
    contentMd: unit.contentMd,
    note: unit.note ?? "",
    ...(anchor ? { anchor } : {}),
    ...(sources ? { sourcesLine: sources } : {}),
  };
}

const log = (entry: Record<string, unknown>) => console.error(JSON.stringify({ at: "documents.export.template", ...entry }));

async function houseStyle(doc: DocumentMeta, skill: Skill, units: Unit[], footer: Attestation | null, template: DocumentTemplateUse): Promise<DocumentExport> {
  return { data: new Uint8Array(await renderDocumentDocx({ doc, skill, units, attestation: footer })), template };
}

// The document's Word file. `units` in the skill's order (documentHtml.ts orderUnits).
export async function exportRealDocument(deps: Deps, doc: DocumentMeta, skill: Skill, units: Unit[], options: DocumentExportOptions = {}): Promise<DocumentExport> {
  const footer = options.attestation !== undefined ? options.attestation : configuredAttestation();
  const record = await deps.skills.get(doc.skillId);
  const pinned = record ? await pinnedTemplate(deps.objects, record, doc.skillRev) : ({ status: "none" } as const);
  const ids = { documentId: doc.id, skillId: doc.skillId, version: doc.skillRev };
  if (pinned.status === "unavailable") log({ ...ids, outcome: "house_style", reason: pinned.reason });
  if (pinned.status !== "pinned") return houseStyle(doc, skill, units, footer, pinned.status);
  try {
    const sections = units.map((unit) => unitSection(unit, pinned.pin));
    const mode = instructionMode(pinned.pin.instruction_text, "real");
    const rendered = renderTemplateDocx(pinned.parts, pinned.map, sections, { instructionText: mode, attestation: footer });
    return { data: rendered.data, template: "pinned" };
  } catch (error) {
    if (!(error instanceof TemplateRenderError)) throw error;
    log({ ...ids, outcome: "house_style", reason: "not_written" });
    return houseStyle(doc, skill, units, footer, "unavailable");
  }
}
