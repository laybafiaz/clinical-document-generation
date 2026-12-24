import { parseSkill, sectionHash } from "@/lib/skill";
import { putDoc, putSkill, store, unitsForDoc, upsertUnit } from "@/lib/store";
import type { DocumentMeta, Skill, SkillSection, Unit } from "@/lib/types";
import type { SkillRecord } from "@/shared/api/skills";
import type { DocumentRecord } from "./store";
import { getDeps } from "../deps";
import { HttpError } from "../errors";

export const UNITS_UNAVAILABLE = "units_unavailable";

// A bundled source the mock drafter can quote. Skill Studio sections name
// their subject in prose; they do not carry the canvas source ids.
const DRAFT_SOURCE = "protocol";

function slug(value: string, index: number): string {
  const base = value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return base || `section-${index + 1}`;
}

function withSource(section: Omit<SkillSection, "contentHash">): SkillSection {
  const sources = section.sources.length ? section.sources : [DRAFT_SOURCE];
  const partial = { ...section, sources };
  return { ...partial, contentHash: sectionHash(partial) };
}

// The document canvas generates one unit per section. A published Skill Studio
// skill arrives as markdown or as name/content sections; both become that shape.
export function canvasSkillFromRecord(record: SkillRecord): Skill {
  const markdown = record.skill_markdown.trim();
  if (markdown) {
    try {
      const parsed = parseSkill(markdown);
      if (parsed.sections.length) {
        return {
          ...parsed,
          id: record.id,
          version: record.version || parsed.version,
          title: record.name || parsed.title,
          sections: parsed.sections.map((section) => withSource(section)),
          status: record.status === "published" ? "published" : "draft",
          owner: record.owner,
        };
      }
    } catch {
      // Fall through to the stored section list.
    }
  }

  const raw = record.sections.length
    ? record.sections
    : [{ name: record.name || "Document", content: record.instructions || record.description || record.name }];
  const used = new Set<string>();
  const sections = raw.map((section, index) => {
    let id = slug(section.name, index);
    while (used.has(id)) id = `${id}-${index + 1}`;
    used.add(id);
    const expectation = section.content.trim() || section.name.trim() || id;
    return withSource({
      id,
      heading: section.name.trim() || `Section ${index + 1}`,
      expectation,
      sources: [],
    });
  });

  return {
    id: record.id,
    version: record.version || "1",
    title: record.name || "Untitled skill",
    sections,
    raw: markdown,
    status: record.status === "published" ? "published" : "draft",
    owner: record.owner,
  };
}

// A failed read is refused rather than taken as "nothing saved": rebuilding then would show every section as
// pending and keep that blank copy until the next restart. Nothing is rebuilt, so the next request reads again.
async function savedUnits(documentId: string): Promise<Unit[]> {
  try {
    return await getDeps().units.current(documentId);
  } catch (err) {
    console.error(JSON.stringify({ at: "documents.units.read", documentId, error: err instanceof Error ? err.message : String(err) }));
    throw new HttpError(503, UNITS_UNAVAILABLE, "The document's sections could not be read. Try again.");
  }
}

// A document saved for Home has no canvas copy after a restart. Rebuild that
// copy from the skill so the page can open it, with each section's last saved
// version; `persisted` is that document's saved units when the caller already
// read them. Returns null when the skill is gone; throws an HttpError (503,
// units_unavailable) and rebuilds nothing when the saved units cannot be read.
export async function ensureCanvasDocument(saved: DocumentRecord, persisted?: readonly Unit[]): Promise<DocumentMeta | null> {
  const existing = store.docs.get(saved.id);
  if (existing) return existing;
  // `saved` may have been read before a delete that has since landed: never put a deleted document back.
  if (store.deleted.has(saved.id)) return null;

  let skill = saved.skill_id ? store.skills.get(saved.skill_id) : undefined;
  if (!skill && saved.skill_id) {
    const record = await getDeps().skills.get(saved.skill_id);
    if (!record) return null;
    skill = canvasSkillFromRecord(record);
    putSkill(skill);
  }
  if (!skill) return null;
  const ready = skill;

  const units = unitsForDoc(saved.id).length === 0 ? (persisted ?? (await savedUnits(saved.id))) : null;
  // Another request may have rebuilt it while this one read, or deleted it. These checks and putDoc below run
  // in one synchronous step, so a delete cannot land between them.
  const rebuilt = store.docs.get(saved.id);
  if (rebuilt) return rebuilt;
  if (store.deleted.has(saved.id)) return null;

  const doc: DocumentMeta = {
    id: saved.id,
    title: saved.title,
    skillId: skill.id,
    skillRev: saved.skill_version || ready.version,
    sourceIds: saved.source_ids,
    modelId: "gemini-3.1-flash-lite",
    createdAt: saved.audit[0]?.at_iso || new Date().toISOString(),
    owner: saved.owner,
    ...(saved.instructions ? { instructions: saved.instructions } : {}),
  };
  putDoc(doc);
  if (units && unitsForDoc(saved.id).length === 0) {
    const now = new Date().toISOString();
    const kept = new Map(units.filter((unit) => unit.docId === saved.id).map((unit) => [unit.sectionId, unit]));
    for (const section of ready.sections) {
      upsertUnit(
        kept.get(section.id) ?? {
          id: `${saved.id}:${section.id}`,
          docId: saved.id,
          sectionId: section.id,
          heading: section.heading,
          contentMd: "",
          citations: [],
          confidence: 0,
          status: "PENDING",
          modelId: doc.modelId,
          skillRev: ready.version,
          version: 0,
          updatedAt: now,
        },
      );
    }
  }
  return doc;
}
