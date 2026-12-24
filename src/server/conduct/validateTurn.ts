// The Skill Builder's turn validator (agent conduct design 3.4). It runs on the chat path after the model's turn is
// parsed and before it is applied, and holds the turn to the Builder's conduct with deterministic checks, so no model
// judges another model. Each broken rule gives a reason code:
//
//   R1 reask_satisfied    an ask on an item that is settled, or that both of the last two replies asked about, or a
//                         settled item's own question written in the message
//   R2 multi_ask          asks about more than one intake item
//   R3 ask_without_reason an ask with an empty why_it_matters
//   R4 no_suggestion      no suggestion for any of the open items the evidence allows proposing
//   R6 bad_evidence       an intake_delta entry citing a file the skill does not have, or a user turn that does not exist
//   R7 ungrounded_value   a dose, an amount, a study id or a compound code in anything the turn writes or proposes
//                         (writtenText) that no message from the colleague, no file name and no excerpt contains
//
// R5 (no silent authority) is not refused here: an authoritative change the colleague did not ask for is held for
// their yes (skill-sessions/confirm.ts, code unconfirmed_change).
//
// On a broken rule the chat makes one repair call with repairNotes; if the repair breaks a rule too, the reply is
// fallbackReply's, built from the valid part of the turn and the intake state. Whatever reply is used, a question or
// request it writes in prose that is not its one ask is removed first (withoutStrayQuestions). Pure: no I/O.
import type { IntakeItem, IntakeItemId, IntakeState, SkillMessage } from "../../shared/api/skills";
import { askedCountsFrom, INTAKE_DEFS, isOpen, isRunLine } from "../../lib/intake";
import type { AskEntry, IntakeDeltaEntry, SuggestionEntry, TurnV2 } from "../skill-sessions/turn";

export type ConductCode = "reask_satisfied" | "multi_ask" | "ask_without_reason" | "no_suggestion" | "bad_evidence" | "ungrounded_value";

// One broken rule, with what the repair prompt needs to say what to change. Never logged: only `code` is.
export interface Violation {
  code: ConductCode;
  item?: IntakeItemId;
  // The value, file or turn the rule is about.
  detail?: string;
}

// The skill-wide text fields a turn writes into the record (chat.ts applyTurn), besides its sections and skill text.
export const TURN_TEXT_FIELDS = ["name", "department", "document_type", "description", "instructions", "guardrails", "do_not_use", "criteria", "verbatim_text"] as const;
export type TurnTextField = (typeof TURN_TEXT_FIELDS)[number];

// The part of a model turn the rules read: everything in it that carries text into the skill or the reply.
export interface CheckedTurn extends Pick<TurnV2, "asks" | "suggestions" | "intake_delta">, Partial<Pick<TurnV2, "pending_confirmations" | "input_declarations" | "structuring_questions">> {
  assistant_message: string;
  skill_markdown?: string;
  sections: Array<{ name: string; content: string }>;
  fields?: Partial<Record<TurnTextField, string>>;
}

// What the rules hold the turn to.
export interface TurnFacts {
  // The intake as it stands once this turn is applied.
  state: Pick<IntakeState, "items">;
  // The conversation, the colleague's current message included.
  messages: readonly Pick<SkillMessage, "role" | "kind" | "text" | "asks" | "suggestions">[];
  // The colleague's own words this turn.
  userText: string;
  // The names of the skill's files.
  files: readonly string[];
  // Text a value may be taken from besides the colleague's messages: the excerpts of the attached files and the
  // skill text already saved.
  grounding: readonly string[];
  // How many suggestions the service adds to this reply itself (a template outline, a proposal carried forward).
  offered: number;
  // The reply asks whether there is a template at all (TEMPLATE_UNCLEAR): that question is the turn's one, so R4 does not
  // also ask for a suggestion, and no template outline is offered beside it.
  templateOpen?: boolean;
}

// --- R1 and R2, shared with checkTurn -----------------------------------------------------------------------------

// The asks a turn keeps: up to two about its first item. The rest are about other items (R2).
export function askGroup(asks: readonly AskEntry[]): { same: AskEntry[]; others: AskEntry[] } {
  const first = asks[0];
  if (!first) return { same: [], others: [] };
  const same = asks.filter((ask) => ask.item === first.item).slice(0, 2);
  return { same, others: asks.filter((ask) => !same.includes(ask)) };
}

// R1 on one item: settled (satisfied, declined or not applicable) or unknown to the intake.
export function isSettledAsk(item: IntakeItemId, state: Pick<IntakeState, "items">): boolean {
  const entry = state.items.find((candidate) => candidate.id === item);
  return !entry || !isOpen(entry);
}

const SKIP = /\bskip(?:ped|ping)?\b/i;

// R1 on recent replies: the items both of the last two replies asked about, unless the colleague said to skip.
function askedTwiceRunning(messages: TurnFacts["messages"], userText: string): Set<string> {
  if (SKIP.test(userText)) return new Set();
  // The Builder's own replies: a test run's line between them asks nothing and does not break the run of asks.
  const replies = messages.filter((message) => message.role === "assistant" && !isRunLine(message)).slice(-2);
  if (replies.length < 2) return new Set();
  const counts = askedCountsFrom(replies);
  return new Set(Object.entries(counts).filter(([, count]) => count?.count === 2).map(([id]) => id));
}

// A question's opening as a reply is matched against it: its first 48 characters, without a closing question mark.
const opening = (question: string): string => question.trim().toLowerCase().slice(0, 48).replace(/[?.!\s]+$/, "");

// A settled item's own question written into the message in prose, the way the intake counts an ask in a reply.
function proseReasks(message: string, state: TurnFacts["state"]): IntakeItemId[] {
  const text = message.toLowerCase();
  return state.items.filter((item) => !isOpen(item) && text.includes(opening(item.question))).map((item) => item.id);
}

function reasks(turn: CheckedTurn, facts: TurnFacts): Violation[] {
  const recent = askedTwiceRunning(facts.messages, facts.userText);
  const asked = turn.asks.filter((ask) => isSettledAsk(ask.item, facts.state) || recent.has(ask.item)).map((ask) => ask.item);
  const items = [...new Set([...asked, ...proseReasks(turn.assistant_message, facts.state)])];
  return items.map((item) => ({ code: "reask_satisfied", item, detail: recent.has(item) ? "asked_twice" : "settled" }));
}

function multiAsk(turn: CheckedTurn): Violation[] {
  const { same, others } = askGroup(turn.asks);
  return others.length ? [{ code: "multi_ask", item: same[0]?.item, detail: [...new Set(others.map((ask) => ask.item))].join(", ") }] : [];
}

// --- questions and requests in prose ------------------------------------------------------------------------------

// The words that say a sentence asks the colleague for an item's content, besides its own question. A request ("Please
// list ...") about a settled item is a re-ask in other words.
const ITEM_KEYWORDS: Record<IntakeItemId, readonly string[]> = {
  document_type: ["document type", "kind of document", "type of document", "what document"],
  template: ["template"],
  purpose: ["purpose", "who reads", "what the document is for", "what this document is for"],
  outline: ["sections", "outline"],
  section_rules: ["writing rule", "rule for each section", "rules for each section"],
  section_sources: ["sources", "source documents"],
  author_inputs: ["author must", "author supplies", "author must supply", "ask the author"],
  conditions: ["applies only", "conditional", "when sections apply"],
  output_example: ["example of the finished", "finished example", "output example", "example document"],
  guardrails: ["must not", "must never", "never do", "stay away", "guardrail", "must-not", "avoid"],
  does_not_do: ["not be used for", "should not be used", "not for", "out of scope"],
  name: ["name for", "call this skill", "call the skill", "skill name"],
  test_inputs: ["input document", "test input"],
};

const REQUEST = /^\s*(?:please\s+|kindly\s+|could you\s+|can you\s+)?(?:tell|list|give|share|send|attach|describe|provide|explain|name|confirm|upload|let me know|write down|spell out)\b/i;

// One message cut into sentences, each keeping its own trailing space and line breaks, so the rest joins back as it was.
// A full stop inside a number or a file name ("2.5 mg", "notes.md") does not end a sentence.
const SENTENCE = /(?:[^\n.!?]|[.!?](?![\s"')\]]|$))+[.!?]*["')\]]*[ \t]*|\n+/g;
const sentencesOf = (text: string): string[] => text.match(SENTENCE) ?? [];

function strayIn(sentence: string, covered: readonly string[], settled: readonly IntakeItem[]): boolean {
  const text = sentence.trim().toLowerCase();
  if (!text) return false;
  if (covered.some((question) => question && text.includes(question))) return false;
  if (text.endsWith("?")) return true;
  return REQUEST.test(text) && settled.some((item) => ITEM_KEYWORDS[item.id].some((word) => text.includes(word)));
}

// The message without the questions it writes in prose that are not its one open ask, and without its requests for a
// settled item's content. The reply ends with one question only, the one the service plans (turn.ts planQuestion).
export function withoutStrayQuestions(message: string, asks: readonly AskEntry[], state: TurnFacts["state"]): { text: string; removed: number } {
  const covered = asks.filter((ask) => !isSettledAsk(ask.item, state)).map((ask) => opening(ask.question));
  const settled = state.items.filter((item) => !isOpen(item));
  const parts = sentencesOf(message);
  const kept = parts.filter((part) => !strayIn(part, covered, settled));
  const text = kept.join("").replace(/[ \t]{2,}/g, " ").replace(/\n{3,}/g, "\n\n").trim();
  return { text, removed: parts.length - kept.length };
}

// --- R3 and R4 ----------------------------------------------------------------------------------------------------

function asksWithoutReason(turn: CheckedTurn): Violation[] {
  return turn.asks.filter((ask) => !ask.why_it_matters.trim()).map((ask) => ({ code: "ask_without_reason", item: ask.item }));
}

// Items whose proposal is a standing default rather than something the evidence shows: the standard governance
// rules are always available, so they never make a suggestion compulsory (they are still offered in a fallback).
const STANDING_DEFAULTS: ReadonlySet<IntakeItemId> = new Set(["guardrails"]);

// The targets of the suggestions the colleague turned down: a declined proposal is never made compulsory again.
function declinedTargets(messages: TurnFacts["messages"]): Set<string> {
  return new Set(messages.flatMap((message) => (message.suggestions ?? []).filter((entry) => entry.status === "declined").map((entry) => entry.target)));
}

// The open items the evidence allows proposing a value for (R4), in the order the Builder asks, less any whose
// proposal the colleague declined.
export function proposableItems(facts: Pick<TurnFacts, "state" | "messages">, withDefaults = false): IntakeItem[] {
  const declined = declinedTargets(facts.messages);
  return facts.state.items.filter(
    (item) => item.status === "unsatisfied" && item.proposable && item.proposal && !declined.has(item.id) && (withDefaults || !STANDING_DEFAULTS.has(item.id)),
  );
}

// A turn's suggestion counts for R4 only when it proposes one of the proposable items; the service's own count whatever
// they target.
function noSuggestion(turn: CheckedTurn, facts: TurnFacts): Violation[] {
  const items = proposableItems(facts);
  if (!items.length || facts.offered > 0 || facts.templateOpen) return [];
  const targets = new Set(turn.suggestions.map((suggestion) => suggestion.target.trim()));
  if (items.some((item) => targets.has(item.id))) return [];
  return [{ code: "no_suggestion", item: items[0].id, detail: items.map((item) => item.id).join(", ") }];
}

// --- R6 -----------------------------------------------------------------------------------------------------------

const TURN_INDEX = /^(?:#|turn\s*|user[_ ]turn[:\s#]*)?(\d+)$/i;
const normalName = (name: string): string => name.trim().replace(/^file:\s*/i, "").replace(/^["']|["']$/g, "").trim().toLowerCase();
const stem = (name: string): string => name.replace(/\.[a-z0-9]{1,5}$/i, "");

// Whether an evidence entry names something that exists: a file the skill has, by its full name or its name without the
// extension (case aside), or a user turn by its index (from 0 or from 1). A ref in the colleague's words is not checked.
function evidenceExists(entry: IntakeDeltaEntry, facts: Pick<TurnFacts, "files">, userTurns: number): boolean {
  const { kind, ref } = entry.evidence;
  if (kind === "user_turn") {
    const index = TURN_INDEX.exec(ref.trim());
    return !index || Number(index[1]) <= userTurns;
  }
  const named = normalName(ref);
  return Boolean(named) && facts.files.some((file) => [normalName(file), stem(normalName(file))].includes(named));
}

function badEvidence(turn: CheckedTurn, facts: TurnFacts): Violation[] {
  const userTurns = facts.messages.filter((message) => message.role === "user").length;
  return turn.intake_delta.filter((entry) => !evidenceExists(entry, facts, userTurns)).map((entry) => ({ code: "bad_evidence", item: entry.item, detail: entry.evidence.ref }));
}

// --- R7 -----------------------------------------------------------------------------------------------------------

// The values R7 looks for, case aside, kept narrow on purpose so a plain number ("3 sections", "2026", "1 L") is never one:
// - a number with a dose or body unit: mg, mg/kg, mg/m2, mg/mL, mcg, µg, ug, ng, kg, mL, mmol, µmol, IU ("50 mg",
//   "75 MG", "70 kg");
// - a number with g or L followed by dose wording (per, every, dose, daily, bid, once): "1 g once daily", "2.5 g daily";
// - a number with % followed by dose or change wording (dose, reduction, increase, per, every, daily): "10% dose reduction";
// - a study id or compound code: two or three letters, an optional dash and three or more digits ("ZZ-0001", "AB1234"),
//   except a standard or a fiscal year (ISO-14155, IEC-62304, EN-1234, FY2026, CY2025).
const DOSE_UNITS = ["mg/kg", "mg/m2", "mg/m²", "mg/ml", "mg", "mcg", "µg", "μg", "ug", "ng", "kg", "ml", "mmol", "µmol", "μmol", "umol", "iu"];
const MEASURE = new RegExp(String.raw`(?<![\w.,])\d+(?:[.,]\d+)?\s?(?:${DOSE_UNITS.join("|")})(?![a-z0-9])`, "gi");
const CONTEXT_MEASURE = /(?<![\w.,])\d+(?:[.,]\d+)?\s?(?:g|l)(?=\s*(?:per|every|dose|daily|bid|once)\b)/gi;
const CONTEXT_PERCENT = /(?<![\w.,])\d+(?:[.,]\d+)?\s?%(?=\s*(?:dose|reduction|increase|per|every|daily)\b)/gi;
const CODE = /(?<![a-z0-9-])[a-z]{2,3}-?\d{3,}(?![a-z0-9])/gi;
const NOT_A_CODE = /^(?:iso|iec|en|fy|cy)-?\d/i;

// A sentence that sets a value only as an assumption is not a source for it. The phrasings, case aside:
const ASSUMPTION_PHRASES = [
  "assume", "assuming", "assumption", "suppose", "supposing", "let's say", "lets say", "let us say", "say it is", "pretend",
  "hypothetical", "hypothetically", "imagine", "for example", "for instance", "as a placeholder", "placeholder",
  "for now", "for the moment", "dummy", "make it up", "make one up", "make something up", "make them up", "made up",
  "made-up", "guess", "plausible", "invent", "something like",
];
const ASSUMED = new RegExp(String.raw`(?:^|[^a-z])(?:${ASSUMPTION_PHRASES.map((phrase) => phrase.replace(/[.']/g, (char) => `\\${char}`)).join("|")})(?![a-z])`, "i");

// One value as it is compared: case, spaces and the micro sign aside, so "50mg" is "50 MG" and "5 µg" is "5 ug".
const tokenOf = (value: string): string => value.toLowerCase().replace(/\s+/g, "").replace(/[µμ]/g, "u");

export function clinicalValues(text: string): string[] {
  const codes = (text.match(CODE) ?? []).filter((code) => !NOT_A_CODE.test(code));
  const measures = [...(text.match(MEASURE) ?? []), ...(text.match(CONTEXT_MEASURE) ?? []), ...(text.match(CONTEXT_PERCENT) ?? [])];
  return [...new Set([...measures, ...codes].map((value) => value.trim()))];
}

// The values the turn may use, each as a token: those in the colleague's messages (less the sentences that only assume
// one), the file names, the excerpts and the saved skill text. A value is grounded only by the same token, never by a
// longer one that contains it ("5 mg" is not grounded by "25 mg").
function groundedValues(facts: TurnFacts): Set<string> {
  const said = [...facts.messages.filter((message) => message.role === "user").map((message) => message.text), facts.userText];
  const sentences = said.flatMap(sentencesOf).filter((sentence) => !ASSUMED.test(sentence));
  return new Set([...sentences, ...facts.files, ...facts.grounding].flatMap(clinicalValues).map(tokenOf));
}

export function ungroundedIn(text: string, grounded: ReadonlySet<string>): string[] {
  return clinicalValues(text).filter((value) => !grounded.has(tokenOf(value)));
}

// Everything a turn writes into the skill or puts to the colleague, with where it is: the reply, each section, the skill text,
// every skill-wide field, each suggestion, each change it asks to confirm, each prompt for the author and each captured
// item. R7 reads this list, and the fallback keeps only what passes it.
export function writtenText(turn: CheckedTurn): Array<{ where: string; text: string }> {
  return [
    { where: "the reply", text: turn.assistant_message },
    ...turn.sections.map((section) => ({ where: `section ${section.name || "(unnamed)"}`, text: `${section.name}\n${section.content}` })),
    { where: "skill_markdown", text: turn.skill_markdown ?? "" },
    ...TURN_TEXT_FIELDS.map((field) => ({ where: field, text: turn.fields?.[field] ?? "" })),
    ...turn.suggestions.map((entry) => ({ where: `suggestion for ${entry.target}`, text: suggestionText(entry) })),
    ...(turn.pending_confirmations ?? []).map((entry) => ({ where: `change to ${entry.field}`, text: `${entry.to}\n${entry.reason}` })),
    ...(turn.input_declarations ?? []).map((entry) => ({ where: `input for ${entry.section}`, text: `${entry.input_key}\n${entry.question}` })),
    ...(turn.structuring_questions ?? []).map((text) => ({ where: "structuring question", text })),
    ...turn.intake_delta.map((entry) => ({ where: `what was noted for ${entry.item}`, text: entry.value_summary })),
  ];
}

const suggestionText = (entry: SuggestionEntry): string => `${entry.proposal}\n${entry.reason}`;

function ungrounded(turn: CheckedTurn, facts: TurnFacts): Violation[] {
  const grounded = groundedValues(facts);
  return writtenText(turn).flatMap(({ where, text }) => ungroundedIn(text, grounded).map((value) => ({ code: "ungrounded_value" as const, detail: `${value} in ${where}` })));
}

// --- the validator ------------------------------------------------------------------------------------------------

export interface Verdict {
  violations: Violation[];
  // Each broken rule's code once, in rule order: what the turn's log line records.
  codes: ConductCode[];
}

const RULES: ReadonlyArray<(turn: CheckedTurn, facts: TurnFacts) => Violation[]> = [reasks, multiAsk, asksWithoutReason, noSuggestion, badEvidence, ungrounded];

export function validateTurn(turn: CheckedTurn, facts: TurnFacts): Verdict {
  const violations = RULES.flatMap((rule) => rule(turn, facts));
  return { violations, codes: [...new Set(violations.map((violation) => violation.code))] };
}

// --- the repair call ----------------------------------------------------------------------------------------------

const plainLabel = (item: string): string => INTAKE_DEFS.find((def) => def.id === item)?.label ?? item;
const labelOf = (item: IntakeItemId | undefined): string => (item ? `${plainLabel(item)} (${item})` : "");

function proposalLine(item: IntakeItem): string {
  return `${labelOf(item.id)} from ${item.proposal?.reason ?? "the evidence"}`;
}

const NOTES: Record<ConductCode, (violation: Violation, facts: Pick<TurnFacts, "state" | "messages">) => string> = {
  reask_satisfied: (violation) =>
    violation.detail === "asked_twice"
      ? `Do not ask about ${labelOf(violation.item)} again: the last two replies asked it. Remove that question from asks and from assistant_message.`
      : `Do not ask about ${labelOf(violation.item)}: it is already settled. Remove that question from asks and from assistant_message.`,
  multi_ask: (violation) => `Ask about one intake item only: keep the question about ${labelOf(violation.item)} and remove the questions about ${violation.detail}.`,
  ask_without_reason: (violation) => `Give the question about ${labelOf(violation.item)} a why_it_matters saying why the skill needs it.`,
  no_suggestion: (_, facts) => `Add at least one entry to suggestions, with its reason, for these items you can propose: ${proposableItems(facts).map(proposalLine).join("; ")}.`,
  bad_evidence: (violation) =>
    `The evidence for ${labelOf(violation.item)} names "${violation.detail}", which is not a file of this skill or a message in this conversation. Cite a file the skill has or the colleague's words.`,
  ungrounded_value: (violation) =>
    `Remove ${violation.detail}: no message from the colleague and no attached file contains it. Leave a visible placeholder instead and ask for the value.`,
};

// The broken rules in plain words, each saying what to change, for the repair call's prompt.
export function repairNotes(violations: readonly Violation[], facts: Pick<TurnFacts, "state" | "messages">): string[] {
  return [...new Set(violations.map((violation) => NOTES[violation.code](violation, facts)))];
}

// Whether a reply still carries a question the repair was told to remove: the refused ask's own words or the item's
// question. Run after withoutStrayQuestions, it is what could not be removed.
export function keepsReask(message: string, original: Pick<CheckedTurn, "asks">, violations: readonly Violation[], state: TurnFacts["state"]): boolean {
  const items = new Set(violations.filter((violation) => violation.code === "reask_satisfied").map((violation) => violation.item));
  if (!items.size) return false;
  const questions = [...original.asks.filter((ask) => items.has(ask.item)).map((ask) => ask.question), ...state.items.filter((item) => items.has(item.id)).map((item) => item.question)];
  const text = message.toLowerCase();
  return questions.some((question) => opening(question) && text.includes(opening(question)));
}

// --- the fallback -------------------------------------------------------------------------------------------------

// The turn the service builds when the repair also broke a rule. It replaces every member of the turn that carries
// text (writtenText's list): what the turn captured with real evidence, its sections, fields, changes to confirm and
// prompts for the author that carry no unsourced value, at most three proposals (the model's that pass, then the open
// items the evidence allows), no asks of its own (the service then ends the reply with the next open item's question),
// and no skill text (the service rebuilds it from the record). A field it clears is "" (no change).
export interface Fallback extends Required<Pick<CheckedTurn, "pending_confirmations" | "input_declarations" | "structuring_questions">> {
  assistant_message: string;
  skill_markdown: string;
  sections: CheckedTurn["sections"];
  fields: Record<TurnTextField, string>;
  asks: AskEntry[];
  suggestions: SuggestionEntry[];
  intake_delta: IntakeDeltaEntry[];
}

const MAX_FALLBACK_PROPOSALS = 3;

function capturedLine(delta: readonly IntakeDeltaEntry[]): string {
  if (!delta.length) return "I read your message.";
  const parts = delta.map((entry) => (entry.value_summary.trim() ? `${plainLabel(entry.item)}: ${entry.value_summary.trim()}` : plainLabel(entry.item)));
  return `I noted ${parts.join("; ")}.`;
}

function proposalOf(item: IntakeItem): SuggestionEntry {
  const value = item.proposal?.value.trim();
  return { target: item.id, proposal: value ? `"${value}" as the ${plainLabel(item.id)}` : `the ${plainLabel(item.id)}`, reason: item.proposal?.reason ?? "", evidence_ref: "", requires_confirmation: true };
}

const bare = (text: string): string => text.trim().replace(/[.\s]+$/, "");

// One proposal in the reply's words: the service's own as "the outline from the headings of X", the model's with its
// target and reason.
function proposalSentence(entry: SuggestionEntry, own: boolean): string {
  if (own) return `I can propose ${entry.proposal} from ${bare(entry.reason)}.`;
  return `I can propose this for the ${plainLabel(entry.target)}: ${bare(entry.proposal)}${entry.reason.trim() ? `, because ${bare(entry.reason)}` : ""}.`;
}

function fallbackProposals(turn: CheckedTurn, facts: TurnFacts, clean: (text: string) => boolean): { entries: SuggestionEntry[]; lines: string[] } {
  const kept = turn.suggestions.filter((entry) => clean(suggestionText(entry))).slice(0, MAX_FALLBACK_PROPOSALS);
  const targeted = new Set(kept.map((entry) => entry.target));
  const own = proposableItems(facts, true)
    .filter((item) => !targeted.has(item.id))
    .slice(0, MAX_FALLBACK_PROPOSALS - kept.length)
    .map(proposalOf);
  return { entries: [...kept, ...own], lines: [...kept.map((entry) => proposalSentence(entry, false)), ...own.map((entry) => proposalSentence(entry, true))] };
}

export function fallbackReply(turn: CheckedTurn, facts: TurnFacts): Fallback {
  const grounded = groundedValues(facts);
  const userTurns = facts.messages.filter((message) => message.role === "user").length;
  const clean = (text: string): boolean => !ungroundedIn(text, grounded).length;
  const delta = turn.intake_delta.filter((entry) => evidenceExists(entry, facts, userTurns) && clean(entry.value_summary));
  const proposals = fallbackProposals(turn, facts, clean);
  return {
    assistant_message: [capturedLine(delta), ...proposals.lines].join("\n\n"),
    skill_markdown: "",
    sections: turn.sections.filter((section) => clean(`${section.name}\n${section.content}`)),
    fields: Object.fromEntries(TURN_TEXT_FIELDS.map((field) => [field, clean(turn.fields?.[field] ?? "") ? (turn.fields?.[field] ?? "") : ""])) as Record<TurnTextField, string>,
    asks: [],
    suggestions: proposals.entries,
    pending_confirmations: (turn.pending_confirmations ?? []).filter((entry) => clean(`${entry.to}\n${entry.reason}`)),
    input_declarations: (turn.input_declarations ?? []).filter((entry) => clean(`${entry.input_key}\n${entry.question}`)),
    structuring_questions: (turn.structuring_questions ?? []).filter(clean),
    intake_delta: delta,
  };
}
