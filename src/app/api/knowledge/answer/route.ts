import { handle, json } from "@/server/http";
import { requireKnowledgeAccess } from "@/server/knowledge/v2/access";
import { requestSchemas } from "@/shared/knowledge/v2/schemas";
export const POST = handle(
  { auth: "required", body: requestSchemas.answer.omit({ user: true }), timeoutMs: 120_000 },
  async ({ deps, principal, body, request }) => {
    requireKnowledgeAccess(principal.user, "answer");
    return json(
      await deps.searchV2.call("answer", { ...body, user: principal.user.email }, { signal: request.signal }),
    );
  },
);
