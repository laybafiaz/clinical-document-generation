// What a draft leaves its author to decide: each section the agents returned as NEEDS_AUTHOR, as a numbered
// decision with the reason in plain words, the evidence beside it, the options that fit the reason, and a default
// that commits to nothing. Pure: no I/O and no server imports, so the decisions panel and the routes read the
// same rules.
//
// DECIDED: the reason is read from the unit's placeholder and note, matching the agents' own phrases exactly
// (services/docgen-agents/shared/units.py, subagents.py, extraction.py, section_drafter.py, drafting.py and
// composer.py). A unit that matches none of them is `other`; nothing is inferred from its prose.
//
// DECIDED: nothing here settles a decision. The default is shown, never applied; an option is applied only when
// the author picks it (server/documents/decisions.ts), and no option approves a section.

import type { Citation, Unit } from "./types";
import {
  decisionKey,
  type DecisionOptionId,
  type DecisionReason,
  type DecisionRecord,
} from "./decisionRecords";

export { decisionKey, type DecisionOptionId, type DecisionReason, type DecisionRecord } from "./decisionRecords";

// What the web adds to a unit the agents found not applicable (server/documents/agentGeneration.ts
// NOT_APPLICABLE_NOTE). Copied rather than imported, to keep this file free of server imports;
// tests/lib/decisions.test.ts holds the two equal.
export const AGENTS_NOT_APPLICABLE_NOTE =
  "The document agents found this section not applicable under the skill's conditions; confirm it or write it.";

// --- the reason -------------------------------------------------------------------------------------------------

export interface Classified {
  reason: DecisionReason;
  // The text inside the unit's leading [placeholder: ...], when it has one.
  placeholder: string | null;
  // The input key the note or placeholder names (missing_input, column_missing).
  inputKey?: string;
  // The section whose value is awaited (condition_unsettled).
  field?: string;
}

// The leading placeholder of a unit's content: its first paragraph, when that paragraph is one placeholder.
export function leadingPlaceholder(contentMd: string): string | null {
  const first = contentMd.trimStart().split(/\n\s*\n/, 1)[0]?.trim() ?? "";
  if (!first.startsWith("[placeholder:") || !first.endsWith("]")) return null;
  return first.slice("[placeholder:".length, -1).trim();
}

const MAX_PLACEHOLDER = 2_000;

// The agents' phrases, each as units.py and its callers write them.
const MISSING_INPUT_NOTE = /Input '([^']+)' was not provided\. It is entered by a person and never looked up\./; // units.insert_input
const MISSING_INPUT_PLACEHOLDER = /^awaiting .+ from the person creating this document$/; // units.insert_input
const COLUMN_NOTE = /Input '([^']+)' was not provided, so no column was read\./; // subagents.TableReader
const COLUMN_PLACEHOLDER = /^awaiting (.+), which picks the column of .+$/; // subagents.TableReader
const CONDITION_PLACEHOLDER = /^waiting on (.+)$/; // composer._condition
const CONDITION_NOTE = / has no settled value yet\./; // composer._condition
const TABLE_BLANK_PLACEHOLDER = /^.+ in the sources has no .+ reading for .+$/; // extraction.extract
const NO_SOURCE_PLACEHOLDERS = [
  /^no source in this document's packet covers .+$/, // units.fill, no evidence
  /^no source is assigned to this section$/, // section_drafter.SectionDrafter, no sources
  /^no source in this document's packet has .+$/, // extraction.extract, no tables
];
const SEARCH_UNANSWERED_PLACEHOLDERS = [
  /^retrieved sources for .+ carry no usable text$/, // units.fill, empty excerpts
  /^the drafting model found nothing for .+ in these excerpts$/, // drafting.compose, nothing drafted
];

// Why a NEEDS_AUTHOR unit was left for the author.
export function classify(unit: Pick<Unit, "contentMd" | "note">): Classified {
  const note = unit.note ?? "";
  const placeholder = leadingPlaceholder(unit.contentMd);
  // The agents' placeholders are one short sentence; a longer one is not theirs, and is not matched.
  const text = placeholder !== null && placeholder.length <= MAX_PLACEHOLDER ? placeholder : "";
  if (note.includes(AGENTS_NOT_APPLICABLE_NOTE)) return { reason: "found_not_applicable", placeholder };
  const column = COLUMN_NOTE.exec(note);
  const columnPlaceholder = COLUMN_PLACEHOLDER.exec(text);
  if (column || columnPlaceholder) {
    return { reason: "column_missing", placeholder, inputKey: column?.[1] ?? columnPlaceholder?.[1] };
  }
  const input = MISSING_INPUT_NOTE.exec(note);
  if (input || MISSING_INPUT_PLACEHOLDER.test(text)) {
    return { reason: "missing_input", placeholder, ...(input ? { inputKey: input[1] } : {}) };
  }
  const condition = CONDITION_PLACEHOLDER.exec(text);
  if (condition || (!placeholder && CONDITION_NOTE.test(note))) {
    return { reason: "condition_unsettled", placeholder, ...(condition ? { field: condition[1] } : {}) };
  }
  if (TABLE_BLANK_PLACEHOLDER.test(text)) return { reason: "table_blank", placeholder };
  if (NO_SOURCE_PLACEHOLDERS.some((pattern) => pattern.test(text))) return { reason: "no_source", placeholder };
  if (SEARCH_UNANSWERED_PLACEHOLDERS.some((pattern) => pattern.test(text))) return { reason: "search_unanswered", placeholder };
  return { reason: "other", placeholder };
}

// The reason in plain words.
export const REASON_TEXT: Readonly<Record<DecisionReason, string>> = {
  missing_input: "This section is a value only you can give, and it was not given.",
  column_missing: "This section reads a table column that you choose, and none was chosen.",
  no_source: "None of this document's sources covers this section.",
  search_unanswered: "The sources searched returned nothing usable for this section.",
  condition_unsettled: "Whether this section applies depends on another section that has no settled value yet.",
  table_blank: "The table this section reads has a blank where its value should be.",
  found_not_applicable: "The document agents found this section not applicable; that needs your confirmation.",
  other: "The document agents left this section for you.",
};

// --- the options ------------------------------------------------------------------------------------------------

export interface DecisionOption {
  id: DecisionOptionId;
  label: string;
  // What choosing it does, in plain words.
  effect: string;
  // supply_value: the input key the value is stored under (the answers' key).
  inputKey?: string;
  needsValue?: boolean;
  // add_source: where the author adds one.
  href?: string;
}

export const OPTION_LABELS: Readonly<Record<DecisionOptionId, string>> = {
  supply_value: "Supply the value",
  add_source: "Add a source",
  retry: "Retry",
  not_applicable: "Mark not applicable",
  write_myself: "I'll write it myself",
};

// The Content Library, where sources are added. A document's own sources are chosen when it is created.
export const SOURCES_HREF = "/library";

const option = (id: DecisionOptionId, effect: string, extra: Partial<DecisionOption> = {}): DecisionOption => ({
  id,
  label: OPTION_LABELS[id],
  effect,
  ...extra,
});

const supply = (inputKey: string) =>
  option("supply_value", "Stores your value as this document's answer, then redrafts the sections it fills.", { inputKey, needsValue: true });
const retry = () => option("retry", "Redrafts this section from the document's sources.");
const addSource = () => option("add_source", "Opens the Content Library to add a source; then choose Retry.", { href: SOURCES_HREF });
const notApplicable = () =>
  option("not_applicable", "Records that you judge this section not applicable. It stays with you until a reviewer acts on it.");
const writeMyself = () => option("write_myself", "Leaves the section as it is, with you to write it.");

// DECIDED: the least-commitment option is "I'll write it myself": it changes no content and no answer, and leaves
// the section exactly where the draft left it. It is shown as the default and never applied for the author.
export const DEFAULT_OPTION: DecisionOptionId = "write_myself";

// What the author may do about a decision, by its reason. "Supply the value" is offered only for an input key the
// skill asks for (the answers route refuses any other).
export function optionsFor(reason: DecisionReason, inputKey: string | undefined): DecisionOption[] {
  const specific: DecisionOption[] = [];
  if (reason === "missing_input" || reason === "column_missing" || reason === "condition_unsettled") {
    if (inputKey) specific.push(supply(inputKey));
    else if (reason === "condition_unsettled") specific.push(retry());
  }
  if (reason === "no_source" || reason === "search_unanswered" || reason === "table_blank") specific.push(addSource(), retry());
  if (reason === "other") specific.push(retry());
  return [...specific, notApplicable(), writeMyself()];
}

// --- the decisions ----------------------------------------------------------------------------------------------

// What the decisions need to know of each section of the skill, in outline order.
export interface DecisionSection {
  id: string;
  heading: string;
  // The input key that fills it (input sections).
  inputKey?: string;
  // The input key that picks its column (extract sections).
  columnInput?: string;
  // Its condition: the section it reads, and the input key of that section when the author's value decides it.
  condition?: { field: string; inputKey?: string };
  // The sources the skill names for it (skill.md **Sources:**).
  sources: string[];
}

export interface DecisionEvidence {
  citations: Citation[];
  // What search found, as the unit shows it below its placeholder.
  excerpts: string[];
  // The sources considered: the section's own, as the skill names them, and the document's.
  sectionSources: string[];
  documentSources: string[];
}

export interface Decision {
  number: number;
  key: string;
  sectionId: string;
  heading: string;
  reason: DecisionReason;
  reasonText: string;
  // The agents' own words for what is missing (the placeholder's text), and their note.
  detail: string | null;
  note: string | null;
  inputKey?: string;
  evidence: DecisionEvidence;
  options: DecisionOption[];
  default: DecisionOptionId;
  // The author's answer, when it still holds.
  answer: DecisionRecord | null;
  // An earlier answer a redraft has since superseded, shown so the author sees what they chose.
  previous: DecisionRecord | null;
  open: boolean;
}

export interface DecisionsView {
  documentId: string;
  decisions: Decision[];
  total: number;
  open: number;
}

// The options whose answer stands however often the section is redrafted: they ask for no redraft.
const STICKY: ReadonlySet<DecisionOptionId> = new Set<DecisionOptionId>(["not_applicable", "write_myself"]);

// Whether an answer still holds for the unit as it is now: a person's judgement does; an answer that asked for a
// redraft holds until the section is redrafted, and a redraft that leaves the same question reopens it.
export function answerHolds(record: DecisionRecord, unit: Pick<Unit, "updatedAt">): boolean {
  return STICKY.has(record.option) || record.unitUpdatedAt === undefined || record.unitUpdatedAt === unit.updatedAt;
}

// The options that are a step, not an answer: "Add a source" sends the author to the Content Library and asks for
// no redraft itself, so its decision stays open (showing the step) until the author chooses Retry or another option.
const STEPS: ReadonlySet<DecisionOptionId> = new Set<DecisionOptionId>(["add_source"]);

// The excerpts a unit shows below its placeholder: the paragraphs after it.
function excerptsOf(contentMd: string, placeholder: string | null): string[] {
  if (placeholder === null) return [];
  return contentMd
    .trim()
    .split(/\n\s*\n/)
    .slice(1)
    .map((paragraph) => paragraph.trim())
    .filter(Boolean);
}

// The input key a value supplied for this decision is stored under. A key the agents name is the only candidate,
// so an unknown named key offers no value rather than the section's own; the section's declared key is used only
// when the agents' phrase names none (the missing-input placeholder alone).
function inputKeyFor(classified: Classified, section: DecisionSection | undefined, knownInputs: ReadonlySet<string>): string | undefined {
  const named = classified.inputKey;
  const candidates =
    classified.reason === "missing_input"
      ? [named ?? section?.inputKey]
      : classified.reason === "column_missing"
        ? [named ?? section?.columnInput]
        : classified.reason === "condition_unsettled"
          ? [section?.condition?.inputKey]
          : [];
  return candidates.find((key): key is string => typeof key === "string" && knownInputs.has(key));
}

// The decisions for a document's current units: one per NEEDS_AUTHOR unit, numbered 1..n in outline order (a
// unit for a section the outline no longer has comes last, by section id).
export function decisionsView(input: {
  documentId: string;
  sections: readonly DecisionSection[];
  units: readonly Unit[];
  records: Readonly<Record<string, DecisionRecord>>;
  documentSources: readonly string[];
  // The input keys the skill asks for.
  knownInputs: ReadonlySet<string>;
}): DecisionsView {
  const order = new Map(input.sections.map((section, index) => [section.id, index]));
  const byId = new Map(input.sections.map((section) => [section.id, section]));
  const waiting = input.units
    .filter((unit) => unit.docId === input.documentId && unit.status === "NEEDS_AUTHOR")
    .sort(
      (a, b) =>
        (order.get(a.sectionId) ?? Number.MAX_SAFE_INTEGER) - (order.get(b.sectionId) ?? Number.MAX_SAFE_INTEGER) ||
        a.sectionId.localeCompare(b.sectionId),
    );
  const decisions = waiting.map((unit, index): Decision => {
    const section = byId.get(unit.sectionId);
    const classified = classify(unit);
    const inputKey = inputKeyFor(classified, section, input.knownInputs);
    const key = decisionKey(unit.sectionId, classified.reason);
    const record = Object.hasOwn(input.records, key) ? input.records[key] : undefined;
    const holds = record ? answerHolds(record, unit) : false;
    return {
      number: index + 1,
      key,
      sectionId: unit.sectionId,
      heading: unit.heading || section?.heading || unit.sectionId,
      reason: classified.reason,
      reasonText: REASON_TEXT[classified.reason],
      detail: classified.placeholder,
      note: unit.note?.trim() || null,
      ...(inputKey ? { inputKey } : {}),
      evidence: {
        citations: unit.citations,
        excerpts: excerptsOf(unit.contentMd, classified.placeholder),
        sectionSources: section?.sources ?? [],
        documentSources: [...input.documentSources],
      },
      options: optionsFor(classified.reason, inputKey),
      default: DEFAULT_OPTION,
      answer: record && holds ? record : null,
      previous: record && !holds ? record : null,
      open: !(record && holds) || STEPS.has(record.option),
    };
  });
  return { documentId: input.documentId, decisions, total: decisions.length, open: decisions.filter((item) => item.open).length };
}

// --- the panel's words ------------------------------------------------------------------------------------------

// One answer as the panel reads it back: "Supply the value '10 mg'", "Mark not applicable".
export function answerLine(option: DecisionOptionId, value?: string): string {
  return option === "supply_value" && value !== undefined ? `${OPTION_LABELS[option]} '${value}'` : OPTION_LABELS[option];
}

// The sections still waiting for a redraft after the panel asked for one: all of them when the redraft failed or
// stopped (their answers still hold against the unchanged units, so the author must be able to ask again), and
// otherwise those applied while it ran.
export function pendingAfterRedraft(pending: readonly string[], requested: readonly string[], succeeded: boolean): string[] {
  if (!succeeded) return [...pending];
  const done = new Set(requested);
  return pending.filter((id) => !done.has(id));
}
