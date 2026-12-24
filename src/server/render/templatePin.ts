// The Word template a published version renders its real documents with (B10).
//
// DECIDED: a version row does not keep its files' bytes. skill_versions.skill_files names each file by its storage
// path, skills/<id>/documents/<name> (skills/store.ts append), and that path is shared by every version: replacing
// a file under the same name overwrites the bytes, and removing it deletes them (skills/files.ts addFile and
// removeFile). So when a version is published, its template's bytes are copied under the version's own prefix,
// skills/<id>/versions/<version>/template.docx, and the record keeps the pin (SkillRecord.template_pins, by version
// label) with the file id and the bytes' SHA-256. A real document of that version renders with the copy, checked
// against the hash, whatever the draft does to its files afterwards.
//
// The template pinned is the one a test document's export uses (lib/intake.ts mappedTemplate): the most recent
// creator file of kind "template" that is a Word file and can be read as one. A skill with no such template pins
// none, and its real documents use the house style (lib/render/documentDocx.ts).
import { createHash } from "node:crypto";
import type { ObjectStore } from "../data/gcs";
import { mappedTemplate } from "../../lib/intake";
import type { SkillRecord, TemplatePin } from "../../shared/api/skills";
import { creatorFiles, fileBytes, skillPrefix } from "../skills/workspace";
import { anchorMetadata, sectionGuidance } from "./templateMapping";
import { mapTemplateParts, templateParts, type TemplateMap } from "./templateMap";

const DOCX = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

export const sha256 = (data: Uint8Array): string => createHash("sha256").update(data).digest("hex");

// Where a version's copy of its template is kept. A version label is digits and dots ("1.0"); anything else in one
// is replaced, so it is always one path segment.
export const templatePinPath = (skillId: string, version: string): string =>
  `${skillPrefix(skillId)}versions/${version.replace(/[^0-9A-Za-z._-]/g, "_").replace(/^\.+$/, "_")}/template.docx`;

// Each section's heading in this template, by section id, as the version is published: the mapping recorded
// whether the colleague confirmed it or it matched the headings one to one (index null for a section outside the
// template).
function pinnedAnchors(map: TemplateMap, skill: SkillRecord, fileId: string): TemplatePin["anchors"] {
  const anchors: TemplatePin["anchors"] = {};
  for (const [id, anchor] of anchorMetadata(map, skill, fileId)) anchors[id] = { index: anchor.index, key: anchor.key };
  return anchors;
}

// The pins with this version's template recorded: called with the record being published (its version already the
// new one). The template's bytes are copied first; a version with no readable Word template has no pin, and any
// earlier pin under the same label is dropped. Earlier versions' pins are kept.
export async function pinTemplate(objects: ObjectStore, skill: SkillRecord, now: Date): Promise<SkillRecord["template_pins"]> {
  const pins = { ...(skill.template_pins ?? {}) };
  delete pins[skill.version];
  // A sub skill is never pinned with a template: it writes one section of an orchestration skill (DF-4).
  const file = skill.skill_type === "sub" ? undefined : mappedTemplate(creatorFiles(skill));
  const stored = file ? await fileBytes(objects, skill.id, file) : null;
  const data = stored ? new Uint8Array(stored) : null;
  const parts = data ? templateParts(data) : null;
  const map = parts ? mapTemplateParts(parts) : null;
  if (!file || !data || !map) return Object.keys(pins).length ? pins : undefined;
  const path = templatePinPath(skill.id, skill.version);
  await objects.writeBytes(path, data, DOCX);
  pins[skill.version] = {
    version: skill.version,
    file_id: file.id,
    sha256: sha256(data),
    size: data.byteLength,
    path,
    pinned_at: now.toISOString(),
    anchors: pinnedAnchors(map, skill, file.id),
    ...(skill.instruction_text ? { instruction_text: skill.instruction_text } : {}),
  };
  return pins;
}

// The pin a version was published with, if any.
export function templatePinOf(skill: Pick<SkillRecord, "template_pins">, version: string): TemplatePin | undefined {
  return skill.template_pins?.[version.trim()];
}

export type PinnedTemplate =
  | { status: "pinned"; pin: TemplatePin; parts: Record<string, Uint8Array>; map: TemplateMap }
  // The version was pinned, but its copy is missing, is not the bytes that were pinned, cannot be read as a Word
  // document, or the store failed to read it.
  | { status: "unavailable"; pin: TemplatePin; reason: "missing" | "changed" | "unreadable" | "read_failed" }
  | { status: "none" };

// The template a version's real documents render with: its pinned copy, checked against the pinned hash.
export async function pinnedTemplate(objects: ObjectStore, skill: Pick<SkillRecord, "template_pins">, version: string): Promise<PinnedTemplate> {
  const pin = templatePinOf(skill, version);
  if (!pin) return { status: "none" };
  let stored: Buffer | null;
  try {
    stored = await objects.readBytes(pin.path);
  } catch {
    return { status: "unavailable", pin, reason: "read_failed" };
  }
  if (!stored) return { status: "unavailable", pin, reason: "missing" };
  const data = new Uint8Array(stored);
  if (sha256(data) !== pin.sha256) return { status: "unavailable", pin, reason: "changed" };
  const parts = templateParts(data);
  const map = parts ? mapTemplateParts(parts) : null;
  if (!parts || !map) return { status: "unavailable", pin, reason: "unreadable" };
  return { status: "pinned", pin, parts, map };
}

// The guidance a real document's request adds to each section's expectation: from the template the published
// version was pinned to (a published record is not edited, so its sections hold the anchors they had then); empty when it has none or it cannot be used.
export async function publishedGuidance(objects: ObjectStore, skill: SkillRecord): Promise<Map<string, string>> {
  const pinned = await pinnedTemplate(objects, skill, skill.version);
  if (pinned.status !== "pinned") return new Map();
  return sectionGuidance(pinned.parts, pinned.map, skill, pinned.pin.file_id);
}
