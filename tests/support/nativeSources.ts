import type { SearchClient } from "@/server/knowledge/v2/client";
import { synthetic } from "../knowledge/v2/synthetic";
const ids = ["demo-sample-handling", "demo-stability-protocol", "demo-assay-validation"];
export const nativeSources: SearchClient = {
  call: async (tool, input) => {
    if (tool === "documents") {
      const requested = (input as { doc_ids?: string[] }).doc_ids;
      return {
        documents: ids
          .filter((id) => !requested || requested.includes(id))
          .map((id) => ({ ...synthetic.documentsReply().documents[0], doc_id: id })),
      } as never;
    }
    const id =
      (input as { doc_id?: string; doc_ids?: string[] }).doc_id ??
      (input as { doc_ids?: string[] }).doc_ids?.[0] ??
      ids[0];
    if (tool === "search")
      return {
        ...synthetic.searchReply(),
        hits: synthetic.searchReply().hits.map((hit) => ({ ...hit, doc_id: id })),
      } as never;
    if (tool === "read")
      return {
        ...synthetic.readReply(),
        doc_id: id,
        chunks: synthetic.readReply().chunks.map((chunk) => ({ ...chunk, doc_id: id })),
      } as never;
    throw new Error("Unexpected source operation");
  },
  asset: async () => {
    throw new Error("Unexpected source asset");
  },
};
