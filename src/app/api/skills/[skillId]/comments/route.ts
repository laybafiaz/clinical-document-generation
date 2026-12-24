import { handle, json } from "@/server/http";
import { commentOnSkill, detailFor, viewerOf } from "@/server/skills/service";
import { SkillCommentRequest } from "@/shared/api/skills";

export const POST = handle({ auth: "required", body: SkillCommentRequest }, async ({ principal, params, body, deps }) =>
  json(await detailFor(deps, await commentOnSkill(deps, principal.user, params.skillId, body), viewerOf(principal.user))),
);
