import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryDatabase } from "@/server/data/memory";
import { MemoryObjectStore } from "@/server/data/gcs";
import { makeDeps, setDeps, type Deps } from "@/server/deps";
import { GenAIError, MemoryGenAI } from "@/server/genai/vertex";
import { documentFilePath } from "@/server/skills/workspace";
import { SkillRecord } from "@/shared/api/skills";
import { POST as questions } from "../../src/app/api/skills/[skillId]/test-run/questions/route";
import { POST as iterate } from "../../src/app/api/skills/[skillId]/iterations/route";
import { testConfig } from "../support/env";
import { request, seedRoster, withParams } from "../support/skills";

// DF-457: what the skill needs from the author before a test document, through the route: its declared needs
// without the model, the questions of its text read by the model, and which template the run follows when it has
// more than one, decided without the model.

let deps: Deps;
let genai: MemoryGenAI;
let roster: Awaited<ReturnType<typeof seedRoster>>;

const SKILL_TEXT = "Ask the author which study phase this report covers: Phase 2 or Phase 3.";
const reply = (items: Record<string, unknown>[], declared: Record<string, unknown>[] = []) => JSON.stringify({ declared, questions: items });
const plain = { input_key: "", why: [] };

beforeEach(async () => {
  genai = new MemoryGenAI();
  deps = makeDeps(testConfig(), new MemoryDatabase(), { objects: new MemoryObjectStore(), genai });
  roster = await seedRoster(deps);
  setDeps(deps);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(() => {
  vi.restoreAllMocks();
  setDeps(undefined);
});

async function seed(files: Record<string, unknown>[], fields: Record<string, unknown> = {}) {
  const record = SkillRecord.parse({
    id: "s1", name: "Report", owner: roster.maya.email, status: "mvp-review", instructions: SKILL_TEXT,
    testers: [{ email: roster.sarah.email, name: "Sarah Chen" }],
    sections: [{ name: "Summary", content: "**Expectation:** Summarise the study." }],
    files: files.map((file, index) => ({ id: `f${index}`, stage: "creation", uploaded_by: roster.maya.email, ...file })),
    ...fields,
  });
  for (const file of record.files) await deps.objects.writeBytes(documentFilePath("s1", file.name), Buffer.from(`text of ${file.name}`), "text/markdown");
  await deps.skills.append(record, [], { writeKind: "manual_save", createdBy: "" });
}

const ask = (cookie: string, testInputs = "", answers: Record<string, string> = {}) =>
  questions(request("/api/skills/s1/test-run/questions", "POST", cookie, { test_inputs: testInputs, answers }), withParams({ skillId: "s1" }));
// Everything the model was sent: the system instruction (where the test writer's prompt lives) and the contents.
const sentText = (index = 0) => [genai.requests[index].systemInstruction ?? "", ...genai.requests[index].contents.map((part) => ("text" in part ? part.text : ""))].join("\n");

describe("POST /api/skills/{skillId}/test-run/questions", () => {
  it("asks which template first when there are two, then the skill's questions with the inputs' suggestions", async () => {
    await seed([{ name: "study.md", kind: "reference" }, { name: "long.md", kind: "template" }, { name: "short.md", kind: "template" }]);
    genai.script(reply([
      { question: "Which study phase does this report cover?", kind: "choice", options: ["Phase 2", "Phase 3"], suggestion: "Phase 3", source: "Document 1, page 2", answered: false },
      { question: "What is the protocol number?", kind: "text", options: [], suggestion: "B7981015", source: "Document 1", answered: true },
      { question: "Which region?", kind: "choice", options: ["EU", "US"], suggestion: "Japan", source: "Document 1", answered: false },
    ]));
    const response = await ask(roster.cookie(roster.maya), "Protocol B7981015.");
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.templates).toEqual(["long.md", "short.md"]);
    expect(body.note).toBe("");
    expect(body.questions).toEqual([
      { id: "template", kind: "template", question: "Which template should this document follow?", options: ["long.md", "short.md"], suggestion: "", source: "", ...plain },
      { id: "q1", kind: "choice", question: "Which study phase does this report cover?", options: ["Phase 2", "Phase 3"], suggestion: "Phase 3", source: "Document 1, page 2", ...plain },
      // A question the test case already answers is not asked; a suggestion that is not one of the options is dropped.
      { id: "q2", kind: "choice", question: "Which region?", options: ["EU", "US"], suggestion: "", source: "", ...plain },
    ]);
    const sent = sentText();
    expect(sent).toContain(SKILL_TEXT);
    expect(sent).toContain("The author's test case:\nProtocol B7981015.");
    expect(sent).toContain("text of study.md");
    expect(sent).not.toContain("text of long.md"); // templates are not read for the questions
    expect(genai.requests[0].responseJsonSchema).toBeDefined();
  });

  it("asks the skill's declared inputs not yet answered, and sends them under their keys", async () => {
    await seed([{ name: "study.md", kind: "reference" }], {
      sections: [
        { name: "Study phase", content: "**Expectation:** The phase.", metadata: { kind: "input", input_key: "study_phase" } },
        { name: "Efficacy", content: "**Expectation:** Efficacy.", metadata: { applies_when: { field: "study-phase", one_of: ["Phase 3"] } } },
        { name: "Sponsor", content: "**Expectation:** The sponsor.", metadata: { kind: "input", input_key: "sponsor" } },
      ],
    });
    genai.script(reply([], [{ id: "input:study_phase", suggestion: "Phase 3", source: "Document 1, page 2", answered: false }]));
    const body = await (await ask(roster.cookie(roster.maya), "", { sponsor: "Acme Pharma" })).json();
    expect(body.questions).toEqual([
      {
        id: "input:study_phase", kind: "choice", question: 'What should "1. Study phase" say?', options: ["Phase 3"], suggestion: "Phase 3", source: "Document 1, page 2",
        input_key: "study_phase", why: ["Fills: 1. Study phase", "Decides whether: 2. Efficacy applies (when Phase 3)"],
      },
    ]);
    expect(sentText()).toContain("- input:study_phase: What should \"1. Study phase\" say? Options: Phase 3");
  });

  it("asks a declared input in the words its section declares, as the test panel and a real document do", async () => {
    await seed([{ name: "study.md", kind: "reference" }], {
      sections: [{ name: "Study phase", content: "**Expectation:** The phase.", metadata: { kind: "input", input_key: "study_phase", question: "Which study phase is this?" } }],
    });
    genai.script(reply([]));
    const body = await (await ask(roster.cookie(roster.maya))).json();
    expect(body.questions).toEqual([expect.objectContaining({ id: "input:study_phase", question: "Which study phase is this?", input_key: "study_phase" })]);
  });

  it("asks nothing about a template when there is one or none: the run follows the one, or goes without", async () => {
    await seed([{ name: "study.md", kind: "reference" }, { name: "only.md", kind: "template" }]);
    genai.script(reply([]));
    expect(await (await ask(roster.cookie(roster.maya))).json()).toEqual({ questions: [], templates: ["only.md"], note: "" });

    await seed([{ name: "study.md", kind: "reference" }]);
    genai.script(reply([]));
    expect(await (await ask(roster.cookie(roster.maya))).json()).toEqual({ questions: [], templates: [], note: "" });
  });

  it("reads only a tester's own uploads, and offers only the test templates they uploaded", async () => {
    await seed([
      { name: "study.md", kind: "reference" },
      { name: "creator-template.md", kind: "template" },
      { name: "creator-template-2.md", kind: "template" },
      { name: "mine.md", kind: "test-input", stage: "testing", uploaded_by: roster.sarah.email },
    ]);
    genai.script(reply([]));
    const body = await (await ask(roster.cookie(roster.sarah))).json();
    expect(body).toEqual({ questions: [], templates: [], note: "" });
    expect(sentText()).toContain("text of mine.md");
    expect(sentText()).not.toContain("text of study.md");
  });

  it("still asks the template choice and the declared needs, with a note, when the model fails", async () => {
    await seed([{ name: "a.md", kind: "template" }, { name: "b.md", kind: "template" }], { structuring_questions: ["Is a DDI section required?"] });
    genai.script(new GenAIError(504, "deadline exceeded"));
    const body = await (await ask(roster.cookie(roster.maya))).json();
    expect(body.questions.map((question: { id: string }) => question.id)).toEqual(["template", "structuring:1"]);
    expect(body.note).toBe("The skill's text could not be read for its questions this time. Its declared needs are asked below; generate anyway, or try again.");
  });

  it("refuses anyone who may not test the skill", async () => {
    await seed([]);
    const response = await ask(roster.cookie(roster.sam));
    expect([response.status, (await response.json()).error.code]).toEqual([403, "sample_not_allowed"]);
    expect(genai.requests).toHaveLength(0);
  });
});

describe("a test document that follows the chosen template (the model path)", () => {
  it("sends only the chosen template, records it, and refuses one the run does not have", async () => {
    await seed([{ name: "study.md", kind: "reference" }, { name: "long.md", kind: "template" }, { name: "short.md", kind: "template" }], { status: "draft" });
    genai.script("# Report\n\nBody.");
    const post = (body: unknown) => iterate(request("/api/skills/s1/iterations", "POST", roster.cookie(roster.maya), body), withParams({ skillId: "s1" }));
    const run = (await (await post({ template: "short.md", test_inputs: "The author's answers to the skill's questions:\n- Phase? Phase 3" })).json()).iterations.at(-1);
    const sent = sentText();
    expect(sent).toContain("text of short.md");
    expect(sent).not.toContain("text of long.md");
    expect(sent).toContain("- Phase? Phase 3");
    expect(run).toMatchObject({ template: "short.md", input_files: ["study.md", "short.md"] });
    const unknown = await post({ template: "elsewhere.md" });
    expect([unknown.status, (await unknown.json()).error.code]).toEqual([422, "unknown_template"]);
  });
});
