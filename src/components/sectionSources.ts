// The pure side of the per-section sources editor (SectionSourcesEditor.tsx): a section's **Sources:** line read and
// rewritten in its content, its source_mapping entries kept in its metadata, the checks the editor makes before a save,
// and the PATCH body that changes one section without touching the others or its other metadata.
import { sectionIdsOf } from "@/lib/sampleRun";
import { DECLARATION_LIMITS, readSectionDeclaration } from "@/lib/sectionKinds";
import { sectionFields, stripChars } from "@/lib/sectionFields";

// The longest declared source or mapped source (contract.ts LIMITS.id for a declared value read as an id,
// DECLARATION_LIMITS.heading for a mapped one).
export const MAX_DECLARED_SOURCE = 256;
export const MAX_MAPPED_SOURCE = DECLARATION_LIMITS.heading;
export const MAX_DECLARED_SOURCES = 50;

type Metadata = Record<string, unknown> | null | undefined;

// The declared sources a section's content names: its **Sources:** line, comma separated, as skill.md is read
// (lib/skill.ts parseSkill).
export function declaredSources(content: string): string[] {
  return sectionFields(content)
    .sources.split(",")
    .map((value) => value.trim())
    .filter(Boolean);
}

// The mapped sources of a section: each source_mapping entry's `source`.
export function mappedSources(metadata: Metadata): string[] {
  const entries = Array.isArray(metadata?.source_mapping) ? (metadata.source_mapping as unknown[]) : [];
  return entries.map((entry) => String((entry as { source?: unknown } | null)?.source ?? "").trim()).filter(Boolean);
}

const SOURCE_LABELS = new Set(["source", "sources"]);

// The label a content line begins with (**Expectation:**, Sources:, If missing: and the like), lower case, or null.
function labelOf(line: string): string | null {
  const head = stripChars(line.trim(), "-*# \t");
  const colon = head.indexOf(":");
  if (colon < 1) return null;
  const label = stripChars(head.slice(0, colon).trim(), "*").toLowerCase();
  return /^[a-z][a-z ]{0,30}$/.test(label) ? label : null;
}

// A section's content with its **Sources:** line set to `values`: replaced where it is, removed when there are none, or
// added after the rest when it had none. Every other line is kept as it was. A wrapped Sources field (continuation
// lines up to the next label) is replaced whole.
export function withDeclaredSources(content: string, values: readonly string[]): string {
  const lines = content.split(/\r\n|\r|\n/);
  const start = lines.findIndex((line) => {
    const label = labelOf(line);
    return label !== null && SOURCE_LABELS.has(label);
  });
  const next = values.length ? `**Sources:** ${values.join(", ")}` : null;
  if (start < 0) return next === null ? content : [content.replace(/\s+$/, ""), next].filter(Boolean).join("\n");
  let end = start + 1;
  while (end < lines.length && lines[end].trim() !== "" && labelOf(lines[end]) === null) end++;
  const kept = [...lines.slice(0, start), ...(next === null ? [] : [next]), ...lines.slice(end)];
  return kept.join("\n");
}

const entryText = (entry: unknown): string => String((entry as { source?: unknown } | null)?.source ?? "").trim();
const isEntry = (entry: unknown): entry is Record<string, unknown> => Boolean(entry) && typeof entry === "object" && !Array.isArray(entry);

// The entry each new source keeps its other fields from: the old entry naming the same source, else (a source renamed
// in place) the old entry at that place whose source the new list no longer names.
function mappingEntries(old: readonly unknown[], values: readonly string[]): Record<string, unknown>[] {
  const named = new Set(values.map((value) => value.toLowerCase()));
  return values.map((value, at) => {
    const same = old.find((entry) => isEntry(entry) && entryText(entry).toLowerCase() === value.toLowerCase());
    const here = old[at];
    const renamed = isEntry(here) && !named.has(entryText(here).toLowerCase()) ? here : undefined;
    return { ...(isEntry(same) ? same : (renamed ?? {})), source: value };
  });
}

// The metadata with source_mapping set to `values`, every other key kept as it was and every entry that stays keeping
// its other fields; the key is dropped when there are none, and the metadata is null when nothing is left.
export function withMappedSources(metadata: Metadata, values: readonly string[]): Record<string, unknown> | null {
  const rest = Object.fromEntries(Object.entries(metadata ?? {}).filter(([key]) => key !== "source_mapping"));
  const old = Array.isArray(metadata?.source_mapping) ? (metadata.source_mapping as unknown[]) : [];
  const merged = values.length ? { ...rest, source_mapping: mappingEntries(old, values) } : rest;
  return Object.keys(merged).length ? merged : null;
}

export interface SourcesProblems {
  declared: string[];
  mapping: string[];
}

// What is wrong with the lists the owner typed, in plain words, before anything is sent: a value with a comma (the
// Sources line is comma separated), one too long, too many, a duplicate, and, through the declaration reader, whatever
// the skill's own rules refuse about the section's metadata (for example source_mapping on a section of another kind).
export function checkSources(declared: readonly string[], mapping: readonly string[], metadata: Metadata): SourcesProblems {
  const problems: SourcesProblems = { declared: [], mapping: [] };
  const seen = new Set<string>();
  for (const value of declared) {
    if (value.includes(",")) problems.declared.push(`"${value}" has a comma. Sources are separated by commas, so enter each source on its own line.`);
    else if (value.length > MAX_DECLARED_SOURCE) problems.declared.push(`A source can be at most ${MAX_DECLARED_SOURCE} characters.`);
    if (seen.has(value.toLowerCase())) problems.declared.push(`"${value}" is listed twice.`);
    seen.add(value.toLowerCase());
  }
  if (declared.length > MAX_DECLARED_SOURCES) problems.declared.push(`A section can name at most ${MAX_DECLARED_SOURCES} sources.`);
  const mapped = new Set<string>();
  for (const value of mapping) {
    if (value.length > MAX_MAPPED_SOURCE) problems.mapping.push(`A mapped source can be at most ${MAX_MAPPED_SOURCE} characters.`);
    if (mapped.has(value.toLowerCase())) problems.mapping.push(`"${value}" is listed twice.`);
    mapped.add(value.toLowerCase());
  }
  if (mapping.length > DECLARATION_LIMITS.sourceMappings) problems.mapping.push(`A section can map at most ${DECLARATION_LIMITS.sourceMappings} sources.`);
  const ruling = readSectionDeclaration(withMappedSources(metadata, mapping));
  for (const problem of ruling.problems) if (/source_mapping/.test(problem) && !problems.mapping.includes(problem)) problems.mapping.push(problem);
  return problems;
}

export const hasProblems = (problems: SourcesProblems): boolean => problems.declared.length + problems.mapping.length > 0;

// One value per line, blank lines dropped and each value trimmed.
export const linesOf = (text: string): string[] => text.split(/\r\n|\r|\n/).map((line) => line.trim()).filter(Boolean);

export interface SectionLike {
  name?: string;
  content?: string;
  metadata?: Record<string, unknown> | null;
}

// The sections of a skill with the one at `index` given new sources, as the PATCH of its sections takes them. Every other
// section, and every other metadata key of this one (its kind, condition, sub skill link), is sent back as it is.
export function sectionsWithSources<T extends SectionLike>(sections: readonly T[], index: number, declared: readonly string[], mapping: readonly string[]): T[] {
  return sections.map((section, at) => {
    if (at !== index) return section;
    const metadata = withMappedSources(section.metadata, mapping);
    return { ...section, content: withDeclaredSources(section.content ?? "", declared), metadata };
  });
}

// The index, in a skill's section list, of the section with this id: among sections that share an id, the one at this
// occurrence (0 is the first). -1 when the skill has no such section, or the one there is not called `name`.
export function findSection(sections: readonly SectionLike[], id: string, occurrence: number, name: string): number {
  const ids = sectionIdsOf(sections);
  const index = ids.flatMap((found, at) => (found === id ? [at] : []))[occurrence] ?? -1;
  return index >= 0 && String(sections[index].name ?? "").trim() === name.trim() ? index : -1;
}
