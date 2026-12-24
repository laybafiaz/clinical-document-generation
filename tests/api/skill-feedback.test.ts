// The MVP feedback loop (DF-406, DF-14): one list of tester comments, choosing them, a Builder revision
// proposed from them without changing the skill, and accepting (applying it as a new version) or discarding it.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { MemoryDatabase } from "@/server/data/memory";
import { MemoryObjectStore } from "@/server/data/gcs";
import { makeDeps, setDeps, type Deps } from "@/server/deps";
import { MemoryGenAI } from "@/server/genai/vertex";
import { MAX_COMMENTS_PER_REVISION, MAX_DIRECTION_CHARS } from "@/server/skills/feedback";
import { SkillRecord } from "@/shared/api/skills";
import { GET as readFeedback } from "../../src/app/api/skills/[skillId]/feedback/route";
import { POST as setState } from "../../src/app/api/skills/[skillId]/feedback/comments/[commentId]/route";
import { POST as incorporate } from "../../src/app/api/skills/[skillId]/feedback/incorporate/route";
import { POST as decide } from "../../src/app/api/skills/[skillId]/feedback/revisions/[revisionId]/route";
import { POST as submit } from "../../src/app/api/skills/[skillId]/submit/route";
import { GET as readSkill } from "../../src/app/api/skills/[skillId]/route";
import { testConfig } from "../support/env";
import { request, seedRoster, withParams } from "../support/skills";

let deps: Deps;
let db: MemoryDatabase;
let genai: MemoryGenAI;
let roster: Awaited<ReturnType<typeof seedRoster>>;

beforeEach(async () => {
  db = new MemoryDatabase();
  genai = new MemoryGenAI();
  deps = makeDeps(testConfig(), db, { objects: new MemoryObjectStore(), genai, now: () => new Date("2026-10-08T12:00:00Z") });
  roster = await seedRoster(deps);
  setDeps(deps);
});
afterEach(() => setDeps(undefined));

async function seed(fields: Record<string, unknown> = {}) {
  const record = SkillRecord.parse({
    id: "s1",
    name: "Dose Brief",
    owner: roster.maya.email,
    status: "mvp-complete",
    version: "0.4",
    description: "Writes a dose brief.",
    instructions: "Keep a dose table.",
    model: "gemini-2.5-flash",
    testers: [
      { email: roster.sarah.email, name: "Sarah Chen", status: "complete", verdict: "Needs revisions: units" },
      { email: roster.sam.email, name: "Sam Nguyen", status: "complete", verdict: "Passed" },
    ],
    iterations: [
      { id: "it1", output: "Sarah's document", generated_by: "Sarah Chen", generated_by_email: roster.sarah.email },
      { id: "it2", output: "Sam's document", generated_by: "Sam Nguyen", generated_by_email: roster.sam.email },
    ],
    comments: [
      { id: "c1", author_email: roster.sarah.email, author_name: "Sarah Chen", body: "State the dose in mg.", iteration_id: "it1", page: 1, section: "Dose", created_at: "Today 09:00" },
      { id: "c2", author_email: roster.sam.email, author_name: "Sam Nguyen", body: "Add the renal note.", iteration_id: "it2", page: 2, section: "Safety", created_at: "Today 09:30" },
      { id: "r1", author_email: roster.maya.email, author_name: "Maya Patel", body: "Will do.", parent_id: "c1", iteration_id: "it1" },
    ],
    ...fields,
  });
  await deps.skills.append(record, [], { writeKind: "manual_save", createdBy: roster.maya.email });
}

const params = (extra: Record<string, string> = {}) => withParams({ skillId: "s1", ...extra });
const view = (cookie: string) => readFeedback(request("/api/skills/s1/feedback", "GET", cookie), params());
const detail = async (cookie: string) => (await readSkill(request("/api/skills/s1", "GET", cookie), params())).json();
const mark = (cookie: string, commentId: string, feedback: string) =>
  setState(request(`/api/skills/s1/feedback/comments/${commentId}`, "POST", cookie, { feedback }), params({ commentId }));
const revise = (cookie: string, body: unknown) => incorporate(request("/api/skills/s1/feedback/incorporate", "POST", cookie, body), params());
const decideOn = (cookie: string, revisionId: string, decision: string) =>
  decide(request(`/api/skills/s1/feedback/revisions/${revisionId}`, "POST", cookie, { decision }), params({ revisionId }));
const sentPrompt = () => genai.requests.at(-1)!.contents.map((part) => ("text" in part ? part.text : "")).join("\n");
const writeKinds = () => (db.rows.get("skill_versions") ?? []).map((row) => row.write_kind);
const editByHand = async (fields: Record<string, unknown>) => {
  const current = (await deps.skills.getCurrent("s1"))!;
  await deps.skills.append({ ...current.record, ...fields }, [], { writeKind: "manual_save", createdBy: roster.maya.email });
};
const REVISED = JSON.stringify({ assistant_message: "I now ask for every dose in mg.", instructions: "Keep a dose table, with every dose in mg." });

describe("GET /api/skills/{skillId}/feedback", () => {
  it("lists every tester comment once, with the tester, verdict, document, place, status and replies", async () => {
    await seed();
    const response = await view(roster.cookie(roster.maya));
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.comments).toEqual([
      expect.objectContaining({ id: "c1", tester_name: "Sarah Chen", tester_verdict: "Needs revisions: units", document: 1, page: 1, section: "Dose", body: "State the dose in mg.", status: "open", feedback: "new", replies: 1, created_at: "Today 09:00" }),
      expect.objectContaining({ id: "c2", tester_name: "Sam Nguyen", tester_verdict: "Passed", document: 2, page: 2, section: "Safety", feedback: "new", replies: 0 }),
    ]);
    expect(body.revisions).toEqual([]);
  });

  it("is the creator's and a reviewing business administrator's, not a tester's", async () => {
    await seed();
    expect((await view(roster.cookie(roster.jordan))).status).toBe(200);
    const tester = await view(roster.cookie(roster.sarah));
    expect(tester.status).toBe(403);
    expect((await tester.json()).error.code).toBe("feedback_not_visible");
  });
});

describe("choosing comments", () => {
  it("marks comments selected or dismissed, and only the creator can", async () => {
    await seed();
    const selected = await (await mark(roster.cookie(roster.maya), "c1", "selected")).json();
    expect(selected.comments.find((item: { id: string }) => item.id === "c1").feedback).toBe("selected");
    const dismissed = await (await mark(roster.cookie(roster.maya), "c2", "dismissed")).json();
    expect(dismissed.comments.find((item: { id: string }) => item.id === "c2").feedback).toBe("dismissed");
    expect((await mark(roster.cookie(roster.sarah), "c1", "dismissed")).status).toBe(403);
    expect((await mark(roster.cookie(roster.maya), "r1", "selected")).status).toBe(404);
    expect((await mark(roster.cookie(roster.maya), "c1", "applied")).status).toBe(422);
  });

  it("closes a dismissed comment so it does not hold back the next round, and reopens it when chosen again", async () => {
    await seed();
    const dismissed = await (await mark(roster.cookie(roster.maya), "c2", "dismissed")).json();
    expect(dismissed.comments.find((item: { id: string }) => item.id === "c2")).toMatchObject({ feedback: "dismissed", status: "resolved" });
    const again = await (await mark(roster.cookie(roster.maya), "c2", "selected")).json();
    expect(again.comments.find((item: { id: string }) => item.id === "c2")).toMatchObject({ feedback: "selected", status: "open" });
  });
});

describe("POST /api/skills/{skillId}/feedback/incorporate", () => {
  it("proposes a revision from the selected comments only, without changing the skill, and records what it would change", async () => {
    await seed();
    await mark(roster.cookie(roster.maya), "c1", "selected");
    genai.script(REVISED);

    const response = await revise(roster.cookie(roster.maya), { direction: "Keep the table layout." });
    expect(response.status).toBe(200);
    const prompt = sentPrompt();
    expect(prompt).toContain('"tester":"Sarah Chen","test_document":1,"page":1,"section":"Dose","comment":"State the dose in mg."');
    expect(prompt).toContain("Direction from the skill creator: Keep the table layout.");
    expect(prompt).not.toContain("Add the renal note.");
    expect(genai.requests.at(-1)!.model).toBe("gemini-2.5-flash");

    const body = await response.json();
    const revision = body.revisions[0];
    expect(revision).toMatchObject({ comment_ids: ["c1"], status: "pending", from_version: "0.4", to_version: "", baseline_iteration_id: "it2", direction: "Keep the table layout.", summary: "I now ask for every dose in mg." });
    expect(revision.changed_fields).toEqual(["instructions"]);
    expect(revision.lines).toEqual(expect.arrayContaining([{ op: "add", text: expect.stringContaining("every dose in mg") }]));
    expect(body.comments.find((item: { id: string }) => item.id === "c1").feedback).toBe("selected");
    expect(body.comments.find((item: { id: string }) => item.id === "c2").feedback).toBe("new");

    const saved = (await deps.skills.get("s1"))!;
    expect(saved.instructions).toBe("Keep a dose table.");
    expect(saved.version).toBe("0.4");
    expect(writeKinds().at(-1)).toBe("feedback_revision");
    expect(saved.audit_trail.at(-1)!.text).toContain(`revision ${revision.id}`);
    const chat = await deps.skills.messages("s1");
    expect(chat.map((item) => item.role)).toEqual(["user", "assistant"]);
  });

  it("proposes no change to the skill's name, type or department, and says so", async () => {
    await seed();
    genai.script(JSON.stringify({ assistant_message: "Done.", name: "Hacked Brief", department: "Elsewhere", instructions: "Keep a dose table in mg." }));
    const body = await (await revise(roster.cookie(roster.maya), { comment_ids: ["c1"] })).json();
    const revision = body.revisions[0];
    expect(revision.changed_fields).toEqual(["instructions"]);
    expect(revision.summary).toContain("Not proposed: changes to the name, department.");
    expect(revision.lines.map((line: { text: string }) => line.text).join("\n")).not.toContain("Hacked");
    const id = revision.id;
    await decideOn(roster.cookie(roster.maya), id, "accept");
    const saved = (await deps.skills.get("s1"))!;
    expect([saved.name, saved.department, saved.instructions]).toEqual(["Dose Brief", "", "Keep a dose table in mg."]);
  });

  it("takes explicit comment ids, and refuses a second revision while one is pending", async () => {
    await seed();
    genai.script(REVISED);
    expect((await revise(roster.cookie(roster.maya), { comment_ids: ["c2"] })).status).toBe(200);
    expect(sentPrompt()).toContain("Add the renal note.");
    const again = await revise(roster.cookie(roster.maya), { comment_ids: ["c1"] });
    expect(again.status).toBe(409);
    expect((await again.json()).error.code).toBe("revision_pending");
  });

  it("refuses with no comment chosen, an unknown, another skill's or a dismissed comment, too many, a long direction, a non-owner, or a published skill", async () => {
    await seed();
    expect((await (await revise(roster.cookie(roster.maya), {})).json()).error.code).toBe("no_comments");
    expect((await (await revise(roster.cookie(roster.maya), { comment_ids: ["nope"] })).json()).error.code).toBe("unknown_comment");
    await deps.skills.append(SkillRecord.parse({ id: "s2", name: "Other", owner: roster.maya.email, comments: [{ id: "x1", author_email: roster.sam.email, author_name: "Sam", body: "Other skill." }] }), [], { writeKind: "manual_save", createdBy: "" });
    expect((await (await revise(roster.cookie(roster.maya), { comment_ids: ["x1"] })).json()).error.code).toBe("unknown_comment");
    const many = Array.from({ length: MAX_COMMENTS_PER_REVISION + 1 }, (_, i) => `c${i}`);
    expect((await (await revise(roster.cookie(roster.maya), { comment_ids: many })).json()).error.code).toBe("too_many_comments");
    expect((await (await revise(roster.cookie(roster.maya), { comment_ids: ["c1"], direction: "x".repeat(MAX_DIRECTION_CHARS + 1) })).json()).error.code).toBe("direction_too_long");
    await mark(roster.cookie(roster.maya), "c2", "dismissed");
    expect((await (await revise(roster.cookie(roster.maya), { comment_ids: ["c2"] })).json()).error.code).toBe("comment_closed");
    expect((await revise(roster.cookie(roster.sarah), { comment_ids: ["c1"] })).status).toBe(403);
    await seed({ status: "published", version: "1.0" });
    expect((await (await revise(roster.cookie(roster.maya), { comment_ids: ["c1"] })).json()).error.code).toBe("needs_new_version");
    expect(genai.requests).toHaveLength(0);
  });

  it("saves nothing when the Builder changes nothing", async () => {
    await seed();
    genai.script(JSON.stringify({ assistant_message: "Nothing to change." }));
    const before = writeKinds().length;
    const response = await revise(roster.cookie(roster.maya), { comment_ids: ["c1"] });
    expect(response.status).toBe(422);
    expect((await response.json()).error.code).toBe("feedback_no_change");
    expect(writeKinds()).toHaveLength(before);
  });

  it("lets a new revision replace one the skill has moved past, which is then superseded", async () => {
    await seed();
    genai.script(REVISED);
    const first = (await (await revise(roster.cookie(roster.maya), { comment_ids: ["c1"] })).json()).revisions[0].id;
    await editByHand({ description: "Edited by hand." });
    genai.script(REVISED);
    const body = await (await revise(roster.cookie(roster.maya), { comment_ids: ["c2"] })).json();
    expect(body.revisions.map((item: { id: string; status: string }) => [item.id === first, item.status])).toEqual([
      [true, "superseded"],
      [false, "pending"],
    ]);
  });
});

describe("what testers and others see after a revision", () => {
  it("is no revision, no direction and no chat summary of it (DF-12)", async () => {
    await seed();
    genai.script(REVISED);
    await revise(roster.cookie(roster.maya), { comment_ids: ["c2"], direction: "Private direction." });
    for (const viewer of [roster.sarah, roster.sam]) {
      const seen = await detail(roster.cookie(viewer));
      expect(seen.feedback_revisions ?? []).toEqual([]);
      expect(seen.conversation_summary).toBe("");
      expect(JSON.stringify(seen)).not.toContain("Private direction");
      expect(JSON.stringify(seen)).not.toContain("every dose in mg");
    }
    expect((await detail(roster.cookie(roster.maya))).feedback_revisions).toHaveLength(1);
  });
});

describe("POST /api/skills/{skillId}/feedback/revisions/{revisionId}", () => {
  async function pending(): Promise<string> {
    await seed();
    genai.script(REVISED);
    const body = await (await revise(roster.cookie(roster.maya), { comment_ids: ["c1"] })).json();
    return body.revisions[0].id;
  }

  it("accepting applies the revision as a new version, marks the comments applied and resolved, and records it", async () => {
    const id = await pending();
    const response = await decideOn(roster.cookie(roster.maya), id, "accept");
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.revisions[0]).toMatchObject({ id, status: "accepted", to_version: "0.5", decided_by: roster.maya.email });
    expect(body.comments.find((item: { id: string }) => item.id === "c1")).toMatchObject({ feedback: "applied", applied_in: id, status: "resolved" });
    expect(body.comments.find((item: { id: string }) => item.id === "c2")).toMatchObject({ feedback: "new", status: "open" });
    const saved = (await deps.skills.get("s1"))!;
    expect(saved.instructions).toBe("Keep a dose table, with every dose in mg.");
    expect(saved.version).toBe("0.5");
    expect(saved.audit_trail.at(-1)!.text).toBe(`Accepted revision ${id}: 1 tester comment incorporated into version 0.5`);
    expect(writeKinds().at(-1)).toBe("feedback_accept");
    expect((await decideOn(roster.cookie(roster.maya), id, "discard")).status).toBe(409);
    expect((await mark(roster.cookie(roster.maya), "c1", "new")).status).toBe(409);
  });

  it("lets a returned skill start its next MVP Test round once the revision is accepted, with nothing closed by hand", async () => {
    // The intake items that hold review are settled, so what holds the resubmission is the open feedback alone.
    const settled = { document_type: "Dose brief", sections: [{ name: "Dose", content: "**Expectation:** Tabulate each dose.\n**Sources:** the label.\n**If missing:** Leave a placeholder.\n" }], guardrails: "Do not make anything up.", intake_ledger: [{ item: "template", decision: "no_template", by: roster.maya.email, at: "" }] };
    await seed({ ...settled, status: "draft", returned_by: "sme", comments: [{ id: "c1", author_email: roster.sarah.email, author_name: "Sarah Chen", body: "State the dose in mg.", iteration_id: "it1" }] });
    const resend = () => submit(request("/api/skills/s1/submit", "POST", roster.cookie(roster.maya)), params());
    expect((await (await resend()).json()).error.code).toBe("feedback_open");
    genai.script(REVISED);
    const id = (await (await revise(roster.cookie(roster.maya), { comment_ids: ["c1"] })).json()).revisions[0].id;
    await decideOn(roster.cookie(roster.maya), id, "accept");
    const sent = await resend();
    expect(sent.status).toBe(200);
    expect((await sent.json()).status).toBe("mvp-review");
  });

  it("discarding changes nothing else on the skill, even what changed after the revision was proposed", async () => {
    const id = await pending();
    await editByHand({ publication_document: "it2", files: [{ id: "t1", name: "sarah-case.md", kind: "test-input", stage: "testing", uploaded_by: roster.sarah.email }] });
    const response = await decideOn(roster.cookie(roster.maya), id, "discard");
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.revisions[0]).toMatchObject({ id, status: "discarded" });
    expect(body.comments.find((item: { id: string }) => item.id === "c1").feedback).toBe("selected");
    const saved = (await deps.skills.get("s1"))!;
    expect([saved.instructions, saved.version, saved.publication_document, saved.files.map((file) => file.name)]).toEqual(["Keep a dose table.", "0.4", "it2", ["sarah-case.md"]]);
    expect(writeKinds().at(-1)).toBe("feedback_discard");
  });

  it("refuses to accept once the skill was edited after the proposal, superseding it, and refuses anyone but the creator", async () => {
    const id = await pending();
    expect((await decideOn(roster.cookie(roster.sarah), id, "accept")).status).toBe(403);
    await editByHand({ instructions: "Edited by hand." });
    const response = await decideOn(roster.cookie(roster.maya), id, "accept");
    expect(response.status).toBe(409);
    expect((await response.json()).error.code).toBe("revision_superseded");
    const saved = (await deps.skills.get("s1"))!;
    expect(saved.instructions).toBe("Edited by hand.");
    expect(saved.feedback_revisions?.[0].status).toBe("superseded");
    expect(saved.comments.find((item) => item.id === "c1")?.feedback).toBe("selected");
    expect((await decideOn(roster.cookie(roster.maya), "fbr-none", "accept")).status).toBe(404);
  });

  it("accepts after a status change alone, which does not change the definition", async () => {
    const id = await pending();
    await editByHand({ status: "draft", returned_by: "sme" });
    expect((await decideOn(roster.cookie(roster.maya), id, "accept")).status).toBe(200);
  });

  it("refuses to accept on a published skill", async () => {
    const id = await pending();
    await editByHand({ status: "published", version: "1.0" });
    expect((await (await decideOn(roster.cookie(roster.maya), id, "accept")).json()).error.code).toBe("needs_new_version");
  });
});
