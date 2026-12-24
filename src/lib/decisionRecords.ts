// The author's answers to the decisions a draft leaves them (lib/decisions.ts), as stored on the document's row:
// a `decisions` member of the same JSON the answers live in (document_versions.inputs, lib/questions.ts
// StoredAnswers). Pure, and imported by questions.ts so that saving answers keeps the decisions it does not touch.

export const DECISION_OPTIONS = ["supply_value", "add_source", "retry", "not_applicable", "write_myself"] as const;
export type DecisionOptionId = (typeof DECISION_OPTIONS)[number];

export const DECISION_REASONS = [
  "missing_input",
  "column_missing",
  "no_source",
  "search_unanswered",
  "condition_unsettled",
  "table_blank",
  "found_not_applicable",
  "other",
] as const;
export type DecisionReason = (typeof DECISION_REASONS)[number];

export interface DecisionRecord {
  sectionId: string;
  reason: DecisionReason;
  option: DecisionOptionId;
  // The value supplied with "Supply the value" (also stored under its input key in `answers`).
  value?: string;
  // Who answered, and when (ISO 8601).
  answeredBy: string;
  answeredAt: string;
  // The section's updatedAt when it was answered: a redraft since then reopens a decision that asked for one.
  unitUpdatedAt?: string;
}

// A decision's key: its reason, then its section (reasons hold no colon, so the first colon splits them).
export const decisionKey = (sectionId: string, reason: DecisionReason): string => `${reason}:${sectionId}`;

const isText = (value: unknown): value is string => typeof value === "string";
const REASONS = new Set<string>(DECISION_REASONS);
const OPTIONS = new Set<string>(DECISION_OPTIONS);

// The records read back from the row's JSON. A record that cannot be read is dropped, never repaired.
export function readDecisionRecords(raw: unknown): Record<string, DecisionRecord> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const records: Record<string, DecisionRecord> = {};
  for (const [key, item] of Object.entries(raw as Record<string, unknown>)) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const entry = item as Record<string, unknown>;
    if (!isText(entry.sectionId) || !isText(entry.reason) || !REASONS.has(entry.reason)) continue;
    if (!isText(entry.option) || !OPTIONS.has(entry.option)) continue;
    if (!isText(entry.answeredBy) || !isText(entry.answeredAt)) continue;
    const reason = entry.reason as DecisionReason;
    if (key !== decisionKey(entry.sectionId, reason)) continue;
    records[key] = {
      sectionId: entry.sectionId,
      reason,
      option: entry.option as DecisionOptionId,
      ...(isText(entry.value) ? { value: entry.value } : {}),
      answeredBy: entry.answeredBy,
      answeredAt: entry.answeredAt,
      ...(isText(entry.unitUpdatedAt) ? { unitUpdatedAt: entry.unitUpdatedAt } : {}),
    };
  }
  return records;
}
