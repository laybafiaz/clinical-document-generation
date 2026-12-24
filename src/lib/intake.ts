// The Skill Builder's intake as explicit state: what the skill still needs from its colleague, what is settled and
// what the evidence already allows proposing. Derived on every read from three things only: the skill record, its
// creator files and a small ledger of the colleague's own decisions (SkillRecord.intake_ledger). Nothing here is
// stored, so the state cannot drift from the record.
//
// An item is satisfied when the record holds a value for it, never because its wording matches a phrase: a
// guardrail said in the colleague's own words ("don't make anything up") counts like any other. "No template",
// "declined" and "not applicable" are the colleague's decisions, read from the ledger, the latest per item winning.
//
// Pure: no I/O and no server imports (like lib/sectionKinds.ts), so a page and the server compute the same state.
// What only the server can work out (which uploads a section heading names, server/agents/request.ts) comes in as
// a hint.
import type {
  IntakeDecision,
  IntakeDecisionKind,
  IntakeItem,
  IntakeItemId,
  IntakeSource,
  IntakeState,
  IntakeStatus,
  SkillFile,
  SkillRecord,
} from "../shared/api/skills";
import { readOutline, sectionNeeds, type OutlineEntry, type OutlineSection, type SectionNeeds } from "./sectionKinds";
import { sectionFields } from "./sectionFields";
import { answerableReplies } from "./cardAnswers";

type RequiredWhen = IntakeItem["required"];

interface ItemDef {
  id: IntakeItemId;
  label: string;
  question: string;
  why: string;
  required: RequiredWhen;
  // The decisions besides "confirmed" that may settle the item. An item that holds submission to SME review is never
  // declinable: only a value (or, for the template, the explicit "no template") settles it. The one such item that
  // takes "not_applicable" is `conditions`, and that decision never settles it while a conditional section is open.
  closes: readonly IntakeDecisionKind[];
}

// In the order the Builder asks: the document type first, then the template (design 4.7 Q1: asked once, early,
// right after the document type), then what the sections need, then the rest.
const DEFS: readonly ItemDef[] = [
  {
    id: "document_type",
    label: "what the skill writes",
    question: "What document should this skill write, in everyday words?",
    why: "The document type decides which agent drafts it and what the reviewers judge it against.",
    required: "always",
    closes: [],
  },
  {
    id: "template",
    label: "template",
    question: "Is there a controlled template for this document? Attach it, or tell me this document type has no template.",
    why: "A controlled template is the layout authority for the document, and the reviewers judge the output against it.",
    required: "for_submit",
    closes: ["no_template"],
  },
  {
    id: "purpose",
    label: "purpose",
    question: "In a sentence or two, what is this document for and who reads it?",
    why: "The purpose tells the drafter what the document must achieve.",
    required: "always",
    closes: [],
  },
  {
    id: "outline",
    label: "sections",
    question: "Which sections should the document have, in order?",
    why: "The sections are what the drafter writes and what a reviewer reads it against.",
    required: "always",
    closes: [],
  },
  {
    id: "section_rules",
    label: "one rule per section",
    question:
      "Please give a writing rule for each section that does not have one yet. Say what it must contain and what to do if a value is missing.",
    why: "A section with no rule is improvised by the drafter and caught only when someone reads the draft.",
    required: "for_submit",
    closes: [],
  },
  {
    id: "section_sources",
    label: "sources for each section",
    question: "Which source documents may each section draw on?",
    why: "A section that does not name its sources produces claims nobody can trace.",
    required: "for_submit",
    closes: [],
  },
  {
    id: "author_inputs",
    label: "what the author supplies",
    question: "Is there anything the document author must tell the skill before it drafts, such as the study phase?",
    why: "Whatever the author must supply has to be asked before drafting, never guessed.",
    required: "for_submit",
    closes: [],
  },
  {
    id: "conditions",
    label: "when sections apply",
    question: "For each section that applies only sometimes, which earlier answer decides whether it is included?",
    why: "A conditional section must be decided by the author or the skill, not by what generation happens to find.",
    required: "for_submit",
    closes: ["not_applicable"],
  },
  {
    id: "output_example",
    label: "output file",
    question: "Do you have an example of the finished document? Attach it if you do, or tell me you have none.",
    why: "A finished example shows the drafter the expected depth, tone and layout.",
    required: "recommended",
    closes: ["declined", "not_applicable"],
  },
  {
    id: "guardrails",
    label: "must-not-do rules",
    question:
      "What must this skill never do? For example: never invent a number, leave blanks, never delete a section. I can also use the standard governance rules.",
    why: "Guardrails are the rules every draft is held to, whatever the sources say.",
    required: "for_submit",
    closes: [],
  },
  {
    id: "does_not_do",
    label: "what this skill should not do",
    question: "Tell me what this skill should not be used for. For example: it is not a work instruction, a policy, or a different document type.",
    why: "Saying what the skill is not for keeps it from being picked for the wrong document.",
    required: "recommended",
    closes: ["declined", "not_applicable"],
  },
  {
    id: "name",
    label: "skill name",
    question: "What should we call this skill? A short name, like global-sop-control-documentation.",
    why: "The name is how colleagues find the skill in the library.",
    required: "always",
    closes: [],
  },
  {
    id: "test_inputs",
    label: "input file",
    question: "Attach at least one input document, a source this skill may read, so we can test it.",
    why: "A test run needs at least one input document to draft from.",
    required: "before_run",
    closes: ["declined", "not_applicable"],
  },
];

//: An open item already asked this many times is not asked again by nextAsk. It stays in the state (and holds
//: submission when it must), so it is settled through the checklist or the readiness gate instead of a third ask.
export const MAX_ASKS = 2;

export const INTAKE_DEFS: readonly Pick<ItemDef, "id" | "label" | "question" | "why" | "required">[] = DEFS;

const UNTITLED_PREFIX = "untitled skill";
const UNTITLED = new Set([UNTITLED_PREFIX, "untitled-skill"]);
export const isUntitled = (name: string): boolean => {
  const lowered = name.trim().toLowerCase();
  return !lowered || UNTITLED.has(lowered) || lowered.startsWith(UNTITLED_PREFIX);
};

// The decisions that settle an item: "confirmed" for every item, plus the item's own.
export function allowedDecisions(item: IntakeItemId): readonly IntakeDecisionKind[] {
  const def = DEFS.find((entry) => entry.id === item);
  return ["confirmed", ...(def?.closes ?? [])];
}

// --- inputs -------------------------------------------------------------------------------------------------------

export interface AskedCount {
  count: number;
  last_turn?: number | null;
}
export type AskedCounts = Partial<Record<string, AskedCount>>;

// What the server read from one uploaded file (server/skills/fileMetadata.ts), as the proposals use it. Never
// authoritative: a proposal built on it is confirmed by the colleague.
export interface FileSignal {
  name: string;
  headings: number;
  notes: number;
  // 0 to 1: how much the file reads like a controlled template, and like a finished example.
  template: number;
  training: number;
}

// A file is proposed as the template, or as the finished example, when it scores at least this.
export const LIKENESS_AT = 0.6;

export interface IntakeHints {
  // A skill written from the chat (a sub skill) binds no template and no example: no proposal for either.
  noFileRoles?: boolean;
  // What the uploads say about themselves, per file.
  fileSignals?: FileSignal[];
  // A document type the uploads' title, subject or wording suggest, and where it was read.
  metadataType?: { value: string; reason: string };
  // A document type the colleague's message suggests (server/skill-sessions/sources.ts captureJobType).
  documentType?: { value: string; reason: string };
  // For each evidence section with no declared sources, the uploaded input files its heading names
  // (server/agents/request.ts declaredMatchesUpload), by section heading.
  sourceMatches?: Record<string, string[]>;
  // The prompts for the author the latest reply holds for the colleague's yes (heldPrompts), in words.
  heldPrompts?: string[];
  // How the skill's sections match the headings of its Word template (mappedTemplate), read from the template by
  // the server (server/skills/intake.ts): the sections no heading matches, the headings no section matches (with
  // their numbers), and the sections two headings match. Absent when the server has not read the template.
  templateMapping?: TemplateMappingHint;
}

export interface TemplateMappingHint {
  file_id: string;
  sections: number;
  unmapped_sections: string[];
  unmapped_headings: string[];
  ambiguous_sections?: string[];
}

// The Builder's latest reply: the latest assistant message that is not a test run's line (skill-sessions/run.ts,
// kind "run"). A run from the chat between a proposal and the colleague's answer never stands in for the reply that
// asked, so its holds, confirmations and question are still the ones a yes or a "none" answers.
export function lastBuilderReply<T extends { role?: string; kind?: string }>(messages: readonly T[]): T | undefined {
  return [...messages].reverse().find((message) => message.role === "assistant" && message.kind !== "run");
}

// A test run's line in the transcript (skill-sessions/run.ts): read as no reply of the Builder's.
export const isRunLine = (message: { kind?: string }): boolean => message.kind === "run";

// The latest message that is not a test run's line: what a retry compares the colleague's message with.
export function lastChatLine<T extends { kind?: string }>(messages: readonly T[]): T | undefined {
  return [...messages].reverse().find((message) => !isRunLine(message));
}

// Why the skill cannot be run yet, or null when it can: an input document to draft from (or the owner's word that it
// takes none), and every item a run always needs (what it writes, its purpose, its outline, its name) settled. The
// first open one is named, with its question.
export function runGate(state: Pick<IntakeState, "items">): { item: IntakeItemId; reason: string } | null {
  const open = state.items.find((item) => (item.id === "test_inputs" || item.required === "always") && isOpen(item));
  if (!open) return null;
  if (open.id === "test_inputs") {
    return { item: open.id, reason: "A test run needs at least one input document to draft from. Attach one in the chat, or say the skill takes none." };
  }
  return { item: open.id, reason: `Before a test run the skill needs this settled (${open.label}). ${open.question}` };
}

// The prompts for the author that a reply a card may still answer proposes (lib/cardAnswers.ts answerableReplies: the
// latest reply, and those only card answers followed) and the colleague has not yet accepted or declined: their held
// input sections (by question, or by key) and structuring questions, still open or deferred to the next reply.
export function heldPrompts(
  messages: readonly { role?: string; kind?: string; pending_confirmations?: readonly { field: string; to: string; status: string; metadata?: Record<string, unknown> | null }[] }[],
): string[] {
  return answerableReplies(messages)
    .flatMap((reply) => reply.pending_confirmations ?? [])
    .filter((change) => (change.field === "input_section" || change.field === "structuring_question") && (change.status === "open" || change.status === "pending"))
    .map((change) => (change.field === "input_section" ? String(change.metadata?.question ?? "").trim() || change.to : change.to));
}

// --- evidence read from the record --------------------------------------------------------------------------------

interface EvidenceSection {
  heading: string;
  hasRule: boolean;
  hasSources: boolean;
}

interface Context {
  skill: SkillRecord;
  files: SkillFile[];
  sections: OutlineSection[];
  outline: OutlineEntry[];
  needs: SectionNeeds;
  evidence: EvidenceSection[];
  hints: IntakeHints;
  // The colleague has settled the template item: a template file is bound, or they said this type has none.
  templateSettled: boolean;
}

const filled = (value: unknown): boolean => String(value ?? "").trim().length > 0;

// A section's anchor as skill.md writes it (server/skills/workspace.ts sectionAnchor), the id a condition names.
const anchor = (index: number, name: string): string =>
  name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || `section-${index}`;

// The skill's sections as skill.md renders them: empty ones skipped, the rest numbered from 1.
function keptSections(skill: SkillRecord): SkillRecord["sections"] {
  return skill.sections.filter((section) => filled(section.name) || filled(section.content) || Object.keys(section.metadata ?? {}).length > 0);
}

function outlineSection(section: SkillRecord["sections"][number], index: number): OutlineSection {
  const heading = String(section.name ?? "").trim();
  return { id: anchor(index + 1, heading), heading, metadata: section.metadata };
}

function hasMapping(metadata: OutlineSection["metadata"]): boolean {
  const mapping = metadata?.source_mapping;
  return Array.isArray(mapping) && mapping.length > 0;
}

function evidenceSections(kept: SkillRecord["sections"], outline: OutlineEntry[]): EvidenceSection[] {
  return outline.flatMap((entry, index) => {
    if (entry.declaration.kind !== "evidence") return [];
    // A section handed to a sub skill is written by it: its rule and sources are held to the sub skill's own intake.
    if (typeof kept[index].metadata?.sub_skill === "string" && kept[index].metadata.sub_skill.trim()) return [];
    const fields = sectionFields(String(kept[index].content ?? ""));
    return [{ heading: entry.heading || entry.id, hasRule: filled(fields.expectation) && filled(fields.fallback), hasSources: filled(fields.sources) || hasMapping(kept[index].metadata) }];
  });
}

function contextOf(skill: SkillRecord, files: SkillFile[], hints: IntakeHints, templateDecided = false): Context {
  const kept = keptSections(skill);
  const sections = kept.map(outlineSection);
  const outline = readOutline(sections);
  return { skill, files, sections, outline, needs: sectionNeeds(sections, skill.structuring_questions), evidence: evidenceSections(kept, outline), hints, templateSettled: templateDecided || files.some((file) => file.kind === "template" && filled(file.name)) };
}

const filesOfKind = (ctx: Context, kind: string): SkillFile[] => ctx.files.filter((file) => file.kind === kind && filled(file.name));

// Input documents: reference files whose name is not also bound as the template or an output example.
function inputFiles(ctx: Context): SkillFile[] {
  const taken = new Set([...filesOfKind(ctx, "template"), ...filesOfKind(ctx, "training")].map((file) => file.name));
  return filesOfKind(ctx, "reference").filter((file) => !taken.has(file.name));
}

// --- what the record holds, per item ------------------------------------------------------------------------------

interface Finding {
  value?: string;
  source?: IntakeSource;
  evidence?: string;
  // What is still missing, in words, when there is no value.
  open?: string;
  notApplicable?: boolean;
}

const ENTITY = /&(#x[0-9a-f]{1,6}|#\d{1,7}|amp|lt|gt|quot|apos|nbsp);/gi;
const NAMED: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };

// One XML or HTML entity as its character; "" for a code point that is not text.
function entityChar(body: string): string {
  const named = NAMED[body.toLowerCase()];
  if (named !== undefined) return named;
  const code = body[1].toLowerCase() === "x" ? Number.parseInt(body.slice(2), 16) : Number.parseInt(body.slice(1), 10);
  return Number.isInteger(code) && code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : "";
}

// Text from a file's own properties or name, made safe to place in a question or a prompt line: entities decoded once,
// control, format and direction characters dropped, one line, quotes made typographic so one cannot close a quoted
// value, and the characters a prompt uses as fences (backticks, angle brackets, runs of dashes, equals signs, hashes,
// asterisks, tildes or underscores) removed. Cut to `limit`.
export function plainText(text: string, limit = 160): string {
  const decoded = text.replace(ENTITY, (_, body: string) => entityChar(body));
  const cleaned = decoded
    .replace(/\s+/g, " ")
    .replace(/[\p{Cc}\p{Cf}]/gu, "")
    .replace(/"/g, "”")
    .replace(/[`<>]/g, "")
    .replace(/[-=_*#~]{3,}/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return cleaned.length <= limit ? cleaned : `${cleaned.slice(0, limit - 3).trimEnd()}...`;
}

const clip = (text: string, limit = 160): string => {
  const cleaned = text.replace(/\s+/g, " ").trim();
  return cleaned.length <= limit ? cleaned : `${cleaned.slice(0, limit - 3)}...`;
};
const names = (items: readonly string[], limit = 4): string => {
  const shown = items.slice(0, limit).join(", ");
  return items.length > limit ? `${shown} and ${items.length - limit} more` : shown;
};

const field = (value: string, key: string): Finding => (filled(value) ? { value: clip(value), source: "record", evidence: `field:${key}` } : {});

function fileFinding(found: SkillFile[]): Finding {
  if (!found.length) return {};
  return { value: names(found.map((file) => file.name)), source: "file", evidence: `files:${found.map((file) => file.name).join("|")}` };
}

// Every evidence section passes `test`; no sections yet is open, sections with no evidence section is not applicable.
function everySection(ctx: Context, test: (section: EvidenceSection) => boolean, done: string, key: string): Finding {
  if (!ctx.sections.length) return { open: "no sections yet" };
  if (!ctx.evidence.length) return { notApplicable: true };
  const missing = ctx.evidence.filter((section) => !test(section)).map((section) => section.heading);
  if (missing.length) return { open: `missing for ${names(missing)}` };
  return { value: `${done} (${ctx.evidence.length} section${ctx.evidence.length === 1 ? "" : "s"})`, source: "record", evidence: `sections:${key}` };
}

function authorInputs(ctx: Context): Finding {
  // A prompt the colleague described is not settled until it is an input section or a structuring question.
  const held = ctx.hints.heldPrompts ?? [];
  if (held.length) return { open: `${held.length} prompt${held.length === 1 ? "" : "s"} you described not yet confirmed: ${clip(names(held), 120)}` };
  if (!ctx.sections.length) return { open: "no sections yet" };
  const problems = ctx.needs.problems;
  if (problems.length) return { open: `${problems.length} section declaration problem${problems.length === 1 ? "" : "s"}: ${clip(problems[0].problem, 120)}` };
  const keys = ctx.needs.inputs.map((input) => input.key);
  return { value: keys.length ? `asks the author for ${names(keys)}` : "asks the author for nothing", source: "record", evidence: "sections:inputs" };
}

function conditions(ctx: Context): Finding {
  const broken = ctx.outline.filter((entry) => entry.problems.some((problem) => problem.startsWith("applies_when")));
  const conditional = ctx.needs.conditions;
  if (!broken.length && !conditional.length) return { notApplicable: true };
  const undecided = conditional.filter((condition) => condition.decidedBy === "generation").map((condition) => condition.section);
  const open = [...broken.map((entry) => entry.heading || entry.id), ...undecided];
  if (open.length) return { open: `not decided by the author or the skill: ${names(open)}` };
  return { value: `${conditional.length} conditional section${conditional.length === 1 ? "" : "s"}, each decided by the author or the skill`, source: "record", evidence: "sections:applies_when" };
}

// The Word template a skill's sections are mapped to and its documents are written into: the most recent creator
// file of kind "template" that is a Word file, as the Word export picks it (server/render/templateExport.ts).
export function mappedTemplate(files: readonly SkillFile[]): SkillFile | undefined {
  return files.filter((file) => file.kind === "template" && /\.docx$/i.test(file.name)).at(-1);
}

// Whether the colleague confirmed how the sections map to this template: every section holds a template_anchor for
// this file (server/skills/intake.ts confirmTemplateMapping writes one to each, null for a section placed outside the
// template on purpose). A section added since, or another template bound, leaves it unconfirmed.
function mappingConfirmed(ctx: Context, fileId: string): boolean {
  return ctx.sections.every((section) => (section.metadata?.template_anchor as { file_id?: unknown } | undefined)?.file_id === fileId);
}

// Every section matches exactly one heading and every heading has a section.
const fullMatch = (hint: TemplateMappingHint): boolean => !hint.unmapped_sections.length && !hint.unmapped_headings.length && !(hint.ambiguous_sections ?? []).length;

// What the mapping is, in words: the counts and what matched nothing or more than one heading.
function mappingSummary(template: SkillFile, hint: TemplateMappingHint): string {
  const ambiguousSections = hint.ambiguous_sections ?? [];
  const mapped = hint.sections - hint.unmapped_sections.length;
  const parts = [`${mapped} of ${hint.sections} section${hint.sections === 1 ? "" : "s"} match a heading of ${template.name}`];
  if (hint.unmapped_sections.length) parts.push(`not in the template: ${names(hint.unmapped_sections)}`);
  if (ambiguousSections.length) parts.push(`matching two headings: ${names(ambiguousSections)}`);
  if (hint.unmapped_headings.length) parts.push(`template headings with no section: ${names(hint.unmapped_headings)}`);
  return clip(parts.join("; "), 400);
}

export const MATCHED_TEMPLATE_NOTE = "matched the template's headings; change it in the chat";

type MappingState = { kind: "none" } | { kind: "matched" } | { kind: "open"; template: SkillFile; summary: string };

// DECIDED (director, 11 Oct 2026): the colleague confirms the mapping only when it needs a person: a section the
// template has no heading for, a section two headings match, or a heading no section covers. A mapping where every
// section matches exactly one heading is settled as it is, with no change to the skill. Settled too while the server
// has not read the template (no hint), so a template never holds the outline, or a run, on what is not known.
function mappingState(ctx: Context): MappingState {
  // A sub skill writes one section of an orchestration skill; it never takes a template (DF-4).
  if (ctx.skill.skill_type === "sub") return { kind: "none" };
  const template = mappedTemplate(ctx.files);
  if (!ctx.sections.length || !template || mappingConfirmed(ctx, template.id)) return { kind: "none" };
  const hint = ctx.hints.templateMapping?.file_id === template.id ? ctx.hints.templateMapping : undefined;
  if (!hint) return { kind: "none" };
  return fullMatch(hint) ? { kind: "matched" } : { kind: "open", template, summary: mappingSummary(template, hint) };
}

// With a Word template bound, the outline is settled when its sections match the template's headings one to one, or
// once the colleague confirms the mapping (or that the ones left unmapped are intentional); until then it is
// proposed, with the mapping.
function sectionsOutline(ctx: Context): Finding {
  if (!ctx.sections.length) return {};
  const mapping = mappingState(ctx);
  if (mapping.kind === "open") return { open: `the mapping to ${mapping.template.name} is not confirmed yet: ${mapping.summary}` };
  const listed = `${ctx.sections.length} section${ctx.sections.length === 1 ? "" : "s"}: ${names(ctx.sections.map((section) => section.heading || section.id))}`;
  if (mapping.kind === "matched") return { value: `${listed}; ${MATCHED_TEMPLATE_NOTE}`, source: "file", evidence: "template:headings" };
  return { value: listed, source: "record", evidence: "sections" };
}

function proposeOutline(ctx: Context): Proposal {
  const mapping = mappingState(ctx);
  return mapping.kind === "open" ? { value: mapping.summary, reason: `the headings of ${mapping.template.name}` } : fromLayout(ctx, "the headings of");
}

const FIND: Record<IntakeItemId, (ctx: Context) => Finding> = {
  document_type: (ctx) => field(ctx.skill.document_type, "document_type"),
  template: (ctx) => fileFinding(filesOfKind(ctx, "template")),
  purpose: (ctx) => field(ctx.skill.description, "description"),
  outline: sectionsOutline,
  section_rules: (ctx) => everySection(ctx, (section) => section.hasRule, "every section has a rule and an if-missing rule", "rules"),
  section_sources: (ctx) => everySection(ctx, (section) => section.hasSources, "every section names its sources", "sources"),
  author_inputs: authorInputs,
  conditions,
  output_example: (ctx) => fileFinding(filesOfKind(ctx, "training")),
  guardrails: (ctx) => field(ctx.skill.guardrails, "guardrails"),
  does_not_do: (ctx) => field(ctx.skill.do_not_use, "do_not_use"),
  name: (ctx) => (isUntitled(ctx.skill.name) ? {} : field(ctx.skill.name, "name")),
  test_inputs: (ctx) => fileFinding(inputFiles(ctx)),
};

// --- what the evidence allows proposing ---------------------------------------------------------------------------

type Proposal = { value: string; reason: string } | null;

const TEMPLATE_NAME = /(?:^|[^a-z])template(?:[^a-z]|$)/i;
// DECIDED: a spreadsheet is data a run reads, never the layout a document follows (the Word export renders into a
// .docx template only), so no proposal names one as the template, whatever its name says.
export const SPREADSHEET_NAME = /\.(?:xlsx|xlsm|xls|csv)$/i;
// Why a spreadsheet is not made the template, in the words every refusal of one uses.
export const notTemplateNote = (name: string): string =>
  `${name} is a spreadsheet, so it cannot be the template: a document follows a Word template, and a workbook is read as an input document.`;
const firstFile = (ctx: Context, kind: string): string => filesOfKind(ctx, kind)[0]?.name ?? "";
const layoutFile = (ctx: Context): string => firstFile(ctx, "template") || firstFile(ctx, "training");

function proposeDocumentType(ctx: Context): Proposal {
  if (ctx.hints.documentType?.value.trim()) return ctx.hints.documentType;
  if (ctx.hints.metadataType?.value.trim()) return ctx.hints.metadataType;
  const file = layoutFile(ctx);
  return file ? { value: "", reason: `the name of ${file}` } : null;
}

const plural = (count: number, one: string): string => `${count} ${one}${count === 1 ? "" : "s"}`;

// The input file that reads most like `key` (a template or a finished example), when one scores high enough.
function likest(ctx: Context, key: "template" | "training"): FileSignal | undefined {
  const names = new Set(inputFiles(ctx).map((file) => file.name));
  const scored = (ctx.hints.fileSignals ?? []).filter((signal) => names.has(signal.name) && signal[key] >= LIKENESS_AT);
  return scored.sort((a, b) => b[key] - a[key])[0];
}

function proposeTemplate(ctx: Context): Proposal {
  if (ctx.hints.noFileRoles) return null;
  const like = likest(ctx, "template");
  if (like && !SPREADSHEET_NAME.test(like.name)) return { value: like.name, reason: `${plainText(like.name)} looks like a template (${plural(like.headings, "heading")}, ${plural(like.notes, "instruction note")})` };
  const named = inputFiles(ctx).find((file) => TEMPLATE_NAME.test(file.name) && !SPREADSHEET_NAME.test(file.name));
  return named ? { value: named.name, reason: `${plainText(named.name)} is named like a template` } : null;
}

// A reference file that reads like a finished document, only once the template item is settled (a template is bound,
// or the colleague said there is none): a file that might still be the template is not also offered as the example.
function proposeOutputExample(ctx: Context): Proposal {
  if (ctx.hints.noFileRoles || !ctx.templateSettled) return null;
  const like = likest(ctx, "training");
  if (!like || like.template >= LIKENESS_AT) return null;
  return { value: like.name, reason: `${plainText(like.name)} looks like a finished example (${plural(like.headings, "heading")}, mostly prose)` };
}

function proposeSources(ctx: Context): Proposal {
  const matches = Object.entries(ctx.hints.sourceMatches ?? {}).filter(([, files]) => files.length);
  if (matches.length) return { value: matches.map(([heading, files]) => `${heading}: ${names(files, 3)}`).join("; "), reason: "the section headings name these uploaded files" };
  const inputs = inputFiles(ctx).map((file) => file.name);
  return inputs.length ? { value: "", reason: `the uploaded input documents: ${names(inputs)}` } : null;
}

function fromLayout(ctx: Context, what: string): Proposal {
  const file = layoutFile(ctx);
  return file ? { value: "", reason: `${what} ${file}` } : null;
}

const PROPOSE: Partial<Record<IntakeItemId, (ctx: Context) => Proposal>> = {
  document_type: proposeDocumentType,
  template: proposeTemplate,
  output_example: proposeOutputExample,
  purpose: (ctx) => (filled(ctx.skill.document_type) ? { value: "", reason: `the document type, ${clip(ctx.skill.document_type, 60)}` } : fromLayout(ctx, "the title of")),
  outline: proposeOutline,
  section_rules: (ctx) => fromLayout(ctx, "the guidance under each heading of"),
  section_sources: proposeSources,
  author_inputs: (ctx) => (ctx.hints.heldPrompts?.length ? { value: names(ctx.hints.heldPrompts), reason: "the prompts you described in the chat" } : null),
  guardrails: () => ({ value: "", reason: "the standard governance rules: never invent a value, leave a visible placeholder where one is missing" }),
  name: (ctx) => (filled(ctx.skill.document_type) ? { value: clip(ctx.skill.document_type, 60), reason: "the document type" } : null),
};

// --- the ledger ---------------------------------------------------------------------------------------------------

type Decided = { decision: IntakeDecisionKind; by: string; at: string };

// The latest decision per item that this build knows and that the item allows. Append-only: later entries win.
export function latestDecisions(ledger: readonly IntakeDecision[]): Partial<Record<IntakeItemId, Decided>> {
  const out: Partial<Record<IntakeItemId, Decided>> = {};
  for (const entry of ledger) {
    const item = entry.item as IntakeItemId;
    if (!DEFS.some((def) => def.id === item)) continue;
    if (!allowedDecisions(item).includes(entry.decision as IntakeDecisionKind)) continue;
    out[item] = { decision: entry.decision as IntakeDecisionKind, by: entry.by, at: entry.at };
  }
  return out;
}

// --- one item -----------------------------------------------------------------------------------------------------

interface Settled {
  status: IntakeStatus;
  value_summary: string;
  source: IntakeSource | null;
  evidence_ref: string;
}

const DECIDED_SUMMARY: Record<IntakeDecisionKind, string> = {
  confirmed: "Confirmed by the colleague",
  declined: "The colleague chose to leave this out",
  no_template: "This document type has no template",
  not_applicable: "Does not apply to this skill",
};

function settledByDecision(def: ItemDef, decided: Decided | undefined, finding: Finding): Settled | null {
  if (!decided) return null;
  // "Not applicable" never overrides an open problem on an item that holds submission (a conditional section still
  // undecided), so the decision cannot be used to pass the gate.
  if (decided.decision === "not_applicable" && def.required === "for_submit" && finding.open) return null;
  const evidence = `ledger:${def.id}@${decided.at}`;
  const summary = DECIDED_SUMMARY[decided.decision];
  if (decided.decision === "no_template") return { status: "satisfied", value_summary: summary, source: "decision", evidence_ref: evidence };
  if (decided.decision === "declined") return { status: "declined", value_summary: summary, source: "decision", evidence_ref: evidence };
  if (decided.decision === "not_applicable") return { status: "not_applicable", value_summary: summary, source: "decision", evidence_ref: evidence };
  // "confirmed" with no value settles only the guardrails, by accepting the standard governance rules.
  if (def.id === "guardrails") return { status: "satisfied", value_summary: "The standard governance rules, accepted by the colleague", source: "default", evidence_ref: evidence };
  return null;
}

function settle(def: ItemDef, finding: Finding, decided: Decided | undefined, proposal: Proposal): Settled {
  if (finding.notApplicable) return { status: "not_applicable", value_summary: "Does not apply to this skill", source: null, evidence_ref: "" };
  if (finding.value) return { status: "satisfied", value_summary: finding.value, source: finding.source ?? "record", evidence_ref: finding.evidence ?? "" };
  const byDecision = settledByDecision(def, decided, finding);
  if (byDecision) return byDecision;
  const status: IntakeStatus = proposal?.value ? "proposed" : "unsatisfied";
  return { status, value_summary: finding.open ?? "", source: null, evidence_ref: "" };
}

const PROPOSED_QUESTION: Partial<Record<IntakeItemId, (value: string) => string>> = {
  document_type: (value) => `Is this skill for writing ${value}?`,
  template: (value) => `Is ${value} the template for this document? If this document type has no template, tell me so.`,
  outline: (value) => `Do the sections map to the template like this? ${value}. Accept the mapping, or tell me the sections or headings left unmapped are intentional.`,
  output_example: (value) => `Is ${value} an example of the finished document? If you have none, tell me so.`,
  section_sources: (value) => `Shall each section draw on these uploads? ${value}`,
  author_inputs: (value) => `Shall the skill ask the author for these before drafting? ${value}`,
  name: (value) => `Shall we call this skill ${value}?`,
};

function questionFor(def: ItemDef, status: IntakeStatus, proposal: Proposal): string {
  const ask = status === "proposed" && proposal ? PROPOSED_QUESTION[def.id] : undefined;
  return ask ? ask(proposal!.value) : def.question;
}

function itemOf(def: ItemDef, ctx: Context, decided: Decided | undefined, asked: AskedCount | undefined): IntakeItem {
  const finding = FIND[def.id](ctx);
  const open = !finding.value && !finding.notApplicable;
  const proposal = open ? (PROPOSE[def.id]?.(ctx) ?? null) : null;
  const settled = settle(def, finding, decided, proposal);
  const live = settled.status === "unsatisfied" || settled.status === "proposed";
  return {
    id: def.id,
    label: def.label,
    question: questionFor(def, settled.status, proposal),
    why_it_matters: def.why,
    required: def.required,
    ...settled,
    asked: { count: asked?.count ?? 0, last_turn: asked?.last_turn ?? null },
    proposable: live && proposal !== null,
    proposal: live ? proposal : null,
    decision: decided ?? null,
  };
}

// --- the state ----------------------------------------------------------------------------------------------------

export const isOpen = (item: Pick<IntakeItem, "status">): boolean => item.status === "unsatisfied" || item.status === "proposed";

// The intake state of a skill: every item, in the order the Builder asks, with what settles it.
export function computeIntake(skill: SkillRecord, files: readonly SkillFile[], ledger: readonly IntakeDecision[], askedCounts: AskedCounts = {}, hints: IntakeHints = {}): IntakeState {
  const decided = latestDecisions(ledger);
  const ctx = contextOf(skill, [...files], hints, decided.template?.decision === "no_template");
  const items = DEFS.map((def) => itemOf(def, ctx, decided[def.id], askedCounts[def.id]));
  const state: IntakeState = { items, next: null, open_for_submit: items.filter((item) => item.required === "for_submit" && isOpen(item)).map((item) => item.id) };
  state.next = nextAsk(state)?.id ?? null;
  return state;
}

// The single item to ask about next: the first open one in order, never a satisfied, declined or not-applicable
// one, and never one already asked MAX_ASKS times.
export function nextAsk(state: Pick<IntakeState, "items">): IntakeItem | undefined {
  return state.items.find((item) => isOpen(item) && item.asked.count < MAX_ASKS);
}

// How often the Builder asked each item, from the assistant messages: the `asks` a structured turn records, or,
// on a message without them, the item's question appearing in its text. `last_turn` counts assistant messages from 1.
export function askedCountsFrom(messages: readonly { role?: string; kind?: string; text?: string; asks?: unknown }[]): AskedCounts {
  const counts: AskedCounts = {};
  let turn = 0;
  for (const message of messages) {
    // A test run's line is no Builder turn: it neither asks nor moves last_turn.
    if (message.role !== "assistant" || isRunLine(message)) continue;
    turn += 1;
    for (const id of askedIn(message)) counts[id] = { count: (counts[id]?.count ?? 0) + 1, last_turn: turn };
  }
  return counts;
}

function askedIn(message: { text?: string; asks?: unknown }): IntakeItemId[] {
  if (Array.isArray(message.asks)) return DEFS.filter((def) => (message.asks as unknown[]).includes(def.id)).map((def) => def.id);
  const text = (message.text ?? "").toLowerCase();
  return DEFS.filter((def) => text.includes(def.question.toLowerCase().slice(0, 48))).map((def) => def.id);
}

// --- the prompt block ---------------------------------------------------------------------------------------------

const line = (item: IntakeItem, detail: string): string => `- ${item.id} (${item.label}): ${detail}`;

function group(title: string, items: IntakeItem[], detail: (item: IntakeItem) => string): string[] {
  return [title, ...(items.length ? items.map((item) => line(item, detail(item))) : ["(none)"])];
}

// The block a Builder prompt carries: what to confirm, what to propose, what is still open, the one question to ask
// next, and what must not be asked about again.
export function promptBlock(state: Pick<IntakeState, "items">): string {
  const confirm = state.items.filter((item) => item.status === "proposed");
  const propose = state.items.filter((item) => item.status === "unsatisfied" && item.proposable);
  const open = state.items.filter((item) => item.status === "unsatisfied" && !item.proposable);
  const settled = state.items.filter((item) => !isOpen(item));
  const next = nextAsk(state);
  return [
    "Intake state (authoritative, derived from the skill and the colleague's decisions):",
    ...group("Items to confirm (a proposal is ready; ask the colleague to confirm it):", confirm, (item) => `"${plainText(item.proposal?.value ?? "")}" because ${plainText(item.proposal?.reason ?? "", 240)}`),
    ...group("Items you can propose from the evidence (offer a draft with its reason):", propose, (item) => `from ${plainText(item.proposal?.reason ?? "", 240)}`),
    ...group("Items still open:", open, (item) => `${item.required}; ${item.why_it_matters}`),
    "Next question, if you ask one:",
    next ? line(next, next.question) : "(none)",
    ...group("Do not ask about these:", settled, (item) => `${item.status}; ${item.value_summary}`),
  ].join("\n");
}
