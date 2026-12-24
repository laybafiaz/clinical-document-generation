import { handle, json } from "@/server/http";
import { feedbackView, incorporateFeedback } from "@/server/skills/feedback";
import { SkillFeedbackIncorporateRequest } from "@/shared/api/skills";

// Longer than the Builder turn's own 120 s, so its timeout is the one reported.
export const POST = handle({ auth: "required", body: SkillFeedbackIncorporateRequest, timeoutMs: 150_000 }, async ({ principal, params, body, deps }) =>
  json(feedbackView(await incorporateFeedback(deps, principal.user, params.skillId, body))),
);
