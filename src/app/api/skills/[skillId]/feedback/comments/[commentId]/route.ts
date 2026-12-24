import { handle, json } from "@/server/http";
import { feedbackView, setFeedbackState } from "@/server/skills/feedback";
import { SkillFeedbackStateRequest } from "@/shared/api/skills";

export const POST = handle({ auth: "required", body: SkillFeedbackStateRequest }, async ({ principal, params, body, deps }) =>
  json(feedbackView(await setFeedbackState(deps, principal.user, params.skillId, params.commentId, body.feedback))),
);
