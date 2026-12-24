import { citationRowPassage } from "./table-row";
import type { ToolResponse } from "@/shared/knowledge/v2/types";
import type { knowledgeClient } from "./client";
import { KnowledgeError } from "./client";
export async function assertPrintedCitations(
  answer: ToolResponse<"answer">,
  docIds: readonly string[],
  client: Pick<typeof knowledgeClient, "call">,
  signal?: AbortSignal,
) {
  const groups = new Map<string, string[]>();
  for (const citation of answer.citations) {
    if (!docIds.includes(citation.doc_id)) throw new KnowledgeError(502, "Answer cited a source outside this scope.");
    groups.set(citation.doc_id, [...(groups.get(citation.doc_id) || []), citation.chunk_id]);
  }
  const entries = [...groups];
  for (let i = 0; i < entries.length; i += 4)
    await Promise.all(
      entries.slice(i, i + 4).map(async ([doc_id, ids]) => {
        const read = await client.call("read", { doc_id, chunk_ids: [...new Set(ids)] }, { signal });
        for (const citation of answer.citations.filter((c) => c.doc_id === doc_id)) {
          const chunk = read.chunks.find((c) => c.doc_id === doc_id && c.chunk_id === citation.chunk_id);
          if (!chunk || chunk.kind === "figure" || citation.page < chunk.page_start || citation.page > chunk.page_end)
            throw new KnowledgeError(502, "Answer citation does not identify printed evidence.");
          if (chunk.kind === "table" && chunk.html) citation.passage = citationRowPassage(chunk.html, citation.passage);
        }
      }),
    );
}
