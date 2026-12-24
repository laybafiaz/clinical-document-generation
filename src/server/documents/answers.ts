import {
  affectedSections,
  changedInputKeys,
  declaredQuestions,
  inputsFor,
  mergeAnswers,
  questionsView,
  structuringFor,
  withStructuringAnswers,
  type AnswerChange,
  type QuestionsView,
  type StoredAnswers,
} from "../../lib/questions";
import type { SectionNeeds } from "../../lib/sectionKinds";
import type { SkillRecord } from "../../shared/api/skills";
import { LIMITS } from "../agents/contract";
import { authorNeeds, checkedInputs, skillOutline } from "../agents/request";
import type { Deps } from "../deps";
import { HttpError } from "../errors";
import { withDocumentLock } from "../locks";

// The author's answers to what a document's skill asks before generation: read into the questions view, checked
// and stored on the document's row, and handed to the generate route as the request's `inputs`.
//
// DECIDED: input answers reach the agents as the request's `inputs`. Structuring answers are not inputs (no section
// fills from one) and the contract has no field of their own for them, so they go in the request's author
// instructions, after the document's own (documentInstructions), held to that field's limits like the rest of it.
//
// DECIDED: nothing is inferred. An unanswered or skipped input is not sent, so the agents return the sections it
// fills as NEEDS_AUTHOR. A value is stored exactly as typed; one that is empty or all whitespace is no answer.

export interface SkillQuestions {
  needs: SectionNeeds;
  // Section id -> heading, in outline order (the ids the request sends).
  headings: Map<string, string>;
  // Section id -> the question the section declares, for the sections that declare one.
  declared: Map<string, string>;
}

export function skillQuestions(skill: SkillRecord): SkillQuestions {
  const outline = skillOutline(skill);
  return {
    needs: authorNeeds(skill),
    headings: new Map(outline.map(({ id, parsed }) => [id, parsed.heading || id])),
    declared: declaredQuestions(outline),
  };
}

const refuse = (status: number, code: string, message: string, details?: unknown) => new HttpError(status, code, message, details);

async function storedAnswers(deps: Deps, documentId: string): Promise<StoredAnswers | null> {
  return (await deps.documents.currentOf(documentId))?.document.inputs ?? null;
}

export async function documentQuestions(deps: Deps, documentId: string, skill: SkillRecord): Promise<QuestionsView> {
  const { needs, headings, declared } = skillQuestions(skill);
  return questionsView(documentId, needs, headings, await storedAnswers(deps, documentId), declared);
}

// The inputs the generate route sends for this document: its stored answers to the keys the skill needs.
export async function documentInputs(deps: Deps, documentId: string, skill: SkillRecord): Promise<Record<string, string>> {
  return inputsFor(authorNeeds(skill), await storedAnswers(deps, documentId));
}

// The author's instructions the generate route sends for this document: the document's own, then its stored answers
// to the structuring questions the skill asks now. With no such answer, the document's instructions unchanged. The
// request builder holds the whole text to the contract (agents/instructions.ts authorInstructions): refused, never cut.
export async function documentInstructions(deps: Deps, documentId: string, skill: SkillRecord, instructions: string | undefined): Promise<string | undefined> {
  return withStructuringAnswers(instructions, structuringFor(authorNeeds(skill), await storedAnswers(deps, documentId)));
}

// --- the change -------------------------------------------------------------------------------------------------

const isRecord = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === "object" && !Array.isArray(value);

function answerMap(raw: unknown, field: string): Record<string, string | null> {
  if (raw === undefined) return {};
  if (!isRecord(raw)) throw refuse(400, "invalid_body", `${field} must be an object.`);
  const wrong = Object.values(raw).filter((value) => value !== null && typeof value !== "string").length;
  if (wrong) throw refuse(422, "invalid_answer", "An answer must be text.", { field, count: wrong });
  return raw as Record<string, string | null>;
}

// The author's change, held to what the skill asks: only the input keys and structuring questions the skill has,
// each value text of at most the contract's input length. Refusals name counts and keys, never a value.
export function checkedChange(body: unknown, needs: SectionNeeds): AnswerChange {
  if (!isRecord(body)) throw refuse(400, "invalid_body", "Send {answers, structuring?, skipped?, skippedStructuring?}.");
  const answers = answerMap(body.answers, "answers");
  const structuring = answerMap(body.structuring, "structuring");
  const skipped = keyList(body.skipped, "skipped");
  const skippedStructuring = keyList(body.skippedStructuring, "skippedStructuring");
  const inputKeys = new Set(needs.inputs.map((need) => need.key));
  const questions = new Set(needs.structuringQuestions);

  const unknownInputs = [...Object.keys(answers), ...skipped].filter((key) => !inputKeys.has(key)).length;
  if (unknownInputs) throw refuse(422, "unknown_input", "The skill does not ask for that input.", { count: unknownInputs });
  const unknownQuestions = [...Object.keys(structuring), ...skippedStructuring].filter((question) => !questions.has(question)).length;
  if (unknownQuestions) throw refuse(422, "unknown_question", "The skill does not ask that question.", { count: unknownQuestions });

  // The input values to the contract's own limits (request.ts checkedInputs: count, key, length).
  checkedInputs(Object.fromEntries(Object.entries(answers).filter((entry): entry is [string, string] => typeof entry[1] === "string")));
  const tooLong = Object.values(structuring).filter((value) => typeof value === "string" && value.length > LIMITS.input).length;
  if (tooLong) {
    throw refuse(422, "answer_too_long", `An answer is longer than ${LIMITS.input} characters.`, { count: tooLong, max: LIMITS.input });
  }
  return { answers, structuring, skipped, skippedStructuring };
}

function keyList(raw: unknown, field: string): string[] {
  if (raw === undefined) return [];
  if (!(Array.isArray(raw) && raw.every((item) => typeof item === "string"))) throw refuse(400, "invalid_body", `${field} must be a list of keys.`);
  return raw;
}

export interface SavedAnswers {
  view: QuestionsView;
  affectedSections: string[];
}

// Store the author's change on the document's row (a new row, written only if the row read is still current),
// and say which sections the change touches.
export async function saveAnswers(
  deps: Deps,
  documentId: string,
  skill: SkillRecord,
  body: unknown,
  who: string,
): Promise<SavedAnswers> {
  const { needs, headings, declared } = skillQuestions(skill);
  const change = checkedChange(body, needs);
  return withDocumentLock(documentId, async () => {
    const current = await deps.documents.currentOf(documentId);
    if (!current) throw refuse(404, "not_found", "Document not found.");
    const before = current.document.inputs ?? null;
    const now = deps.now();
    const after = mergeAnswers(before, change, who, now.toISOString());
    // The stored set of inputs, as the request will carry it, held to the contract too.
    checkedInputs(inputsFor(needs, after));
    await deps.documents.record({ ...current.document, inputs: after }, now, current.writtenAt);
    const changed = changedInputKeys(before, after);
    const affected = affectedSections(needs, [...headings.keys()], changed);
    console.log(
      JSON.stringify({
        at: "documents.answers.save",
        documentId,
        answered: Object.keys(after.answers).length,
        structuring: Object.keys(after.structuring).length,
        skipped: after.skipped.length + after.skippedStructuring.length,
        changed: changed.length,
        affected: affected.length,
      }),
    );
    return { view: questionsView(documentId, needs, headings, after, declared), affectedSections: affected };
  });
}
