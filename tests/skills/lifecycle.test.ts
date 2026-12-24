import { describe, expect, it } from "vitest";
import {
  addComment, applyUpdate, assignTesters, bumpMinorVersion, completeTest, decideSkill, newSkill, nowLabel, pageCount, recordVerdict, replyToComment,
  restoreVersion, setCommentStatus, skillDefinitionChanged, slugify, startNewVersion, submitForPublication, submitSkill, testingPassed, uniqueId,
} from "@/server/skills/lifecycle";
import { SkillRecord } from "@/shared/api/skills";

const now = new Date("2026-10-01T10:42:00Z");
const maya = { email: "maya.patel@example.com", name: "Maya Patel" };
const sarah = { email: "sarah.chen@example.com", name: "Sarah Chen" };
const sam = { email: "sam.nguyen@example.com", name: "Sam Nguyen" };
const draft = (over: Record<string, unknown> = {}) => SkillRecord.parse({ id: "dose-table-review", name: "Dose Table Review", owner: maya.email, description: "D", instructions: "I", ...over });
const code = (fn: () => unknown) => {
  try {
    fn();
  } catch (error) {
    return [(error as { status: number }).status, (error as { code: string }).code, (error as Error).message];
  }
  return "no error";
};

describe("creating and updating", () => {
  it("slugs ids, numbers collisions, and starts a draft with the previous defaults", () => {
    expect(slugify("Dose: Table / Review!")).toBe("dose-table-review");
    expect(slugify("???")).toBe("untitled");
    expect(uniqueId("dose", ["dose", "dose-2"])).toBe("dose-3");
    const skill = newSkill({ name: "Untitled skill 3", owner: maya.email }, [], now);
    expect(skill).toMatchObject({ id: "untitled-skill-3", status: "draft", version: "0.1", model: "demo", kind: "Orchestrator", missing_fields: ["name", "description", "instructions"], conversation_summary: "New skill session" });
    const imported = newSkill({ name: "Imported", owner: maya.email, import_provenance: { source_version: "4" } }, [], now);
    expect(imported.audit_trail).toEqual([{ at_iso: "2026-10-01T10:42:00.000Z", who: maya.email, text: "Imported (source version 4) · Imported" }]);
  });
  it("applies only the fields that were sent, and a new name clears the duplicate markers", () => {
    const skill = draft({ name_conflict: "x", duplicate_of: "y", guardrails: "keep" });
    const next = applyUpdate(skill, { name: "New", description: "ND", skill_type: "sub", kind: "Section", restrict_sources: true });
    expect(next).toMatchObject({ name: "New", description: "ND", skill_type: "sub", kind: "Section", restrict_sources: true, guardrails: "keep", name_conflict: "", duplicate_of: "" });
    expect(skill.name).toBe("Dose Table Review"); // the input is not mutated
  });
  it("formats the previous backend's time label and page count", () => {
    expect(nowLabel(now)).toBe("Today 10:42");
    expect(pageCount("")).toBe(1);
    expect(pageCount("a\n\n[[PAGE BREAK]]\n\nb\n\n[[PAGE BREAK]]\n\n")).toBe(2);
  });
});

describe("SME testing", () => {
  it("assigns testers from a draft as a new round, from review as an addition, and refuses duplicates and other states", () => {
    const first = assignTesters(draft({ returned_by: "sme", testers: [{ email: sam.email, name: sam.name, status: "complete", verdict: "Needs revisions" }] }), [sarah], maya.name, now);
    expect(first.skill).toMatchObject({ status: "mvp-review", returned_by: "" });
    expect(first.skill.testers.map((t) => t.email)).toEqual([sam.email, sarah.email]);
    expect(first.skill.testers.every((t) => t.status === "assigned" && t.verdict === "")).toBe(true);
    expect((first.skill as { test_rounds?: { round: number }[] }).test_rounds?.[0]?.round).toBe(1);
    expect(first.newcomers).toHaveLength(1);
    expect(first.skill.audit_trail.at(-1)).toMatchObject({ who: maya.name, text: "Shared for SME test · Dose Table Review" });
    const added = assignTesters(first.skill, [{ email: "jordan.lee@example.com", name: "Jordan Lee" }], maya.name, now);
    expect(added.skill.testers.map((t) => t.email)).toEqual([sam.email, sarah.email, "jordan.lee@example.com"]);
    expect(code(() => assignTesters(added.skill, [{ email: "SARAH.CHEN@example.com", name: "" }], maya.name, now))).toEqual([409, "duplicate_tester", "SARAH.CHEN@example.com is already assigned to test this skill."]);
    expect(code(() => assignTesters(draft({ status: "published" }), [sarah], maya.name, now))).toEqual([409, "testers_closed", "Testers can be assigned while the skill is a draft or in SME testing."]);
    expect(assignTesters(draft({ status: "mvp-complete", testers: [{ email: sarah.email }] }), [sam], maya.name, now).skill.status).toBe("mvp-review");
  });
  it("completes a test, closes testing when everyone is done, and sends the skill back when an outcome is not a pass", () => {
    const inReview = assignTesters(draft(), [sarah, sam], maya.name, now).skill;
    const one = completeTest(inReview, sarah.email, "Passed: looks right", now);
    expect(one).toMatchObject({ status: "mvp-review", testers: [{ email: sarah.email, status: "complete", verdict: "Passed: looks right" }, { email: sam.email, status: "assigned" }] });
    expect(code(() => completeTest(one, sarah.email, "", now))).toEqual([409, "already_complete", "Testing is already complete."]);
    expect(code(() => completeTest(one, "nobody@example.com", "", now))).toEqual([403, "not_tester", "Only an assigned tester can complete this test."]);
    const waiting = completeTest(one, sam.email, "", now); // no verdict yet: review complete, waiting on the outcome
    expect(waiting.status).toBe("mvp-complete");
    expect(testingPassed(waiting)).toBe(false);
    const back = recordVerdict(waiting, sam.email, "Needs revisions: table misses units", now);
    expect(back).toMatchObject({ status: "draft", returned_by: "sme" });
    expect(back.audit_trail.at(-1)?.text).toBe("Sent back for revisions · Dose Table Review");
    const passed = recordVerdict(waiting, sam.email, "pass", now);
    expect([passed.status, testingPassed(passed)]).toEqual(["mvp-complete", true]);
    expect(code(() => recordVerdict(passed, sam.email, "", now))).toEqual([422, "verdict_required", "A verdict is required."]);
    expect(code(() => recordVerdict(draft(), sam.email, "x", now))).toEqual([409, "testing_closed", "Testing is closed for this skill."]);
    expect(code(() => completeTest(draft(), sam.email, "x", now))).toEqual([409, "testing_closed", "Testing is closed for this skill."]);
  });
});

describe("review and decisions", () => {
  const ready = () => draft({ status: "mvp-complete", testers: [{ email: sarah.email, name: sarah.name, status: "complete", verdict: "Passed" }], iterations: [{ id: "it1", output: "doc" }] });
  it("submits for publication only with every pass and an attached test document", () => {
    const submitted = submitForPublication(ready(), maya.name, "it1", now);
    expect(submitted).toMatchObject({ status: "needs-review", publication_document: "it1" });
    expect(submitted.audit_trail.at(-1)?.text).toBe("Submitted for publication · Dose Table Review");
    expect(code(() => submitForPublication(ready(), maya.name, "nope", now))).toEqual([422, "no_document", "Attach a generated test document for the Business Administrator."]);
    expect(code(() => submitForPublication(draft({ status: "mvp-review" }), maya.name, "it1", now))).toEqual([409, "not_ready", "Finish SME testing before submitting the skill for review."]);
    const notPassed = { ...ready(), testers: [{ email: sarah.email, name: sarah.name, status: "complete", verdict: "Needs revisions" }] };
    expect(code(() => submitForPublication(notPassed, maya.name, "it1", now))).toEqual([409, "not_passed", "Every SME must pass the skill before you submit it for review."]);
  });
  it("decides a submitted skill and refuses everything else", () => {
    const submitted = submitForPublication(ready(), maya.name, "it1", now);
    const published = decideSkill(submitted, "publish", "Jordan Lee", now);
    expect(published).toMatchObject({ status: "published", approved_by: "Jordan Lee", version: "1.0" });
    expect(published.audit_trail.at(-1)?.text).toBe("Published · Dose Table Review");
    expect(decideSkill(submitted, "reject", "Jordan Lee", now)).toMatchObject({ status: "draft", returned_by: "business-admin" });
    expect(decideSkill(submitted, "archive", "Jordan Lee", now).status).toBe("archived");
    expect(code(() => decideSkill(submitted, "approve", "J", now))).toEqual([422, "invalid_decision", "Decision must be publish, reject, or archive."]);
    expect(code(() => decideSkill(ready(), "publish", "J", now))).toEqual([409, "not_pending", "Only a skill its creator has submitted for publication, after MVP review, can be published, rejected, or archived."]);
  });
  it("gives each approval the next whole number, and an unapproved edit only the decimal", () => {
    const skill = draft({ status: "needs-review", audit_trail: [{ at_iso: "2026-01-01T00:00:00.000Z", who: "Jordan Lee", text: "Published · Dose Table Review" }] });
    const published = decideSkill(skill, "publish", "Jordan Lee", now);
    expect(published.version).toBe("2.0");
    const opened = startNewVersion(published, maya.name, now);
    expect(opened).toMatchObject({ status: "draft", version: "2.1" });
    expect(opened.audit_trail.at(-1)?.text).toBe("New version 2.1 · Dose Table Review");
    expect(bumpMinorVersion("0.1")).toBe("0.2");
    expect(bumpMinorVersion(opened.version)).toBe("2.2");
    expect(bumpMinorVersion("1.1")).toBe("1.2");
    expect(bumpMinorVersion("1")).toBe("0.2");
    expect(bumpMinorVersion("10")).toBe("0.11");
    expect(bumpMinorVersion("1", "published")).toBe("1.1");
    expect(code(() => startNewVersion(opened, maya.name, now))).toEqual([409, "not_published", "Only an approved skill can start a new version."]);
    const approvedAgain = decideSkill({ ...opened, status: "needs-review" }, "publish", "Jordan Lee", now);
    expect(approvedAgain.version).toBe("3.0");
    const same = applyUpdate(draft({ version: "0.2" }), { description: "D" });
    expect(skillDefinitionChanged(draft({ version: "0.2" }), same)).toBe(false);
    const edited = applyUpdate(draft({ version: "0.2" }), { description: "Updated purpose" });
    expect(skillDefinitionChanged(draft({ version: "0.2" }), edited)).toBe(true);
  });
  it("clears testers, verdicts, and the publication document so the new version can be retested", () => {
    const published = draft({
      status: "published",
      version: "1.0",
      publication_document: "it1",
      testers: [{ email: sarah.email, name: sarah.name, status: "complete", verdict: "Passed" }],
      iterations: [{ id: "it1", output: "doc" }],
      audit_trail: [{ at_iso: "2026-01-01T00:00:00.000Z", who: "Jordan Lee", text: "Published · Dose Table Review" }],
    });
    const opened = startNewVersion(published, maya.name, now);
    expect(opened).toMatchObject({ status: "draft", version: "1.1", testers: [], publication_document: "", returned_by: "", iterations: [], comments: [] });
    expect(code(() => submitSkill(opened, maya.name, now))).toEqual([409, "no_testers", "Choose SME reviewers first. A skill goes to the Business Administrator only after MVP review."]);
    const assigned = assignTesters(opened, [sarah], maya.name, now).skill;
    expect(assigned).toMatchObject({ status: "mvp-review", testers: [{ email: sarah.email, status: "assigned", verdict: "" }] });
    const done = completeTest(assigned, sarah.email, "Passed", now);
    expect(done.status).toBe("mvp-complete");
    const withDoc = SkillRecord.parse({ ...done, iterations: [{ id: "it2", output: "doc", generated_for: done.version }] });
    expect(submitForPublication(withDoc, maya.name, "it2", now).status).toBe("needs-review");
  });
  it("refuses a test document from the previous approved version", () => {
    const published = draft({
      status: "published",
      version: "1.0",
      testers: [{ email: sarah.email, name: sarah.name, status: "complete", verdict: "Passed" }],
      iterations: [{ id: "it1", output: "doc", generated_for: "0.3" }],
      audit_trail: [{ at_iso: "2026-01-01T00:00:00.000Z", who: "Jordan Lee", text: "Published · Dose Table Review" }],
    });
    const opened = startNewVersion(published, maya.name, now);
    const leftover = (generatedFor: string) => SkillRecord.parse({
      ...opened,
      status: "mvp-complete",
      testers: [{ email: sarah.email, name: sarah.name, status: "complete", verdict: "Passed" }],
      iterations: [{ id: "it1", output: "doc", generated_for: generatedFor }],
    });
    expect(code(() => submitForPublication(leftover("1.0"), maya.name, "it1", now))).toEqual([409, "stale_document", "Generate a new test document for this version before submitting it for review."]);
    expect(submitForPublication(leftover(opened.version), maya.name, "it1", now).status).toBe("needs-review");
  });
  it("does not write 1.0 again when a published skill has no Published audit lines", () => {
    const published = draft({ status: "published", version: "2.0", audit_trail: [] });
    const opened = startNewVersion(published, maya.name, now);
    expect(opened.version).toBe("2.1");
    const approved = decideSkill({ ...opened, status: "needs-review" }, "publish", "Jordan Lee", now);
    expect(approved.version).toBe("3.0");
    const first = decideSkill(draft({ status: "needs-review", version: "1" }), "publish", "Jordan Lee", now);
    expect(first.version).toBe("1.0");
    expect(startNewVersion(draft({ status: "published", version: "1" }), maya.name, now).version).toBe("1.1");
    expect(decideSkill(draft({ status: "needs-review", version: bumpMinorVersion("10") }), "publish", "Jordan Lee", now).version).toBe("1.0");
  });
  it("sends a draft with testers to SME review and starts a new round when it had been returned", () => {
    const returned = draft({ returned_by: "business-admin", testers: [{ email: sarah.email, name: sarah.name, status: "complete", verdict: "Passed" }] });
    const sent = submitSkill(returned, maya.name, now);
    expect(sent).toMatchObject({ status: "mvp-review", returned_by: "", testers: [{ status: "assigned", verdict: "" }] });
    expect((sent as { test_rounds?: unknown[] }).test_rounds).toHaveLength(1);
    expect(code(() => submitSkill(draft(), maya.name, now))).toEqual([409, "no_testers", "Choose SME reviewers first. A skill goes to the Business Administrator only after MVP review."]);
    expect(code(() => submitSkill(draft({ status: "published", testers: [{ email: "x" }] }), maya.name, now))).toEqual([409, "not_draft", "Only a draft skill can be sent for review."]);
  });
});

describe("comments", () => {
  const withDoc = () => draft({ iterations: [{ id: "it1", output: "p1\n\n[[PAGE BREAK]]\n\np2" }] });
  it("anchors a comment to a document page, numbers the document, and refuses bad anchors", () => {
    const { skill, documentIndex } = addComment(withDoc(), sarah, { body: "Units?", iterationId: "it1", page: 2, section: "  Dose   table " }, now);
    expect(documentIndex).toBe(1);
    expect(skill.comments[0]).toMatchObject({ author_email: sarah.email, author_name: sarah.name, body: "Units?", status: "open", parent_id: "", iteration_id: "it1", page: 2, section: "Dose table", created_at: "Today 10:42" });
    expect(code(() => addComment(withDoc(), sarah, { body: "x", iterationId: "", page: 0, section: "" }, now))).toEqual([422, "missing_iteration", "Choose the generated document this comment belongs to."]);
    expect(code(() => addComment(withDoc(), sarah, { body: "x", iterationId: "zz", page: 0, section: "" }, now))).toEqual([422, "unknown_iteration", "That generated document was not found."]);
    expect(code(() => addComment(withDoc(), sarah, { body: "x", iterationId: "it1", page: 3, section: "" }, now))).toEqual([422, "bad_page", "That page is not in this document."]);
    expect(code(() => addComment(withDoc(), sarah, { body: "x", iterationId: "it1", page: 0, section: "s" }, now))).toEqual([422, "bad_page", "That page is not in this document."]);
  });
  it("replies set the root's status, and status changes apply only to roots", () => {
    const commented = addComment(withDoc(), sarah, { body: "Units?", iterationId: "it1", page: 1, section: "" }, now).skill;
    const rootId = commented.comments[0].id;
    const { skill, root } = replyToComment(commented, maya, rootId, "Fixed.", "resolved", now);
    expect(root.id).toBe(rootId);
    expect(skill.comments[0].status).toBe("resolved");
    expect(skill.comments[1]).toMatchObject({ parent_id: rootId, body: "Fixed.", status: "", iteration_id: "it1", author_email: maya.email });
    expect(code(() => replyToComment(commented, maya, rootId, "  ", "resolved", now))).toEqual([422, "reply_required", "A response is required."]);
    expect(code(() => replyToComment(commented, maya, rootId, "x", "done", now))).toEqual([422, "bad_status", "Status must be resolved or outstanding."]);
    expect(code(() => replyToComment(skill, maya, skill.comments[1].id, "x", "resolved", now))).toEqual([404, "comment_not_found", "Comment not found."]);
    expect(setCommentStatus(skill, rootId, "outstanding").comments[0].status).toBe("outstanding");
    expect(code(() => setCommentStatus(skill, rootId, "weird"))).toEqual([422, "bad_status", "Status must be resolved, outstanding, or open."]);
    expect(code(() => setCommentStatus(skill, skill.comments[1].id, "open"))).toEqual([422, "not_root", "Status applies to the original comment."]);
    expect(code(() => setCommentStatus(skill, "nope", "open"))).toEqual([404, "comment_not_found", "Comment not found."]);
  });
});

describe("restoring a version", () => {
  it("brings the definition back, holds identity, lifecycle and review state, and resets fields the old version lacked", () => {
    const current = draft({ status: "mvp-review", version: "03", guardrails: "new guardrail", testers: [{ email: sarah.email }], audit_trail: [{ at_iso: "x", who: "w", text: "t" }], owner: maya.email });
    const old = { id: "dose-table-review", name: "Old name", description: "Old purpose", status: "draft", version: "01", owner: "someone@else.com", testers: [], audit_trail: [] };
    const restored = restoreVersion(current, old, 1);
    expect(restored).toMatchObject({ name: "Old name", description: "Old purpose", guardrails: "", status: "mvp-review", version: "03", owner: maya.email, testers: [{ email: sarah.email }], audit_trail: [{ who: "w" }] });
    expect(code(() => restoreVersion(draft({ status: "published" }), old, 1))).toEqual([409, "published", "A published skill cannot be restored; press Start new version first."]);
  });
});
