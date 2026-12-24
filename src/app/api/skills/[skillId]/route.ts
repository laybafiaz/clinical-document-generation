import { handle, json } from "@/server/http";
import { detailFor, getSkillDetail, updateSkill } from "@/server/skills/service";
import { SkillUpdateRequest } from "@/shared/api/skills";

export const GET = handle({ auth: "required" }, async ({ principal, params, deps }) => json(await getSkillDetail(deps, principal.user, params.skillId)));

// PUT and PATCH are both partial, as before.
const update = handle({ auth: "required", body: SkillUpdateRequest }, async ({ principal, params, body, deps }) =>
  json(await detailFor(deps, await updateSkill(deps, principal.user, params.skillId, body))),
);
export const PUT = update;
export const PATCH = update;
