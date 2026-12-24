export type SourceLink = {
  docId: string;
  page: number;
  sectionId?: string;
  chunkId?: string;
  tableId?: string;
  passage?: string;
};
export function sourceDocumentHref(input: SourceLink, preservedQuery = new URLSearchParams()): string {
  const query = new URLSearchParams(preservedQuery);
  for (const key of ["page", "section", "chunk", "table", "passage"]) query.delete(key);
  query.set("page", String(input.page));
  for (const [key, value] of [
    ["section", input.sectionId],
    ["chunk", input.chunkId],
    ["table", input.tableId],
    ["passage", input.passage],
  ] as const)
    if (value) query.set(key, value);
  return `/knowledge/sources/${encodeURIComponent(input.docId)}?${query}`;
}
export function sourceSelection(query: URLSearchParams, pageCount: number) {
  const raw = Number(query.get("page") || 1);
  return {
    page: Number.isInteger(raw) && raw >= 1 && raw <= pageCount ? raw : 1,
    section: query.get("section"),
    chunk: query.get("chunk"),
    table: query.get("table"),
    passage: query.get("passage") || "",
    view: query.get("view") || "sections",
    subview: query.get("subview") || "rendered",
    legacy:
      (query.has("ingest") || query.has("select")) &&
      !["chunk", "section", "table", "passage"].some((k) => query.has(k)),
  };
}
