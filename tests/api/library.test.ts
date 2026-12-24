import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryDatabase } from "@/server/data/memory";
import { makeDeps, setDeps, type Deps } from "@/server/deps";
import { MAX_SEARCHED_SOURCES } from "@/server/documents/evidence";
import { SkillRecord } from "@/shared/api/skills";
import { POST as search } from "../../src/app/api/library/search/route";
import { GET as list } from "../../src/app/api/library/skills/route";
import { GET as entry } from "../../src/app/api/library/skills/[skillId]/route";
import { synthetic } from "../knowledge/v2/synthetic";
import { testConfig } from "../support/env";
import { request, seedRoster, withParams } from "../support/skills";

let deps: Deps;
let roster: Awaited<ReturnType<typeof seedRoster>>;
beforeEach(async () => {
  deps = makeDeps(testConfig(), new MemoryDatabase());
  roster = await seedRoster(deps);
  await deps.skills.append(SkillRecord.parse({ id: "pub", name: "Pub", owner: roster.maya.email, status: "published", approved_by: "Jordan Lee" }), [], { writeKind: "x", createdBy: "" });
  await deps.skills.append(SkillRecord.parse({ id: "dr", name: "Dr", owner: roster.maya.email, status: "draft" }), [], { writeKind: "x", createdBy: "" });
  setDeps(deps);
});
afterEach(() => setDeps(undefined));

describe("library routes", () => {
  it("lets a document creator browse published skills and refuses the system administrator", async () => {
    const response = await list(request("/api/library/skills", "GET", roster.cookie(roster.sarah)));
    expect((await response.json()).map((e: { id: string }) => e.id)).toEqual(["pub"]);
    expect((await list(request("/api/library/skills?q=zzz", "GET", roster.cookie(roster.sarah)))).status).toBe(200);
    const admin = await list(request("/api/library/skills", "GET", roster.cookie(roster.alex)));
    expect([admin.status, (await admin.json()).error.message]).toEqual([403, "Not allowed to browse the skills library."]);
  });
  it("reports an unpublished skill as absent rather than forbidden", async () => {
    expect((await entry(request("/api/library/skills/pub", "GET", roster.cookie(roster.sarah)), withParams({ skillId: "pub" }))).status).toBe(200);
    const draft = await entry(request("/api/library/skills/dr", "GET", roster.cookie(roster.sarah)), withParams({ skillId: "dr" }));
    expect([draft.status, (await draft.json()).error.message]).toEqual([404, "No published skill with that id."]);
    expect((await entry(request("/api/library/skills/nope", "GET", roster.cookie(roster.sarah)), withParams({ skillId: "nope" }))).status).toBe(404);
  });
  it("searches at most the source limit when no sources are chosen", async () => {
    const ids = Array.from({ length: MAX_SEARCHED_SOURCES + 1 }, (_, i) => `doc-${i}`);
    const base = synthetic.documentsReply().documents[0];
    const call = vi.fn(async (tool: string, input: { doc_ids?: string[] }) => {
      if (tool === "documents")
        return { documents: (input.doc_ids ?? ids).map((doc_id) => ({ ...base, doc_id, status: "loaded" })) };
      if (tool === "search") return { ...synthetic.searchReply(), hits: [] };
      throw new Error(`unexpected ${tool}`);
    });
    deps.searchV2 = { call: call as never, asset: vi.fn() };
    const reply = await search(request("/api/library/search", "POST", roster.cookie(roster.sarah), { query: "stability" }));
    expect(reply.status).toBe(200);
    expect(call.mock.calls.find(([tool]) => tool === "search")?.[1].doc_ids).toHaveLength(MAX_SEARCHED_SOURCES);
  });
});
