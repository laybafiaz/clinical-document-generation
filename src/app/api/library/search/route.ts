import { z } from "zod";
import { handle, json } from "@/server/http";
import { requireKnowledgeAccess } from "@/server/knowledge/v2/access";
import { documentEvidence, MAX_SEARCHED_SOURCES } from "@/server/documents/evidence";
const Body = z
  .object({
    query: z.string().trim().min(1).max(2000),
    assetIds: z.array(z.string().min(1)).max(20).optional(),
    k: z.number().int().min(1).max(20).optional(),
  })
  .strict();
export const POST = handle({ auth: "required", body: Body }, async ({ deps, principal, body }) => {
  requireKnowledgeAccess(principal.user);
  if (body.assetIds?.length === 0) return json({ query: body.query, evidence: [] });
  // Without chosen sources, the catalog's first loaded documents, as many as one evidence search takes.
  const ids =
    body.assetIds ??
    (await deps.searchV2.call("documents", {})).documents
      .filter((doc) => doc.status === "loaded")
      .map((doc) => doc.doc_id)
      .slice(0, MAX_SEARCHED_SOURCES);
  const evidence = await documentEvidence(deps, false, ids, body.query);
  return json({ query: body.query, evidence: evidence.slice(0, body.k ?? 5) });
});
