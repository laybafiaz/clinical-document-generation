import { sourcesFor } from "../../lib/sources";
import { checkedSources, type CatalogLookup } from "../agents/request";
import { HttpError } from "../errors";

// The sources a new document stores: bundled demo sources (lib/sources.ts), which only the in-app drafter can
// quote, and Library (knowledge-layer) doc_ids, which the document agents search. A Library id the catalog does
// not hold for this reader is refused by name, never dropped.

export interface ChosenSources {
  // Every id once, in the order chosen.
  sourceIds: string[];
  libraryIds: string[];
  demoIds: string[];
}

// A source that is not a string is refused rather than coerced, so `[null]` or `[["protocol"]]` never becomes an id.
export function chosenSources(sourceIds: readonly unknown[]): ChosenSources {
  const malformed = sourceIds.filter((id) => typeof id !== "string").length;
  if (malformed) throw new HttpError(422, "invalid_source", "A source is not a document id.", { count: malformed });
  const ids = [...new Set((sourceIds as string[]).map((id) => id.trim()).filter(Boolean))];
  const demo = new Set(sourcesFor(ids).map((source) => source.id));
  return {
    sourceIds: ids,
    libraryIds: ids.filter((id) => !demo.has(id)),
    demoIds: ids.filter((id) => demo.has(id)),
  };
}

// The ids to store on the document. The catalog is opened only when a Library id was chosen, so a document with
// demo sources alone needs no Library access.
export async function checkedDocumentSources(
  sourceIds: readonly unknown[],
  catalog: () => Promise<CatalogLookup>,
): Promise<string[]> {
  const chosen = chosenSources(sourceIds);
  if (chosen.libraryIds.length) await checkedSources(chosen.libraryIds, await catalog());
  return chosen.sourceIds;
}
