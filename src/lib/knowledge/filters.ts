import type { SourceDocument } from "@/shared/knowledge/v2/model";
import type { ToolResponse } from "@/shared/knowledge/v2/types";
export type SourceFilters = Partial<Record<"collection" | "type" | "intake" | "review" | "find" | "docs", string>>;
export function sourceFilters(query: URLSearchParams): SourceFilters {
  return Object.fromEntries(
    ["collection", "type", "intake", "review", "find", "docs"]
      .filter((key) => query.has(key))
      .map((key) => [key, query.get(key) || ""]),
  );
}
export function clearSourceFilters(query: URLSearchParams): URLSearchParams {
  const next = new URLSearchParams(query);
  for (const key of ["collection", "type", "intake", "review", "find", "docs"]) next.delete(key);
  return next;
}
export function filterSourceDocuments(
  documents: SourceDocument[],
  filters: SourceFilters,
  feedback?: ToolResponse<"reviews">["feedback"],
): SourceDocument[] {
  return documents.filter(
    (doc) =>
      (!filters.collection || doc.collection === filters.collection) &&
      (!filters.type || doc.document_type === filters.type) &&
      (!filters.intake || doc.intake === filters.intake) &&
      (!filters.find ||
        `${doc.source_id || ""} ${doc.title || ""}`.toLowerCase().includes(filters.find.toLowerCase())) &&
      (!filters.review ||
        (filters.review === "flagged" && doc.tables_flagged > 0) ||
        (filters.review === "down" && Boolean(feedback?.some((f) => f.doc_id === doc.doc_id && f.vote === -1)))) &&
      (filters.docs === undefined || filters.docs.split(",").includes(doc.doc_id)),
  );
}
export function resolveSourceScope(
  documents: SourceDocument[],
  filters: SourceFilters,
  feedback?: ToolResponse<"reviews">["feedback"],
): { docIds: string[]; empty: boolean } {
  const docIds = filterSourceDocuments(documents, filters, feedback)
    .filter((d) => d.status === "loaded")
    .map((d) => d.doc_id);
  return { docIds, empty: docIds.length === 0 };
}
