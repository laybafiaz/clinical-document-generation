import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { MemoryDatabase } from "@/server/data/memory";
import { makeDeps, setDeps, type Deps } from "@/server/deps";
import { SkillRecord } from "@/shared/api/skills";
import { POST as createSkill } from "../../src/app/api/skills/route";
import { GET as readSkill } from "../../src/app/api/skills/[skillId]/route";
import { POST as submit } from "../../src/app/api/skills/[skillId]/submit/route";
import { POST as decision } from "../../src/app/api/skills/[skillId]/decision/route";
import { POST as testers } from "../../src/app/api/skills/[skillId]/testers/route";
import { POST as complete } from "../../src/app/api/skills/[skillId]/testing/complete/route";
import { POST as verdict } from "../../src/app/api/skills/[skillId]/testing/verdict/route";
import { POST as publication } from "../../src/app/api/skills/[skillId]/publication/route";
import { POST as comment } from "../../src/app/api/skills/[skillId]/comments/route";
import { POST as commentStatus } from "../../src/app/api/skills/[skillId]/comments/[commentId]/route";
import { POST as reply } from "../../src/app/api/skills/[skillId]/comments/[commentId]/reply/route";
import { POST as version } from "../../src/app/api/skills/[skillId]/version/route";
import { testConfig } from "../support/env";
import { request, seedRoster, withParams } from "../support/skills";

let deps: Deps;
let db: MemoryDatabase;
let roster: Awaited<ReturnType<typeof seedRoster>>;
const clock = 1_700_000_000_000;
beforeEach(async () => {
  db = new MemoryDatabase();
  deps = makeDeps(testConfig(), db, { now: () => new Date(clock) });
  roster = await seedRoster(deps);
  setDeps(deps);
});
afterEach(() => setDeps(undefined));

const post = (path: string, cookie: string, body: unknown, params: Record<string, string>, handler: (r: Request, c: { params: Promise<Record<string, string>> }) => Promise<Response>) =>
  handler(request(path, "POST", cookie, body), withParams(params));
const notices = () => (db.rows.get("notifications_versions") ?? []).map((r) => [r.recipient_email, r.title]);
const rows = () => db.rows.get("skill_versions")!;
// The intake items that hold SME review, settled (server/skills/readiness.ts: they block review whatever the flag):
// what it writes, its purpose and its sections, the rules for each section, guardrails and "no template".
const RULED =
  "**Expectation:** Tabulate each dose level from the label.\n**Sources:** the label.\n**If missing:** Leave a visible placeholder.\n";
const settled = () => ({
  document_type: "Dose table",
  description: "Build a dose table skill from the USPI for SRD authors.",
  sections: [{ name: "Dose table", content: RULED }],
  guardrails: "Do not make anything up.",
  intake_ledger: [{ item: "template", decision: "no_template", by: roster.maya.email, at: "" }],
});

describe("the review loop", () => {
  it("runs a skill from an untitled draft through SME testing, publication and a decision, writing the rows and notices on the way", async () => {
    const created = await createSkill(request("/api/skills", "POST", roster.cookie(roster.maya), { name: "Untitled skill 2" }));
    expect((await created.json()).id).toBe("untitled-skill-2");
    await deps.objects.writeText("skills/untitled-skill-2/chat.json", JSON.stringify({ messages: [{ role: "user", text: "Build a dose table skill from the USPI for SRD authors.", created_at: "" }] }), "application/json");
    await deps.objects.writeText("skills/untitled-skill-2/documents/uspi.pdf", "pdf", "application/pdf");
    const draft = await deps.skills.get("untitled-skill-2");
    // Its name and purpose are settled before review (the gate holds them), so the id follows the colleague's name.
    await deps.skills.append(SkillRecord.parse({ ...draft, ...settled(), name: "Build a dose table skill" }), await deps.skills.messages("untitled-skill-2"), { writeKind: "manual_save", createdBy: "" });

    // Assigning testers from a draft promotes it: id renamed from its name, revision file written, SMEs told.
    const shared = await post("/api/skills/untitled-skill-2/testers", roster.cookie(roster.maya), { emails: [roster.sarah.email, roster.sam.email] }, { skillId: "untitled-skill-2" }, testers);
    expect(shared.status).toBe(200);
    const inReview = await shared.json();
    expect(inReview).toMatchObject({ id: "build-a-dose-table-skill", name: "Build a dose table skill", description: "Build a dose table skill from the USPI for SRD authors.", status: "mvp-review", version: "0.2", testers: [{ email: roster.sarah.email, status: "assigned" }, { email: roster.sam.email, status: "assigned" }] });
    expect(await deps.objects.exists("skills/build-a-dose-table-skill/documents/uspi.pdf")).toBe(true);
    expect(await deps.objects.exists("skills/untitled-skill-2/documents/uspi.pdf")).toBe(false);
    expect((await deps.objects.list("skills/build-a-dose-table-skill/")).some((key) => /Buildadosetableskill_v02_\d{8}\.md$/.test(key))).toBe(true);
    expect(rows().filter((r) => r.skill_id === "untitled-skill-2").at(-1)).toMatchObject({ status: "deleted", write_kind: "rename" });
    expect(rows().filter((r) => r.skill_id === "build-a-dose-table-skill").map((r) => r.write_kind)).toEqual(["rename", "manual_save", "tester_assign"]);
    expect(await deps.skills.get("untitled-skill-2")).toBeUndefined();
    expect((await deps.sessions.listFor(roster.maya.email))[0].skillId).toBe("build-a-dose-table-skill");
    expect(notices()).toEqual([[roster.sarah.email, "Testing requested"], [roster.sam.email, "Testing requested"]]);
    expect((await post("/api/skills/build-a-dose-table-skill/testers", roster.cookie(roster.maya), { emails: [] }, { skillId: "build-a-dose-table-skill" }, testers)).status).toBe(422);
    const ghost = await post("/api/skills/build-a-dose-table-skill/testers", roster.cookie(roster.maya), { emails: ["ghost@example.com"] }, { skillId: "build-a-dose-table-skill" }, testers);
    expect([ghost.status, (await ghost.json()).error.message]).toEqual([404, "No user matches ghost@example.com."]);

    // Testing: one pass, one completion without a verdict, then a verdict that sends it back.
    const id = "build-a-dose-table-skill";
    const sarahDone = await post(`/api/skills/${id}/testing/complete`, roster.cookie(roster.sarah), { verdict: "Passed: fine" }, { skillId: id }, complete);
    expect((await sarahDone.json()).messages).toEqual([]); // tester view
    const samDone = await post(`/api/skills/${id}/testing/complete`, roster.cookie(roster.sam), { verdict: "" }, { skillId: id }, complete);
    expect((await samDone.json()).status).toBe("mvp-complete");
    const samVerdict = await post(`/api/skills/${id}/testing/verdict`, roster.cookie(roster.sam), { verdict: "Needs revisions: units" }, { skillId: id }, verdict);
    expect(await samVerdict.json()).toMatchObject({ status: "draft", returned_by: "sme" });
    expect(notices().slice(2)).toEqual([[roster.maya.email, "Passed"], [roster.maya.email, "Testing complete"], [roster.maya.email, "Needs revisions"]]);
    expect((await post(`/api/skills/${id}/testing/complete`, roster.cookie(roster.jordan), { verdict: "" }, { skillId: id }, complete)).status).toBe(409); // closed: not in review

    // A new round keeps the earlier testers. Every SME passes, a test document is attached, and the Business Administrator publishes.
    await post(`/api/skills/${id}/submit`, roster.cookie(roster.maya), undefined, { skillId: id }, submit);
    await post(`/api/skills/${id}/testing/complete`, roster.cookie(roster.sarah), { verdict: "Passed" }, { skillId: id }, complete);
    await post(`/api/skills/${id}/testing/complete`, roster.cookie(roster.sam), { verdict: "Passed" }, { skillId: id }, complete);
    const withDoc = { ...(await deps.skills.get(id))!, iterations: [{ id: "it1", output: "Test document", rules: "", guardrails: "", criteria: "", model: "", generated_by: "", test_inputs: "", input_files: [], created_at: "Today 10:00", generated_for: "" }] };
    await deps.skills.append(withDoc, await deps.skills.messages(id), { writeKind: "iteration", createdBy: "" });
    const noDoc = await post(`/api/skills/${id}/publication`, roster.cookie(roster.maya), { document_id: "" }, { skillId: id }, publication);
    expect([noDoc.status, (await noDoc.json()).error.code]).toEqual([422, "no_document"]);
    const submitted = await post(`/api/skills/${id}/publication`, roster.cookie(roster.maya), { document_id: "it1" }, { skillId: id }, publication);
    expect(await submitted.json()).toMatchObject({ status: "needs-review", publication_document: "it1" });
    expect(notices().at(-1)).toEqual([roster.jordan.email, "Ready for publication"]);
    const asReviewer = await readSkill(request(`/api/skills/${id}`, "GET", roster.cookie(roster.jordan)), withParams({ skillId: id }));
    expect((await asReviewer.json()).iterations[0].output).toBe("Test document");
    expect((await post(`/api/skills/${id}/decision`, roster.cookie(roster.maya), { decision: "publish" }, { skillId: id }, decision)).status).toBe(403);
    const published = await post(`/api/skills/${id}/decision`, roster.cookie(roster.jordan), { decision: "publish" }, { skillId: id }, decision);
    expect(await published.json()).toMatchObject({ status: "published", version: "1.0", approved_by: "Jordan Lee" });
    expect(notices().slice(-3)).toEqual([[roster.maya.email, "Skill approved"], [roster.sarah.email, "New skill available"], [roster.sam.email, "New skill available"]]);
    expect((await deps.sessions.listFor(roster.maya.email))[0].status).toBe("completed");
    const again = await post(`/api/skills/${id}/decision`, roster.cookie(roster.jordan), { decision: "archive" }, { skillId: id }, decision);
    expect([again.status, (await again.json()).error.code]).toEqual([409, "not_pending"]);
  });
  it("sends a returned draft back to its SMEs through submit, starting a new round", async () => {
    await deps.skills.append(SkillRecord.parse({ id: "s", name: "S", owner: roster.maya.email, status: "draft", returned_by: "business-admin", ...settled(), testers: [{ email: roster.sarah.email, name: "Sarah Chen", status: "complete", verdict: "Passed" }] }), [], { writeKind: "manual_save", createdBy: "" });
    const sent = await post("/api/skills/s/submit", roster.cookie(roster.maya), undefined, { skillId: "s" }, submit);
    expect(await sent.json()).toMatchObject({ status: "mvp-review", returned_by: "", testers: [{ status: "assigned", verdict: "" }] });
    expect(notices()).toEqual([]); // submit sends no notice, as before
    expect((await post("/api/skills/s/submit", roster.cookie(roster.sarah), undefined, { skillId: "s" }, submit)).status).toBe(403);
  });
  it("starts a new version without the previous SME round, so testers can be assigned and complete again", async () => {
    const id = "s-version";
    await deps.skills.append(
      SkillRecord.parse({
        id,
        name: "S",
        owner: roster.maya.email,
        status: "published",
        version: "1.0",
        instructions: "Keep the dose table.",
        ...settled(),
        description: "Purpose",
        publication_document: "it1",
        testers: [{ email: roster.sarah.email, name: "Sarah Chen", status: "complete", verdict: "Passed" }],
        iterations: [{ id: "it1", output: "doc" }],
        audit_trail: [{ at_iso: "2026-01-01T00:00:00.000Z", who: "Jordan Lee", text: "Published · S" }],
      }),
      [],
      { writeKind: "status_change", createdBy: "" },
    );
    const opened = await post(`/api/skills/${id}/version`, roster.cookie(roster.maya), {}, { skillId: id }, version);
    expect(await opened.json()).toMatchObject({ status: "draft", version: "1.1", testers: [], publication_document: "" });
    const sent = await post(`/api/skills/${id}/submit`, roster.cookie(roster.maya), undefined, { skillId: id }, submit);
    expect([sent.status, (await sent.json()).error.code]).toEqual([409, "no_testers"]);
    const assigned = await post(`/api/skills/${id}/testers`, roster.cookie(roster.maya), { emails: [roster.sarah.email] }, { skillId: id }, testers);
    expect(await assigned.json()).toMatchObject({ status: "mvp-review", testers: [{ email: roster.sarah.email, status: "assigned", verdict: "" }] });
    const done = await post(`/api/skills/${id}/testing/complete`, roster.cookie(roster.sarah), { verdict: "Passed" }, { skillId: id }, complete);
    expect((await done.json()).status).toBe("mvp-complete");
    const leftover = SkillRecord.parse({
      ...(await deps.skills.get(id))!,
      iterations: [{ id: "it1", output: "doc", generated_for: "1.0" }],
    });
    await deps.skills.append(leftover, await deps.skills.messages(id), { writeKind: "iteration", createdBy: "" });
    const stale = await post(`/api/skills/${id}/publication`, roster.cookie(roster.maya), { document_id: "it1" }, { skillId: id }, publication);
    expect([stale.status, (await stale.json()).error.code]).toEqual([409, "stale_document"]);
  });
  it("blanks a non-publication iteration's output in the decision response, as the reviewer sees it", async () => {
    await deps.skills.append(SkillRecord.parse({ id: "s3", name: "S3", owner: roster.maya.email, status: "needs-review", publication_document: "it1", testers: [{ email: roster.sarah.email, name: "Sarah Chen", status: "complete", verdict: "Passed" }], iterations: [{ id: "it0", output: "Draft output" }] }), [], { writeKind: "manual_save", createdBy: "" });
    const published = await post("/api/skills/s3/decision", roster.cookie(roster.jordan), { decision: "publish" }, { skillId: "s3" }, decision);
    const body = await published.json();
    expect(body).toMatchObject({ status: "published", approved_by: "Jordan Lee" });
    expect(body.iterations[0].output).toBe("");
  });
});

describe("comments", () => {
  it("lets an assigned tester comment on a document, the owner reply and set status, with notices both ways", async () => {
    const id = "s";
    await deps.skills.append(SkillRecord.parse({ id, name: "S", owner: roster.maya.email, status: "mvp-review", testers: [{ email: roster.sarah.email, name: "Sarah Chen" }], iterations: [{ id: "it1", output: "p1\n\n[[PAGE BREAK]]\n\np2", generated_by: "Sarah Chen", generated_by_email: roster.sarah.email }] }), [], { writeKind: "manual_save", createdBy: "" });
    const refused = await post(`/api/skills/${id}/comments`, roster.cookie(roster.sam), { body: "x", iteration_id: "it1" }, { skillId: id }, comment);
    expect([refused.status, (await refused.json()).error.message]).toEqual([403, "Only an assigned tester can comment on a generated document."]);
    expect((await post(`/api/skills/${id}/comments`, roster.cookie(roster.sarah), { body: "  ", iteration_id: "it1" }, { skillId: id }, comment)).status).toBe(422);
    expect((await post(`/api/skills/${id}/comments`, roster.cookie(roster.sarah), { body: "x", iteration_id: "it1", parent_id: "c" }, { skillId: id }, comment)).status).toBe(422);
    const added = await post(`/api/skills/${id}/comments`, roster.cookie(roster.sarah), { body: "Units?", iteration_id: "it1", page: 2, section: "Dose" }, { skillId: id }, comment);
    const commentId = (await added.json()).comments[0].id;
    expect(notices().at(-1)).toEqual([roster.maya.email, "New feedback"]);
    expect((db.rows.get("notifications_versions")!.at(-1) as { body: string }).body).toBe("Sarah Chen commented on Document 1, page 2 (Dose) of S.");
    const replied = await post(`/api/skills/${id}/comments/${commentId}/reply`, roster.cookie(roster.maya), { body: "Fixed.", status: "resolved" }, { skillId: id, commentId }, reply);
    expect((await replied.json()).comments.map((c: { status: string }) => c.status)).toEqual(["resolved", ""]);
    expect(notices().at(-1)).toEqual([roster.sarah.email, "Comment resolved"]);
    expect((await post(`/api/skills/${id}/comments/${commentId}/reply`, roster.cookie(roster.sarah), { body: "no", status: "resolved" }, { skillId: id, commentId }, reply)).status).toBe(403);
    const reopened = await post(`/api/skills/${id}/comments/${commentId}`, roster.cookie(roster.maya), { status: "open" }, { skillId: id, commentId }, commentStatus);
    expect((await reopened.json()).comments[0].status).toBe("open");
    expect(rows().map((r) => r.write_kind)).toEqual(["manual_save", "comment", "comment", "comment"]);
  });
});
