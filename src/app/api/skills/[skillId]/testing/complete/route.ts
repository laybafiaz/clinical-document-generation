import { handle, json } from "@/server/http";
import { completeSkillTest, detailFor, viewerOf } from "@/server/skills/service";
import { SkillTestCompleteRequest } from "@/shared/api/skills";

export const POST = handle({ auth: "required", body: SkillTestCompleteRequest }, async ({ principal, params, body, deps }) =>
  json(await detailFor(deps, await completeSkillTest(deps, principal.user, params.skillId, body.verdict), viewerOf(principal.user))),
);
