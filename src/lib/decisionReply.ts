// The author's reply to their decisions, written as a chat message: "1. 10 mg 2. not applicable". Read into
// answers by number, and everything that cannot be read with certainty is returned as unread with the reason.
// Pure, so the reply box can show exactly what it read before anything is applied.
//
// The rules, in order:
//   1. A number of one to three digits followed by ".", ")" or ":" and then a space (or the end) starts an answer,
//      when it begins the reply or follows a space, "," or ";", and is not inside quotes. Text before the first
//      number is not read.
//   2. A number that is no decision's, or a number given twice, is not read (both times, when given twice).
//   3. An answer is matched to the decision's options: first by the option's exact text or id ("Retry",
//      "Mark not applicable", "not_applicable"), then by keyword ("n/a", "not applicable", "retry", "try again",
//      "add a source", "myself", ...), the whole answer either way, ignoring case and a trailing "." or "!".
//      "skip" (or "later") leaves the decision open: it is listed as skipped, not as read.
//   4. Otherwise, when the decision takes a value, the answer is that value exactly as typed (trimmed, less a
//      trailing "," or ";"). "Supply the value: X" and "value: X" name the value explicitly, and a value in quotes
//      is taken as it is, keywords and numbers inside it included.
//   5. A value that also carries a keyword ("10 mg or n/a") is ambiguous and is not read; an answer that matches
//      no option of a decision that takes no value is not read; a keyword whose option the decision does not offer
//      is not read. Nothing is guessed.

import { DECLARATION_LIMITS } from "./sectionKinds";
import { answerLine, type Decision, type DecisionOptionId } from "./decisions";

export const MAX_REPLY = 20_000;
export const MAX_VALUE = DECLARATION_LIMITS.input;

export interface ReadAnswer {
  number: number;
  sectionId: string;
  option: DecisionOptionId;
  value?: string;
}

export type UnreadReason =
  | "no_number"
  | "unknown_number"
  | "answered_twice"
  | "empty"
  | "no_match"
  | "not_offered"
  | "ambiguous"
  | "value_missing"
  | "value_too_long"
  | "value_not_taken"
  | "reply_too_long";

export interface UnreadAnswer {
  // The number the author gave, or null for text before any number.
  number: number | null;
  // What the author wrote for it (empty for a reply that is too long).
  text: string;
  reason: UnreadReason;
  message: string;
}

export interface ParsedReply {
  read: ReadAnswer[];
  unread: UnreadAnswer[];
  // Decisions the author chose to leave open ("skip").
  skipped: number[];
}

export type ReplyDecision = Pick<Decision, "number" | "sectionId" | "options">;

// --- the numbers ------------------------------------------------------------------------------------------------

interface Segment {
  number: number | null;
  text: string;
}

const QUOTES: Readonly<Record<string, string>> = { '"': '"', "“": "”" };
const isDigit = (char: string | undefined) => char !== undefined && char >= "0" && char <= "9";
const isSpace = (char: string | undefined) => char !== undefined && /\s/.test(char);
const MARKS = new Set([".", ")", ":"]);

// Whether a quote here opens a quoted value: it begins the answer, or follows "value:", "supply:" or
// "Supply the value:" (rule 4).
const VALUE_PREFIX = /^(?:supply the value|supply|value)\s*[:=]$/i;
const opensValue = (answerSoFar: string) => {
  const text = answerSoFar.trim();
  return text === "" || VALUE_PREFIX.test(text);
};

// The reply cut at each number marker (rule 1). One linear pass: quotes are tracked so a marker inside a quoted
// value is part of the value.
function segments(text: string): Segment[] {
  const found: Segment[] = [];
  let current: Segment = { number: null, text: "" };
  let closing: string | null = null;
  let i = 0;
  while (i < text.length) {
    const char = text[i];
    if (closing !== null) {
      if (char === closing) closing = null;
      current.text += char;
      i += 1;
      continue;
    }
    const before = i === 0 ? undefined : text[i - 1];
    const startsHere = i === 0 || isSpace(before) || before === "," || before === ";";
    if (startsHere && isDigit(char)) {
      let end = i;
      while (end < text.length && end - i < 4 && isDigit(text[end])) end += 1;
      const digits = end - i;
      if (digits <= 3 && MARKS.has(text[end]) && (end + 1 === text.length || isSpace(text[end + 1]))) {
        found.push(current);
        current = { number: Number(text.slice(i, end)), text: "" };
        i = end + 1;
        continue;
      }
      current.text += text.slice(i, end);
      i = end;
      continue;
    }
    if (Object.hasOwn(QUOTES, char) && opensValue(current.text)) closing = QUOTES[char];
    current.text += char;
    i += 1;
  }
  found.push(current);
  return found;
}

// --- the words --------------------------------------------------------------------------------------------------

const normal = (text: string) =>
  text
    .toLowerCase()
    .replace(/[‘’]/g, "'")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[.!]+$/, "")
    .trim();

type Keyword = DecisionOptionId | "skip";

// Whole-answer keywords (rule 3).
const KEYWORDS: ReadonlyMap<string, Keyword> = new Map<string, Keyword>([
  ["n/a", "not_applicable"],
  ["na", "not_applicable"],
  ["n.a", "not_applicable"],
  ["not applicable", "not_applicable"],
  ["not-applicable", "not_applicable"],
  ["mark not applicable", "not_applicable"],
  ["mark n/a", "not_applicable"],
  ["retry", "retry"],
  ["try again", "retry"],
  ["redraft", "retry"],
  ["add a source", "add_source"],
  ["add source", "add_source"],
  ["i'll write it myself", "write_myself"],
  ["i will write it myself", "write_myself"],
  ["i'll write it", "write_myself"],
  ["i will write it", "write_myself"],
  ["write it myself", "write_myself"],
  ["myself", "write_myself"],
  ["skip", "skip"],
  ["later", "skip"],
]);

// Keywords that make a value ambiguous when they appear inside it (rule 5). Kept to phrases no value is likely to
// hold as a word of its own.
const INSIDE = [/(^|[^a-z])n\/a([^a-z]|$)/, /\bnot applicable\b/, /\bretry\b/, /\bskip\b/, /\bmyself\b/, /\btry again\b/];

const EXPLICIT_VALUE = /^(?:supply the value|supply|value)\s*[:=]\s*/i;

function unquoted(text: string): string | null {
  const first = text[0];
  if (!Object.hasOwn(QUOTES, first)) return null;
  const close = QUOTES[first];
  return text.length >= 2 && text.endsWith(close) ? text.slice(1, -1) : null;
}

type Reading = { option: DecisionOptionId; value?: string } | { skip: true } | { reason: UnreadReason; message: string };

const offered = (decision: ReplyDecision, id: DecisionOptionId) => decision.options.find((option) => option.id === id);

function valueFor(decision: ReplyDecision, value: string): Reading {
  if (!offered(decision, "supply_value")) return { reason: "value_not_taken", message: "This decision takes no value." };
  if (!value.trim()) return { reason: "value_missing", message: "No value was given." };
  if (value.length > MAX_VALUE) return { reason: "value_too_long", message: `The value is longer than ${MAX_VALUE} characters.` };
  return { option: "supply_value", value };
}

// One answer read against one decision (rules 3 to 5).
function reading(decision: ReplyDecision, raw: string): Reading {
  const text = raw.trim().replace(/[,;]+$/, "").trim();
  if (!text) return { reason: "empty", message: "Nothing was written after the number." };

  const quoted = unquoted(text);
  if (quoted !== null) return valueFor(decision, quoted);
  const explicit = EXPLICIT_VALUE.exec(text);
  if (explicit) {
    const rest = text.slice(explicit[0].length);
    return valueFor(decision, unquoted(rest) ?? rest);
  }

  const said = normal(text);
  const exact = decision.options.find((option) => normal(option.label) === said || option.id === said || option.id.replace(/_/g, " ") === said);
  if (exact) {
    if (exact.needsValue) return { reason: "value_missing", message: `"${exact.label}" needs the value after it, as "${exact.label}: ...".` };
    return { option: exact.id };
  }
  const keyword = KEYWORDS.get(said);
  if (keyword === "skip") return { skip: true };
  if (keyword) {
    const option = offered(decision, keyword);
    return option ? { option: option.id } : { reason: "not_offered", message: `"${text}" is not an option for this decision.` };
  }
  if (offered(decision, "supply_value")) {
    if (INSIDE.some((pattern) => pattern.test(said))) {
      return { reason: "ambiguous", message: "It reads as a value and as an option; put the value in quotes, or write the option alone." };
    }
    return valueFor(decision, text);
  }
  return { reason: "no_match", message: `It matches none of: ${decision.options.map((option) => option.label).join(", ")}.` };
}

// --- the reply --------------------------------------------------------------------------------------------------

export function parseReply(reply: string, decisions: readonly ReplyDecision[]): ParsedReply {
  const result: ParsedReply = { read: [], unread: [], skipped: [] };
  if (reply.length > MAX_REPLY) {
    result.unread.push({ number: null, text: "", reason: "reply_too_long", message: `The reply is longer than ${MAX_REPLY} characters.` });
    return result;
  }
  const parts = segments(reply);
  const [lead, ...numbered] = parts;
  if (lead.text.trim()) {
    result.unread.push({
      number: null,
      text: lead.text.trim(),
      reason: "no_number",
      message: numbered.length ? "Text before the first number is not read." : "No numbered answer was found; write \"1. ...\".",
    });
  }
  const counts = new Map<number, number>();
  for (const part of numbered) counts.set(part.number as number, (counts.get(part.number as number) ?? 0) + 1);
  const byNumber = new Map(decisions.map((decision) => [decision.number, decision]));

  for (const part of numbered) {
    const number = part.number as number;
    const text = part.text.trim();
    const decision = byNumber.get(number);
    if (!decision) {
      result.unread.push({ number, text, reason: "unknown_number", message: `There is no decision ${number}.` });
      continue;
    }
    if ((counts.get(number) ?? 0) > 1) {
      result.unread.push({ number, text, reason: "answered_twice", message: `Decision ${number} was answered more than once.` });
      continue;
    }
    const read = reading(decision, part.text);
    if ("skip" in read) result.skipped.push(number);
    else if ("option" in read) result.read.push({ number, sectionId: decision.sectionId, option: read.option, ...(read.value !== undefined ? { value: read.value } : {}) });
    else result.unread.push({ number, text, reason: read.reason, message: read.message });
  }
  return result;
}

const UNREAD_WORDS: Readonly<Record<UnreadReason, string>> = {
  no_number: "no number",
  unknown_number: "no such decision",
  answered_twice: "answered twice",
  empty: "empty",
  no_match: "no matching option",
  not_offered: "not an option here",
  ambiguous: "ambiguous",
  value_missing: "no value",
  value_too_long: "value too long",
  value_not_taken: "takes no value",
  reply_too_long: "reply too long",
};

// What was read, as the reply box shows it before applying: "Read: 1 → Supply the value '10 mg'. Not read: 2
// (ambiguous)."
export function readBack(parsed: ParsedReply): string {
  const lines: string[] = [];
  if (parsed.read.length) {
    lines.push(`Read: ${parsed.read.map((answer) => `${answer.number} → ${answerLine(answer.option, answer.value)}`).join("; ")}.`);
  }
  if (parsed.skipped.length) lines.push(`Left open: ${parsed.skipped.join(", ")}.`);
  if (parsed.unread.length) {
    lines.push(`Not read: ${parsed.unread.map((item) => `${item.number ?? "text"} (${UNREAD_WORDS[item.reason]})`).join(", ")}.`);
  }
  return lines.join(" ") || "Nothing to read.";
}
