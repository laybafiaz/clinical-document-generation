import { describe, expect, it, vi } from "vitest";
import type { CatalogLookup } from "@/server/agents/request";
import { checkedDocumentSources, chosenSources } from "@/server/documents/sources";

const catalogOf = (known: string[]): CatalogLookup => async (docId) =>
  known.includes(docId) ? { doc_id: docId, labels: ["report"] } : null;

describe("a new document's sources", () => {
  it("keeps every id once, in the order chosen, and tells demo sources from Library ids", () => {
    expect(chosenSources([" demo-sample-handling ", "protocol", "demo-sample-handling", "", "csr"])).toEqual({
      sourceIds: ["demo-sample-handling", "protocol", "csr"],
      libraryIds: ["demo-sample-handling"],
      demoIds: ["protocol", "csr"],
    });
  });

  it("stores demo sources without opening the Library's catalog", async () => {
    const catalog = vi.fn(async () => catalogOf([]));
    expect(await checkedDocumentSources(["protocol"], catalog)).toEqual(["protocol"]);
    expect(await checkedDocumentSources([], catalog)).toEqual([]);
    expect(catalog).not.toHaveBeenCalled();
  });

  it("stores Library ids the catalog holds", async () => {
    const ids = await checkedDocumentSources(["demo-sample-handling", "protocol"], async () => catalogOf(["demo-sample-handling"]));
    expect(ids).toEqual(["demo-sample-handling", "protocol"]);
  });

  it("refuses a Library id the catalog does not hold, by name", async () => {
    await expect(
      checkedDocumentSources(["demo-sample-handling", "not-in-library"], async () => catalogOf(["demo-sample-handling"]))
    ).rejects.toMatchObject({ status: 422, code: "unknown_source", details: { docIds: ["not-in-library"] } });
  });

  it("refuses a source that is not a string instead of coercing it", () => {
    for (const malformed of [[null], [["protocol"]], [42], [{ id: "protocol" }]]) {
      expect(() => chosenSources(malformed)).toThrow(expect.objectContaining({ status: 422, code: "invalid_source" }));
    }
  });

  it("refuses an id that is not a document id", async () => {
    await expect(checkedDocumentSources(["has space"], async () => catalogOf([]))).rejects.toMatchObject({
      status: 422,
      code: "invalid_source",
    });
  });
});
