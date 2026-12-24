import type { SourceDocument } from "@/shared/knowledge/v2/model";

// The Library documents a new document draws on, as the picker on Home and on /docgen/new chooses them.

/** The chosen ids with `docId` added, or taken out when it was already chosen. The order chosen is kept. */
export function toggleSource(chosen: readonly string[], docId: string): string[] {
  return chosen.includes(docId) ? chosen.filter((id) => id !== docId) : [...chosen, docId];
}

/** The picker's heading, with how many are chosen once any are. */
export function sourcesLegend(chosen: readonly string[]): string {
  return chosen.length ? `Library sources (${chosen.length} chosen)` : "Library sources";
}

/** What the picker shows in place of its list, or null when there is a list to show. */
export function libraryNotice(library: readonly SourceDocument[] | null, error: string | null): string | null {
  if (library === null) return "Loading Library documents…";
  if (library.length) return null;
  return error ? `Library documents could not be loaded: ${error}` : "No Library documents are published yet.";
}

/** A parked document has no readable sections, so only a loaded one can be a source. */
export function loadedSources(documents: readonly SourceDocument[]): SourceDocument[] {
  return documents.filter((doc) => doc.status === "loaded");
}

/** The line under a document's name: its type and collection, when it has them. */
export function sourceDetail(doc: Pick<SourceDocument, "document_type" | "collection">): string {
  return [doc.document_type, doc.collection].filter(Boolean).join(" · ");
}
