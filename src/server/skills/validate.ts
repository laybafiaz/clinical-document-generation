import { HttpError } from "../errors";
import type { SkillRecord } from "../../shared/api/skills";

// Source of truth for skill definition checks. The duplicate rule is exact
// name, case-insensitive; similar names are a warning elsewhere.
const UNTITLED_SKILL = "untitled skill";
const UNTITLED = new Set([UNTITLED_SKILL, "untitled-skill"]);
const SUB = new Set(["sub", "sub skill", "section"]);
const ORCH = new Set(["orchestration", "orchestrator", "orchestration skill"]);

export function isUntitled(name: string): boolean {
  const cleaned = name.trim().toLowerCase();
  return !cleaned || UNTITLED.has(cleaned) || cleaned.startsWith(UNTITLED_SKILL);
}

export function missingRequired(skill: { name: string; description: string; instructions: string }): string[] {
  const missing: string[] = [];
  if (isUntitled(skill.name)) missing.push("name");
  if (!skill.description.trim()) missing.push("description");
  if (!skill.instructions.trim()) missing.push("instructions");
  return missing;
}

const invalidType = () => new HttpError(422, "invalid_skill_type", "Skill type must be orchestration or sub.", [{ path: "skill_type", message: "Skill type must be orchestration or sub." }]);

export function parseSkillType(skillType: string, kind = ""): { skillType: string; kind: string } {
  const label = (skillType || kind).trim().toLowerCase();
  if (!label) return { skillType: "orchestration", kind: "Orchestrator" };
  if (SUB.has(label)) return { skillType: "sub", kind: "Section" };
  if (ORCH.has(label)) return { skillType: "orchestration", kind: "Orchestrator" };
  throw invalidType();
}

export function requireSkillName(name: string): string {
  const cleaned = name.trim();
  if (!cleaned) throw new HttpError(422, "invalid_name", "Name is required.", [{ path: "name", message: "Name is required." }]);
  if (cleaned.length > 120) throw new HttpError(422, "invalid_name", "Name must be 120 characters or fewer.", [{ path: "name", message: "Name must be 120 characters or fewer." }]);
  return cleaned;
}

export function nameTaken(records: readonly SkillRecord[], name: string, excludeId = ""): SkillRecord | undefined {
  const needle = name.trim().toLowerCase();
  return records.find((skill) => skill.id !== excludeId && skill.name.trim().toLowerCase() === needle);
}

export function requireUniqueName(records: readonly SkillRecord[], name: string, excludeId = ""): void {
  const existing = nameTaken(records, name, excludeId);
  if (!existing) return;
  const message = `A skill named ${existing.name} already exists.`;
  throw new HttpError(409, "duplicate_name", message, [{ path: "name", message, existing_id: existing.id, existing_name: existing.name }]);
}

export interface DefinitionProbe {
  id: string;
  name: string;
  description: string;
  skill_type: string;
}

export function requireCompleteDefinition(records: readonly SkillRecord[], probe: DefinitionProbe, action = "saving"): void {
  const name = requireSkillName(probe.name);
  const missing: string[] = [];
  const lower = name.toLowerCase();
  if (UNTITLED.has(lower) || lower.startsWith(UNTITLED_SKILL)) missing.push("name");
  if (!probe.description.trim()) missing.push("description");
  if (probe.skill_type !== "sub" && probe.skill_type !== "orchestration") throw invalidType();
  if (missing.length) {
    const labels: Record<string, string> = { name: "a name", description: "a purpose" };
    const message = `Add ${missing.map((item) => labels[item]).join(" and ")} before ${action}.`;
    throw new HttpError(422, "incomplete", message, [{ path: missing[0], message, missing_fields: missing }]);
  }
  requireUniqueName(records, name, probe.id);
}
