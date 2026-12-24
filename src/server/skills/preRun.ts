// DF-457: what a skill needs from the document author before a test document is generated, so the skill
// creator and the SME testers can test it in Skill Studio. Only what the skill cannot settle by itself is asked:
//
// - its declared needs (lib/sectionKinds.ts sectionNeeds): each input its sections take, with the values that
//   decide a conditional section offered as choices, and its structuring questions. Read without the model. An
//   input the test panel already holds an answer for is not asked again;
// - what its text, and the text of the sub skills that write its sections, tells the writer to ask, confirm or
//   let the author choose: read by one model call, which also suggests every answer from the run's input documents
//   and the author's test case. A question of the text the test case already answers is not asked;
// - which template the run follows, only when it has two or more (runTemplates.ts). With one, the run follows it;
//   with none, the run goes without one, as before, and nothing is asked.
//
// A suggested answer is shown to the author as found, to change or keep; the author decides, never the model.
import type { Deps } from "../deps";
import { GenAIError } from "../genai/vertex";
import type { SkillFile, SkillPreRun, SkillPreRunQuestion, SkillRecord } from "../../shared/api/skills";
import { authorNeeds, skillOutline } from "../agents/request";
import { declaredQuestions as sectionQuestions, questionsView, reasonLines, type InputQuestion } from "../../lib/questions";
import { buildRequestParts } from "./generate";
import { runTemplates } from "./runTemplates";
import { readSampleUnits } from "../../lib/sampleRun";
import { ownRun, sampleInputFiles } from "./sample";
import { resolveSubSkills, subSkillPrompt } from "./subSkills";
import { composeMarkdown, withoutDocumentList } from "./workspace";

const TIMEOUT_MS = 90_000;
const MAX_QUESTIONS = 12;

export const PRE_RUN_INSTRUCTION = `You prepare the questions a document skill needs its author to answer before writing.

You are given the skill, the questions it already declares (each with an id), the author's test case, and the input
documents the document will be written from.

First, for each declared question, look for its answer:
- suggestion: the answer the test case or the input documents give, copied exactly; for a question with options, one
  of the options when the answer matches one. Leave it empty when neither says. Never guess.
- source: where it was found ("the test case", or the document number and page or section); empty with no suggestion.
- answered: true when the test case answers it plainly.

Then read the skill's text, including the sub skills that write its sections, for every instruction that tells the
writer to:
- ask, confirm or check something with the author or user,
- let the author choose between options,
- extract values (metadata such as a study number, product name or version) and have the author approve or correct them,
- or write a section only when a condition holds that only the author can settle (a decision tree).

Return one question for each, in the order the skill gives them, and none that repeats a declared question or asks for
the same value under other words. Ask only what the skill calls for: never invent a question, and never ask which
template to use, which is handled separately. For each:
- question: plain words addressed to the author.
- kind: "choice" when the skill names the options, otherwise "text".
- options: the options the skill names, for a choice; otherwise an empty list.
- suggestion, source, answered: as above.

When the skill asks for values to be extracted and approved, return one text question per value, with the
extracted value as the suggestion. Return at most ${MAX_QUESTIONS} questions, and an empty list when the skill calls for none.`;

const FOUND = {
  type: "object",
  properties: {
    suggestion: { type: "string" },
    source: { type: "string" },
    answered: { type: "boolean" },
  },
  required: ["suggestion", "source", "answered"],
} as const;

export const PRE_RUN_JSON_SCHEMA: Record<string, unknown> = {
  type: "object",
  properties: {
    declared: {
      type: "array",
      items: { ...FOUND, properties: { id: { type: "string" }, ...FOUND.properties }, required: ["id", ...FOUND.required] },
    },
    questions: {
      type: "array",
      items: {
        ...FOUND,
        properties: {
          question: { type: "string" },
          kind: { type: "string", enum: ["choice", "text"] },
          options: { type: "array", items: { type: "string" } },
          ...FOUND.properties,
        },
        required: ["question", "kind", "options", ...FOUND.required],
      },
    },
  },
  required: ["declared", "questions"],
};

// Which template the run follows, asked only when there is a real choice.
export function templateQuestion(templates: readonly SkillFile[]): SkillPreRunQuestion | null {
  if (templates.length < 2) return null;
  return {
    id: "template", kind: "template", question: "Which template should this document follow?",
    options: templates.map((item) => item.name), suggestion: "", source: "", input_key: "", why: [],
  };
}

const INPUT_ID = "input:";
const STRUCTURING_ID = "structuring:";

const isAnswer = (value: unknown): value is string => typeof value === "string" && value.trim() !== "";

// This viewer's answers from their latest test document, as the test panel pre-fills them (sample.ts sampleTestRun).
function storedAnswers(skill: SkillRecord, testerEmail: string): Record<string, string> {
  const email = testerEmail.trim().toLowerCase();
  const owner = !email;
  const latest = skill.iterations.filter((item) => readSampleUnits(item.units).length > 0 && ownRun(item, email, owner)).at(-1);
  return latest?.answers ?? {};
}

// The question for one input the skill's sections take: the values that make a conditional section apply are its
// options, and the author may still answer in their own words.
function inputQuestion(item: InputQuestion): SkillPreRunQuestion {
  const options = [...new Set(item.why.decides.flatMap((decided) => decided.oneOf))];
  return {
    id: `${INPUT_ID}${item.key}`,
    kind: options.length ? "choice" : "text",
    question: item.question,
    options,
    suggestion: "",
    source: "",
    input_key: item.key,
    why: reasonLines(item),
  };
}

// The skill's declared needs, read without the model: its inputs not yet answered, then its structuring questions.
export function declaredQuestions(skill: SkillRecord, answered: Record<string, string>): SkillPreRunQuestion[] {
  const outline = skillOutline(skill);
  const headings = new Map(outline.map(({ id, parsed }) => [id, parsed.heading || id]));
  // Each input in the words its section declares, as the test panel and a real document ask it.
  const view = questionsView(skill.id, authorNeeds(skill), headings, null, sectionQuestions(outline));
  const inputs = view.inputs.filter((item) => !isAnswer(answered[item.key])).map(inputQuestion);
  const structuring = view.structuring.map((item, index) => ({
    id: `${STRUCTURING_ID}${index + 1}`,
    kind: "text" as const,
    question: item.question,
    options: [],
    suggestion: "",
    source: "",
    input_key: "",
    why: ["Shapes the document's structure."],
  }));
  return [...inputs, ...structuring];
}

interface Found {
  suggestion?: unknown;
  source?: unknown;
  answered?: unknown;
}

interface ModelQuestion extends Found {
  question?: unknown;
  kind?: unknown;
  options?: unknown;
}

interface ModelReply {
  declared?: (Found & { id?: unknown })[];
  questions?: ModelQuestion[];
}

const text = (value: unknown): string => (typeof value === "string" ? value.trim() : "");

// The answer the model found, as the question takes it. `strict`: the skill's text names the options, so only one of
// them stands. A declared input's value is the author's own words, so whatever was found stands.
function suggested(question: Pick<SkillPreRunQuestion, "kind" | "options">, found: Found, strict: boolean): Pick<SkillPreRunQuestion, "suggestion" | "source"> {
  const offered = text(found.suggestion);
  const suggestion = strict && question.kind === "choice" && !question.options.includes(offered) ? "" : offered;
  return { suggestion, source: suggestion ? text(found.source) : "" };
}

function parseReply(raw: string): ModelReply {
  const parsed = JSON.parse(raw.trim()) as ModelReply;
  return { declared: Array.isArray(parsed.declared) ? parsed.declared : [], questions: Array.isArray(parsed.questions) ? parsed.questions : [] };
}

// The declared questions with the answers the model found for them.
function withFound(declared: readonly SkillPreRunQuestion[], reply: ModelReply): SkillPreRunQuestion[] {
  const byId = new Map((reply.declared ?? []).filter((item) => typeof item.id === "string").map((item) => [item.id as string, item]));
  return declared.map((question) => {
    const found = byId.get(question.id);
    return found ? { ...question, ...suggested(question, found, false) } : question;
  });
}

// The questions read from the skill's text, those the test case already answers left out.
function textQuestions(reply: ModelReply): SkillPreRunQuestion[] {
  return (reply.questions ?? [])
    .filter((item) => text(item.question) && item.answered !== true)
    .slice(0, MAX_QUESTIONS)
    .map((item, index) => {
      const options = Array.isArray(item.options) ? item.options.filter((option): option is string => typeof option === "string" && Boolean(option.trim())) : [];
      const kind = item.kind === "choice" && options.length > 1 ? "choice" : "text";
      const shape = { kind, options: kind === "choice" ? options : [] } as const;
      return { id: `q${index + 1}`, ...shape, question: text(item.question), ...suggested(shape, item, true), input_key: "", why: [] };
    });
}

function questionsPrompt(skill: SkillRecord, declared: readonly SkillPreRunQuestion[], subSkills: string, testInputs: string, files: readonly SkillFile[]): string {
  const skillMd = withoutDocumentList(skill.skill_markdown.trim() || composeMarkdown(skill));
  const parts = [`The skill (skill.md):\n${skillMd.trim()}`];
  if (skill.instructions.trim()) parts.push(`The skill's rules:\n${skill.instructions.trim()}`);
  if (skill.guardrails.trim()) parts.push(`The skill's guardrails:\n${skill.guardrails.trim()}`);
  if (subSkills.trim()) parts.push(`The sub skills that write some of its sections:\n${subSkills.trim()}`);
  parts.push(
    declared.length
      ? `The questions the skill already declares (answer these by id; do not repeat them):\n${declared
          .map((item) => `- ${item.id}: ${item.question}${item.options.length ? ` Options: ${item.options.join(" | ")}` : ""}`)
          .join("\n")}`
      : "The skill declares no questions of its own.",
  );
  parts.push(testInputs.trim() ? `The author's test case:\n${testInputs.trim()}` : "The author gave no test case.");
  parts.push(files.length ? `${files.length} input document(s) follow, for the suggested answers.` : "No input documents are attached, so suggest only what the test case says.");
  return parts.join("\n\n");
}

// The questions for the caller's next test document. A model failure still returns the template choice and the
// skill's declared needs, with a note, so the run is never blocked by this step.
export async function preRunQuestions(
  deps: Pick<Deps, "genai" | "objects" | "config" | "skills">,
  skill: SkillRecord,
  testerEmail: string,
  testInputs: string,
  answers: Record<string, string> = {},
): Promise<SkillPreRun> {
  const templates = runTemplates(skill, testerEmail);
  const asked = templateQuestion(templates);
  const files = sampleInputFiles(skill, testerEmail);
  const answered = { ...storedAnswers(skill, testerEmail), ...answers };
  let declared = declaredQuestions(skill, answered);
  let fromText: SkillPreRunQuestion[] = [];
  let note = "";
  try {
    // The sub skills as a test run would use them; a link a run would refuse adds nothing here.
    const routes = await resolveSubSkills(deps.skills, skill, { test: true }).catch(() => undefined);
    const raw = await deps.genai.generate({
      task: "preRun",
      model: deps.config.documentModel,
      systemInstruction: PRE_RUN_INSTRUCTION,
      contents: await buildRequestParts(deps.objects, skill, questionsPrompt(skill, declared, subSkillPrompt(routes), testInputs, files), files),
      temperature: 0.1,
      maxOutputTokens: 8192,
      responseJsonSchema: PRE_RUN_JSON_SCHEMA,
      thinkingLevel: deps.config.documentModel.startsWith("gemini-3") ? "low" : undefined,
      timeoutMs: TIMEOUT_MS,
    });
    const reply = parseReply(raw);
    declared = withFound(declared, reply);
    fromText = textQuestions(reply);
  } catch (error) {
    const status = error instanceof GenAIError ? error.status : undefined;
    console.error(JSON.stringify({ at: "skills/preRun.preRunQuestions", skillId: skill.id, status: status ?? 502, error: error instanceof Error ? error.message : String(error) }));
    note = "The skill's text could not be read for its questions this time. Its declared needs are asked below; generate anyway, or try again.";
  }
  return { questions: [...(asked ? [asked] : []), ...declared, ...fromText], templates: templates.map((item) => item.name), note };
}
