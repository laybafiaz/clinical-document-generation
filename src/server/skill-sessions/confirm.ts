// The confirmation rule (agent conduct design 3.3): a Builder turn never changes an authoritative field on its own.
// The document type once set, the name once set, the purpose (description) once set, the template binding, removing a section, a section's kind or
// condition, and restrict_sources change only when the colleague's message asks for it in so many words, or after
// the colleague says yes to the change held on the reply (TurnPendingConfirmation).
//
// The prompts a turn proposes for the skill's author (input_declarations, structuring_questions) are held the same
// way, always, and applied only on the colleague's yes. So is a file's role the turn read from the chat (file_roles),
// unless the colleague's message names the file and the role; a role the colleague chose themselves (the file's role
// selector, an upload with a role, or the file named in the chat) is never changed by a turn.
//
// Also here: the colleague's own decisions a turn reports (intake_delta "declined" or "not_applicable"), recorded in
// the intake ledger through the same check the intake route makes.
import type { IntakeItemId, SkillFile, SkillMessage, SkillRecord, SkillSection, TurnPendingConfirmation, TurnSuggestion } from "../../shared/api/skills";
import { allowedDecisions, isOpen, isUntitled, lastBuilderReply, notTemplateNote, SPREADSHEET_NAME } from "../../lib/intake";

export { notTemplateNote };
import { askedItem, intakeOf, refusesInWords } from "../skills/intake";
import { MAX_INTAKE_DECISIONS } from "../skills/service";
import { DECLARATION_LIMITS } from "../../lib/sectionKinds";
import { creatorFiles, sectionAnchor } from "../skills/workspace";
import { ABOUT_PURPOSE, asksToRemove, cleanDocumentType, DOCUMENT_TYPE_CHANGE, keysOf, mentionsSection, NAME_CHANGE, nameKey } from "./guards";
import type { ConfirmationAsk, ConfirmationEntry, InputDeclarationEntry, IntakeDeltaEntry, TurnCode } from "./turn";

// A held change before it is given an id and a status on the reply (the fields of TurnPendingConfirmation).
export interface HeldChange {
  field: string;
  section: string;
  from: string;
  to: string;
  reason: string;
  metadata?: Record<string, unknown>;
  // An input_section only: the section a new one goes after (InputDeclarationEntry.after).
  after?: string;
}

// The part of a turn the rule edits: a held change is taken out of the turn so applyTurn never sees it.
export interface HoldableTurn {
  name: string;
  description: string;
  document_type?: string;
  removed?: string[];
  sections: Array<{ name: string; content: string; metadata?: Record<string, unknown> }>;
  // The prompts the Builder proposes the skill puts to its author (turn.ts): held for the colleague's yes.
  input_declarations?: InputDeclarationEntry[];
  structuring_questions?: string[];
  // What the Builder read each attached file to be: held for the colleague's yes unless their message says so.
  file_roles?: Array<{ file: string; role: string }>;
}

const sameKey = (text: string): string => text.replace(/\s+/g, " ").trim().toLowerCase();
const sameText = (a: string, b: string): boolean => sameKey(a) === sameKey(b);

const savedSections = (skill: SkillRecord): SkillSection[] =>
  skill.sections.filter((item) => String(item.name ?? "").trim() || String(item.content ?? "").trim() || Object.keys(item.metadata ?? {}).length);

function holdDocumentType(skill: SkillRecord, turn: HoldableTurn, userText: string): HeldChange[] {
  const proposed = cleanDocumentType(turn.document_type);
  const current = skill.document_type.trim();
  if (!proposed || !current || sameText(proposed, current) || DOCUMENT_TYPE_CHANGE.test(userText)) return [];
  turn.document_type = "";
  return [{ field: "document_type", section: "", from: current, to: proposed, reason: "The skill already has a document type, and your message did not ask to change it." }];
}

function holdName(skill: SkillRecord, turn: HoldableTurn, userText: string): HeldChange[] {
  const proposed = turn.name.trim();
  const current = skill.name.trim();
  if (!proposed || isUntitled(proposed) || isUntitled(current) || sameText(proposed, current) || NAME_CHANGE.test(userText)) return [];
  turn.name = "";
  return [{ field: "name", section: "", from: current, to: proposed, reason: "The skill already has a name, and your message did not ask to change it." }];
}

function holdDescription(skill: SkillRecord, turn: HoldableTurn, userText: string): HeldChange[] {
  const proposed = turn.description.trim();
  const current = skill.description.trim();
  if (!proposed || !current || sameText(proposed, current) || ABOUT_PURPOSE.test(userText)) return [];
  turn.description = "";
  return [{ field: "description", section: "", from: current, to: proposed, reason: "The skill already has a purpose, and your message did not ask to change it." }];
}

// A section the turn lists in `removed` stays unless the message asks to delete that very section, in a clause that
// is not negated.
function holdRemovals(skill: SkillRecord, turn: HoldableTurn, userText: string): HeldChange[] {
  const saved = savedSections(skill);
  const keys = keysOf(saved);
  const held: HeldChange[] = [];
  const kept: string[] = [];
  for (const name of turn.removed ?? []) {
    const slot = keys.indexOf(nameKey(name));
    if (slot === -1 || asksToRemove(userText, saved[slot].name, slot + 1)) {
      kept.push(name);
      continue;
    }
    held.push({ field: "remove_section", section: saved[slot].name, from: saved[slot].name, to: "", reason: "Your message did not ask to delete this section." });
  }
  if (held.length) turn.removed = kept;
  return held;
}

const kindLabel = (metadata: Record<string, unknown> | null | undefined): string => String(metadata?.kind ?? "") || "evidence";

function conditionLabel(metadata: Record<string, unknown> | null | undefined): string {
  const when = metadata?.applies_when as { field?: unknown; one_of?: unknown } | undefined;
  if (!when || typeof when !== "object") return "always";
  const values = Array.isArray(when.one_of) ? when.one_of.map(String).join(", ") : "";
  return `when ${String(when.field ?? "")} is ${values}`;
}

// What a section's new settings change of its kind or condition, if anything.
function settingsChange(old: Record<string, unknown>, incoming: Record<string, unknown>): Pick<HeldChange, "field" | "from" | "to"> | null {
  if (kindLabel(incoming) !== kindLabel(old)) return { field: "section_kind", from: kindLabel(old), to: kindLabel(incoming) };
  if (JSON.stringify(incoming.applies_when ?? null) === JSON.stringify(old.applies_when ?? null)) return null;
  return { field: "section_applies_when", from: conditionLabel(old), to: conditionLabel(incoming) };
}

// A change to a saved section's kind or condition the message is not about: the section's new settings are held,
// and the rest of the turn's change to that section (its text) goes on to the section guards.
function holdSectionSettings(skill: SkillRecord, turn: HoldableTurn, userText: string): HeldChange[] {
  const saved = savedSections(skill);
  const keys = keysOf(saved);
  const held: HeldChange[] = [];
  for (const item of turn.sections) {
    const slot = keys.indexOf(nameKey(item.name));
    if (!item.metadata || slot === -1) continue;
    const change = settingsChange(saved[slot].metadata ?? {}, item.metadata);
    if (!change || mentionsSection(userText, saved[slot].name, slot + 1)) continue;
    held.push({ ...change, section: saved[slot].name, reason: "Your message did not ask to change how this section is filled or when it applies.", metadata: item.metadata });
    delete item.metadata;
  }
  return held;
}

// --- the prompts a turn proposes ----------------------------------------------------------------------------------
// An input declaration or a structuring question is the Builder's proposal, never applied by the turn that makes it:
// it is held on the reply for the colleague's yes, like a change they did not ask for, but it is not drift, so it
// logs no unconfirmed_change. Accepted, a declaration makes its section an input section (a new one when the skill
// has no section of that name) and a structuring question joins the skill's.

// The held changes that are proposals of the turn's prompts, including a condition that waits on a new input section.
const proposals = new WeakSet<HeldChange>();
export const PROMPT_FIELDS: ReadonlySet<string> = new Set(["input_section", "structuring_question"]);
const isProposal = (change: HeldChange): boolean => proposals.has(change) || PROMPT_FIELDS.has(change.field);

const snakeKey = (text: string): string => text.trim().toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
const sectionLabel = (key: string): string => {
  const words = key.replace(/[_-]+/g, " ").trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
};
const clipTo = (text: string, limit: number): string => (text.length <= limit ? text : text.slice(0, limit).trim());

// The settings a declaration gives its section: an input section under its key, with the question and condition.
function declaredSettings(key: string, question: string, when: InputDeclarationEntry["applies_when"]): Record<string, unknown> {
  return { kind: "input", input_key: key, ...(question ? { question } : {}), ...(when ? { applies_when: when } : {}) };
}

const SETTING_KEYS = ["kind", "input_key", "question", "applies_when"] as const;
const sameSettings = (current: Record<string, unknown> | null | undefined, next: Record<string, unknown>): boolean =>
  SETTING_KEYS.every((key) => JSON.stringify(current?.[key] ?? null) === JSON.stringify(next[key] ?? null));

// One declaration as a held change, or null when the section already holds those settings. A declaration with
// neither a section nor a key is a question for the author as a whole: a structuring question.
function declarationChange(saved: readonly SkillSection[], declaration: InputDeclarationEntry): HeldChange | string | null {
  const question = clipTo(declaration.question.trim(), DECLARATION_LIMITS.heading);
  const key = clipTo(declaration.input_key.trim() || snakeKey(declaration.section), DECLARATION_LIMITS.id);
  if (!key) return question || null;
  const name = clipTo(declaration.section.trim(), DECLARATION_LIMITS.heading) || sectionLabel(key);
  const current = saved[keysOf(saved).indexOf(nameKey(name))];
  const metadata = declaredSettings(key, question, declaration.applies_when);
  if (current && sameSettings(current.metadata, metadata)) return null;
  const reason = question ? `So the skill asks its author: ${question}` : "You described this as something the author supplies.";
  if (current) return { field: "input_section", section: String(current.name ?? ""), from: kindLabel(current.metadata), to: key, reason, metadata };
  const after = clipTo(declaration.after?.trim() ?? "", DECLARATION_LIMITS.heading);
  return { field: "input_section", section: name, from: "", to: key, reason, metadata, ...(after ? { after } : {}) };
}

// The structuring questions the skill does not already ask, each once.
function structuringChanges(skill: SkillRecord, questions: readonly string[]): HeldChange[] {
  const known = new Set(skill.structuring_questions.map((question) => sameKey(question)));
  const held: HeldChange[] = [];
  for (const raw of questions) {
    const question = raw.trim();
    if (!question || known.has(sameKey(question))) continue;
    known.add(sameKey(question));
    held.push({ field: "structuring_question", section: "", from: "", to: question, reason: "You described this as a question the author answers before drafting." });
  }
  return held;
}

// A condition the turn sets on a section that names a new input section the turn declares (by its id or its key) is
// held with the declaration and applied after it: until the input section exists, the condition names nothing.
function holdWaitingConditions(skill: SkillRecord, turn: HoldableTurn, declared: readonly HeldChange[]): HeldChange[] {
  const fresh = new Map<string, HeldChange>();
  for (const change of declared) {
    if (change.from) continue;
    fresh.set(sectionAnchor(0, change.section), change);
    fresh.set(change.to, change);
  }
  const saved = savedSections(skill);
  const held: HeldChange[] = [];
  for (const item of turn.sections) {
    const when = item.metadata?.applies_when as { field?: unknown } | undefined;
    const governing = typeof when?.field === "string" ? fresh.get(when.field.trim()) : undefined;
    if (!item.metadata || !when || !governing) continue;
    const metadata = { ...item.metadata, applies_when: { ...when, field: sectionAnchor(0, governing.section) } };
    const current = saved[keysOf(saved).indexOf(nameKey(item.name))];
    const reason = `It depends on the input section "${governing.section}", which is added only when you say yes.`;
    held.push({ field: "section_applies_when", section: current ? String(current.name ?? "") : item.name.trim(), from: conditionLabel(current?.metadata), to: conditionLabel(metadata), reason, metadata });
    delete item.metadata;
  }
  return held;
}

// The turn's input declarations and structuring questions as held proposals, with the conditions that wait on them.
// A declared section the turn also lists keeps its text change, but not settings of its own: the declaration holds them.
function holdPrompts(skill: SkillRecord, turn: HoldableTurn): HeldChange[] {
  const saved = savedSections(skill);
  const declared: HeldChange[] = [];
  const questions = [...(turn.structuring_questions ?? [])];
  for (const declaration of turn.input_declarations ?? []) {
    const change = declarationChange(saved, declaration);
    if (typeof change === "string") questions.push(change);
    else if (change && !declared.some((other) => other.to === change.to && nameKey(other.section) === nameKey(change.section))) declared.push(change);
  }
  const names = new Set(declared.map((change) => nameKey(change.section)));
  for (const item of turn.sections) if (names.has(nameKey(item.name))) delete item.metadata;
  const held = [...declared, ...holdWaitingConditions(skill, turn, declared), ...structuringChanges(skill, questions)];
  for (const change of held) proposals.add(change);
  return held;
}

// --- the files' roles a turn reads from the chat ------------------------------------------------------------------

export const ROLE_KIND: Record<string, string> = { output: "training", input: "reference", template: "template" };
const KIND_ROLE: Record<string, string> = { training: "output", reference: "input", template: "template" };
const ROLE_LABEL: Record<string, string> = { output: "the output file", input: "an input", template: "the template" };
// What the colleague's message must say for a role the turn reads to be theirs: the role in so many words.
const ROLE_WORDS: Record<string, RegExp> = {
  output: /\boutput|\bfinished\b|\bground truth\b/i,
  input: /\binputs?\b|\bsources?\b|\breferences?\b/i,
  template: /\btemplates?\b/i,
};

const looseName = (name: string): string => name.toLowerCase().replace(/\.[a-z0-9]+$/, "").replace(/[^a-z0-9]+/g, " ").trim();
const roleOf = (file: SkillFile): string => KIND_ROLE[file.kind] ?? file.kind;
const chosenRole = (file: SkillFile): boolean => Boolean((file as { kind_chosen?: boolean }).kind_chosen);

// The attached file a turn names: by exact name, or by the name without its extension, case and punctuation.
export function roleFile(skill: SkillRecord, name: string): SkillFile | undefined {
  const files = creatorFiles(skill).filter((item) => item.name);
  const wanted = name.trim().toLowerCase();
  return files.find((item) => item.name.toLowerCase() === wanted) ?? files.find((item) => looseName(item.name) === looseName(name));
}

// The role a file has now (output, input or template), by its name; undefined when the skill has no such file.
export function roleNow(skill: SkillRecord, name: string): string | undefined {
  const file = roleFile(skill, name);
  return file ? roleOf(file) : undefined;
}

// Where the message names the file: its name's words in order as whole words, with or without its extension.
function fileMention(lowered: string, file: string): [number, number] | null {
  const words = looseName(file).split(" ").filter(Boolean);
  if (!words.length) return null;
  // The words are letters and digits only (looseName), so they go into the pattern as they are.
  const found = new RegExp(String.raw`(?<![a-z0-9])${words.join("[^a-z0-9]+")}(?:\.[a-z0-9]{1,5})?(?![a-z0-9])`).exec(lowered);
  return found ? [found.index, found.index + found[0].length] : null;
}

// A clause ends at sentence punctuation, a comma, or "and" / "but".
const CLAUSE_END = /[.;:!?,]|\b(?:and|but)\b/;
const NEGATION = /\b(?:not|never|no)\b|n't\b/;

// The role the clause naming the file gives it: the first role word after the name, else one before it, as
// skill-sessions/sources.ts nearestRole reads the colleague's words. Null when the clause has none, or negates it
// ("Visit notes.md is not the output").
function clauseRole(lowered: string, start: number, end: number): string | null {
  const after = lowered.slice(end).split(CLAUSE_END)[0];
  const before = lowered.slice(0, start).split(CLAUSE_END).pop() ?? "";
  for (const side of [after, before]) {
    let best: [number, string] | null = null;
    for (const [role, pattern] of Object.entries(ROLE_WORDS)) {
      const found = pattern.exec(side);
      if (found && (!best || found.index < best[0])) best = [found.index, role];
    }
    if (best) return NEGATION.test(side) ? null : best[1];
  }
  return null;
}

// Whether another attached file is named in the same sentence with no role word between the two ("Visit report.md and
// Visit notes.md are the output and the template"): the roles are listed together, and which goes with which is not
// said, so none is taken at once.
function listedWithAnother(lowered: string, span: [number, number], others: readonly string[]): boolean {
  return others.some((other) => {
    const at = fileMention(lowered, other);
    if (!at || at[0] === span[0]) return false;
    const between = at[0] > span[1] ? lowered.slice(span[1], at[0]) : lowered.slice(at[1], span[0]);
    return !/[.;!?]/.test(between) && !Object.values(ROLE_WORDS).some((pattern) => pattern.test(between));
  });
}

// Whether the message names this file with this role, in the clause that names the file, and names no other attached
// file alongside it.
function namesFileRole(userText: string, file: string, role: string, others: readonly string[]): boolean {
  const lowered = userText.toLowerCase();
  const span = fileMention(lowered, file);
  return span !== null && !listedWithAnother(lowered, span, others) && clauseRole(lowered, span[0], span[1]) === role;
}

// The roles the turn reads: one per file. A file whose role the colleague chose keeps it; a role their message names
// with the file stays on the turn (applyTurn sets it); any other is held for their yes.
function holdFileRoles(skill: SkillRecord, turn: HoldableTurn, userText: string): HeldChange[] {
  const held: HeldChange[] = [];
  const kept: Array<{ file: string; role: string }> = [];
  const seen = new Set<string>();
  const names = creatorFiles(skill).map((item) => item.name).filter(Boolean);
  for (const entry of turn.file_roles ?? []) {
    const file = roleFile(skill, entry.file);
    const kind = ROLE_KIND[entry.role];
    if (!file || !kind || seen.has(file.name) || file.kind === kind || chosenRole(file)) continue;
    if (kind === "template" && SPREADSHEET_NAME.test(file.name)) continue; // never held; the reply says why (workbookTemplateNotes)
    seen.add(file.name);
    if (namesFileRole(userText, file.name, entry.role, names.filter((name) => name !== file.name))) kept.push(entry);
    else held.push({ field: "file_role", section: file.name, from: roleOf(file), to: entry.role, reason: "Your message did not say what this file is." });
  }
  if (turn.file_roles) turn.file_roles = kept;
  for (const change of held) proposals.add(change);
  return held;
}

// An accepted role, set as the colleague's own choice; not when the file is gone or its role changed since it was held
// (the colleague chose it themselves meanwhile).
function setFileRole(skill: SkillRecord, change: TurnPendingConfirmation): string[] {
  const file = roleFile(skill, change.section);
  if (!file) return [`I could not find ${change.section}, so its role is unchanged.`];
  if (ROLE_KIND[change.to] === "template" && SPREADSHEET_NAME.test(file.name)) return [notTemplateNote(file.name)];
  if (roleOf(file) !== change.from) return [`${file.name} is already marked ${ROLE_LABEL[roleOf(file)] ?? roleOf(file)}, so I kept that.`];
  Object.assign(file, { kind: ROLE_KIND[change.to], kind_chosen: true });
  return [];
}

// Takes every authoritative change the colleague's message did not ask for out of the turn, and returns them to be
// held on the reply, after the prompts the turn proposes. For a live model turn only; an empty message (an accept
// sent with no text) asks for nothing, so every such change is held.
export function holdChanges(skill: SkillRecord, turn: HoldableTurn, userText: string): HeldChange[] {
  return [
    ...holdPrompts(skill, turn),
    ...holdFileRoles(skill, turn, userText),
    ...holdDocumentType(skill, turn, userText),
    ...holdName(skill, turn, userText),
    ...holdDescription(skill, turn, userText),
    ...holdRemovals(skill, turn, userText),
    ...holdSectionSettings(skill, turn, userText),
  ];
}

// --- the changes a turn asks to have confirmed --------------------------------------------------------------------

type ChangeReader = (skill: SkillRecord, to: string, entry: ConfirmationEntry) => Omit<HeldChange, "reason"> | null;

function documentTypeChange(skill: SkillRecord, to: string): Omit<HeldChange, "reason"> | null {
  const value = cleanDocumentType(to);
  if (!value || sameText(value, skill.document_type)) return null;
  return { field: "document_type", section: "", from: skill.document_type.trim(), to: value };
}

function nameChange(skill: SkillRecord, to: string): Omit<HeldChange, "reason"> | null {
  if (!to || isUntitled(to) || sameText(to, skill.name)) return null;
  return { field: "name", section: "", from: skill.name.trim(), to };
}

// DECIDED: a spreadsheet is never the template (lib/intake.ts SPREADSHEET_NAME): a document is rendered into a Word
// template, and a workbook is data a run reads. No card is held for one; the reply says why (pendingChanges notes,
// lib/intake.ts notTemplateNote).

// The notes for a turn whose file roles make a spreadsheet the template: none of them is set or held.
export function workbookTemplateNotes(skill: SkillRecord, roles: readonly { file: string; role: string }[]): string[] {
  const names = roles
    .filter((entry) => ROLE_KIND[entry.role] === "template")
    .map((entry) => roleFile(skill, entry.file)?.name ?? "")
    .filter((name) => name && SPREADSHEET_NAME.test(name));
  return [...new Set(names)].map(notTemplateNote);
}

function templateChange(skill: SkillRecord, to: string): Omit<HeldChange, "reason"> | null {
  const files = creatorFiles(skill);
  const file = files.find((item) => sameText(item.name, to));
  if (!file || file.kind === "template" || SPREADSHEET_NAME.test(file.name)) return null;
  return { field: "template", section: "", from: files.find((item) => item.kind === "template")?.name ?? "", to: file.name };
}

function restrictChange(skill: SkillRecord, to: string): Omit<HeldChange, "reason"> | null {
  const current = Boolean(skill.restrict_sources);
  if ((to !== "true" && to !== "false") || (to === "true") === current) return null;
  return { field: "restrict_sources", section: "", from: String(current), to };
}

function removalChange(skill: SkillRecord, _to: string, entry: ConfirmationEntry): Omit<HeldChange, "reason"> | null {
  const saved = savedSections(skill);
  const section = saved[keysOf(saved).indexOf(nameKey(entry.from))];
  return section ? { field: "remove_section", section: section.name, from: section.name, to: "" } : null;
}

const CHANGE_READERS: Record<ConfirmationEntry["field"], ChangeReader> = {
  document_type: documentTypeChange,
  name: nameChange,
  template: templateChange,
  restrict_sources: restrictChange,
  remove_section: removalChange,
};

// A change the turn asks to have confirmed, when it is a real change to the skill: the field holds something else
// now, and the file or section it names exists.
function modelChange(skill: SkillRecord, entry: ConfirmationEntry): HeldChange | null {
  const change = CHANGE_READERS[entry.field](skill, entry.to.trim(), entry);
  return change ? { ...change, reason: entry.reason.trim() } : null;
}

// One entry per field, section and proposed value: two different values for one field are two entries, each with
// its own reason.
const changeKey = (change: Pick<HeldChange, "field" | "section" | "to">): string =>
  `${change.field}|${nameKey(change.section)}|${change.to.replace(/\s+/g, " ").trim().toLowerCase()}`;

const TEXT_FIELDS = new Set(["document_type", "name", "description"]);

// A held change the skill already holds (the turn set it meanwhile, as asked; a question it already asks; a
// section that already has those settings): nothing to confirm.
function alreadyHeld(skill: SkillRecord, change: HeldChange): boolean {
  if (change.field === "structuring_question") return skill.structuring_questions.some((question) => sameText(question, change.to));
  if (change.field === "file_role") return roleFile(skill, change.section)?.kind === ROLE_KIND[change.to];
  if (change.field === "input_section") {
    const saved = savedSections(skill);
    const current = saved[keysOf(saved).indexOf(nameKey(change.section))];
    return Boolean(current) && sameSettings(current.metadata, change.metadata ?? {});
  }
  return TEXT_FIELDS.has(change.field) && sameText(String(skill[change.field as "document_type" | "name" | "description"] ?? ""), change.to);
}

// The changes held on this reply: the ones the service held from the turn, and the ones the turn asked to have
// confirmed that are real changes to the skill (bad_confirmation otherwise). One entry per field, section and value;
// the turn's own reason wins when it gave one for the same value. A proposal of the turn's prompts is no drift.
// The spreadsheet a confirmation asks to make the template, by its name among the creator's files; "" for any other.
function spreadsheetTemplate(skill: SkillRecord, entry: ConfirmationEntry): string {
  if (entry.field !== "template") return "";
  const named = creatorFiles(skill).find((item) => sameText(item.name, entry.to.trim()));
  return named && SPREADSHEET_NAME.test(named.name) ? named.name : "";
}

// `notes` are sentences for the reply about what the turn asked and could not be held: a spreadsheet as the template.
export function pendingChanges(
  skill: SkillRecord,
  held: HeldChange[],
  asked: ConfirmationEntry[],
): { pending: TurnPendingConfirmation[]; codes: TurnCode[]; notes: string[] } {
  const live = held.filter((change) => !alreadyHeld(skill, change));
  const codes: TurnCode[] = live.filter((change) => !isProposal(change)).map(() => "unconfirmed_change");
  const notes: string[] = [];
  const byKey = new Map(live.map((change) => [changeKey(change), change]));
  for (const entry of asked) {
    const workbook = spreadsheetTemplate(skill, entry);
    if (workbook) {
      codes.push("bad_confirmation");
      if (!notes.includes(notTemplateNote(workbook))) notes.push(notTemplateNote(workbook));
      continue;
    }
    const change = modelChange(skill, entry);
    if (!change) {
      codes.push("bad_confirmation");
      continue;
    }
    const existing = byKey.get(changeKey(change));
    byKey.set(changeKey(change), existing ? { ...existing, reason: change.reason || existing.reason } : change);
  }
  const pending = [...byKey.values()].map((change, index) => ({ ...change, id: `pc-${index + 1}`, status: "open" }));
  return { pending, codes, notes };
}

// --- the question that asks for them ------------------------------------------------------------------------------

const CHANGE_ITEM: Partial<Record<string, IntakeItemId>> = {
  document_type: "document_type",
  name: "name",
  description: "purpose",
  template: "template",
  template_outline: "outline",
  template_rules: "section_rules",
  build_from_examples: "outline",
  input_section: "author_inputs",
  structuring_question: "author_inputs",
};

const shortText = (text: string): string => (text.length <= 120 ? text : `${text.slice(0, 117)}...`);

function changePhrase(change: HeldChange): string {
  switch (change.field) {
    case "document_type":
      return change.from ? `change the document type from "${change.from}" to "${change.to}"` : `set the document type to "${change.to}"`;
    case "name":
      return `rename the skill from "${change.from}" to "${change.to}"`;
    case "description":
      return `change the purpose to "${shortText(change.to)}"`;
    case "template":
      return `use ${change.to} as the template`;
    case "restrict_sources":
      return change.to === "true" ? "draw only on the input documents" : "let the skill draw on every attached document";
    case "remove_section":
      return `remove the section "${change.section}"`;
    case "section_kind":
      return `change how the section "${change.section}" is filled, from ${change.from} to ${change.to}`;
    case "input_section":
      return inputPhrase(change);
    case "structuring_question":
      return `ask the author "${shortText(change.to)}" before drafting`;
    case "file_role":
      return `mark ${change.section} as ${ROLE_LABEL[change.to] ?? change.to}`;
    default:
      return `change when the section "${change.section}" applies, from ${change.from} to ${change.to}`;
  }
}

// "add an input section "Study phase" that asks the author "Which phase?"", or, for a saved section, "make ... an input".
function inputPhrase(change: HeldChange): string {
  const question = String(change.metadata?.question ?? "").trim();
  const asks = question ? ` that asks the author "${shortText(question)}"` : ` for the author's ${change.to}`;
  const when = change.metadata?.applies_when ? `, asked only ${conditionLabel(change.metadata)}` : "";
  return change.from ? `make the section "${change.section}" an input${asks}${when}` : `add an input section "${change.section}"${asks}${when}`;
}

function suggestionPhrase(suggestion: TurnSuggestion): string {
  if (suggestion.action === "template_outline") return `use the template's ${suggestion.outline.length} sections as the outline`;
  // A build's proposal is asked by its first sentence; the file roles it also sets are asked as their own holds.
  const text = suggestion.action === "build_from_examples" ? suggestion.proposal.split(/\.\s/)[0] : suggestion.proposal;
  const proposal = text.trim().replace(/\.$/, "");
  return proposal.charAt(0).toLowerCase() + proposal.slice(1);
}

const CHOICE_LABEL: Record<string, string> = { document_type: "document type", name: "name", description: "purpose", template: "template" };

// Holds that disagree: two or more open values for the same field and section. Structuring questions never do: each
// is a question of its own.
function conflicting(pending: readonly TurnPendingConfirmation[]): Set<string> {
  const groups = new Map<string, TurnPendingConfirmation[]>();
  for (const change of pending) {
    if (change.field === "structuring_question") continue;
    const key = `${change.field}|${nameKey(change.section)}`;
    groups.set(key, [...(groups.get(key) ?? []), change]);
  }
  return new Set([...groups.values()].filter((group) => group.length > 1).flat().map((change) => change.id));
}

// "Which document type: "A" or "B"?" for each field the conflicting holds disagree on.
function choiceQuestions(choices: readonly TurnPendingConfirmation[]): string[] {
  const byField = new Map<string, TurnPendingConfirmation[]>();
  for (const change of choices) byField.set(`${change.field}|${change.section}`, [...(byField.get(`${change.field}|${change.section}`) ?? []), change]);
  return [...byField.values()].map((group) => {
    const label = CHOICE_LABEL[group[0].field] ?? `change to the section "${group[0].section}"`;
    const values = group.map((change) => `"${shortText(change.to)}"`);
    return `Which ${label} do you want: ${values.slice(0, -1).join(", ")} or ${values.at(-1)}?`;
  });
}

function yesQuestion(phrases: readonly string[]): string {
  if (!phrases.length) return "";
  return phrases.length === 1
    ? `Shall I ${phrases[0]}? Reply yes to apply it, or no to leave it as it is.`
    : `Shall I ${phrases.join("; ")}? Reply yes to apply all of these, or no to leave things as they are.`;
}

const itemOf = (entries: readonly (TurnPendingConfirmation | TurnSuggestion)[]): IntakeItemId | undefined => {
  const items = new Set(entries.map((entry) => CHANGE_ITEM[typeof entry.field === "string" ? entry.field : String(entry.action)]));
  const [only] = items;
  return items.size === 1 ? only : undefined;
};

// The one question the reply ends with about what it holds, and the intake item it is about when that is one item.
// When holds disagree on a field, the reply asks only that choice (the first such field); everything else it holds is
// deferred to the following reply, and nothing is open to a bare yes. Otherwise the holds are asked with a yes.
export function confirmationAsk(pending: readonly TurnPendingConfirmation[], suggestions: readonly TurnSuggestion[]): ConfirmationAsk | null {
  if (!pending.length && !suggestions.length) return null;
  const clash = conflicting(pending);
  const first = pending.find((change) => clash.has(change.id));
  if (first) {
    const choice = pending.filter((change) => clash.has(change.id) && change.field === first.field && nameKey(change.section) === nameKey(first.section));
    const rest = [...pending.filter((change) => !choice.includes(change)), ...suggestions];
    return { question: choiceQuestions(choice)[0], item: itemOf(choice), confirms: [], deferred: rest.map((entry) => entry.id) };
  }
  const yes = yesQuestion([...pending.map(changePhrase), ...suggestions.map(suggestionPhrase)]);
  return { question: yes, item: itemOf([...pending, ...suggestions]), confirms: [...pending, ...suggestions].map((entry) => entry.id), deferred: [] };
}

// What the colleague accepted, in words for the next turn's context.
export function acceptedPhrase(entry: TurnPendingConfirmation | TurnSuggestion): string {
  if (typeof entry.field === "string") return changePhrase(entry as TurnPendingConfirmation);
  const suggestion = entry as TurnSuggestion;
  return suggestion.action ? suggestionPhrase(suggestion) : suggestion.proposal;
}

// --- applying a confirmed change -----------------------------------------------------------------------------------

export interface ApplyHooks {
  // Sets the name the way a turn does (chat.ts applyName: a name another skill has is refused).
  rename: (name: string) => void;
  // Stores a section's settings through the turn's checks; returns what was wrong with them (not stored).
  sectionSettings: (section: string, metadata: Record<string, unknown>) => string[];
  // Makes the section an input section with these settings, through the same checks, adding it when the skill has
  // no section of that name (after the section `after` names, when there is one); returns what the reply says about it.
  inputSection: (section: string, metadata: Record<string, unknown>, after?: string) => string[];
}

// A structuring question the skill does not already ask, appended.
export function addStructuringQuestion(skill: SkillRecord, question: string): void {
  const text = question.trim();
  if (!text || skill.structuring_questions.some((known) => sameText(known, text))) return;
  skill.structuring_questions = [...skill.structuring_questions, text];
}

function bindTemplate(skill: SkillRecord, name: string): string[] {
  const files = creatorFiles(skill);
  if (!files.some((item) => item.name === name)) return [`I could not find ${name}, so the template is unchanged.`];
  if (SPREADSHEET_NAME.test(name)) return [notTemplateNote(name)];
  for (const item of files) {
    if (item.name === name) item.kind = "template";
    else if (item.kind === "template") item.kind = "reference";
  }
  return [];
}

// Applies one change the colleague said yes to. Returns what could not be applied, in words for the reply.
export function applyChange(skill: SkillRecord, change: TurnPendingConfirmation, hooks: ApplyHooks): string[] {
  switch (change.field) {
    case "document_type":
      skill.document_type = cleanDocumentType(change.to);
      return [];
    case "name":
      hooks.rename(change.to);
      return [];
    case "description":
      skill.description = change.to.trim();
      return [];
    case "template":
      return bindTemplate(skill, change.to);
    case "restrict_sources":
      skill.restrict_sources = change.to === "true";
      return [];
    case "remove_section":
      skill.sections = skill.sections.filter((item) => nameKey(String(item.name ?? "")) !== nameKey(change.section));
      return [];
    case "section_kind":
    case "section_applies_when":
      return hooks.sectionSettings(change.section, change.metadata ?? {});
    case "input_section":
      return hooks.inputSection(change.section, change.metadata ?? {}, typeof change.after === "string" ? change.after : undefined);
    case "structuring_question":
      addStructuringQuestion(skill, change.to);
      return [];
    case "file_role":
      return setFileRole(skill, change);
    default:
      return [];
  }
}

// --- the colleague's decisions a turn reports ----------------------------------------------------------------------

function evidenceLabel(entry: IntakeDeltaEntry): string {
  if (entry.evidence.kind === "user_turn") return "your message";
  if (entry.evidence.kind === "file") return entry.evidence.ref ? `the file ${entry.evidence.ref}` : "an attached file";
  return entry.evidence.ref ? `the properties of ${entry.evidence.ref}` : "a file's properties";
}

// A bare refusal, read as the answer to the question the last reply asked (as skills/intake.ts applyAnswers reads it).
const BARE_DECLINE = /^(?:none|nothing|no|nope|no thanks|skip|skip it|skip this|n\/a|na|not applicable|not needed|none for now)[.!]?$/i;

// What the colleague must say, in so many words, for a turn's report that they declined an item to be believed.
const STATED_DECLINE: Partial<Record<IntakeItemId, RegExp>> = {
  output_example: /\b(?:no|without an?|(?:do|does)\s*n[o']t have an?|(?:do|does) not have an?|there(?:'s| is) no)\s+(?:output\s+|finished\s+)?(?:example|sample)s?\b/i,
  does_not_do: /\bno (?:restrictions|exclusions|limits)\b|\bnothing (?:to exclude|it should not do|it shouldn'?t do)\b/i,
  test_inputs: /\b(?:no|without|(?:do|does)\s*n[o']t have|(?:do|does) not have)\s+(?:any\s+)?(?:test|input)\s+(?:documents?|files?)\b|\btest (?:it )?later\b/i,
  conditions: /\bno (?:conditional|optional) sections?\b|\b(?:every|each) section (?:always )?applies\b|\ball (?:the )?sections (?:always )?apply\b/i,
};

// The colleague's message and the chat before it: what a reported decline is checked against.
export interface Said {
  text: string;
  messages: readonly SkillMessage[];
}

// The item the last reply asked about: its recorded ask, or the question found in its text.
function lastAsked(skill: SkillRecord, messages: readonly SkillMessage[]): string | undefined {
  const last = lastBuilderReply(messages);
  // A reply that records its asks is read by them only, never by prose; an older reply by its text.
  return Array.isArray(last?.asks) ? last.asks[0] : askedItem(skill, messages);
}

// Whether the colleague's own message declines this item: a bare refusal, or one in words ("I have none"), to the
// question about it, or the item's own refusal in words.
function statedDecline(skill: SkillRecord, item: IntakeItemId, said: Said): boolean {
  const cleaned = said.text.trim();
  if ((BARE_DECLINE.test(cleaned) || refusesInWords(cleaned, item)) && lastAsked(skill, said.messages) === item) return true;
  return STATED_DECLINE[item]?.test(cleaned) ?? false;
}

function recordDecision(skill: SkillRecord, entry: IntakeDeltaEntry, by: string, now: Date, said: Said, recorded: Set<string>): TurnCode | null {
  if (entry.evidence.kind !== "user_turn" || !statedDecline(skill, entry.item, said)) return "decision_without_user_turn";
  const decision = entry.status;
  const ledger = skill.intake_ledger ?? [];
  // The server already recorded this decision from the same message, before the turn (skills/intake.ts applyAnswers):
  // the turn's first report of it agrees and adds nothing. A second report of it is refused as before.
  if (recorded.delete(`${entry.item}:${decision}`)) return null;
  const open = intakeOf(skill).items.some((item) => item.id === entry.item && isOpen(item));
  if (!(allowedDecisions(entry.item) as readonly string[]).includes(decision) || !open || ledger.length >= MAX_INTAKE_DECISIONS) return "decision_not_allowed";
  skill.intake_ledger = [...ledger, { item: entry.item, decision, by, at: now.toISOString() }];
  return null;
}

// Records the decisions the turn reports from the colleague's message ("declined", "not applicable") when the message
// says so in so many words (statedDecline) and the item takes them and is still open, and turns a proposed document type for a skill with none into a held change. What a
// turn reports as answered or proposed is otherwise not stored: the intake state derives it from the record.
export function applyIntakeDelta(skill: SkillRecord, delta: readonly IntakeDeltaEntry[], by: string, now: Date, said: Said): { held: HeldChange[]; codes: TurnCode[] } {
  const held: HeldChange[] = [];
  const codes: TurnCode[] = [];
  const at = now.toISOString();
  const recorded = new Set((skill.intake_ledger ?? []).filter((entry) => entry.at === at).map((entry) => `${entry.item}:${entry.decision}`));
  for (const entry of delta) {
    if (entry.status === "declined" || entry.status === "not_applicable") {
      const code = recordDecision(skill, entry, by, now, said, recorded);
      if (code) codes.push(code);
      continue;
    }
    const value = cleanDocumentType(entry.value_summary);
    if (entry.status === "proposed" && entry.item === "document_type" && value && !skill.document_type.trim() && !held.length) {
      held.push({ field: "document_type", section: "", from: "", to: value, reason: `Taken from ${evidenceLabel(entry)}.` });
    }
  }
  return { held, codes };
}
