import type { SkillMessage, SkillRecord } from "../../shared/api/skills";
import { isUntitled } from "./validate";

// Promote a creation session's state into a reusable draft: a missing name or
// purpose is derived from what the chat already gathered.
const PURPOSE_LIMIT = 240;
const NAME_WORDS = 6;
const NAME_LIMIT = 100;
const NAME_STOP_WORDS = new Set(["from", "for", "using", "based", "that", "which", "with", "built", "to", "of"]);
const MIN_BRIEF_WORDS = 5;

export function firstSentence(text: string, limit = PURPOSE_LIMIT): string {
  let flat = text.split(/\s+/).filter(Boolean).join(" ");
  for (let index = 0; index < flat.length; index += 1) {
    if (".!?".includes(flat[index]) && (index + 1 === flat.length || flat[index + 1] === " ")) {
      flat = flat.slice(0, index + 1);
      break;
    }
  }
  return flat.length <= limit ? flat : `${flat.slice(0, limit - 1).replace(/\s+$/, "")}…`;
}

export function creatorBrief(messages: SkillMessage[]): string {
  for (const item of messages) {
    const text = item.text.trim();
    if (item.role === "user" && text.split(/\s+/).filter(Boolean).length >= MIN_BRIEF_WORDS) return text;
  }
  return "";
}

export function derivedPurpose(skill: SkillRecord, messages: SkillMessage[]): string {
  const brief = creatorBrief(messages);
  if (brief) return firstSentence(brief);
  if (skill.instructions.trim()) return firstSentence(skill.instructions);
  if (skill.document_type.trim()) return `Creates ${skill.document_type.trim()} documents.`;
  // Older rows carried a section `title`; the record's own field is `name`.
  const titles = skill.sections.map((section) => String((section as Record<string, unknown>).title ?? "").trim()).filter(Boolean);
  if (titles.length) return firstSentence(`Builds a document with these sections: ${titles.join(", ")}.`);
  return `Creates documents for ${skill.name.trim()}.`;
}

export function briefTitle(brief: string): string {
  const words: string[] = [];
  for (const word of firstSentence(brief).split(" ").slice(0, NAME_WORDS)) {
    if (words.length >= 2 && NAME_STOP_WORDS.has(word.toLowerCase())) break;
    words.push(word);
  }
  return words.join(" ").replace(/[.,;:!?…]+$/, "");
}

export function derivedName(skill: SkillRecord, messages: SkillMessage[], taken: (name: string) => boolean): string {
  const base = (skill.document_type.trim() || briefTitle(creatorBrief(messages))).slice(0, NAME_LIMIT).replace(/\s+$/, "") || "New skill";
  let name = base;
  let n = 2;
  while (taken(name)) {
    name = `${base} ${n}`;
    n += 1;
  }
  return name;
}

export function fillMissingDefinition(skill: SkillRecord, messages: SkillMessage[], taken: (name: string) => boolean): SkillRecord {
  const next = structuredClone(skill);
  if (isUntitled(next.name)) next.name = derivedName(next, messages, taken);
  if (!next.description.trim()) next.description = derivedPurpose(next, messages);
  return next;
}
