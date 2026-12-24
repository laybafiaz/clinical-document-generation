import { synthetic } from "../knowledge/v2/synthetic";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POST } from "@/app/api/documents/[id]/library-evidence/route";
import { ensureReady } from "@/lib/seed";
import { store } from "@/lib/store";
import type { Skill } from "@/lib/types";
import { MemoryDatabase } from "@/server/data/memory";
import { makeDeps, setDeps } from "@/server/deps";
import { testConfig } from "../support/env";
import { request, seedRoster, withParams } from "../support/skills";

const SKILL: Skill = {
  id: "evidence-route-skill",
  version: "1.0",
  title: "Evidence Route",
  raw: "",
  sections: [
    {
      id: "criteria",
      heading: "Acceptance Criteria",
      expectation: "List the acceptance criteria.",
      sources: [],
      contentHash: "",
    },
  ],
};
const DOC_ID = "evidence-route-doc";
const DEMO_DOC_ID = "evidence-route-demo-doc";

let roster: Awaited<ReturnType<typeof seedRoster>>;

beforeEach(async () => {
  const deps = makeDeps(testConfig(), new MemoryDatabase());
  vi.spyOn(deps.searchV2, "call").mockImplementation(
    async (tool) =>
      (tool === "documents"
        ? synthetic.documentsReply()
        : tool === "read"
          ? synthetic.readReply()
          : synthetic.searchReply()) as never,
  );
  setDeps(deps);
  roster = await seedRoster(deps);
  await ensureReady();
  store.skills.set(SKILL.id, SKILL);
  const doc = {
    skillId: SKILL.id,
    skillRev: "1.0",
    modelId: "mock" as const,
    createdAt: "2026-10-01T00:00:00.000Z",
    owner: roster.sarah.email,
  };
  store.docs.set(DOC_ID, { ...doc, id: DOC_ID, sourceIds: ["protocol", "synthetic-a"] });
  store.docs.set(DEMO_DOC_ID, { ...doc, id: DEMO_DOC_ID, sourceIds: ["protocol"] });
});

afterEach(() => {
  store.docs.delete(DOC_ID);
  store.docs.delete(DEMO_DOC_ID);
  store.skills.delete(SKILL.id);
  setDeps(undefined);
});

const search = (docId: string, cookie: string, body: unknown = {}) =>
  POST(request(`/api/documents/${docId}/library-evidence`, "POST", cookie, body), withParams({ id: docId }));

describe("POST /api/documents/:id/library-evidence", () => {
  it("finds evidence in the document's Library sources, using the section when no query is given", async () => {
    const res = await search(DOC_ID, roster.cookie(roster.sarah), { sectionId: "criteria" });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.query).toBe("Acceptance Criteria List the acceptance criteria.");
    expect(body.evidence.length).toBeGreaterThan(0);
    expect(new Set(body.evidence.map((e: { assetId: string }) => e.assetId))).toEqual(new Set(["synthetic-a"]));
  });

  it("needs a signed-in document author", async () => {
    expect((await search(DOC_ID, "", { query: "criteria" })).status).toBe(401);
    for (const user of [roster.maya, roster.jordan, roster.alex]) {
      const res = await search(DOC_ID, roster.cookie(user), { query: "criteria" });
      expect(res.status).toBe(403);
    }
  });

  it("hides another author's document and an unknown one", async () => {
    expect((await search(DOC_ID, roster.cookie(roster.sam), { query: "criteria" })).status).toBe(404);
    expect((await search("no-such-doc", roster.cookie(roster.sarah), { query: "criteria" })).status).toBe(404);
  });

  it("refuses a body it cannot use, and a document with no Library sources", async () => {
    const sarah = roster.cookie(roster.sarah);
    const tooLong = await search(DOC_ID, sarah, { query: "x".repeat(501) });
    expect(tooLong.status).toBe(422);
    expect((await tooLong.json()).error.code).toBe("invalid_request");
    expect((await search(DOC_ID, sarah, { query: 42 })).status).toBe(422);
    const nothing = await search(DOC_ID, sarah, {});
    expect(nothing.status).toBe(422);
    expect((await nothing.json()).error.code).toBe("missing_query");
    const demo = await search(DEMO_DOC_ID, sarah, { query: "criteria" });
    expect(demo.status).toBe(422);
    expect((await demo.json()).error.code).toBe("no_library_sources");
  });
});
