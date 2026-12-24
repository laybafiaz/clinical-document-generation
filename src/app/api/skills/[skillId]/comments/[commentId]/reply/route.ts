import { handle, json } from "@/server/http";
import { detailFor, replyToSkillComment } from "@/server/skills/service";
import { SkillCommentReplyRequest } from "@/shared/api/skills";

export const POST = handle({ auth: "required", body: SkillCommentReplyRequest }, async ({ principal, params, body, deps }) =>
  json(await detailFor(deps, await replyToSkillComment(deps, principal.user, params.skillId, params.commentId, body.body, body.status))),
);
