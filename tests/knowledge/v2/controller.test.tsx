// @vitest-environment jsdom
import React from "react";
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, screen, waitFor } from "@testing-library/react";
import { SourceDocument } from "@/components/knowledge/sources/SourceDocument";
import { requestSchemas } from "@/shared/knowledge/v2/schemas";
import { synthetic } from "./synthetic";
import { renderRoute } from "./render";
const call = vi.hoisted(() => vi.fn());
vi.mock("@/lib/knowledge/client", () => ({ knowledgeClient: { call } }));
vi.mock("@/lib/knowledge/sections", async (original) => ({
  ...(await original<object>()),
  assembleSource: async (
    document: unknown,
    client: typeof import("@/lib/knowledge/client").knowledgeClient,
    signal: AbortSignal,
    options: { onProgress: (detail: unknown) => void },
  ) => {
    const reply = await client.call("read", { doc_id: "synthetic-a", pages: [1, 2] }, { signal });
    options.onProgress({ document, sections: [reply.section], chunks: reply.chunks });
    return new Promise(() => {});
  },
}));
const documents = synthetic.documentsReply().documents;
vi.mock("@/components/knowledge/KnowledgeProvider", () => ({
  useKnowledge: () => ({ documents, status: "ready" }),
}));
vi.mock("@/components/knowledge/sources/SourceDocumentWorkspace", () => ({
  SourceDocumentWorkspace: ({ loadingDetails }: { loadingDetails: boolean }) => (
    <p>{loadingDetails ? "Printed page available; indexes pending" : "Indexes complete"}</p>
  ),
}));
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});
it("renders the selected printed page before an unresolved full index", async () => {
  call.mockImplementation(async (_tool, input) => {
    requestSchemas.read.parse(input);
    return synthetic.readReply();
  });
  renderRoute(<SourceDocument docId="synthetic-a" />, "/knowledge/sources/synthetic-a?page=2");
  await waitFor(() => expect(screen.getByText("Printed page available; indexes pending")).toBeTruthy());
  expect(call.mock.calls[0][1]).toEqual({ doc_id: "synthetic-a", pages: [1, 2] });
  expect(call).toHaveBeenCalledTimes(1);
});
