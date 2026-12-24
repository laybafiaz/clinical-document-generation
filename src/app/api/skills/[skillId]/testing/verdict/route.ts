import { handle, json } from "@/server/http";
import { detailFor, recordSkillVerdict, viewerOf } from "@/server/skills/service";
import { SkillVerdictRequest } from "@/shared/api/skills";

export const POST = handle({ auth: "required", body: SkillVerdictRequest }, async ({ principal, params, body, deps }) =>
  json(await detailFor(deps, await recordSkillVerdict(deps, principal.user, params.skillId, body.verdict), viewerOf(principal.user))),
);
