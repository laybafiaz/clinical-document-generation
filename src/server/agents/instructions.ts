import { HttpError } from "../errors";
import { LIMITS, PLAIN_TEXT_PATTERN } from "./contract";

// The two free-text instructions a generation carries to the document agents: the document author's own, given
// when the document is created, and the skill's rules (Skill Studio's `instructions`, the "Rules" block of its
// skill.md). Authority runs guardrails > skill rules > author instructions, and the agents' drafter enforces it.
// Neither text is ever logged or echoed in an error: a refusal names the field and the limit, never the value.

// DECIDED: over-length text is refused, never cut. A cut rule or instruction is a different rule, and the agents
// would follow it without anyone knowing the end was dropped. The author shortens theirs; a skill whose rules are
// too long is fixed in Skill Studio and republished.

const tooLong = (code: string, what: string, field: string, max: number) =>
  new HttpError(422, code, `${what} longer than ${max.toLocaleString("en-US")} characters.`, { field, max });

// The document author's instructions, trimmed, or "" for none. Only undefined means none: null and any other
// non-string are refused, as the agents refuse them. Refused with a typed 422 when they are not text, carry a
// character the contract refuses (a control character other than a tab or a line break, U+2028, U+2029), or are
// longer than the contract allows.
export function authorInstructions(value: unknown): string {
  if (value === undefined) return "";
  if (typeof value !== "string") {
    throw new HttpError(422, "invalid_instructions", "The document's instructions must be text.", { field: "instructions" });
  }
  // Checked before trimming: trim() also strips U+2028 and U+2029 at the ends, which the agents refuse anywhere.
  if (!PLAIN_TEXT_PATTERN.test(value)) {
    throw new HttpError(422, "invalid_instructions", "The document's instructions carry a character that is not allowed.", {
      field: "instructions",
    });
  }
  const text = value.trim();
  if (text.length > LIMITS.instructions) {
    throw tooLong("instructions_too_long", "The document's instructions are", "instructions", LIMITS.instructions);
  }
  return text;
}

// The skill's rules, trimmed, or "" for none. Refused with a typed 422 when longer than the contract allows.
export function skillInstructions(value: string | undefined): string {
  const text = (value ?? "").trim();
  if (text.length > LIMITS.skillInstructions) {
    throw tooLong("skill_instructions_too_long", "The skill's rules are", "skillInstructions", LIMITS.skillInstructions);
  }
  return text;
}
