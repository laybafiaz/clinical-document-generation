import { handle, json } from "@/server/http";
import { requireKnowledgeAccess } from "@/server/knowledge/v2/access";
import { requestSchemas } from "@/shared/knowledge/v2/schemas";
export const POST = handle(
  { auth: "required", body: requestSchemas.version, timeoutMs: 40_000 },
  async ({ deps, principal, body, request }) => {
    requireKnowledgeAccess(principal.user, "version");
    return json(await deps.searchV2.call("version", body, { signal: request.signal }));
  },
);
