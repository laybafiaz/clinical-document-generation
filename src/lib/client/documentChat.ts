// How a message in the document chat maps to the per-section APIs. The
// conversation stays in the browser; each turn works on one section and
// ends in one of the existing unit or document calls.

import type { CorrectionType, Evidence, SkillSection, Unit } from "@/lib/types";

export type ChatIntent = "accept" | "flag" | "regenerate" | "evidence" | "rewrite";

const LEAD = /^\s*(?:please\s+|can you\s+|could you\s+)?/i;
const REGENERATE = /^(?:regenerate|re-generate|redo)\b/i;
// "section 2" or "§2", unless it names a section of something else ("section 5 of the protocol").
const NUMBERED = /(?:\bsection\s+|§\s*)(\d+)\b(?!\s*(?:of|in|from)\b)/i;

function escapeRe(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function headingPattern(section: SkillSection): RegExp | null {
  const heading = section.heading.trim();
  return heading.length >= 3 ? new RegExp(`(?<![\\w-])${escapeRe(heading)}(?![\\w-])`, "i") : null;
}

const bare = (text: string) => text.trim().replace(LEAD, "");

// Accept and approve are recognised only so the chat can refuse them: approval
// stays a deliberate press of Accept in the review panel. Regenerate is a
// command only when nothing but the section follows it; "redo section 2 with
// more detail" asks for a change, so it is a rewrite.
export function chatIntent(text: string, sections: SkillSection[] = []): ChatIntent {
  const value = bare(text).toLowerCase();
  if (/^(accept|approve)\b/.test(value)) return "accept";
  if (/^flag\b/.test(value)) return "flag";
  if (REGENERATE.test(value) && !leftover(value.replace(REGENERATE, ""), sections)) return "regenerate";
  if (/^generate\b.*\bagain\W*$/.test(value) && !leftover(value.replace(/^generate\b|\bagain\W*$/g, ""), sections)) return "regenerate";
  if (/^(find|show|search|look\s+for|get)\b.*\b(evidence|sources?|citations?|references?)\b/.test(value)) return "evidence";
  return "rewrite";
}

// What is left of a command once the section it names and filler words are taken out.
function leftover(rest: string, sections: SkillSection[]): string {
  let value = rest.replace(/(?:\bsection\s+|§\s*)\d+(?:\.\d+)*\b/gi, " ");
  for (const section of sections) {
    const pattern = headingPattern(section);
    if (pattern) value = value.replace(new RegExp(pattern.source, "gi"), " ");
  }
  return value
    .replace(/\b(?:the|this|that|it|section|again|please|now)\b/gi, " ")
    .replace(/[^\w]+/g, " ")
    .trim();
}

// The reason after "flag": "flag section 2: dates are wrong" gives "dates are wrong".
export function flagReason(text: string, sections: SkillSection[] = []): string {
  let rest = bare(text).replace(/^flag\b/i, "").trim();
  const target = [/^(?:this|it)\b/i, /^(?:the\s+)?(?:section\s+|§\s*)\d+(?:\.\d+)*\b/i];
  for (const section of sections) {
    const heading = section.heading.trim();
    if (heading.length >= 3) target.push(new RegExp(`^(?:the\\s+)?${escapeRe(heading)}(?:\\s+section)?(?![\\w-])`, "i"));
  }
  for (const pattern of target) rest = rest.replace(pattern, "").trim();
  return rest
    .replace(/^(?:[:,;.\-–—]+|\b(?:because|as|for|since|due to)\b)\s*/i, "")
    .trim();
}

// The section a message names: "section 2" or "§2" by position, else a heading
// written in the message (the longest match wins).
export function namedSection(text: string, sections: SkillSection[]): SkillSection | null {
  const numbered = NUMBERED.exec(text);
  if (numbered) return sections[Number(numbered[1]) - 1] ?? null;
  return (
    sections
      .filter((section) => headingPattern(section)?.test(text))
      .sort((a, b) => b.heading.length - a.heading.length)[0] ?? null
  );
}

export type SectionChoice =
  | { kind: "section"; section: SkillSection }
  | { kind: "confirm"; named: SkillSection; selected: SkillSection }
  | { kind: "none" };

// The section selected in the canvas wins. A message that names a different
// one is confirmed before anything happens; with nothing selected, the named
// section is used, then the only section there is.
export function chooseSection(text: string, sections: SkillSection[], activeSectionId: string | null): SectionChoice {
  const named = namedSection(text, sections);
  const selected = sections.find((section) => section.id === activeSectionId);
  if (selected) return named && named.id !== selected.id ? { kind: "confirm", named, selected } : { kind: "section", section: selected };
  if (named) return { kind: "section", section: named };
  return sections.length === 1 ? { kind: "section", section: sections[0] } : { kind: "none" };
}

// What the author wants found: the words after "for", "about" or "on" in
// "find evidence for pediatric dosing". Empty lets the server derive one.
// A topic that only names a section ("section 2", "the Dose Table section")
// is left to the server, which searches with that section's heading and
// expectation instead.
export function evidenceQuery(text: string, sections: SkillSection[] = []): string {
  const match = /\b(?:evidence|sources?|citations?|references?)\b\s+(?:for|about|on|supporting)\s+(.+)$/i.exec(text.trim());
  if (!match) return "";
  const topic = match[1]
    .trim()
    .replace(/[.?!]+$/, "")
    .replace(/^(?:section\s*|§\s*)\d+(?:\.\d+)*/i, "")
    .trim()
    .replace(/^the\s+/i, "")
    .replace(/\s+section$/i, "")
    .trim();
  return sections.some((section) => section.heading.toLowerCase() === topic.toLowerCase()) ? "" : topic;
}

// The author's instruction for the expand endpoint. The current draft and any
// Library evidence travel as their own source blocks, never inside it.
export function rewriteNotes(request: string, hasDraft: boolean): string {
  const ask = `Author's request: ${request.trim()}`;
  return hasDraft ? `Rewrite the current draft of this section as the author asks.\n\n${ask}` : ask;
}

export interface ExpandEvidence {
  sourceId: string;
  locator: string;
  text: string;
}

export const toExpandEvidence = (items: Evidence[]): ExpandEvidence[] =>
  items.map((item) => ({ sourceId: item.assetId, locator: item.locator, text: item.excerpt }));

export interface DraftToApply {
  text: string;
  notes: string;
  // The section's version when the draft was written; the server refuses the save if it has moved on.
  baseVersion: number;
}

// The save for an applied draft: a fill when the section is empty, otherwise an
// override, both carrying the notes so the audit shows the model drafted it.
export function applyArgs(draft: DraftToApply, unit: Unit): { type: CorrectionType; after: string; assistNotes: string; expectedVersion: number } {
  return {
    type: unit.contentMd.trim() ? "OVERRIDE_WRONG" : "FILL_PLACEHOLDER",
    after: draft.text,
    assistNotes: draft.notes,
    expectedVersion: draft.baseVersion,
  };
}
