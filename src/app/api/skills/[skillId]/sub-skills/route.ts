import { handle, json } from "@/server/http";
import { createSectionSubSkill, detailFor, viewerOf } from "@/server/skills/service";
import { SectionSubSkillRequest } from "@/shared/api/skills";

// A new sub skill for one section of an orchestration skill, in its package: the section's details move to it.
export const POST = handle({ auth: "required", body: SectionSubSkillRequest }, async ({ principal, params, body, deps }) => {
  const { skill, sub, sessionId } = await createSectionSubSkill(deps, principal.user, params.skillId, body.section_index);
  return json({ skill: await detailFor(deps, skill, viewerOf(principal.user)), sub_skill_id: sub.id, session_id: sessionId }, { status: 201 });
});
