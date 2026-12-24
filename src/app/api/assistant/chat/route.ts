import { handle, json } from "@/server/http";
import { assistantReply } from "@/server/assistant/chat";
import { AssistantChatRequest } from "@/shared/api/chat";

// Logs request id, principal, model id, latency and live - never the
// message, history, page context or reply.
export const POST = handle({ auth: "required", body: AssistantChatRequest, timeoutMs: 60_000 }, async ({ principal, body, deps, requestId }) => {
  const started = Date.now();
  const result = await assistantReply(deps, principal.user, body);
  console.log(
    JSON.stringify({ at: new Date().toISOString(), requestId, principal: principal.user.email, model: deps.config.assistantModel, live: result.live, ms: Date.now() - started }),
  );
  return json({ reply: result.reply });
});
