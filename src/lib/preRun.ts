import type { SkillPreRunQuestion } from "@/shared/api/skills";

// The most the test case may hold: the author's instructions the document agents take (agents/contract.ts LIMITS).
export const MAX_TEST_CASE_CHARS = 4_000;

// The questions worth asking: a template question with nothing to choose between (a server built before the no-template
// question went) is dropped here too, so the run goes without a template, unasked.
export function askable(questions: readonly SkillPreRunQuestion[]): SkillPreRunQuestion[] {
  return questions.filter((question) => question.kind !== "template" || question.options.length > 1);
}

// The starting answer to each question: the suggestion from the input documents, or nothing.
export function startingAnswers(questions: readonly SkillPreRunQuestion[]): Record<string, string> {
  return Object.fromEntries(questions.map((question) => [question.id, question.suggestion]));
}

// A question whose answer was found in the input documents or the test case: shown as found, to keep or change.
export function foundAnswer(question: SkillPreRunQuestion): boolean {
  return question.kind !== "template" && question.suggestion.trim() !== "";
}

// The question's options, as the form offers them: the template's are the only answers; any other question also
// takes the author's own words.
export function allowsOtherAnswer(question: SkillPreRunQuestion): boolean {
  return question.kind !== "template";
}

export interface PreRunChoice {
  // The test case with the answers that are not request inputs added under it.
  test_inputs: string;
  // The chosen template by name, or "".
  template: string;
  // The answers to the skill's declared inputs, by input key, for the document agents.
  answers: Record<string, string>;
}

// The run's options from the author's answers: the chosen template by name; the answers to the skill's declared
// inputs by input key, sent as the request's inputs when the document agents write the document (and added to the
// test case instead when the model path does, which takes no inputs); and the other answers added to the test case
// under the author's own, so the run (and any regeneration of it) is written from them.
export function preRunOptions(
  testCase: string,
  questions: readonly SkillPreRunQuestion[],
  answers: Record<string, string>,
  options: { agents: boolean } = { agents: true },
): PreRunChoice {
  let template = "";
  const lines: string[] = [];
  const inputs: Record<string, string> = {};
  for (const question of questions) {
    const answer = (answers[question.id] ?? "").trim();
    if (!answer) continue;
    if (question.kind === "template") {
      if (question.options.includes(answer)) template = answer;
      continue;
    }
    if (question.input_key && options.agents) inputs[question.input_key] = answer;
    else lines.push(`- ${question.question} ${answer}`);
  }
  const block = lines.length ? `The author's answers to the skill's questions:\n${lines.join("\n")}` : "";
  return { test_inputs: [testCase.trim(), block].filter(Boolean).join("\n\n"), template, answers: inputs };
}
