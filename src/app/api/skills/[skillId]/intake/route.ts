import { handle, json } from "@/server/http";
import { recordIntakeDecision } from "@/server/skills/service";
import { SkillIntakeDecisionRequest } from "@/shared/api/skills";

export const POST = handle({ auth: "required", body: SkillIntakeDecisionRequest }, async ({ principal, params, body, deps }) =>
  json(await recordIntakeDecision(deps, principal.user, params.skillId, body)),
);
