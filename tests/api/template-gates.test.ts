// The outline's template mapping at the run gate and the review gates, on a fresh process (no template map in
// memory): the gates read the template first, so an ambiguous mapping holds a run and a review until the colleague
// accepts it, and a template that matches every section one to one holds neither. Synthetic skills and templates.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { MemoryDatabase } from "@/server/data/memory";
import { MemoryObjectStore } from "@/server/data/gcs";
import { makeDeps, setDeps, type Deps } from "@/server/deps";
import { forgetTemplateMaps } from "@/server/render/templateMapping";
import { attachSession } from "@/server/skill-sessions/service";
import { documentFilePath } from "@/server/skills/workspace";
import { SkillRecord } from "@/shared/api/skills";
import { GET as setupRoute, POST as runRoute } from "../../src/app/api/skill-sessions/[sessionId]/run/route";
import { POST as testers } from "../../src/app/api/skills/[skillId]/testers/route";
import { POST as submit } from "../../src/app/api/skills/[skillId]/submit/route";
import { heading, p, templateDocx } from "../render/templateFixtures";
import { testConfig } from "../support/env";
import { request, seedRoster, withParams } from "../support/skills";

let deps: Deps;
let roster: Awaited<ReturnType<typeof seedRoster>>;
const db = () => new MemoryDatabase();

const GOOD =
  "**Expectation:** Report plasma clearance and steady-state volume of distribution for each species studied, drawing every value from the study report tables.\n" +
  "**Sources:** the pharmacokinetic study reports.\n" +
  "**If missing:** Omit the claim and leave a visible placeholder.\n";
const TEMPLATE = { id: "t1", name: "PK Template.docx", kind: "template", stage: "creation", uploaded_by: "maya.patel@example.com" };
const INPUT = { id: "f1", name: "pk-report.md", kind: "reference", stage: "creation", uploaded_by: "maya.patel@example.com" };

// A template with these headings, each with a placeholder.
const template = (headings: string[]) => templateDocx(headings.flatMap((text) => [heading(1, text), p("BodyText", `[Insert ${text}]`)]));
const AMBIGUOUS = template(["Distribution", "Distribution"]);
const MATCHING = template(["Distribution"]);

async function seed(bytes: Uint8Array, extra: Record<string, unknown> = {}): Promise<string> {
  await deps.objects.writeBytes(documentFilePath("pk", TEMPLATE.name), bytes, "application/octet-stream");
  const record = SkillRecord.parse({
    id: "pk",
    name: "PK Summary",
    owner: roster.maya.email,
    status: "draft",
    document_type: "PK summary",
    description: "Summarises the synthetic pharmacokinetics of XY-0001.",
    guardrails: "Do not make anything up.",
    sections: [{ name: "Distribution", content: GOOD }],
    files: [TEMPLATE, INPUT],
    ...extra,
  });
  await deps.skills.append(record, [], { writeKind: "manual_save", createdBy: "" });
  // A fresh process: no template map in memory.
  forgetTemplateMaps();
  return (await attachSession(deps, roster.maya, record)).id;
}

const runPath = (sessionId: string) => `/api/skill-sessions/${sessionId}/run`;
const setup = (sessionId: string) => setupRoute(request(runPath(sessionId), "GET", roster.cookie(roster.maya)), withParams({ sessionId }));
const run = (sessionId: string) => runRoute(request(runPath(sessionId), "POST", roster.cookie(roster.maya), {}), withParams({ sessionId }));
const assign = () => testers(request("/api/skills/pk/testers", "POST", roster.cookie(roster.maya), { emails: [roster.sarah.email] }), withParams({ skillId: "pk" }));
const resubmit = () => submit(request("/api/skills/pk/submit", "POST", roster.cookie(roster.maya)), withParams({ skillId: "pk" }));

beforeEach(async () => {
  deps = makeDeps(testConfig({ readinessEnforced: true }), db(), { objects: new MemoryObjectStore() });
  roster = await seedRoster(deps);
  setDeps(deps);
});
afterEach(() => setDeps(undefined));

describe("an ambiguous template mapping on a fresh process", () => {
  it("holds a run from the chat, naming the outline", async () => {
    const sessionId = await seed(AMBIGUOUS);
    const refused = await run(sessionId);
    expect(refused.status).toBe(409);
    const error = (await refused.json()).error;
    expect(error.code).toBe("run_not_ready");
    expect(error.message).toContain("(sections)");
    forgetTemplateMaps();
    const card = await (await setup(sessionId)).json();
    expect(card).toMatchObject({ can_run: false });
    expect(card.reason).toContain("(sections)");
  });

  it("holds both routes into review with not_ready, naming the outline", async () => {
    await seed(AMBIGUOUS);
    const blocked = await assign();
    expect(blocked.status).toBe(409);
    const error = (await blocked.json()).error;
    expect(error.code).toBe("not_ready");
    expect(error.message).toContain("Still to settle: sections.");
    expect((await deps.skills.get("pk"))!.status).toBe("draft");

    await deps.skills.append({ ...(await deps.skills.get("pk"))!, returned_by: "jordan.lee@example.com", testers: [{ email: roster.sarah.email, name: roster.sarah.name, status: "complete", verdict: "Needs revisions: more detail" }] } as SkillRecord, [], { writeKind: "manual_save", createdBy: "" });
    forgetTemplateMaps();
    const resubmitted = await resubmit();
    expect(resubmitted.status).toBe(409);
    expect((await resubmitted.json()).error).toMatchObject({ code: "not_ready" });
  });
});

describe("a template that matches every section one to one", () => {
  it("holds neither a run nor a review, with no Accept", async () => {
    const sessionId = await seed(MATCHING);
    const card = await (await setup(sessionId)).json();
    expect(card).toMatchObject({ can_run: true, reason: "" });
    forgetTemplateMaps();
    const shared = await assign();
    expect(shared.status).toBe(200);
    expect((await shared.json()).status).toBe("mvp-review");
    expect((await deps.skills.get("pk"))!.sections[0].metadata?.template_anchor).toBeUndefined();
  });
});
