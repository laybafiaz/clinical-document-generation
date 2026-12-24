// The HTTP-level readiness cases, plus the structure family.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { MemoryDatabase } from "@/server/data/memory";
import { MemoryObjectStore } from "@/server/data/gcs";
import { makeDeps, setDeps, type Deps } from "@/server/deps";
import { THRESHOLD } from "@/server/skills/readiness";
import { SkillRecord } from "@/shared/api/skills";
import { POST as createSkill } from "../../src/app/api/skills/route";
import { GET as readSkill, PATCH as patchSkill } from "../../src/app/api/skills/[skillId]/route";
import { GET as readiness } from "../../src/app/api/skills/[skillId]/readiness/route";
import { POST as intake } from "../../src/app/api/skills/[skillId]/intake/route";
import { POST as submit } from "../../src/app/api/skills/[skillId]/submit/route";
import { POST as testers } from "../../src/app/api/skills/[skillId]/testers/route";
import { testConfig } from "../support/env";
import { request, seedRoster, withParams } from "../support/skills";

let db: MemoryDatabase;
let objects: MemoryObjectStore;
let deps: Deps;
let roster: Awaited<ReturnType<typeof seedRoster>>;
const clock = 1_700_000_000_000;

beforeEach(async () => {
  db = new MemoryDatabase();
  objects = new MemoryObjectStore();
  deps = makeDeps(testConfig(), db, { objects, now: () => new Date(clock) });
  roster = await seedRoster(deps);
  setDeps(deps);
});
afterEach(() => setDeps(undefined));

// Swaps the live Deps for one sharing the same database and object store but
// a different config - the test's way of flipping DOCGEN_READINESS_ENFORCE
// mid-test.
function enforce(on: boolean): void {
  deps = makeDeps(testConfig({ readinessEnforced: on }), db, { objects, now: () => new Date(clock) });
  setDeps(deps);
}

const decideIntake = (skillId: string, body: unknown) => intake(request(`/api/skills/${skillId}/intake`, "POST", roster.cookie(roster.maya), body), withParams({ skillId }));
const get = (path: string, cookie: string, params: Record<string, string>) => readiness(request(path, "GET", cookie), withParams(params));
const patch = (path: string, cookie: string, body: unknown, params: Record<string, string>) => patchSkill(request(path, "PATCH", cookie, body), withParams(params));

async function create(cookie: string, name: string, skillType = "Sub Skill"): Promise<string> {
  const created = await createSkill(request("/api/skills", "POST", cookie, { name, skill_type: skillType }));
  expect(created.status).toBe(201);
  return (await created.json()).id;
}

describe("GET /api/skills/{skillId}/readiness", () => {
  it("reports gaps without changing the skill", async () => {
    const skillId = await create(roster.cookie(roster.maya), "Readiness Report Skill");

    const before = await readSkill(request(`/api/skills/${skillId}`, "GET", roster.cookie(roster.maya)), withParams({ skillId }));
    const report = await get(`/api/skills/${skillId}/readiness`, roster.cookie(roster.maya), { skillId });
    expect(report.status).toBe(200);
    const body = await report.json();
    expect(body.ready).toBe(false);
    expect(body.threshold).toBe(THRESHOLD);
    expect(body.enforced).toBe(false);
    expect(body.summary).toContain("against");

    const after = await readSkill(request(`/api/skills/${skillId}`, "GET", roster.cookie(roster.maya)), withParams({ skillId }));
    expect((await after.json()).status).toBe((await before.json()).status);
  });

  it("is not readable by someone who cannot read the skill - read-only is not the same as public", async () => {
    const skillId = await create(roster.cookie(roster.maya), "Readiness Private Skill");
    expect((await readSkill(request(`/api/skills/${skillId}`, "GET", roster.cookie(roster.maya)), withParams({ skillId }))).status).toBe(200);

    // The control: Sarah cannot read the skill itself.
    expect((await readSkill(request(`/api/skills/${skillId}`, "GET", roster.cookie(roster.sarah)), withParams({ skillId }))).status).toBe(403);
    // So she must not be able to read its gap report either.
    const denied = await get(`/api/skills/${skillId}/readiness`, roster.cookie(roster.sarah), { skillId });
    expect(denied.status).toBe(403);

    // The owner still can.
    expect((await get(`/api/skills/${skillId}/readiness`, roster.cookie(roster.maya), { skillId })).status).toBe(200);
  });
});

// A draft whose intake items that hold review are settled (a ruled section, guardrails, "no template" recorded) and
// whose definition score is not ready (a structuring question its instructions leave open), so what the gate decides
// is the score alone; the intake family always blocks and has its own cases below.
async function draftForReview(name: string): Promise<string> {
  const skillId = await create(roster.cookie(roster.maya), name);
  const body = { document_type: "Distribution summary", description: "A purpose, so the definition is complete.", guardrails: "Do not make anything up.", sections: [{ name: "Distribution", content: GOOD }], structuring_questions: [DDI] };
  const patched = await patch(`/api/skills/${skillId}`, roster.cookie(roster.maya), body, { skillId });
  expect(patched.status).toBe(200);
  expect((await decideIntake(skillId, { item: "template", decision: "no_template" })).status).toBe(200);
  return skillId;
}

// A draft sent back with its SMEs kept, which is the only draft /submit accepts.
async function returnToAuthor(skillId: string): Promise<void> {
  const skill = await deps.skills.get(skillId);
  await deps.skills.append({ ...skill!, status: "draft", returned_by: "jordan.lee@example.com" }, await deps.skills.messages(skillId), { writeKind: "manual_save", createdBy: "" });
}

describe("the readiness gate", () => {
  it("keeps the definition score advisory unless enforcement is switched on", async () => {
    const skillId = await draftForReview("Readiness Advisory Skill");

    // Assigning SMEs to a draft is how review starts; an unready skill is let through.
    const shared = await testers(request(`/api/skills/${skillId}/testers`, "POST", roster.cookie(roster.maya), { emails: [roster.sarah.email] }), withParams({ skillId }));
    expect(shared.status).toBe(200);
    expect((await shared.json()).status).toBe("mvp-review");

    // And so is resubmitting a returned draft.
    await returnToAuthor(skillId);
    const submitted = await submit(request(`/api/skills/${skillId}/submit`, "POST", roster.cookie(roster.maya)), withParams({ skillId }));
    expect(submitted.status).toBe(200);
    expect((await submitted.json()).status).toBe("mvp-review");
  });

  it("blocks a skill that is not ready on both routes into review, so neither is a way around the other", async () => {
    const skillId = await draftForReview("Readiness Enforced Skill");
    const sme = { emails: [roster.sarah.email] };

    enforce(true);
    const blocked = await testers(request(`/api/skills/${skillId}/testers`, "POST", roster.cookie(roster.maya), sme), withParams({ skillId }));
    expect(blocked.status).toBe(409);
    expect((await blocked.json()).error).toMatchObject({ code: "not_ready" });
    expect((await deps.skills.get(skillId))!.status).toBe("draft");

    enforce(false);
    const allowed = await testers(request(`/api/skills/${skillId}/testers`, "POST", roster.cookie(roster.maya), sme), withParams({ skillId }));
    expect(allowed.status).toBe(200);

    await returnToAuthor(skillId);
    enforce(true);
    const resubmitted = await submit(request(`/api/skills/${skillId}/submit`, "POST", roster.cookie(roster.maya)), withParams({ skillId }));
    expect(resubmitted.status).toBe(409);
    expect((await resubmitted.json()).error.message).toContain("not ready for review");
  });
});

const GOOD =
  "**Expectation:** Report plasma clearance and steady-state volume of distribution for each species studied, drawing every value from the study report tables.\n" +
  "**Sources:** the pharmacokinetic study reports.\n" +
  "**If missing:** Omit the claim and leave a visible placeholder.\n";

const QUOTED =
  '**Expectation:** Open the section with "The pharmacokinetics were characterised in three species." and then report clearance.\n' +
  "**Sources:** the pharmacokinetic study reports.\n" +
  "**If missing:** Omit the claim.\n";

const DDI = "Should a Victim DDI section be included?";

// The intake items that hold review are settled here (what it writes and its purpose, guardrails, "no template"
// recorded), so these cases
// describe the definition families alone; the intake family has its own cases below.
async function withSections(name: string, sections: unknown, extra: Record<string, unknown> = {}): Promise<string> {
  const skillId = await create(roster.cookie(roster.maya), name);
  const patched = await patch(`/api/skills/${skillId}`, roster.cookie(roster.maya), { sections, document_type: "Distribution summary", description: "Summarises distribution.", guardrails: "Do not make anything up.", ...extra }, { skillId });
  expect(patched.status).toBe(200);
  const decided = await decideIntake(skillId, { item: "template", decision: "no_template" });
  expect(decided.status).toBe(200);
  return skillId;
}

async function readinessOf(skillId: string): Promise<Record<string, unknown>> {
  const response = await get(`/api/skills/${skillId}/readiness`, roster.cookie(roster.maya), { skillId });
  expect(response.status).toBe(200);
  return response.json();
}

describe("the structure family", () => {
  it("is scored once a skill carries its structuring questions", async () => {
    const skillId = await withSections("Structure Scored", [{ name: "Distribution", content: GOOD }]);
    expect("structure" in ((await readinessOf(skillId)).families as Record<string, unknown>)).toBe(false);

    await patch(`/api/skills/${skillId}`, roster.cookie(roster.maya), { structuring_questions: [DDI] }, { skillId });
    expect("structure" in ((await readinessOf(skillId)).families as Record<string, unknown>)).toBe(true);
  });

  it("disqualifies a skill that otherwise passes when a structuring question goes unanswered", async () => {
    const skillId = await withSections("Structure Disqualifies", [{ name: "Distribution", content: GOOD }]);
    const before = await readinessOf(skillId);
    expect(before.ready).toBe(true);

    await patch(`/api/skills/${skillId}`, roster.cookie(roster.maya), { structuring_questions: [DDI] }, { skillId });
    const after = await readinessOf(skillId);

    expect(after.ready).toBe(false);
    expect(after.score).toBeLessThan(before.score as number);
    expect((after.gaps as { family: string }[]).map((gap) => gap.family)).toEqual(["structure"]);
    expect((after.gaps as { where: string }[])[0].where).toBe(DDI);
  });

  it("closes the gap when the skill answers the question in its instructions", async () => {
    const skillId = await withSections("Structure Answered", [{ name: "Distribution", content: GOOD }], { structuring_questions: [DDI] });
    expect((await readinessOf(skillId)).ready).toBe(false);

    await patch(`/api/skills/${skillId}`, roster.cookie(roster.maya), { instructions: "Include a victim DDI section only when a clinical drug interaction study exists; otherwise omit it." }, { skillId });
    const report = await readinessOf(skillId);
    expect(report.ready).toBe(true);
    expect(report.gap_count).toBe(0);
    expect(report.families).toMatchObject({ structure: { passed: 1, total: 1 } });
  });

  it("lets a verbatim gap be closed through the same edit path that raised it", async () => {
    const skillId = await withSections("Verbatim Closable", [{ name: "Distribution", content: QUOTED }]);
    expect((await readinessOf(skillId)).gaps as { family: string }[]).toEqual(expect.arrayContaining([expect.objectContaining({ family: "verbatim" })]));

    const updated = await patch(`/api/skills/${skillId}`, roster.cookie(roster.maya), { verbatim_text: "The pharmacokinetics were characterised in three species." }, { skillId });
    expect(updated.status).toBe(200);
    const report = await readinessOf(skillId);
    expect((report.gaps as { family: string }[]).some((gap) => gap.family === "verbatim")).toBe(false);
  });
});

// Not transcribed: test_the_questions_survive_a_round_trip. `structuring_questions`
// is a plain field in SKILL_FIELDS (lifecycle.ts) and round-trips through PATCH
// like every other field there; it carries no readiness-specific behaviour, and
// the four tests above already patch and re-read it repeatedly.

describe("the intake family", () => {
  it("names each intake item that still holds review, and closes on the colleague's own words and decisions", async () => {
    // An orchestration skill: a sub skill is never held to a template (its own case below).
    const skillId = await create(roster.cookie(roster.maya), "Intake Family Skill", "orchestration");
    const defined = { document_type: "Distribution summary", description: "Summarises distribution." };
    await patch(`/api/skills/${skillId}`, roster.cookie(roster.maya), { ...defined, sections: [{ name: "Distribution", content: GOOD }] }, { skillId });
    const open = await readinessOf(skillId);
    expect(open.ready).toBe(false);
    // Nine items hold review: the five needed before it and the four every skill needs (what it writes, its purpose,
    // its sections, its name). Two are open.
    expect(open.families).toMatchObject({ intake: { passed: 7, total: 9 } });
    expect((open.gaps as { family: string; where: string }[]).filter((gap) => gap.family === "intake").map((gap) => gap.where)).toEqual(["template", "must-not-do rules"]);

    // A guardrail in the colleague's own words, with none of the phrases the old intake looked for.
    await patch(`/api/skills/${skillId}`, roster.cookie(roster.maya), { guardrails: "Do not make anything up." }, { skillId });
    await decideIntake(skillId, { item: "template", decision: "no_template" });
    const settled = await readinessOf(skillId);
    expect(settled.ready).toBe(true);
    expect(settled.families).toMatchObject({ intake: { passed: 9, total: 9 } });
  });

  it("refuses review while an item is open, with enforcement off, naming it, and lets a skill with no template through once that is recorded", async () => {
    const skillId = await create(roster.cookie(roster.maya), "Intake Gate Skill", "orchestration");
    await patch(`/api/skills/${skillId}`, roster.cookie(roster.maya), { document_type: "Distribution summary", description: "A purpose.", guardrails: "Do not make anything up.", sections: [{ name: "Distribution", content: GOOD }] }, { skillId });
    const sme = { emails: [roster.sarah.email] };

    // DOCGEN_READINESS_ENFORCE is off (the test config's default): the intake family blocks regardless.
    expect(deps.config.readinessEnforced).toBe(false);
    const blocked = await testers(request(`/api/skills/${skillId}/testers`, "POST", roster.cookie(roster.maya), sme), withParams({ skillId }));
    expect(blocked.status).toBe(409);
    const error = (await blocked.json()).error;
    expect(error).toMatchObject({ code: "not_ready", details: { intake: ["template"] } });
    expect(error.message).toContain("Still to settle: template.");

    await decideIntake(skillId, { item: "template", decision: "no_template" });
    const allowed = await testers(request(`/api/skills/${skillId}/testers`, "POST", roster.cookie(roster.maya), sme), withParams({ skillId }));
    expect(allowed.status).toBe(200);
  });

  it("holds a returned draft's resubmission while an item is open, as it holds assigning SMEs", async () => {
    const skillId = await create(roster.cookie(roster.maya), "Intake Resubmit Skill", "orchestration");
    await patch(`/api/skills/${skillId}`, roster.cookie(roster.maya), { document_type: "Distribution summary", description: "A purpose.", sections: [{ name: "Distribution", content: GOOD }] }, { skillId });
    const skill = await deps.skills.get(skillId);
    const returned = SkillRecord.parse({ ...skill, status: "draft", returned_by: "jordan.lee@example.com", testers: [{ email: roster.sarah.email, name: "Sarah Chen", status: "complete", verdict: "Passed" }] });
    await deps.skills.append(returned, await deps.skills.messages(skillId), { writeKind: "manual_save", createdBy: "" });

    const blocked = await submit(request(`/api/skills/${skillId}/submit`, "POST", roster.cookie(roster.maya)), withParams({ skillId }));
    expect(blocked.status).toBe(409);
    const error = (await blocked.json()).error;
    expect(error).toMatchObject({ code: "not_ready", details: { intake: ["template", "guardrails"] } });
    expect(error.message).toContain("Still to settle: template, must-not-do rules.");
    expect((await deps.skills.get(skillId))!.status).toBe("draft");
  });

  it("never holds a sub skill to a template, and the page shows the item as not applying", async () => {
    const skillId = await create(roster.cookie(roster.maya), "PK Table Sub Skill");
    await patch(`/api/skills/${skillId}`, roster.cookie(roster.maya), { document_type: "PK table", description: "Writes the PK table.", guardrails: "Do not make anything up.", sections: [{ name: "PK table", content: GOOD }] }, { skillId });
    const detail = await (await readSkill(request(`/api/skills/${skillId}`, "GET", roster.cookie(roster.maya)), withParams({ skillId }))).json();
    expect(detail.skill_type).toBe("sub");
    expect(detail.intake.items.filter((item: { id: string }) => ["template", "output_example", "test_inputs"].includes(item.id)).map((item: { status: string }) => item.status)).toEqual(["not_applicable", "not_applicable", "not_applicable"]);
    expect(detail.intake.open_for_submit).toEqual([]);
    const sent = await testers(request(`/api/skills/${skillId}/testers`, "POST", roster.cookie(roster.maya), { emails: [roster.sarah.email] }), withParams({ skillId }));
    expect(sent.status).toBe(200);
  });

  it("holds review on what every skill needs: an orchestration skill with its sections handed out still needs what it writes, a purpose and a name", async () => {
    const skillId = await create(roster.cookie(roster.maya), "Untitled skill", "orchestration");
    const handedOut = [{ name: "PK table", content: "", metadata: { sub_skill: "pk-table-sub-skill" } }];
    await patch(`/api/skills/${skillId}`, roster.cookie(roster.maya), { guardrails: "Do not make anything up.", sections: handedOut }, { skillId });
    expect((await decideIntake(skillId, { item: "template", decision: "no_template" })).status).toBe(200);
    const blocked = await testers(request(`/api/skills/${skillId}/testers`, "POST", roster.cookie(roster.maya), { emails: [roster.sarah.email] }), withParams({ skillId }));
    expect(blocked.status).toBe(409);
    expect((await blocked.json()).error.details.intake).toEqual(["document_type", "purpose", "name"]);
  });

  it("refuses a skill that is not a draft as before (not_draft), whatever its intake", async () => {
    for (const status of ["needs-review", "published", "mvp-review"]) {
      const skillId = await create(roster.cookie(roster.maya), `Intake Status Skill ${status}`, "orchestration");
      const skill = await deps.skills.get(skillId);
      await deps.skills.append(SkillRecord.parse({ ...skill, status }), [], { writeKind: "manual_save", createdBy: "" });
      const refused = await submit(request(`/api/skills/${skillId}/submit`, "POST", roster.cookie(roster.maya)), withParams({ skillId }));
      expect([refused.status, (await refused.json()).error.code]).toEqual([409, "not_draft"]);
    }
  });

  it("reads the chat as the page does: a prompt the latest reply holds for a yes keeps the author's inputs open, on the page and at the gate", async () => {
    const skillId = await create(roster.cookie(roster.maya), "Intake Held Prompt Skill", "orchestration");
    await patch(`/api/skills/${skillId}`, roster.cookie(roster.maya), { document_type: "Distribution summary", description: "A purpose.", guardrails: "Do not make anything up.", sections: [{ name: "Distribution", content: GOOD }] }, { skillId });
    await decideIntake(skillId, { item: "template", decision: "no_template" });
    const held = { id: "a1-t1:pc-1", field: "structuring_question", section: "", from: "", to: "Is this an amendment?", reason: "You asked for it.", status: "open" };
    const messages = [
      { role: "user", text: "Also ask whether this is an amendment.", created_at: "" },
      { role: "assistant", text: "Shall I ask the author that?", created_at: "", pending_confirmations: [held] },
    ];
    await deps.skills.append((await deps.skills.get(skillId))!, messages, { writeKind: "chat", createdBy: "" });

    const detail = await (await readSkill(request(`/api/skills/${skillId}`, "GET", roster.cookie(roster.maya)), withParams({ skillId }))).json();
    expect(detail.intake.open_for_submit).toEqual(["author_inputs"]);
    const blocked = await testers(request(`/api/skills/${skillId}/testers`, "POST", roster.cookie(roster.maya), { emails: [roster.sarah.email] }), withParams({ skillId }));
    expect(blocked.status).toBe(409);
    expect((await blocked.json()).error.details.intake).toEqual(detail.intake.open_for_submit);
    expect((await readinessOf(skillId)).ready).toBe(false);
  });

  it("keeps the author's inputs open while a card can still answer an earlier reply's prompt, and a typed message closes it", async () => {
    const skillId = await create(roster.cookie(roster.maya), "Intake Carded Prompt Skill", "orchestration");
    await patch(`/api/skills/${skillId}`, roster.cookie(roster.maya), { document_type: "Distribution summary", description: "A purpose.", guardrails: "Do not make anything up.", sections: [{ name: "Distribution", content: GOOD }] }, { skillId });
    await decideIntake(skillId, { item: "template", decision: "no_template" });
    const held = { id: "a1-t1:pc-1", field: "structuring_question", section: "", from: "", to: "Is this an amendment?", reason: "You asked for it.", status: "open" };
    const named = { id: "a1-t1:pc-2", field: "structuring_question", section: "", from: "", to: "Which market?", reason: "You asked for it.", status: "accepted" };
    const carded = [
      { role: "user", text: "Ask about amendments and markets.", created_at: "" },
      { role: "assistant", text: "Shall I ask the author these?", created_at: "", pending_confirmations: [held, named] },
      { role: "user", text: 'Accepted: ask the author "Which market?" before drafting.', created_at: "", kind: "answer" },
      { role: "assistant", text: "Added the question.", created_at: "" },
    ];
    const save = async (messages: unknown[]) => deps.skills.append((await deps.skills.get(skillId))!, messages as never, { writeKind: "chat", createdBy: "" });
    const page = async () => (await (await readSkill(request(`/api/skills/${skillId}`, "GET", roster.cookie(roster.maya)), withParams({ skillId }))).json()).intake;
    const sendForReview = () => testers(request(`/api/skills/${skillId}/testers`, "POST", roster.cookie(roster.maya), { emails: [roster.sarah.email] }), withParams({ skillId }));

    await save(carded);
    expect((await page()).open_for_submit).toEqual(["author_inputs"]);
    const blocked = await sendForReview();
    expect(blocked.status).toBe(409);
    expect((await blocked.json()).error.details.intake).toEqual(["author_inputs"]);

    // A typed message ends what a card can answer: the earlier prompt no longer holds review.
    await save([...carded, { role: "user", text: "Use a formal tone.", created_at: "" }, { role: "assistant", text: "Sure.", created_at: "" }]);
    expect((await page()).open_for_submit).toEqual([]);
    expect((await sendForReview()).status).toBe(200);
  });
});
