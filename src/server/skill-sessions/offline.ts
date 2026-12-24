// Drafts a skill from attached documents when the live model cannot run.
//
// `alignToTemplate` returns the re-derived turn (or null when alignment does
// not apply) - it does not apply the turn itself. The caller (chat.ts) owns
// applying a turn, including a final rename fallback when the skill's name
// still contains "template" after the turn is applied (e.g. a name conflict
// blocked the rename), so there is one application path, not two.
//
// The `skill.document_type = doc` assignment is kept: it mirrors the
// existing `captureJobType` side effect in sources.ts (a small,
// narrowly-scoped field update that happens alongside drafting, not part of
// "applying the turn").
import type { ObjectStore } from "../data/gcs";
import { mergeGuardrails } from "../skills/intake";
import { creatorFiles } from "../skills/workspace";
import type { SkillRecord } from "../../shared/api/skills";
import { type Excerpt, sourceExcerpts } from "./sources";
import { inspectTemplate, type TemplateOutline } from "./template";

const UNTITLED_PREFIX = "untitled skill";
const UNTITLED = new Set([UNTITLED_PREFIX, "untitled-skill"]);
const SKIP_HEADINGS = new Set(["purpose", "rules", "guardrails", "evaluation criteria", "documents", "verbatim", "skill metadata"]);
const CRITERIA_HEADINGS = new Set(["## evaluation criteria", "## qc validation criteria"]);
const H1 = /^#\s+(.+)$/m;
const H2 = /^#{2,3}\s+(.+)$/gm;
const FRONT_TITLE = /^title:\s*(.+)$/im;
const MANDATORY = /\*\*Mandatory text:\*\*\s*(.+)$/gim;
const LABEL_TITLES: Record<string, string> = { expectation: "Expectation", sources: "Sources", "if missing": "If missing" };
const NEVER = /^(?:[-*]\s*)?((?:never|do not|don't|must not)\b.{8,180})$/gim;
const ALWAYS = /^(?:[-*]\s*)?((?:always|must |use only|cite )\b.{8,180})$/gim;
const NEXT_HEADING = /^#{1,3}\s+/m;
// Duplicates the private JOB-detection regex in sources.ts (not exported from there).
const JOB = /\b(?:start|write|create|draft)s?\s+(?:an?\s+)?([a-z][-a-z0-9 /&]{2,40})\s+skill/i;

export interface SkillSection {
  name: string;
  content: string;
}

export interface SkillBuilderTurn {
  assistant_message: string;
  skill_markdown: string;
  name: string;
  department: string;
  description: string;
  instructions: string;
  skill_type: string;
  sections: SkillSection[];
  verbatim_text: string;
  guardrails: string;
  criteria: string;
  do_not_use: string;
  missing_fields: string[];
}

export async function draftFromDocuments(objects: ObjectStore, skill: SkillRecord, userText: string): Promise<SkillBuilderTurn | null> {
  const outline = hasTemplate(skill) ? await inspectTemplate(objects, skill) : null;
  if (outline && outline.complete) return fromTemplate(skill, outline, userText);
  const readable = (await sourceExcerpts(objects, skill)).filter((row) => row.text);
  if (!readable.length) return null;
  const names = readable.map((row) => row.name);
  const name = pickName(skill, readable);
  const sections = sectionsFromReadable(readable);
  return {
    assistant_message: `I drafted ${name} from the attached documents. Review the recipe, then use Optimize to change a rule and generate again.`,
    name,
    department: "",
    description: description(name),
    instructions: rules(readable, names),
    guardrails: guardrails(readable),
    criteria: criteria(readable, names),
    skill_type: sections.length > 1 ? "orchestration" : "sub",
    sections,
    verbatim_text: verbatim(readable),
    skill_markdown: "",
    do_not_use: "",
    missing_fields: [],
  };
}

function pickName(skill: SkillRecord, readable: Excerpt[]): string {
  for (const row of readable) {
    const text = row.text;
    if (text.replace(/^\s+/, "").startsWith("---")) {
      const match = FRONT_TITLE.exec(text.slice(0, 800));
      if (match) return stripQuotes(match[1]);
    }
    const h1 = H1.exec(text);
    if (h1) {
      const title = headingName(h1[1]);
      if (!SKIP_HEADINGS.has(title.toLowerCase())) return title;
    }
  }
  const current = skill.name.trim();
  if (current && !isUntitled(current)) return current;
  return fileLabel(readable[0].name) || "Document skill";
}

function sectionsFromReadable(readable: Excerpt[]): SkillSection[] {
  const found: SkillSection[] = [];
  const seen = new Set<string>();
  for (const row of readable) {
    for (const match of row.text.matchAll(H2)) {
      const label = headingName(match[1]);
      const key = label.toLowerCase();
      if (SKIP_HEADINGS.has(key) || seen.has(key)) continue;
      seen.add(key);
      const matchEnd = (match.index ?? 0) + match[0].length;
      const rest = row.text.slice(matchEnd);
      const nextHeading = NEXT_HEADING.exec(rest);
      const body = nextHeading ? rest.slice(0, nextHeading.index) : rest;
      found.push({ name: label, content: sectionContent(body, row.name) });
    }
  }
  if (found.length) return found;
  return readable.map((row) => ({ name: fileLabel(row.name), content: sectionContent(row.text, row.name) }));
}

function sectionContent(body: string, filename: string): string {
  const labels: string[] = [];
  for (const rawLine of body.split(/\r\n|\r|\n/)) {
    const parsed = labelParts(rawLine.trim());
    if (!parsed) continue;
    const [key, value] = parsed;
    if (key === "mandatory text") continue;
    labels.push(`**${LABEL_TITLES[key]}:** ${stripQuotes(value)}`);
  }
  if (labels.length) {
    if (!labels.some((line) => line.startsWith("**Sources:**"))) labels.push(`**Sources:** ${filename}`);
    if (!labels.some((line) => line.startsWith("**If missing:**"))) labels.push("**If missing:** Omit the claim and flag it for the author.");
    return labels.join("\n");
  }
  const cleaned = clip(plain(body)) || `Draft this section from ${filename} only.`;
  return `**Expectation:** ${cleaned}\n**Sources:** ${filename}\n**If missing:** Omit facts that are not in ${filename}.`;
}

export async function alignToTemplate(objects: ObjectStore, skill: SkillRecord, userText: string): Promise<SkillBuilderTurn | null> {
  if (!hasTemplate(skill)) return null;
  const outline = await inspectTemplate(objects, skill);
  if (!outline || !outline.complete) return null;
  const wanted = outline.sections.map((item) => (item.name || "").trim().toLowerCase());
  const have = skill.sections.map((item) => (item.name || "").trim().toLowerCase());
  // Fewer than 3 headings read from the template can never reach the 3 matches below, so a skill with more
  // sections than that is kept rather than replaced on every turn.
  if (wanted.length < 3 && have.length > wanted.length && !skill.name.toLowerCase().includes("template")) return null;
  const matched = wanted.filter((name) => have.includes(name)).length;
  const dump = skill.sections.some((item) => {
    const content = item.content || "";
    return content.toLowerCase().includes("contents") && content.includes("1.0");
  });
  const badName = skill.name.toLowerCase().includes("template");
  if (matched >= Math.max(3, Math.floor(wanted.length / 2)) && !dump && !badName) return null;
  return fromTemplate(skill, outline, userText);
}

function hasTemplate(skill: SkillRecord): boolean {
  return creatorFiles(skill).some((item) => item.name && (item.kind === "template" || item.name.toLowerCase().includes("template")));
}

function fromTemplate(skill: SkillRecord, outline: TemplateOutline, userText: string): SkillBuilderTurn {
  const filename = outline.filename || "the approved template";
  const doc = skill.document_type.trim() || guessDocumentType(filename, userText);
  if (doc) skill.document_type = doc;
  let name = doc || skill.name.trim();
  if (isUntitled(name)) name = doc || "Document skill";
  const inputs = skill.files.filter((item) => item.name && item.kind === "reference").map((item) => item.name);
  const sourceLine = inputs.length ? inputs.join(", ") : "the input source packet for each job";
  const sections: SkillSection[] = outline.sections.map((item) => ({
    name: item.name,
    content:
      `**Expectation:** Fill ${item.name} using the approved template layout. ` +
      "Keep the numbered heading and any fixed wording.\n" +
      `**Sources:** ${sourceLine}\n` +
      "**If missing:** Leave the template placeholder. Do not invent a value.",
  }));
  const titles = sections
    .slice(0, 4)
    .map((item) => item.name)
    .join(", ");
  const extra = sections.length > 4 ? `, and ${sections.length - 4} more` : "";
  return {
    assistant_message: `I read ${filename} and drafted a ${name} skill with ${titles}${extra}.`,
    name,
    department: "",
    description: `Writes a ${name} in the approved template. Facts come from the input files, not from the template.`,
    instructions:
      `The approved output template is ${filename}. Fill every numbered section. ` +
      `Facts come from ${sourceLine}, not from the template. ` +
      "Omit facts that are not in the named inputs. Never delete a numbered section.",
    guardrails: mergeGuardrails(
      skill.guardrails,
      "Never invent a number, date, or identifier. " +
        "Where a value is missing, leave the template placeholder. " +
        "Never delete a numbered section. Never rewrite fixed wording from the template.",
    ),
    criteria:
      "Pass if every numbered section is present, fixed wording is unchanged, " +
      "and every filled value is in the input files or left as a placeholder.",
    skill_type: sections.length > 1 ? "orchestration" : "sub",
    sections,
    verbatim_text: outline.fixedWording.join("\n"),
    skill_markdown: "",
    do_not_use: "",
    missing_fields: [],
  };
}

function guessDocumentType(filename: string, userText: string): string {
  const match = JOB.exec(userText || "");
  if (match) return match[1].trim();
  const lower = filename.toLowerCase();
  if (lower.includes("sop")) return "Global SOP";
  if (lower.includes("srd")) return "Scientific Response Document";
  return "";
}

function rules(readable: Excerpt[], names: string[]): string {
  const lines = [`Use only these attached documents: ${names.join(", ")}.`, "Omit facts that are not in those files."];
  const seen = new Set(lines.map((line) => line.toLowerCase()));
  for (const row of readable) {
    for (const match of row.text.matchAll(ALWAYS)) {
      const line = sentence(match[1]);
      if (!seen.has(line.toLowerCase())) {
        seen.add(line.toLowerCase());
        lines.push(line);
      }
    }
  }
  return lines.join(" ");
}

function guardrails(readable: Excerpt[]): string {
  const lines = ["Never invent facts that are not in the attached documents."];
  const seen = new Set([lines[0].toLowerCase()]);
  for (const row of readable) {
    for (const match of row.text.matchAll(NEVER)) {
      const line = sentence(match[1]);
      if (!seen.has(line.toLowerCase())) {
        seen.add(line.toLowerCase());
        lines.push(line);
      }
    }
  }
  return lines.join(" ");
}

function criteria(readable: Excerpt[], names: string[]): string {
  for (const row of readable) {
    const text = clip(plain(criteriaBody(row.text)), 400);
    if (text) return text;
  }
  return `Pass if every required section is present and every claim that needs a source is taken from ${names.join(", ")}. Fail if a number, date, or verbatim phrase is not in those files.`;
}

function description(name: string): string {
  return `Drafts a ${name} from the attached documents only.`;
}

function verbatim(readable: Excerpt[]): string {
  const found: string[] = [];
  for (const row of readable) {
    for (const match of row.text.matchAll(MANDATORY)) {
      const phrase = stripQuotes(match[1]);
      if (phrase && !found.includes(phrase)) found.push(phrase);
    }
  }
  return found.join("\n");
}

function plain(text: string): string {
  let cleaned = text.replace(/^---[\s\S]*?---\s*/, "").trim();
  cleaned = cleaned.replace(/\n{3,}/g, "\n\n");
  if (!cleaned.includes("\n")) return cleaned.replace(/\s+/g, " ").trim();
  return cleaned.trim();
}

function clip(text: string, limit = 400): string {
  const cleaned = text.trim();
  if (cleaned.length <= limit) return cleaned;
  return cleaned.slice(0, limit - 3).replace(/\s+$/, "") + "...";
}

function sentence(text: string): string {
  const cleaned = text.trim().replace(/\.+$/, "");
  return `${cleaned}.`;
}

function fileLabel(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? name;
  const dot = base.lastIndexOf(".");
  const stem = dot <= 0 || dot === base.length - 1 ? base : base.slice(0, dot);
  const spaced = stem.replace(/-/g, " ").replace(/_/g, " ").trim();
  return pyTitle(spaced);
}

// Capitalises the first letter of each run of ASCII letters and lowercases
// the rest of that run; non-letter characters (digits, punctuation, spaces)
// are left untouched and start a new run.
function pyTitle(value: string): string {
  return value.replace(/[A-Za-z]+/g, (word) => word[0].toUpperCase() + word.slice(1).toLowerCase());
}

function isUntitled(name: string): boolean {
  const cleaned = name.trim().toLowerCase();
  return !cleaned || UNTITLED.has(cleaned) || cleaned.startsWith(UNTITLED_PREFIX);
}

function stripQuotes(value: string): string {
  return value.trim().replace(/^["']+/, "").replace(/["']+$/, "");
}

function stripAnchor(title: string): string {
  const marker = title.indexOf("{#");
  if (marker === -1) return title.trim();
  return title.slice(0, marker).trim();
}

function headingName(raw: string): string {
  const title = stripAnchor(raw);
  const spaceIdx = title.indexOf(" ");
  if (spaceIdx === -1) return title;
  const first = title.slice(0, spaceIdx);
  if (isNumberedPrefix(first)) return title.slice(spaceIdx + 1).trim();
  return title;
}

function isNumberedPrefix(token: string): boolean {
  if (!token || !/^\d/.test(token)) return false;
  const stripped = token.replace(/\./g, "");
  return stripped.length > 0 && /^\d+$/.test(stripped);
}

function labelParts(line: string): [string, string] | null {
  if (!line.startsWith("**")) return null;
  const end = line.indexOf(":**");
  if (end < 3) return null;
  const key = line.slice(2, end).trim().toLowerCase();
  if (!(key in LABEL_TITLES) && key !== "mandatory text") return null;
  return [key, line.slice(end + 3)];
}

function criteriaBody(text: string): string {
  const lines = text.split(/\r\n|\r|\n/);
  for (let index = 0; index < lines.length; index += 1) {
    if (!CRITERIA_HEADINGS.has(lines[index].trim().toLowerCase())) continue;
    const body: string[] = [];
    for (let j = index + 1; j < lines.length; j += 1) {
      if (lines[j].startsWith("##")) break;
      body.push(lines[j]);
    }
    return body.join("\n").trim();
  }
  return "";
}
