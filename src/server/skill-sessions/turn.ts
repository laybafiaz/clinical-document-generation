// The Skill Builder's structured turn, version 2 (agent conduct design 3.3): besides the skill fields, a turn says
// what it learned per intake item and from where, the one question it ends with, its proposals with reasons, the
// changes to authoritative fields it wants confirmed, and the prompts the skill must put to its author.
//
// The service owns the question: the turn validator (conduct/validateTurn.ts) refuses a turn that breaks the Builder's
// conduct before it is applied, with one repair call; checkTurn then holds the applied turn's asks to the intake state
// with the validator's own R1 and R2, and planQuestion picks the one question the reply ends with. An entry the model
// gets wrong is dropped, never fatal.
import { z } from "zod";
import { INTAKE_ITEM_IDS, type IntakeItem, type IntakeItemId, type IntakeState } from "../../shared/api/skills";
import { MAX_ASKS, nextAsk } from "../../lib/intake";
import { askGroup, isSettledAsk, type ConductCode } from "../conduct/validateTurn";

export const INTAKE_DELTA_STATUSES = ["answered", "proposed", "declined", "not_applicable"] as const;
export const EVIDENCE_KINDS = ["user_turn", "file", "metadata"] as const;
// The authoritative fields a turn may ask to change through pending_confirmations. A section's kind or condition is
// held by the service from the turn's section metadata instead (confirm.ts), so it is not offered here.
export const CONFIRMABLE_FIELDS = ["document_type", "name", "template", "restrict_sources", "remove_section"] as const;

export const IntakeDeltaSchema = z.object({
  item: z.enum(INTAKE_ITEM_IDS),
  status: z.enum(INTAKE_DELTA_STATUSES),
  value_summary: z.string(),
  evidence: z.object({ kind: z.enum(EVIDENCE_KINDS), ref: z.string() }),
});
export const AskSchema = z.object({ item: z.enum(INTAKE_ITEM_IDS), question: z.string(), why_it_matters: z.string() });
export const SuggestionSchema = z.object({
  target: z.string(),
  proposal: z.string(),
  reason: z.string(),
  evidence_ref: z.string(),
  requires_confirmation: z.boolean(),
});
export const ConfirmationSchema = z.object({ field: z.enum(CONFIRMABLE_FIELDS), from: z.string(), to: z.string(), reason: z.string() });
export const InputDeclarationSchema = z.object({
  section: z.string(),
  input_key: z.string(),
  question: z.string(),
  applies_when: z.object({ field: z.string(), one_of: z.array(z.string()) }).optional(),
  // A new input section goes after this section when the skill has one of that name; otherwise before the first
  // evidence section.
  after: z.string().optional(),
});

export type IntakeDeltaEntry = z.output<typeof IntakeDeltaSchema>;
export type AskEntry = z.output<typeof AskSchema>;
export type SuggestionEntry = z.output<typeof SuggestionSchema>;
export type ConfirmationEntry = z.output<typeof ConfirmationSchema>;
export type InputDeclarationEntry = z.output<typeof InputDeclarationSchema>;

// The version 2 fields as the model's response schema states them. No length or count limits here: the model's
// structured-output schema must not carry them (the schema tests under tests/genai); readTurnV2 bounds what is kept.
export const TURN_V2_FIELDS = {
  intake_delta: z.array(IntakeDeltaSchema).default([]),
  asks: z.array(AskSchema).default([]),
  suggestions: z.array(SuggestionSchema).default([]),
  pending_confirmations: z.array(ConfirmationSchema).default([]),
  input_declarations: z.array(InputDeclarationSchema).default([]),
  structuring_questions: z.array(z.string()).default([]),
};

// The same fields as a reply is parsed: anything at all, so one bad entry never fails the turn.
export const TURN_V2_PARSE = Object.fromEntries(Object.keys(TURN_V2_FIELDS).map((key) => [key, z.unknown().optional()])) as Record<
  keyof typeof TURN_V2_FIELDS,
  z.ZodOptional<z.ZodUnknown>
>;

export interface TurnV2 {
  intake_delta: IntakeDeltaEntry[];
  asks: AskEntry[];
  suggestions: SuggestionEntry[];
  pending_confirmations: ConfirmationEntry[];
  input_declarations: InputDeclarationEntry[];
  structuring_questions: string[];
}

export const emptyTurnV2 = (): TurnV2 => ({ intake_delta: [], asks: [], suggestions: [], pending_confirmations: [], input_declarations: [], structuring_questions: [] });

// Why the service changed or dropped part of a turn. Logged per turn as codes, never with text.
// The validator's codes (ConductCode) are among them; "repaired" marks a turn the repair call fixed and "fallback_turn"
// one whose reply the service built because the repair broke a rule too; "stray_question" one whose question or request
// in prose outside its one ask was removed.
export type TurnCode =
  | ConductCode
  | "repaired"
  | "fallback_turn"
  | "stray_question"
  | "malformed_entry"
  | "ask_limit"
  | "ask_deferred"
  | "decision_not_allowed"
  | "decision_without_user_turn"
  | "bad_confirmation"
  | "unconfirmed_change"
  | "reask_unstripped"
  | "model_unavailable_after_accept"
  // The build from the examples (chat.ts offerBuild): proposed as a suggestion, could not be worked out, or not worked
  // out again because the colleague did not take it for the same files.
  | "build_proposed"
  | "build_failed"
  | "build_not_reoffered";

const MAX_ENTRIES = 12;
const MAX_TEXT = 600;

const clipText = (value: string, limit = MAX_TEXT): string => {
  const cleaned = value.trim();
  return cleaned.length <= limit ? cleaned : `${cleaned.slice(0, limit - 3)}...`;
};

// Every string in an entry clipped, at any depth.
function clipped<T>(value: T): T {
  if (typeof value === "string") return clipText(value) as T;
  if (Array.isArray(value)) return value.map(clipped) as T;
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, clipped(item)])) as T;
  return value;
}

// The entries of one list that match their schema, clipped and capped, with how many were dropped.
function entries<T>(value: unknown, schema: z.ZodType<T>, keep: (entry: T) => boolean = () => true): { kept: T[]; dropped: number } {
  if (value === undefined || value === null) return { kept: [], dropped: 0 };
  if (!Array.isArray(value)) return { kept: [], dropped: 1 };
  const kept: T[] = [];
  let dropped = 0;
  for (const raw of value) {
    const parsed = schema.safeParse(raw);
    if (parsed.success && keep(parsed.data) && kept.length < MAX_ENTRIES) kept.push(clipped(parsed.data));
    else dropped += 1;
  }
  return { kept, dropped };
}

const hasText = (value: string): boolean => value.trim().length > 0;

// Reads the version 2 fields of a parsed reply. Malformed, empty or surplus entries are dropped and counted.
export function readTurnV2(raw: Partial<Record<keyof TurnV2, unknown>>): { turn: TurnV2; codes: TurnCode[] } {
  const delta = entries(raw.intake_delta, IntakeDeltaSchema);
  const asks = entries(raw.asks, AskSchema, (entry) => hasText(entry.question));
  const suggestions = entries(raw.suggestions, SuggestionSchema, (entry) => hasText(entry.proposal));
  const confirmations = entries(raw.pending_confirmations, ConfirmationSchema);
  const declarations = entries(raw.input_declarations, InputDeclarationSchema, (entry) => hasText(entry.question) || hasText(entry.input_key));
  const questions = entries(raw.structuring_questions, z.string(), hasText);
  const dropped = [delta, asks, suggestions, confirmations, declarations, questions].reduce((sum, list) => sum + list.dropped, 0);
  return {
    turn: {
      intake_delta: delta.kept,
      asks: asks.kept,
      suggestions: suggestions.kept,
      pending_confirmations: confirmations.kept,
      input_declarations: declarations.kept,
      structuring_questions: questions.kept,
    },
    codes: dropped ? ["malformed_entry"] : [],
  };
}

// --- the question -------------------------------------------------------------------------------------------------

// The turn's asks held to the intake state once it is applied: at most two, about one item (R2, multi_ask), and that
// item still open (R1, reask_satisfied: an ask on a satisfied, declined or not-applicable item is dropped) and not yet
// asked MAX_ASKS times. R1 and R2 are the validator's own (conduct/validateTurn.ts), so the two never disagree.
export function checkTurn(turn: Pick<TurnV2, "asks">, state: Pick<IntakeState, "items">): { asks: AskEntry[]; dropped: AskEntry[]; codes: TurnCode[] } {
  const { same, others } = askGroup(turn.asks);
  if (!same.length) return { asks: [], dropped: [], codes: [] };
  const codes: TurnCode[] = others.length ? ["multi_ask"] : [];
  if (isSettledAsk(same[0].item, state)) return { asks: [], dropped: turn.asks, codes: [...codes, "reask_satisfied"] };
  const item = state.items.find((entry) => entry.id === same[0].item);
  if (item && item.asked.count >= MAX_ASKS) return { asks: [], dropped: turn.asks, codes: [...codes, "ask_limit"] };
  return { asks: same, dropped: others, codes };
}

// A question about authoritative changes the reply must end with instead of an intake question, and the item it is
// about when there is exactly one.
export interface ConfirmationAsk {
  question: string;
  item?: IntakeItemId;
  // The ids a short yes or no answers (recorded on the reply as `confirms`). Conflicting holds are left out: they are
  // asked as a choice and taken only by id or by the colleague naming the value.
  confirms: string[];
  // The ids kept for the following reply (status "pending") because this reply asks a choice instead.
  deferred: string[];
}

export interface QuestionPlan {
  question: string;
  // The intake items the question is about, recorded on the reply as `asks`.
  asked: IntakeItemId[];
  // Questions the model wrote that the reply must not keep.
  strip: string[];
  codes: TurnCode[];
  // The question is the next open intake item, not one the turn or a confirmation asked for.
  fallback: boolean;
}

// The one question the reply ends with: a confirmation the turn needs, else the turn's own valid ask, else the next
// open intake item (the question the server appended before the structured turn, so behaviour never regresses).
export function planQuestion(state: Pick<IntakeState, "items">, checked: ReturnType<typeof checkTurn>, confirm: ConfirmationAsk | null): QuestionPlan {
  const strip = checked.dropped.map((ask) => ask.question);
  if (confirm) {
    const deferred = checked.asks.filter((ask) => ask.item !== confirm.item);
    return {
      question: confirm.question,
      asked: confirm.item ? [confirm.item] : [],
      strip: [...strip, ...deferred.map((ask) => ask.question)],
      codes: [...checked.codes, ...(deferred.length ? (["ask_deferred"] as TurnCode[]) : [])],
      fallback: false,
    };
  }
  if (checked.asks.length) {
    return { question: checked.asks.map((ask) => ask.question.trim()).join(" "), asked: [checked.asks[0].item], strip, codes: checked.codes, fallback: false };
  }
  const next: IntakeItem | undefined = nextAsk(state);
  if (!next) return { question: "", asked: [], strip, codes: checked.codes, fallback: false };
  // The fallback is the reply as it always ended, not a fault, so it carries no code of its own.
  return { question: next.question, asked: [next.id], strip, codes: checked.codes, fallback: true };
}

// A fallback question is not added to a reply whose own message already ends with a question (one it asked in prose,
// or a dropped re-ask that could not be removed): the reply never ends with two questions.
export function withoutSecondQuestion(plan: QuestionPlan, message: string): QuestionPlan {
  const stripped = plan.strip.reduce(without, (message || "").trim());
  if (!plan.fallback || !stripped.endsWith("?")) return plan;
  return { ...plan, question: "", asked: [], fallback: false };
}

// --- the reply ----------------------------------------------------------------------------------------------------

// Whether a reply already carries a question: its opening, as the intake matches questions (lib/intake.ts askedIn).
const carries = (text: string, question: string): boolean => text.toLowerCase().includes(question.trim().toLowerCase().slice(0, 48));

function without(text: string, question: string): string {
  const needle = question.trim();
  const at = needle ? text.indexOf(needle) : -1;
  if (at === -1) return text;
  return `${text.slice(0, at)}${text.slice(at + needle.length)}`
    .replace(/[ \t]{2,}/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

// The reply the colleague sees: the model's message without the questions it must not keep, the file notes, then the
// one question unless the message already ends with it.
export function replyText(message: string, notes: string, plan: Pick<QuestionPlan, "question" | "strip">): string {
  let text = plan.strip.reduce(without, (message || "").trim());
  const cleanNotes = (notes || "").trim();
  if (cleanNotes && !text.toLowerCase().includes(cleanNotes.toLowerCase())) text = text ? `${text}\n\n${cleanNotes}` : cleanNotes;
  if (!plan.question || carries(text, plan.question)) return text;
  return text ? `${text}\n\n${plan.question}` : plan.question;
}

// --- the colleague's answer to a confirmation ----------------------------------------------------------------------

const AFFIRM =
  /^(?:yes|yep|yeah|sure|ok|okay|confirm(?:ed)?|accept(?:ed)?|agreed?|correct|go ahead|do it|please do|sounds good|that'?s right|apply (?:it|them|that|both|all)|use (?:it|them|that|those))(?:[\s,.]+(?:please|thanks|thank you|go ahead|do it|use (?:it|them|that|those)|apply (?:it|them|that)|it|them|that|those|both|all|of them))*[\s.]*$/i;
const DECLINE =
  /^(?:no|nope|no thanks|no thank you|cancel|don'?t|do not|leave it|keep it|keep (?:it|them) as (?:it is|they are))(?:[\s,.]+(?:please|thanks|thank you))*[\s.]*$/i;

// A yes followed by more ("yes, but call it Dose table"): the yes answers the confirmation, the rest is the message.
const LEADING_YES = /^(?:yes|yep|yeah|sure|ok|okay)\b[\s,.;:!-]+(\S[\s\S]*)$/i;

// A plain yes to the question the last reply asked (an intake ask, not a confirmation), read by an allow-list: the
// whole message is yes words ("yes", "correct", "confirmed", "that's right", "they map like that", "looks right") and
// courtesies ("please", "thanks", "proceed", "go ahead", "ok") with punctuation between them, and at least one yes
// word. Anything else in it, a change ("yes, swap them"), a condition ("yes, if you think so"), a reservation ("correct,
// apart from Safety"), a reason ("yes, because ...") or a doubt ("yes maybe"), makes it no plain yes: nothing is
// recorded and the Builder asks once more, in plain words.
const YES_WORDS = [
  "yes", "yep", "yeah", "yup", "correct", "confirmed", "confirm", "i confirm", "right", "that's right", "that is right",
  "that's correct", "that is correct", "exactly", "agreed", "accepted", "they map like that", "it maps like that",
  "that maps right", "looks right", "looks good", "looks correct",
];
const COURTESY_WORDS = ["please", "thanks", "thank you", "proceed", "please proceed", "go ahead", "please go ahead", "continue", "ok", "okay", "sure"];
const longestFirst = (words: readonly string[]): string => [...words].sort((a, b) => b.length - a.length).join("|");
const YES_TOKEN = new RegExp(String.raw`^(?:${longestFirst(YES_WORDS)})(?=[\s,.;:!]|$)`);
const COURTESY_TOKEN = new RegExp(String.raw`^(?:${longestFirst(COURTESY_WORDS)})(?=[\s,.;:!]|$)`);

export function affirmsAsk(text: string): boolean {
  let rest = text.toLowerCase().replace(/[’‘]/g, "'").replace(/\s+/g, " ").trim();
  if (!rest || rest.length > 100) return false;
  let yes = false;
  while (rest) {
    const word = YES_TOKEN.exec(rest) ?? COURTESY_TOKEN.exec(rest);
    if (!word) return false;
    yes ||= YES_TOKEN.test(rest);
    rest = rest.slice(word[0].length).replace(/^[\s,.;:!]+/, "");
  }
  return yes;
}

// The colleague's answer to a confirmation the last reply asked for, and what is left of their message after it.
export function readAnswer(text: string): { answer: "yes" | "no" | null; rest: string } {
  const answer = answerTo(text);
  if (answer) return { answer, rest: "" };
  const lead = LEADING_YES.exec(text.trim());
  return lead ? { answer: "yes", rest: lead[1].trim() } : { answer: null, rest: text };
}

// A short yes or no to the confirmation the last reply asked for; anything longer is a new message, not an answer.
export function answerTo(text: string): "yes" | "no" | null {
  const cleaned = text.trim();
  if (!cleaned || cleaned.length > 60) return null;
  if (AFFIRM.test(cleaned)) return "yes";
  if (DECLINE.test(cleaned)) return "no";
  return null;
}
