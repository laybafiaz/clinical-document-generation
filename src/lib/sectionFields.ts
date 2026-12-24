// The labelled fields of a skill section's content: the **Expectation:**, **Sources:** and **If missing:** lines the
// Skill Builder writes into each section (server/skill-sessions/chat.ts INSTRUCTION). Pure, so the readiness gate
// (server/skills/readiness.ts) and the intake state (lib/intake.ts) read a section the same way.

//: Longest section body the label patterns will scan, and the longest field
//: they will return.
export const MAX_SCAN = 20_000;

//: The labels the skill agent is instructed to write into each section's
//: content, mapped to the field each one fills.
const LABELS: Record<string, string> = {
  expectation: "expectation",
  expectations: "expectation",
  source: "sources",
  sources: "sources",
  "if missing": "fallback",
  "if the source is missing": "fallback",
  owner: "owner",
  "owned by": "owner",
  "routes to": "owner",
  "sub skill": "owner",
};

//: Leading markdown a label can be wrapped in: list bullets, emphasis, headings.
const LABEL_DECORATION = "-*# \t";

export function stripChars(value: string, chars: string): string {
  let start = 0;
  let end = value.length;
  while (start < end && chars.includes(value[start])) start += 1;
  while (end > start && chars.includes(value[end - 1])) end -= 1;
  return value.slice(start, end);
}

export function collapseWhitespace(text: string): string {
  return text
    .split(/\s+/)
    .filter(Boolean)
    .join(" ");
}

// Read the labelled lines out of a section's content, one pass, line by
// line. A line without a known label continues the field above it, so a
// wrapped expectation is not truncated at the first newline.
export function labelledFields(content: string): Record<string, string> {
  const found: Record<string, string[]> = {};
  let current = "";
  for (const raw of content.slice(0, MAX_SCAN).split(/\r\n|\r|\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const head = stripChars(line, LABEL_DECORATION);
    const colon = head.indexOf(":");
    const label = colon === -1 ? head : head.slice(0, colon);
    const rest = colon === -1 ? "" : head.slice(colon + 1);
    const key = LABELS[stripChars(label.trim(), "*").toLowerCase()] ?? "";
    if (colon !== -1 && key) {
      current = key;
      (found[current] ??= []).push(stripChars(rest, LABEL_DECORATION).trim());
    } else if (current) {
      (found[current] ??= []).push(line);
    }
  }
  const out: Record<string, string> = {};
  for (const [field, parts] of Object.entries(found)) out[field] = collapseWhitespace(parts.join(" "));
  return out;
}

export interface SectionFields {
  expectation: string;
  sources: string;
  fallback: string;
}

// A section's expectation, sources and "if missing" rule. An unlabelled section carries prose only: the whole of it
// is the expectation, rather than a gap the author did not make.
export function sectionFields(content: string): SectionFields {
  const fields = labelledFields(content);
  const unlabelled = Object.keys(fields).length === 0;
  return {
    expectation: unlabelled ? collapseWhitespace(content.slice(0, MAX_SCAN)) : (fields.expectation ?? ""),
    sources: fields.sources ?? "",
    fallback: fields.fallback ?? "",
  };
}
