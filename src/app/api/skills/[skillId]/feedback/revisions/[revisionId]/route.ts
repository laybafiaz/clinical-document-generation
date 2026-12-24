import { handle, json } from "@/server/http";
import { decideRevision, feedbackView } from "@/server/skills/feedback";
import { SkillFeedbackDecisionRequest } from "@/shared/api/skills";

export const POST = handle({ auth: "required", body: SkillFeedbackDecisionRequest }, async ({ principal, params, body, deps }) =>
  json(feedbackView(await decideRevision(deps, principal.user, params.skillId, params.revisionId, body.decision))),
);
