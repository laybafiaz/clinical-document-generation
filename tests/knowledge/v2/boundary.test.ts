import { readFileSync } from "node:fs";
import { expect, it, vi } from "vitest";
import { makeDeps } from "@/server/deps";
import { MemoryDatabase } from "@/server/data/memory";
import { testConfig } from "../../support/env";
import { documentEvidence } from "@/server/documents/evidence";
import { synthetic } from "./synthetic";
it("does not construct a direct knowledge store in production dependencies", () => {
  expect(readFileSync("src/server/deps.ts", "utf8")).not.toContain("knowledgeStoreFor");
  expect("knowledge" in makeDeps(testConfig(), new MemoryDatabase())).toBe(false);
});
it("refuses an empty chosen scope before any upstream call", async () => {
  const call = vi.fn();
  await expect(
    documentEvidence({ searchV2: { call, asset: vi.fn() } } as never, false, ["protocol"], "question"),
  ).rejects.toMatchObject({ status: 422 });
  expect(call).not.toHaveBeenCalled();
});
it("reads native evidence only from readable chosen sources", async () => {
  const call = vi.fn(async (tool: string) =>
    tool === "documents"
      ? synthetic.documentsReply()
      : tool === "read"
        ? synthetic.readReply()
        : synthetic.searchReply(),
  );
  const evidence = await documentEvidence(
    { searchV2: { call, asset: vi.fn() } } as never,
    false,
    ["synthetic-a"],
    "Samples",
  );
  expect(evidence[0]).toMatchObject({ assetId: "synthetic-a", excerpt: "Samples were measured." });
  expect(call).toHaveBeenCalledWith(
    "search",
    expect.objectContaining({ doc_ids: ["synthetic-a"], k: 20, kinds: ["section", "table"] }),
  );
});
