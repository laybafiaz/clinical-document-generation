import { z } from "zod";
import { HttpError } from "../errors";

// The generation contract between this app and the docgen-agents service, version 1, as the agents define it in
// services/docgen-agents/shared/contract.py. That file is the authority; this one follows it. The request the
// web sends (GenerationRequest), the events the agents stream back (the envelope under customMetadata.docgen)
// and the body of a refusal before the stream starts. tests/agents/contract.test.ts pins the version and the
// limits below, so a change on either side shows up as a failing test rather than as a refused run.

export const CONTRACT = "docgen.generation";
export const CONTRACT_VERSION = "1";

// The most sections one request may carry: contract.py MAX_SECTIONS, equal to the readiness gate's cap.
export const MAX_SECTIONS = 2_000;
// contract.py MAX_SOURCES and MAX_INPUTS.
export const MAX_SOURCES = 500;
export const MAX_INPUTS = 50;
// contract.py MAX_INLINE_SOURCES and MAX_INLINE_TEXT_CHARS: the most inline sources one sample run carries, and the
// most characters of text all of them hold together. The agents' gate caps the body at 8 MB on top
// (shared/http_gate.py MAX_BODY_BYTES, mirrored as MAX_BODY_BYTES below).
export const MAX_INLINE_SOURCES = 20;
export const MAX_INLINE_TEXT_CHARS = 3_000_000;
// shared/http_gate.py MAX_BODY_BYTES: the largest request body the agents read.
export const MAX_BODY_BYTES = 8 * 1024 * 1024;

// The length limits on contract.py's text types (_Id, _Heading, _Expectation, _Note, _Input, _Mandatory), and
// on a condition's values and an extract section's rows. Python counts code points and JavaScript counts UTF-16
// units, so a string of characters outside the Basic Multilingual Plane is refused here a little earlier than
// there, never later.
// contract.py SectionPlan.sourceMapping max_length.
export const MAX_SOURCE_MAPPINGS = 20;
// contract.py MAX_SOURCE_LABELS: the most type labels one source carries in sourceLabels.
export const MAX_SOURCE_LABELS = 20;

export const LIMITS = {
  id: 256,
  heading: 500,
  expectation: 8_000,
  note: 2_000,
  input: 4_000,
  mandatoryText: 20_000,
  conditionValues: 20,
  rows: 200,
  // contract.py _Instructions: the document author's instructions for one document.
  instructions: 4_000,
  // contract.py GenerationRequest.skillInstructions (an _Expectation): the skill's rules.
  skillInstructions: 8_000,
  // contract.py _InlineTitle and _InlineText: an inline source's title and text, each at least one character.
  inlineTitle: 300,
  inlineText: 400_000,
} as const;

// contract.py _ID_PATTERN: no C0 or C1 control characters and no line or paragraph separators (U+2028, U+2029).
// Identifiers are what both services log, and a line break in one would let a caller forge a log line.
export const ID_PATTERN = new RegExp("^[^\\x00-\\x1f\\x7f-\\x9f\\u2028\\u2029]+$");

// contract.py _Id: stripped of surrounding whitespace, then 1 to 256 characters matching ID_PATTERN.
export const ContractId = z.string().trim().min(1).max(LIMITS.id).regex(ID_PATTERN);

// contract.py _PLAIN_TEXT_PATTERN: free text that may break lines and indent (tab, line feed, and a carriage
// return only as part of CRLF) and carries no other C0 or C1 control character and no line or paragraph
// separator (U+2028, U+2029).
export const PLAIN_TEXT_PATTERN = new RegExp("^(?:[^\\x00-\\x08\\x0b-\\x1f\\x7f-\\x9f\\u2028\\u2029]|\\r\\n)*$");
// contract.py _Instructions: the author's instructions, plain text of at most 4,000 characters.
export const Instructions = z.string().max(LIMITS.instructions).regex(PLAIN_TEXT_PATTERN);

// contract.py InlineSource: one source whose text a sample run carries in the request, as the Skill Builder sends a
// draft skill's uploaded files (they are not in the knowledge layer). Its id is also one of the request's sourceIds.
// The text is document content: never logged, and never echoed in an error.
export const InlineSource = z.strictObject({
  id: ContractId,
  title: z.string().min(1).max(LIMITS.inlineTitle).regex(PLAIN_TEXT_PATTERN),
  text: z.string().min(1).max(LIMITS.inlineText).regex(PLAIN_TEXT_PATTERN),
});
export type InlineSource = z.output<typeof InlineSource>;

// The document type a request carries: the skill's own type as a slug, open rather than a fixed list, so a type
// a skill defines de novo is carried through unchanged (request.ts documentTypeFor). The agents hold
// documentType to the same pattern under the shared routing rule; it is not stripped, as the web sends it
// already normalised.
export const DOCUMENT_TYPE_PATTERN = /^[a-z0-9][a-z0-9_]{0,63}$/;
export const DocumentType = z.string().regex(DOCUMENT_TYPE_PATTERN);

const Heading = z.string().max(LIMITS.heading);
const Expectation = z.string().max(LIMITS.expectation);
const Note = z.string().max(LIMITS.note);
const InputValue = z.string().max(LIMITS.input);
const Mandatory = z.string().max(LIMITS.mandatoryText);
// contract.py writes the optional fields as `X | None = None`: absent and null are the same.
const maybe = <S extends z.ZodType>(schema: S) => schema.nullable().optional();

// contract.py Principal: who asked. Recorded on the trace, never a source of permission in the agents.
export const Principal = z.strictObject({ userId: ContractId, persona: ContractId });
export type Principal = z.output<typeof Principal>;

// contract.py Condition: a section applies when an earlier field's value is one of these.
export const Condition = z.strictObject({
  field: ContractId,
  oneOf: z.array(Heading).min(1).max(LIMITS.conditionValues),
});
export type Condition = z.output<typeof Condition>;

export const SECTION_KINDS = ["evidence", "input", "fixed", "extract"] as const;
export type SectionKind = (typeof SECTION_KINDS)[number];

// contract.py _KIND_FIELDS: the fields each kind may carry, and _SOURCED_KINDS: the kinds that read sources.
const KIND_FIELDS: Record<SectionKind, readonly string[]> = {
  evidence: ["mandatoryText", "sourceMapping", "reviewTrigger"],
  input: ["inputKey"],
  fixed: ["fixedValue"],
  extract: ["table", "rows", "excludeRows", "column", "columnInput"],
};
const ALL_KIND_FIELDS = Object.values(KIND_FIELDS).flat();
const SOURCED_KINDS: ReadonlySet<SectionKind> = new Set(["evidence", "extract"]);

const SectionFields = z.strictObject({
  id: ContractId,
  heading: Heading.default(""),
  expectation: Expectation.default(""),
  skillId: maybe(ContractId),
  skillRev: maybe(ContractId),
  note: Note.default(""),
  kind: z.enum(SECTION_KINDS).default("evidence"),
  sources: z.array(ContractId).max(MAX_SOURCES).default([]),
  mandatoryText: maybe(Mandatory),
  // contract.py SectionPlan.sourceMapping: the sources the skill maps the section to, searched for alongside its
  // heading. They widen what is searched for, never which sources: `sources` stays the limit.
  sourceMapping: maybe(z.array(Heading).min(1).max(MAX_SOURCE_MAPPINGS)),
  // contract.py SectionPlan.reviewTrigger: when a person must review the section, as the skill states it.
  reviewTrigger: maybe(Note),
  inputKey: maybe(ContractId),
  fixedValue: maybe(InputValue),
  table: maybe(Heading),
  rows: maybe(z.array(Heading).min(1).max(LIMITS.rows)),
  excludeRows: maybe(z.array(Heading).max(LIMITS.rows)),
  column: maybe(Heading),
  columnInput: maybe(ContractId),
  appliesWhen: maybe(Condition),
});
type SectionFields = z.output<typeof SectionFields>;

const present = (value: unknown): boolean => value !== null && value !== undefined;

// The fields this section carries that its kind does not take: contract.py SectionPlan._kind_matches_fields.
function strayFields(section: SectionFields): string[] {
  const allowed = KIND_FIELDS[section.kind];
  const carried = ALL_KIND_FIELDS.filter((name) => present(section[name as keyof SectionFields]));
  if (section.sources.length && !SOURCED_KINDS.has(section.kind)) carried.push("sources");
  return carried.filter((name) => !allowed.includes(name)).sort();
}

// The fields this section's kind requires and it lacks.
function missingFields(section: SectionFields): string[] {
  if (section.kind === "input") return section.inputKey ? [] : ["inputKey"];
  if (section.kind === "fixed") return present(section.fixedValue) ? [] : ["fixedValue"];
  if (section.kind !== "extract") return [];
  const missing = section.table ? [] : ["table"];
  if (present(section.column) === present(section.columnInput)) missing.push("exactly one of column or columnInput");
  return missing;
}

function checkKind(section: SectionFields, ctx: z.RefinementCtx): void {
  const stray = strayFields(section);
  if (stray.length) ctx.addIssue({ code: "custom", message: `a '${section.kind}' section takes no ${stray.join(", ")}` });
  const missing = missingFields(section);
  if (missing.length) ctx.addIssue({ code: "custom", message: `a '${section.kind}' section takes ${missing.join(", ")}` });
  if (present(section.rows) && present(section.excludeRows)) {
    ctx.addIssue({ code: "custom", message: "an 'extract' section takes rows or excludeRows, not both" });
  }
}

// contract.py SectionPlan: one section to generate, its routing already resolved by the web.
export const SectionPlan = SectionFields.superRefine(checkKind);
export type SectionPlan = z.output<typeof SectionPlan>;
export type SectionPlanInput = z.input<typeof SectionPlan>;

// contract.py check_outline: ids are distinct (a unit's key is docId:sectionId) and a condition names only a
// field that comes before it, which also rules out a cycle.
function checkOutline(sections: SectionPlan[], ctx: z.RefinementCtx): void {
  const seen = new Set<string>();
  sections.forEach((section, index) => {
    if (seen.has(section.id)) {
      ctx.addIssue({ code: "custom", path: ["sections", index, "id"], message: "section id appears more than once" });
    }
    if (section.appliesWhen && !seen.has(section.appliesWhen.field)) {
      ctx.addIssue({
        code: "custom",
        path: ["sections", index, "appliesWhen", "field"],
        message: "depends on a field that does not come before it",
      });
    }
    seen.add(section.id);
  });
}

// contract.py GenerationRequest._inline_sources_belong_to_a_sample: inline sources only on a sample run, each id in
// sourceIds and none repeated, and their text within the total. A source is named by its position, never its text.
function checkInlineSources(
  request: { sample?: boolean; inlineSources?: InlineSource[] },
  sourceIds: ReadonlySet<string>,
  ctx: z.RefinementCtx,
): void {
  const sources = request.inlineSources ?? [];
  if (!sources.length) return;
  const issue = (message: string, index?: number) =>
    ctx.addIssue({ code: "custom", path: index === undefined ? ["inlineSources"] : ["inlineSources", index, "id"], message });
  if (request.sample !== true) issue("inline sources are allowed only on a sample run (sample: true)");
  const seen = new Set<string>();
  sources.forEach((source, index) => {
    if (!sourceIds.has(source.id)) issue("names a source not in sourceIds", index);
    if (seen.has(source.id)) issue("repeats an earlier inline source", index);
    seen.add(source.id);
  });
  const total = sources.reduce((sum, source) => sum + source.text.length, 0);
  if (total > MAX_INLINE_TEXT_CHARS) issue(`carry more than ${MAX_INLINE_TEXT_CHARS} characters of text in total`);
}

// contract.py GenerationRequest. Strict: the agents refuse a field this version does not know, and so does this.
export const GenerationRequest = z
  .strictObject({
    contractVersion: z.literal(CONTRACT_VERSION),
    documentType: DocumentType,
    documentId: ContractId,
    skillId: ContractId,
    skillVersion: ContractId,
    principal: Principal,
    sections: z.array(SectionPlan).min(1).max(MAX_SECTIONS),
    sourceIds: z.array(ContractId).max(MAX_SOURCES).default([]),
    // contract.py GenerationRequest.sourceLabels: each source's catalog type labels, keyed by one of sourceIds.
    sourceLabels: z
      .record(ContractId, z.array(Heading).max(MAX_SOURCE_LABELS))
      .default({})
      .refine((labels) => Object.keys(labels).length <= MAX_SOURCES, `at most ${MAX_SOURCES} sources`),
    // contract.py GenerationRequest.model and guardrails: the skill's model and guardrails, for a drafter.
    model: maybe(ContractId),
    guardrails: Expectation.default(""),
    // contract.py GenerationRequest.skillInstructions and instructions: the skill's rules, and the document
    // author's instructions for this document, for a drafter. Both default to "" there and are never null; the
    // web leaves them out when empty.
    skillInstructions: z.string().max(LIMITS.skillInstructions).optional(),
    instructions: Instructions.optional(),
    // contract.py GenerationRequest.sample: a run of a draft skill before it is published. It lifts the
    // published-version rule and nothing else. Strict: only a boolean, never a value that would coerce to one.
    // contract.py defaults it to false; the web leaves it out unless it is true, so a request for a published
    // document reads exactly as it did before the field.
    sample: z.boolean().optional(),
    // contract.py GenerationRequest.inlineSources: a sample run's sources, carried as text. Non-empty only on a
    // sample run, each id one of sourceIds and none repeated, at most MAX_INLINE_SOURCES and MAX_INLINE_TEXT_CHARS.
    // contract.py defaults it to []; the web sends it only on a sample run (the Skill Builder's test document).
    inlineSources: z.array(InlineSource).max(MAX_INLINE_SOURCES).optional(),
    inputs: z
      .record(ContractId, InputValue)
      .default({})
      .refine((inputs) => Object.keys(inputs).length <= MAX_INPUTS, `at most ${MAX_INPUTS} inputs`),
    // Required, and echoed on every event and log line of the run.
    correlationId: ContractId,
  })
  .superRefine((request, ctx) => {
    checkOutline(request.sections, ctx);
    const ids = new Set(request.sourceIds);
    for (const id of Object.keys(request.sourceLabels)) {
      if (!ids.has(id)) ctx.addIssue({ code: "custom", path: ["sourceLabels"], message: "names a source not in sourceIds" });
    }
    checkInlineSources(request, ids, ctx);
  });
export type GenerationRequest = z.output<typeof GenerationRequest>;
export type GenerationRequestInput = z.input<typeof GenerationRequest>;

// The request held to the contract, or a 422 that names the fields that were wrong and never their values (as
// contract.py _report does).
export function checkedRequest(request: GenerationRequestInput): GenerationRequest {
  const parsed = GenerationRequest.safeParse(request);
  if (parsed.success) return parsed.data;
  const fields = parsed.error.issues.map((issue) => issue.path.join(".") || "(request)");
  throw new HttpError(422, "invalid_generation_request", "The generation request is outside the contract.", { fields });
}

// contract.py published_version: a published skill version is major.minor from 1.0. Skill Studio labels drafts
// with a revision number ("1", "01", "02") and a publication "1.0", "1.1" (lifecycle.ts decideSkill).
export function publishedVersion(version: string): boolean {
  const match = /^(\d+)\.(\d+)$/.exec(version);
  return match !== null && Number(match[1]) >= 1;
}

// --- events -----------------------------------------------------------------------------------------------------

// The event types: contract.py UNIT, DONE, ERROR, and DELTA and CITATION, reserved for a model drafter.
export const EVENT_TYPES = ["unit", "done", "error", "delta", "citation"] as const;
export type EventType = (typeof EVENT_TYPES)[number];

// The key under an ADK event's customMetadata that holds the envelope: contract.py METADATA_KEY.
export const METADATA_KEY = "docgen";

const Data = z.record(z.string(), z.unknown());
const Count = z.number().int().min(0);

// The data of each type, as the agents' composer writes it. Loose: the agents may add a field without a new
// contract version, and this app reads only the fields named here.
export const UnitData = z.looseObject({ index: Count, total: Count, elapsedMs: z.number().optional(), unit: Data });
// composer.py _Steps.as_dict: per sub-agent, the calls it took, their time and how many failed, on done and on a
// stop. Optional and tolerant: steps that are missing or not in this shape read as absent and never refuse the
// event, since only the progress view reads them.
export const StepTotals = z.looseObject({ calls: Count, elapsedMs: z.number().min(0), failures: Count });
const Steps = z.record(z.string(), StepTotals).optional().catch(undefined);
export const DoneData = z.looseObject({
  documentId: z.string(),
  generated: Count,
  byStatus: z.record(z.string(), Count),
  partial: z.boolean(),
  steps: Steps,
});
export const ErrorData = z.looseObject({
  code: z.string().min(1),
  message: z.string(),
  nextSectionId: z.string().optional(),
  failedAgent: z.string().optional(),
  steps: Steps,
});

// contract.py envelope(): seq counts from 1 within a run with no gaps; correlationId is on every event but the
// refusal of a request too malformed to carry a valid one; traceId only when tracing is configured.
const EnvelopeBase = {
  contract: z.literal(CONTRACT),
  version: z.literal(CONTRACT_VERSION),
  runId: ContractId,
  seq: z.number().int().min(1),
  agent: ContractId,
  sectionId: ContractId.optional(),
  correlationId: ContractId.optional(),
  traceId: ContractId.optional(),
};

export const Envelope = z.discriminatedUnion("type", [
  z.looseObject({ ...EnvelopeBase, type: z.literal("unit"), data: UnitData }),
  z.looseObject({ ...EnvelopeBase, type: z.literal("done"), data: DoneData }),
  z.looseObject({ ...EnvelopeBase, type: z.literal("error"), data: ErrorData }),
  z.looseObject({ ...EnvelopeBase, type: z.literal("delta"), data: Data }),
  z.looseObject({ ...EnvelopeBase, type: z.literal("citation"), data: Data }),
]);
export type Envelope = z.output<typeof Envelope>;

// The body of a refusal before the stream starts (shared/http_gate.py): 400 or 422 with ContractError.as_body(),
// 413 with request_too_large; correlationId beside error when the request carried a valid one.
export const RefusalBody = z.looseObject({
  error: z.looseObject({
    code: z.string().min(1),
    message: z.string(),
    details: z.array(z.looseObject({ field: z.string(), problem: z.string() })).optional(),
  }),
  correlationId: ContractId.optional(),
});
export type RefusalBody = z.output<typeof RefusalBody>;

// --- the extraction contract --------------------------------------------------------------------------------------

// POST /extract (docgen-extract, versions 1 to 1.2): one PDF, Word or Excel file's text, images and charts, read by the agents. The
// request carries the file's bytes as base64; the answer its text (plain text, each page opened by a line exactly
// `[[page N]]`, paragraphs separated by blank lines, a heading on its own line), its raster images and, when asked,
// its pages rendered, and its charts' tables (already in `text`, each under a "Chart N: <title>" line). A Word file's
// text has no page markers and its headings start with "#". An Excel workbook (version 1.2) is read a sheet to a page:
// each sheet opens with `[[page N]]` (N its place in the workbook), then `# <sheet name>`, then its cells as one pipe
// table; `pages` is the sheet count. Refusals use the agents' error envelope (RefusalBody).
export const EXTRACT_CONTRACT = "docgen-extract";
// DECIDED: the web asks for the major ("1"), which every agents version answers, and reads the answer's "1", "1.1" or
// "1.2". Minor 1.1 added `metadata`; a "1" answer has none. Minor 1.2 added Excel workbooks: an agents build before it
// refuses one as unsupported_media_type, and the run names the file as unread.
export const EXTRACT_CONTRACT_VERSION = "1";
export const EXTRACT_RESPONSE_VERSIONS = ["1", "1.1", "1.2"] as const;
export const EXTRACT_MEDIA_TYPES = {
  pdf: "application/pdf",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
} as const;
export type ExtractMediaType = (typeof EXTRACT_MEDIA_TYPES)[keyof typeof EXTRACT_MEDIA_TYPES];
// DECIDED: the largest decoded file the web sends is 20 MiB, under the agents' own 25 MB: Cloud Run takes a request
// of at most 32 MiB over HTTP/1 and base64 adds a third, so a larger file would be refused before reaching the
// service. Then the pages the agents read (over it, 422 too_many_pages) and the most text they return. A workbook is
// held to its own bounds (over them, 422 workbook_too_large): 20 sheets, 5,000 rows and 200 columns with a value on
// a sheet, 2,000,000 cells in all.
export const EXTRACT_MAX_BYTES = 20 * 1024 * 1024;
export const EXTRACT_MAX_PAGES = 500;
export const EXTRACT_WORKBOOK_LIMITS = { sheets: 20, rows: 5_000, columns: 200, cells: 2_000_000 } as const;
export const EXTRACT_MAX_TEXT_CHARS = 3_000_000;
// The warnings the web acts on; others are kept and ignored.
export const EXTRACT_WARNINGS = { noTextLayer: "no_text_layer", textTruncated: "text_truncated", timeBudget: "time_budget", rendersCapped: "renders_capped" } as const;

const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;

export const ExtractImage = z.looseObject({
  page: z.number().int().min(0),
  index: z.number().int().min(0),
  kind: z.enum(["raster", "rendered"]),
  mime: z.enum(["image/png", "image/jpeg"]),
  width: z.number().int().min(0),
  height: z.number().int().min(0),
  bytes: z.string().regex(BASE64),
});
export type ExtractImage = z.output<typeof ExtractImage>;

// The contract names a chart's table without fixing its shape: read as text, or as rows of cells.
const Cell = z.union([z.string(), z.number(), z.boolean(), z.null()]);
export const ExtractChart = z.looseObject({
  page: z.number().int().min(0).optional(),
  title: z.string(),
  table: z.union([z.string(), z.array(z.array(Cell))]),
});
export type ExtractChart = z.output<typeof ExtractChart>;

// What the file says about itself (version 1.1): never authoritative, so it only ever proposes. A PDF has the
// information dictionary's strings, `page_count`, `encrypted`, `form_fields`, `has_toc` and `toc` (at most 200
// entries); a Word file has its core properties and `headings` (at most 500); a workbook (1.2) has its core properties,
// `page_count` (its sheets), `has_toc` and `toc`, a level-1 entry per sheet naming it and its page. Dates are ISO 8601 when the agents
// could parse them, else as written. Every field is optional, and a metadata object that does not fit is dropped
// rather than failing the extraction, because the text and images are what a test run needs.
// An outline entry's `page` is null when it points nowhere in the file (an external link or no destination). A list
// keeps the entries that fit and drops the ones that do not, so one odd entry never costs the rest.
const TocEntry = z.looseObject({ level: z.number().int().min(0), title: z.string(), page: z.number().int().min(0).nullable() });
const DocHeading = z.looseObject({ level: z.number().int().min(0), style: z.string(), text: z.string() });
const keepValid = <T extends z.ZodType>(entry: T, max: number) =>
  z
    .array(entry.nullable().catch(null))
    .max(max)
    .transform((items) => items.filter((item): item is NonNullable<typeof item> => item !== null));

export const ExtractMetadata = z.looseObject({
  title: z.string().optional(),
  author: z.string().optional(),
  subject: z.string().optional(),
  keywords: z.string().optional(),
  creator: z.string().optional(),
  producer: z.string().optional(),
  category: z.string().optional(),
  last_modified_by: z.string().optional(),
  revision: z.number().int().min(0).optional(),
  creation_date: z.string().optional(),
  modification_date: z.string().optional(),
  page_count: z.number().int().min(0).optional(),
  encrypted: z.boolean().optional(),
  form_fields: z.number().int().min(0).optional(),
  has_toc: z.boolean().optional(),
  toc: keepValid(TocEntry, 200).optional(),
  headings: keepValid(DocHeading, 500).optional(),
});
export type ExtractMetadata = z.output<typeof ExtractMetadata>;

export const ExtractResponse = z.looseObject({
  contract: z.literal(EXTRACT_CONTRACT),
  version: z.enum(EXTRACT_RESPONSE_VERSIONS),
  fileName: z.string(),
  mediaType: z.enum([EXTRACT_MEDIA_TYPES.pdf, EXTRACT_MEDIA_TYPES.docx, EXTRACT_MEDIA_TYPES.xlsx]),
  pages: z.number().int().min(0),
  text: z.string().max(EXTRACT_MAX_TEXT_CHARS),
  truncated: z.boolean(),
  images: z.array(ExtractImage),
  charts: z.array(ExtractChart),
  warnings: z.array(z.string()),
  metadata: ExtractMetadata.optional().catch(undefined),
});
export type ExtractResponse = z.output<typeof ExtractResponse>;
