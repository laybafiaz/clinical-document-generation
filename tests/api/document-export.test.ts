import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { MemoryDatabase } from "@/server/data/memory";
import { makeDeps, setDeps, type Deps } from "@/server/deps";
import { SkillRecord } from "@/shared/api/skills";
import { POST as createDocument } from "../../src/app/api/documents/route";
import { GET as exportDocument } from "../../src/app/api/documents/[id]/export/route";
import { GET as home } from "../../src/app/api/home/route";
import { testConfig } from "../support/env";
import { request, seedRoster } from "../support/skills";

let deps: Deps;
let roster: Awaited<ReturnType<typeof seedRoster>>;
beforeEach(async () => {
  deps = makeDeps(testConfig(), new MemoryDatabase(), { now: () => new Date("2026-10-06T14:00:00.000Z") });
  roster = await seedRoster(deps);
  setDeps(deps);
  await deps.skills.append(
    SkillRecord.parse({ id: "csr-synopsis", name: "CSR Synopsis", owner: roster.maya.email, status: "published" }),
    [],
    { writeKind: "manual_save", createdBy: "" },
  );
});
afterEach(() => setDeps(undefined));

describe("GET /api/documents/:id/export", () => {
  it("records the download once Word has been rendered", async () => {
    const created = await createDocument(
      request("/api/documents", "POST", roster.cookie(roster.sarah), {
        skillId: "csr-synopsis",
        title: "Week 40",
        sourceIds: [],
        modelId: "gemini-3.1-flash-lite",
      }),
    );
    expect(created.status).toBe(201);
    const { doc } = await created.json();
    const response = await exportDocument(
      request(`/api/documents/${doc.id}/export?format=docx`, "GET", roster.cookie(roster.sarah)),
      { params: Promise.resolve({ id: doc.id as string }) },
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("wordprocessingml");
    const saved = (await deps.documents.list()).find((row) => row.id === doc.id);
    expect(saved?.audit.map((entry) => entry.action)).toEqual(["Created", "Downloaded v0.1"]);
    const trail = await home(request("/api/home", "GET", roster.cookie(roster.jordan)));
    expect((await trail.json()).recent_activity).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ who: "Sarah Chen", text: "Downloaded v0.1 · Week 40", at_iso: "2026-10-06T14:00:00.000Z" }),
      ]),
    );
  });
});
