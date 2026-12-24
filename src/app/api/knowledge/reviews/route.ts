import { handle, json } from "@/server/http";
import { requireKnowledgeAccess } from "@/server/knowledge/v2/access";
import { requestSchemas } from "@/shared/knowledge/v2/schemas";
export const POST = handle(
  { auth: "required", body: requestSchemas.reviews, timeoutMs: 40_000 },
  async ({ deps, principal, body, request }) => {
    requireKnowledgeAccess(principal.user, "reviews");
    return json(await deps.searchV2.call("reviews", body, { signal: request.signal }));
  },
);
