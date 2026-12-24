import { handle, json } from "@/server/http";
import { detailFor, setSkillCommentStatus } from "@/server/skills/service";
import { SkillCommentStatusRequest } from "@/shared/api/skills";

export const POST = handle({ auth: "required", body: SkillCommentStatusRequest }, async ({ principal, params, body, deps }) =>
  json(await detailFor(deps, await setSkillCommentStatus(deps, principal.user, params.skillId, params.commentId, body.status))),
);
