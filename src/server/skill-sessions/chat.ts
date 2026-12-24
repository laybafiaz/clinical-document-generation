// One Skill Creator chat turn: a single structured-output Gemini call.
//
// No ADK here: this module sends one request per turn directly through
// GenAI.generate() with an explicit JSON schema, and never writes
// session_events.
//
// The system prompt is composed from the conduct layers (server/conduct/compose.ts): governance, the Builder's
// conduct, the output format below (field semantics, not conduct), the skill's own rules, then the turn with the
// explicit intake state. The turn the model returns is structured (turn.ts): the service owns the question the reply
// ends with, and an authoritative change the colleague did not ask for is held for their yes (confirm.ts).
import { randomBytes } from "node:crypto";
import { z } from "zod";
import type { Deps } from "../deps";
import type { ObjectStore } from "../data/gcs";
import { HttpError } from "../errors";
import { GenAIError, textPart, bytesPart, type Part } from "../genai/vertex";
import { requireChatModel } from "../genai/models";
import { composePrompt, promptVersionFor } from "../conduct/compose";
import { mergeGuardrails, applyAnswers, intakeOf, INTAKE, templateStance, warmTemplateMapping } from "../skills/intake";
import { rememberedMap } from "../render/templateMapping";
import { bumpMinorVersion, NEEDS_NEW_VERSION, recordEvent, samePrincipal, skillDefinitionChanged } from "../skills/lifecycle";
import { applyIntakeDecision, persistSkill } from "../skills/service";
import { missingRequired, nameTaken } from "../skills/validate";
import { composeMarkdown, creatorFiles, handSections, readMessages, sectionAnchor, withoutDocumentList } from "../skills/workspace";
import type { IntakeState, SkillMessage, SkillRecord, SkillSection, TurnBuild, TurnPendingConfirmation, TurnSuggestion } from "../../shared/api/skills";
import { isUntitled, lastBuilderReply, lastChatLine, latestDecisions, mappedTemplate, MAX_ASKS, notTemplateNote, promptBlock, runGate, SPREADSHEET_NAME, type IntakeHints } from "../../lib/intake";
import { answerableReplies, CARD_ANSWER } from "../../lib/cardAnswers";
import { lapseStaleHolds, requireCurrent, StaleHoldRefusal } from "./staleHolds";
import { lastRunLine } from "./runSummary";
import { DECLARATION_LIMITS, SECTION_KINDS, readOutline, subSkillLinkProblem } from "../../lib/sectionKinds";
import { acceptedPhrase, applyChange, applyIntakeDelta, confirmationAsk, holdChanges, pendingChanges, roleFile, roleNow, ROLE_KIND, workbookTemplateNotes, type ApplyHooks, type HeldChange } from "./confirm";
import { cleanDocumentType, DOCUMENT_TYPE_CHANGE, keysOf, mentionsSection, nameKey } from "./guards";
import { alignToTemplate, draftFromDocuments, type SkillBuilderTurn as OfflineTurn } from "./offline";
import { applyFileRoles, unbindGuessedTemplate, formatSourceExcerpts, inlineAttachments, mentionNotes, resolveUserText, sourceExcerpts, TEMPLATE_UNCLEAR } from "./sources";
import { BUILD_ACTION, BuildFailure, buildProposalText, buildRuns, exampleSet, exampleText, proposeBuild, writeBuild, type BuildProposal, type ExampleText } from "../skills/fromExamples";
import { fallbackReply, keepsReask, repairNotes, validateTurn, withoutStrayQuestions, TURN_TEXT_FIELDS, type CheckedTurn, type TurnFacts } from "../conduct/validateTurn";
import { affirmsAsk, checkTurn, emptyTurnV2, planQuestion, readAnswer, readTurnV2, replyText, withoutSecondQuestion, TURN_V2_FIELDS, TURN_V2_PARSE, type SuggestionEntry, type TurnCode, type TurnV2 } from "./turn";

// A turn as the model returns it: the offline draft's shape, with section metadata, the sections it asks to remove and
// the structured fields of turn.ts. Offline drafts never set `removed` or the structured fields.
export type SkillBuilderTurn = Omit<OfflineTurn, "sections"> & {
  sections: Array<{ name: string; content: string; metadata?: Record<string, unknown> }>;
  removed?: string[];
  // The document type the Builder proposes (optional: an offline draft sets none).
  document_type?: string;
  // Model turns only: what the colleague said each attached file is, and whether they asked for the skill from them.
  file_roles?: Array<{ file: string; role: "output" | "input" | "template" }>;
  build_from_examples?: boolean;
} & Partial<TurnV2>;

export const RECENT_MESSAGE_LIMIT = 6;

// How to fill the JSON turn: the skill.md template, what each field means, the section metadata and the structured
// fields. Field semantics only. How the Builder behaves is its conduct layer (server/conduct/layers/builder.md); this
// text sits beside it in the composed prompt, outside the fenced skill rules and turn.
export const TURN_FORMAT = `Extract and refine the skill from what the colleague actually said: name, purpose,
source/omission rules, outline, and any wording that must stay verbatim. Return one JSON turn.

skill_markdown is the skill a document-generation model will follow. It is not a chat summary.
Once they have described the document, write a complete file. Keep the id and status from the
current draft. The service rewrites front matter, so do not invent a new id.

## Purpose
One short paragraph: what document this skill produces and who it is for.

## Rules
The limits the colleague stated. Name the allowed sources. Say that promotional material is
not a source. Say that a fact missing from the named sources is omitted, not inferred or rounded.

## 1. Section title {#section-id}
**Expectation:** What this section of the finished document must contain.
**Sources:** The document types allowed for this section.
**If missing:** What to do when that source is not in the packet. Usually omit the claim.

Add one numbered section for every part of the document they described. You may design
section structure from their request. Do not invent clinical content.

The fields:
- assistant_message: the reply to the colleague. When you ask a question, it is the question in asks. Do not write
  a question asking them to confirm a pending_confirmations entry: the service adds that question.
- name: a short name they implied. Leave empty if they have not named the skill.
- department: leave this as it already is.
- description: one sentence naming the document this skill produces. Once it is set, a change the colleague did
  not ask for is held for their confirmation.
- instructions: the source and omission rules, not a repeat of the chat. Copy the saved rules forward unless the
  colleague is describing or changing the skill's source or omission rules; a message about one section is not that.
- do_not_use: what the skill must not do or is not for, in the colleague's words, when they answer the "should
  not do" question. If they say there is nothing, leave it empty. Copy it forward once it is set.
- document_type: the kind of document this skill produces, in the words people use for it ("Nonclinical Overview",
  "Quality Overall Summary", "Protocol"), a short name and not a sentence. Propose it as soon as the conversation
  makes the document clear, and say so in assistant_message so they can correct it. The authoritative state shows
  the current document_type: when it is already set, copy the saved value forward unless they asked you to change
  it; to propose a different one, use pending_confirmations.
- skill_type: copy it from the state. They choose it with the Orchestrator | Sub skill switch, not in the chat.
- sections: the sections you are adding or changing. Each content field holds Expectation, Sources, and If missing.
  The service merges them into the saved sections by name, so a section you leave out is kept as it is, with
  its content and metadata. Return a section only to add it or change it. A section you return keeps its
  saved metadata unless you set "metadata" on it.
- removed: the names of sections the colleague asked to delete. Only a name listed here removes a section;
  leaving a section out of "sections" never does. Removing a section the colleague did not ask to delete is
  held for their confirmation.
- A section whose metadata has "sub_skill" is written by that sub skill, and its details live there: keep its
  content empty, write only its heading in skill_markdown, and change its details in the sub skill's own chat.
- verbatim_text: wording they said must appear unchanged. Copy it character for character.
- file_roles: when the colleague says what an attached file is, one entry per file they mean: {"file": the file's
  name exactly as the state's files list it, "role": "output" (a finished example of the document), "input" (a
  source document it was written from) or "template"}. Leave it empty when they said nothing about the files. A role
  their message does not state for that file is held for their confirmation, and a role they chose themselves stays.
- build_from_examples: true only when they ask you to make the skill from the attached files; false otherwise. The
  service then works the skill out from the files and offers it for their yes; nothing is written before.
- missing_fields: copy the saved value forward. The service recomputes it from the saved skill state.

## Section metadata
A saved section may carry "metadata", shown in the authoritative state. Leave it out to keep what is there.
Set it only when the colleague asks for the section to be filled differently. When you set it, give every key
the section should keep: the keys you send replace its kind, input_key, question, fixed_value, applies_when,
source_mapping and human_review_trigger. Use only these keys.
- An input section, so the author is asked for the value: {"kind": "input", "input_key": "study_phase",
  "question": "Which study phase is this?"}
- A condition, so the section applies only when an earlier input section has one of the values (a decision
  tree). field is the id of that earlier section, its name in lower case with dashes, and it must come
  before this one: {"applies_when": {"field": "study-phase", "one_of": ["Phase 3"]}}
- A source mapping, naming where the section is drawn from: {"source_mapping": [{"source": "Clinical study report"}]}
- A fixed section, the same text every time: {"kind": "fixed", "fixed_value": "Confidential"}
- A review trigger, when a person must check the section: {"human_review_trigger": "Any dose change"}
Do not invent sources or values the colleague did not give. A change to a saved section's kind or condition
that the colleague did not ask for is held for their confirmation.

## The structured fields
Item ids are the ids in the intake state: document_type, template, purpose, outline, section_rules,
section_sources, author_inputs, conditions, output_example, guardrails, does_not_do, name, test_inputs.
- intake_delta: what this turn learned, one entry per intake item: {"item", "status", "value_summary",
  "evidence": {"kind", "ref"}}. status is "answered" (the colleague gave it), "proposed" (you propose it from the
  evidence), "declined" (the colleague chose to leave it out) or "not_applicable" (the colleague said it does not
  apply). evidence.kind is "user_turn" with ref their words, "file" with ref the file name, or "metadata" with
  ref the file whose properties you read. Record "declined" or "not_applicable" only from the colleague's words.
- asks: the question the reply ends with, tied to one intake item: {"item", "question", "why_it_matters"}. At most
  two entries, both about the same item, and never an item listed under "Do not ask about these". Leave it
  empty when nothing needs asking.
- suggestions: proposals you can make from the evidence, each with its reason: {"target" (an item id or a section
  name), "proposal", "reason", "evidence_ref" (the file name or their words), "requires_confirmation"}.
  While the intake state lists items you can propose, give at least one of those proposals here, and give every
  entry in asks its why_it_matters.
- pending_confirmations: changes to authoritative fields you want the colleague to confirm, not applied until they
  say yes: {"field", "from", "to", "reason"}. field is "document_type", "name", "template" (to: the file name),
  "restrict_sources" (to: "true" or "false") or "remove_section" (from: the section name).
- input_declarations: a value the skill must ask its document author for before drafting. Propose one whenever the
  colleague describes such a prompt, in any words ("ask the author for the batch number", "the author tells us the
  study phase"): {"section", "input_key", "question", "applies_when" (optional), "after" (optional)}. section is the
  section that holds the answer: a saved section's name, or a short new name. input_key is a short snake_case id.
  question is what the author will read. applies_when ({"field", "one_of"}) is only for a question that is itself
  asked only sometimes. after is the name of the saved section a new one should follow, when the colleague says where
  it goes. The service holds each one for the colleague's yes; on their yes the section becomes an input section, and
  a new one goes after the section named in after, or else before the first evidence section. Do not also set kind or
  input_key on that section in sections.
- A section that applies only for some answers ("if the product is sterile, include section 7"): set applies_when on
  that section's metadata in sections, with field the declared section's id (its name in lower case with dashes).
  When the declared section is new, the condition is held with the declaration and applied after it.
- structuring_questions: questions the skill must put to its author that do not fill one section ("Is this an
  amendment?"). Propose them whenever the colleague describes one. They join the skill's questions on the colleague's
  yes; a question the skill already asks is not added again.`;

// The former name of the format text, kept for callers that pin it.
export const INSTRUCTION = TURN_FORMAT;

// The metadata keys the model may author. Anything else a section carries (an extract section's table and
// column, say) is kept by the service and never rewritten from a turn. The bounds are the contract's.
const SectionMetadataSchema = z.object({
  kind: z.enum(SECTION_KINDS).optional(),
  input_key: z.string().max(DECLARATION_LIMITS.id).optional(),
  // An input section's question, as the author reads it.
  question: z.string().max(DECLARATION_LIMITS.heading).optional(),
  fixed_value: z.string().max(DECLARATION_LIMITS.input).optional(),
  applies_when: z
    .object({
      field: z.string().max(DECLARATION_LIMITS.id),
      one_of: z.array(z.string().max(DECLARATION_LIMITS.heading)).max(DECLARATION_LIMITS.conditionValues),
    })
    .optional(),
  source_mapping: z.array(z.object({ source: z.string().max(DECLARATION_LIMITS.heading) })).max(DECLARATION_LIMITS.sourceMappings).optional(),
  human_review_trigger: z.string().max(DECLARATION_LIMITS.heading).optional(),
});
const METADATA_KEYS = Object.keys(SectionMetadataSchema.shape);

const SectionDraftSchema = z.object({
  name: z.string().default(""),
  content: z.string().default(""),
  metadata: SectionMetadataSchema.optional(),
});

const SkillBuilderTurnBase = z.object({
  assistant_message: z.string(),
  skill_markdown: z.string().default(""),
  name: z.string().default(""),
  department: z.string().default(""),
  description: z.string().default(""),
  instructions: z.string().default(""),
  skill_type: z.string().default(""),
  document_type: z.string().default(""),
  sections: z.array(SectionDraftSchema).default([]),
  removed: z.array(z.string()).default([]),
  verbatim_text: z.string().default(""),
  guardrails: z.string().default(""),
  criteria: z.string().default(""),
  do_not_use: z.string().default(""),
  missing_fields: z.array(z.string()).default([]),
  file_roles: z.array(z.object({ file: z.string(), role: z.enum(["output", "input", "template"]) })).default([]),
  build_from_examples: z.boolean().default(false),
});

// The turn as the model is asked for it, structured fields included.
const SkillBuilderTurnSchema = SkillBuilderTurnBase.extend(TURN_V2_FIELDS);
// The turn as a reply is parsed: the skill fields strictly (a mismatch fails the turn, as before), the structured
// fields entry by entry in readTurnV2, so a malformed entry is dropped and never fails it.
const SkillBuilderTurnParse = SkillBuilderTurnBase.extend(TURN_V2_PARSE);

// Strips every "default" keyword zod's JSON Schema emits for a field with
// .default(...): Vertex's responseJsonSchema documents a subset of JSON
// Schema that does not include it, so a schema carrying it is invalid there.
function withoutDefaults(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(withoutDefaults);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .filter(([key]) => key !== "default")
        .map(([key, item]) => [key, withoutDefaults(item)]),
    );
  }
  return value;
}

// The response schema Gemini is given for structured output. The ADK derived
// this from the pydantic SkillBuilderTurn; here it is built once from the
// zod twin of that model.
const rawTurnSchema = z.toJSONSchema(SkillBuilderTurnSchema) as Record<string, unknown>;
delete rawTurnSchema.$schema;
export const TURN_JSON_SCHEMA: Record<string, unknown> = withoutDefaults(rawTurnSchema) as Record<string, unknown>;

const UNTITLED_EXACT = new Set(["untitled skill", "untitled-skill"]);

// The only copy a failed turn shows in the product (a 504 keeps the previous
// backend's timeout message). The model's reply, an upstream error and a
// storage error never reach the browser; the server log gets one
// reason-coded line instead (logTurnFailure).
const UNAVAILABLE = "The assistant is unavailable right now.";
const TOO_SLOW = "The model took too long to respond.";

export type TurnFailureReason = "empty_reply" | "invalid_json" | "schema_mismatch" | "storage_read" | "model_error";

interface Upstream {
  status: number;
  // The upstream error's class (upstreamErrorClass), never its message: an upstream message can carry a project id,
  // a resource path or a piece of the request.
  error_class: string;
}

// The class of an upstream failure, as a fixed name: GenAIError for the model client's own refusals, the error's name
// when it is a plain identifier (TypeError, AbortError, TimeoutError), else "unknown". Never the message.
export function upstreamErrorClass(error: unknown): string {
  if (error instanceof GenAIError) return "GenAIError";
  if (error instanceof Error && /^[A-Z][A-Za-z]{0,39}$/.test(error.name)) return error.name;
  return "unknown";
}

// One structured line per failure: where, which skill and model, and why;
// for a model_error also the upstream status and error class. Never the user's
// text, the prompt, attachments, the model's reply or an upstream message.
function logTurnFailure(at: string, skillId: string, model: string, reason: TurnFailureReason, upstream?: Upstream): void {
  console.error(JSON.stringify({ at, skillId, model, reason, ...(reason === "model_error" ? upstream : {}) }));
}

export class ChatTurnError extends HttpError {
  constructor(
    status: number,
    message: string,
    code: string = "assistant_unavailable",
    // Set when runTurn has already logged this failure under that reason.
    readonly reason?: TurnFailureReason,
  ) {
    super(status, code, message);
  }
}

// runTurn's failures: logged once here, shown as the fixed copy.
function turnFailure(skillId: string, model: string, reason: TurnFailureReason, upstream?: Upstream): ChatTurnError {
  logTurnFailure("skill-sessions/chat.runTurn", skillId, model, reason, upstream);
  if (upstream?.status === 504) return new ChatTurnError(504, TOO_SLOW, "assistant_unavailable", reason);
  return new ChatTurnError(502, UNAVAILABLE, "assistant_unavailable", reason);
}

// What a turn's prompt knows besides the skill and the chat: the intake hints (a document type the colleague's
// message names) and the proposals the colleague has just accepted.
export interface TurnExtras {
  hints?: IntakeHints;
  accepted?: string[];
  // The proposals the colleague accepted that could not be applied (never shown to the model as applied).
  refused?: string[];
  // A repair call: what the turn's first reply got wrong, in plain words (conduct/validateTurn.ts repairNotes).
  repair?: string[];
  // When the turn's budget runs out (Date.now() time): the model call's timeout is what is left of it then, after the
  // reads before the call, and no call is made with less than MIN_REPAIR_MS left.
  deadline?: number;
}

// Authoritative business state. Not a transcript dump. `intake` is each intake item's status and what settles it;
// the prompt's intake block (lib/intake.ts promptBlock) says what to confirm, propose, ask next and never ask again.
export function structuredSkillState(skill: SkillRecord, messages: readonly SkillMessage[] = [], hints: IntakeHints = {}): Record<string, unknown> {
  return {
    name: skill.name,
    description: skill.description,
    instructions: skill.instructions,
    skill_type: skill.skill_type,
    sections: skill.sections.map((item) => ({
      name: item.name,
      content: item.content,
      ...(item.metadata && Object.keys(item.metadata).length ? { metadata: item.metadata } : {}),
    })),
    verbatim_text: skill.verbatim_text,
    document_type: skill.document_type,
    do_not_use: skill.do_not_use,
    structuring_questions: [...skill.structuring_questions],
    intake: intakeOf(skill, messages, hints).items.map((item) => ({ id: item.id, status: item.status, value_summary: item.value_summary })),
    guardrails: skill.guardrails,
    criteria: skill.criteria,
    missing_fields: [...skill.missing_fields],
    files: creatorFiles(skill)
      .filter((item) => item.name)
      .map((item) => ({ name: item.name, kind: item.kind ?? "" })),
  };
}

export function recentMessages(skill: SkillRecord, messages: SkillMessage[], userText: string): SkillMessage[] {
  void skill;
  let history = messages;
  // The colleague's current message, already saved (a retry), even with a test run's line after it.
  const last = lastChatLine(history);
  if (last && last.role === "user" && last.text === userText) {
    history = history.filter((message) => message !== last);
  }
  return history.slice(-RECENT_MESSAGE_LIMIT);
}

// Layer 2: the skill's own rules, as the colleague has set them so far.
export function skillRules(skill: SkillRecord): string {
  const parts: [string, string][] = [
    ["Guardrails", skill.guardrails],
    ["Source and omission rules", skill.instructions],
    ["What this skill does not do", skill.do_not_use],
    ["Wording that must stay verbatim", skill.verbatim_text],
  ];
  return parts
    .filter(([, value]) => value.trim())
    .map(([title, value]) => `${title}:\n${value.trim()}`)
    .join("\n\n");
}

// The Builder's system prompt: governance, the Builder's conduct, the output format (instruction text outside the
// fences, below the conduct), the skill's rules, then the turn.
export function buildInstruction(skill: SkillRecord, turnContext: string): string {
  return composePrompt("builder", skillRules(skill), turnContext, TURN_FORMAT).text;
}

// Layer 3: the turn. The authoritative state with the intake block, the summary and draft, the recent messages, the
// excerpts, what the colleague just accepted, and their message.
export function buildTurnContext(skill: SkillRecord, messages: SkillMessage[], userText: string, excerpts: string, extras: TurnExtras = {}): string {
  const recent = recentMessages(skill, messages, userText);
  const draft = skill.skill_markdown.trim() || composeMarkdown(skill);
  const lines: string[] = [
    "Structured skill state (authoritative):",
    JSON.stringify(structuredSkillState(skill, messages, extras.hints)),
    "",
    promptBlock(intakeOf(skill, messages, extras.hints)),
    "",
    "Conversation summary (context aid, not a source of new requirements):",
    skill.conversation_summary.trim() || "(none yet)",
    "",
    "Current skill.md:",
    draft,
    "",
    "Recent messages:",
  ];
  if (recent.length) {
    lines.push(...recent.map((item) => `- ${item.role}: ${item.text}`));
  } else {
    lines.push("(none)");
  }
  // The last test run from the chat: its counts by status and open decisions, never the document's text.
  const lastRun = lastRunLine(messages);
  if (lastRun) lines.push("", "The last test run (counts and open decisions only):", lastRun);
  lines.push("", "Attached source excerpts (you have read this text):", excerpts);
  if (extras.accepted?.length) {
    lines.push("", "The colleague just accepted these proposals (they are already applied where the service could apply them):", ...extras.accepted.map((item) => `- ${item}`));
  }
  if (extras.repair?.length) {
    lines.push("", "Your last reply to this message broke these rules. Return the whole turn again with these changes:", ...extras.repair.map((item) => `- ${item}`));
  }
  lines.push(
    "",
    "Current user message:",
    userText,
    "",
    "Update the skill from the current message, the excerpts, and the authoritative state.",
    "If excerpts are present, draft the recipe from that sample. Do not invent clinical facts.",
  );
  return lines.join("\n");
}

function clip(text: string, limit: number): string {
  const cleaned = text.trim();
  if (cleaned.length <= limit) return cleaned;
  return `${cleaned.slice(0, limit - 3)}...`;
}

function namedSummary(skill: SkillRecord): string {
  const name = skill.name.trim();
  if (!name || UNTITLED_EXACT.has(name.toLowerCase())) return "";
  return `Name: ${name}`;
}

function purposeSummary(skill: SkillRecord): string {
  const purpose = skill.description.trim();
  return purpose ? `Purpose: ${purpose}` : "";
}

function rulesSummary(skill: SkillRecord): string {
  const rules = skill.instructions.trim();
  return rules ? `Rules: ${clip(rules, 220)}` : "";
}

function sectionsSummary(skill: SkillRecord): string {
  const titles = skill.sections.map((item) => item.name.trim()).filter(Boolean);
  return titles.length ? `Sections: ${titles.slice(0, 12).join(", ")}` : "";
}

function missingSummary(skill: SkillRecord): string {
  return skill.missing_fields.length ? `Missing: ${skill.missing_fields.join(", ")}` : "";
}

function exchangeSummary(messages: SkillMessage[]): string[] {
  const lines: string[] = [];
  for (const item of messages.slice(-2)) {
    const text = item.text.trim();
    if (!text) continue;
    const role = item.role === "user" ? "User" : "Assistant";
    lines.push(`${role}: ${clip(text, 140)}`);
  }
  return lines;
}

// Checkpoint derived from structured state plus the last exchange. Not raw history.
export function refreshConversationSummary(skill: SkillRecord, messages: SkillMessage[]): string {
  const parts = [namedSummary(skill), purposeSummary(skill), rulesSummary(skill), sectionsSummary(skill), missingSummary(skill)].filter(
    (part) => part.length > 0,
  );
  parts.push(...exchangeSummary(messages));
  skill.conversation_summary = parts.length ? parts.join(" | ") : "New skill session";
  return skill.conversation_summary;
}

// The reply when the name the turn proposed belongs to another skill: the name was not used, so the reply drops
// any sentence that names the skill by it and says so first, as the page's own notice does.
export function withNameConflict(message: string, proposed: string, existing: string): string {
  const name = proposed.trim().toLowerCase();
  const kept = message
    .split(/\n+/)
    .map((paragraph) =>
      paragraph
        .split(/(?<=[.!?])\s+/)
        .filter((sentence) => !sentence.toLowerCase().includes(name))
        .join(" ")
        .trim(),
    )
    .filter(Boolean)
    .join("\n\n");
  const notice = `A skill named "${existing || proposed}" already exists, so I kept this skill's name as it was. What would you like to call it instead?`;
  return kept ? `${notice}\n\n${kept}` : notice;
}

const purposeWords = (text: string): string[] =>
  text.toLowerCase().replace(/[^a-z0-9\s]+/g, " ").split(/\s+/).filter(Boolean);

// Another skill the creator can see (their own, or a published one) whose purpose reads the same as this one's:
// the same words, or nearly all of them shared.
export function samePurpose(records: readonly SkillRecord[], skill: SkillRecord): SkillRecord | undefined {
  const mine = purposeWords(skill.description);
  if (!mine.length) return undefined;
  const mineSet = new Set(mine);
  return records.find((other) => {
    if (other.id === skill.id || other.status === "deleted" || other.status === "archived") return false;
    if (!samePrincipal(other.owner, skill.owner) && other.status !== "published") return false;
    const theirs = purposeWords(other.description);
    if (!theirs.length) return false;
    if (theirs.join(" ") === mine.join(" ")) return true;
    const theirSet = new Set(theirs);
    const shared = [...mineSet].filter((word) => theirSet.has(word)).length;
    const union = new Set([...mineSet, ...theirSet]).size;
    return mineSet.size >= 5 && theirSet.size >= 5 && shared / union >= 0.8;
  });
}

export function samePurposeNote(twin: SkillRecord): string {
  const where = twin.status === "published" ? "a published skill" : "one of your skills";
  return `A skill with the same purpose already exists: "${twin.name || twin.id}", ${where}. If it does what you need, use it instead; otherwise make this skill's purpose more specific so the two are easy to tell apart.`;
}

function applyName(skill: SkillRecord, proposed: string, taken: (name: string) => SkillRecord | undefined): void {
  skill.name_conflict = "";
  skill.duplicate_of = "";
  if (!proposed || UNTITLED_EXACT.has(proposed.toLowerCase())) return;
  const existing = taken(proposed);
  if (existing) {
    skill.name_conflict = proposed;
    skill.duplicate_of = existing.name;
    return;
  }
  skill.name = proposed;
}

function applyTextFields(skill: SkillRecord, turn: SkillBuilderTurn): void {
  if (turn.department.trim()) skill.department = turn.department.trim();
  if (turn.description.trim()) skill.description = turn.description.trim();
}

// What the colleague's message must be about for a turn to change a skill-wide field the skill already has.
// Like DOCUMENT_TYPE_CHANGE, these are tight: a message about one section or the outline is not about the rules.
const ABOUT_INSTRUCTIONS =
  /\binstructions?\b|\b(?:source|omission|skill|general|overall|writing)\s+rules?\b|\bthe\s+rules\b|\brules\s+(?:section|for the skill)\b|\bomit\b|\bomission\b|\bpromotional\b|\ballowed\s+sources?\b/i;
const ABOUT_GUARDRAILS = /\bguardrails?\b|\bnever\b|\bmust\s+(?:not|never)\b|\bdo\s+not\s+invent\b|\bleave\s+blanks?\b|\bplaceholders?\b/i;
const ABOUT_DO_NOT_USE = /\bshould\s+not\b|\bdoes\s+not\s+do\b|\bdo\s+not\s+use\b|\bout\s+of\s+scope\b|\bnot\s+for\b/i;

// Why a turn's change to a skill-wide field was dropped (logged; never the text).
type DriftReason = "instructions_kept" | "guardrails_kept" | "do_not_use_kept" | "sections_kept";

// One structured line per turn that dropped a change: where, which skill and model, and the reason code. Never text.
function logTurnDrift(skillId: string, model: string, reasons: DriftReason[]): void {
  if (!reasons.length) return;
  console.warn(JSON.stringify({ at: "skill-sessions/chat.applyTurn", skillId, model, reasons }));
}

// A field the turn proposes: taken when the skill has none, when the value is the same, or when the message is
// about it; otherwise the saved value stays and the drift is reported to the caller.
function acceptsField(current: string, proposed: string, about: RegExp, userText: string): boolean {
  return !current.trim() || current.trim() === proposed || about.test(userText);
}

function applyGuardrails(skill: SkillRecord, proposed: string, userText: string): DriftReason | null {
  const merged = mergeGuardrails(skill.guardrails, proposed);
  // Re-sending the saved rules changes nothing, not even their punctuation.
  if (merged === mergeGuardrails(skill.guardrails, "")) return null;
  if (skill.guardrails.trim() && !ABOUT_GUARDRAILS.test(userText)) return "guardrails_kept";
  skill.guardrails = merged;
  return null;
}

// Applies the turn's skill-wide fields the colleague's message is about (or that the skill has none of yet), and
// returns the reason code of each change it dropped.
function applyRules(skill: SkillRecord, turn: SkillBuilderTurn, userText: string): DriftReason[] {
  const reasons: (DriftReason | null)[] = [];
  const instructions = turn.instructions.trim();
  if (instructions) {
    if (acceptsField(skill.instructions, instructions, ABOUT_INSTRUCTIONS, userText)) skill.instructions = instructions;
    else reasons.push("instructions_kept");
  }
  if (turn.guardrails.trim()) reasons.push(applyGuardrails(skill, turn.guardrails.trim(), userText));
  const doNotUse = turn.do_not_use.trim();
  if (doNotUse) {
    if (acceptsField(skill.do_not_use, doNotUse, ABOUT_DO_NOT_USE, userText)) skill.do_not_use = doNotUse;
    else reasons.push("do_not_use_kept");
  }
  return reasons.filter((reason): reason is DriftReason => reason !== null);
}

function applyRulesUnchecked(skill: SkillRecord, turn: SkillBuilderTurn): DriftReason[] {
  if (turn.instructions.trim()) skill.instructions = turn.instructions.trim();
  if (turn.guardrails.trim()) skill.guardrails = mergeGuardrails(skill.guardrails, turn.guardrails);
  if (turn.do_not_use.trim()) skill.do_not_use = turn.do_not_use.trim();
  return [];
}

// The roles the model read from the colleague's words, set on the files it names: by exact name, or by the name
// without its extension, case and punctuation (confirm.ts roleFile). A name that matches no attached file is skipped.
// The skill's type is never set from a turn: it comes only from the Orchestrator | Sub skill switch. In the chat, a role
// the message does not state is held for the colleague's yes before it gets here (confirm.ts holdChanges).
export function applyTurnFileRoles(skill: SkillRecord, roles: readonly { file: string; role: string }[]): void {
  for (const { file, role } of roles) {
    const kind = ROLE_KIND[role];
    const match = roleFile(skill, file);
    // A spreadsheet is never the template (confirm.ts notTemplateNote); the reply says why (workbookTemplateNotes).
    if (kind && match && !(kind === "template" && SPREADSHEET_NAME.test(match.name))) Object.assign(match, { kind, kind_chosen: true });
  }
}

// The type the turn proposes, kept only when the skill has none yet, so a type the colleague (or the job-name
// capture in sources.ts) already set is never overwritten by a model turn. The exception is a user turn that asks
// for the change explicitly (userText). In the chat, a change the message did not ask for is held for the
// colleague's yes before it gets here (confirm.ts holdChanges); this guard keeps every other caller to the same rule.
function applyDocumentType(skill: SkillRecord, turn: SkillBuilderTurn, userText: string): void {
  const proposed = cleanDocumentType(turn.document_type);
  if (!proposed) return;
  if (skill.document_type.trim() && !DOCUMENT_TYPE_CHANGE.test(userText)) return;
  skill.document_type = proposed;
}

function isBlank(section: SkillSection): boolean {
  return !String(section.name ?? "").trim() && !String(section.content ?? "").trim() && !(section.metadata && Object.keys(section.metadata).length);
}

// What a turn's section list is held to: a saved section keeps its text when the message is not about it.
interface SectionGuard {
  userText: string;
  dropped: boolean;
}

// skill.md's anchor for each section of a list that renders every section, numbered from 1.
function anchorsOf(sections: readonly SkillSection[]): string[] {
  return sections.map((item, index) => sectionAnchor(index + 1, String(item.name ?? "").trim()));
}

// The metadata a turn's section sets: the existing metadata with the keys the model may author replaced by
// the turn's. What the turn does not author (table, column, ...) stays.
function withAuthoredMetadata(existing: SkillSection["metadata"], authored: Record<string, unknown>): Record<string, unknown> {
  const next: Record<string, unknown> = { ...(existing ?? {}) };
  for (const key of METADATA_KEYS) delete next[key];
  return { ...next, ...authored };
}

type Placed = { slot: number } | { fresh: SkillSection };

// Merges a turn's sections into the saved ones, matched by skill.md anchor (the section's name):
// - a listed section that matches takes the turn's content (an empty content keeps the saved one) and keeps
//   its metadata unless the turn sets `metadata`, which replaces the keys the model may author;
// - a section the turn leaves out is kept; only a name in `removed` removes one;
// - the matched sections come back in the order the turn lists them, in the places they held; a new section
//   goes right after the section listed before it, or before the first matched one, or last.
function mergeSections(
  existing: SkillSection[],
  turn: Pick<SkillBuilderTurn, "sections" | "removed">,
  guard?: SectionGuard,
): { sections: SkillSection[]; authored: Set<SkillSection> } {
  const removed = new Set((turn.removed ?? []).map((name) => name.trim()).filter(Boolean).map(nameKey));
  const base = existing.filter((item) => !isBlank(item));
  const baseKeys = keysOf(base);
  const kept = base.filter((_, index) => !removed.has(baseKeys[index]));
  const keptKeys = keysOf(kept);

  const used = new Set<number>();
  const authored = new Set<SkillSection>();
  const updated = new Map<number, SkillSection>();
  const placed: Placed[] = [];
  for (const item of turn.sections) {
    const name = item.name.trim();
    if (!name && !item.content.trim()) continue;
    const incoming = item.metadata;
    const slot = name ? keptKeys.indexOf(nameKey(name)) : -1;
    if (slot !== -1) {
      if (used.has(slot)) continue;
      used.add(slot);
      const old = kept[slot];
      const next: SkillSection = { ...old, name, content: item.content.trim() ? item.content : old.content };
      // A rewrite of text the message is not about is dropped: the saved text stays.
      if (guard && next.content !== old.content && !mentionsSection(guard.userText, old.name, slot + 1)) {
        next.content = old.content;
        guard.dropped = true;
      }
      if (incoming) {
        next.metadata = withAuthoredMetadata(old.metadata, incoming);
        authored.add(next);
      }
      updated.set(slot, next);
      placed.push({ slot });
    } else {
      const fresh: SkillSection = { name, content: item.content };
      if (incoming) {
        fresh.metadata = withAuthoredMetadata(null, incoming);
        authored.add(fresh);
      }
      placed.push({ fresh });
    }
  }

  const result: SkillSection[] = kept.map((item, slot) => updated.get(slot) ?? item);
  // The matched sections take the turn's order within the places they hold.
  const matched = placed.flatMap((entry) => ("slot" in entry ? [updated.get(entry.slot) as SkillSection] : []));
  [...used]
    .sort((a, b) => a - b)
    .forEach((slot, index) => {
      result[slot] = matched[index];
    });
  let previous: SkillSection | undefined;
  const leading: SkillSection[] = [];
  for (const entry of placed) {
    if ("slot" in entry) {
      previous = updated.get(entry.slot);
    } else if (previous) {
      result.splice(result.indexOf(previous) + 1, 0, entry.fresh);
      previous = entry.fresh;
    } else {
      leading.push(entry.fresh);
    }
  }
  if (leading.length) {
    const first = matched[0];
    result.splice(first ? result.indexOf(first) : result.length, 0, ...leading);
  }
  return { sections: result, authored };
}

// What the turn's metadata got wrong, in words for the colleague. Those sections do not take it: they keep
// what they held before the turn, or none.
function checkAuthoredMetadata(sections: SkillSection[], authored: Set<SkillSection>, before: Map<SkillSection, SkillSection["metadata"]>): string[] {
  const anchors = anchorsOf(sections);
  const outline = readOutline(sections.map((item, index) => ({ id: anchors[index], heading: item.name, metadata: item.metadata })));
  const messages: string[] = [];
  sections.forEach((item, index) => {
    const link = subSkillLinkProblem(item.metadata);
    const problems = link ? [...outline[index].problems, link] : outline[index].problems;
    if (!authored.has(item) || !problems.length) return;
    for (const problem of problems) messages.push(`${item.name || anchors[index]}: ${problem}`);
    const previous = before.get(item);
    if (previous && Object.keys(previous).length) item.metadata = previous;
    else delete item.metadata;
  });
  return messages;
}

// Returns the problems in the metadata the turn set, which was not stored.
function applySections(skill: SkillRecord, turn: Pick<SkillBuilderTurn, "sections" | "removed">, mode: "merge" | "replace", guard?: SectionGuard): string[] {
  const saved = skill.sections.filter((item) => !isBlank(item));
  const savedKeys = keysOf(saved);
  if (mode === "replace") {
    // An offline draft or a template alignment is the whole outline; a section it names again keeps its metadata.
    if (!turn.sections.length) return [];
    skill.sections = turn.sections
      .filter((item) => item.name.trim() || item.content.trim())
      .map((item) => {
        const name = item.name.trim();
        const old = name ? saved[savedKeys.indexOf(nameKey(name))] : undefined;
        const metadata = item.metadata ?? old?.metadata;
        return { ...(old ?? {}), name, content: item.content, ...(metadata ? { metadata } : {}) };
      });
    return [];
  }
  if (!turn.sections.length && !turn.removed?.length) return [];
  const { sections, authored } = mergeSections(skill.sections, turn, guard);
  const before = new Map<SkillSection, SkillSection["metadata"]>();
  for (const item of authored) {
    const name = String(item.name ?? "").trim();
    before.set(item, name ? saved[savedKeys.indexOf(nameKey(name))]?.metadata : undefined);
  }
  const problems = checkAuthoredMetadata(sections, authored, before);
  skill.sections = sections;
  return problems;
}

function countOccurrences(text: string, needle: string): number {
  return text.split(needle).length - 1;
}

function withServerFrontMatter(skill: SkillRecord, proposed: string): string {
  let body = proposed;
  if (body.startsWith("---")) {
    const end = body.indexOf("\n---", 3);
    body = end !== -1 ? body.slice(end + 4) : "";
  }
  const canonical = composeMarkdown(skill);
  const frontEnd = canonical.indexOf("\n---", 3);
  const front = frontEnd !== -1 ? canonical.slice(0, frontEnd + 4) : canonical;
  return `${front}\n${body.trim()}\n`;
}

function applyMarkdown(skill: SkillRecord, turn: SkillBuilderTurn): void {
  let written = turn.skill_markdown.trim();
  if (skill.verbatim_text && !written.includes(skill.verbatim_text)) written = "";
  if (countOccurrences(written, "\n## ") < 2 && skill.sections.length) written = "";
  const markdown = written ? withServerFrontMatter(skill, written) : composeMarkdown(skill);
  skill.skill_markdown = withoutDocumentList(markdown);
  handSections(skill);
}

// Copy the draft onto the skill. Status, owner, and version stay as they are. Returns what was wrong with the
// section metadata the turn set (not stored), for the reply to the colleague.
export function applyTurn(
  skill: SkillRecord,
  turn: SkillBuilderTurn,
  model: string,
  taken: (name: string) => SkillRecord | undefined,
  // "merge" (a model turn) keeps every section the turn does not name. "replace" (an offline draft or a
  // template alignment, which is the whole outline) swaps the list but keeps the metadata of a section it names again.
  mode: "merge" | "replace" = "merge",
  // The colleague's message this turn answers; only a request in it to change the document type lets the turn
  // replace a type the skill already has.
  userText = "",
  // Whether the turn is held to the message: by default when there is one. A chat turn is always held, even to an
  // empty message (an accept sent with no text asks for nothing).
  guarded = userText.trim() !== "",
  // Whether a dropped change is logged: not for the turn validator's preview on a copy (turnFacts).
  log = true,
): string[] {
  applyName(skill, turn.name.trim(), taken);
  applyTurnFileRoles(skill, turn.file_roles ?? []);
  applyTextFields(skill, turn);
  applyDocumentType(skill, turn, userText);
  // A template alignment or an offline draft is the whole outline and states its own rules; only a model turn that
  // answers a message is held to what the colleague asked about.
  const held = mode === "merge" && guarded;
  const reasons = held ? applyRules(skill, turn, userText) : applyRulesUnchecked(skill, turn);
  // Without the colleague's message there is nothing to hold a section rewrite to.
  const guard: SectionGuard | undefined = held ? { userText, dropped: false } : undefined;
  const problems = applySections(skill, turn, mode, guard);
  if (guard?.dropped) reasons.push("sections_kept");
  if (log) logTurnDrift(skill.id, model, reasons);
  if (turn.verbatim_text) skill.verbatim_text = turn.verbatim_text;
  if (turn.criteria.trim()) skill.criteria = turn.criteria.trim();
  skill.model = model;
  skill.missing_fields = missingRequired(skill);
  applyMarkdown(skill, turn);
  return problems;
}

// The reason codes runTurn found reading a turn's structured fields (malformed entries dropped), for the turn's line.
const readCodes = new WeakMap<SkillBuilderTurn, TurnCode[]>();
// The excerpts the turn's prompt carried, which the validator reads a value's source from (rule R7).
const turnExcerpts = new WeakMap<SkillBuilderTurn, string>();

// One model call's timeout, and the budget of a whole chat turn: the route allows 180 s, and a repair call is made only
// with what is left of it.
const MODEL_TIMEOUT_MS = 120_000;
const TURN_BUDGET_MS = 170_000;
const MIN_REPAIR_MS = 15_000;

// Runs the one structured-output Gemini call for this turn. Throws
// ChatTurnError for every failure mode - reading the attached documents,
// the call itself, an empty, non-JSON or off-schema reply - each logged once
// with its reason and carrying only the fixed copy; the caller (runUserTurn)
// decides whether to fall back to the offline draft.
export async function runTurn(
  deps: Pick<Deps, "genai" | "objects">,
  skill: SkillRecord,
  messages: SkillMessage[],
  userText: string,
  model: string,
  extras: TurnExtras = {},
): Promise<SkillBuilderTurn> {
  let modelId: string;
  try {
    modelId = requireChatModel(model);
  } catch (error) {
    if (error instanceof GenAIError) {
      throw new ChatTurnError(error.status, error.message, error.status < 500 ? "invalid" : "assistant_unavailable");
    }
    throw error;
  }

  let excerpts: Awaited<ReturnType<typeof sourceExcerpts>>;
  let attachments: Awaited<ReturnType<typeof inlineAttachments>>;
  try {
    excerpts = await sourceExcerpts(deps.objects, skill);
    attachments = await inlineAttachments(deps.objects, skill, 15 * 1024 * 1024);
  } catch {
    throw turnFailure(skill.id, modelId, "storage_read");
  }
  const context = buildTurnContext(skill, messages, userText, formatSourceExcerpts(excerpts), extras);
  const timeoutMs = extras.deadline === undefined ? MODEL_TIMEOUT_MS : Math.min(MODEL_TIMEOUT_MS, extras.deadline - Date.now());
  // Too little of the turn is left for this call: no call, and nothing to log (the caller has its own reply).
  if (timeoutMs < MIN_REPAIR_MS) throw new ChatTurnError(504, TOO_SLOW);
  // The colleague's message is also the request's user part, as in any chat; the turn around it is layer 3.
  const contents: Part[] = [textPart(userText), ...attachments.map((item) => bytesPart(item.data, item.mimeType))];

  let raw: string;
  try {
    raw = await deps.genai.generate({
      task: "builder",
      model: modelId,
      systemInstruction: buildInstruction(skill, context),
      contents,
      temperature: 0.2,
      maxOutputTokens: 16384,
      responseJsonSchema: TURN_JSON_SCHEMA,
      timeoutMs,
    });
  } catch (error) {
    const status = error instanceof GenAIError ? error.status : 502;
    throw turnFailure(skill.id, modelId, "model_error", { status, error_class: upstreamErrorClass(error) });
  }

  const text = raw.trim();
  if (!text) throw turnFailure(skill.id, modelId, "empty_reply");

  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw turnFailure(skill.id, modelId, "invalid_json");
  }
  const result = SkillBuilderTurnParse.safeParse(parsed);
  if (!result.success) throw turnFailure(skill.id, modelId, "schema_mismatch");
  const structured = readTurnV2(result.data);
  const turn: SkillBuilderTurn = { ...result.data, ...structured.turn };
  if (!turn.assistant_message.trim()) throw turnFailure(skill.id, modelId, "empty_reply");
  readCodes.set(turn, structured.codes);
  turnExcerpts.set(turn, formatSourceExcerpts(excerpts));
  return turn;
}

// The offline draft reads the attached documents again; a failed read there
// means no draft (logged once, never shown), not an unexpected 500.
async function offlineDraft(deps: Deps, skill: SkillRecord, text: string, model: string): Promise<SkillBuilderTurn | null> {
  try {
    return await draftFromDocuments(deps.objects, skill, text);
  } catch {
    logTurnFailure("skill-sessions/chat.runUserTurn", skill.id, model, "storage_read");
    return null;
  }
}

// --- the turn validator on the chat path (conduct/validateTurn.ts) ----------------------------------------------

type Taken = (name: string) => SkillRecord | undefined;

// What the validator needs from the turn's caller besides the skill and the chat.
// Reads the Word template's headings into memory for the outline item (skills/intake.ts warmTemplateMapping), at most
// once per turn: a map already in memory costs no read, and a template that could not be read (missing or not a Word
// document) is not read again this turn, so a broken file costs one read and leaves the mapping unknown. One reader is
// made per turn (runUserTurn) and shared by every place the turn derives the intake.
export type TemplateReader = (skill: SkillRecord) => Promise<void>;

export function templateReader(objects: ObjectStore): TemplateReader {
  const tried = new Set<string>();
  return async (skill) => {
    const file = mappedTemplate(creatorFiles(skill));
    if (!file || !skill.sections.length || rememberedMap(skill.id, file)) return;
    const key = `${file.id}:${Number(file.size) || 0}`;
    if (tried.has(key)) return;
    tried.add(key);
    await warmTemplateMapping(objects, skill).catch(() => undefined);
  };
}

interface ConductContext {
  // The colleague's own words this turn.
  said: string;
  taken: Taken;
  hints: IntakeHints;
  // How many suggestions the reply carries forward from the colleague's accept.
  carried: number;
  // Whether the reply asks whether there is a template at all (TEMPLATE_UNCLEAR), so it offers no template outline.
  templateOpen: boolean;
  // When the colleague's turn started (Date.now(), at the top of runUserTurn), for the turn's budget.
  started: number;
  // The turn's one template reader (templateReader).
  readTemplate: TemplateReader;
}

const checkedOf = (turn: SkillBuilderTurn): CheckedTurn => ({
  assistant_message: turn.assistant_message,
  skill_markdown: turn.skill_markdown,
  sections: turn.sections,
  fields: Object.fromEntries(TURN_TEXT_FIELDS.map((field) => [field, turn[field] ?? ""])),
  asks: turn.asks ?? [],
  suggestions: turn.suggestions ?? [],
  intake_delta: turn.intake_delta ?? [],
  pending_confirmations: turn.pending_confirmations ?? [],
  input_declarations: turn.input_declarations ?? [],
  structuring_questions: turn.structuring_questions ?? [],
});

// The facts a turn is held to: the intake as it stands once the turn is applied (worked out on a copy by the same
// guarded path settleTurn takes, holds included, with nothing logged or written), the chat, the skill's files, the
// excerpts and saved skill text a value may come from, and the suggestions the service adds to the reply itself (the
// template outline, an accept's carried proposals).
async function turnFacts(deps: Deps, skill: SkillRecord, messages: SkillMessage[], turn: SkillBuilderTurn, model: string, context: ConductContext): Promise<TurnFacts> {
  const preview = structuredClone(skill);
  const copy = structuredClone(turn);
  holdChanges(preview, copy, context.said);
  applyTurn(preview, copy, model, context.taken, "merge", context.said, true, false);
  const outline = context.carried || context.templateOpen ? [] : await templateSuggestion(deps.objects, preview, context.said, messages);
  // The sections the turn adds are mapped to the template's headings as the reply's own state will be (settleTurn).
  await context.readTemplate(preview);
  return {
    state: intakeOf(preview, messages, context.hints),
    messages,
    userText: context.said,
    files: creatorFiles(skill).map((item) => item.name ?? "").filter(Boolean),
    grounding: [turnExcerpts.get(turn) ?? "", ...skill.sections.map((item) => `${item.name}\n${item.content}`), skill.skill_markdown, ...TURN_TEXT_FIELDS.map((field) => skill[field] ?? "")],
    offered: context.carried + outline.length,
    templateOpen: context.templateOpen,
  };
}

// The one repair call: the same context with the broken rules listed, at the same temperature, within what is left of
// the turn's budget. A failed or unaffordable call is no repair (runTurn logs its own failure).
async function repairTurn(deps: Deps, skill: SkillRecord, messages: SkillMessage[], resolved: string, model: string, extras: TurnExtras, started: number): Promise<SkillBuilderTurn | null> {
  const deadline = started + TURN_BUDGET_MS;
  if (deadline - Date.now() < MIN_REPAIR_MS) return null;
  try {
    return await runTurn(deps, skill, messages, resolved, model, { ...extras, deadline });
  } catch {
    return null;
  }
}

// What is applied of a turn after which a build from the examples is worked out: only its choices (the file roles, held
// as usual, the skill type and the request to build), and none of its text; the reply is the service's own. The build
// writes the skill's text only when the colleague accepts it, so a failed or declined build leaves the skill as it was.
function choicesOf(turn: SkillBuilderTurn, reply: string): SkillBuilderTurn {
  const choices: SkillBuilderTurn = {
    ...emptyTurnV2(),
    assistant_message: reply,
    skill_markdown: "",
    name: "",
    department: "",
    description: "",
    instructions: "",
    skill_type: turn.skill_type,
    document_type: "",
    sections: [],
    removed: [],
    verbatim_text: "",
    guardrails: "",
    criteria: "",
    do_not_use: "",
    missing_fields: [],
    file_roles: turn.file_roles ?? [],
    build_from_examples: true,
  };
  readCodes.set(choices, readCodes.get(turn) ?? []);
  return choices;
}

// --- the build from the examples, as a proposal ------------------------------------------------------------------

// The roles the turn sets or proposes (confirm.ts holdChanges, on a copy of its roles): what the build is worked out from.
// The roles the turn sets, and the ones it proposes (held for a yes, confirm.ts holdChanges, on a copy of its roles).
function rolesInPlay(skill: SkillRecord, turn: SkillBuilderTurn, said: string): { set: Array<{ file: string; role: string }>; held: BuildRole[] } {
  const copy = { name: "", description: "", sections: [], file_roles: [...(turn.file_roles ?? [])] };
  const held = holdChanges(skill, copy, said).map((change) => ({ file: change.section, from: change.from, to: change.to }));
  return { set: copy.file_roles, held };
}

type BuildRole = TurnBuild["roles"][number];

// The skill as the build would read it when this turn asks for one that can run (fromExamples.ts buildRuns): a copy with
// the file roles the turn sets or proposes, and the proposed ones, which the build depends on. Null when no build
// follows the turn.
function buildProbe(skill: SkillRecord, turn: SkillBuilderTurn, said: string): { probe: SkillRecord; roles: BuildRole[] } | null {
  if (!turn.build_from_examples) return null;
  const probe = structuredClone(skill);
  const roles = rolesInPlay(skill, turn, said);
  applyTurnFileRoles(probe, [...roles.set, ...roles.held.map((role) => ({ file: role.file, role: role.to }))]);
  return buildRuns(probe, true) ? { probe, roles: roles.held } : null;
}

// Whether the colleague did not take a build of these very files: declined, or lapsed, on any reply. The one exception
// is the build on the reply this message answers: this message asks for the build again (only such a turn reaches
// here), and that lapses the open one without refusing it.
function buildRefused(messages: readonly SkillMessage[], files: string): boolean {
  const last = lastReply(messages);
  const refused = (item: TurnSuggestion, message: SkillMessage): boolean => item.status === "declined" || (item.status === "lapsed" && message !== last);
  return messages.some((message) => (message.suggestions ?? []).some((item) => item.action === BUILD_ACTION && item.build?.files === files && refused(item, message)));
}

// The chat turn and the build together stay under the route's 290 s: the build gets what is left of this budget.
const CHAT_BUILD_BUDGET_MS = 275_000;
const BUILD_PROPOSED = "I worked out a skill from the attached examples. Nothing in the skill changes until you say yes.";
const BUILD_NOT_REOFFERED = "I offered a build from these files before and it was not taken, so I did not work it out again. Change or add a file and ask again to have it worked out from them.";
const BUILD_FILES_CHANGED = "The files changed since I worked out the build, so I did not apply it. Ask for the build again to have it worked out from the files as they are now.";
const roleChanged = (file: string): string =>
  `You changed what ${file} is since I worked out the build, so I did not apply it. Ask for the build again to have it worked out from the files as they are now.`;
const ROLES_UNSETTLED = "Ask for the build again once the roles are settled.";
const roleDeclined = (role: BuildRole): string =>
  `You declined marking ${role.file} as ${ROLE_TEXT[role.to] ?? role.to}, so I did not apply the build, which depends on it. ${ROLES_UNSETTLED}`;
const ROLE_TEXT: Record<string, string> = { output: "the output file", input: "an input", template: "the template" };

// The file-role holds of the replies a card may still answer that match one of the build's roles.
function roleHolds(build: TurnBuild, messages: readonly SkillMessage[]): TurnPendingConfirmation[] {
  const matches = (hold: TurnPendingConfirmation) => hold.field === "file_role" && build.roles.some((role) => role.file === hold.section && role.to === hold.to);
  return answerableReplies(messages).flatMap((reply) => reply.pending_confirmations ?? []).filter(matches);
}

// A role the build depends on that the colleague declined, in this request (holds are answered before suggestions) or on
// an earlier reply a card may still answer.
function declinedRole(build: TurnBuild, messages: readonly SkillMessage[]): BuildRole | undefined {
  const declined = roleHolds(build, messages).filter((hold) => hold.status === "declined");
  return build.roles.find((role) => declined.some((hold) => hold.section === role.file && hold.to === role.to));
}

// The dependent roles' own holds, applied with the build: accepted in the same write, so their cards are no longer open.
function confirmRoleHolds(build: TurnBuild, messages: readonly SkillMessage[]): void {
  for (const hold of roleHolds(build, messages)) if (hold.status === "open") hold.status = "accepted";
}
const BUILD_UNREAD = "I could not read the example files again to check the build, so I did not apply it (storage_read). Accept it again in a moment.";
const buildFailed = (code: string): string => `I could not build the skill from the examples (${code}).`;

// The build's suggestion, with the file roles it was worked out on that the colleague has not confirmed: accepting the
// build confirms them too, and the proposal says so.
function buildSuggestion(offered: BuildProposal, roles: BuildRole[]): TurnSuggestion {
  const build = { ...offered.build, roles };
  return {
    id: "sg-build",
    target: "outline",
    proposal: buildProposalText(build),
    reason: offered.reason,
    evidence_ref: "",
    requires_confirmation: true,
    status: "open",
    action: BUILD_ACTION,
    outline: build.sections.map((section) => section.name),
    build,
  };
}

interface Answer {
  turn: SkillBuilderTurn;
  codes: TurnCode[];
  // The build this reply proposes, if any.
  build: TurnSuggestion[];
}

// Works the build out on the probe, once, in what is left of the turn's budget, and makes it the reply's proposal. A build
// that is refused or fails is said so, with its reason code; the reply then goes on to its planned question.
async function offerBuild(deps: Deps, probe: { probe: SkillRecord; roles: BuildRole[] }, turn: SkillBuilderTurn, context: { said: string; model: string; started: number }): Promise<Answer> {
  try {
    const offered = await proposeBuild(deps, probe.probe, context.said, context.model, { budgetMs: CHAT_BUILD_BUDGET_MS, started: context.started, promptVersion: promptVersionFor("builder") });
    return { turn: choicesOf(turn, BUILD_PROPOSED), codes: ["build_proposed"], build: [buildSuggestion(offered, probe.roles)] };
  } catch (error) {
    if (!(error instanceof HttpError)) throw error;
    const code = error instanceof BuildFailure ? error.reason : error.code;
    return { turn: choicesOf(turn, buildFailed(code)), codes: ["build_failed"], build: [] };
  }
}

// A live turn's answer: the build's proposal when the turn asks for a build that can run and was not turned down for
// these files; otherwise the turn held to the Builder's conduct (conductTurn), with a note when a build is not offered
// again. A build turn is not validated: its reply is the service's own and nothing of its text is applied.
async function answerTurn(deps: Deps, skill: SkillRecord, messages: SkillMessage[], resolved: string, model: string, extras: TurnExtras, turn: SkillBuilderTurn, context: ConductContext): Promise<Answer> {
  const probe = buildProbe(skill, turn, context.said);
  const refused = probe ? buildRefused(messages, exampleSet(probe.probe)) : false;
  if (probe && !refused) return offerBuild(deps, probe, turn, { said: context.said || resolved, model, started: context.started });
  if (refused) turn.build_from_examples = false;
  const conducted = await conductTurn(deps, skill, messages, resolved, model, extras, turn, context);
  if (!refused) return { ...conducted, build: [] };
  conducted.turn.assistant_message = `${conducted.turn.assistant_message.trim()}\n\n${BUILD_NOT_REOFFERED}`;
  return { turn: conducted.turn, codes: [...conducted.codes, "build_not_reoffered"], build: [] };
}

// The build as a turn applied with "replace": its sections are the whole outline.
function buildTurn(build: TurnBuild): SkillBuilderTurn {
  return {
    assistant_message: "",
    skill_markdown: "",
    name: build.name,
    department: "",
    description: build.description,
    instructions: build.instructions,
    skill_type: "",
    document_type: build.document_type,
    sections: build.sections.map((section) => ({ name: section.name, content: section.content })),
    removed: [],
    verbatim_text: build.verbatim_text,
    guardrails: build.guardrails,
    criteria: build.criteria,
    do_not_use: build.do_not_use,
    missing_fields: [],
  };
}

const FIELD_LABELS: Record<string, string> = {
  name: "the name",
  document_type: "the document type",
  description: "the purpose",
  instructions: "the rules",
  guardrails: "the guardrails",
  criteria: "the pass criteria",
  do_not_use: "what the skill does not do",
  verbatim_text: "the fixed wording",
};

// What an accepted build applies, held to rule R7 (conduct/validateTurn.ts): a section, field or author question that
// names a value no message of the colleague's, no file name, no example file and no saved skill text contains is left
// out. Each question is checked as an input declaration of its own ("#1"), which a build never has, so its finding is
// its own.
function groundedBuild(skill: SkillRecord, build: TurnBuild, grounding: string[], said: { text: string; messages: readonly SkillMessage[] }): { turn: SkillBuilderTurn; questions: string[]; left: string[] } {
  const turn = buildTurn(build);
  const facts: TurnFacts = {
    state: { items: [] },
    messages: said.messages,
    userText: said.text,
    files: creatorFiles(skill).map((item) => item.name ?? "").filter(Boolean),
    grounding: [...grounding, ...skill.sections.map((item) => `${item.name}\n${item.content}`), skill.skill_markdown, ...TURN_TEXT_FIELDS.map((field) => skill[field] ?? "")],
    offered: 1,
  };
  const declarations = build.structuring_questions.map((question, index) => ({ section: `#${index + 1}`, input_key: "", question }));
  const findings = validateTurn({ ...checkedOf(turn), input_declarations: declarations }, facts).violations.filter((violation) => violation.code === "ungrounded_value");
  const hit = (where: string): boolean => findings.some((violation) => (violation.detail ?? "").endsWith(` in ${where}`));
  const sectionHit = (section: { name: string }): boolean => hit(`section ${section.name || "(unnamed)"}`);
  const left = turn.sections.filter(sectionHit).map((section) => `the section "${section.name}"`);
  turn.sections = turn.sections.filter((section) => !sectionHit(section));
  for (const field of TURN_TEXT_FIELDS) {
    if (!hit(field) || !turn[field]) continue;
    turn[field] = "";
    left.push(FIELD_LABELS[field] ?? field);
  }
  const questions = build.structuring_questions.filter((_, index) => !hit(`input for #${index + 1}`));
  if (questions.length < build.structuring_questions.length) left.push("a question for the author");
  return { turn, questions, left };
}

// Why parts of an accepted build were left out. With an example the service could not read the text of (a PDF with no
// extracted text), it does not claim no file contains the value: it could not check it there.
function leftOutNote(left: readonly string[], unchecked: readonly string[]): string {
  if (!unchecked.length) return `I left these out of the build, because each names a value that no message of yours and no example file contains: ${left.join(", ")}.`;
  return `I left these out of the build, because each names a value I could not check against the example files (I could not read the text of ${unchecked.join(", ")}): ${left.join(", ")}. If a value is right, tell me the value and I will add it.`;
}

// A build that could not be applied now (its files could not be read again, or a role it depends on changed): offered
// again on this reply, accepted by its new id or by the id it had, with no new analysis. The old card is "carried".
function reopened(suggestion: TurnSuggestion, note: string): AcceptResult {
  const fromIds = [...(suggestion.from_ids ?? []), suggestion.id];
  const again: TurnSuggestion = { ...suggestion, id: suggestion.id.split(":").pop() ?? suggestion.id, status: "open", from_ids: fromIds };
  return { ...NOTHING, notes: [note], suggestions: [again], status: "carried" };
}

// One structured line per accepted build: which skill, model and prompt version, and the reason codes. Never text.
function logBuild(skillId: string, build: TurnBuild, reasons: string[]): void {
  console.warn(JSON.stringify({ at: "skill-sessions/chat.applyBuild", skillId, model: build.model, prompt_version: build.prompt_version, reasons }));
}

// Applies an accepted build: what the reply kept, if the example files are still the ones it was worked out from,
// through the paths a chat turn takes. The outline replaces the sections (a section it names again keeps its metadata),
// the rules and checks are set, guardrails merged, questions for the author added once each; a name, document type or
// purpose the skill already has is held for its own yes. No model call.
async function applyBuild(objects: ObjectStore, skill: SkillRecord, suggestion: TurnSuggestion, context: AcceptContext): Promise<AcceptResult> {
  const build = suggestion.build;
  if (!build) return NOTHING;
  // The roles the build was worked out on and the colleague had not confirmed: confirmed with it, in the same write.
  const refused = declinedRole(build, context.messages);
  if (refused) return { ...NOTHING, notes: [roleDeclined(refused)], status: "withdrawn" };
  const changed = build.roles.find((role) => ![role.from, role.to].includes(roleNow(skill, role.file) ?? ""));
  // Offered again once; refused a second time for a changed role, it is withdrawn (not a refusal of the build itself).
  if (changed && suggestion.from_ids?.length) return { ...NOTHING, notes: [`You changed what ${changed.file} is since I worked out the build, so I did not apply it. ${ROLES_UNSETTLED}`], status: "withdrawn" };
  if (changed) return reopened(suggestion, roleChanged(changed.file));
  const roles = build.roles.map((role) => ({ file: role.file, role: role.to }));
  const probe = structuredClone(skill);
  applyTurnFileRoles(probe, roles);
  if (exampleSet(probe) !== build.files) return { ...NOTHING, notes: [BUILD_FILES_CHANGED], status: "lapsed" };
  applyTurnFileRoles(skill, roles);
  confirmRoleHolds(build, context.messages);
  let grounding: ExampleText;
  try {
    grounding = await exampleText(objects, skill);
  } catch {
    return reopened(suggestion, BUILD_UNREAD);
  }
  const { turn, questions, left } = groundedBuild(skill, build, grounding.texts, { text: context.text, messages: context.messages });
  const held = holdChanges(skill, turn, context.text);
  writeBuild(skill, turn, questions, build.model || skill.model, context.taken, context.text);
  recordEvent(skill, context.by, "Built the skill from examples", context.now);
  logBuild(skill.id, build, left.length ? ["ungrounded_value"] : []);
  const notes = left.length ? [leftOutNote(left, grounding.unchecked)] : [];
  return { notes, held, suggestions: [], built: true };
}

// The reply the service builds when the repair broke a rule too (validateTurn.ts fallbackReply), as a turn. Every
// member that carries text is the fallback's; what is kept of the turn is only its choices (skill type, the sections it
// asks to remove, the file roles), none of which writes new text.
function fallbackFrom(turn: SkillBuilderTurn, facts: TurnFacts): SkillBuilderTurn {
  const { fields, ...built } = fallbackReply(checkedOf(turn), facts);
  const fallback: SkillBuilderTurn = { ...turn, ...built, ...fields, sections: turn.sections.filter((section) => built.sections.includes(section)) };
  readCodes.set(fallback, readCodes.get(turn) ?? []);
  return fallback;
}

// The reply as the colleague sees it: without a question or request it writes in prose that is not its one open ask
// (validateTurn.ts withoutStrayQuestions). A reply that is nothing else is replaced by the fallback.
function withoutStray(turn: SkillBuilderTurn, facts: TurnFacts, codes: TurnCode[]): { turn: SkillBuilderTurn; codes: TurnCode[] } {
  const { text, removed } = withoutStrayQuestions(turn.assistant_message, turn.asks ?? [], facts.state);
  if (!removed) return { turn, codes };
  if (!text) return { turn: fallbackFrom(turn, facts), codes: [...codes, "stray_question", "fallback_turn"] };
  const kept: SkillBuilderTurn = { ...turn, assistant_message: text };
  readCodes.set(kept, readCodes.get(turn) ?? []);
  return { turn: kept, codes: [...codes, "stray_question"] };
}

// Holds a live turn to the Builder's conduct before it is applied. A turn that breaks a rule gets one repair call; a
// repair that keeps every rule is used ("repaired", after the first reply's codes), otherwise the service's own reply
// ("fallback_turn"), so a refused turn, a re-ask included, never reaches the colleague. At most one extra model call.
async function conductTurn(
  deps: Deps,
  skill: SkillRecord,
  messages: SkillMessage[],
  resolved: string,
  model: string,
  extras: TurnExtras,
  turn: SkillBuilderTurn,
  context: ConductContext,
): Promise<{ turn: SkillBuilderTurn; codes: TurnCode[] }> {
  const facts = await turnFacts(deps, skill, messages, turn, model, context);
  const first = validateTurn(checkedOf(turn), facts);
  if (!first.violations.length) return withoutStray(turn, facts, []);
  const repaired = await repairTurn(deps, skill, messages, resolved, model, { ...extras, repair: repairNotes(first.violations, facts) }, context.started);
  if (!repaired) return { turn: fallbackFrom(turn, facts), codes: [...first.codes, "fallback_turn"] };
  const again = await turnFacts(deps, skill, messages, repaired, model, context);
  if (validateTurn(checkedOf(repaired), again).violations.length) return { turn: fallbackFrom(repaired, again), codes: [...first.codes, "fallback_turn"] };
  const shown = withoutStray(repaired, again, [...first.codes, "repaired"]);
  // A refused question the removal could not take out (written without a question mark, say): the fallback instead.
  if (!keepsReask(shown.turn.assistant_message, checkedOf(turn), first.violations, again.state)) return shown;
  return { turn: fallbackFrom(repaired, again), codes: [...first.codes, "reask_unstripped", "fallback_turn"] };
}

// --- the structured turn on the chat path -----------------------------------------------------------------------

// One structured line per live chat turn, and per offline turn that has a code: which skill, model and prompt version,
// and the reason codes of what the service changed or dropped (turn.ts TurnCode), [] for a clean turn, so the clean
// turns are counted too. Never text. A dropped change to a skill-wide field keeps its own line from applyTurn
// (logTurnDrift), as before.
function logTurnConduct(skillId: string, model: string, promptVersion: string, reasons: string[], live: boolean): void {
  if (!live && !reasons.length) return;
  console.warn(JSON.stringify({ at: "skill-sessions/chat.runUserTurn", skillId, model, prompt_version: promptVersion, reasons }));
}

const TEMPLATE_OUTLINE = "template_outline";
const TEMPLATE_RULES = "template_rules";

const isOpenEntry = (entry: { status: string }): boolean => entry.status === "open";

// The bound template: a file whose role is template. A file is never the template by its name alone.
function templateFile(skill: SkillRecord): string {
  return creatorFiles(skill).find((item) => item.name && item.kind === "template")?.name ?? "";
}

// Whether a template outline may be offered or applied: the skill is not a sub skill (it writes one section), a file is
// bound as its template, and the colleague's latest template decision is not "no template".
function outlineAllowed(skill: SkillRecord): boolean {
  if (skill.skill_type === "sub" || !templateFile(skill)) return false;
  return latestDecisions(skill.intake_ledger ?? []).template?.decision !== "no_template";
}

// The colleague's answer to the template outline, kept in the intake ledger under an item the intake does not compute
// ("template_outline", ignored by lib/intake.ts latestDecisions) with the template file it was for, so the outline of
// that file is never offered again once accepted or declined, whatever the sections then match.
const OUTLINE_ITEM = "template_outline";

function outlineDecided(skill: SkillRecord, file: string): boolean {
  return Boolean(file) && (skill.intake_ledger ?? []).some((entry) => entry.item === OUTLINE_ITEM && entry.ref === file);
}

function recordOutline(skill: SkillRecord, suggestion: TurnSuggestion, decision: "confirmed" | "declined", by: string, now: Date): void {
  if (suggestion.action !== TEMPLATE_OUTLINE || !suggestion.evidence_ref) return;
  skill.intake_ledger = [...(skill.intake_ledger ?? []), { item: OUTLINE_ITEM, decision, by, at: now.toISOString(), ref: suggestion.evidence_ref }];
}

// How often the template outline was offered before, and whether the colleague turned it down.
function outlineHistory(messages: readonly SkillMessage[]): { offered: number; declined: boolean } {
  const offers = messages.flatMap((message) => (message.suggestions ?? []).filter((item) => item.action === TEMPLATE_OUTLINE));
  return { offered: offers.length, declined: offers.some((item) => item.status === "declined") };
}

// The template alignment as a proposal: when the bound template's headings and the outline disagree, a suggestion to
// use the template's sections, applied only when the colleague accepts it. Worked out on a copy, so nothing is
// written now; never offered again once declined.
async function templateSuggestion(objects: ObjectStore, skill: SkillRecord, userText: string, messages: readonly SkillMessage[]): Promise<TurnSuggestion[]> {
  if (!outlineAllowed(skill) || outlineHistory(messages).declined || outlineDecided(skill, templateFile(skill))) return [];
  const aligned = await alignToTemplate(objects, structuredClone(skill), userText);
  const outline = (aligned?.sections ?? []).map((item) => item.name.trim()).filter(Boolean);
  const current = skill.sections.map((item) => String(item.name ?? "").trim()).filter(Boolean);
  if (!outline.length || JSON.stringify(current) === JSON.stringify(outline)) return [];
  const file = templateFile(skill);
  const shown = outline.slice(0, 6).join(", ") + (outline.length > 6 ? `, and ${outline.length - 6} more` : "");
  return [
    {
      id: "sg-outline",
      target: "outline",
      proposal: `Use the template's ${outline.length} sections as the outline: ${shown}.`,
      reason: `${file || "The template"} is the layout authority for this document, and the current outline does not follow its headings.`,
      evidence_ref: file,
      requires_confirmation: true,
      status: "open",
      action: TEMPLATE_OUTLINE,
      outline,
    },
  ];
}

// Whether the reply asks if there is a template at all (TEMPLATE_UNCLEAR): the message both denies and affirms one, or
// denies one the colleague chose themselves (unbindGuessedTemplate). No template outline is offered while it is open.
function templateQuestionOpen(said: string, notes: readonly string[]): boolean {
  return templateStance(said) === "both" || notes.includes(TEMPLATE_UNCLEAR);
}

// The template outline a reply offers: none beside a proposed build, which is an outline of its own.
function outlineOffer(objects: ObjectStore, skill: SkillRecord, userText: string, messages: readonly SkillMessage[], building: boolean): Promise<TurnSuggestion[]> {
  return building ? Promise.resolve([]) : templateSuggestion(objects, skill, userText, messages);
}

// Running the skill from the chat (skill-sessions/run.ts), offered once: on the first reply where the intake's input
// documents are satisfied and the skill has no test document yet. A suggestion the chat renders as its Run button,
// never an ask: it needs no yes, and the reply's one question stays the planned one.
export const RUN_OFFER = "run";
export const RUN_OFFER_TEXT = "The skill has an input document to draft from, so you can run it here to see a test document.";

export function runOffer(skill: SkillRecord, messages: readonly SkillMessage[], state: Pick<IntakeState, "items">): TurnSuggestion[] {
  // An input document attached (not merely declined) and nothing else a run needs still open (lib/intake.ts runGate).
  const ready = state.items.some((item) => item.id === "test_inputs" && item.status === "satisfied") && !runGate(state);
  const offered = messages.some((message) => (message.suggestions ?? []).some((item) => item.action === RUN_OFFER));
  if (!ready || offered || skill.iterations.length) return [];
  return [
    {
      id: "sg-run",
      target: "test_inputs",
      proposal: "Run the skill on its input documents.",
      reason: "An input document is attached and no test document has been written yet.",
      evidence_ref: "",
      requires_confirmation: false,
      status: "open",
      action: RUN_OFFER,
      outline: [],
    },
  ];
}

// What accepting an entry did: what could not be applied (in words for the reply), and what accepting the outline
// proposes besides it, each to be confirmed on its own.
interface AcceptResult {
  notes: string[];
  held: HeldChange[];
  suggestions: TurnSuggestion[];
  // An accepted build was applied (the turn's save is then a build_from_examples write).
  built?: boolean;
  // What the accepted entry becomes instead when it could not be applied: "carried" (a build that could not be applied
  // now, offered again on this reply), "withdrawn" (a build offered again whose role is still changed: no longer offered,
  // and not counted as the colleague turning it down) or "lapsed" (a build whose files changed, or a template outline
  // that could not be applied).
  status?: "carried" | "withdrawn" | "lapsed";
}

// What applying an accepted entry reads: the colleague's own words, the hooks for held changes, and for a build the
// name check, who accepted it and when, and the chat (rule R7 reads the colleague's messages).
interface AcceptContext {
  text: string;
  hooks: ApplyHooks;
  taken: Taken;
  by: string;
  now: Date;
  messages: readonly SkillMessage[];
}

const NOTHING: AcceptResult = { notes: [], held: [], suggestions: [] };

// The template turn's document type, name and purpose, held for their own yes: accepting the outline confirms the
// sections only.
function templateHolds(skill: SkillRecord, aligned: SkillBuilderTurn, documentType: string, file: string): HeldChange[] {
  const reason = `Taken from the template ${file || ""}`.trim() + ".";
  const proposed: HeldChange[] = [
    { field: "document_type", section: "", from: skill.document_type.trim(), to: cleanDocumentType(documentType), reason },
    // The template proposes a name only for a skill that has none yet: its title is the document type (held above), and
    // a name the colleague already gave the skill is theirs, so a rename to the title right after it would be noise.
    { field: "name", section: "", from: skill.name.trim(), to: isUntitled(aligned.name) || !isUntitled(skill.name) ? "" : aligned.name.trim(), reason },
    { field: "description", section: "", from: skill.description.trim(), to: aligned.description.trim(), reason },
  ];
  return proposed.filter((change) => change.to && change.to !== change.from);
}

const RULE_LABELS: Record<string, string> = {
  instructions: "source rules",
  guardrails: "guardrails",
  criteria: "pass criteria",
  skill_type: "skill type",
  verbatim_text: "fixed wording",
};

// The skill fields the template turn would set that the skill does not already hold.
function templateFields(skill: SkillRecord, aligned: SkillBuilderTurn): Record<string, string> {
  const merged = mergeGuardrails(skill.guardrails, aligned.guardrails);
  const fields: Record<string, string> = {
    instructions: aligned.instructions.trim() === skill.instructions.trim() ? "" : aligned.instructions.trim(),
    guardrails: merged === mergeGuardrails(skill.guardrails, "") ? "" : aligned.guardrails.trim(),
    criteria: aligned.criteria.trim() === skill.criteria.trim() ? "" : aligned.criteria.trim(),
    skill_type: aligned.skill_type === skill.skill_type ? "" : aligned.skill_type,
    verbatim_text: aligned.verbatim_text.trim() === skill.verbatim_text.trim() ? "" : aligned.verbatim_text.trim(),
  };
  return Object.fromEntries(Object.entries(fields).filter(([, value]) => value));
}

// The template turn's rules as one suggestion, applied only when the colleague accepts it.
function templateRules(skill: SkillRecord, aligned: SkillBuilderTurn, file: string): TurnSuggestion[] {
  const fields = templateFields(skill, aligned);
  const labels = Object.keys(fields).map((key) => RULE_LABELS[key]);
  if (!labels.length) return [];
  const listed = labels.length > 1 ? `${labels.slice(0, -1).join(", ")} and ${labels.at(-1)}` : labels[0];
  return [
    {
      id: "sg-rules",
      target: "section_rules",
      proposal: `Take the template's ${listed}.`,
      reason: `${file || "The template"} is the approved layout for this document.`,
      evidence_ref: file,
      requires_confirmation: true,
      status: "open",
      action: TEMPLATE_RULES,
      outline: [],
      fields,
    },
  ];
}

// Applies an accepted template outline: the alignment worked out again on a copy, and only its sections applied (a
// section it names again keeps its metadata), if it still lists the sections the colleague saw. The document type,
// name, purpose and rules the template turn would also set come back as changes to confirm on their own.
const OUTLINE_NOT_ALLOWED = "The skill has no template now, so I did not change the outline.";

async function applyTemplateOutline(objects: ObjectStore, skill: SkillRecord, suggestion: TurnSuggestion, userText: string): Promise<AcceptResult> {
  // An outline not applied is "lapsed", never "accepted": the colleague's decision on that template's outline is recorded
  // only when the outline is applied (settleEntry recordOutline), so it can be offered again from a template bound later.
  if (!outlineAllowed(skill)) return { ...NOTHING, notes: [OUTLINE_NOT_ALLOWED], status: "lapsed" };
  const probe = structuredClone(skill);
  const aligned = await alignToTemplate(objects, probe, userText);
  if (!aligned) return { ...NOTHING, status: "lapsed" };
  if (JSON.stringify(aligned.sections.map((item) => item.name.trim())) !== JSON.stringify(suggestion.outline)) {
    return { ...NOTHING, notes: ["The template's sections changed since I suggested them, so I did not apply them."], status: "lapsed" };
  }
  applySections(skill, aligned, "replace");
  const file = templateFile(skill);
  return { notes: [], held: templateHolds(skill, aligned, probe.document_type, file), suggestions: templateRules(skill, aligned, file) };
}

// Applies accepted template rules: the fields stored on the suggestion; guardrails are merged, never replaced.
function applyTemplateRules(skill: SkillRecord, fields: Record<string, string>): void {
  if (fields.instructions) skill.instructions = fields.instructions;
  if (fields.guardrails) skill.guardrails = mergeGuardrails(skill.guardrails, fields.guardrails);
  if (fields.criteria) skill.criteria = fields.criteria;
  if (fields.verbatim_text) skill.verbatim_text = fields.verbatim_text;
}

function changeHooks(skill: SkillRecord, taken: Taken): ApplyHooks {
  return {
    rename: (name) => applyName(skill, name, taken),
    sectionSettings: (section, metadata) => {
      if (!keysOf(skill.sections).includes(nameKey(section))) return [`The section "${section}" is no longer in the skill, so its settings are unchanged.`];
      return applySections(skill, { sections: [{ name: section, content: "", metadata }] }, "merge");
    },
    inputSection: (section, metadata, after) => applyInputSection(skill, section, metadata, after),
  };
}

// Where a new input section goes: right after the section `after` names when the skill has one of that name; otherwise
// before the first evidence section, or last when there is none.
function inputSlot(sections: readonly SkillSection[], after = ""): number {
  const named = after.trim() ? keysOf(sections).indexOf(nameKey(after)) : -1;
  if (named !== -1) return named + 1;
  const outline = readOutline(sections.map((item, index) => ({ id: sectionAnchor(index + 1, String(item.name ?? "").trim()), metadata: item.metadata })));
  const first = outline.findIndex((entry, index) => entry.declaration.kind === "evidence" && !isBlank(sections[index]));
  return first === -1 ? sections.length : first;
}

// An accepted input declaration: a saved section of that name takes the settings through the turn's checks; with
// none, a new input section is added after the section `after` names, or else before the first evidence section, and
// kept only when its settings pass the same checks. Returns what the reply tells the colleague.
function applyInputSection(skill: SkillRecord, section: string, metadata: Record<string, unknown>, after = ""): string[] {
  const name = section.trim();
  if (keysOf(skill.sections).includes(nameKey(name))) {
    const problems = applySections(skill, { sections: [{ name, content: "", metadata }] }, "merge");
    return problems.length ? [`I did not make "${name}" an input section: ${problems.join("; ")}.`] : [];
  }
  const question = String(metadata.question ?? "").trim();
  const fresh: SkillSection = { name, content: `**Expectation:** The author's answer${question ? ` to: ${question}` : "."}`, metadata: withAuthoredMetadata(null, metadata) };
  const slot = inputSlot(skill.sections, after);
  const next = skill.sections.slice();
  next.splice(slot, 0, fresh);
  const problems = checkAuthoredMetadata(next, new Set([fresh]), new Map());
  if (problems.length) return [`I did not add the input section "${name}": ${problems.join("; ")}.`];
  skill.sections = next;
  const before = next[slot + 1] ? ` before "${String(next[slot + 1].name ?? "").trim()}"` : "";
  return [`I added the input section "${name}"${before}.`];
}

interface Answered extends AcceptResult {
  // What the colleague accepted and the service applied, in words for the turn's context.
  accepted: string[];
  // What the colleague accepted that could not be applied (the notes say why): their line names it, nothing claims it.
  refused: string[];
  // What they turned down by card, in words for the transcript line.
  declined: string[];
}

// Refuses an accept naming an entry that is not open on the latest reply: an id is bound to the reply that offered it
// (settleTurn bindIds), so a stale card never matches a newer change.
function requireOpen(accept: readonly string[], open: readonly OpenEntry[]): void {
  const ids = new Set(open.flatMap(idsOf));
  if (accept.some((id) => !ids.has(id))) throw new ChatTurnError(409, PROPOSAL_NOT_OPEN, "proposal_not_open");
}

// An entry a reply holds open, and the ids it answers to: its own, and for a build offered again the ids it had before.
type OpenEntry = { id: string; from_ids?: string[] };
const idsOf = (entry: OpenEntry): string[] => [entry.id, ...(entry.from_ids ?? [])];

// The colleague's answer to what the last reply held for a yes: its pending confirmations and the suggestions that
// need confirming. `accept` names the ones accepted by id (a click on a suggestion card) and `decline` the ones turned
// down by id, which may also name a suggestion that needs no yes; without either, a short yes accepts all of them and
// a short no declines them. A longer message answers none: they lapse with that reply.
async function answerPending(
  objects: ObjectStore,
  skill: SkillRecord,
  messages: readonly SkillMessage[],
  reading: Reading,
  context: { taken: Taken; by: string; now: Date },
): Promise<Answered> {
  const last = lastReply(messages);
  const replies = answerableReplies(messages);
  // A hold made from a value the field no longer has is not open (staleHolds.ts); a card naming only such holds is
  // refused, and one naming others as well answers those.
  const holds = replies.flatMap((reply) => reply.pending_confirmations ?? []);
  const lapsed = lapseStaleHolds(skill, holds);
  const named = [...reading.accept, ...reading.decline];
  const open = [
    ...holds.filter(isOpenEntry),
    ...replies.flatMap((reply) => reply.suggestions ?? []).filter((item) => isOpenEntry(item) && (item.requires_confirmation || namedByCard(item.id, reading))),
  ];
  requireCurrent(named, lapsed, holds);
  requireOpen(named.filter((id) => !lapsed.has(id)), open);
  const answered: Answered = { notes: [], held: [], suggestions: [], accepted: [], refused: [], declined: [] };
  carryDeferred(last, answered);
  const asked = new Set(last?.confirms ?? []);
  const accepting: AcceptContext = { ...context, text: reading.said, hooks: changeHooks(skill, context.taken), messages };
  for (const entry of open) {
    // A hold on a field another hold, applied just before it, has changed no longer applies.
    if (typeof entry.field === "string" && lapseStaleHolds(skill, [entry as TurnPendingConfirmation]).size) continue;
    entry.status = verdict(entry, reading, asked);
    await settleEntry(objects, skill, entry, { reading, accepting, answered, by: context.by, now: context.now });
  }
  // What was applied can leave other open holds made from the value the field had before.
  lapseStaleHolds(skill, holds);
  return answered;
}

// answerPending, except that a card answer refused because every hold it names has lapsed stores those holds as lapsed
// first (with the value the field has now), so the card stops offering its Yes before the next turn. Under the skill's
// lock, and nothing else is written: the skill is saved as it was when the turn began.
async function answerPendingOrLapse(
  deps: Deps,
  turn: { skill: SkillRecord; before: SkillRecord; messages: readonly SkillMessage[]; reading: Reading },
  context: { taken: Taken; by: string; now: Date; actor: string; rowVersion: number | undefined },
): Promise<Answered> {
  const holds = answerableReplies(turn.messages).flatMap((reply) => reply.pending_confirmations ?? []);
  const lapsedBefore = new Set(holds.filter((hold) => hold.status === "lapsed").map((hold) => hold.id));
  try {
    return await answerPending(deps.objects, turn.skill, turn.messages, turn.reading, context);
  } catch (error) {
    // Only a refusal that lapsed a hold now is written; a repeat of one already stored changes nothing.
    const changed = holds.some((hold) => hold.status === "lapsed" && !lapsedBefore.has(hold.id));
    if (error instanceof StaleHoldRefusal && changed) await persistSkill(deps, turn.before, { messages: [...turn.messages], actor: context.actor, writeKind: "chat", expectedRowVersion: context.rowVersion });
    throw error;
  }
}

// Applies one entry's verdict: an accepted one is carried out and named, a declined one named when a card declined it,
// and the colleague's decision on a template outline recorded.
async function settleEntry(
  objects: ObjectStore,
  skill: SkillRecord,
  entry: TurnPendingConfirmation | TurnSuggestion,
  context: { reading: Reading; accepting: AcceptContext; answered: Answered; by: string; now: Date },
): Promise<void> {
  const { reading, answered } = context;
  if (entry.status === "accepted") {
    const result = await applyAccepted(objects, skill, entry, context.accepting);
    // An accept that could not be applied (a build offered again, withdrawn or lapsed) is named, never claimed applied.
    (result.status ? answered.refused : answered.accepted).push(acceptedPhrase(entry));
    if (result.status) entry.status = result.status;
    answered.notes.push(...result.notes);
    answered.held.push(...result.held);
    answered.suggestions.push(...result.suggestions);
    answered.built ||= Boolean(result.built);
  }
  if (entry.status === "declined" && idsOf(entry).some((id) => reading.decline.includes(id))) answered.declined.push(acceptedPhrase(entry));
  if ((entry.status === "accepted" || entry.status === "declined") && typeof entry.field !== "string") recordOutline(skill, entry as TurnSuggestion, entry.status === "accepted" ? "confirmed" : "declined", context.by, context.now);
}

// The entries the last reply deferred behind a choice question: held again on the next reply (with that reply's ids),
// and marked "carried" on the old one.
function carryDeferred(last: SkillMessage | undefined, answered: Answered): void {
  for (const change of last?.pending_confirmations ?? []) {
    if (change.status !== "pending") continue;
    change.status = "carried";
    const after = typeof change.after === "string" && change.after ? { after: change.after } : {};
    answered.held.push({ field: change.field, section: change.section, from: change.from, to: change.to, reason: change.reason, ...(change.metadata ? { metadata: change.metadata } : {}), ...after });
  }
  for (const suggestion of last?.suggestions ?? []) {
    if (suggestion.status !== "pending") continue;
    suggestion.status = "carried";
    answered.suggestions.push({ ...suggestion, id: suggestion.id.split(":").pop() ?? suggestion.id, status: "open" });
  }
}

// What becomes of one open entry: accepted or declined when a card names it (by its id, or for a build offered again by
// an id it had before), and otherwise left open by a card answer (a card answers only what it names); accepted when a
// yes answers the question that asked about it, declined when a no does; otherwise it lapses, since the next message
// answered something else.
function verdict(entry: OpenEntry, reading: Reading, asked: ReadonlySet<string>): "accepted" | "declined" | "lapsed" | "open" {
  const ids = idsOf(entry);
  if (ids.some((id) => reading.decline.includes(id))) return "declined";
  if (ids.some((id) => reading.accept.includes(id))) return "accepted";
  if (reading.accept.length || reading.decline.length) return "open";
  if (!asked.has(entry.id) || !reading.answer) return "lapsed";
  return reading.answer === "yes" ? "accepted" : "declined";
}

// The reply a yes, a no or an accept answers: a test run's line between them is passed over (lib/intake.ts).
const lastReply = (messages: readonly SkillMessage[]): SkillMessage | undefined => lastBuilderReply(messages);

// How the colleague's message answers the last reply: the ids accepted by card, a yes or no to the confirmation the
// reply asked for (only when it asked for one), and what is left of the message as the colleague's own words.
interface Reading {
  accept: readonly string[];
  decline: readonly string[];
  answer: "yes" | "no" | null;
  said: string;
}

function readReply(messages: readonly SkillMessage[], text: string, accept: readonly string[], decline: readonly string[] = []): Reading {
  if (accept.length || decline.length || !lastReply(messages)?.confirms?.length) return { accept, decline, answer: null, said: text };
  const { answer, rest } = readAnswer(text);
  return { accept, decline, answer, said: answer ? rest : text };
}

// A suggestion that needs no yes is answered only by a card that names it.
const namedByCard = (id: string, reading: Reading): boolean => reading.accept.includes(id) || reading.decline.includes(id);

// The chat as the refusal parser (skills/intake.ts applyAnswers) sees it: a bare "none" or "no" declines only the
// item the server itself asked about on the last reply (its recorded asks), never a question found in its prose. An
// older reply without recorded asks is read as before.
function refusalContext(messages: readonly SkillMessage[]): readonly SkillMessage[] {
  const last = lastReply(messages);
  if (!last || !Array.isArray(last.asks)) return messages;
  const question = last.asks.length === 1 ? (INTAKE.find((item) => item.id === last.asks?.[0])?.question ?? "") : "";
  return [{ role: "assistant", text: question, created_at: "" }];
}

// The colleague's yes in the chat to the Builder's question about how the sections map to the template: the last reply
// asked the outline item and nothing else (its recorded asks, with no confirmation of its own for a yes to answer), the
// outline is proposed (the mapping needs a person: a section or heading left unmapped, or a section two headings match)
// and the message is a plain yes (turn.ts affirmsAsk: "Confirmed please proceed", "Yes they map like that, proceed.").
// The mapping is then confirmed through the checklist's own decision (skills/service.ts applyIntakeDecision), into the
// record this turn saves, so the outline is settled and R1 refuses asking it again.
async function confirmMappingInChat(deps: Deps, skill: SkillRecord, messages: readonly SkillMessage[], reading: Reading, by: string): Promise<{ accepted: string[]; notes: string[] }> {
  const none = { accepted: [], notes: [] };
  const last = lastReply(messages);
  if (reading.accept.length || reading.decline.length || !last || last.confirms?.length) return none;
  if (!Array.isArray(last.asks) || last.asks.length !== 1 || last.asks[0] !== "outline" || !affirmsAsk(reading.said)) return none;
  // runUserTurn has read the template's headings (templateReader) before this.
  if (intakeOf(skill, messages).items.find((item) => item.id === "outline")?.status !== "proposed") return none;
  try {
    Object.assign(skill, await applyIntakeDecision(deps, skill, { item: "outline", decision: "confirmed" }, by, messages));
  } catch (error) {
    if (!(error instanceof HttpError)) throw error;
    return { accepted: [], notes: [`I could not record the mapping of the sections to the template: ${error.message}`] };
  }
  return { accepted: ["the mapping of the sections to the template"], notes: [] };
}

// Applies one accepted entry: a held change, or a suggestion the service can carry out (the template outline). A
// suggestion with no action is for the Builder, which sees it among the accepted proposals in the turn.
async function applyAccepted(objects: ObjectStore, skill: SkillRecord, entry: TurnPendingConfirmation | TurnSuggestion, context: AcceptContext): Promise<AcceptResult> {
  if (typeof entry.field === "string") return { ...NOTHING, notes: applyChange(skill, entry as TurnPendingConfirmation, context.hooks) };
  const suggestion = entry as TurnSuggestion;
  if (suggestion.action === TEMPLATE_OUTLINE) return applyTemplateOutline(objects, skill, suggestion, context.text);
  if (suggestion.action === BUILD_ACTION) return applyBuild(objects, skill, suggestion, context);
  if (suggestion.action === TEMPLATE_RULES) applyTemplateRules(skill, suggestion.fields ?? {});
  return NOTHING;
}

// The id prefix of one reply: a random token and the reply's ordinal ("3fa9c1-t3"), so an id from another reply or
// another skill never matches an entry on this one.
function replyPrefix(messages: readonly SkillMessage[]): string {
  return `${randomBytes(3).toString("hex")}-t${messages.filter((message) => message.role === "assistant").length + 1}`;
}

// Binds each entry's id to the reply that offers it ("3fa9c1-t3:pc-1" on the third reply).
function bindIds<T extends { id: string }>(prefix: string, entries: T[]): T[] {
  return entries.map((entry) => ({ ...entry, id: `${prefix}:${entry.id}` }));
}

function modelSuggestions(entries: readonly SuggestionEntry[]): TurnSuggestion[] {
  return entries.map((entry, index) => ({ ...entry, id: `sg-${index + 1}`, status: "open", action: "", outline: [] }));
}

// What the reply keeps of the structured turn, as SkillMessage fields: only the lists that hold something.
function structuredFields(turn: TurnV2, suggestions: TurnSuggestion[], pending: TurnPendingConfirmation[]): Partial<SkillMessage> {
  const fields: Partial<SkillMessage> = {
    intake_delta: turn.intake_delta,
    suggestions,
    pending_confirmations: pending,
    input_declarations: turn.input_declarations,
    structuring_questions: turn.structuring_questions,
  };
  return Object.fromEntries(Object.entries(fields).filter(([, value]) => Array.isArray(value) && value.length > 0));
}

interface Settled {
  reply: string;
  message: SkillMessage;
  codes: string[];
}

// Applies the turn and its structured fields, and writes the reply: the colleague's declines into the ledger, the
// authoritative changes they did not ask for held for a yes, the template alignment as a suggestion, and the one
// question the reply ends with.
async function settleTurn(
  deps: Deps,
  skill: SkillRecord,
  turn: SkillBuilderTurn,
  context: {
    model: string;
    mode: "merge" | "replace";
    live: boolean;
    resolved: string;
    messages: SkillMessage[];
    hints: IntakeHints;
    taken: Taken;
    by: string;
    now: Date;
    // What accepting the template outline proposes besides it, held on this reply for its own yes.
    carried: Pick<AcceptResult, "held" | "suggestions" | "notes">;
    // The colleague's own words this turn: the guards read these, never the server's "Accepted:" line.
    said: string;
    // The build from the examples this reply proposes (offerBuild), asked about with its yes.
    build: TurnSuggestion[];
    // The turn's one template reader (templateReader).
    readTemplate: TemplateReader;
  },
): Promise<Settled> {
  const { messages, said } = context;
  const codes: string[] = [...(readCodes.get(turn) ?? [])];
  const structured: TurnV2 = context.live ? { ...emptyTurnV2(), ...turn } : emptyTurnV2();
  const workbookNotes = workbookTemplateNotes(skill, turn.file_roles ?? []);
  const held = context.live ? holdChanges(skill, turn, said) : [];
  const problems = applyTurn(skill, turn, context.model, context.taken, context.mode, said, context.live);
  const delta = applyIntakeDelta(skill, structured.intake_delta, context.by, context.now, { text: said, messages });
  const prefix = replyPrefix(messages);
  const changes = pendingChanges(skill, [...context.carried.held, ...held, ...delta.held], structured.pending_confirmations);
  const pending = bindIds(prefix, changes.pending);
  const build = bindIds(prefix, context.build);
  // No outline beside a proposed build, nor while the reply asks whether there is a template at all (TEMPLATE_UNCLEAR):
  // a message that both denies and affirms one, or denies one the colleague chose themselves.
  const outline = bindIds(prefix, await outlineOffer(deps.objects, skill, said, messages, build.length > 0 || templateQuestionOpen(said, context.carried.notes)));
  const carried = bindIds(prefix, context.carried.suggestions);
  const suggestions = [...bindIds(prefix, modelSuggestions(structured.suggestions)), ...carried, ...build, ...outline];

  // A turn that gave the skill its first sections maps them to the template now, so the reply's question sees the mapping.
  await context.readTemplate(skill);
  const state = intakeOf(skill, messages, context.hints);
  const offer = bindIds(prefix, runOffer(skill, messages, state));
  suggestions.push(...offer);
  const checked = checkTurn(structured, state);
  // The outline is asked about at most MAX_ASKS times; after that it stays on the reply as a suggestion only.
  const asking = [...carried, ...build, ...(outlineHistory(messages).offered < MAX_ASKS ? outline : [])];
  const confirm = confirmationAsk(pending, asking);
  // What a choice question defers stays on this reply as "pending", carried to the next reply's question.
  for (const entry of [...pending, ...suggestions]) if (confirm?.deferred.includes(entry.id)) entry.status = "pending";
  const saved = problems.length ? `${turn.assistant_message.trim()}\n\nI did not save these section settings: ${problems.join("; ")}.` : turn.assistant_message;
  // What the turn asked to have confirmed and could not be held (a spreadsheet as the template) is said, never dropped.
  // A note the reply already carries (the colleague's own naming, said before the model's turn) is not said twice.
  const notes = [...new Set([...workbookNotes, ...changes.notes])].filter((note) => !saved.includes(note));
  const body = notes.length ? `${saved.trim()}\n\n${notes.join(" ")}` : saved;
  // The offer is a statement before the reply's one question, so the reply still ends with the question it plans.
  const spoken = offer.length ? `${body.trim()}\n\n${RUN_OFFER_TEXT}` : body;
  const plan = withoutSecondQuestion(planQuestion(state, checked, confirm), spoken);
  const reply = replyText(spoken, mentionNotes(skill, said), plan);
  // A dropped re-ask the reply still carries in other words: the reply keeps it until the repair call can rewrite it.
  const unstripped = checked.codes.includes("reask_satisfied") && checked.dropped.some((ask) => !body.includes(ask.question.trim()));
  codes.push(...delta.codes, ...changes.codes, ...plan.codes, ...(unstripped ? ["reask_unstripped"] : []));
  const message: SkillMessage = {
    role: "assistant",
    text: reply,
    created_at: context.now.toISOString(),
    ...(context.live ? { prompt_version: promptVersionFor("builder") } : {}),
    asks: plan.asked,
    ...(confirm ? { confirms: confirm.confirms } : {}),
    ...structuredFields(structured, suggestions, pending),
  };
  return { reply, message, codes };
}

// The model's turn, or the offline draft when the model fails (a refused request, status under 500, is thrown). When
// both fail after the colleague accepted something this turn, the accept stands (it is their decision, and it is
// saved): the reply says what was applied instead of an error.
async function draftTurn(
  deps: Deps,
  skill: SkillRecord,
  messages: SkillMessage[],
  resolved: string,
  model: string,
  extras: TurnExtras,
  // What the colleague decided this turn, as its line ("Accepted: ...", "Declined: ..."): it stands if the model fails.
  decided: string,
): Promise<{ turn: SkillBuilderTurn; live: boolean; codes: TurnCode[] }> {
  try {
    return { turn: await runTurn(deps, skill, messages, resolved, model, extras), live: true, codes: [] };
  } catch (error) {
    try {
      return { turn: await fallbackTurn(deps, skill, resolved, model, error), live: false, codes: [] };
    } catch (failure) {
      if (!(decided || extras.refused?.length) || !(failure instanceof ChatTurnError) || failure.status < 500) throw failure;
      return { turn: acceptedTurn(decided), live: false, codes: ["model_unavailable_after_accept"] };
    }
  }
}

// The reply to a decision when the assistant could not answer: what was applied (when anything was), and nothing else
// changed. An accept that could not be applied is never named as applied: the notes after this say why.
function acceptedTurn(decided: string): SkillBuilderTurn {
  const applied = decided ? `I applied what you decided. ${decided} ` : "";
  return {
    assistant_message: `${applied}The assistant is unavailable right now, so nothing else changed. Send your next message again in a moment.`,
    skill_markdown: "",
    name: "",
    department: "",
    description: "",
    instructions: "",
    skill_type: "",
    sections: [],
    verbatim_text: "",
    guardrails: "",
    criteria: "",
    do_not_use: "",
    missing_fields: [],
  };
}

async function fallbackTurn(deps: Deps, skill: SkillRecord, resolved: string, model: string, error: unknown): Promise<SkillBuilderTurn> {
  if (error instanceof ChatTurnError && error.status < 500) throw error;
  const status = error instanceof ChatTurnError ? error.status : 502;
  // runTurn logged its own reason-coded failures; anything else is logged
  // here, once. The client only ever gets the fixed copy.
  if (!(error instanceof ChatTurnError && error.reason)) {
    logTurnFailure("skill-sessions/chat.runUserTurn", skill.id, model, "model_error", { status, error_class: upstreamErrorClass(error) });
  }
  const offlineTurn = await offlineDraft(deps, skill, resolved, model);
  if (!offlineTurn) throw new ChatTurnError(status, status === 504 ? TOO_SLOW : UNAVAILABLE);
  return offlineTurn;
}

// The user line of an accept sent with no message, followed by what was accepted.
const ACCEPTED = "Accepted:";
const DECLINED = "Declined:";
const PROPOSAL_NOT_OPEN = "That proposal is no longer open. Send a message instead.";

// The line for a card answer sent with no message: what it accepted (an accept that could not be applied included: the
// colleague did accept it) and declined, each phrase in its own words and the line ending with one full stop. "" when
// it answered nothing.
function answerLine(answered: Pick<Answered, "accepted" | "declined">): string {
  const listed = (phrases: readonly string[]) => `${phrases.map((phrase) => phrase.trim().replace(/\.$/, "")).join("; ")}.`;
  const parts = [
    ...(answered.accepted.length ? [`${ACCEPTED} ${listed(answered.accepted)}`] : []),
    ...(answered.declined.length ? [`${DECLINED} ${listed(answered.declined)}`] : []),
  ];
  return parts.join(" ");
}

function acceptedLine(answered: Answered): string {
  const line = answerLine({ accepted: [...answered.accepted, ...answered.refused], declined: answered.declined });
  if (!line) throw new ChatTurnError(409, PROPOSAL_NOT_OPEN, "proposal_not_open");
  return line;
}

// A retry of a card answer already saved (the assistant failed after its line was written): the named entries already
// carry its verdicts and the colleague's last line is that answer's own line. Settled as it stands, before any entry
// is required to be open, so the retry gets its reply instead of a refusal. Null when this is no such retry.
function savedCardAnswer(messages: readonly SkillMessage[], reading: Reading): Answered | null {
  const last = lastChatLine(messages);
  if (last?.role !== "user" || last.kind !== CARD_ANSWER) return null;
  const entries = answerableReplies(messages).flatMap((reply) => [...(reply.pending_confirmations ?? []), ...(reply.suggestions ?? [])]);
  const named = (ids: readonly string[], status: string) => ids.map((id) => entries.find((entry) => entry.id === id && entry.status === status));
  const accepted = named(reading.accept, "accepted");
  const declined = named(reading.decline, "declined");
  if ([...accepted, ...declined].some((entry) => !entry)) return null;
  const phrase = (entry: TurnPendingConfirmation | TurnSuggestion | undefined) => acceptedPhrase(entry as TurnPendingConfirmation | TurnSuggestion);
  const answered: Answered = { ...NOTHING, accepted: accepted.map(phrase), refused: [], declined: declined.map(phrase) };
  return answerLine(answered) === last.text ? answered : null;
}

// Refuses an id both accepted and declined in one request.
function requireOneVerdict(accept: readonly string[], decline: readonly string[]): void {
  const both = accept.find((id) => decline.includes(id));
  if (both) throw new ChatTurnError(422, `"${both}" is both accepted and declined. Send it in one of the two.`, "bad_request");
}

export interface TurnResult {
  skill: SkillRecord;
  messages: SkillMessage[];
  assistantMessage: string;
  live: boolean;
}

// Two persists total: one before the model call with the user line already
// appended, one at the end with the assistant's reply appended - the same
// end state, fewer round trips.
//
// Takes no lock itself: the caller holds the skill's lock (see
// postSessionMessage) and loads `skill` inside it, so the copy this turn
// persists is never older than another writer's last save. A session belongs
// to exactly one skill, so the skill's lock covers both.
export async function runUserTurn(
  deps: Deps,
  skill: SkillRecord,
  text: string,
  model: string,
  // actorEmail: the signed-in principal making this call; persisted as the
  // version's created_by. Falls back to the skill owner (persistSkill's own
  // default) when omitted, so direct, non-HTTP callers need not supply one.
  // accept: ids of the last reply's pending confirmations or suggestions the colleague accepted (a suggestion card's
  // accept action); without it a short yes or no in `text` answers them. decline: the ids turned down by card.
  options: { retry: boolean; now: Date; actorEmail?: string; expectedRowVersion?: number; accept?: string[]; decline?: string[] },
): Promise<TurnResult> {
  // The turn's budget (TURN_BUDGET_MS) counts from here, so a repair call is made only with the time actually left.
  const started = Date.now();
  if (skill.status === "published") throw new ChatTurnError(409, NEEDS_NEW_VERSION, "needs_new_version");
  const accept = options.accept ?? [];
  const decline = options.decline ?? [];
  requireOneVerdict(accept, decline);
  // An accept or decline with no message (a card's action) is a turn of its own: its line names what was answered.
  const acceptOnly = accept.length + decline.length > 0 && !text.trim();
  let resolved = acceptOnly ? ACCEPTED : resolveUserText(skill, text);
  if (!resolved) throw new ChatTurnError(422, "Enter a message or attach a document.", "invalid");
  const before = structuredClone(skill);
  let rowVersion = options.expectedRowVersion;
  const records = await deps.skills.list();
  const taken: Taken = (name) => nameTaken(records, name, skill.id);

  let messages = await readMessages(deps.objects, skill.id);
  // The outline item reads the Word template's headings (skills/intake.ts): read them now when this process has not, so
  // the turn sees the mapping the checklist shows. A template that cannot be read leaves the mapping unknown.
  const readTemplate = templateReader(deps.objects);
  await readTemplate(skill);
  // The colleague's own words: none on an accept sent with no text, and after a yes or no to a confirmation only what
  // follows it. The server's "Accepted:" line is for the transcript; no guard reads it.
  const reading = readReply(messages, acceptOnly ? "" : resolved, accept, decline);
  const notTemplates: string[] = [];
  const proposedType = applyFileRoles(skill, reading.said, notTemplates);
  // Before the intake reads the message, so "no template" is recorded once a template guessed from a name is unbound.
  // A spreadsheet the message makes the template is left an input, and the reply says why, whatever the model replies.
  const templateNotes = [...notTemplates.map(notTemplateNote), ...unbindGuessedTemplate(skill, reading.said)];
  const hints: IntakeHints = proposedType ? { documentType: { value: proposedType, reason: "your message names it" } } : {};
  const answeredConflict = reading.said.trim() ? applyAnswers(skill, reading.said, options.now, refusalContext(messages), taken) : undefined;
  const by = options.actorEmail || skill.owner;
  const mapping = await confirmMappingInChat(deps, skill, messages, reading, by);
  const retried = acceptOnly && options.retry ? savedCardAnswer(messages, reading) : null;
  const answered = retried ?? (await answerPendingOrLapse(deps, { skill, before, messages, reading }, { taken, by, now: options.now, actor: options.actorEmail ?? "", rowVersion }));
  answered.accepted.push(...mapping.accepted);
  if (templateNotes.length || mapping.notes.length) answered.notes = [...templateNotes, ...mapping.notes, ...answered.notes];
  if (acceptOnly) resolved = acceptedLine(answered);

  // A retry of a message already saved, even with a test run's line after it, is not saved again.
  const last = lastChatLine(messages);
  const alreadySaved = options.retry && last?.role === "user" && last.text === resolved;
  if (!alreadySaved) {
    messages = [...messages, { role: "user", text: resolved, created_at: options.now.toISOString(), ...(acceptOnly ? { kind: CARD_ANSWER } : {}) }];
  }
  rowVersion = await persistSkill(deps, skill, { messages, actor: options.actorEmail ?? "", writeKind: answered.built ? "build_from_examples" : "chat", expectedRowVersion: rowVersion });

  const extras: TurnExtras = { hints, accepted: answered.accepted, refused: answered.refused };
  // What stands if the model fails: only what was applied (and, for a card answer, what it declined).
  const decided = answerLine({ accepted: answered.accepted, declined: acceptOnly ? answered.declined : [] });
  const drafted = await draftTurn(deps, skill, messages, resolved, model, extras, decided);
  const { live, codes: draftCodes } = drafted;
  // A live turn is held to the Builder's conduct before it is applied: at most one repair call, then the fallback. A turn
  // after which a build from the examples can run is answered with the build's proposal instead (answerTurn), worked out
  // with the turn's one further model call and applied only on the colleague's yes.
  const context: ConductContext = { said: reading.said, taken, hints, carried: answered.suggestions.length, templateOpen: templateQuestionOpen(reading.said, answered.notes), started, readTemplate };
  const conducted: Answer = live ? await answerTurn(deps, skill, messages, resolved, model, extras, drafted.turn, context) : { turn: drafted.turn, codes: [], build: [] };
  const turn = conducted.turn;
  const mode: "merge" | "replace" = live ? "merge" : "replace";
  if (answered.notes.length) turn.assistant_message = `${turn.assistant_message.trim()}\n\n${answered.notes.join(" ")}`;

  const settled = await settleTurn(deps, skill, turn, {
    model: model.trim(),
    mode,
    live,
    resolved,
    messages,
    hints,
    taken,
    by,
    now: options.now,
    carried: answered,
    said: reading.said,
    build: conducted.build,
    readTemplate,
  });
  // A turn that proposed no name clears the conflict; the name the colleague gave this turn is still taken.
  if (answeredConflict && !skill.name_conflict && skill.name === before.name) {
    skill.name_conflict = answeredConflict.name;
    skill.duplicate_of = answeredConflict.existing;
  }
  // A name another skill has was not used, and a purpose another visible skill already has is pointed out.
  let reply = settled.reply;
  if (skill.name_conflict.trim()) reply = withNameConflict(reply, skill.name_conflict, skill.duplicate_of);
  const twin = skill.description.trim() && skill.description !== before.description ? samePurpose(records, skill) : undefined;
  if (twin) reply = `${reply.trim()}\n\n${samePurposeNote(twin)}`;
  const message = reply === settled.reply ? settled.message : { ...settled.message, text: settled.message.text.replace(settled.reply, reply) };
  if (skillDefinitionChanged(before, skill)) skill.version = bumpMinorVersion(skill.version, skill.status);
  logTurnConduct(skill.id, model.trim(), live ? promptVersionFor("builder") : "offline", [...draftCodes, ...conducted.codes, ...settled.codes], live);

  messages = [...messages, message];
  refreshConversationSummary(skill, messages);
  await persistSkill(deps, skill, { messages, actor: options.actorEmail ?? "", writeKind: "chat", expectedRowVersion: rowVersion });

  return { skill, messages, assistantMessage: reply, live };
}
