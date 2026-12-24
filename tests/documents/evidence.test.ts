import { describe, expect, it, vi } from "vitest";
import {
  documentEvidence,
  EVIDENCE_LIMIT,
  MAX_SEARCHED_SOURCES,
  NO_LIBRARY_SOURCES_TO_SEARCH,
} from "@/server/documents/evidence";
import { synthetic } from "../knowledge/v2/synthetic";
import type { ToolResponse } from "@/shared/knowledge/v2/types";
type LibraryHit = ToolResponse<"search">["hits"][number] & { context?: boolean };

const hit = (docId: string, score: number, text = `${docId} text`, context = false): LibraryHit => ({
  ...synthetic.searchReply().hits[0],
  doc_id: docId,
  chunk_id: `${docId}-${score}`,
  text,
  page_start: 3,
  page_end: 3,
  score,
  ...(context ? { context: true } : {}),
});

function library(hits: Record<string, LibraryHit[]>) {
  const documents = Object.keys(hits).map((id) => ({
    ...synthetic.documentsReply().documents[0],
    doc_id: id,
    title: `${id.toUpperCase()} Memo`,
  }));
  const search = vi.fn(async (tool: string, input: { doc_ids?: string[]; chunk_ids?: string[]; doc_id?: string }) => {
    if (tool === "documents") return { documents };
    if (tool === "search")
      return {
        ...synthetic.searchReply(),
        hits: (input.doc_ids ?? [])
          .flatMap((id) => hits[id] ?? [])
          .filter((hit) => !hit.context)
          .map((hit) => ({
            ...synthetic.searchReply().hits[0],
            doc_id: hit.doc_id,
            chunk_id: hit.chunk_id,
            score: hit.score,
            text: hit.text,
            page_start: hit.page_start,
          })),
      };
    const hit = Object.values(hits)
      .flat()
      .find((hit) => hit.chunk_id === input.chunk_ids?.[0])!;
    return {
      ...synthetic.readReply(),
      doc_id: hit.doc_id,
      chunks: [
        {
          ...synthetic.readReply().chunks[0],
          doc_id: hit.doc_id,
          chunk_id: hit.chunk_id,
          text: hit.text,
          page_start: hit.page_start,
        },
      ],
    };
  });
  return { deps: { searchV2: { call: search } } as never, search };
}

describe("documentEvidence", () => {
  it("searches each Library source of the document, never the bundled demo sources", async () => {
    const { deps, search } = library({ "pf-1": [hit("pf-1", 2)], "pf-2": [hit("pf-2", 1)] });
    await documentEvidence(deps, false, ["protocol", "pf-1", "pf-2"], "stability");
    expect(search).toHaveBeenCalledWith("search", {
      query: "stability",
      doc_ids: ["pf-1", "pf-2"],
      k: 20,
      kinds: ["section", "table"],
    });
  });

  it("returns the best hits across the sources as citable evidence, without neighbouring context", async () => {
    const long = "x".repeat(900);
    const { deps } = library({
      "pf-1": [hit("pf-1", 0.4), hit("pf-1", 0.95, long), hit("pf-1", 0.99, "context only", true)],
      "pf-2": [hit("pf-2", 0.9), hit("pf-2", 0.8), hit("pf-2", 0.7), hit("pf-2", 0.6), hit("pf-2", 0.5)],
    });
    const evidence = await documentEvidence(deps, true, ["pf-1", "pf-2"], "dosing");
    expect(evidence).toHaveLength(EVIDENCE_LIMIT);
    expect(evidence.map((e) => e.score)).toEqual([0.95, 0.9, 0.8, 0.7, 0.6]);
    expect(evidence[0]).toMatchObject({
      assetId: "pf-1",
      title: "PF-1 Memo",
      page: 3,
      locator: "PF-1 Memo p.3",
      kind: "evidence",
      retriever: "rag",
    });
    expect(evidence[0].excerpt).toBe(`${"x".repeat(700)}…`);
    expect(evidence[1].excerpt).toBe("pf-2 text");
  });

  it("refuses a document with no Library sources rather than searching nothing", async () => {
    const { deps, search } = library({});
    await expect(documentEvidence(deps, false, ["protocol", "csr"], "dosing")).rejects.toMatchObject({
      status: 422,
      code: "no_library_sources",
      message: NO_LIBRARY_SOURCES_TO_SEARCH,
    });
    expect(search).not.toHaveBeenCalled();
  });

  it("refuses to search more Library sources than the cap", async () => {
    const { deps, search } = library({});
    const ids = Array.from({ length: MAX_SEARCHED_SOURCES + 1 }, (_, i) => `pf-${i}`);
    await expect(documentEvidence(deps, false, ids, "dosing")).rejects.toMatchObject({
      status: 422,
      code: "too_many_sources",
    });
    expect(search).not.toHaveBeenCalled();
  });

  it("finds passages in the local Library documents", async () => {
    const { deps } = library({ "synthetic-a": [hit("synthetic-a", 0.016, "Synthetic acceptance criteria.")] });
    const evidence = await documentEvidence(deps, false, ["synthetic-a"], "acceptance criteria");
    expect(evidence).toHaveLength(1);
    expect(evidence[0]).toMatchObject({ assetId: "synthetic-a", excerpt: "Synthetic acceptance criteria." });
  });
});
