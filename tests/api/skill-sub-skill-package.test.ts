// An orchestration skill's package of sub skills (DF-4): a sub skill made for a section takes the section's
// details with it and is only named by the orchestration skill. It has its own MVP test and review like any skill,
// and one not yet approved when the orchestration skill is published is published with it.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { MemoryDatabase } from "@/server/data/memory";
import { MemoryObjectStore } from "@/server/data/gcs";
import { makeDeps, setDeps, type Deps } from "@/server/deps";
import { MemoryGenAI } from "@/server/genai/vertex";
import { renameSkillId } from "@/server/skills/service";
import { resolveSubSkills } from "@/server/skills/subSkills";
import { SkillRecord } from "@/shared/api/skills";
import { POST as createSub } from "../../src/app/api/skills/[skillId]/sub-skills/route";
import { GET as getSkill, PATCH as updateSkill } from "../../src/app/api/skills/[skillId]/route";
import { POST as assignTesters } from "../../src/app/api/skills/[skillId]/testers/route";
import { POST as decide } from "../../src/app/api/skills/[skillId]/decision/route";
import { testConfig } from "../support/env";
import { request, seedRoster, withParams } from "../support/skills";

let deps: Deps;
let roster: Awaited<ReturnType<typeof seedRoster>>;

beforeEach(async () => {
  deps = makeDeps(testConfig(), new MemoryDatabase(), { objects: new MemoryObjectStore(), genai: new MemoryGenAI() });
  roster = await seedRoster(deps);
  setDeps(deps);
});
afterEach(() => setDeps(undefined));

async function seed(fields: Record<string, unknown> = {}) {
  await deps.skills.append(
    SkillRecord.parse({
      id: "nco", name: "Nonclinical Overview", owner: roster.maya.email, version: "0.2", status: "draft",
      document_type: "Nonclinical Overview", description: "Writes a nonclinical overview.", instructions: "Cite every claim.",
      sections: [
        { name: "Background", content: "**Expectation:** Summarise the programme." },
        { name: "PK table", content: "**Expectation:** Tabulate exposure." },
      ],
      ...fields,
    }),
    [],
    { writeKind: "manual_save", createdBy: "" },
  );
}

// What review needs settled (server/skills/readiness.ts: the intake items that hold SME review block it whatever the
// flag): each section ruled and sourced, guardrails, and "no template" recorded.
const RULES = "\n**Sources:** the study reports.\n**If missing:** Leave a visible placeholder.\n";
const ready = () => ({
  sections: [
    { name: "Background", content: `**Expectation:** Summarise the programme.${RULES}` },
    { name: "PK table", content: `**Expectation:** Tabulate exposure.${RULES}` },
  ],
  guardrails: "Do not make anything up.",
  intake_ledger: [{ item: "template", decision: "no_template", by: roster.maya.email, at: "" }],
});

const create = (cookie: string, index: number, skillId = "nco") =>
  createSub(request(`/api/skills/${skillId}/sub-skills`, "POST", cookie, { section_index: index }), withParams({ skillId }));
const detail = async (skillId: string, cookie = roster.cookie(roster.maya)) => (await getSkill(request(`/api/skills/${skillId}`, "GET", cookie), withParams({ skillId }))).json();

describe("POST /api/skills/{skillId}/sub-skills", () => {
  it("makes a sub skill for the section in the skill's package, names it on the section, and gives it a builder session", async () => {
    await seed();
    const response = await create(roster.cookie(roster.maya), 1);
    expect(response.status).toBe(201);
    const body = await response.json();
    const sub = (await deps.skills.get(body.sub_skill_id))!;
    expect(sub).toMatchObject({
      name: "Nonclinical Overview - PK table", owner: roster.maya.email, skill_type: "sub", kind: "Section", status: "draft", part_of: "nco",
      sections: [{ name: "PK table", content: "**Expectation:** Tabulate exposure." }],
    });
    expect(body.session_id).toBeTruthy();
    // The section's details went to the sub skill: here only its heading and the link remain.
    expect(body.skill.sections[1]).toEqual({ name: "PK table", content: "", metadata: { sub_skill: sub.id } });
    expect(body.skill.sections[0].content).toBe("**Expectation:** Summarise the programme.");
    expect(body.skill.sub_skill_package).toEqual([
      expect.objectContaining({ heading: "2. PK table", skill_id: sub.id, name: sub.name, status: "draft", in_package: true, expectation: "Tabulate exposure." }),
    ]);
    expect((await detail(sub.id)).package_of_name).toBe("Nonclinical Overview");
    // A second sub skill for the same heading gets a name of its own.
    const again = await (await create(roster.cookie(roster.maya), 1)).json();
    expect((await deps.skills.get(again.sub_skill_id))!.name).toBe("Nonclinical Overview - PK table (2)");
  });

  it("is the owner's alone, on an orchestration skill that is not with the Business Administrator or approved", async () => {
    await seed();
    expect((await create(roster.cookie(roster.sam), 1)).status).toBe(403);
    expect((await create(roster.cookie(roster.maya), 9)).status).toBe(404);
    const sub = (await (await create(roster.cookie(roster.maya), 1)).json()).sub_skill_id as string;
    const nested = await create(roster.cookie(roster.maya), 0, sub);
    expect([nested.status, (await nested.json()).error.code]).toEqual([409, "not_orchestration"]);
    await seed({ status: "needs-review" });
    const locked = await create(roster.cookie(roster.maya), 0);
    expect([locked.status, (await locked.json()).error.code]).toEqual([409, "package_locked"]);
  });
});

describe("a section handed to a sub skill", () => {
  const MD = [
    "---", "id: nco", "title: Nonclinical Overview", "status: draft", "---",
    "## Purpose", "", "Writes a nonclinical overview.", "",
    "## 1. Background {#background}", "", "**Expectation:** Summarise the programme.", "",
    "## 2. PK table {#pk-table}", "", "**Expectation:** Tabulate exposure.", "**Sources:** Study reports.", "",
  ].join("\n");

  it("loses its details in the orchestration skill's skill.md, which says who writes it", async () => {
    await seed({ skill_markdown: MD });
    const body = await (await create(roster.cookie(roster.maya), 1)).json();
    const md = (await deps.skills.get("nco"))!.skill_markdown;
    expect(md).toContain("## 1. Background {#background}\n\n**Expectation:** Summarise the programme.");
    expect(md).toContain(`## 2. PK table {#pk-table}\n\nWritten by the sub skill \`${body.sub_skill_id}\`: its expectation, sources and rules apply to this section.`);
    expect(md).not.toContain("Tabulate exposure");
    expect(md).not.toContain("Study reports");
    expect((await detail("nco")).skill_markdown).not.toContain("Tabulate exposure");
  });

  it("is handed to an existing sub skill the same way, and gets that sub skill's details back when the link is removed", async () => {
    await seed({ skill_markdown: MD });
    await deps.skills.append(
      SkillRecord.parse({
        id: "pk-lib", name: "PK Library", owner: roster.maya.email, status: "draft", skill_type: "sub", kind: "Section", instructions: "One row per dose.",
        sections: [{ name: "PK table", content: "**Expectation:** Tabulate exposure by cohort." }],
      }),
      [], { writeKind: "manual_save", createdBy: "" },
    );
    const nco = (await deps.skills.get("nco"))!;
    const linked = nco.sections.map((section, index) => (index === 1 ? { ...section, metadata: { sub_skill: "pk-lib" } } : section));
    const handed = await (await updateSkill(request("/api/skills/nco", "PATCH", roster.cookie(roster.maya), { sections: linked }), withParams({ skillId: "nco" }))).json();
    expect(handed.sections[1]).toEqual({ name: "PK table", content: "", metadata: { sub_skill: "pk-lib" } });
    expect((await deps.skills.get("nco"))!.skill_markdown).not.toContain("Tabulate exposure.");

    const unlinked = handed.sections.map((section: { name: string; content: string }, index: number) => (index === 1 ? { name: section.name, content: section.content } : section));
    const back = await (await updateSkill(request("/api/skills/nco", "PATCH", roster.cookie(roster.maya), { sections: unlinked }), withParams({ skillId: "nco" }))).json();
    expect(back.sections[1]).toEqual({ name: "PK table", content: "**Expectation:** Tabulate exposure by cohort.\n\nRules: One row per dose." });
    const md = (await deps.skills.get("nco"))!.skill_markdown;
    expect(md).toContain("## 2. PK table {#pk-table}\n\n**Expectation:** Tabulate exposure by cohort.\n\nRules: One row per dose.");
    expect(md).not.toContain("Written by the sub skill");
  });
});

describe("a sub skill in a package", () => {
  it("is sent for MVP testing like any skill", async () => {
    await seed(ready());
    const subId = (await (await create(roster.cookie(roster.maya), 1)).json()).sub_skill_id as string;
    expect((await detail(subId)).package_of_name).toBe("Nonclinical Overview");
    const made = (await deps.skills.get(subId))!;
    // A sub skill is held to what it writes, its rules and guardrails before review, never to a template
    // (skills/intake.ts); a sub skill made from a section starts with no document type.
    await deps.skills.append({ ...made, document_type: "PK table", guardrails: ready().guardrails }, await deps.skills.messages(subId), { writeKind: "manual_save", createdBy: "" });
    const sent = await assignTesters(request(`/api/skills/${subId}/testers`, "POST", roster.cookie(roster.maya), { emails: [roster.sarah.email] }), withParams({ skillId: subId }));
    expect(sent.status).toBe(200);
    expect((await sent.json()).status).toBe("mvp-review");
  });

  it("travels to the orchestration skill's SME tester with its skill.md, so they test the orchestration skill knowing what writes the section", async () => {
    await seed(ready());
    const subId = (await (await create(roster.cookie(roster.maya), 1)).json()).sub_skill_id as string;
    const sub = (await deps.skills.get(subId))!;
    await deps.skills.append(
      { ...sub, instructions: "One row per dose.", files: [{ id: "f1", name: "secret-study.pdf", kind: "reference", stage: "creation", content_type: "application/pdf", size: 1, uploaded_by: roster.maya.email }] },
      [], { writeKind: "manual_save", createdBy: "" },
    );
    const shared = await assignTesters(request("/api/skills/nco/testers", "POST", roster.cookie(roster.maya), { emails: [roster.sarah.email] }), withParams({ skillId: "nco" }));
    expect(shared.status).toBe(200);

    const seen = await detail("nco", roster.cookie(roster.sarah));
    expect(seen.sub_skill_package).toHaveLength(1);
    const entry = seen.sub_skill_package[0];
    expect(entry).toMatchObject({ skill_id: subId, in_package: true, artifact_name: expect.stringMatching(/^NonclinicalOverview-PKtable_v\d{2}_\d{8}\.md$/) });
    expect(entry.skill_markdown).toContain("type: sub");
    expect(entry.skill_markdown).toContain("**Expectation:** Tabulate exposure.");
    expect(entry.skill_markdown).toContain("One row per dose.");
    expect(entry.skill_markdown).not.toContain("secret-study.pdf");
    // The tester still cannot open the sub skill itself: it is read with the skill they test.
    expect((await getSkill(request(`/api/skills/${subId}`, "GET", roster.cookie(roster.sarah)), withParams({ skillId: subId }))).status).toBe(403);
  });

  it("keeps another creator's unapproved library sub skill to its owner, but shares an approved one", async () => {
    await seed();
    await deps.skills.append(
      SkillRecord.parse({
        id: "pk-lib", name: "PK Library", owner: roster.sam.email, status: "draft", skill_type: "sub", kind: "Section", instructions: "Still drafting.",
        sections: [{ name: "PK table", content: "**Expectation:** Tabulate exposure by cohort." }],
      }),
      [], { writeKind: "manual_save", createdBy: "" },
    );
    const nco = (await deps.skills.get("nco"))!;
    const linked = nco.sections.map((section, index) => (index === 1 ? { ...section, metadata: { sub_skill: "pk-lib" } } : section));
    const handed = await (await updateSkill(request("/api/skills/nco", "PATCH", roster.cookie(roster.maya), { sections: linked }), withParams({ skillId: "nco" }))).json();
    expect(handed.sub_skill_package[0]).toMatchObject({ in_package: false, skill_markdown: "", artifact_name: "" });

    const lib = (await deps.skills.get("pk-lib"))!;
    await deps.skills.append({ ...lib, status: "published", version: "1.0" }, [], { writeKind: "status_change", createdBy: "" });
    const approved = await detail("nco");
    expect(approved.sub_skill_package[0].skill_markdown).toContain("Still drafting.");
  });

  it("is approved and published with the orchestration skill, and real documents use that version", async () => {
    await seed();
    const subId = (await (await create(roster.cookie(roster.maya), 1)).json()).sub_skill_id as string;
    const sub = (await deps.skills.get(subId))!;
    await deps.skills.append({ ...sub, instructions: "One row per dose." }, [], { writeKind: "manual_save", createdBy: "" });
    const nco = (await deps.skills.get("nco"))!;
    await deps.skills.append({ ...nco, status: "needs-review" }, [], { writeKind: "status_change", createdBy: "" });

    const response = await decide(request("/api/skills/nco/decision", "POST", roster.cookie(roster.jordan), { decision: "publish" }), withParams({ skillId: "nco" }));
    expect(response.status).toBe(200);
    const published = (await deps.skills.get(subId))!;
    expect(published).toMatchObject({ status: "published", version: "1.0", approved_by: "Jordan Lee" });
    expect(published.audit_trail.at(-1)!.text).toBe("Published · Nonclinical Overview - PK table (approved with Nonclinical Overview)");
    const orchestration = (await deps.skills.get("nco"))!;
    expect(orchestration.status).toBe("published");
    expect(Object.values(orchestration.sub_skill_pins ?? {})).toEqual([{ skill_id: subId, version: "1.0" }]);
    const routes = await resolveSubSkills(deps.skills, orchestration, { test: false });
    expect([...routes.values()]).toEqual([expect.objectContaining({ skillId: subId, skillRev: "1.0" })]);
    expect((await response.json()).sub_skill_package[0]).toMatchObject({ status: "published", version: "1.0", in_package: true });
  });

  it("keeps an orchestration skill whose sections hand their writing on from becoming a sub skill", async () => {
    await seed();
    await create(roster.cookie(roster.maya), 1);
    const refused = await updateSkill(request("/api/skills/nco", "PATCH", roster.cookie(roster.maya), { skill_type: "sub" }), withParams({ skillId: "nco" }));
    expect([refused.status, (await refused.json()).error.code]).toEqual([409, "sub_skills_linked"]);
    await seed({ id: "plain" });
    const plain = await updateSkill(request("/api/skills/plain", "PATCH", roster.cookie(roster.maya), { skill_type: "sub" }), withParams({ skillId: "plain" }));
    expect(plain.status).toBe(200);
  });

  it("follows the orchestration skill when its draft id becomes its name's", async () => {
    await seed({ id: "untitled-skill-3" });
    const subId = (await (await create(roster.cookie(roster.maya), 1, "untitled-skill-3")).json()).sub_skill_id as string;
    const orchestration = (await deps.skills.get("untitled-skill-3"))!;
    await renameSkillId(deps, orchestration, "nonclinical-overview", []);
    expect((await deps.skills.get(subId))!.part_of).toBe("nonclinical-overview");
    expect((await detail(subId)).package_of_name).toBe("Nonclinical Overview");
  });
});
