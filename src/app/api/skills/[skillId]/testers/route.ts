import { handle, json } from "@/server/http";
import { assignSkillTesters, detailFor } from "@/server/skills/service";
import { SkillTestersRequest } from "@/shared/api/skills";

export const POST = handle({ auth: "required", body: SkillTestersRequest }, async ({ principal, params, body, deps }) => json(await detailFor(deps, await assignSkillTesters(deps, principal.user, params.skillId, body.emails))));
