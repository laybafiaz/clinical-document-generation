import { z } from "zod";

// Fields of the stored record read with the dataclass defaults: absent or null
// in an older row reads as the default. Done with preprocess so the response
// schemas still render as JSON Schema (scripts/openapi.ts).
const orDefault = (fallback: unknown) => (value: unknown) => (value === null || value === undefined ? fallback : value);
const text = () => z.preprocess(orDefault(""), z.string());
const label = (fallback: string) => z.preprocess(orDefault(fallback), z.string());
const texts = () => z.preprocess(orDefault([]), z.array(z.string()));
const flag = (fallback: boolean) => z.preprocess(orDefault(fallback), z.boolean());
const integer = (fallback: number) => z.preprocess(orDefault(fallback), z.number().int());
const list = <S extends z.ZodType>(item: S) => z.preprocess(orDefault([]), z.array(item));
const dict = () => z.record(z.string(), z.unknown());

export const SKILL_STATUSES = ["draft", "mvp-review", "mvp-complete", "needs-review", "published", "rejected", "archived", "deleted"] as const;
export type SkillStatus = (typeof SKILL_STATUSES)[number];

// An SME tester's own documents, stored at stage "testing", and the creator
// kind each one corresponds to.
export const TESTER_INPUT_KINDS: Record<string, string> = {
  "test-input": "reference",
  "test-template": "template",
  "test-training": "training",
  "test-validation": "validation",
};

export const SkillSection = z.object({ name: text(), content: text(), metadata: dict().nullable().optional() }).loose();
export type SkillSection = z.output<typeof SkillSection>;

// What a Word export does with the template's instruction paragraphs (server/render/templateDocx.ts): keep them in
// the text, show them as Word comments beside the content, or remove them. Empty is the default for the kind of
// document: comments on a test document, removed from a real one.
export const INSTRUCTION_TEXT_SETTINGS = ["", "keep", "comment", "remove"] as const;
export type InstructionTextSetting = (typeof INSTRUCTION_TEXT_SETTINGS)[number];
// Absent, or a value this build does not know, reads as unset.
const instructionText = () => z.preprocess((value) => ((INSTRUCTION_TEXT_SETTINGS as readonly unknown[]).includes(value) ? value : undefined), z.enum(INSTRUCTION_TEXT_SETTINGS).optional());

// A skill section's confirmed place in its Word template (skills/intake.ts confirmTemplateMapping), kept as
// section.metadata.template_anchor: the template file it was confirmed for, the heading's index among the
// template's headings, its text (with its number) and its normalised text, or index null for a section the
// colleague placed outside the template on purpose. Kept by the service; the Builder never writes it.
export const TemplateAnchorMetadata = z.object({
  file_id: z.string(),
  index: z.number().int().min(0).nullable(),
  heading: z.string(),
  key: z.string(),
});
export type TemplateAnchorMetadata = z.output<typeof TemplateAnchorMetadata>;

// The Word template a published version renders real documents with (render/templatePin.ts), recorded when that
// version is published. Its bytes are copied under the version's own prefix (`path`), since a later draft may
// replace or remove the file; `sha256` is checked against the copy before it is used. `anchors` is each section's
// confirmed heading at publication, by section id. The file is named by its id only: a tester's view of a later
// draft hides the creator's file names (skills/access.ts), and the pin travels with the record.
export const TemplatePin = z.object({
  version: z.string(),
  file_id: z.string(),
  sha256: z.string(),
  size: z.number().int(),
  path: z.string(),
  pinned_at: z.string(),
  anchors: z.record(z.string(), z.object({ index: z.number().int().min(0).nullable(), key: z.string() })).default({}),
  // The owner's instruction_text setting when the version was published.
  instruction_text: instructionText(),
});
export type TemplatePin = z.output<typeof TemplatePin>;

// What the server read from an uploaded file (server/skills/fileMetadata.ts). Never authoritative: it feeds intake
// proposals the colleague confirms. Holds counts, scores, ids, the properties that describe the document and each
// heading's level and style (a PDF's outline levels): no heading text, no author, creator or producer name and no
// excerpt of the file's text.
export const SkillFileMetadata = z.object({
  source: z.string().optional(),
  // DOCX core properties.
  title: z.string().optional(),
  subject: z.string().optional(),
  keywords: z.string().optional(),
  category: z.string().optional(),
  revision: z.string().optional(),
  // A DOCX's headings give level and style; a PDF's outline gives level only (style_id is empty). No heading text.
  headings: z.array(z.object({ level: z.number().int(), style_id: z.string() })).optional(),
  // A PDF's page count and whether it has a table of contents; a workbook's page count is its sheet count.
  page_count: z.number().int().optional(),
  // An Excel workbook's sheet count. No sheet name and no cell text.
  sheet_count: z.number().int().optional(),
  has_toc: z.boolean().optional(),
  heading_count: z.number().int().optional(),
  instructional_paragraphs: z.number().int().optional(),
  prose_paragraphs: z.number().int().optional(),
  // 0 to 1: how much the file reads like a controlled template, and how much like a finished example.
  template_likeness: z.number().optional(),
  training_likeness: z.number().optional(),
  study_ids: z.array(z.string()).optional(),
  compound_codes: z.array(z.string()).optional(),
  nct_ids: z.array(z.string()).optional(),
  document_type_hints: z.array(z.string()).optional(),
  // A PDF whose text has not been extracted yet.
  pending: z.boolean().optional(),
  // A code, when the file could not be read; the upload itself never fails for it.
  error: z.string().optional(),
}).loose();
export type SkillFileMetadata = z.output<typeof SkillFileMetadata>;

export const SkillFile = z.object({
  id: z.string(),
  name: z.string(),
  kind: text(),
  stage: text(),
  // The extension without its dot (what the previous backend wrote), not a MIME type.
  content_type: text(),
  size: integer(0),
  uploaded_by: text(),
  metadata: SkillFileMetadata.optional(),
}).loose();
export type SkillFile = z.output<typeof SkillFile>;

// --- the Skill Builder's structured turn, as kept on its reply (server/skill-sessions/turn.ts) ----------------------
// Read loosely (plain strings for item ids and statuses), like the intake ledger, so a reply written by a later build
// still loads.

// What one turn learned about one intake item, and where it came from: a user turn, a file or file metadata.
export const TurnIntakeDelta = z.object({
  item: z.string(),
  status: z.string(),
  value_summary: text(),
  evidence: z.object({ kind: z.string(), ref: text() }).loose(),
}).loose();
export type TurnIntakeDelta = z.output<typeof TurnIntakeDelta>;

// What accepting a "build_from_examples" suggestion applies: the skill worked out from the examples when the build was
// proposed, kept so that accepting it makes no second model call. `files` names the example files and roles it was
// worked out from (server/skills/fromExamples.ts exampleSet): the build is applied only while they are the same.
// `prompt_version` is the conduct version of the reply that proposed it.
export const TurnBuild = z.object({
  files: z.string(),
  model: text(),
  prompt_version: text(),
  name: text(),
  document_type: text(),
  description: text(),
  instructions: text(),
  guardrails: text(),
  criteria: text(),
  do_not_use: text(),
  verbatim_text: text(),
  sections: list(z.object({ name: text(), content: text() }).loose()),
  structuring_questions: texts(),
  // The file roles the build was worked out on that the colleague had not confirmed (held as file_role changes):
  // accepting the build sets them too.
  roles: list(z.object({ file: text(), from: text(), to: text() }).loose()),
}).loose();
export type TurnBuild = z.output<typeof TurnBuild>;

// A build as the browser sees it: how many sections and their headings, how many rules, guardrails and questions for
// the author, and the model and prompt version that worked it out. Never the build's text.
export const TurnBuildSummary = z.object({
  sections: integer(0),
  headings: texts(),
  rules: integer(0),
  guardrails: integer(0),
  author_questions: integer(0),
  model: text(),
  prompt_version: text(),
}).loose();
export type TurnBuildSummary = z.output<typeof TurnBuildSummary>;

// A proposal with its reason. `action` names what the service applies when the colleague accepts it ("" when the
// proposal is for the Builder to carry out on the next turn); `outline` lists the sections a template outline holds.
export const TurnSuggestion = z.object({
  id: z.string(),
  target: text(),
  proposal: text(),
  reason: text(),
  evidence_ref: text(),
  requires_confirmation: flag(false),
  // open, accepted, declined, lapsed (the next message answered something else), pending (deferred behind a choice
  // question to the next reply) or carried (held again on the next reply).
  status: label("open"),
  action: text(),
  outline: texts(),
  // The skill fields a "template_rules" suggestion would set when accepted (instructions, guardrails, criteria,
  // skill_type, verbatim_text).
  fields: z.record(z.string(), z.string()).optional(),
  // What a "build_from_examples" suggestion applies when accepted. Stored with the reply only: the API never returns it
  // (server/skills/access.ts clientMessages) and sends build_summary in its place.
  build: TurnBuild.optional(),
  // What a "build_from_examples" suggestion would set, as the API returns it.
  build_summary: TurnBuildSummary.optional(),
  // A build offered again on a later reply: the ids it had on the replies before, which still accept it.
  from_ids: z.array(z.string()).optional(),
}).loose();
export type TurnSuggestion = z.output<typeof TurnSuggestion>;

// A change to an authoritative field held for the colleague's yes: document_type, name, template, restrict_sources,
// remove_section, section_kind or section_applies_when; a file's role the Builder read from the chat: file_role
// (section: the file's name, from and to: output, input or template); or a prompt the Builder proposes for the author:
// input_section (to: the input key) or structuring_question (to: the question). `section` names the section for
// the section changes and input_section; `metadata` holds the section settings a held section change would store.
export const TurnPendingConfirmation = z.object({
  id: z.string(),
  field: z.string(),
  section: text(),
  from: text(),
  to: text(),
  reason: text(),
  // open, accepted, declined, lapsed (the next message answered something else), pending (deferred behind a choice
  // question to the next reply) or carried (held again on the next reply).
  status: label("open"),
  metadata: dict().optional(),
  // An input_section only: the section a new input section goes after, when the skill has one of that name.
  after: z.string().optional(),
  // On a hold lapsed because the field changed since it was proposed (skill-sessions/staleHolds.ts): the field's
  // value then. Absent otherwise.
  now: z.string().optional(),
}).loose();
export type TurnPendingConfirmation = z.output<typeof TurnPendingConfirmation>;

// A prompt the skill must put to its author, as the Builder heard it. Kept on the reply as the Builder sent it; the
// service holds it as an input_section pending confirmation, and it becomes section metadata on the colleague's yes.
export const TurnInputDeclaration = z.object({
  section: text(),
  input_key: text(),
  question: text(),
  applies_when: z.object({ field: z.string(), one_of: z.array(z.string()) }).loose().optional(),
  // The section a new input section goes after, when the skill has a section of that name.
  after: z.string().optional(),
}).loose();
export type TurnInputDeclaration = z.output<typeof TurnInputDeclaration>;

// A test document run from the Builder chat, as the session's transcript keeps it (skill-sessions/run.ts): the
// iteration, how many sections came back in each status, and the decisions left for the author. Never the document's
// text.
export const SkillRunSummary = z.object({
  iteration_id: z.string(),
  counts: z.record(z.string(), z.number().int()),
  open_decisions: z.array(z.object({ section_id: z.string(), heading: z.string(), reason: z.string() }).loose()),
}).loose();
export type SkillRunSummary = z.output<typeof SkillRunSummary>;

export const SkillMessage = z.object({
  role: text(),
  text: text(),
  created_at: text(),
  // The conduct prompt version that wrote an assistant reply, for example "builder/1+gov/1" (server/conduct/compose.ts).
  // Absent on user messages, on offline drafts and on replies written before versions were recorded.
  prompt_version: z.string().optional(),
  // The intake items the reply's question is about (lib/intake.ts askedCountsFrom counts them). [] when it asks none.
  asks: z.array(z.string()).optional(),
  // The ids of the pending confirmations and suggestions the reply's question asks the colleague to confirm: a short
  // yes or no answers these only; any other entry is accepted by id.
  confirms: z.array(z.string()).optional(),
  intake_delta: z.array(TurnIntakeDelta).optional(),
  suggestions: z.array(TurnSuggestion).optional(),
  pending_confirmations: z.array(TurnPendingConfirmation).optional(),
  input_declarations: z.array(TurnInputDeclaration).optional(),
  structuring_questions: z.array(z.string()).optional(),
  // "run" on the assistant line a test run from the chat writes (skill-sessions/run.ts), with its summary; "answer" on
  // the colleague's line for a card answer sent with no message (lib/cardAnswers.ts). Absent on every other message.
  kind: z.string().optional(),
  run: SkillRunSummary.optional(),
}).loose();
export type SkillMessage = z.output<typeof SkillMessage>;

export const SkillIteration = z.object({
  id: z.string(),
  output: text(),
  rules: text(),
  guardrails: text(),
  criteria: text(),
  model: text(),
  generated_by: text(),
  test_inputs: text(),
  input_files: texts(),
  // The template file the run followed, when it had one.
  template: z.string().optional(),
  created_at: text(),
  // Skill version label at generation. Empty on older rows.
  generated_for: text(),
  // "agents" when the document agents wrote it as sections (lib/sampleRun.ts); absent on a document the model
  // wrote in one call, and on older rows.
  engine: z.string().optional(),
  // The conduct prompt version the model wrote it from, for example "test-writer/2+gov/2" (server/conduct/compose.ts).
  // Absent on a document the document agents wrote (their units carry no single version here), on a supplied output,
  // and on older rows.
  prompt_version: z.string().optional(),
  // The document agents' units, one per section of the skill (lib/sampleRun.ts SampleUnit). `output` is still the
  // page view rendered from them, so the review and comment UI reads every document alike.
  units: z.array(z.record(z.string(), z.unknown())).optional(),
  // The creator's or tester's answers to what the skill asks (its inputs), sent as the request's inputs.
  answers: z.record(z.string(), z.string()).optional(),
  // Their answers to the skill's structuring questions, by question, sent in the request's author instructions
  // (skills/sample.ts sampleInstructions). Absent when none were given. Like `answers`, emptied for a viewer who may
  // not see the document's content (lib/sampleRun.ts withoutSampleContent).
  structuring_answers: z.record(z.string(), z.string()).optional(),
  // The sample run's source ids (upload:<skillId>:<fileName>), in the order sent.
  source_ids: z.array(z.string()).optional(),
  // Each input document of the run with the stored file's revision (its file id, new on every replacement), so a
  // replaced file reads as a change (server/skills/sample.ts inputRecord).
  input_record: z.array(z.object({ id: z.string(), file_id: z.string(), size: z.number() })).optional(),
  // The input documents the run was told to read, by file name, when it was given a choice; absent when it read all.
  input_selection: z.array(z.string()).optional(),
  // A document made by regenerating some sections of another: that document's id and the sections regenerated.
  // Every other section's unit is kept from it unchanged.
  based_on: z.string().optional(),
  regenerated_sections: z.array(z.string()).optional(),
  // On a document from before PDFs and images went to the document agents: the agents were configured but the run
  // went to the model path, and the input documents why, by name. No run records one now.
  fallback: z.object({ code: z.string(), files: z.array(z.string()) }).optional(),
  // What a run with the document agents did with its input documents, by file name (lib/sampleRun.ts
  // SampleInputNotes): left out, no text layer, unread, cut, over the run's limits. Absent when there is nothing.
  input_notes: z.record(z.string(), z.array(z.string())).optional(),
  // Where the run stopped, when it stopped before every requested section was written.
  stop: z.object({ code: z.string(), message: z.string(), nextSectionId: z.string().optional() }).optional(),
}).loose();
export type SkillIteration = z.output<typeof SkillIteration>;

export const SkillTester = z.object({ email: z.string(), name: text(), status: label("assigned"), verdict: text() }).loose();
export type SkillTester = z.output<typeof SkillTester>;

export const SkillComment = z.object({
  id: z.string(),
  author_email: text(),
  author_name: text(),
  body: text(),
  status: label("open"),
  parent_id: text(),
  iteration_id: text(),
  page: integer(0),
  section: text(),
  // The id of the section the comment is on, when the document was written as sections (lib/sampleRun.ts).
  section_id: z.string().optional(),
  created_at: text(),
  // Where a tester's comment stands in the feedback loop (DF-406). Absent reads as "new".
  feedback: z.enum(["new", "selected", "applied", "dismissed"]).optional(),
  // The feedback revision an applied comment went into.
  applied_in: z.string().optional(),
}).loose();
export type SkillComment = z.output<typeof SkillComment>;

export const FEEDBACK_STATES = ["new", "selected", "applied", "dismissed"] as const;
export type FeedbackState = (typeof FEEDBACK_STATES)[number];

// One revision the Builder proposed from tester comments the creator chose (DF-406). The skill is unchanged
// until the creator accepts it: accepting applies `proposed` as a new version and marks its comments applied;
// discarding closes it; a revision whose skill changed after it was proposed is superseded, never applied.
export const FeedbackRevision = z.object({
  id: z.string(),
  comment_ids: z.array(z.string()),
  direction: text(),
  // The Builder's own account of what it changed.
  summary: text(),
  // Section ids added, removed or changed, and the skill-wide fields that changed.
  changed_sections: texts(),
  changed_fields: texts(),
  // The skill.md lines removed and added, in order.
  lines: list(z.object({ op: z.enum(["add", "remove"]), text: z.string() })),
  from_version: text(),
  // The version accepting made; empty until then.
  to_version: text(),
  base_row_version: integer(0),
  // The latest test document before the revision, to compare a re-run against.
  baseline_iteration_id: text(),
  status: z.enum(["pending", "accepted", "discarded", "superseded"]),
  model: text(),
  created_at: text(),
  created_by: text(),
  decided_at: text(),
  decided_by: text(),
  // The definition it was proposed against, hashed (skills/feedback.ts definitionHash): accepting is refused, and
  // the revision superseded, once the skill no longer matches it.
  base_hash: text(),
  // What accepting applies: the fields a feedback revision may change, the sections and skill.md.
  proposed: z.object({ fields: z.record(z.string(), z.string()), sections: list(SkillSection), skill_markdown: text() }).optional(),
}).loose();
export type FeedbackRevision = z.output<typeof FeedbackRevision>;

export const AuditEntry = z.object({ at_iso: text(), who: text(), text: text() }).loose();
export type AuditEntry = z.output<typeof AuditEntry>;

// --- intake (lib/intake.ts) ----------------------------------------------------

// What the Skill Builder still needs to know, in the order it asks (lib/intake.ts computes the state).
export const INTAKE_ITEM_IDS = [
  "document_type", "template", "purpose", "outline", "section_rules", "section_sources", "author_inputs", "conditions",
  "output_example", "guardrails", "does_not_do", "name", "test_inputs",
] as const;
export type IntakeItemId = (typeof INTAKE_ITEM_IDS)[number];

// The colleague's own decisions on an item. "confirmed" accepts what the item holds (or the standard default, for
// the guardrails); "no_template" answers the template item; "declined" and "not_applicable" close an item that may
// be closed without a value.
export const INTAKE_DECISIONS = ["confirmed", "declined", "no_template", "not_applicable"] as const;
export type IntakeDecisionKind = (typeof INTAKE_DECISIONS)[number];

// When an item must be settled: from the start, before SME review, before a test run, or only recommended.
export const INTAKE_REQUIRED = ["always", "for_submit", "before_run", "recommended"] as const;
export const INTAKE_STATUSES = ["unsatisfied", "proposed", "satisfied", "declined", "not_applicable"] as const;
export type IntakeStatus = (typeof INTAKE_STATUSES)[number];
// Where an item's value or proposal comes from. "record": a field of the skill (the record does not say who wrote
// it); "decision": the colleague's decision in the ledger; "default": the standard rules they accepted.
export const INTAKE_SOURCES = ["record", "file", "decision", "default", "user_turn", "metadata", "template"] as const;
export type IntakeSource = (typeof INTAKE_SOURCES)[number];

// One entry of SkillRecord.intake_ledger: append-only, the latest entry for an item wins. Read loosely (plain
// strings), so a row written by a later build with an item or decision this one does not know still loads; such
// an entry is ignored when the state is computed.
export const IntakeDecision = z.object({ item: z.string(), decision: z.string(), by: text(), at: text(), turn: z.number().int().optional() }).loose();
export type IntakeDecision = z.output<typeof IntakeDecision>;

export const IntakeItem = z.object({
  id: z.enum(INTAKE_ITEM_IDS),
  label: z.string(),
  // The question the Builder asks for it now (it names the proposal when there is one).
  question: z.string(),
  why_it_matters: z.string(),
  required: z.enum(INTAKE_REQUIRED),
  status: z.enum(INTAKE_STATUSES),
  value_summary: z.string(),
  source: z.enum(INTAKE_SOURCES).nullable(),
  evidence_ref: z.string(),
  asked: z.object({ count: z.number().int(), last_turn: z.number().int().nullable() }),
  proposable: z.boolean(),
  // What the evidence allows proposing now: a value when there is one ("" when only a draft can be offered), and why.
  proposal: z.object({ value: z.string(), reason: z.string() }).nullable(),
  // The colleague's latest decision on the item, when they made one.
  decision: z.object({ decision: z.enum(INTAKE_DECISIONS), by: z.string(), at: z.string() }).nullable(),
});
export type IntakeItem = z.output<typeof IntakeItem>;

// Derived on every read from the record, its files and the ledger; never stored.
export const IntakeState = z.object({
  items: z.array(IntakeItem),
  // The single item the Builder asks about next, if any.
  next: z.enum(INTAKE_ITEM_IDS).nullable(),
  // The items that still hold submission to SME review.
  open_for_submit: z.array(z.enum(INTAKE_ITEM_IDS)),
});
export type IntakeState = z.output<typeof IntakeState>;

// The JSON in skill_versions.raw. Loose: a key this build does not know is
// kept and written back unchanged, so no field is silently dropped.
export const SkillRecord = z.object({
  id: z.string().min(1),
  name: text(),
  kind: label("Orchestrator"),
  document_type: text(),
  description: text(),
  owner: text(),
  status: label("draft"),
  // The label people see ("1", "01", "1.0"), not the row's integer version.
  version: z.preprocess((value) => (value === null || value === undefined ? "1" : typeof value === "number" ? String(value) : value), z.string()),
  eval_passed: flag(false),
  eval_note: text(),
  approved_by: text(),
  // The sub skill version each routed section was published with (skills/subSkills.ts pinSubSkills), by section id.
  sub_skill_pins: z.record(z.string(), z.object({ skill_id: z.string(), version: z.string() })).optional(),
  // The Word template each published version renders real documents with, by version label ("1.0"). Kept across
  // new versions and restores: a document made from 1.0 still renders with 1.0's template after 2.0 is published.
  template_pins: z.record(z.string(), TemplatePin).optional(),
  // What a Word export does with the template's instruction text (INSTRUCTION_TEXT_SETTINGS). The owner sets it.
  instruction_text: instructionText(),
  // On a sub skill made for a section of an orchestration skill: that skill's id. While the orchestration skill
  // still names it, the sub skill is in its package (skills/subSkillPackage.ts): shown with it, and published with
  // it if not yet approved then.
  part_of: text(),
  suite_allowed: z.preprocess((value) => (value === undefined ? null : value), z.boolean().nullable()),
  suite_note: text(),
  suite_ran_at: text(),
  sections: list(SkillSection),
  department: text(),
  instructions: text(),
  guardrails: text(),
  criteria: text(),
  skill_type: label("orchestration"),
  model: text(),
  restrict_sources: flag(false),
  files: list(SkillFile),
  iterations: list(SkillIteration),
  testers: list(SkillTester),
  comments: list(SkillComment),
  feedback_revisions: z.array(FeedbackRevision).optional(),
  // The colleague's intake decisions (lib/intake.ts), append-only. Absent on older rows.
  intake_ledger: z.array(IntakeDecision).optional(),
  publication_document: text(),
  returned_by: text(),
  verbatim_text: text(),
  skill_markdown: text(),
  missing_fields: texts(),
  conversation_summary: text(),
  name_conflict: text(),
  duplicate_of: text(),
  do_not_use: text(),
  trigger_phrases: texts(),
  create_step: integer(1),
  template_tables: texts(),
  structuring_questions: texts(),
  audit_trail: list(AuditEntry),
  import_provenance: z.preprocess((value) => (value === undefined ? null : value), dict().nullable()),
}).loose();
export type SkillRecord = z.output<typeof SkillRecord>;

// What the browser reads for one skill: the record plus the chat and four derived fields.
// One section an orchestration skill hands to a sub skill, as its package shows it.
export const SubSkillPackageEntry = z.object({
  section_id: z.string(),
  heading: z.string(),
  skill_id: z.string(),
  // The sub skill's name, or its id when it no longer exists.
  name: z.string(),
  status: z.string(),
  version: z.string(),
  // Made for this skill, and published with it if not yet approved then. Otherwise a library sub skill.
  in_package: z.boolean(),
  // What the section is written from (skills/subSkills.ts subSkillExpectation); empty when it no longer exists.
  expectation: z.string(),
  // The sub skill's skill.md as it stands, without its document list, so the orchestration skill's testers and
  // reviewer read it with the skill they test. Only for a sub skill in the package or one already approved: a
  // library sub skill another creator is still drafting stays theirs.
  skill_markdown: z.string().default(""),
  // The file name its skill.md downloads as.
  artifact_name: z.string().default(""),
});
export type SubSkillPackageEntry = z.output<typeof SubSkillPackageEntry>;

export const SkillDetail = SkillRecord.extend({
  messages: z.array(SkillMessage).default([]),
  session_id: z.string().default(""),
  artifact_name: z.string().default(""),
  intake_missing: z.array(z.string()).default([]),
  // The intake state (lib/intake.ts), derived on read. The skill's owner and reviewers only.
  intake: IntakeState.optional(),
  // The model an SME tester's test runs use: the one the creator's latest test
  // document used. Empty until the creator generates one; then the default.
  tester_model: z.string().default(""),
  // The skill's current row version, for the owner on GET /api/skills/{id}; the value to send back as expected_row_version.
  row_version: z.number().int().optional(),
  // An orchestration skill's sub skills, by section (skills/subSkillPackage.ts).
  sub_skill_package: z.array(SubSkillPackageEntry).default([]),
  // On a sub skill in an orchestration skill's package: that skill's name. Empty otherwise.
  package_of_name: z.string().default(""),
});
export type SkillDetail = z.output<typeof SkillDetail>;

export const SkillSummary = z.object({
  id: z.string(),
  name: z.string(),
  meta: z.string(),
  status: z.string(),
  blocked: z.boolean(),
  testing_passed: z.boolean(),
  returned_by: z.string(),
  // "orchestration" or "sub", so a picker can offer only sub skills.
  skill_type: z.string(),
});
export type SkillSummary = z.output<typeof SkillSummary>;

export const SkillMatch = z.object({ id: z.string(), name: z.string(), description: z.string(), status: z.string(), owner: z.string() });
export type SkillMatch = z.output<typeof SkillMatch>;

export const SkillVersionSummary = z.object({
  version: z.number().int(),
  title: z.string(),
  status: z.string(),
  write_kind: z.string(),
  created_at: z.string(),
  created_by: z.string(),
});
export type SkillVersionSummary = z.output<typeof SkillVersionSummary>;

export const LibraryEntry = z.object({
  id: z.string(),
  name: z.string(),
  description: z.string(),
  document_type: z.string(),
  skill_type: z.string(),
  department: z.string(),
  version: z.string(),
  owner: z.string(),
  approved_by: z.string(),
  section_count: z.number().int(),
});
export type LibraryEntry = z.output<typeof LibraryEntry>;

// --- requests (field names unchanged from the previous API) ------------------

export const SkillSectionInput = z.object({ name: z.string(), content: z.string().default(""), metadata: dict().nullable().optional() });
export type SkillSectionInput = z.output<typeof SkillSectionInput>;

export const SkillCreateRequest = z.object({
  name: z.string(),
  kind: z.string().default("Orchestrator"),
  document_type: z.string().default(""),
  description: z.string().default(""),
  sections: z.array(SkillSectionInput).default([]),
  department: z.string().default(""),
  instructions: z.string().default(""),
  skill_type: z.string().default("orchestration"),
  model: z.string().default(""),
  import_provenance: dict().nullable().optional(),
});
export type SkillCreateRequest = z.output<typeof SkillCreateRequest>;

// Every field optional; PUT and PATCH are both partial (as before).
export const SkillUpdateRequest = z.object({
  name: z.string().optional(),
  document_type: z.string().optional(),
  description: z.string().optional(),
  sections: z.array(SkillSectionInput).optional(),
  department: z.string().optional(),
  instructions: z.string().optional(),
  guardrails: z.string().optional(),
  criteria: z.string().optional(),
  skill_type: z.string().optional(),
  restrict_sources: z.boolean().optional(),
  model: z.string().optional(),
  do_not_use: z.string().optional(),
  trigger_phrases: z.array(z.string()).optional(),
  create_step: z.number().int().optional(),
  structuring_questions: z.array(z.string()).optional(),
  verbatim_text: z.string().optional(),
  // "" returns to the default for each kind of document.
  instruction_text: z.enum(INSTRUCTION_TEXT_SETTINGS).optional(),
  // The skill's row version (SkillDetail.row_version) the caller's edit was made from. When present and no longer the
  // current one, nothing is written and the answer is 409 stale_skill; absent, the write is made on the current skill as
  // before.
  expected_row_version: z.number().int().min(0).optional(),
});
export type SkillUpdateRequest = z.output<typeof SkillUpdateRequest>;

// Record one intake decision (POST /api/skills/{skillId}/intake).
export const SkillIntakeDecisionRequest = z.object({
  item: z.enum(INTAKE_ITEM_IDS),
  decision: z.enum(INTAKE_DECISIONS),
  turn: z.number().int().min(0).optional(),
});
export type SkillIntakeDecisionRequest = z.output<typeof SkillIntakeDecisionRequest>;

export { FILE_KINDS, OWNER_FILE_KINDS, TESTER_FILE_KINDS } from "../skillFiles";
import { FILE_KINDS } from "../skillFiles";

// Change the role of an uploaded file (PATCH /api/skills/{skillId}/files/{fileId}). The stage follows from the role;
// one that is sent must agree with it.
export const SkillFileKindRequest = z.object({
  kind: z.enum(FILE_KINDS),
  stage: z.enum(["creation", "training", "validation", "testing"]).optional(),
});
export type SkillFileKindRequest = z.output<typeof SkillFileKindRequest>;

export const SkillTestersRequest = z.object({ emails: z.array(z.string()) });
// A new sub skill for one section of an orchestration skill, by the section's place in its section list.
export const SectionSubSkillRequest = z.object({ section_index: z.number().int().min(0) });
export const SectionSubSkillResponse = z.object({ skill: SkillDetail, sub_skill_id: z.string(), session_id: z.string() });
export const SkillCommentRequest = z.object({ body: z.string(), iteration_id: z.string().default(""), parent_id: z.string().default(""), page: z.number().int().default(0), section: z.string().default(""), section_id: z.string().default("") });
export const SkillCommentReplyRequest = z.object({ body: z.string(), status: z.string() });
export const SkillCommentStatusRequest = z.object({ status: z.string() });
export const SkillTestCompleteRequest = z.object({ verdict: z.string().default("") });
export const SkillVerdictRequest = z.object({ verdict: z.string() });
export const SkillPublicationRequest = z.object({ document_id: z.string().default("") });
export const SkillDecisionRequest = z.object({ decision: z.string() });
export const SkillIterationRequest = z.object({
  rules: z.string().default(""),
  guardrails: z.string().default(""),
  criteria: z.string().default(""),
  output: z.string().default(""),
  model: z.string().default(""),
  test_inputs: z.string().default(""),
  // With the document agents only: the answers to the skill's inputs for this run, and, to regenerate some
  // sections of an earlier document, that document's id and the sections to regenerate.
  answers: z.record(z.string(), z.string()).default({}),
  // The answers to the skill's structuring questions, by question.
  structuring: z.record(z.string(), z.string()).default({}),
  section_ids: z.array(z.string()).default([]),
  base_iteration: z.string().default(""),
  // The template file this run follows, when the run has more than one (SkillPreRun.templates).
  template: z.string().default(""),
  // With the document agents only: the input documents this run reads, by file name. None is all of them.
  input_files: z.array(z.string()).default([]),
});
export type SkillTestersRequest = z.output<typeof SkillTestersRequest>;
export type SkillCommentRequest = z.output<typeof SkillCommentRequest>;
export type SkillCommentReplyRequest = z.output<typeof SkillCommentReplyRequest>;
export type SkillCommentStatusRequest = z.output<typeof SkillCommentStatusRequest>;
export type SkillTestCompleteRequest = z.output<typeof SkillTestCompleteRequest>;
export type SkillVerdictRequest = z.output<typeof SkillVerdictRequest>;
export type SkillPublicationRequest = z.output<typeof SkillPublicationRequest>;
export type SkillDecisionRequest = z.output<typeof SkillDecisionRequest>;
export type SkillIterationRequest = z.output<typeof SkillIterationRequest>;

// Building the skill from the creator's input documents, template and finished output, with an optional note. No
// model means the skill's Builder model.
export const SkillFromExamplesRequest = z.object({ direction: z.string().default(""), model: z.string().default("") });
export type SkillFromExamplesRequest = z.output<typeof SkillFromExamplesRequest>;

// --- the feedback loop (DF-406) ---------------------------------------------

export const SkillFeedbackStateRequest = z.object({ feedback: z.enum(["new", "selected", "dismissed"]) });
// No comment ids means the comments the creator has marked selected.
export const SkillFeedbackIncorporateRequest = z.object({ comment_ids: z.array(z.string()).default([]), direction: z.string().default("") });
export const SkillFeedbackDecisionRequest = z.object({ decision: z.enum(["accept", "discard"]) });
export type SkillFeedbackStateRequest = z.output<typeof SkillFeedbackStateRequest>;
export type SkillFeedbackIncorporateRequest = z.output<typeof SkillFeedbackIncorporateRequest>;
export type SkillFeedbackDecisionRequest = z.output<typeof SkillFeedbackDecisionRequest>;

// Every tester comment on the skill in one list, with where it stands, and the revisions made from them.
export const SkillFeedbackItem = z.object({
  id: z.string(),
  tester_name: z.string(),
  tester_email: z.string(),
  // The tester's outcome for the skill ("Passed", "Needs revisions: ..."), empty until they record one.
  tester_verdict: z.string(),
  created_at: z.string(),
  iteration_id: z.string(),
  // The test document's number as the review page shows it (1-based), 0 when it is gone.
  document: z.number().int(),
  page: z.number().int(),
  section: z.string(),
  section_id: z.string(),
  body: z.string(),
  // The discussion status the creator sets when replying (open, resolved, outstanding).
  status: z.string(),
  feedback: z.enum(FEEDBACK_STATES),
  applied_in: z.string(),
  replies: z.number().int(),
});
export type SkillFeedbackItem = z.output<typeof SkillFeedbackItem>;
export const SkillFeedbackView = z.object({
  skill_id: z.string(),
  version: z.string(),
  comments: z.array(SkillFeedbackItem),
  revisions: z.array(FeedbackRevision),
});
export type SkillFeedbackView = z.output<typeof SkillFeedbackView>;

// The Skill Builder's test panel (server/skills/sample.ts sampleTestRun).
const SectionRef = z.object({ id: z.string(), heading: z.string() });
export const SkillTestRun = z.object({
  agents: z.boolean(),
  inputs: z.array(
    z.object({
      kind: z.literal("input"),
      key: z.string(),
      label: z.string(),
      question: z.string(),
      why: z.object({ fills: z.array(SectionRef), picksColumnOf: z.array(SectionRef), decides: z.array(SectionRef.extend({ oneOf: z.array(z.string()) })) }),
      answer: z.string().nullable(),
      skipped: z.boolean(),
    }),
  ),
  // The skill's structuring questions, keyed by their text, with this viewer's last answers.
  structuring: z.array(z.object({ kind: z.literal("structuring"), key: z.string(), question: z.string(), answer: z.string().nullable(), skipped: z.boolean() })),
  sections: z.array(z.object({ id: z.string(), heading: z.string(), kind: z.string() })),
  changes: z.object({ iterationId: z.string(), sections: z.array(z.string()), removed: z.array(z.string()), skillWide: z.array(z.string()) }).nullable(),
  // With the document agents configured, what the next run leaves out (video or unsupported files, files over the
  // 20 MiB the agents read) and the PDFs
  // already known to have no text layer, by file name, with the panel's note; null when there is nothing to say.
  // pagesCapped names those of them not all of whose pages are images, and pagesShown, in the same order, how many are.
  notes: z
    .object({
      excluded: z.array(z.string()),
      tooLarge: z.array(z.string()),
      noTextLayer: z.array(z.string()),
      pagesCapped: z.array(z.string()),
      pagesShown: z.array(z.string()),
      message: z.string(),
    })
    .nullable(),
});
export type SkillTestRun = z.output<typeof SkillTestRun>;

// DF-457: what the skill needs from the author before a test document and cannot settle itself: the inputs its
// sections take and the conditions they decide, its structuring questions, and what its text (and its sub skills')
// tells the writer to ask, each with an answer suggested from the run's input documents, and which template the
// run follows when it has more than one.
export const SkillPreRunRequest = z.object({
  test_inputs: z.string().default(""),
  // The inputs the test panel already holds, by key: an input answered there is not asked again.
  answers: z.record(z.string(), z.string()).default({}),
});
export type SkillPreRunRequest = z.output<typeof SkillPreRunRequest>;
export const SkillPreRunQuestion = z.object({
  id: z.string(),
  // "template" asks which of the run's templates to follow; "choice" names options the author may still go beyond.
  kind: z.enum(["choice", "text", "template"]),
  question: z.string(),
  options: z.array(z.string()),
  suggestion: z.string(),
  // Where the suggestion was found in the input documents or the test case; empty when it was not.
  source: z.string(),
  // The request input the answer is sent under (lib/sectionKinds.ts InputNeed.key); empty when the answer joins the
  // test case instead (a structuring question or one read from the skill's text).
  input_key: z.string().default(""),
  // Why the skill asks, for the author: the sections the answer fills or decides.
  why: z.array(z.string()).default([]),
});
export type SkillPreRunQuestion = z.output<typeof SkillPreRunQuestion>;
export const SkillPreRun = z.object({
  questions: z.array(SkillPreRunQuestion),
  // The templates this run may follow, by file name: the creator's for the owner, a tester's own for a tester.
  templates: z.array(z.string()),
  // Set when the skill's text could not be read for its questions; the skill's declared needs are still asked.
  note: z.string(),
});
export type SkillPreRun = z.output<typeof SkillPreRun>;

// --- readiness ----------------------------------------------------------------

export const SkillReadinessGap = z.object({ family: z.string(), where: z.string(), detail: z.string() });
export type SkillReadinessGap = z.output<typeof SkillReadinessGap>;

export const SkillReadinessFamily = z.object({ passed: z.number().int(), total: z.number().int() });
export type SkillReadinessFamily = z.output<typeof SkillReadinessFamily>;

// `ready` is the gate; `gap_count` is the progress meter. They are not
// interchangeable: the weighted composite barely moves while any family is
// still empty, which is correct for the decision it makes and misleading to
// watch.
export const SkillReadiness = z.object({
  score: z.number(),
  threshold: z.number(),
  ready: z.boolean(),
  sections: z.number().int(),
  gap_count: z.number().int(),
  families: z.record(z.string(), SkillReadinessFamily).default({}),
  gaps: z.array(SkillReadinessGap).default([]),
  summary: z.string(),
  enforced: z.boolean().default(false),
});
export type SkillReadiness = z.output<typeof SkillReadiness>;

// --- the Word export --------------------------------------------------------------

// GET /api/skills/{skillId}/iterations/{iterationId}/export?format=docx refuses a skill with no Word template with
// 409 and this code; the browser then builds the Word file itself.
export const SKILL_EXPORT_NO_TEMPLATE = "no_template";

export const SkillExportNoTemplate = z.object({
  error: z.object({ code: z.literal(SKILL_EXPORT_NO_TEMPLATE), message: z.string() }),
});
export type SkillExportNoTemplate = z.output<typeof SkillExportNoTemplate>;

// What a template export did, as JSON in the response header SKILL_EXPORT_REPORT_HEADER (percent-encoded):
// the template file used and how many the skill has (the most recent is used), whether the document was matched
// by its sections or, for a document written in one call, by the headings of its page, how many sections were
// written under a template heading, and the sections and template headings that matched nothing.
export const SKILL_EXPORT_REPORT_HEADER = "X-Template-Export";

export const SkillTemplateExportReport = z.object({
  template_file_id: z.string(),
  templates: z.number().int(),
  basis: z.enum(["sections", "page"]),
  matched: z.number().int(),
  unmatched_sections: z.array(z.string()),
  unmatched_headings: z.array(z.string()),
  // Set when the document was written without comments because the template's own comments part could not take
  // more: a reason code (comments_part_unreadable, comments_extended_part_unreadable).
  comments_skipped: z.string().optional(),
});
export type SkillTemplateExportReport = z.output<typeof SkillTemplateExportReport>;

// --- a section's sources ------------------------------------------------------------------------------------------

// GET /api/skills/{skillId}/sections/{sectionId}/sources (owner only): what one section declares as its sources, its
// source_mapping, and which of the skill's input uploads each matches today, read through the same matcher a test
// run uses (server/agents/request.ts resolveDeclaredSources). The owner edits both through PATCH /api/skills/{id}.
export const SkillSectionUpload = z.object({
  name: z.string(),
  kind: z.string(),
  // The declared **Sources:** values this file matches, and the source_mapping entries it matches.
  declared: z.array(z.string()),
  mapping: z.array(z.string()),
});
export type SkillSectionUpload = z.output<typeof SkillSectionUpload>;
export const SkillSectionSources = z.object({
  section_id: z.string(),
  heading: z.string(),
  // The section's kind. Only an evidence or extract section reads sources; for any other the lists are empty and
  // `reads_sources` is false.
  kind: z.string(),
  reads_sources: z.boolean(),
  declared: z.array(z.string()),
  source_mapping: z.array(z.string()),
  uploads: z.array(SkillSectionUpload),
  // The values that match none of the uploads, and what a run does then: "all" (the section draws on every upload),
  // "none" (it has no source), or null when some matched or nothing is declared.
  unmatched_declared: z.array(z.string()),
  unmatched_mapping: z.array(z.string()),
  fallback: z.enum(["all", "none"]).nullable(),
  note: z.string(),
});
export type SkillSectionSources = z.output<typeof SkillSectionSources>;

// GET /api/skills/{skillId}/example (owner only): the skill's output example (its first `training` file) read as
// sections, for the compare view's "against the output example". `sections` is empty, with a `note`, when the skill
// has no output example or it cannot be read as sections (a PDF, or a file with no headings).
export const SkillExampleSection = z.object({ heading: z.string(), text: z.string() });
export type SkillExampleSection = z.output<typeof SkillExampleSection>;
export const SkillExample = z.object({
  file: z.object({ id: z.string(), name: z.string() }).nullable(),
  sections: z.array(SkillExampleSection),
  note: z.string(),
});
export type SkillExample = z.output<typeof SkillExample>;
