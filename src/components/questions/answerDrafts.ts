import { setOwn, type AnswerChange, type QuestionItem, type QuestionsView } from "@/lib/questions";

// The text boxes' values, keyed `<kind>:<key>` so an input key and a structuring question never share a box.
export type Drafts = Record<string, string>;

export const draftKey = (item: Pick<QuestionItem, "kind" | "key">) => `${item.kind}:${item.key}`;

export const allItems = (view: Pick<QuestionsView, "inputs" | "structuring">): QuestionItem[] => [...view.inputs, ...view.structuring];

// The boxes prefilled with the current answers.
export function draftsFrom(items: readonly QuestionItem[]): Drafts {
  return Object.fromEntries(items.map((item) => [draftKey(item), item.answer ?? ""]));
}

// The change that saves these items' boxes: input values under `answers`, structuring ones under `structuring`.
// An item whose box is unchanged from its stored answer is left out, so a save only touches what was edited.
export function changeFrom(items: readonly QuestionItem[], drafts: Drafts): AnswerChange {
  const answers: Record<string, string | null> = {};
  const structuring: Record<string, string | null> = {};
  for (const item of items) {
    const value = drafts[draftKey(item)] ?? "";
    if (value === (item.answer ?? "")) continue;
    setOwn(item.kind === "input" ? answers : structuring, item.key, value.trim() ? value : null);
  }
  return { answers, structuring };
}

// The change that skips one item, under the list for its kind.
export function skipChange(item: Pick<QuestionItem, "kind" | "key">): AnswerChange {
  return item.kind === "input" ? { skipped: [item.key] } : { skippedStructuring: [item.key] };
}

// The boxes after a save: prefilled from the saved answers, and a box the author typed in that the save did not
// settle keeps what was typed while its item is still unanswered and not skipped. A skipped item's box is
// cleared, so a later Save from Edit cannot turn an item the author skipped into an answered one.
export function draftsAfterSave(prev: Drafts, saved: Pick<QuestionsView, "inputs" | "structuring">): Drafts {
  const items = allItems(saved);
  const unsaved = items
    .filter((item) => item.answer === null && !item.skipped && (prev[draftKey(item)] ?? "") !== "")
    .map((item) => [draftKey(item), prev[draftKey(item)]]);
  return { ...draftsFrom(items), ...Object.fromEntries(unsaved) };
}
