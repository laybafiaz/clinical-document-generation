import type { IntakeDecision, IntakeItemId, IntakeState, SkillFile, SkillMessage, SkillRecord } from "../../shared/api/skills";
import { plainText, allowedDecisions, askedCountsFrom, computeIntake, heldPrompts, INTAKE_DEFS, isOpen, isUntitled, lastBuilderReply, mappedTemplate, nextAsk, type FileSignal, type IntakeHints, type TemplateMappingHint } from "../../lib/intake";
import { sectionFields } from "../../lib/sectionFields";
import { declaredMatchesUpload, uploadLabels } from "../agents/request";
import type { ObjectStore } from "../data/gcs";
import { HttpError } from "../errors";
import type { TemplateMap } from "../render/templateMap";
import { anchorMetadata, mapSections, outlineSections, rememberedMap, templateMapOf } from "../render/templateMapping";
import { creatorFiles } from "./workspace";
import { typeHintsIn } from "./fileMetadata";

// The Skill Creator's intake on the server: a thin adapter over lib/intake.ts, which derives the state from the
// record, its files and the colleague's decisions (SkillRecord.intake_ledger). The template is an item like any
// other: settled by a bound template file or by the colleague's "this document type has no template".
//
// What stays here: answers read from the colleague's message (a do-not-use line, guardrail sentences, a name), the
// decisions a short "none" or "no template" reply records, and the question appended to a reply (finishOrAsk),
// which the structured turn retires.
const NOT_DO =
  /(?:do not use(?: this skill)?(?: for)?|this skill (?:does not|should not)|is not a|not a|should not (?:write|handle|be used for))\s+.{6,80}/i;
const NAME = /(?:call it|name it|skill name is|name the skill)\s+([a-z0-9][- \w/&]{2,60})/i;
const GUARD_LINE = /\b((?:never|leave blanks|must never|do not invent)[^.!?\n]{6,160})/gi;

// A reply that is only a refusal, read as the answer to the question the Builder asked last.
const DECLINE_REPLY = /^(?:none|nothing|no|nope|no thanks|skip|skip it|skip this|n\/a|na|not applicable|not needed|none for now)[.!]?$/i;

// The colleague's "there is none" in a sentence, read as the answer to the item the Builder just asked ("I have none.
// Please proceed.", "I do not have one", "we don't have one", "no example", "I already told you I do not have one").
// Every clause of the message must be such a refusal or a courtesy ("please proceed", "thanks"); a message that says
// anything else, or asks something, is not read as one, so "No, I have one, attaching it now" never declines. A refusal
// that names a thing must name the item asked: after the output-example question "no template" declines nothing (the
// no-template decision is NO_TEMPLATE's), and after the template question "no example" records nothing.
const THING =
  String.raw`(?:(?:finished|output|example|test|input|controlled|approved|such|any)\s+){0,2}(?:examples?|samples?|templates?|layouts?|documents?|files?|inputs?|restrictions?|exclusions?|limits?|guardrails?|one)`;
const NAMED = `(${THING})`;
const REFUSAL_CLAUSES: readonly RegExp[] = [
  /^(?:none|nothing|no|nope|no thanks|n\/a|na|not applicable|not needed|not available|none for now|none at all|none yet)$/,
  /^(?:i|we)\s+(?:have|got)\s+(?:none|nothing)(?:\s+(?:at all|yet|for now))?$/,
  new RegExp(String.raw`^(?:i|we)\s+(?:do\s+not|don't|dont|did\s+not|didn't)\s+have\s+(?:one|any|it|that|an?\s+${NAMED}|${NAMED})(?:\s+(?:at all|yet|for now))?$`),
  new RegExp(String.raw`^(?:i|we)\s+have\s+no\s+${NAMED}$`),
  new RegExp(String.raw`^there\s+(?:is|are|'s)\s+(?:none|not one|no\s+${NAMED})$`),
  new RegExp(String.raw`^no\s+${NAMED}$`),
];

// The items a named thing can be: "one" or "any" is any item; otherwise the noun says (a document or a file with no
// word before it is the finished example or an input document).
function thingFits(thing: string, item: IntakeItemId): boolean {
  const words = thing.trim().split(/\s+/);
  const noun = words.at(-1) ?? "";
  const qualifiers = words.slice(0, -1);
  if (noun === "one") return true;
  if (/^(?:examples?|samples?)$/.test(noun)) return item === "output_example";
  if (/^(?:templates?|layouts?)$/.test(noun)) return item === "template";
  if (/^(?:restrictions?|exclusions?|limits?|guardrails?)$/.test(noun)) return item === "does_not_do";
  if (/^inputs?$/.test(noun)) return item === "test_inputs";
  // documents, files
  if (qualifiers.some((word) => /^(?:test|input)$/.test(word))) return item === "test_inputs";
  if (qualifiers.some((word) => /^(?:output|finished|example)$/.test(word))) return item === "output_example";
  return item === "output_example" || item === "test_inputs";
}

const REFUSAL_LEAD = /^(?:no|sorry|unfortunately|as i said|as i (?:already )?told you|i (?:already )?(?:told you|said)(?: that)?|i said (?:it )?already)[,:]?\s+/;
const COURTESY = /^(?:(?:please\s+)?(?:proceed|continue|go ahead|carry on|move on|keep going)(?:\s+please)?|thanks|thank you|ok|okay)$/;

const clauseOf = (clause: string): string => {
  let text = clause.trim();
  for (let lead = REFUSAL_LEAD.exec(text); lead && lead[0].length < text.length; lead = REFUSAL_LEAD.exec(text)) text = text.slice(lead[0].length).trim();
  return text;
};

// Whether the message is only the colleague saying there is none of `item` (and courtesies around it).
export function refusesInWords(text: string, item: IntakeItemId): boolean {
  const cleaned = text.toLowerCase().replace(/[’‘]/g, "'").replace(/\s+/g, " ").trim();
  if (!cleaned || cleaned.length > 160 || cleaned.includes("?")) return false;
  const clauses = cleaned.split(/[.!;\n]+|,\s*/).map((clause) => clause.trim()).filter(Boolean);
  // A clause refuses as it stands ("no example") or once its opening is set aside ("I already told you ..."), and only
  // when the thing it names, if any, is the item asked.
  const refuses = (clause: string): boolean =>
    [clause, clauseOf(clause)].some((form) =>
      REFUSAL_CLAUSES.some((pattern) => {
        const found = pattern.exec(form);
        const named = found?.slice(1).find((group) => group !== undefined);
        return Boolean(found) && (!named || thingFits(named, item));
      }),
    );
  return clauses.some(refuses) && clauses.every((clause) => refuses(clause) || COURTESY.test(clause));
}

// "No template", "there is no template", "there isn't a template", "we don't have a template", "we don't use a
// template": the colleague's no-template decision, whatever was asked.
const NO_TEMPLATE =
  /\b(?:no|without an?|isn'?t (?:an?|any)|(?:do|does|did)\s*n[o']t (?:have|use|need) an?|(?:do|does|did) not (?:have|use|need) an?|there(?:'s| is) no)\s+(?:controlled\s+|approved\s+)?template\b/i;
// "Not a template", "never a template": says what a file is not. It makes no file the template, but it is no
// decision about the document type.
const NOT_TEMPLATE = /\b(?:not|never)\s+(?:(?:a|an|the|our)\s+)?(?:controlled\s+|approved\s+|output\s+)?template\b/i;
const TEMPLATE_WORD = /\btemplates?\b/i;

// What a message says about a template, clause by clause: "none" (it says there is none, or a file is not one), "is"
// (a clause that is not a question says something is one), "both" (it says both, so nothing is labelled or recorded
// and the colleague is asked which they mean), or null (nothing, a question included).
export function templateStance(text: string): "none" | "is" | "both" | null {
  const clauses = text.split(/(?<=[.!?;])\s+|,\s*(?:but|and|while)\s+|\n+/);
  const denies = (clause: string): boolean => NO_TEMPLATE.test(clause) || NOT_TEMPLATE.test(clause);
  const said = clauses.some(denies);
  const affirmed = clauses.some((clause) => TEMPLATE_WORD.test(clause) && !denies(clause) && !clause.trim().endsWith("?"));
  if (said && affirmed) return "both";
  if (affirmed) return "is";
  return said ? "none" : null;
}

export const INTAKE = INTAKE_DEFS.map(({ id, label, question }) => ({ id, label, question }));

const hasSources = (section: SkillRecord["sections"][number]): boolean =>
  Boolean(sectionFields(String(section.content ?? "")).sources) || (Array.isArray(section.metadata?.source_mapping) && section.metadata.source_mapping.length > 0);

// For each section that declares no sources, the uploaded input files its heading names (request.ts
// declaredMatchesUpload, the matcher a sample run uses), so the Builder can propose them.
function sourceMatches(skill: SkillRecord): Record<string, string[]> {
  const inputs = creatorFiles(skill).filter((file) => file.kind === "reference" && file.name);
  const out: Record<string, string[]> = {};
  if (!inputs.length) return out;
  for (const section of skill.sections) {
    const heading = String(section.name ?? "").trim();
    if (!heading || hasSources(section)) continue;
    const named = inputs.filter((file) => declaredMatchesUpload(heading, uploadLabels(file.name, "").join(" "))).map((file) => file.name);
    if (named.length) out[heading] = named;
  }
  return out;
}

// A document type from what the uploads say about themselves, a template or an example first. Per file, the first of:
// the title (a type phrase in it, else the title itself), the subject (the same), the wording of the text. Title and
// subject are cleaned and checked separately, so an unusable title ("Final", or one too long) falls back to a usable
// subject. Words that describe the file rather than the type are dropped ("Template", "Draft"). The reason names the
// source actually used. Only ever a proposal.
const FILE_WORDS = /\s*[-:(]?\s*\b(?:template|example|sample|draft|final|version\s*\d+)\b\)?\s*$/i;
const MAX_TYPE_CHARS = 64;

// A title or subject as a document type: a type phrase in it, else the text without file words when it is a usable
// length. Empty when it offers neither.
function typeOfProperty(raw: string | undefined): string {
  const cleaned = plainText(raw ?? "", 200);
  const hint = typeHintsIn(cleaned, "")[0];
  if (hint) return hint;
  const stripped = cleaned.replace(FILE_WORDS, "").trim();
  return stripped.length >= 3 && stripped.length <= MAX_TYPE_CHARS ? stripped : "";
}

function typeOfFile(file: SkillFile): IntakeHints["metadataType"] {
  const meta = file.metadata;
  if (!meta) return undefined;
  const name = plainText(file.name);
  const title = typeOfProperty(meta.title);
  if (title) return { value: title, reason: `the title of ${name}` };
  const subject = typeOfProperty(meta.subject);
  if (subject) return { value: subject, reason: `the subject of ${name}` };
  const wording = meta.document_type_hints?.[0];
  return wording ? { value: plainText(wording, MAX_TYPE_CHARS), reason: `the wording of ${name}` } : undefined;
}

export function typeFromMetadata(files: readonly SkillFile[]): IntakeHints["metadataType"] {
  const layout = (file: SkillFile): number => Number(file.kind === "template" || file.kind === "training");
  for (const file of [...files].sort((a, b) => layout(b) - layout(a))) {
    const found = typeOfFile(file);
    if (found) return found;
  }
  return undefined;
}

// What each file's metadata says, in the form the proposals use. A file with no structure read gives no signal.
export function fileSignalsOf(files: readonly SkillFile[]): FileSignal[] {
  return files.flatMap((file) => {
    const meta = file.metadata;
    if (!meta || meta.error || meta.pending || meta.template_likeness === undefined || meta.training_likeness === undefined) return [];
    return [{ name: file.name, headings: meta.heading_count ?? 0, notes: meta.instructional_paragraphs ?? 0, template: meta.template_likeness, training: meta.training_likeness }];
  });
}

// The intake state of a skill. `messages`, when given, supply how often each item was asked and the prompts for the
// author the latest reply still holds for the colleague's yes.
// The template mapping comes from the map this process already read (render/templateMapping.ts rememberedMap), so
// every reader of the state sees the same outline once the template has been read (warmTemplateMapping); none is read
// here.
export function intakeOf(skill: SkillRecord, messages: readonly SkillMessage[] = [], hints: IntakeHints = {}): IntakeState {
  const files = creatorFiles(skill);
  // A sub skill is written from the chat and binds no template or example, so no file is proposed for either.
  const fromFiles: IntakeHints = { fileSignals: fileSignalsOf(files), metadataType: typeFromMetadata(files), noFileRoles: skill.skill_type === "sub" };
  const templateMapping = rememberedMapping(skill);
  const state = computeIntake(skill, files, skill.intake_ledger ?? [], askedCountsFrom(messages), {
    sourceMatches: sourceMatches(skill),
    heldPrompts: heldPrompts(messages),
    ...fromFiles,
    ...(templateMapping ? { templateMapping } : {}),
    ...hints,
  });
  // Nor is it asked for, or held to before review by, a template, an output file or an input file.
  return forReview(writtenFromChat(skill) ? withoutFileItems(state) : state);
}

// --- the template mapping (the outline item) ---------------------------------------------------------------------

const refuseMapping = (message: string) => new HttpError(422, "intake_decision_invalid", message);

function hintOf(skill: SkillRecord, file: SkillFile, map: TemplateMap): TemplateMappingHint {
  const mapping = mapSections(map, skill, file.id);
  return { file_id: file.id, sections: mapping.sections, unmapped_sections: mapping.unmappedSections, unmapped_headings: mapping.unmappedHeadings, ambiguous_sections: mapping.ambiguousSections };
}

// How the skill's sections match the headings of its Word template (lib/intake.ts mappedTemplate), from the map
// this process holds: undefined when there is no Word template, no section, or its map is not in memory yet.
function rememberedMapping(skill: SkillRecord): TemplateMappingHint | undefined {
  const file = mappedTemplate(creatorFiles(skill));
  const map = file && skill.sections.length ? rememberedMap(skill.id, file) : undefined;
  return file && map ? hintOf(skill, file, map) : undefined;
}

// Reads the skill's Word template into memory when this process does not hold its map yet; no bytes are read once it
// does. A template that cannot be read leaves the mapping unknown, so it holds nothing.
export async function warmTemplateMapping(objects: ObjectStore, skill: SkillRecord): Promise<void> {
  const file = mappedTemplate(creatorFiles(skill));
  if (file && skill.sections.length) await templateMapOf(objects, skill.id, file);
}

// The template mapping the outline item lists: undefined when there is no Word template, no section, or it cannot be
// read.
export async function templateMappingHint(objects: ObjectStore, skill: SkillRecord): Promise<TemplateMappingHint | undefined> {
  await warmTemplateMapping(objects, skill);
  return rememberedMapping(skill);
}

// The intake state with the template read first, for the checklist and the intake route.
export async function intakeWithMapping(objects: ObjectStore, skill: SkillRecord, messages: readonly SkillMessage[] = [], hints: IntakeHints = {}): Promise<IntakeState> {
  await warmTemplateMapping(objects, skill);
  return intakeOf(skill, messages, hints);
}

// The colleague accepts the outline's mapping to the template, or says the sections and headings left unmapped are
// intentional: every section keeps its place as metadata.template_anchor (index null for one left outside the
// template, which is then written under "Sections not in the template"). The Word export and the request read it
// from there, and the outline stays settled until a section is added or another template is bound. Refused when
// there is no Word template or it cannot be read.
export async function confirmTemplateMapping(objects: ObjectStore, skill: SkillRecord): Promise<SkillRecord> {
  const file = mappedTemplate(creatorFiles(skill));
  if (!file) throw refuseMapping("There is no Word template to map the sections to.");
  // The map this process already read, when it has it (the chat's turn and the checklist read it first), else read now.
  const map = await templateMapOf(objects, skill.id, file);
  if (!map) throw refuseMapping("The template could not be read as a Word document, so its headings cannot be mapped.");
  const anchors = anchorMetadata(map, skill, file.id);
  const next = structuredClone(skill);
  for (const section of outlineSections(skill)) {
    const anchor = anchors.get(section.id);
    const target = next.sections[section.position];
    if (anchor) target.metadata = { ...(target.metadata ?? {}), template_anchor: anchor };
  }
  return next;
}

// A sub skill writes one section of an orchestration skill from what its creator says in the chat (DF-4): the
// chat never asks it for a template, an output file or an input file, so nothing is open for the chat to ask.
const writtenFromChat = (skill: SkillRecord): boolean => skill.skill_type === "sub";

// The file items a sub skill is never asked for, nor held to before review.
const SUB_SKILL_EXEMPT: ReadonlySet<IntakeItemId> = new Set<IntakeItemId>(["template", "output_example", "test_inputs"]);

function withoutFileItems(state: IntakeState): IntakeState {
  const items = state.items.map((item) =>
    SUB_SKILL_EXEMPT.has(item.id) ? { ...item, status: "not_applicable" as const, value_summary: "A sub skill is written from the chat; it needs no file here", proposable: false, proposal: null } : item,
  );
  return { ...state, items };
}

// What holds SME review (server/skills/readiness.ts): every open item needed before review, and every open item a
// skill always needs (what it writes, its purpose, its sections, its name). The page, the chat and the gate all read
// this state, so what the checklist shows as holding review is what the server refuses on.
function forReview(state: IntakeState): IntakeState {
  const holds = (item: IntakeState["items"][number]) => (item.required === "for_submit" || item.required === "always") && isOpen(item);
  return { ...state, open_for_submit: state.items.filter(holds).map((item) => item.id), next: nextAsk(state)?.id ?? null };
}

export function missingIntake(skill: SkillRecord): string[] {
  if (writtenFromChat(skill)) return [];
  return intakeOf(skill).items.filter(isOpen).map((item) => item.id);
}

export function missingLabels(skill: SkillRecord): string[] {
  if (writtenFromChat(skill)) return [];
  return intakeOf(skill).items.filter(isOpen).map((item) => item.label);
}

export function nextItem(skill: SkillRecord, messages: readonly SkillMessage[] = []): { id: string; label: string; question: string } | undefined {
  if (writtenFromChat(skill)) return undefined;
  const item = nextAsk(intakeOf(skill, messages));
  return item ? { id: item.id, label: item.label, question: item.question } : undefined;
}

// Strips spaces and periods from both ends.
function stripSpacesAndDots(value: string): string {
  return value.replace(/^[ .]+/, "").replace(/[ .]+$/, "");
}

// Appends one decision to the ledger, when the item allows it and is still open. The chat belongs to the owner, so
// the owner is who decided.
function decide(skill: SkillRecord, item: IntakeItemId, decision: IntakeDecision["decision"], now: Date): void {
  if (!(allowedDecisions(item) as readonly string[]).includes(decision)) return;
  if (!intakeOf(skill).items.some((entry) => entry.id === item && isOpen(entry))) return;
  skill.intake_ledger = [...(skill.intake_ledger ?? []), { item, decision, by: skill.owner, at: now.toISOString() }];
}

// Where a question first appears in a message, -1 when it does not: its opening, as finishOrAsk matches it.
const questionAt = (text: string, question: string): number => text.indexOf(question.toLowerCase().slice(0, 48));

// The item the last assistant message asked about: the one whose question (its plain form or, for a proposal, the
// form naming the proposal) appears latest in that message's text. Undefined when no question can be found.
export function askedItem(skill: SkillRecord, messages: readonly SkillMessage[]): IntakeItemId | undefined {
  const last = lastBuilderReply(messages);
  const text = (last?.text ?? "").toLowerCase();
  if (!text) return undefined;
  let best: { id: IntakeItemId; at: number } | undefined;
  for (const item of intakeOf(skill).items) {
    const plain = INTAKE_DEFS.find((def) => def.id === item.id)?.question ?? "";
    const at = Math.max(questionAt(text, item.question), plain ? questionAt(text, plain) : -1);
    if (at >= 0 && (!best || at > best.at)) best = { id: item.id, at };
  }
  return best?.id;
}

// A refusal recorded as the colleague's decision: "no template" settles the template; a bare "none" or "skip", or a
// refusal in words ("I have none. Please proceed.", refusesInWords), declines the item the last assistant message
// asked about, when that item may be declined (the template takes "no template"). With no question found, nothing is
// recorded.
function recordRefusal(skill: SkillRecord, cleaned: string, asked: IntakeItemId | undefined, now: Date): void {
  if (NO_TEMPLATE.test(cleaned) && templateStance(cleaned) === "none") decide(skill, "template", "no_template", now);
  if (!asked || !(DECLINE_REPLY.test(cleaned) || refusesInWords(cleaned, asked))) return;
  decide(skill, asked, asked === "template" ? "no_template" : "declined", now);
}

// `messages`: the chat before this reply, to tell which question a bare "none" answers. `taken` names the skill that
// already has a name, so a name the colleague gives that another skill has is not used: it is held as the conflict
// the page and the reply both report, and returned.
export function applyAnswers(
  skill: SkillRecord,
  text: string,
  now: Date = new Date(),
  messages: readonly SkillMessage[] = [],
  taken: (name: string) => SkillRecord | undefined = () => undefined,
): { name: string; existing: string } | undefined {
  const cleaned = (text || "").trim();
  if (!cleaned) return undefined;
  const asked = askedItem(skill, messages);
  if (!skill.do_not_use.trim()) {
    const found = NOT_DO.exec(cleaned);
    if (found) skill.do_not_use = found[0].trim().slice(0, 200);
  }
  const added = [...cleaned.matchAll(GUARD_LINE)].map((match) => match[1].trim());
  if (added.length) {
    skill.guardrails = mergeGuardrails(skill.guardrails, added.join(". "));
  }
  let conflict: { name: string; existing: string } | undefined;
  if (isUntitled(skill.name)) {
    const named = NAME.exec(cleaned);
    const name = named ? stripSpacesAndDots(named[1].trim()) : "";
    const existing = name ? taken(name) : undefined;
    if (existing) {
      skill.name_conflict = name;
      skill.duplicate_of = existing.name;
      conflict = { name, existing: existing.name };
    } else if (name) skill.name = name;
  }
  recordRefusal(skill, cleaned, asked, now);
  return conflict;
}

const BULLETED = /^\s*(?:[-*•]|\d+[.)])\s+/m;
const BULLET_MARK = /^\s*(?:[-*•]|\d+[.)])\s+/;
// One guardrail as it is compared: case, spaces and punctuation aside.
const guardKey = (rule: string): string => rule.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

// Each rule of a guardrails text: a line, a bullet (a marker only at the start of a line, so "a 5 - 10 mg range" stays
// one rule) or a sentence.
function guardrailRules(text: string): string[] {
  return text
    .split(/\n+/)
    .flatMap((line) => line.replace(BULLET_MARK, "").split(/(?<=[.!?])\s+/))
    .map((rule) => rule.trim())
    .filter(Boolean);
}

// The saved guardrails with the new ones added, each rule once (case and punctuation aside), in order of first
// appearance. Prose stays prose, sentences joined by spaces; a saved list (or, with none saved, a new list) stays a
// list, one "- " line per rule.
export function mergeGuardrails(current: string, incoming: string): string {
  const listed = BULLETED.test(current) || (!current.trim() && BULLETED.test(incoming));
  const prose = !listed && !/\n/.test(current) && !BULLETED.test(incoming) && !/\n/.test(incoming);
  const rules = prose ? `${current} ${incoming}`.trim().split(/(?<=[.!?])\s+/) : [...guardrailRules(current), ...guardrailRules(incoming)];
  const seen = new Set<string>();
  const kept: string[] = [];
  for (const raw of rules) {
    const rule = raw.trim();
    const key = guardKey(rule);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    kept.push(rule);
  }
  if (listed) return kept.map((rule) => `- ${rule}`).join("\n");
  return kept.map((rule) => (/[.!?]$/.test(rule) ? rule : `${rule}.`)).join(" ");
}

// The reply with the notes and, when intake is still open, the one next question (lib/intake.ts nextAsk): never
// a question for a satisfied, declined or not-applicable item. `messages`, when given, stop an item from being
// asked more than MAX_ASKS times.
export function finishOrAsk(skill: SkillRecord, message: string, notes: string, userText?: string, messages: readonly SkillMessage[] = []): string {
  void userText; // the caller already derives `notes` from the user's text (see skill-sessions/sources.ts mentionNotes)
  let text = (message || "").trim();
  const cleanNotes = (notes || "").trim();
  if (cleanNotes && !text.toLowerCase().includes(cleanNotes.toLowerCase())) {
    text = text ? `${text}\n\n${cleanNotes}` : cleanNotes;
  }
  const item = nextItem(skill, messages);
  if (!item) return text;
  const question = item.question;
  if (text.toLowerCase().includes(question.toLowerCase().slice(0, 48))) {
    return text;
  }
  if (!text) return question;
  return `${text}\n\n${question}`;
}
