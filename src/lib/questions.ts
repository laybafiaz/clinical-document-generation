// What a document asks its author before it is generated, and what the author answered: the questions view the
// questions route returns, the stored answers on the document row, and which sections an answer change touches.
// Pure: no I/O and no server imports, so the questions panel and the routes read the same rules.
//
// Nothing here infers an answer. A skipped or unanswered input is simply not sent, so the agents return the
// sections it fills as NEEDS_AUTHOR. Values are kept exactly as the author typed them; only a value that is
// empty or all whitespace counts as no answer.

import type { SectionNeeds } from "./sectionKinds";
import { readDecisionRecords, type DecisionRecord } from "./decisionRecords";

// The answers stored on a document (document_versions.inputs, as JSON).
export interface StoredAnswers {
  // Input key -> the author's value, sent to the agents as the request's `inputs`.
  answers: Record<string, string>;
  // Structuring question (its text) -> the author's answer. Sent to the agents in the author's instructions
  // (withStructuringAnswers), as the contract has no field of their own for them.
  structuring: Record<string, string>;
  // Input keys the author chose not to answer.
  skipped: string[];
  // Structuring questions the author chose not to answer, kept apart from the input keys: a question may have the
  // same text as an input key.
  skippedStructuring: string[];
  // Who saved them last, and when (ISO 8601).
  answeredBy: string;
  answeredAt: string;
  // The author's answers to the decisions a draft left them (lib/decisions.ts), by decision key. Absent when none.
  decisions?: Record<string, DecisionRecord>;
}

export interface SectionRef {
  id: string;
  heading: string;
}

export interface DecidedSection extends SectionRef {
  // The values of the input that make the section apply.
  oneOf: string[];
}

export interface InputQuestion {
  kind: "input";
  key: string;
  label: string;
  question: string;
  why: { fills: SectionRef[]; picksColumnOf: SectionRef[]; decides: DecidedSection[] };
  answer: string | null;
  skipped: boolean;
}

export interface StructuringQuestion {
  kind: "structuring";
  // The question's own text is its key, in `structuring` and `skippedStructuring`.
  key: string;
  question: string;
  answer: string | null;
  skipped: boolean;
}

export type QuestionItem = InputQuestion | StructuringQuestion;

export interface QuestionsView {
  documentId: string;
  inputs: InputQuestion[];
  structuring: StructuringQuestion[];
  total: number;
  answered: number;
  skipped: number;
  // Every item answered.
  complete: boolean;
  // At most NEXT_SIZE items neither answered nor skipped, inputs in outline order, then structuring questions.
  next: QuestionItem[];
  answeredBy: string | null;
  answeredAt: string | null;
}

export const NEXT_SIZE = 2;

const isAnswer = (value: unknown): value is string => typeof value === "string" && value.trim() !== "";

// Set a key as the object's own property. A plain assignment of "__proto__", an id the contract accepts, would set
// the object's prototype instead, and the answer would be lost.
export function setOwn<T>(target: Record<string, T>, key: string, value: T): void {
  Object.defineProperty(target, key, { value, enumerable: true, writable: true, configurable: true });
}

const stringList = (raw: unknown): string[] =>
  Array.isArray(raw) ? [...new Set(raw.filter((item): item is string => typeof item === "string"))] : [];

function stringMap(raw: unknown): Record<string, string> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  return Object.fromEntries(Object.entries(raw as Record<string, unknown>).filter((entry): entry is [string, string] => isAnswer(entry[1])));
}

// The stored answers read back from the row's JSON, or null when there are none or they cannot be read. What
// cannot be read is dropped, never repaired into something else.
export function readStoredAnswers(raw: unknown): StoredAnswers | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const record = raw as Record<string, unknown>;
  const decisions = readDecisionRecords(record.decisions);
  return {
    answers: stringMap(record.answers),
    structuring: stringMap(record.structuring),
    skipped: stringList(record.skipped),
    skippedStructuring: stringList(record.skippedStructuring),
    answeredBy: typeof record.answeredBy === "string" ? record.answeredBy : "",
    answeredAt: typeof record.answeredAt === "string" ? record.answeredAt : "",
    ...(Object.keys(decisions).length ? { decisions } : {}),
  };
}

// One save from the author: values for inputs and structuring questions, and what they skip. A null, empty or
// all-whitespace value clears that answer (the item is asked again). Answering an item un-skips it; skipping an
// item clears its answer. An item answered and skipped in the same change counts as answered. Input keys are
// skipped under `skipped` and structuring questions under `skippedStructuring`, as they are answered apart.
export interface AnswerChange {
  answers?: Record<string, string | null>;
  structuring?: Record<string, string | null>;
  skipped?: string[];
  skippedStructuring?: string[];
}

export function mergeAnswers(previous: StoredAnswers | null, change: AnswerChange, who: string, at: string): StoredAnswers {
  const answers = { ...(previous?.answers ?? {}) };
  const structuring = { ...(previous?.structuring ?? {}) };
  const skipped = new Set(previous?.skipped ?? []);
  const skippedStructuring = new Set(previous?.skippedStructuring ?? []);
  const skip = (target: Record<string, string>, skips: Set<string>, keys: readonly string[] | undefined) => {
    for (const key of keys ?? []) {
      skips.add(key);
      delete target[key];
    }
  };
  const apply = (target: Record<string, string>, skips: Set<string>, given: Record<string, string | null> | undefined) => {
    for (const [key, value] of Object.entries(given ?? {})) {
      if (isAnswer(value)) {
        setOwn(target, key, value);
        skips.delete(key);
      } else {
        delete target[key];
      }
    }
  };
  skip(answers, skipped, change.skipped);
  skip(structuring, skippedStructuring, change.skippedStructuring);
  apply(answers, skipped, change.answers);
  apply(structuring, skippedStructuring, change.structuring);
  // The decisions are not this change's to touch: they are kept as they were (server/documents/decisions.ts).
  const decisions = previous?.decisions && Object.keys(previous.decisions).length ? { decisions: previous.decisions } : {};
  return { answers, structuring, skipped: [...skipped], skippedStructuring: [...skippedStructuring], answeredBy: who, answeredAt: at, ...decisions };
}

// The inputs the agents get: the stored answers for the keys the skill needs now, nothing else. A key the skill
// no longer uses is not sent; a skipped or unanswered key is absent, so its sections come back NEEDS_AUTHOR.
export function inputsFor(needs: Pick<SectionNeeds, "inputs">, stored: StoredAnswers | null): Record<string, string> {
  const answers = stored?.answers ?? {};
  return Object.fromEntries(needs.inputs.flatMap((need) => (Object.hasOwn(answers, need.key) ? [[need.key, answers[need.key]]] : [])));
}

// The structuring answers the agents get: the stored answers to the questions the skill asks now, nothing else.
export function structuringFor(needs: Pick<SectionNeeds, "structuringQuestions">, stored: StoredAnswers | null): Record<string, string> {
  const answers = stored?.structuring ?? {};
  return Object.fromEntries([...new Set(needs.structuringQuestions)].flatMap((question) => (Object.hasOwn(answers, question) && answers[question].trim() ? [[question, answers[question]]] : [])));
}

export const STRUCTURING_ANSWERS_HEADING = "The author's answers to the skill's questions:";

// The author's instructions with the answers to the skill's structuring questions after them, one line each. The
// contract has no field of their own for these answers, so they ride in the author's instructions, which the drafter
// already reads. With no answer the instructions are returned exactly as given; with neither, undefined.
export function withStructuringAnswers(instructions: string | undefined, structuring: Readonly<Record<string, string>>): string | undefined {
  const answers = Object.entries(structuring).filter(([, answer]) => answer.trim());
  if (!answers.length) return instructions;
  const block = [STRUCTURING_ANSWERS_HEADING, ...answers.map(([question, answer]) => `- ${question.trim()} Answer: ${answer.trim()}`)].join("\n");
  return instructions?.trim() ? `${instructions.trim()}\n\n${block}` : block;
}

// Each section's declared question (metadata `question`, set when the colleague confirms a prompt in the Skill
// Builder), by section id; sections without one are left out.
export function declaredQuestions(sections: readonly { id: string; metadata?: Record<string, unknown> | null }[]): Map<string, string> {
  return new Map(
    sections.flatMap(({ id, metadata }) => {
      const question = typeof metadata?.question === "string" ? metadata.question.trim() : "";
      return question ? [[id, question] as const] : [];
    }),
  );
}

// The question for an input, from the heading of the first section that uses it.
export function questionText(label: string, picksColumnOnly: boolean): string {
  const name = label.trim();
  if (name.endsWith("?")) return name;
  return picksColumnOnly ? `Which column should "${name}" use?` : `What should "${name}" say?`;
}

// The questions view for a document: every input need and structuring question with its reason and current
// answer, and the next ones to ask.
export function questionsView(
  documentId: string,
  needs: Pick<SectionNeeds, "inputs" | "conditions" | "structuringQuestions">,
  headings: ReadonlyMap<string, string>,
  stored: StoredAnswers | null,
  // Section id -> the question its section declares (declaredQuestions). An input is asked in the words of the first
  // section it fills that has one; otherwise in the form its heading gives (questionText).
  declared: ReadonlyMap<string, string> = new Map(),
): QuestionsView {
  const ref = (id: string): SectionRef => ({ id, heading: headings.get(id) ?? id });
  const order = new Map([...headings.keys()].map((id, index) => [id, index]));
  const firstUse = (need: SectionNeeds["inputs"][number]) =>
    Math.min(...[...need.fills, ...need.picksColumnOf, ...need.decides].map((id) => order.get(id) ?? Number.MAX_SAFE_INTEGER));
  const skipped = new Set(stored?.skipped ?? []);
  const skippedStructuring = new Set(stored?.skippedStructuring ?? []);
  const answers = stored?.answers ?? {};
  const structuringAnswers = stored?.structuring ?? {};

  const inputs: InputQuestion[] = [...needs.inputs]
    .map((need, index) => ({ need, index, at: firstUse(need) }))
    .sort((a, b) => a.at - b.at || a.index - b.index)
    .map(({ need }) => {
      const answer = Object.hasOwn(answers, need.key) ? answers[need.key] : null;
      return {
        kind: "input" as const,
        key: need.key,
        label: need.label,
        question: need.fills.map((id) => declared.get(id) ?? "").find(Boolean) ?? questionText(need.label, need.fills.length === 0 && need.picksColumnOf.length > 0),
        why: {
          fills: need.fills.map(ref),
          picksColumnOf: need.picksColumnOf.map(ref),
          decides: need.decides.map((id) => ({
            ...ref(id),
            oneOf: needs.conditions.find((condition) => condition.section === id && condition.inputKey === need.key)?.oneOf ?? [],
          })),
        },
        answer,
        skipped: answer === null && skipped.has(need.key),
      };
    });
  const structuring: StructuringQuestion[] = [...new Set(needs.structuringQuestions)].map((question) => {
    const answer = Object.hasOwn(structuringAnswers, question) ? structuringAnswers[question] : null;
    return { kind: "structuring", key: question, question, answer, skipped: answer === null && skippedStructuring.has(question) };
  });
  const items: QuestionItem[] = [...inputs, ...structuring];
  const answered = items.filter((item) => item.answer !== null).length;
  const skippedCount = items.filter((item) => item.skipped).length;
  return {
    documentId,
    inputs,
    structuring,
    total: items.length,
    answered,
    skipped: skippedCount,
    complete: answered === items.length,
    next: items.filter((item) => item.answer === null && !item.skipped).slice(0, NEXT_SIZE),
    answeredBy: stored?.answeredBy || null,
    answeredAt: stored?.answeredAt || null,
  };
}

// Whether the author must be asked before the first generation: there are questions, and some are neither
// answered nor skipped.
export function needsAsking(view: Pick<QuestionsView, "next">): boolean {
  return view.next.length > 0;
}

// The input keys whose value the agents would see differently after a change: set, changed, cleared or skipped.
export function changedInputKeys(before: StoredAnswers | null, after: StoredAnswers | null): string[] {
  const a = before?.answers ?? {};
  const b = after?.answers ?? {};
  const own = (answers: Record<string, string>, key: string) => (Object.hasOwn(answers, key) ? answers[key] : undefined);
  return [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((key) => own(a, key) !== own(b, key));
}

// The sections whose content a change to these input keys touches, in outline order: the input sections they
// fill, the extract sections whose column they pick, the conditional sections they decide, and, transitively,
// every section whose condition reads one of those sections.
export function affectedSections(
  needs: Pick<SectionNeeds, "inputs" | "conditions">,
  outlineIds: readonly string[],
  changedKeys: readonly string[],
): string[] {
  const keys = new Set(changedKeys);
  const affected = new Set<string>();
  for (const need of needs.inputs) {
    if (!keys.has(need.key)) continue;
    for (const id of [...need.fills, ...need.picksColumnOf, ...need.decides]) affected.add(id);
  }
  for (let grew = affected.size > 0; grew; ) {
    grew = false;
    for (const condition of needs.conditions) {
      if (affected.has(condition.field) && !affected.has(condition.section)) {
        affected.add(condition.section);
        grew = true;
      }
    }
  }
  return outlineIds.filter((id) => affected.has(id));
}

// --- the panel's words ------------------------------------------------------------------------------------------

const headingList = (refs: readonly SectionRef[]) => refs.map((ref) => ref.heading).join(", ");

// The reason lines shown under a question: which sections it fills, which columns it picks, and which conditional
// sections it decides, with the values that make them apply.
export function reasonLines(item: QuestionItem): string[] {
  if (item.kind === "structuring") return ["Shapes the document's structure. Your answer is sent to the drafter with the document's instructions."];
  const lines: string[] = [];
  if (item.why.fills.length) lines.push(`Fills: ${headingList(item.why.fills)}`);
  if (item.why.picksColumnOf.length) lines.push(`Picks the column of: ${headingList(item.why.picksColumnOf)}`);
  for (const decided of item.why.decides) {
    const when = decided.oneOf.length ? ` (when ${decided.oneOf.join(" or ")})` : "";
    lines.push(`Decides whether: ${decided.heading} applies${when}`);
  }
  return lines;
}

export function progressLine(view: Pick<QuestionsView, "answered" | "total">): string {
  return `${view.answered} of ${view.total} answered`;
}
