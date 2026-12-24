// DF-12, as decided on DF-406 on 2026-10-06: an SME tester runs on the creator's model, chosen by the
// server, and comments only on the test documents they generated.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { MemoryDatabase } from "@/server/data/memory";
import { MemoryObjectStore } from "@/server/data/gcs";
import { makeDeps, setDeps, type Deps } from "@/server/deps";
import { MemoryGenAI } from "@/server/genai/vertex";
import { SkillRecord } from "@/shared/api/skills";
import { POST as iterate } from "../../src/app/api/skills/[skillId]/iterations/route";
import { POST as comment } from "../../src/app/api/skills/[skillId]/comments/route";
import { GET as readSkill } from "../../src/app/api/skills/[skillId]/route";
import { testConfig } from "../support/env";
import { request, seedRoster, withParams } from "../support/skills";

let deps: Deps;
let genai: MemoryGenAI;
let roster: Awaited<ReturnType<typeof seedRoster>>;

beforeEach(async () => {
  genai = new MemoryGenAI();
  deps = makeDeps(testConfig(), new MemoryDatabase(), { objects: new MemoryObjectStore(), genai, now: () => new Date("2026-10-08T12:00:00Z") });
  roster = await seedRoster(deps);
  setDeps(deps);
});
afterEach(() => setDeps(undefined));

async function seed(fields: Record<string, unknown>) {
  const record = SkillRecord.parse({ id: "s1", name: "S1", owner: roster.maya.email, description: "Writes a dose brief.", instructions: "Keep a dose table.", ...fields });
  await deps.skills.append(record, [], { writeKind: "manual_save", createdBy: "" });
}

const generate = (cookie: string, body: unknown) => iterate(request("/api/skills/s1/iterations", "POST", cookie, body), withParams({ skillId: "s1" }));
const detail = async (cookie: string) => (await readSkill(request("/api/skills/s1", "GET", cookie), withParams({ skillId: "s1" }))).json();
const reviewing = () => ({ status: "mvp-review", testers: [{ email: roster.sarah.email, name: roster.sarah.name }] });

// What the tester's page posts: no model.
const fromTesterPage = {};

describe("the model an SME tester runs on", () => {
  it("is the creator's: the page is told it, posts none, and naming another is refused before the model is called", async () => {
    genai.script("Body");
    await seed({
      ...reviewing(),
      iterations: [
        { id: "c1", output: "Creator run", model: "gemini-2.5-pro" },
        { id: "t0", output: "Earlier tester run", model: "gemini-3.8-flash", generated_by: roster.sarah.name, generated_by_email: roster.sarah.email },
      ],
    });
    expect((await detail(roster.cookie(roster.sarah))).tester_model).toBe("gemini-2.5-pro");

    const refused = await generate(roster.cookie(roster.sarah), { model: "gemini-3.8-flash" });
    expect(refused.status).toBe(422);
    expect((await refused.json()).error).toEqual({ code: "tester_model", message: "SME testers use the model the skill creator chose: Gemini 2.5 Pro." });
    expect(genai.requests).toHaveLength(0);

    const response = await generate(roster.cookie(roster.sarah), fromTesterPage);
    expect(response.status).toBe(200);
    expect(genai.requests[0].model).toBe("gemini-2.5-pro");
    const body = await response.json();
    expect(body.iterations.at(-1).model).toBe("gemini-2.5-pro");
    expect(body.tester_model).toBe("gemini-2.5-pro");
  });

  it("is the configured default before the creator has generated a test document, and the page is told so", async () => {
    genai.script("Body");
    await seed(reviewing());
    expect((await detail(roster.cookie(roster.sarah))).tester_model).toBe(deps.config.documentModel);
    const response = await generate(roster.cookie(roster.sarah), fromTesterPage);
    expect(response.status).toBe(200);
    expect(genai.requests[0].model).toBe(deps.config.documentModel);
  });

  it("is the configured default when the creator's model is no longer offered, so the tester is never stuck", async () => {
    genai.script("Body");
    await seed({ ...reviewing(), iterations: [{ id: "c1", output: "Creator run", model: "gemini-1.0-retired" }] });
    const advertised = (await detail(roster.cookie(roster.sarah))).tester_model;
    expect(advertised).toBe(deps.config.documentModel);
    const response = await generate(roster.cookie(roster.sarah), fromTesterPage);
    expect(response.status).toBe(200);
    expect(genai.requests[0].model).toBe(advertised);
  });

  it("skips the creator's agents runs, which record the Builder's chat model, not a document model", async () => {
    genai.script("Body");
    await seed({
      ...reviewing(),
      iterations: [
        { id: "c1", output: "Creator model-path run", model: "gemini-2.5-pro" },
        { id: "c2", output: "Creator agents run", model: "gemini-2.5-flash", engine: "agents" },
        { id: "c3", output: "Creator agents run", model: "offline", engine: "agents" },
      ],
    });
    expect((await detail(roster.cookie(roster.sarah))).tester_model).toBe("gemini-2.5-pro");
    const response = await generate(roster.cookie(roster.sarah), fromTesterPage);
    expect(response.status).toBe(200);
    expect(genai.requests[0].model).toBe("gemini-2.5-pro");
  });

  it("does not limit the creator, who can choose any offered model", async () => {
    genai.script("Body");
    await seed({ status: "draft", iterations: [{ id: "c1", output: "Creator run", model: "gemini-2.5-pro" }] });
    const response = await generate(roster.cookie(roster.maya), { model: "gemini-3.8-flash" });
    expect(response.status).toBe(200);
    expect(genai.requests[0].model).toBe("gemini-3.8-flash");
  });
});

describe("where an SME tester comments", () => {
  const twoTesters = () => ({
    status: "mvp-review",
    testers: [{ email: roster.sarah.email, name: "Sarah Chen" }, { email: roster.sam.email, name: "Sam Nguyen" }],
    iterations: [
      { id: "creator", output: "Creator run" },
      { id: "sarah", output: "Sarah run", generated_by: "Sarah Chen", generated_by_email: roster.sarah.email },
      { id: "sam", output: "Sam run", generated_by: "Sam Nguyen", generated_by_email: roster.sam.email },
    ],
  });
  const send = (iteration: string) =>
    comment(request("/api/skills/s1/comments", "POST", roster.cookie(roster.sarah), { body: "Note", iteration_id: iteration }), withParams({ skillId: "s1" }));

  it("is only on their own test document; another tester's or the creator's is refused exactly as an unknown id", async () => {
    await seed(twoTesters());
    const unknown = await (await send("nope")).json();
    for (const iteration of ["sam", "creator"]) {
      const refused = await send(iteration);
      expect(refused.status).toBe(422);
      expect(await refused.json()).toEqual(unknown);
    }
    expect(unknown.error.code).toBe("unknown_iteration");
    expect((await send("sarah")).status).toBe(200);
  });

  it("never shows a tester another tester's comment, even one left on the creator's document by an earlier build", async () => {
    await seed({
      ...twoTesters(),
      comments: [
        { id: "k1", author_email: roster.sam.email, author_name: "Sam Nguyen", body: "Sam on creator", status: "open", parent_id: "", iteration_id: "creator", page: 0, section: "" },
        { id: "k2", author_email: roster.sarah.email, author_name: "Sarah Chen", body: "Sarah on creator", status: "open", parent_id: "", iteration_id: "creator", page: 0, section: "" },
        { id: "k3", author_email: roster.maya.email, author_name: "Maya", body: "Reply to Sarah", status: "", parent_id: "k2", iteration_id: "creator", page: 0, section: "" },
        { id: "k4", author_email: roster.sam.email, author_name: "Sam Nguyen", body: "Sam on his", status: "open", parent_id: "", iteration_id: "sam", page: 0, section: "" },
      ],
    });
    const seen = (await detail(roster.cookie(roster.sarah))).comments.map((item: { id: string }) => item.id);
    expect(seen).toEqual(["k2", "k3"]);
  });
});
