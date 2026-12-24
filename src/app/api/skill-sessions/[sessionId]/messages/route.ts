import { handle, json } from "@/server/http";
import { postSessionMessage, sessionMessages } from "@/server/skill-sessions/api";
import { SkillChatRequest } from "@/shared/api/chat";

export const GET = handle({ auth: "required" }, async ({ principal, params, deps }) => json(await sessionMessages(deps, principal.user, params.sessionId)));

// Logs request id, principal, skill id, model id, latency and live - never
// the message text, attachments or skill content (as the assistant route does).
// 290s, as the from-examples route: a message that asks for a skill from the attached files runs that build.
export const POST = handle({ auth: "required", body: SkillChatRequest, timeoutMs: 290_000 }, async ({ principal, params, body, deps, requestId }) => {
  const started = Date.now();
  const result = await postSessionMessage(deps, principal.user, params.sessionId, body);
  console.log(
    JSON.stringify({ at: new Date().toISOString(), requestId, principal: principal.user.email, skillId: result.skill_id, model: body.model, live: result.live, ms: Date.now() - started }),
  );
  return json(result);
});
