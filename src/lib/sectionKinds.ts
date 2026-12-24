// How a skill section is filled, as its structured metadata declares it (Skill Studio's SkillSection.metadata,
// rendered into skill.md as a JSON block under the section). The keys are snake_case, like the section's
// existing source_mapping and human_review_trigger, and map onto the agents' SectionPlan fields
// (services/docgen-agents/shared/contract.py):
//
//   kind                                       -> kind: "evidence" (the default), "input", "fixed" or "extract"
//   input_key                                  -> inputKey     (input: which of the person's inputs fills it)
//   fixed_value                                -> fixedValue   (fixed: the value the skill fixes)
//   table, rows, exclude_rows, column,
//   column_input                               -> table, rows, excludeRows, column, columnInput (extract)
//   applies_when: {field, one_of}              -> appliesWhen: {field, oneOf} (any kind)
//
// A section with no `kind` is an evidence section, as every section was before kinds were read. Pure: no I/O and
// no server imports, so a browser page can list what a skill needs from its author with the same rules the
// request builder holds a skill to.

export const SECTION_KINDS = ["evidence", "input", "fixed", "extract"] as const;
export type SectionKind = (typeof SECTION_KINDS)[number];

// The metadata keys each kind takes (contract.py _KIND_FIELDS, in the skill's own spelling). source_mapping and
// human_review_trigger feed an evidence section's sourceMapping and reviewTrigger (request.ts mappingFields).
export const KIND_KEYS: Readonly<Record<SectionKind, readonly string[]>> = {
  evidence: ["source_mapping", "human_review_trigger"],
  input: ["input_key"],
  fixed: ["fixed_value"],
  extract: ["table", "rows", "exclude_rows", "column", "column_input"],
};
const KEY_KIND = new Map(Object.entries(KIND_KEYS).flatMap(([kind, keys]) => keys.map((key) => [key, kind as SectionKind] as const)));

// The contract's limits on these fields (contract.ts LIMITS and ID_PATTERN; tests/lib/sectionKinds.test.ts holds
// them equal).
// sourceMappings is contract.py SectionPlan.sourceMapping's max_length (contract.ts MAX_SOURCE_MAPPINGS).
export const DECLARATION_LIMITS = { id: 256, heading: 500, input: 4_000, conditionValues: 20, rows: 200, inputs: 50, sourceMappings: 20 } as const;
const ID_PATTERN = new RegExp("^[^\\x00-\\x1f\\x7f-\\x9f\\u2028\\u2029]+$");

export interface Condition {
  // The id of an earlier section, whose value decides whether this one applies.
  field: string;
  oneOf: string[];
}

// A section's kind and its kind's fields, in the contract's spelling.
export interface SectionDeclaration {
  kind: SectionKind;
  inputKey?: string;
  fixedValue?: string;
  table?: string;
  rows?: string[];
  excludeRows?: string[];
  column?: string;
  columnInput?: string;
  appliesWhen?: Condition;
}

export interface ReadDeclaration {
  declaration: SectionDeclaration;
  // What the metadata declares wrongly, in the skill's key names. Never a value from the skill.
  problems: string[];
}

type Metadata = Record<string, unknown> | null | undefined;

const present = (value: unknown): boolean => value !== null && value !== undefined;
const NO_TRIGGER = /^none\b/i;

// An identifier as the contract holds one: trimmed, 1 to 256 characters, no control or line-separator characters.
function identifier(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed && trimmed.length <= DECLARATION_LIMITS.id && ID_PATTERN.test(trimmed) ? trimmed : null;
}

// A section's link to the sub skill that writes it (`sub_skill`, server/skills/subSkills.ts) when it is not an id, in
// words; null when it is one or there is none. Checked where a skill is saved, not by a run: a real document never
// stops on a broken link.
export function subSkillLinkProblem(metadata: Metadata): string | null {
  if (!metadata || !present(metadata.sub_skill) || metadata.sub_skill === "") return null;
  return identifier(metadata.sub_skill) ? null : `sub_skill must be a skill id of at most ${DECLARATION_LIMITS.id} characters with no control characters`;
}

function heading(value: unknown, nonEmpty: boolean): string | null {
  if (typeof value !== "string" || value.length > DECLARATION_LIMITS.heading) return null;
  return nonEmpty && !value.trim() ? null : value;
}

function headings(value: unknown, min: number, max: number): string[] | null {
  if (!Array.isArray(value) || value.length < min || value.length > max) return null;
  const items = value.map((item) => heading(item, false));
  return items.every((item): item is string => item !== null) ? items : null;
}

function readKind(metadata: Metadata, problems: string[]): SectionKind {
  const raw = metadata?.kind;
  if (!present(raw) || raw === "") return "evidence";
  const kind = typeof raw === "string" ? raw.trim().toLowerCase() : "";
  if ((SECTION_KINDS as readonly string[]).includes(kind)) return kind as SectionKind;
  problems.push(`kind must be one of ${SECTION_KINDS.join(", ")}`);
  return "evidence";
}

// Whether an evidence-only key would carry anything (request.ts mappingFields reads them the same way).
function carries(key: string, value: unknown): boolean {
  if (key === "source_mapping") {
    return Array.isArray(value) && value.some((entry) => typeof (entry as Record<string, unknown> | null)?.source === "string" && ((entry as Record<string, string>).source.trim() !== ""));
  }
  if (key === "human_review_trigger") return typeof value === "string" && value.trim() !== "" && !NO_TRIGGER.test(value.trim());
  return present(value);
}

function readCondition(raw: unknown, problems: string[]): Condition | undefined {
  if (!present(raw)) return undefined;
  if (typeof raw !== "object" || Array.isArray(raw)) {
    problems.push("applies_when must be an object with field and one_of");
    return undefined;
  }
  const record = raw as Record<string, unknown>;
  const stray = Object.keys(record).filter((key) => key !== "field" && key !== "one_of");
  if (stray.length) problems.push("applies_when takes only field and one_of");
  const field = identifier(record.field);
  if (!field) problems.push("applies_when.field must name a section id");
  const oneOf = headings(record.one_of, 1, DECLARATION_LIMITS.conditionValues);
  if (!oneOf) problems.push(`applies_when.one_of must list 1 to ${DECLARATION_LIMITS.conditionValues} values of at most ${DECLARATION_LIMITS.heading} characters`);
  return field && oneOf ? { field, oneOf } : undefined;
}

function readInput(metadata: Record<string, unknown>, declaration: SectionDeclaration, problems: string[]): void {
  if (!present(metadata.input_key)) return void problems.push('kind "input" needs input_key');
  const key = identifier(metadata.input_key);
  if (key) declaration.inputKey = key;
  else problems.push(`input_key must be an id of at most ${DECLARATION_LIMITS.id} characters with no control characters`);
}

function readFixed(metadata: Record<string, unknown>, declaration: SectionDeclaration, problems: string[]): void {
  const value = metadata.fixed_value;
  if (!present(value)) return void problems.push('kind "fixed" needs fixed_value');
  if (typeof value === "string" && value.length <= DECLARATION_LIMITS.input) declaration.fixedValue = value;
  else problems.push(`fixed_value must be text of at most ${DECLARATION_LIMITS.input} characters`);
}

function readExtract(metadata: Record<string, unknown>, declaration: SectionDeclaration, problems: string[]): void {
  const table = heading(metadata.table, true);
  if (table !== null) declaration.table = table;
  else problems.push(present(metadata.table) ? `table must be text of at most ${DECLARATION_LIMITS.heading} characters` : 'kind "extract" needs table');
  const hasColumn = present(metadata.column);
  const hasColumnInput = present(metadata.column_input);
  if (hasColumn === hasColumnInput) problems.push('kind "extract" needs exactly one of column or column_input');
  if (hasColumn) {
    const column = heading(metadata.column, true);
    if (column !== null) declaration.column = column;
    else problems.push(`column must be text of at most ${DECLARATION_LIMITS.heading} characters`);
  }
  if (hasColumnInput) {
    const key = identifier(metadata.column_input);
    if (key) declaration.columnInput = key;
    else problems.push(`column_input must be an id of at most ${DECLARATION_LIMITS.id} characters with no control characters`);
  }
  if (present(metadata.rows) && present(metadata.exclude_rows)) problems.push("an extract section takes rows or exclude_rows, not both");
  if (present(metadata.rows)) {
    const rows = headings(metadata.rows, 1, DECLARATION_LIMITS.rows);
    if (rows) declaration.rows = rows;
    else problems.push(`rows must list 1 to ${DECLARATION_LIMITS.rows} row labels`);
  }
  if (present(metadata.exclude_rows)) {
    const rows = headings(metadata.exclude_rows, 0, DECLARATION_LIMITS.rows);
    if (rows) declaration.excludeRows = rows;
    else problems.push(`exclude_rows must list at most ${DECLARATION_LIMITS.rows} row labels`);
  }
}

// An evidence section's source_mapping: the agents take at most DECLARATION_LIMITS.sourceMappings entries
// (contract.py SectionPlan.sourceMapping), so a longer list is a problem here rather than a refused request later.
function readSourceMapping(value: unknown, problems: string[]): void {
  if (!present(value)) return;
  if (!Array.isArray(value)) return void problems.push("source_mapping must be a list of {source}");
  if (value.length > DECLARATION_LIMITS.sourceMappings) {
    problems.push(`source_mapping must list at most ${DECLARATION_LIMITS.sourceMappings} sources`);
  }
}

// One section's declaration read from its metadata. Absent or empty metadata is an evidence section with no
// condition and no problem. A key that belongs to another kind is a problem rather than ignored: it says the
// skill meant a different kind than it declared.
export function readSectionDeclaration(metadata: Metadata): ReadDeclaration {
  const problems: string[] = [];
  const kind = readKind(metadata, problems);
  const declaration: SectionDeclaration = { kind };
  if (!metadata) return { declaration, problems };
  for (const [key, owner] of KEY_KIND) {
    if (owner !== kind && carries(key, metadata[key])) problems.push(`${key} is for a section of kind "${owner}", and this one is "${kind}"`);
  }
  if (kind === "input") readInput(metadata, declaration, problems);
  if (kind === "fixed") readFixed(metadata, declaration, problems);
  if (kind === "extract") readExtract(metadata, declaration, problems);
  if (kind === "evidence") readSourceMapping(metadata.source_mapping, problems);
  const condition = readCondition(metadata.applies_when, problems);
  if (condition) declaration.appliesWhen = condition;
  return { declaration, problems };
}

// --- the outline ------------------------------------------------------------------------------------------------

// A section of the skill's outline: its id (the anchor skill.md gives it, which the request sends as the section
// id) and its stored metadata.
export interface OutlineSection {
  id: string;
  heading?: string;
  metadata?: Metadata;
}

export interface OutlineEntry extends ReadDeclaration {
  id: string;
  heading: string;
}

// Every section's declaration, in order, with the outline's own problems added to the section they are on: a
// condition must name a section that comes before it (contract.py check_outline), never itself, a later one or
// one the skill does not have.
export function readOutline(sections: readonly OutlineSection[]): OutlineEntry[] {
  const seen = new Set<string>();
  const all = new Set(sections.map((section) => section.id));
  return sections.map((section) => {
    const { declaration, problems } = readSectionDeclaration(section.metadata);
    const field = declaration.appliesWhen?.field;
    if (field !== undefined && !seen.has(field)) {
      problems.push(
        field === section.id
          ? "applies_when.field names this section itself"
          : all.has(field)
            ? "applies_when.field names a section that comes after this one"
            : "applies_when.field names a section the skill does not have",
      );
      delete declaration.appliesWhen;
    }
    seen.add(section.id);
    return { id: section.id, heading: section.heading ?? "", declaration, problems: [...problems] };
  });
}

// --- what the author must supply --------------------------------------------------------------------------------

// Who settles whether a conditional section applies, read from the kind of the section its condition names, as
// the agents' composer decides it (composer.py _condition reads the governing section's filled value):
//   "author"     the governing section is an input section, so the person's value under its inputKey decides;
//   "skill"      the governing section is a fixed section, so the skill's own fixed value decides;
//   "generation" the governing section is an evidence or extract section, so what generation finds decides.
export type ConditionDecider = "author" | "skill" | "generation";

export interface InputNeed {
  // The key of the request's `inputs` the value goes under.
  key: string;
  // The heading of the first section that uses it, for asking the author.
  label: string;
  // The input sections the value fills, exactly as entered.
  fills: string[];
  // The extract sections whose column the value picks (column_input).
  picksColumnOf: string[];
  // The sections whose condition the value decides, through an input section it fills.
  decides: string[];
}

export interface ConditionNeed {
  // The conditional section, and the earlier section its condition reads.
  section: string;
  field: string;
  oneOf: string[];
  decidedBy: ConditionDecider;
  // "author": the input the author's value goes under.
  inputKey?: string;
  // "skill": whether the skill's fixed value is one of oneOf, so whether the section applies.
  applies?: boolean;
}

export interface NeedsProblem {
  // The section the problem is on, or null for the skill as a whole.
  section: string | null;
  problem: string;
}

export interface SectionNeeds {
  inputs: InputNeed[];
  conditions: ConditionNeed[];
  // The skill's structuring questions, trimmed, empty ones left out.
  structuringQuestions: string[];
  problems: NeedsProblem[];
}

// What a skill's sections need from the author, in outline order: each input key with every use of it (the input
// sections it fills, the extract columns it picks, the conditions it decides), every condition with who decides
// it, and the skill's structuring questions. A section declared wrongly is listed in `problems`, and only what it
// declares correctly counts towards the needs. Pure, for the pages and routes that ask the author.
export function sectionNeeds(sections: readonly OutlineSection[], structuringQuestions: readonly string[] = []): SectionNeeds {
  const outline = readOutline(sections);
  const byId = new Map<string, OutlineEntry>();
  for (const entry of outline) if (!byId.has(entry.id)) byId.set(entry.id, entry);
  const inputs = new Map<string, InputNeed>();
  const need = (key: string, entry: OutlineEntry): InputNeed => {
    const existing = inputs.get(key);
    if (existing) return existing;
    const created: InputNeed = { key, label: entry.heading || key, fills: [], picksColumnOf: [], decides: [] };
    inputs.set(key, created);
    return created;
  };
  const conditions: ConditionNeed[] = [];
  const problems: NeedsProblem[] = [];

  for (const entry of outline) {
    for (const problem of entry.problems) problems.push({ section: entry.id, problem });
    const { declaration } = entry;
    if (declaration.inputKey) need(declaration.inputKey, entry).fills.push(entry.id);
    if (declaration.columnInput) need(declaration.columnInput, entry).picksColumnOf.push(entry.id);
    const condition = declaration.appliesWhen;
    const governing = condition ? byId.get(condition.field) : undefined;
    if (!condition || !governing) continue;
    const base = { section: entry.id, field: condition.field, oneOf: condition.oneOf };
    const kind = governing.declaration.kind;
    if (kind === "input" && governing.declaration.inputKey) {
      need(governing.declaration.inputKey, governing).decides.push(entry.id);
      conditions.push({ ...base, decidedBy: "author", inputKey: governing.declaration.inputKey });
    } else if (kind === "fixed" && governing.declaration.fixedValue !== undefined) {
      conditions.push({ ...base, decidedBy: "skill", applies: condition.oneOf.includes(governing.declaration.fixedValue) });
    } else if (kind === "evidence" || kind === "extract") {
      conditions.push({ ...base, decidedBy: "generation" });
    }
  }
  if (inputs.size > DECLARATION_LIMITS.inputs) {
    problems.push({ section: null, problem: `the skill uses ${inputs.size} input keys; a request takes at most ${DECLARATION_LIMITS.inputs}` });
  }
  return {
    inputs: [...inputs.values()],
    conditions,
    structuringQuestions: structuringQuestions.map((question) => question.trim()).filter(Boolean),
    problems,
  };
}
