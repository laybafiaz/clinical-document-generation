import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POST as action } from "@/app/api/units/[unitId]/action/route";
import { POST as expand } from "@/app/api/units/[unitId]/expand/route";
import { mockAdapter } from "@/lib/adapters/mock";
import { ensureReady } from "@/lib/seed";
import { store } from "@/lib/store";
import type { Skill, Unit } from "@/lib/types";
import { MemoryDatabase } from "@/server/data/memory";
import { makeDeps, setDeps } from "@/server/deps";
import { testConfig } from "../support/env";
import { request, seedRoster } from "../support/skills";

const SKILL: Skill = {
  id: "chat-routes-skill",
  version: "1.0",
  title: "Chat Routes",
  raw: "",
  sections: [
    {
      id: "background",
      heading: "Background",
      expectation: "Summarise the study.",
      sources: ["protocol"],
      contentHash: "",
    },
  ],
};
const DOC_ID = "chat-routes-doc";
const UNIT_ID = `${DOC_ID}:background`;
const unitPath = `/api/units/${encodeURIComponent(UNIT_ID)}`;
const params = { params: Promise.resolve({ unitId: encodeURIComponent(UNIT_ID) }) };

let sarah = "";

beforeEach(async () => {
  const deps = makeDeps(testConfig(), new MemoryDatabase());
  setDeps(deps);
  const roster = await seedRoster(deps);
  sarah = roster.cookie(roster.sarah);
  await ensureReady();
  store.skills.set(SKILL.id, SKILL);
  store.docs.set(DOC_ID, {
    id: DOC_ID,
    skillId: SKILL.id,
    skillRev: "1.0",
    sourceIds: ["protocol", "demo-stability-protocol"],
    modelId: "mock",
    createdAt: "2026-10-01T00:00:00.000Z",
    owner: roster.sarah.email,
  });
  const unit: Unit = {
    id: UNIT_ID,
    docId: DOC_ID,
    sectionId: "background",
    heading: "Background",
    contentMd: "The study enrolled 40 adults.",
    citations: [],
    confidence: 0.8,
    status: "FILLED_CITED",
    modelId: "mock",
    skillRev: "1.0",
    version: 3,
    updatedAt: "2026-10-01T00:00:00.000Z",
  };
  store.units.set(UNIT_ID, unit);
});

afterEach(() => {
  vi.restoreAllMocks();
  store.docs.delete(DOC_ID);
  store.units.delete(UNIT_ID);
  store.skills.delete(SKILL.id);
  setDeps(undefined);
});

const save = (body: Record<string, unknown>) => action(request(`${unitPath}/action`, "POST", sarah, body), params);

describe("saving a chat draft", () => {
  it("records model assistance on an override written from the author's notes", async () => {
    const res = await save({
      type: "OVERRIDE_WRONG",
      after: "40 adults enrolled.",
      assistNotes: "Author's request: shorter",
      expectedVersion: 3,
    });
    expect(res.status).toBe(200);
    const { unit, event } = await res.json();
    expect(unit).toMatchObject({ contentMd: "40 adults enrolled.", status: "OVERRIDDEN", version: 4 });
    expect(event).toMatchObject({
      type: "OVERRIDE_WRONG",
      assist: { notes: "Author's request: shorter", modelId: "mock" },
    });
  });

  it("keeps a hand-written override as the author's own", async () => {
    const { event } = await (await save({ type: "OVERRIDE_WRONG", after: "Typed by hand." })).json();
    expect(event.assist).toBeUndefined();
  });

  it("refuses a draft written against an older version of the section", async () => {
    const res = await save({ type: "OVERRIDE_WRONG", after: "Stale text.", assistNotes: "n", expectedVersion: 2 });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ code: "stale_unit" });
    expect(store.units.get(UNIT_ID)).toMatchObject({ contentMd: "The study enrolled 40 adults.", version: 3 });
  });

  it("saves citations from the document's Library sources, and refuses any other source", async () => {
    const ok = await save({
      type: "OVERRIDE_WRONG",
      after: "Cited text.",
      citations: [{ sourceId: "demo-stability-protocol", locator: "Stability Protocol p.2" }],
      ground: { query: "storage", assetIds: ["demo-stability-protocol"], locators: ["Stability Protocol p.2"] },
      expectedVersion: 3,
    });
    expect(ok.status).toBe(200);
    expect((await ok.json()).unit.citations).toEqual([
      { sourceId: "demo-stability-protocol", locator: "Stability Protocol p.2" },
    ]);

    for (const body of [
      { citations: [{ sourceId: "someone-elses-doc", locator: "p.1" }] },
      { citations: [{ sourceId: "protocol", locator: "p.1" }] },
      { citations: [{ sourceId: "demo-stability-protocol" }] },
      { citations: Array.from({ length: 21 }, () => ({ sourceId: "demo-stability-protocol", locator: "p.1" })) },
      { ground: { query: "q", assetIds: ["someone-elses-doc"], locators: [] } },
    ]) {
      const res = await save({ type: "OVERRIDE_WRONG", after: "x", ...body });
      expect(res.status).toBe(422);
      expect(await res.json()).toMatchObject({ code: "invalid_citation" });
    }
  });

  it("rejects new citations to unchosen bundled assets", async () => {
    const res = await save({
      type: "FILL_PLACEHOLDER",
      after: "Grounded.",
      citations: [{ sourceId: "fda-biosimilar-guidance", locator: "FDA Biosimilar Guidance p.4" }],
      ground: { query: "labeling", assetIds: ["fda-biosimilar-guidance"], locators: ["FDA Biosimilar Guidance p.4"] },
    });
    expect(res.status).toBe(422);
  });

  it("accepts a section only when Accept is sent", async () => {
    const res = await save({ type: "ACCEPT", expectedVersion: 3 });
    expect((await res.json()).unit.status).toBe("APPROVED");
  });
});

describe("writing a chat draft", () => {
  const draft = (body: unknown) => expand(request(`${unitPath}/expand`, "POST", sarah, body), params);

  it("grounds a rewrite on the chosen Library evidence only, with the current draft as data", async () => {
    const spy = vi.spyOn(mockAdapter, "generateStream");
    const res = await draft({
      notes: "Author's request: cite the storage data",
      currentDraft: "The study enrolled 40 adults.",
      evidence: [{ sourceId: "demo-stability-protocol", locator: "Stability Protocol p.2", text: "Store at 2-8 C." }],
    });
    expect(res.status).toBe(200);
    expect(await res.text()).toContain('"mock":true');
    const sources = spy.mock.calls[0][0].sourceExcerpts;
    expect(sources).toEqual([
      { sourceId: "author-notes", text: "Author's request: cite the storage data" },
      { sourceId: "current-draft", text: "The study enrolled 40 adults." },
      { sourceId: "demo-stability-protocol", text: "Stability Protocol p.2\nStore at 2-8 C." },
    ]);
  });

  it("keeps the section's own sources for an ungrounded rewrite", async () => {
    const spy = vi.spyOn(mockAdapter, "generateStream");
    await (await draft({ notes: "Author's request: shorter" })).text();
    expect(spy.mock.calls[0][0].sourceExcerpts.map((s) => s.sourceId)).toEqual(["author-notes", "protocol"]);
  });

  it("refuses evidence from outside the document's Library sources", async () => {
    for (const evidence of [
      [{ sourceId: "protocol", locator: "p.1", text: "demo text" }],
      [{ sourceId: "someone-elses-doc", locator: "p.1", text: "t" }],
      [{ sourceId: "demo-stability-protocol", locator: "p.1" }],
      Array.from({ length: 11 }, () => ({ sourceId: "demo-stability-protocol", locator: "p.1", text: "t" })),
    ]) {
      const res = await draft({ notes: "n", evidence });
      expect(res.status).toBe(422);
    }
  });
});
