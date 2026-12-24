import type { Evidence } from "../../lib/types";
import type { Deps } from "../deps";
import { HttpError } from "../errors";
import { documentSources } from "./agentGeneration";
import { sourceTitle } from "@/shared/knowledge/v2/model";
export const EVIDENCE_LIMIT = 5;
export const MAX_SEARCHED_SOURCES = 20;
const EXCERPT_CHARS = 700;
export const NO_LIBRARY_SOURCES_TO_SEARCH =
  "This document has no readable Sources chosen, so there is nothing to search.";
export const TOO_MANY_SOURCES_TO_SEARCH = `Choose at most ${MAX_SEARCHED_SOURCES} Sources for evidence search.`;
export async function documentEvidence(
  deps: Pick<Deps, "searchV2">,
  review: boolean,
  sourceIds: readonly string[],
  query: string,
): Promise<Evidence[]> {
  void review;
  const { docIds } = documentSources(sourceIds);
  if (!docIds.length) throw new HttpError(422, "no_library_sources", NO_LIBRARY_SOURCES_TO_SEARCH);
  if (docIds.length > MAX_SEARCHED_SOURCES) throw new HttpError(422, "too_many_sources", TOO_MANY_SOURCES_TO_SEARCH);
  const catalog = await deps.searchV2.call("documents", { doc_ids: docIds });
  const documents = catalog.documents.filter((doc) => docIds.includes(doc.doc_id) && doc.status === "loaded");
  if (!documents.length) throw new HttpError(422, "no_library_sources", NO_LIBRARY_SOURCES_TO_SEARCH);
  const scope = documents.map((doc) => doc.doc_id);
  const reply = await deps.searchV2.call("search", { query, doc_ids: scope, k: 20, kinds: ["section", "table"] });
  const hits = reply.hits
    .filter((hit) => scope.includes(hit.doc_id) && hit.kind !== "figure")
    .sort((a, b) => (b.score ?? 0) - (a.score ?? 0))
    .slice(0, EVIDENCE_LIMIT);
  return Promise.all(
    hits.map(async (hit) => {
      const read = await deps.searchV2.call("read", { doc_id: hit.doc_id, chunk_ids: [hit.chunk_id] });
      const chunk = read.chunks.find(
        (chunk) => chunk.doc_id === hit.doc_id && chunk.chunk_id === hit.chunk_id && chunk.kind !== "figure",
      );
      if (!chunk) throw new HttpError(502, "invalid_response", "Source passage was not returned.");
      const text = chunk.text.trim(),
        title = sourceTitle(documents.find((doc) => doc.doc_id === hit.doc_id)!);
      return {
        assetId: hit.doc_id,
        title,
        kind: "evidence",
        page: chunk.page_start,
        locator: `${title} p.${chunk.page_start}`,
        excerpt: text.length > EXCERPT_CHARS ? `${text.slice(0, EXCERPT_CHARS).trimEnd()}…` : text,
        score: hit.score ?? 0,
        retriever: "rag",
      } satisfies Evidence;
    }),
  );
}
