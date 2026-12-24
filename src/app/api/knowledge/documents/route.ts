import { HttpError } from "@/server/errors";
import { handle, json } from "@/server/http";
import { requireKnowledgeAccess } from "@/server/knowledge/v2/access";
import { requestSchemas } from "@/shared/knowledge/v2/schemas";
export const POST = handle(
  { auth: "required", body: requestSchemas.documents, timeoutMs: 40_000 },
  async ({ deps, principal, body, request }) => {
    requireKnowledgeAccess(principal.user, "documents");
    // No search service (the offline demo): said by code, so the source picker can explain instead of failing.
    if (!deps.config.toolService) throw new HttpError(503, "search_not_configured", "No search service is configured.");
    return json(await deps.searchV2.call("documents", body, { signal: request.signal }));
  },
);
