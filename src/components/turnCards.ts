// What the cards under a Builder reply show (components/SkillTurnCards.tsx): the reply's proposals sorted into the
// cards that answer them, and the words for each state. The ids, statuses and grouping come from the reply as the
// server kept it (skill-sessions/chat.ts settleTurn); nothing here decides what a card's answer does.
import type { SkillMessage, TurnPendingConfirmation, TurnSuggestion } from "@/shared/api/skills";

// A card's answer, posted as the chat request's accept or decline ids with no text.
export interface CardAnswer {
  accept?: string[];
  decline?: string[];
}

// The prompts the Builder proposes for the skill's author, held as confirmations (confirm.ts PROMPT_FIELDS).
const PROMPT_FIELDS = new Set(["input_section", "structuring_question"]);

// The run offer is answered by the Run button the chat already shows under the reply.
export const RUN_ACTION = "run";

export interface TurnCardSet {
  suggestions: TurnSuggestion[];
  // Open holds that disagree on one field (and section): asked as a choice, one of them or neither.
  choices: TurnPendingConfirmation[][];
  confirmations: TurnPendingConfirmation[];
  prompts: TurnPendingConfirmation[];
}

const isOpen = (entry: { status?: string }): boolean => (entry.status ?? "open") === "open";
const choiceKey = (change: TurnPendingConfirmation): string => `${change.field}|${(change.section ?? "").trim().toLowerCase()}`;

// Groups the open holds that disagree (as confirm.ts conflicting does: two or more for one field and section; a
// structuring question never conflicts). Only the latest reply's holds are still open to a choice.
function choiceGroups(changes: readonly TurnPendingConfirmation[], latest: boolean): TurnPendingConfirmation[][] {
  if (!latest) return [];
  const groups = new Map<string, TurnPendingConfirmation[]>();
  for (const change of changes) {
    if (!isOpen(change) || change.field === "structuring_question") continue;
    groups.set(choiceKey(change), [...(groups.get(choiceKey(change)) ?? []), change]);
  }
  return [...groups.values()].filter((group) => group.length > 1);
}

export function turnCards(message: Pick<SkillMessage, "suggestions" | "pending_confirmations">, latest: boolean): TurnCardSet {
  const changes = message.pending_confirmations ?? [];
  const choices = choiceGroups(changes, latest);
  const inChoice = new Set(choices.flat().map((change) => change.id));
  return {
    suggestions: (message.suggestions ?? []).filter((item) => item.action !== RUN_ACTION),
    choices,
    confirmations: changes.filter((change) => !PROMPT_FIELDS.has(change.field) && !inChoice.has(change.id)),
    prompts: changes.filter((change) => PROMPT_FIELDS.has(change.field) && !inChoice.has(change.id)),
  };
}

export const hasCards = (cards: TurnCardSet): boolean =>
  cards.suggestions.length + cards.choices.length + cards.confirmations.length + cards.prompts.length > 0;

// Whether an entry still takes an answer: open, on the latest reply.
export const answerable = (entry: { status?: string }, latest: boolean): boolean => latest && isOpen(entry);

const STATE_TEXT: Record<string, string> = {
  accepted: "Accepted",
  declined: "Not taken",
  lapsed: "Passed over",
  pending: "Asked next",
  carried: "Asked again in a later reply",
};

// The quiet line an entry shows once it takes no answer. An older reply's entry still marked open was never answered.
export function stateText(status: string | undefined, latest: boolean): string {
  const value = status ?? "open";
  if (value === "open") return latest ? "" : "Not answered";
  return STATE_TEXT[value] ?? value;
}

const FIELD_LABEL: Record<string, string> = {
  document_type: "Document type",
  name: "Skill name",
  description: "Purpose",
  template: "Template",
  restrict_sources: "Sources",
  remove_section: "Remove a section",
  section_kind: "How a section is filled",
  section_applies_when: "When a section applies",
};

export function fieldLabel(change: Pick<TurnPendingConfirmation, "field" | "section">): string {
  const label = FIELD_LABEL[change.field] ?? change.field.replace(/_/g, " ");
  return change.section && change.field !== "remove_section" ? `${label}: ${change.section}` : label;
}

// The value a change would set, in words.
export function valueText(field: string, value: string): string {
  if (field === "restrict_sources") return value === "true" ? "only the input documents" : "every attached document";
  return value.trim();
}

// A hold lapsed because its field changed since it was proposed (server/skill-sessions/staleHolds.ts), and its value now.
export function noLongerApplies(change: Pick<TurnPendingConfirmation, "field" | "section" | "now">): string {
  const now = valueText(change.field, change.now ?? "");
  return `No longer applies: ${fieldLabel(change)} is now ${now || "empty"}`;
}

// What one prompt would ask the author, and where.
export function promptText(change: TurnPendingConfirmation): { where: string; question: string } {
  if (change.field === "structuring_question") return { where: "Before drafting", question: change.to };
  const question = String(change.metadata?.question ?? "").trim() || `The author's ${change.to.replace(/_/g, " ")}`;
  return { where: change.section || change.to, question };
}
