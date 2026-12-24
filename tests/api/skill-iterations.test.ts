import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryDatabase } from "@/server/data/memory";
import { MemoryObjectStore } from "@/server/data/gcs";
import { makeDeps, setDeps, type Deps } from "@/server/deps";
import { GenAIError, MemoryGenAI } from "@/server/genai/vertex";
import { withSkillLock } from "@/server/locks";
import { promptVersionFor } from "@/server/conduct/compose";
import { PAGE_BREAK } from "@/server/skills/generate";
import { artifactName, documentFilePath, exampleFolder, examplePath } from "@/server/skills/workspace";
import { SkillRecord } from "@/shared/api/skills";
import { POST as iterate } from "../../src/app/api/skills/[skillId]/iterations/route";
import { testConfig } from "../support/env";
import { request, seedRoster, withParams } from "../support/skills";

let deps: Deps;
let db: MemoryDatabase;
let genai: MemoryGenAI;
let roster: Awaited<ReturnType<typeof seedRoster>>;
const CLOCK = 1_700_000_000_000;

beforeEach(async () => {
  db = new MemoryDatabase();
  genai = new MemoryGenAI();
  deps = makeDeps(testConfig(), db, { objects: new MemoryObjectStore(), genai, now: () => new Date(CLOCK) });
  roster = await seedRoster(deps);
  setDeps(deps);
});
afterEach(() => setDeps(undefined));

async function seed(fields: Record<string, unknown>) {
  const record = SkillRecord.parse({ id: "s1", name: "S1", owner: roster.maya.email, description: "Writes a dose brief.", instructions: "Keep a dose table.", ...fields });
  await deps.skills.append(record, [], { writeKind: "manual_save", createdBy: "" });
  return record;
}

const post = (cookie: string, body: unknown) => iterate(request("/api/skills/s1/iterations", "POST", cookie, body), withParams({ skillId: "s1" }));

describe("POST /api/skills/{skillId}/iterations", () => {
  it("lets the owner generate a test document, writing an iteration version row and the example object", async () => {
    genai.script("# Title\n\nBody one.\n\n[[PAGE BREAK]]\n\n## Two\n\nBody two.\n\n[[PAGE BREAK]]\n\n## Three\n\nBody three.");
    await seed({ status: "draft" });
    const before = (db.rows.get("skill_versions") ?? []).length;

    const response = await post(roster.cookie(roster.maya), { rules: "Keep it formal." });
    expect(response.status).toBe(200);
    const body = await response.json();
    const iteration = body.iterations.at(-1);
    expect(iteration.output.split(PAGE_BREAK)).toHaveLength(3);
    expect(iteration.rules).toBe("Keep it formal.");
    expect(iteration.prompt_version).toBe(promptVersionFor("test-writer"));
    expect(body.instructions).toBe("Keep it formal.");
    expect((db.rows.get("skill_versions") ?? [])).toHaveLength(before + 1);
    expect((db.rows.get("skill_versions") ?? []).at(-1)).toMatchObject({ write_kind: "iteration" });

    const written = await deps.objects.readText(examplePath("s1", exampleFolder(1), artifactName({ name: body.name, version: body.version })));
    expect(written).toBe(`${iteration.output}\n`);
  });

  it("refuses a model the project cannot call with 400, and records nothing", async () => {
    await seed({ status: "draft" });
    const response = await post(roster.cookie(roster.maya), { model: "claude-opus-5.5" });
    expect(response.status).toBe(400);
    const body = await response.json();
    expect(body.error.message).toBe("That model is not available for test documents.");
    expect(genai.requests).toHaveLength(0);
  });

  it("refuses a stranger regardless of status", async () => {
    await seed({ status: "mvp-review" });
    const response = await post(roster.cookie(roster.jordan), {});
    expect(response.status).toBe(403);
  });

  it("refuses an assigned tester while the skill is still a draft (not yet in SME review)", async () => {
    await seed({ status: "draft", testers: [{ email: roster.sarah.email, name: roster.sarah.name }] });
    const response = await post(roster.cookie(roster.sarah), {});
    expect(response.status).toBe(403);
  });

  it("lets an assigned tester generate once the skill is in SME review, without changing the saved recipe", async () => {
    genai.script("Body");
    await seed({ status: "mvp-review", testers: [{ email: roster.sarah.email, name: roster.sarah.name }] });

    const response = await post(roster.cookie(roster.sarah), { rules: "Tester rewrite." });
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.iterations.at(-1).generated_by).toBe(roster.sarah.name);
    expect(body.instructions).toBe("Keep a dose table.");
  });

  it("runs a tester blinded: the model never receives the creator's documents, and the tester's own are sent", async () => {
    genai.script("Body");
    await seed({
      status: "mvp-review",
      testers: [{ email: roster.sarah.email, name: roster.sarah.name }],
      files: [
        { id: "c1", name: "creator-source.md", kind: "reference", stage: "creation", uploaded_by: roster.maya.email },
        { id: "t1", name: "sarah-case.md", kind: "test-input", stage: "testing", uploaded_by: roster.sarah.email },
      ],
    });
    await deps.objects.writeBytes(documentFilePath("s1", "creator-source.md"), Buffer.from("Creator fact: 2 mg."), "text/markdown");
    await deps.objects.writeBytes(documentFilePath("s1", "sarah-case.md"), Buffer.from("Sarah case: 4 mg."), "text/markdown");

    const response = await post(roster.cookie(roster.sarah), {});
    expect(response.status).toBe(200);
    const sent = genai.requests[0].contents.map((part) => ("text" in part ? part.text : "")).join("\n");
    expect(sent).toContain("Sarah case: 4 mg.");
    expect(sent).not.toContain("Creator fact: 2 mg.");
    expect((await response.json()).iterations.at(-1).input_files).toEqual(["sarah-case.md"]);
  });

  it("runs the owner on the creator's documents even when the owner is also listed as a tester", async () => {
    genai.script("Body");
    await seed({
      status: "mvp-review",
      testers: [{ email: roster.maya.email, name: roster.maya.name }],
      files: [{ id: "c1", name: "creator-source.md", kind: "reference", stage: "creation", uploaded_by: roster.maya.email }],
    });
    await deps.objects.writeBytes(documentFilePath("s1", "creator-source.md"), Buffer.from("Creator fact: 2 mg."), "text/markdown");

    const response = await post(roster.cookie(roster.maya), {});
    expect(response.status).toBe(200);
    const sent = genai.requests[0].contents.map((part) => ("text" in part ? part.text : "")).join("\n");
    expect(sent).toContain("Creator fact: 2 mg.");
    const iteration = (await response.json()).iterations.at(-1);
    expect(iteration.input_files).toEqual(["creator-source.md"]);
    expect(iteration.generated_by).toBe("");
  });

  it("lets an assigned tester generate once the skill has completed SME review (mvp-complete)", async () => {
    genai.script("Body");
    await seed({ status: "mvp-complete", testers: [{ email: roster.sarah.email, name: roster.sarah.name, status: "complete", verdict: "Passed" }] });
    const response = await post(roster.cookie(roster.sarah), {});
    expect(response.status).toBe(200);
  });

  it("refuses a test document with 409 skill_busy while another change to the same skill runs, and records nothing", async () => {
    await seed({ status: "draft" });
    const before = (db.rows.get("skill_versions") ?? []).length;
    let release!: () => void;
    const holding = withSkillLock("s1", () => new Promise<void>((resolve) => (release = resolve)));
    const response = await post(roster.cookie(roster.maya), {});
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: { code: "skill_busy", message: "Another change to this skill is still running. Try again when it finishes." } });
    expect(genai.requests).toHaveLength(0);
    expect((db.rows.get("skill_versions") ?? []).length).toBe(before);
    release();
    await holding;
  });

  // The route's own generic timeout must leave enough headroom over the
  // document model's 180s timeout that the model's own 504 (document_model_timeout)
  // always wins the race, never the route's generic one (timeout).
  it("lets the document model's own timeout win over the route's generic one", async () => {
    vi.useFakeTimers();
    try {
      genai.script(
        (req) =>
          new Promise((_resolve, reject) => {
            setTimeout(() => reject(new GenAIError(504, "timeout")), req.timeoutMs);
          }),
      );
      await seed({ status: "draft" });
      const pending = post(roster.cookie(roster.maya), {});
      await vi.advanceTimersByTimeAsync(200_000);
      const response = await pending;
      expect(response.status).toBe(504);
      expect((await response.json()).error).toMatchObject({
        code: "document_model_timeout",
        message: "The document model took too long to respond. Try again.",
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("logs one request-id/principal/skill/model/latency/live line, and never the generated document text", async () => {
    genai.script("# Title\n\nSecret body text.\n\n[[PAGE BREAK]]\n\n## Two\n\nBody two.\n\n[[PAGE BREAK]]\n\n## Three\n\nBody three.");
    await seed({ status: "draft" });
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const response = await post(roster.cookie(roster.maya), {});
    expect(response.status).toBe(200);
    const logged = logSpy.mock.calls.map((args) => String(args[0]));
    expect(logged.some((line) => line.includes(roster.maya.email))).toBe(true);
    expect(logged.some((line) => line.includes("s1"))).toBe(true);
    expect(logged.some((line) => /"live"\s*:\s*true/.test(line))).toBe(true);
    for (const line of logged) expect(line).not.toContain("Secret body text.");
    logSpy.mockRestore();
  });
});
