import { documentSources } from "./agentGeneration";

export const MAX_CITATIONS = 20;
const MAX_LOCATOR = 300;

// New citations stay within the document’s chosen native sources.
export function citableSources(sourceIds: readonly string[]): Set<string> {
  return new Set(documentSources(sourceIds).docIds);
}

const isCitation = (value: unknown): value is { sourceId: string; locator: string } =>
  Boolean(value) &&
  typeof (value as { sourceId?: unknown }).sourceId === "string" &&
  typeof (value as { locator?: unknown }).locator === "string" &&
  (value as { locator: string }).locator.length <= MAX_LOCATOR;

// Why the citations and grounding sent with a unit action cannot be saved, or null when they can.
export function citationProblem(sourceIds: readonly string[], citations: unknown, ground: unknown): string | null {
  const allowed = citableSources(sourceIds);
  const outside = (id: string) =>
    `A citation names ${JSON.stringify(id)}, which is not one of this document's sources.`;
  if (citations !== undefined && citations !== null) {
    if (!Array.isArray(citations) || citations.length > MAX_CITATIONS)
      return `Send at most ${MAX_CITATIONS} citations, as a list.`;
    for (const citation of citations) {
      if (!isCitation(citation)) return "Each citation needs a sourceId and a locator of at most 300 characters.";
      if (!allowed.has(citation.sourceId)) return outside(citation.sourceId);
    }
  }
  const assetIds = (ground as { assetIds?: unknown } | null | undefined)?.assetIds;
  if (Array.isArray(assetIds)) {
    if (assetIds.length > MAX_CITATIONS) return `Ground from at most ${MAX_CITATIONS} sources.`;
    const unknown = assetIds.find((id) => typeof id !== "string" || !allowed.has(id));
    if (unknown !== undefined) return outside(String(unknown));
  }
  return null;
}
