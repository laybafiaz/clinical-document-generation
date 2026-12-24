// What a colleague's message must say for a Builder turn to change something the skill already has. Shared by the
// turn's own guards (chat.ts applyTurn) and the confirmation rule (confirm.ts), so both read a message the same way.
import type { SkillSection } from "../../shared/api/skills";
import { sectionAnchor } from "../skills/workspace";

// The most characters of a proposed document type kept: a short name, inside the slug's own bound
// (agents/request.ts documentTypeSlug).
export const MAX_DOCUMENT_TYPE_CHARS = 64;

// A proposed document type as the skill stores it: one line, trimmed, bounded.
export function cleanDocumentType(value: string | undefined): string {
  return (value ?? "").replace(/\s+/g, " ").trim().slice(0, MAX_DOCUMENT_TYPE_CHARS).trim();
}

// A change of document type the colleague asked for in so many words: a change verb directly on the document type
// ("change the document type", "switch its doc type"), or the type given a value ("the document type should be
// ...", "document type to ..."). Only mentioning the type ("what is the document type?", "add a section for this
// document type") is not one.
export const DOCUMENT_TYPE_CHANGE =
  /\b(?:change|switch|rename|set|update|correct)\s+(?:the\s+|its\s+|this\s+)?(?:skill'?s\s+)?(?:document|doc)\s*type\b|\b(?:document|doc)\s*type\s+(?:to|as|should be|must be|is now)\b/i;

// A new name the colleague asked for in so many words ("rename it", "call it ...", "change the name to ...").
export const NAME_CHANGE =
  /\brename\b|\b(?:call|name)\s+(?:it|this|the skill|this skill)\b|\b(?:change|update|correct)\s+(?:the\s+|its\s+)?(?:skill'?s\s+)?name\b|\b(?:skill\s+)?name\s+(?:to|should be|must be|is now)\b/i;

// A message about the skill's purpose (its description): it names the purpose or describes what the skill produces.
export const ABOUT_PURPOSE =
  /\bpurpose\b|\bdescription\b|\bwhat (?:this|the) skill (?:produces|writes|is for)\b|\bthe document is\b|\bdescribe (?:the|this) skill\b/i;

// A request to delete something; with a section named in the same message, a request to delete that section.
export const REMOVAL = /\b(?:remove|delete|drop|get rid of|take out)\b/i;

// A clause that refuses rather than asks ("don't remove", "keep the ...").
const NEGATED = /\b(?:don'?t|do not|never|not|no longer|keep)\b/i;

// Whether the message asks to delete this section: one of its clauses asks for a removal, is not negated, and names
// the section. "Don't remove Safety, take out the Summary section" asks to delete the Summary only.
export function asksToRemove(userText: string, name: string, number: number): boolean {
  return userText
    .split(/[,.;]|\bbut\b|\band\b|\bthen\b/i)
    .some((clause) => REMOVAL.test(clause) && !NEGATED.test(clause) && namesSection(clause, name, number));
}

// A section's name without its heading number, as an anchor: "3. Safety" and "4.1 Safety" are both "safety", so a
// renumbered heading is still the same section.
export function nameKey(name: string): string {
  const bare = String(name ?? "").trim().replace(/^(?:section\s+)?\d{1,2}(?:\.\d{1,2})*\.?\s+/i, "");
  return sectionAnchor(0, bare || String(name ?? "").trim());
}

export const keysOf = (sections: readonly SkillSection[]): string[] => sections.map((item) => nameKey(String(item.name ?? "")));

// Phrases that make a message about the whole document, so every section's text may change.
const WHOLE_DOCUMENT =
  /\b(?:all|every|each)\s+(?:of\s+)?(?:the\s+|my\s+|these\s+)?(?:numbered\s+)?sections?\b|\b(?:rewrite|redo|rebuild|restructure|replace)\s+(?:the\s+|this\s+)?(?:whole\s+|entire\s+)?(?:outline|document|skill)\b|\b(?:template|approved)(?:'s)?\s+(?:sections|headings|outline|layout|structure)\b|\bwhole\s+(?:document|outline)\b/i;

// Whether the colleague's message is about this saved section: it names the section, gives its number
// ("section 3"), or is about the whole document.
export function mentionsSection(userText: string, name: string, number: number): boolean {
  if (WHOLE_DOCUMENT.test(userText)) return true;
  return namesSection(userText, name, number);
}

// Whether the message names this section or gives its number, whatever else it is about.
export function namesSection(userText: string, name: string, number: number): boolean {
  const key = nameKey(name);
  const lowered = sectionAnchor(0, userText);
  if (key && !key.startsWith("section-") && `-${lowered}-`.includes(`-${key}-`)) return true;
  return new RegExp(String.raw`\b(?:section|sec\.?|part|#)\s*${number}\b(?!\.\d)`, "i").test(userText);
}
