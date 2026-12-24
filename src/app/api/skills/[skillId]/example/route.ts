import { handle, json } from "@/server/http";
import { requireOwner } from "@/server/skills/access";
import { skillExample } from "@/server/skills/sectionSources";
import { loadSkill, viewerOf } from "@/server/skills/service";

// The skill's output example read as sections, for the compare view. The owner's: the example is the creator's file.
export const GET = handle({ auth: "required" }, async ({ principal, params, deps }) => {
  const skill = await loadSkill(deps, params.skillId);
  requireOwner(skill, viewerOf(principal.user));
  return json(await skillExample(deps, skill));
});
