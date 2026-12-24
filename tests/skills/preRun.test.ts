// DF-457: what a skill needs from the author before a test document, and nothing it can settle itself.
import { describe, expect, it } from "vitest";
import { MemoryDatabase } from "@/server/data/memory";
import { MemoryObjectStore } from "@/server/data/gcs";
import { makeDeps } from "@/server/deps";
import { MemoryGenAI, type GenerateRequest } from "@/server/genai/vertex";
import { declaredQuestions, preRunQuestions, templateQuestion } from "@/server/skills/preRun";
import { SkillFile, SkillRecord } from "@/shared/api/skills";
import { testConfig } from "../support/env";

const MAYA = "maya.patel@example.com";

const file = (id: string, kind: string, stage = "creation", uploadedBy = ""): SkillFile =>
  SkillFile.parse({ id, name: `${id}.docx`, kind, stage, content_type: "", size: 0, uploaded_by: uploadedBy });

const skill = (fields: Record<string, unknown> = {}) =>
  SkillRecord.parse({
    id: "nco",
    name: "Nonclinical Overview",
    owner: MAYA,
    description: "Writes a nonclinical overview.",
    instructions: "Ask the author which species the study used.",
    structuring_questions: ["Is a victim DDI section required?"],
    sections: [
      { name: "Study phase", content: "**Expectation:** The phase.", metadata: { kind: "input", input_key: "study_phase" } },
      { name: "Efficacy", content: "**Expectation:** Summarise efficacy.", metadata: { applies_when: { field: "study-phase", one_of: ["Phase 3"] } } },
      { name: "Sponsor", content: "**Expectation:** The sponsor.", metadata: { kind: "input", input_key: "sponsor" } },
      { name: "PK table", content: "", metadata: { sub_skill: "pk-table" } },
    ],
    ...fields,
  });

const subSkill = () =>
  SkillRecord.parse({
    id: "pk-table",
    name: "PK Table",
    owner: MAYA,
    skill_type: "sub",
    kind: "Section",
    description: "Writes the PK table.",
    instructions: "Confirm the dose unit with the author.",
    sections: [{ name: "PK table", content: "**Expectation:** One row per dose." }],
  });

function promptOf(request: GenerateRequest): string {
  return request.contents.filter((part): part is { text: string } => "text" in part).map((part) => part.text).join("\n");
}

function setup() {
  const genai = new MemoryGenAI();
  const deps = makeDeps(testConfig(), new MemoryDatabase(), { objects: new MemoryObjectStore(), genai, now: () => new Date("2026-10-01T12:00:00Z") });
  return { deps, genai };
}

describe("what the skill declares it needs from the author", () => {
  it("asks each input not yet answered, with the values that decide a section as its choices, then the structuring questions", () => {
    const asked = declaredQuestions(skill(), {});
    expect(asked.map((item) => [item.id, item.kind, item.options, item.input_key])).toEqual([
      ["input:study_phase", "choice", ["Phase 3"], "study_phase"],
      ["input:sponsor", "text", [], "sponsor"],
      ["structuring:1", "text", [], ""],
    ]);
    expect(asked[0].why).toEqual(["Fills: 1. Study phase", "Decides whether: 2. Efficacy applies (when Phase 3)"]);
    expect(asked[2].question).toBe("Is a victim DDI section required?");
  });

  it("leaves out an input the panel already holds an answer for", () => {
    expect(declaredQuestions(skill(), { study_phase: "Phase 3", sponsor: " " }).map((item) => item.id)).toEqual(["input:sponsor", "structuring:1"]);
  });

  it("asks which template only when the run has two or more", () => {
    expect(templateQuestion([])).toBeNull();
    expect(templateQuestion([file("long", "template")])).toBeNull();
    expect(templateQuestion([file("long", "template"), file("short", "template")])).toMatchObject({ kind: "template", options: ["long.docx", "short.docx"] });
  });
});

describe("the questions before a test document", () => {
  it("puts the template choice first, then the declared needs with the answers found, then what the text asks, the sub skills' text read too", async () => {
    const { deps, genai } = setup();
    await deps.skills.append(subSkill(), [], { writeKind: "manual_save", createdBy: MAYA });
    genai.script(
      JSON.stringify({
        declared: [
          { id: "input:study_phase", suggestion: "Phase 3", source: "Document 1, page 2", answered: false },
          { id: "structuring:1", suggestion: "No", source: "the test case", answered: true },
        ],
        questions: [
          { question: "Which species did the study use?", kind: "text", options: [], suggestion: "Rat", source: "Document 1, page 1", answered: false },
          { question: "Which dose unit should the PK table use?", kind: "choice", options: ["mg", "mg/kg"], suggestion: "g", source: "", answered: false },
          { question: "Already settled?", kind: "text", options: [], suggestion: "Yes", source: "the test case", answered: true },
        ],
      }),
    );
    const row = skill({ files: [file("long", "template"), file("short", "template"), file("study", "input")] });
    const result = await preRunQuestions(deps, row, "", "No DDI section.", { sponsor: "Acme Pharma" });

    expect(result.templates).toEqual(["long.docx", "short.docx"]);
    expect(result.note).toBe("");
    expect(result.questions.map((item) => [item.id, item.suggestion, item.source])).toEqual([
      ["template", "", ""],
      ["input:study_phase", "Phase 3", "Document 1, page 2"],
      ["structuring:1", "No", "the test case"],
      ["q1", "Rat", "Document 1, page 1"],
      ["q2", "", ""],
    ]);
    const prompt = promptOf(genai.requests[0]);
    expect(prompt).toContain("- input:study_phase: What should \"1. Study phase\" say? Options: Phase 3");
    expect(prompt).not.toContain("input:sponsor");
    expect(prompt).toContain("The sub skills that write some of its sections:");
    expect(prompt).toContain("Confirm the dose unit with the author.");
    expect(prompt).toContain("The author's test case:\nNo DDI section.");
  });

  it("asks nothing when the skill declares nothing, has one template and its text asks nothing", async () => {
    const { deps, genai } = setup();
    genai.script(JSON.stringify({ declared: [], questions: [] }));
    const row = skill({ structuring_questions: [], sections: [{ name: "Background", content: "**Expectation:** Summarise." }], files: [file("only", "template")] });
    expect(await preRunQuestions(deps, row, "", "")).toEqual({ questions: [], templates: ["only.docx"], note: "" });
    expect(promptOf(genai.requests[0])).toContain("The skill declares no questions of its own.");
  });

  it("still asks the declared needs, with a note, when the model fails", async () => {
    const { deps, genai } = setup();
    genai.script(new Error("boom"));
    const result = await preRunQuestions(deps, skill(), "", "");
    expect(result.questions.map((item) => item.id)).toEqual(["input:study_phase", "input:sponsor", "structuring:1"]);
    expect(result.note).toContain("declared needs are asked below");
  });

  it("reads a tester's own templates and answers from their latest run, never the creator's", async () => {
    const { deps, genai } = setup();
    genai.script(JSON.stringify({ declared: [], questions: [] }));
    const tester = "sam.okafor@example.com";
    const row = skill({
      status: "mvp-review",
      testers: [{ email: tester, name: "Sam", status: "assigned", verdict: "" }],
      files: [file("a", "template"), file("b", "template"), file("t", "test-template", "testing", tester)],
      iterations: [
        { id: "own", output: "x", rules: "", guardrails: "", criteria: "", created_at: "", model: "", generated_by: "Sam", generated_by_email: tester, units: [{ sectionId: "study-phase", heading: "", contentMd: "", status: "FILLED_CITED", citations: [], hash: "" }], answers: { study_phase: "Phase 2" } },
      ],
    });
    const result = await preRunQuestions(deps, row, tester, "");
    expect(result.templates).toEqual(["t.docx"]);
    expect(result.questions.map((item) => item.id)).toEqual(["input:sponsor", "structuring:1"]);
  });
});
