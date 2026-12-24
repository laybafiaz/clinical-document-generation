import { describe, expect, it } from "vitest";
import { allowsOtherAnswer, askable, foundAnswer, MAX_TEST_CASE_CHARS, preRunOptions, startingAnswers } from "@/lib/preRun";
import type { SkillPreRunQuestion } from "@/shared/api/skills";

const question = (over: Partial<SkillPreRunQuestion>): SkillPreRunQuestion => ({
  id: "q1", kind: "text", question: "Q?", options: [], suggestion: "", source: "", input_key: "", why: [], ...over,
});

describe("the answers to what a skill needs before a test document", () => {
  it("starts each answer at the suggestion from the input documents", () => {
    expect(startingAnswers([question({ id: "q1", suggestion: "Phase 3" }), question({ id: "q2" })])).toEqual({ q1: "Phase 3", q2: "" });
  });

  it("never asks about a template there is no choice of, whatever the server sent", () => {
    const legacy = question({ id: "template", kind: "template", question: "No template is attached. Did you forget it?", options: [] });
    const one = question({ id: "template", kind: "template", options: ["only.docx"] });
    const choice = question({ id: "template", kind: "template", options: ["a.docx", "b.docx"] });
    const other = question({ id: "q1" });
    expect(askable([legacy, one, choice, other]).map((item) => item.id)).toEqual(["template", "q1"]);
    expect(askable([legacy])).toEqual([]);
  });

  it("tells a question answered from the documents from one still open, and which take the author's own words", () => {
    expect(foundAnswer(question({ suggestion: "Phase 3", source: "Document 1, p. 2" }))).toBe(true);
    expect(foundAnswer(question({ suggestion: "" }))).toBe(false);
    expect(foundAnswer(question({ kind: "template", options: ["a.docx", "b.docx"], suggestion: "a.docx" }))).toBe(false);
    expect(allowsOtherAnswer(question({ kind: "choice", options: ["Yes", "No"] }))).toBe(true);
    expect(allowsOtherAnswer(question({ kind: "template", options: ["a.docx", "b.docx"] }))).toBe(false);
  });

  it("names the chosen template apart, sends a declared input by its key, and adds the other answers under the test case", () => {
    const questions = [
      question({ id: "template", kind: "template", question: "Which template?", options: ["long.docx", "short.docx"] }),
      question({ id: "input:study_phase", kind: "choice", question: 'What should "Study phase" say?', options: ["Phase 2", "Phase 3"], input_key: "study_phase" }),
      question({ id: "structuring:1", question: "Is a victim DDI section required?" }),
      question({ id: "q1", kind: "choice", question: "Which population?", options: ["Adults", "Children"] }),
      question({ id: "q2", question: "Protocol number?" }),
    ];
    const answers = { template: "short.docx", "input:study_phase": "Phase 3", "structuring:1": "No", q1: "Adults", q2: " " };
    expect(preRunOptions(" A 10 mg tablet. ", questions, answers)).toEqual({
      template: "short.docx",
      answers: { study_phase: "Phase 3" },
      test_inputs: "A 10 mg tablet.\n\nThe author's answers to the skill's questions:\n- Is a victim DDI section required? No\n- Which population? Adults",
    });
    expect(preRunOptions("", questions, { template: "made-up.docx" })).toEqual({ template: "", answers: {}, test_inputs: "" });
  });

  it("adds a declared input to the test case when the model path writes the document, which takes no inputs", () => {
    const questions = [question({ id: "input:study_phase", question: 'What should "Study phase" say?', input_key: "study_phase" })];
    expect(preRunOptions("", questions, { "input:study_phase": "Phase 3" }, { agents: false })).toEqual({
      template: "",
      answers: {},
      test_inputs: 'The author\'s answers to the skill\'s questions:\n- What should "Study phase" say? Phase 3',
    });
    expect(MAX_TEST_CASE_CHARS).toBe(4_000);
  });
});
