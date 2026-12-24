// How a skill's sections meet its Word template: which heading each section is written under, the sections and
// headings that match nothing (listed in the intake's outline item before a run), the confirmed anchors a section
// keeps (section.metadata.template_anchor), and the template's guidance under each heading, which a request adds
// to that section's expectation (agents/request.ts).
//
// The sections are the skill's as skill.md renders them: empty ones skipped, the rest numbered from 1, each with the
// id its anchor gives it (skills/workspace.ts sectionAnchor), the id a unit and a request use.
import { createHash } from "node:crypto";
import type { ObjectStore } from "../data/gcs";
import type { SkillFile, SkillRecord, TemplateAnchorMetadata } from "../../shared/api/skills";
import { fileBytes, sectionAnchor } from "../skills/workspace";
import { anchorInstructions, anchorLabel, matchSections, type SectionAnchor, type TemplateSection } from "./templateDocx";
import { normalHeading, templateMapFor, templateParts, type TemplateMap } from "./templateMap";

const DOCUMENT = "word/document.xml";
const decoder = new TextDecoder("utf-8");

export interface OutlineSection {
  id: string;
  // Its place in skill.sections.
  position: number;
  heading: string;
  metadata: Record<string, unknown> | null;
}

// The skill's sections as skill.md renders them, with their ids (two sections with the same heading share one).
export function outlineSections(skill: Pick<SkillRecord, "sections">): OutlineSection[] {
  const out: OutlineSection[] = [];
  skill.sections.forEach((section, position) => {
    const heading = String(section.name ?? "").trim();
    const metadata = section.metadata && Object.keys(section.metadata).length ? section.metadata : null;
    if (!heading && !String(section.content ?? "").trim() && !metadata) return;
    const id = sectionAnchor(out.length + 1, heading);
    out.push({ id, position, heading, metadata });
  });
  return out;
}

// A section's confirmed anchor in this template file, from its metadata; undefined when it was confirmed for another
// file, or never.
export function confirmedAnchor(metadata: Record<string, unknown> | null | undefined, fileId: string): SectionAnchor | undefined {
  const anchor = metadata?.template_anchor as Partial<TemplateAnchorMetadata> | undefined;
  if (!anchor || anchor.file_id !== fileId || typeof anchor.key !== "string") return undefined;
  const index = typeof anchor.index === "number" && Number.isInteger(anchor.index) && anchor.index >= 0 ? anchor.index : null;
  return { index, key: anchor.key };
}

// The skill's sections as the renderer matches them (no content), with their confirmed anchors in this file. The
// first of two sections with the same id stands for both, as skill.md's metadata does (sectionMetadataByAnchor).
function matchable(skill: Pick<SkillRecord, "sections">, fileId: string): TemplateSection[] {
  const sections = outlineSections(skill).filter((section, index, all) => all.findIndex((other) => other.id === section.id) === index);
  return sections.map((section) => {
    const anchor = confirmedAnchor(section.metadata, fileId);
    return { sectionId: section.id, heading: section.heading, status: "FILLED_CITED", contentMd: "", note: "", ...(anchor ? { anchor } : {}) };
  });
}

export interface SectionMapping {
  // Each section's heading index, or null for a section the template has no heading for.
  byId: Map<string, number | null>;
  sections: number;
  unmappedSections: string[];
  // With their numbers, as the template shows them.
  unmappedHeadings: string[];
  // Sections placed by their heading alone where two of the template's headings read the same.
  ambiguousSections: string[];
}

// The sections without a confirmed anchor whose heading matches more than one heading of the template.
function ambiguous(map: TemplateMap, sections: readonly TemplateSection[]): string[] {
  return sections
    .filter((section) => !section.anchor)
    .filter((section) => {
      const keys = new Set([normalHeading(section.heading), normalHeading(section.sectionId)].filter(Boolean));
      return map.anchors.filter((anchor) => keys.has(anchor.key)).length > 1;
    })
    .map((section) => section.heading || section.sectionId);
}

// Where each of the skill's sections goes in the template, as the Word export places it (templateDocx.ts
// matchSections): by its confirmed anchor while that holds, else by its heading.
export function mapSections(map: TemplateMap, skill: Pick<SkillRecord, "sections">, fileId: string): SectionMapping {
  const sections = matchable(skill, fileId);
  const { byAnchor, unmatched } = matchSections(map.anchors, sections);
  const byId = new Map<string, number | null>(sections.map((section) => [section.sectionId, null]));
  for (const [index, section] of byAnchor) byId.set(section.sectionId, index);
  return {
    byId,
    sections: sections.length,
    unmappedSections: unmatched.map((section) => section.heading || section.sectionId),
    unmappedHeadings: map.anchors.filter((_anchor, index) => !byAnchor.has(index)).map(anchorLabel),
    ambiguousSections: ambiguous(map, sections),
  };
}

// The anchor each section keeps once the colleague confirms the mapping: its heading, or index null for a section
// left outside the template (it is then written under "Sections not in the template").
export function anchorMetadata(map: TemplateMap, skill: Pick<SkillRecord, "sections">, fileId: string): Map<string, TemplateAnchorMetadata> {
  const out = new Map<string, TemplateAnchorMetadata>();
  for (const [id, index] of mapSections(map, skill, fileId).byId) {
    const anchor = index === null ? undefined : map.anchors[index];
    out.set(id, { file_id: fileId, index: anchor ? index : null, heading: anchor ? anchorLabel(anchor) : "", key: anchor?.key ?? "" });
  }
  return out;
}

// The template's guidance under each section's heading, by section id: its instruction paragraphs, one per line.
// A section with no heading, or a heading with no guidance, has none.
export function sectionGuidance(parts: Readonly<Record<string, Uint8Array>>, map: TemplateMap, skill: Pick<SkillRecord, "sections">, fileId: string): Map<string, string> {
  const raw = parts[DOCUMENT];
  const xml = raw ? decoder.decode(raw) : "";
  const out = new Map<string, string>();
  for (const [id, index] of mapSections(map, skill, fileId).byId) {
    const anchor = index === null ? undefined : map.anchors[index];
    const texts = anchor ? anchorInstructions(xml, map, anchor) : [];
    if (texts.length) out.set(id, texts.join("\n"));
  }
  return out;
}

export interface LoadedTemplate {
  file: SkillFile;
  data: Uint8Array;
  parts: Record<string, Uint8Array>;
  map: TemplateMap;
}

// A stored Word template of the skill, read and mapped (the map cached beside the file, templateMap.ts). Null when
// it cannot be read or is not a Word document with a body.
export async function loadTemplate(objects: ObjectStore, skillId: string, file: SkillFile): Promise<LoadedTemplate | null> {
  const stored = await fileBytes(objects, skillId, file);
  if (!stored) return null;
  const data = new Uint8Array(stored);
  const parts = templateParts(data);
  const map = parts ? await templateMapFor(objects, skillId, file, parts, data) : null;
  return parts && map ? { file, data, parts, map } : null;
}

// The guidance a test run's request adds to each section's expectation: from the template the run follows
// (skills/runTemplates.ts chosenTemplate), when it is a Word file that can be read; empty otherwise.
export async function runGuidance(objects: ObjectStore, skill: SkillRecord, template: SkillFile | undefined): Promise<Map<string, string>> {
  if (!template || !/\.docx$/i.test(template.name)) return new Map();
  const loaded = await loadTemplate(objects, skill.id, template);
  return loaded ? sectionGuidance(loaded.parts, loaded.map, skill, template.id) : new Map();
}

// --- the map in memory ----------------------------------------------------------------------------------------

// DECIDED: a template's map is also kept in this process's memory, by skill, file id and size, with the bytes'
// SHA-256 it was read from. A file id is new on every upload and replacement (skills/files.ts), so an entry is never
// stale for its key; a skill's detail read and the intake state then read no bytes once the map is here. Bounded,
// the oldest entry dropped first.
const MEMORY_LIMIT = 256;
const memory = new Map<string, { sha256: string; map: TemplateMap }>();
const memoryKey = (skillId: string, file: Pick<SkillFile, "id" | "size">) => `${skillId} ${file.id} ${Number(file.size) || 0}`;

function remember(skillId: string, loaded: LoadedTemplate): void {
  const key = memoryKey(skillId, loaded.file);
  memory.delete(key);
  memory.set(key, { sha256: createHash("sha256").update(loaded.data).digest("hex"), map: loaded.map });
  while (memory.size > MEMORY_LIMIT) memory.delete(memory.keys().next().value!);
}

// The map of a template already read in this process, or undefined. No I/O.
export function rememberedMap(skillId: string, file: Pick<SkillFile, "id" | "size">): TemplateMap | undefined {
  return memory.get(memoryKey(skillId, file))?.map;
}

// The map of a stored template: from memory when this process read it, otherwise read (loadTemplate) and kept.
export async function templateMapOf(objects: ObjectStore, skillId: string, file: SkillFile): Promise<TemplateMap | null> {
  const known = rememberedMap(skillId, file);
  if (known) return known;
  const loaded = await loadTemplate(objects, skillId, file);
  if (loaded) remember(skillId, loaded);
  return loaded?.map ?? null;
}

// Forget every map kept for this skill: a restore brings back an earlier version's file ids over newer bytes, and a
// replace or a remove changes what a name holds.
export function forgetSkillTemplateMaps(skillId: string): void {
  for (const key of [...memory.keys()]) if (key.startsWith(`${skillId} `)) memory.delete(key);
}

// For tests: forget every map kept in memory.
export function forgetTemplateMaps(): void {
  memory.clear();
}
