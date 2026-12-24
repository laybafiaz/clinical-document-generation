import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { MemoryDatabase } from "@/server/data/memory";
import { makeDeps, setDeps, type Deps } from "@/server/deps";
import { GET as listOrCreate_GET, POST as listOrCreate_POST } from "../../src/app/api/skills/route";
import { GET as similar } from "../../src/app/api/skills/similar/route";
import { GET as tasks } from "../../src/app/api/skills/testing-tasks/route";
import { GET as readSkill, PATCH as patchSkill, PUT as putSkill } from "../../src/app/api/skills/[skillId]/route";
import { GET as versions } from "../../src/app/api/skills/[skillId]/versions/route";
import { POST as restore } from "../../src/app/api/skills/[skillId]/versions/[version]/restore/route";
import { testConfig } from "../support/env";
import { request, seedRoster, withParams } from "../support/skills";

let deps: Deps;
let db: MemoryDatabase;
let roster: Awaited<ReturnType<typeof seedRoster>>;
let clock = 1_700_000_000_000;

beforeEach(async () => {
  db = new MemoryDatabase();
  deps = makeDeps(testConfig(), db, { now: () => new Date(clock) });
  roster = await seedRoster(deps);
  setDeps(deps);
});
afterEach(() => setDeps(undefined));

const create = (cookie: string, body: unknown) => listOrCreate_POST(request("/api/skills", "POST", cookie, body));
const read = (id: string, cookie: string) => readSkill(request(`/api/skills/${id}`, "GET", cookie), withParams({ skillId: id }));
const patch = (id: string, cookie: string, body: unknown) => patchSkill(request(`/api/skills/${id}`, "PATCH", cookie, body), withParams({ skillId: id }));

describe("POST /api/skills and GET /api/skills/{skillId}", () => {
  it("creates a draft for a skills creator, writes the row and the workspace, attaches a session, and refuses duplicates", async () => {
    const created = await create(roster.cookie(roster.maya), { name: "Dose Table Review", description: "Dose tables.", skill_type: "sub" });
    expect(created.status).toBe(201);
    const body = await created.json();
    expect(body).toMatchObject({ id: "dose-table-review", status: "draft", version: "0.1", kind: "Section", skill_type: "sub", owner: "maya.patel@example.com", missing_fields: ["instructions"], session_id: expect.stringMatching(/^sks-/), artifact_name: expect.stringMatching(/^DoseTableReview_v01_/) });
    expect(db.rows.get("skill_versions")).toHaveLength(1);
    expect(db.rows.get("skill_sessions_versions")).toHaveLength(1);
    expect(await deps.objects.exists("skills/dose-table-review/skill.md")).toBe(true);
    const duplicate = await create(roster.cookie(roster.maya), { name: "dose table review" });
    expect(duplicate.status).toBe(409);
    expect(await duplicate.json()).toMatchObject({ error: { code: "duplicate_name", message: "A skill named Dose Table Review already exists.", details: [{ path: "name" }] } });
    expect((await create(roster.cookie(roster.maya), { name: "  " })).status).toBe(422);
    expect((await create(roster.cookie(roster.maya), { name: "X", skill_type: "macro" })).status).toBe(422);
    expect((await create(roster.cookie(roster.sarah), { name: "Nope" })).status).toBe(403);
  });
  it("reads a skill for those allowed, filtered for a tester, and 404s for others' drafts", async () => {
    await create(roster.cookie(roster.maya), { name: "Dose Table Review", description: "D" });
    const owner = await read("dose-table-review", roster.cookie(roster.maya));
    expect(owner.status).toBe(200);
    expect((await owner.json()).messages).toEqual([]);
    expect((await read("dose-table-review", roster.cookie(roster.sarah))).status).toBe(403);
    expect((await read("dose-table-review", roster.cookie(roster.jordan))).status).toBe(200);
    expect((await read("ghost", roster.cookie(roster.maya))).status).toBe(404);
    expect(await (await read("ghost", roster.cookie(roster.maya))).json()).toMatchObject({ error: { code: "skill_not_found", message: "Skill not found." } });
  });
});

describe("PUT and PATCH /api/skills/{skillId}", () => {
  it("lets only the owner change fields, re-validates a new name, writes an instruction_edit row, and keeps the chat", async () => {
    await create(roster.cookie(roster.maya), { name: "Dose Table Review" });
    await deps.objects.writeText("skills/dose-table-review/chat.json", JSON.stringify({ messages: [{ role: "user", text: "keep me", created_at: "Today 09:00" }] }), "application/json");
    const updated = await patch("dose-table-review", roster.cookie(roster.maya), { description: "Now described", skill_type: "Section", restrict_sources: true });
    expect(updated.status).toBe(200);
    expect(await updated.json()).toMatchObject({ description: "Now described", skill_type: "sub", kind: "Section", restrict_sources: true, missing_fields: ["instructions"] });
    expect(db.rows.get("skill_versions")!.at(-1)).toMatchObject({ version: 2, write_kind: "instruction_edit", created_by: "maya.patel@example.com" });
    expect(await deps.objects.readText("skills/dose-table-review/chat.json")).toContain("keep me");
    await create(roster.cookie(roster.maya), { name: "Other" });
    expect((await patch("dose-table-review", roster.cookie(roster.maya), { name: "OTHER" })).status).toBe(409);
    const put = await putSkill(request("/api/skills/dose-table-review", "PUT", roster.cookie(roster.maya), { name: "Renamed" }), withParams({ skillId: "dose-table-review" }));
    expect((await put.json()).name).toBe("Renamed");
    const other = await patch("dose-table-review", roster.cookie(roster.jordan), { description: "x" });
    expect([other.status, (await other.json()).error.message]).toEqual([403, "Only the skill owner can edit this skill."]);
  });
});

describe("GET /api/skills, /similar and /testing-tasks", () => {
  it("scopes the list by persona, filters by q, sorts by name, and refuses administrators", async () => {
    await create(roster.cookie(roster.maya), { name: "Beta", description: "B" });
    await create(roster.cookie(roster.maya), { name: "Alpha", description: "A" });
    await deps.skills.append({ ...(await deps.skills.get("beta"))!, status: "published" }, [], { writeKind: "status_change", createdBy: "" });
    const creator = await listOrCreate_GET(request("/api/skills", "GET", roster.cookie(roster.maya)));
    expect((await creator.json()).map((s: { name: string }) => s.name)).toEqual(["Alpha", "Beta"]);
    const author = await listOrCreate_GET(request("/api/skills", "GET", roster.cookie(roster.sarah)));
    expect((await author.json()).map((s: { name: string; status: string }) => [s.name, s.status])).toEqual([["Beta", "published"]]);
    const filtered = await listOrCreate_GET(request("/api/skills?q=alp", "GET", roster.cookie(roster.jordan)));
    expect((await filtered.json()).map((s: { name: string }) => s.name)).toEqual(["Alpha"]);
    expect((await listOrCreate_GET(request("/api/skills", "GET", roster.cookie(roster.alex)))).status).toBe(403);
  });
  it("finds similar skills by name or description overlap of at least four characters", async () => {
    await create(roster.cookie(roster.maya), { name: "Dose Table Review", description: "Lists doses." });
    const found = await similar(request("/api/skills/similar?name=dose%20table&description=", "GET", roster.cookie(roster.maya)));
    expect((await found.json()).map((s: { id: string }) => s.id)).toEqual(["dose-table-review"]);
    expect(await (await similar(request("/api/skills/similar?name=dos", "GET", roster.cookie(roster.maya)))).json()).toEqual([]);
    expect((await similar(request("/api/skills/similar?name=dose", "GET", roster.cookie(roster.sarah)))).status).toBe(403);
  });
  it("lists the skills the caller still has to test, filtered to their view", async () => {
    await create(roster.cookie(roster.maya), { name: "Dose Table Review" });
    const skill = (await deps.skills.get("dose-table-review"))!;
    await deps.skills.append({ ...skill, status: "mvp-review", testers: [{ email: roster.sarah.email, name: "Sarah Chen", status: "assigned", verdict: "" }, { email: roster.sam.email, name: "Sam", status: "complete", verdict: "Passed" }] }, [{ role: "user", text: "secret", created_at: "" }], { writeKind: "tester_assign", createdBy: "" });
    const forSarah = await tasks(request("/api/skills/testing-tasks", "GET", roster.cookie(roster.sarah)));
    const list = await forSarah.json();
    expect(list.map((s: { id: string }) => s.id)).toEqual(["dose-table-review"]);
    expect(list[0].messages).toEqual([]);
    expect(await (await tasks(request("/api/skills/testing-tasks", "GET", roster.cookie(roster.sam)))).json()).toEqual([]);
  });
});

describe("versions and restore", () => {
  it("lists the history newest first and restores a definition without touching status, owner or testers", async () => {
    await create(roster.cookie(roster.maya), { name: "Dose Table Review", description: "First purpose" });
    clock += 1000;
    await patch("dose-table-review", roster.cookie(roster.maya), { description: "Second purpose", guardrails: "G" });
    const history = await versions(request("/api/skills/dose-table-review/versions", "GET", roster.cookie(roster.maya)), withParams({ skillId: "dose-table-review" }));
    expect(await history.json()).toEqual([
      { version: 2, title: "Dose Table Review", status: "draft", write_kind: "instruction_edit", created_at: new Date(clock).toISOString(), created_by: "maya.patel@example.com" },
      { version: 1, title: "Dose Table Review", status: "draft", write_kind: "manual_save", created_at: new Date(clock - 1000).toISOString(), created_by: "maya.patel@example.com" },
    ]);
    expect((await versions(request("/api/skills/dose-table-review/versions", "GET", roster.cookie(roster.sarah)), withParams({ skillId: "dose-table-review" }))).status).toBe(403);
    const restored = await restore(request("/api/skills/dose-table-review/versions/1/restore", "POST", roster.cookie(roster.maya)), withParams({ skillId: "dose-table-review", version: "1" }));
    expect(restored.status).toBe(200);
    expect(await restored.json()).toMatchObject({ description: "First purpose", guardrails: "", status: "draft" });
    expect(db.rows.get("skill_versions")!.at(-1)).toMatchObject({ version: 3, write_kind: "restore_v1" });
    const missing = await restore(request("/api/skills/dose-table-review/versions/9/restore", "POST", roster.cookie(roster.maya)), withParams({ skillId: "dose-table-review", version: "9" }));
    expect([missing.status, (await missing.json()).error.message]).toEqual([404, "This skill has no version 9."]);
    expect((await restore(request("/api/skills/dose-table-review/versions/x/restore", "POST", roster.cookie(roster.maya)), withParams({ skillId: "dose-table-review", version: "x" }))).status).toBe(422);
    expect((await restore(request("/api/skills/dose-table-review/versions/1/restore", "POST", roster.cookie(roster.jordan)), withParams({ skillId: "dose-table-review", version: "1" }))).status).toBe(403);
  });

  it("leaves chat.json untouched: restoring an old definition does not resurrect or alter the conversation", async () => {
    await create(roster.cookie(roster.maya), { name: "Deviation Report", description: "First purpose" });
    clock += 1000;
    await patch("deviation-report", roster.cookie(roster.maya), { description: "Second purpose" });
    const skill = (await deps.skills.get("deviation-report"))!;
    await deps.skills.append(skill, [{ role: "user", text: "Latest note.", created_at: new Date(clock).toISOString() }], { writeKind: "chat", createdBy: "" });
    const before = await deps.skills.messages("deviation-report");
    expect(before).toHaveLength(1);

    const history = await versions(request("/api/skills/deviation-report/versions", "GET", roster.cookie(roster.maya)), withParams({ skillId: "deviation-report" }));
    const target = Math.min(...(await history.json()).map((v: { version: number }) => v.version).filter((v: number) => v > 1));
    const restored = await restore(request(`/api/skills/deviation-report/versions/${target}/restore`, "POST", roster.cookie(roster.maya)), withParams({ skillId: "deviation-report", version: String(target) }));
    expect(restored.status).toBe(200);

    const after = await deps.skills.messages("deviation-report");
    expect(after).toEqual(before);
  });
});
