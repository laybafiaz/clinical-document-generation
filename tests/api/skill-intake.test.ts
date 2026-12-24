// POST /api/skills/{skillId}/intake (the colleague's intake decisions) and the intake state on the skill and
// session reads. Synthetic skills only.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { MemoryDatabase } from "@/server/data/memory";
import { MemoryObjectStore } from "@/server/data/gcs";
import { makeDeps, setDeps, type Deps } from "@/server/deps";
import { withSkillLock } from "@/server/locks";
import { forgetTemplateMaps } from "@/server/render/templateMapping";
import { getSkillDetail, updateSkill } from "@/server/skills/service";
import type { SkillRecord } from "@/shared/api/skills";
import { POST as createSkill } from "../../src/app/api/skills/route";
import { GET as readSkill } from "../../src/app/api/skills/[skillId]/route";
import { POST as intake } from "../../src/app/api/skills/[skillId]/intake/route";
import { POST as uploadFile } from "../../src/app/api/skills/[skillId]/files/route";
import { POST as startSession } from "../../src/app/api/skill-sessions/route";
import { GET as resumeSession } from "../../src/app/api/skill-sessions/[sessionId]/route";
import { strToU8, zipSync } from "fflate";
import { testConfig } from "../support/env";
import { heading, p, templateParts } from "../render/templateFixtures";
import { request, seedRoster, withParams } from "../support/skills";

let deps: Deps;
let roster: Awaited<ReturnType<typeof seedRoster>>;
let clock = 1_700_000_000_000;

beforeEach(async () => {
  deps = makeDeps(testConfig(), new MemoryDatabase(), { objects: new MemoryObjectStore(), now: () => new Date(clock) });
  roster = await seedRoster(deps);
  setDeps(deps);
});
afterEach(() => setDeps(undefined));

async function create(name: string): Promise<string> {
  const created = await createSkill(request("/api/skills", "POST", roster.cookie(roster.maya), { name }));
  expect(created.status).toBe(201);
  return (await created.json()).id;
}

const decide = (skillId: string, cookie: string, body: unknown) => intake(request(`/api/skills/${skillId}/intake`, "POST", cookie, body), withParams({ skillId }));
const itemOf = (state: { items: { id: string }[] }, id: string) => state.items.find((item) => item.id === id) as Record<string, unknown>;

describe("POST /api/skills/{skillId}/intake", () => {
  it("records 'no template' for the owner, settles the template item and returns the state", async () => {
    const skillId = await create("Intake No Template Skill");
    const response = await decide(skillId, roster.cookie(roster.maya), { item: "template", decision: "no_template", turn: 3 });
    expect(response.status).toBe(200);
    const state = await response.json();
    expect(itemOf(state, "template")).toMatchObject({ status: "satisfied", source: "decision", value_summary: "This document type has no template" });
    expect(state.open_for_submit).not.toContain("template");

    const stored = await deps.skills.get(skillId);
    expect(stored!.intake_ledger).toEqual([{ item: "template", decision: "no_template", by: roster.maya.email, at: new Date(clock).toISOString(), turn: 3 }]);
    expect((await deps.skills.history(skillId))[0].write_kind).toBe("intake_decision");
  });

  it("appends every decision and lets the latest one on an item win", async () => {
    const skillId = await create("Intake Latest Wins Skill");
    await decide(skillId, roster.cookie(roster.maya), { item: "does_not_do", decision: "declined" });
    clock += 1000;
    const changed = await (await decide(skillId, roster.cookie(roster.maya), { item: "does_not_do", decision: "not_applicable" })).json();
    expect(itemOf(changed, "does_not_do")).toMatchObject({ status: "not_applicable" });
    clock += 1000;
    const declined = await (await decide(skillId, roster.cookie(roster.maya), { item: "does_not_do", decision: "declined" })).json();
    expect(itemOf(declined, "does_not_do")).toMatchObject({ status: "declined", decision: { decision: "declined", at: new Date(clock).toISOString() } });

    const ledger = (await deps.skills.get(skillId))!.intake_ledger!;
    expect(ledger.map((entry) => entry.decision)).toEqual(["declined", "not_applicable", "declined"]);
  });

  it("is the owner's alone", async () => {
    const skillId = await create("Intake Owner Only Skill");
    const other = { ...roster.maya, email: "other.creator@example.com", name: "Other Creator" };
    await deps.users.append(other, "seed");
    for (const account of [other, roster.sarah, roster.jordan]) {
      const refused = await decide(skillId, roster.cookie(account), { item: "template", decision: "no_template" });
      expect(refused.status, account.email).toBe(403);
    }
    expect((await deps.skills.get(skillId))!.intake_ledger).toBeUndefined();
  });

  it("refuses a decision the item does not take, an unknown item, and a published skill", async () => {
    const skillId = await create("Intake Validation Skill");
    const wrong = await decide(skillId, roster.cookie(roster.maya), { item: "guardrails", decision: "declined" });
    expect(wrong.status).toBe(422);
    expect((await wrong.json()).error.code).toBe("intake_decision_invalid");
    expect((await decide(skillId, roster.cookie(roster.maya), { item: "section_sources", decision: "not_applicable" })).status).toBe(422);
    const na = await decide(skillId, roster.cookie(roster.maya), { item: "output_example", decision: "not_applicable" });
    expect(na.status).toBe(200);
    expect(itemOf(await na.json(), "output_example")).toMatchObject({ status: "not_applicable", source: "decision" });
    expect((await decide(skillId, roster.cookie(roster.maya), { item: "colour", decision: "confirmed" })).status).toBe(422);
    expect((await decide(skillId, roster.cookie(roster.maya), { item: "template", decision: "maybe" })).status).toBe(422);

    const skill = await deps.skills.get(skillId);
    await deps.skills.append({ ...skill!, status: "published" }, [], { writeKind: "status_change", createdBy: "" });
    const published = await decide(skillId, roster.cookie(roster.maya), { item: "template", decision: "no_template" });
    expect(published.status).toBe(409);
    expect((await published.json()).error.code).toBe("needs_new_version");
  });
});

describe("the intake state on reads", () => {
  it("is on the skill for its owner, and not for a tester", async () => {
    const skillId = await create("Intake Read Skill");
    const owner = await (await readSkill(request(`/api/skills/${skillId}`, "GET", roster.cookie(roster.maya)), withParams({ skillId }))).json();
    expect(owner.intake.items.map((item: { id: string }) => item.id)).toEqual([
      "document_type", "template", "purpose", "outline", "section_rules", "section_sources", "author_inputs", "conditions",
      "output_example", "guardrails", "does_not_do", "name", "test_inputs",
    ]);
    expect(owner.intake.next).toBe("document_type");

    await decide(skillId, roster.cookie(roster.maya), { item: "template", decision: "no_template" });
    const skill = await deps.skills.get(skillId);
    await deps.skills.append({ ...skill!, status: "mvp-review", testers: [{ email: roster.sarah.email, name: "Sarah Chen", status: "assigned", verdict: "" }] }, [], { writeKind: "tester_assign", createdBy: "" });
    const read = await readSkill(request(`/api/skills/${skillId}`, "GET", roster.cookie(roster.sarah)), withParams({ skillId }));
    expect(read.status).toBe(200);
    const tester = await read.json();
    expect(tester.id).toBe(skillId);
    expect(tester.intake).toBeUndefined();
    expect(tester.intake_ledger).toBeUndefined();
    expect(tester.intake_missing).toEqual([]);
  });

  it("is on the session detail's skill", async () => {
    const started = await (await startSession(request("/api/skill-sessions", "POST", roster.cookie(roster.maya), {}))).json();
    const resumed = await (await resumeSession(request(`/api/skill-sessions/${started.session_id}`, "GET", roster.cookie(roster.maya)), withParams({ sessionId: started.session_id }))).json();
    expect(resumed.skill.intake.next).toBe("document_type");
    // Review is held by every open item it needs and every open item a skill always needs (skills/intake.ts intakeOf).
    expect(resumed.skill.intake.open_for_submit).toEqual(["document_type", "template", "purpose", "outline", "section_rules", "section_sources", "author_inputs", "guardrails", "name"]);
  });

  async function upload(skillId: string, name: string) {
    const form = new FormData();
    form.set("file", new File([new Uint8Array([1, 2, 3])], name));
    form.set("kind", "reference");
    const response = await uploadFile(new Request(`http://localhost/api/skills/${skillId}/files`, { method: "POST", headers: { cookie: roster.cookie(roster.maya), origin: "http://localhost" }, body: form }), withParams({ skillId }));
    return (await response.json()).files[0].id as string;
  }

  describe("accepting a proposal", () => {
    it("applies the proposed name to the record and settles the item", async () => {
      const created = await createSkill(request("/api/skills", "POST", roster.cookie(roster.maya), { name: "Untitled skill", document_type: "Clinical summary" }));
      const skillId = (await created.json()).id as string;
      const before = await (await readSkill(request(`/api/skills/${skillId}`, "GET", roster.cookie(roster.maya)), withParams({ skillId }))).json();
      expect(itemOf(before.intake, "name")).toMatchObject({ status: "proposed", proposal: { value: "Clinical summary" } });
      const state = await (await decide(skillId, roster.cookie(roster.maya), { item: "name", decision: "confirmed" })).json();
      expect(itemOf(state, "name")).toMatchObject({ status: "satisfied", value_summary: "Clinical summary" });
      expect((await deps.skills.get(skillId))!.name).toBe("Clinical summary");
    });

    it("refuses a proposed name another skill already has", async () => {
      await create("Clinical summary");
      const created = await createSkill(request("/api/skills", "POST", roster.cookie(roster.maya), { name: "Untitled skill", document_type: "Clinical summary" }));
      const skillId = (await created.json()).id as string;
      const refused = await decide(skillId, roster.cookie(roster.maya), { item: "name", decision: "confirmed" });
      expect([refused.status, (await refused.json()).error.code]).toEqual([409, "duplicate_name"]);
      expect((await deps.skills.get(skillId))!.intake_ledger ?? []).toEqual([]);
    });

    it("makes the proposed file the template", async () => {
      const skillId = await create("Intake Template Accept Skill");
      const fileId = await upload(skillId, "Template_XY1234.md");
      const state = await (await decide(skillId, roster.cookie(roster.maya), { item: "template", decision: "confirmed" })).json();
      expect(itemOf(state, "template")).toMatchObject({ status: "satisfied", source: "file" });
      expect((await deps.skills.get(skillId))!.files.find((file) => file.id === fileId)).toMatchObject({ kind: "template", stage: "creation" });
    });

    // A skill with sections that do not all match the headings of an unbound Word file, so accepting it as the template
    // leaves the outline proposed once it is read.
    async function withUnboundTemplate(name: string): Promise<string> {
      const skillId = await create(name);
      const form = new FormData();
      form.set("file", new File([exampleDocx()], "Template_XY1234.docx"));
      form.set("kind", "reference");
      await uploadFile(new Request(`http://localhost/api/skills/${skillId}/files`, { method: "POST", headers: { cookie: roster.cookie(roster.maya), origin: "http://localhost" }, body: form }), withParams({ skillId }));
      const rule = (text: string) => `**Expectation:** ${text}
**Sources:** the XY-0001 protocol
**If missing:** Leave a visible placeholder.`;
      const record = (await deps.skills.getCurrent(skillId))!.record;
      const sections = ["Intro", "Safety", "Pharmacokinetics"].map((name) => ({ name, content: rule(`Write ${name}.`), metadata: null }));
      await deps.skills.append({ ...record, sections }, await deps.skills.messages(skillId), { writeKind: "manual_save", createdBy: roster.maya.email });
      forgetTemplateMaps();
      return skillId;
    }

    it("reads the accepted template before it answers: the outline in the response and in the next read agree", async () => {
      const skillId = await withUnboundTemplate("Intake Template Warm Skill");
      const state = await (await decide(skillId, roster.cookie(roster.maya), { item: "template", decision: "confirmed" })).json();
      const detail = await (await readSkill(request(`/api/skills/${skillId}`, "GET", roster.cookie(roster.maya)), withParams({ skillId }))).json();
      expect(itemOf(state, "outline").status).toBe("proposed");
      expect(itemOf(detail.intake, "outline").status).toBe(itemOf(state, "outline").status);
    });

    it("answers 200 and records the decision once when the template cannot be read after the write", async () => {
      const skillId = await withUnboundTemplate("Intake Template Unreadable Skill");
      const read = deps.objects.readBytes.bind(deps.objects);
      deps.objects.readBytes = async (key: string) => {
        if (key.includes("Template_XY1234")) throw new Error("store unavailable");
        return read(key);
      };
      const response = await decide(skillId, roster.cookie(roster.maya), { item: "template", decision: "confirmed" });
      expect(response.status).toBe(200);
      const ledger = (await deps.skills.get(skillId))!.intake_ledger ?? [];
      expect(ledger.filter((entry) => entry.item === "template")).toHaveLength(1);
    });

    it("refuses a draft the chat works out, and a proposal that is not there", async () => {
      const skillId = await create("Intake Draft Refused Skill");
      const draft = await decide(skillId, roster.cookie(roster.maya), { item: "outline", decision: "confirmed" });
      expect([draft.status, (await draft.json()).error]).toMatchObject([422, { code: "intake_decision_invalid", message: expect.stringContaining("in the chat") }]);
      const none = await decide(skillId, roster.cookie(roster.maya), { item: "document_type", decision: "confirmed" });
      expect([none.status, (await none.json()).error.code]).toEqual([422, "intake_decision_invalid"]);
      expect((await decide(skillId, roster.cookie(roster.maya), { item: "guardrails", decision: "confirmed" })).status).toBe(200);
    });

    it("applies a document type proposed from an upload's title, only when the colleague accepts it", async () => {
      const skillId = await create("Intake Upload Type Skill");
      const core = '<?xml version="1.0"?><cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>Monitoring Visit Report</dc:title></cp:coreProperties>';
      const data = zipSync({ ...templateParts([heading(1, "Visit"), p("BodyText", "Study ZZ-0001 visit.")], { noFooter: true }), "docProps/core.xml": strToU8(core) });
      const form = new FormData();
      form.set("file", new File([data], "Visit Example.docx"));
      form.set("kind", "training");
      const uploaded = await uploadFile(new Request(`http://localhost/api/skills/${skillId}/files`, { method: "POST", headers: { cookie: roster.cookie(roster.maya), origin: "http://localhost" }, body: form }), withParams({ skillId }));
      expect((await uploaded.json()).files[0].metadata).toMatchObject({ title: "Monitoring Visit Report", study_ids: ["ZZ-0001"] });
      expect((await deps.skills.get(skillId))!.document_type).toBe("");
      const state = await (await decide(skillId, roster.cookie(roster.maya), { item: "document_type", decision: "confirmed" })).json();
      expect(itemOf(state, "document_type")).toMatchObject({ status: "satisfied", value_summary: "Monitoring visit report" });
      expect((await deps.skills.get(skillId))!.document_type).toBe("Monitoring visit report");
    });
  });
});

const SENTENCE = "The study enrolled adults with a confirmed diagnosis and followed each of them for twenty four weeks after the first dose.";
const exampleDocx = () =>
  zipSync(templateParts([heading(1, "Intro"), heading(1, "Results"), heading(1, "Safety"), ...Array.from({ length: 10 }, (_, at) => p("BodyText", `${SENTENCE} Note ${at}.`))], { noFooter: true }));

describe("upload metadata on read and the output example proposal", () => {
  async function send(skillId: string, name: string): Promise<void> {
    const form = new FormData();
    form.set("file", new File([exampleDocx()], name));
    form.set("kind", "reference");
    const response = await uploadFile(new Request(`http://localhost/api/skills/${skillId}/files`, { method: "POST", headers: { cookie: roster.cookie(roster.maya), origin: "http://localhost" }, body: form }), withParams({ skillId }));
    expect(response.status).toBe(200);
  }
  // The stored record as an older build left it: files with no metadata, and Sarah assigned as a tester.
  async function legacy(skillId: string, over: Partial<SkillRecord> = {}): Promise<void> {
    const row = (await deps.skills.getCurrent(skillId))!;
    const record = { ...structuredClone(row.record), ...over };
    for (const file of record.files) delete file.metadata;
    record.testers = [{ email: roster.sarah.email, name: roster.sarah.name }] as typeof record.testers;
    await deps.skills.append(record, await deps.skills.messages(skillId), { writeKind: "manual_save", createdBy: roster.maya.email });
  }
  const read = (skillId: string, cookie: string) => readSkill(request(`/api/skills/${skillId}`, "GET", cookie), withParams({ skillId }));
  const stored = async (skillId: string) => (await deps.skills.getCurrent(skillId))!.record;
  const withMetadata = async (skillId: string) => (await stored(skillId)).files.filter((file) => file.metadata).length;
  const rowCount = () => (deps.db as MemoryDatabase).rows.get("skill_versions")!.length;

  it("fills the owner's legacy files on read and persists them without a version bump, a tester's read fills none", async () => {
    const skillId = await create("Backfill Owner Skill");
    await send(skillId, "One.docx");
    await send(skillId, "Two.docx");
    await legacy(skillId);
    const before = await stored(skillId);
    expect((await read(skillId, roster.cookie(roster.sarah))).status).toBe(200);
    expect(await withMetadata(skillId)).toBe(0);
    const response = await read(skillId, roster.cookie(roster.maya));
    expect(response.status).toBe(200);
    expect((await response.json()).files.map((file: { metadata?: { heading_count?: number } }) => file.metadata?.heading_count)).toEqual([3, 3]);
    const after = await stored(skillId);
    expect(await withMetadata(skillId)).toBe(2);
    expect([after.version, after.status, after.owner]).toEqual([before.version, before.status, before.owner]);
    expect((deps.db as MemoryDatabase).rows.get("skill_versions")!.at(-1)).toMatchObject({ write_kind: "file_metadata" });
    const rows = rowCount();
    await read(skillId, roster.cookie(roster.maya));
    expect(rowCount()).toBe(rows);
  });

  it("does not backfill for a business administrator whose email equals the owner's", async () => {
    const skillId = await create("Backfill Admin Skill");
    await send(skillId, "One.docx");
    await legacy(skillId);
    const impostor = { ...roster.jordan, email: roster.maya.email };
    await expect(getSkillDetail(deps, impostor, skillId)).resolves.toMatchObject({ id: skillId });
    expect(await withMetadata(skillId)).toBe(0);
    await getSkillDetail(deps, roster.maya, skillId);
    expect(await withMetadata(skillId)).toBe(1);
  });

  it("skips a skill whose lock is held, and fills it on the next read", async () => {
    const skillId = await create("Backfill Locked Skill");
    await send(skillId, "One.docx");
    await legacy(skillId);
    const during = await withSkillLock(skillId, () => read(skillId, roster.cookie(roster.maya)));
    expect(during.status).toBe(200);
    expect(await withMetadata(skillId)).toBe(0);
    await read(skillId, roster.cookie(roster.maya));
    expect(await withMetadata(skillId)).toBe(1);
  });

  it("does not hold the lock while the files are read: a write during the read succeeds and is kept", async () => {
    const skillId = await create("Backfill Concurrent Skill");
    await send(skillId, "One.docx");
    await legacy(skillId);
    const original = deps.objects.readBytes.bind(deps.objects);
    let during: Response | undefined;
    deps.objects.readBytes = async (key: string) => {
      if (key.endsWith("One.docx") && !during) during = await decide(skillId, roster.cookie(roster.maya), { item: "guardrails", decision: "confirmed" });
      return original(key);
    };
    const response = await read(skillId, roster.cookie(roster.maya));
    expect(response.status).toBe(200);
    expect(during?.status).toBe(200);
    const record = await stored(skillId);
    expect(record.files[0].metadata).toBeTruthy();
    expect(record.intake_ledger?.map((entry) => entry.item)).toEqual(["guardrails"]);
    expect((await response.json()).intake).toBeTruthy();
  });

  it("serves the reloaded record when nothing applies after the lock is taken", async () => {
    const skillId = await create("Backfill Stale Skill");
    await send(skillId, "One.docx");
    await legacy(skillId);
    const original = deps.objects.readBytes.bind(deps.objects);
    deps.objects.readBytes = async (key: string) => {
      const data = await original(key);
      if (key.endsWith("One.docx")) await updateSkill(deps, roster.maya, skillId, { description: "Changed while the file was read." });
      return data;
    };
    const record = await (await read(skillId, roster.cookie(roster.maya))).json();
    expect(record.description).toBe("Changed while the file was read.");
  });

  it("accepts the output example once the template item is settled: the file becomes the training file and the decision is recorded; a tester cannot", async () => {
    const skillId = await create("Output Example Skill");
    await send(skillId, "Finished Report.docx");
    await legacy(skillId);
    await decide(skillId, roster.cookie(roster.maya), { item: "template", decision: "no_template" });
    const proposed = await (await read(skillId, roster.cookie(roster.maya))).json();
    expect(itemOf(proposed.intake, "output_example")).toMatchObject({ status: "proposed", proposal: { value: "Finished Report.docx" } });
    expect((await decide(skillId, roster.cookie(roster.sarah), { item: "output_example", decision: "confirmed" })).status).toBe(403);
    expect((await stored(skillId)).files[0].kind).toBe("reference");
    const accepted = await decide(skillId, roster.cookie(roster.maya), { item: "output_example", decision: "confirmed" });
    expect(accepted.status).toBe(200);
    expect(itemOf(await accepted.json(), "output_example")).toMatchObject({ status: "satisfied", source: "file" });
    const record = await stored(skillId);
    expect(record.files[0]).toMatchObject({ kind: "training", stage: "training" });
    expect(record.intake_ledger?.map((entry) => [entry.item, entry.decision])).toEqual([["template", "no_template"], ["output_example", "confirmed"]]);
  });

  it("refuses to accept a template or an example for a sub skill", async () => {
    const skillId = await create("Sub Skill Accept Skill");
    await send(skillId, "Report Template.docx");
    await legacy(skillId, { skill_type: "sub" });
    for (const item of ["template", "output_example"]) {
      const refused = await decide(skillId, roster.cookie(roster.maya), { item, decision: "confirmed" });
      expect([refused.status, (await refused.json()).error.code], item).toEqual([422, "intake_decision_invalid"]);
    }
    expect((await stored(skillId)).files[0].kind).toBe("reference");
  });
});
