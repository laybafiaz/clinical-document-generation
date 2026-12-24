import type { BackendSkillSummary, LibrarySkill, SkillSection } from "@/lib/client/backend";

// The sub skill each section of an orchestration skill hands its writing to (DF-4). The choice is stored in
// the section's metadata under `sub_skill`, as server/skills/subSkills.ts reads it before a run.

export const SUB_SKILL_KEY = "sub_skill";

export interface SubSkillOption {
  id: string;
  name: string;
  // A draft is the creator's own: test runs use it, real documents only once it is published.
  draft: boolean;
}

/**
 * The sub skills a section can name: every published sub skill in the library, then the creator's own drafts.
 * Never the skill itself. Sorted by name.
 */
export function subSkillOptions(
  skillId: string,
  library: readonly Pick<LibrarySkill, "id" | "name" | "skill_type">[],
  own: readonly Pick<BackendSkillSummary, "id" | "name" | "status" | "skill_type">[],
): SubSkillOption[] {
  const options = new Map<string, SubSkillOption>();
  for (const entry of library) {
    if (entry.skill_type === "sub" && entry.id !== skillId) options.set(entry.id, { id: entry.id, name: entry.name, draft: false });
  }
  for (const entry of own) {
    if (entry.skill_type !== "sub" || entry.id === skillId || options.has(entry.id) || entry.status === "published") continue;
    options.set(entry.id, { id: entry.id, name: entry.name, draft: true });
  }
  return [...options.values()].sort((a, b) => a.name.localeCompare(b.name));
}

/** The sub skill a section names, or "" when the skill writes it itself. */
export function sectionSubSkill(section: Pick<SkillSection, "metadata">): string {
  const value = section.metadata?.[SUB_SKILL_KEY];
  return typeof value === "string" ? value.trim() : "";
}

/**
 * The skill's sections with the one at `index` handed to `subSkillId`, or back to the skill itself when it is "".
 * The other sections, and the section's other metadata, are sent back as they are.
 */
export function withSubSkill(sections: readonly SkillSection[], index: number, subSkillId: string): SkillSection[] {
  return sections.map((section, at) => {
    if (at !== index) return section;
    const metadata: Record<string, unknown> = { ...(section.metadata ?? {}) };
    if (subSkillId) metadata[SUB_SKILL_KEY] = subSkillId;
    else delete metadata[SUB_SKILL_KEY];
    const next: SkillSection = { ...section };
    delete next.metadata;
    if (Object.keys(metadata).length) next.metadata = metadata;
    return next;
  });
}

export interface SubSkillRow {
  // The section's place in the skill's section list, which a save sends back whole.
  index: number;
  heading: string;
  subSkillId: string;
}

/** The sections a picker lists: every section with a name or content, in the skill's order. */
export function subSkillRows(sections: readonly SkillSection[]): SubSkillRow[] {
  return sections.flatMap((section, index) => {
    const name = String(section.name ?? "").trim();
    if (!name && !String(section.content ?? "").trim()) return [];
    return [{ index, heading: name || `Section ${index + 1}`, subSkillId: sectionSubSkill(section) }];
  });
}

/** What a section's choice means for runs, or null when it needs no word. */
export function subSkillNotice(subSkillId: string, options: readonly SubSkillOption[], inPackage = false): string | null {
  if (!subSkillId) return null;
  const option = options.find((item) => item.id === subSkillId);
  if (inPackage) return `${option?.name ?? subSkillId} is in this skill's package: it has its own MVP test and review, and is published with this skill if not approved by then.`;
  if (!option) {
    return `${subSkillId} is not a sub skill you can use. Test runs will stop until you pick another; documents will write this section from its heading alone.`;
  }
  if (option.draft) return `${option.name} is your draft: test runs use it, documents only once it is published.`;
  return null;
}

/** The statuses in which a section can get a new sub skill in the skill's package (server/skills/subSkillPackage.ts). */
export function canCreatePackageSubSkill(status: string): boolean {
  return ["draft", "rejected", "mvp-review", "mvp-complete"].includes(status);
}

/** The type toggle is the owner's while the skill is a draft; after that the type stays as it was sent. */
export function skillTypeEditable(skill: { status: string }, isOwner: boolean): boolean {
  return isOwner && (skill.status === "draft" || skill.status === "rejected");
}

/** Whether any section of the skill hands its writing to a sub skill. */
export function hasSubSkillLinks(sections: readonly SkillSection[]): boolean {
  return sections.some((section) => Boolean(sectionSubSkill(section)));
}

/**
 * The section a skill.md heading ("## 3. Efficacy {#efficacy}") stands for, by its place in the skill's section list:
 * by name, else by its number among the sections skill.md renders. -1 when none matches.
 */
export function sectionForHeading(sections: readonly SkillSection[], title: string, number: number): number {
  const wanted = title.trim().toLowerCase();
  const byName = sections.findIndex((section) => String(section.name ?? "").trim().toLowerCase() === wanted);
  if (byName >= 0) return byName;
  return subSkillRows(sections)[number - 1]?.index ?? -1;
}

const HEADING = /^##\s+(\d+)\.\s+(.+?)(?:\s+\{#[^}]+\})?\s*$/;

/** A skill.md line's section heading, or null when the line is not one. */
export function sectionHeading(line: string): { number: number; title: string } | null {
  const found = HEADING.exec(line);
  return found ? { number: Number(found[1]), title: found[2] } : null;
}

const STATUS_WORDS: Record<string, string> = {
  draft: "Draft", rejected: "Draft", "mvp-review": "In MVP test", "mvp-complete": "MVP test complete",
  "needs-review": "With the Business Administrator", published: "Published", archived: "Withdrawn", missing: "Not found",
};

/** How a package entry reads: where the sub skill comes from, its status, and its version once published. */
export function packageEntryLabel(entry: { in_package: boolean; status: string; version: string }): string {
  const status = STATUS_WORDS[entry.status] ?? entry.status;
  const version = entry.status === "published" && entry.version ? ` ${entry.version}` : "";
  return `${entry.in_package ? "In this skill's package" : "Library sub skill"} · ${status}${version}`;
}

/** The owner of an orchestration skill with sections gets a sub skill menu on each section. */
export function showsSectionMenus(skill: { skill_type?: string; status: string; sections: readonly SkillSection[] }, isOwner: boolean): boolean {
  return isOwner && (skill.skill_type ?? "orchestration") !== "sub" && canCreatePackageSubSkill(skill.status) && subSkillRows(skill.sections).length > 0;
}

/** An approved skill is changed only through Start new version, so its picker is read-only. */
export function subSkillsLocked(status: string): boolean {
  return status === "published";
}
