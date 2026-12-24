import { handle, json } from "@/server/http";
import { requireKnowledgeAccess } from "@/server/knowledge/v2/access";
import { sourceTitle } from "@/shared/knowledge/v2/model";
export const GET = handle({ auth: "required" }, async ({ deps, principal }) => {
  requireKnowledgeAccess(principal.user);
  const reply = await deps.searchV2.call("documents", {});
  return json({
    assets: reply.documents
      .filter((doc) => doc.status === "loaded")
      .map((doc) => ({
        id: doc.doc_id,
        title: sourceTitle(doc),
        shortTitle: sourceTitle(doc),
        kind: "evidence",
        org: "",
        date: "",
        pages: doc.page_count,
        tags: [doc.document_type, doc.collection].filter(Boolean),
        description: "",
      })),
  });
});
