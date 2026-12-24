// What one section declares as its sources and which of the skill's uploads each matches today, and the skill's output
// example read as sections. Both are the owner's working material (the creator's files and the skill's settings), read
// through the matcher and the readers the run itself uses, so what the owner sees is what the next test run does.
import { HttpError } from "../errors";
import { mappingFields, resolveDeclaredSources, skillOutline, uploadLabels, type CatalogSource } from "../agents/request";
import { mapTemplateParts, templateParts, textOf, normalHeading } from "../render/templateMap";
import { fileText } from "../skill-sessions/sources";
import { readSectionDeclaration } from "../../lib/sectionKinds";
import { sectionIdsOf, uploadSourceId } from "../../lib/sampleRun";
import type { Deps } from "../deps";
import type { SkillExample, SkillExampleSection, SkillRecord, SkillSectionSources, SkillSectionUpload } from "../../shared/api/skills";
import { sampleInputFiles } from "./sample";
import { fileBytes } from "./workspace";

// Whether a declared value names one source, decided by the matcher a run uses for the section's declared sources: the
// value alone against that one source, with no fallback.
function names(value: string, source: CatalogSource): boolean {
  return resolveDeclaredSources([value], [source], []).sources.length > 0;
}

// The outline entry a request names, and its own metadata. Two sections whose names give one anchor ("Safety" and
// "Safety!") share an id: the request must then say which, by `occurrence` (0 for the first section with that id, in the
// skill's order), or it is refused (409 ambiguous_section). The metadata is read from that section itself, since the
// outline gives a shared anchor the first section's.
function sectionOf(skill: SkillRecord, sectionId: string, occurrence?: number) {
  const matches = skillOutline(skill).filter((item) => item.id === sectionId);
  if (matches.length > 1 && occurrence === undefined) {
    throw new HttpError(409, "ambiguous_section", "Two sections of the skill share that id. Say which one.", { section_id: sectionId, count: matches.length });
  }
  const at = occurrence ?? 0;
  const section = matches[at];
  if (!section) throw new HttpError(404, "section_not_found", "The skill has no section with that id.");
  const ids = sectionIdsOf(skill.sections);
  const own = ids.flatMap((id, index) => (id === sectionId ? [index] : []))[at];
  const metadata = own === undefined ? section.metadata : (skill.sections[own].metadata ?? undefined);
  return { section, metadata: metadata && Object.keys(metadata).length ? metadata : undefined };
}

// The section's declared **Sources:** values and source_mapping entries against each of the skill's input uploads.
export function sectionSources(skill: SkillRecord, sectionId: string, occurrence?: number): SkillSectionSources {
  const { section, metadata } = sectionOf(skill, sectionId, occurrence);
  const kind = readSectionDeclaration(metadata).declaration.kind;
  const readsSources = kind === "evidence" || kind === "extract";
  const declared = readsSources ? section.parsed.sources : [];
  const mapping = readsSources ? (mappingFields(metadata).sourceMapping ?? []) : [];
  const files = sampleInputFiles(skill);
  const sources: CatalogSource[] = files.map((file) => ({ doc_id: uploadSourceId(skill.id, file.name), labels: uploadLabels(file.name, file.kind), upload: true }));
  const uploads: SkillSectionUpload[] = files.map((file, index) => ({
    name: file.name,
    kind: file.kind,
    declared: declared.filter((value) => names(value, sources[index])),
    mapping: mapping.filter((value) => names(value, sources[index])),
  }));
  const unmatched = (values: string[], key: "declared" | "mapping") => values.filter((value) => !uploads.some((upload) => upload[key].includes(value)));
  const unmatchedDeclared = unmatched(declared, "declared");
  const noneMatched = declared.length > 0 && unmatchedDeclared.length === declared.length;
  // A note only when the section declares sources and the run has more than one upload to choose between, as the run's
  // own note (resolveDeclaredSources).
  const resolution = resolveDeclaredSources(declared, sources, sources.map((source) => source.doc_id), files.length);
  return {
    section_id: section.id,
    heading: section.parsed.heading.replace(/^\s*\d+\.\s*/, ""),
    kind,
    reads_sources: readsSources,
    declared,
    source_mapping: mapping,
    uploads,
    unmatched_declared: unmatchedDeclared,
    unmatched_mapping: unmatched(mapping, "mapping"),
    fallback: noneMatched ? (files.length ? "all" : "none") : null,
    note: resolution.note,
  };
}

// --- the output example -------------------------------------------------------------------------------------------

const EXAMPLE_NOTE_NONE = "This skill has no output example. Add one from the supporting documents (kind: Output file).";
const EXAMPLE_NOTE_UNREADABLE = "The output example could not be read as sections. A Word document with heading styles, or a text or Markdown file with headings, is read.";

// A Word document's sections: each heading the template reader finds, with the text of the blocks under it.
function docxSections(data: Buffer): SkillExampleSection[] {
  const parts = templateParts(data);
  const map = parts ? mapTemplateParts(parts) : null;
  const raw = parts?.["word/document.xml"];
  if (!map || !raw) return [];
  const xml = new TextDecoder("utf-8").decode(raw);
  return map.anchors.map((anchor) => ({
    heading: anchor.text,
    text: map.blocks
      .slice(anchor.block + 1, anchor.end)
      .filter((block) => block.kind !== "instruction")
      .map((block) => textOf(xml.slice(block.start, block.end)).trim())
      .filter(Boolean)
      .join("\n\n"),
  }));
}

const MARKDOWN_HEADING = /^#{1,6}\s+(.+?)\s*$/;

// A text or Markdown file's sections: each `#` heading with the lines up to the next heading.
function markdownSections(text: string): SkillExampleSection[] {
  const sections: { heading: string; lines: string[] }[] = [];
  for (const line of text.split(/\r\n|\r|\n/)) {
    const heading = MARKDOWN_HEADING.exec(line);
    if (heading) sections.push({ heading: heading[1].replace(/\s*\{#[^}]+\}\s*$/, ""), lines: [] });
    else sections.at(-1)?.lines.push(line);
  }
  return sections.map((section) => ({ heading: section.heading, text: section.lines.join("\n").trim().replace(/\n{3,}/g, "\n\n") }));
}

// The skill's output example as sections. Headings that normalise to nothing are dropped: they cannot be matched.
export async function skillExample(deps: Pick<Deps, "objects">, skill: SkillRecord): Promise<SkillExample> {
  const file = skill.files.find((item) => item.kind === "training" && item.name);
  if (!file) return { file: null, sections: [], note: EXAMPLE_NOTE_NONE };
  const data = await fileBytes(deps.objects, skill.id, file);
  const named = { id: file.id, name: file.name };
  if (data === null) return { file: named, sections: [], note: EXAMPLE_NOTE_UNREADABLE };
  const docx = file.name.toLowerCase().endsWith(".docx");
  const found = docx ? docxSections(data) : markdownSections(fileText(file.name, data));
  const sections = found.filter((section) => normalHeading(section.heading) !== "");
  return { file: named, sections, note: sections.length ? "" : EXAMPLE_NOTE_UNREADABLE };
}
