import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { POST } from "@/app/api/units/[unitId]/ground/route";
import { makeDeps, setDeps } from "@/server/deps";
import { MemoryDatabase } from "@/server/data/memory";
import { store, upsertUnit } from "@/lib/store";
import { ensureReady } from "@/lib/seed";
import { testConfig } from "../../support/env";
import { request, seedRoster } from "../../support/skills";
import { synthetic } from "./synthetic";
let roster: Awaited<ReturnType<typeof seedRoster>>;
const call = vi.fn();
const id = "synthetic-ground-doc",
  unitId = `${id}:summary`;
beforeEach(async () => {
  call
    .mockReset()
    .mockImplementation(async (tool: string) =>
      tool === "documents"
        ? synthetic.documentsReply()
        : tool === "read"
          ? synthetic.readReply()
          : synthetic.searchReply(),
    );
  const deps = makeDeps(testConfig(), new MemoryDatabase(), { searchV2: { call: call as never, asset: vi.fn() } });
  setDeps(deps);
  roster = await seedRoster(deps);
  await ensureReady();
  store.docs.set(id, {
    id,
    skillId: "synthetic-ground-skill",
    skillRev: "1",
    sourceIds: ["synthetic-a"],
    modelId: "mock",
    owner: roster.sarah.email,
    createdAt: "2026-10-01T00:00:00Z",
  });
  upsertUnit({
    id: unitId,
    docId: id,
    sectionId: "summary",
    heading: "Synthetic summary",
    contentMd: "Samples",
    citations: [],
    confidence: 0,
    status: "PENDING",
    modelId: "mock",
    skillRev: "1",
    version: 1,
    updatedAt: "2026-10-01T00:00:00Z",
  });
});
afterEach(() => {
  store.docs.delete(id);
  store.units.delete(unitId);
  setDeps(undefined);
});
const ground = (cookie: string) =>
  POST(request(`/api/units/${unitId}/ground`, "POST", cookie, { query: "Samples" }), {
    params: Promise.resolve({ unitId }),
  });
it("enforces session, action and ownership before any source call", async () => {
  expect((await ground("")).status).toBe(401);
  expect((await ground(roster.cookie(roster.maya))).status).toBe(403);
  expect((await ground(roster.cookie(roster.sam))).status).toBe(404);
  expect(call).not.toHaveBeenCalled();
});
it("makes zero upstream calls when only bundled sources are chosen", async () => {
  store.docs.get(id)!.sourceIds = ["protocol"];
  const reply = await ground(roster.cookie(roster.sarah));
  expect(reply.status).toBe(422);
  expect((await reply.json()).error.code).toBe("no_library_sources");
  expect(call).not.toHaveBeenCalled();
});
it("grounds through scoped native search and exact chunk reads", async () => {
  const reply = await ground(roster.cookie(roster.sarah));
  expect(reply.status).toBe(200);
  expect((await reply.json()).evidence[0]).toMatchObject({ assetId: "synthetic-a", excerpt: "Samples were measured." });
  expect(call).toHaveBeenCalledWith("search", expect.objectContaining({ doc_ids: ["synthetic-a"] }));
  expect(call).toHaveBeenCalledWith("read", { doc_id: "synthetic-a", chunk_ids: ["chunk-a"] });
});
