import { handle, json } from "@/server/http";
import { decide, detailFor, viewerOf } from "@/server/skills/service";
import { SkillDecisionRequest } from "@/shared/api/skills";

export const POST = handle({ auth: "required", body: SkillDecisionRequest }, async ({ principal, params, body, deps }) => json(await detailFor(deps, await decide(deps, principal.user, params.skillId, body.decision), viewerOf(principal.user))));
