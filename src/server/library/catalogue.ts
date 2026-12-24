import { canPage } from "../auth/rbac";
import type { Deps } from "../deps";
import { HttpError } from "../errors";
import type { User } from "../users/store";
import type { LibraryEntry, SkillRecord } from "../../shared/api/skills";

export function libraryEntry(skill: SkillRecord): LibraryEntry {
  return {
    id: skill.id, name: skill.name, description: skill.description, document_type: skill.document_type || skill.kind, skill_type: skill.skill_type,
    department: skill.department, version: skill.version, owner: skill.owner, approved_by: skill.approved_by, section_count: skill.sections.length,
  };
}

// Published skills, optionally filtered, ordered by name: a catalogue people
// look things up in, not a feed ordered by when somebody approved each entry.
export function libraryEntries(records: readonly SkillRecord[], q: string): LibraryEntry[] {
  const needle = q.trim().toLowerCase();
  return records
    .filter((skill) => skill.status === "published")
    .filter((skill) => !needle || `${skill.name} ${skill.description} ${skill.document_type}`.toLowerCase().includes(needle))
    .sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()))
    .map(libraryEntry);
}

function requireBrowser(user: User): void {
  if (!canPage(user.persona, "skill")) throw new HttpError(403, "forbidden", "Not allowed to browse the skills library.");
}

export async function listLibrary(deps: Deps, user: User, q: string): Promise<LibraryEntry[]> {
  requireBrowser(user);
  return libraryEntries(await deps.skills.list(), q);
}

export async function libraryEntryFor(deps: Deps, user: User, skillId: string): Promise<LibraryEntry> {
  requireBrowser(user);
  const skill = await deps.skills.get(skillId);
  if (!skill || skill.status !== "published") throw new HttpError(404, "not_in_library", "No published skill with that id.");
  return libraryEntry(skill);
}
