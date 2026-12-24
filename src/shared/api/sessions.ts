import { z } from "zod";
import { SkillDetail, SkillIterationRequest, SkillMessage, TurnBuildSummary } from "./skills";

export const SkillSessionSummary = z.object({
  session_id: z.string(),
  skill_id: z.string(),
  status: z.string(),
  created_at: z.string(),
  last_active_at: z.string(),
  summary: z.string(),
  skill_name: z.string(),
  skill_status: z.string(),
});
export type SkillSessionSummary = z.output<typeof SkillSessionSummary>;

export const SkillSessionDetail = SkillSessionSummary.extend({ owner_email: z.string(), skill: SkillDetail });
export type SkillSessionDetail = z.output<typeof SkillSessionDetail>;

export const SkillSessionMessages = z.object({ session_id: z.string(), skill_id: z.string(), messages: z.array(SkillMessage) });
export type SkillSessionMessages = z.output<typeof SkillSessionMessages>;

// --- running the skill from the chat (skill-sessions/run.ts) ----------------------------------------------------

// What the run card needs beside the skill's questions, which come from the test document's pre-run step
// (SkillPreRun, POST /api/skills/{skillId}/test-run/questions): whether a run may start now (with the reason when it
// may not), the input documents it may read with their kinds, the inputs the skill asks now with the owner's last
// answers, the owner's last structuring answers, and the sections a skill edit changed since the owner's latest
// document written as sections.
export const SkillSessionRunSetup = z.object({
  session_id: z.string(),
  skill_id: z.string(),
  can_run: z.boolean(),
  // Why a run may not start, in plain words; "" when it may.
  reason: z.string(),
  // Whether the document agents write it, section by section. Without them it is written in one pass, from every
  // input document.
  agents: z.boolean(),
  input_files: z.array(z.object({ name: z.string(), kind: z.string() })),
  input_keys: z.array(z.string()),
  answers: z.record(z.string(), z.string()),
  // By question text.
  structuring: z.record(z.string(), z.string()),
  // What the run leaves out or reads only as images (lib/sampleRun.ts inputNotice); "" when nothing.
  notice: z.string(),
  last: z.object({ iteration_id: z.string(), changed: z.array(z.string()), skill_wide: z.array(z.string()) }).nullable(),
});
export type SkillSessionRunSetup = z.output<typeof SkillSessionRunSetup>;

// The test document run's own body (its answers, structuring answers, template and chosen input files), without the
// supplied-document override: a run from the chat is always written by the engine, so a body that carries `output`
// is refused (422 invalid_request) rather than recorded as a run. The override stays on skills/{id}/iterations only.
export const SkillSessionRunRequest = SkillIterationRequest.omit({ output: true }).extend({
  output: z.never({ error: "A run from the chat is always written by the engine; it takes no supplied document." }).optional(),
});
export type SkillSessionRunRequest = z.output<typeof SkillSessionRunRequest>;

// One section of the run, as the result card lists it. `reason` is set on a NEEDS_AUTHOR section only.
export const SkillRunSection = z.object({
  id: z.string(),
  name: z.string(),
  // FILLED_CITED, NEEDS_VALIDATION, NEEDS_AUTHOR, NOT_APPLICABLE or NOT_GENERATED (lib/sampleRun.ts).
  status: z.string(),
  reason: z.string().nullable(),
  reason_text: z.string().nullable(),
  citations: z.number().int(),
});
export type SkillRunSection = z.output<typeof SkillRunSection>;

// A decision the run left for the author (lib/decisions.ts), with the options that fit its reason.
export const SkillRunDecision = z.object({
  number: z.number().int(),
  section_id: z.string(),
  heading: z.string(),
  reason: z.string(),
  reason_text: z.string(),
  input_key: z.string().nullable(),
  options: z.array(z.object({ id: z.string(), label: z.string(), effect: z.string() })),
  default: z.string(),
});
export type SkillRunDecision = z.output<typeof SkillRunDecision>;

export const SkillRunResult = z.object({
  iteration_id: z.string(),
  // The document's number in the skill's list (Document 3).
  document_number: z.number().int(),
  // "agents" when written section by section; "model" when written in one pass, with no sections to list.
  engine: z.string(),
  sections: z.array(SkillRunSection),
  counts: z.record(z.string(), z.number().int()),
  decisions: z.array(SkillRunDecision),
  // What the run did with its input documents, by file name (lib/sampleRun.ts SampleInputNotes), and its note.
  input_notes: z.record(z.string(), z.array(z.string())),
  input_notice: z.string(),
  // Why the run stopped before every section was written, when it did.
  stop: z.object({ code: z.string(), message: z.string() }).nullable(),
  // A regeneration's inherited input documents the skill no longer has, left out of this run.
  dropped_files: z.array(z.string()),
});
export type SkillRunResult = z.output<typeof SkillRunResult>;

export const SkillSessionRunResponse = z.object({
  session_id: z.string(),
  skill_id: z.string(),
  result: SkillRunResult,
  // The assistant line the run wrote into the transcript, and the transcript after it.
  message: SkillMessage,
  messages: z.array(SkillMessage),
  skill: SkillDetail,
});
export type SkillSessionRunResponse = z.output<typeof SkillSessionRunResponse>;

// --- the conversation log (skill-sessions/transcript.ts) ---------------------------------------------------------

// GET /api/skill-sessions/{sessionId}/transcript?format=md|json|docx: the whole Builder conversation, in order, as a
// file the team can share. `format=json` is this object; md and docx are written from it. The session's owner reads
// it, and a Business Administrator reviewing the skill while it is in Admin Review. Message text, the Builder's
// proposals and their outcomes, and the colleague's own intake decisions only: never another user's content, a test
// document's text, a stored file's content or location, or a prompt.
export const TRANSCRIPT_FORMATS = ["md", "json", "docx"] as const;
export type TranscriptFormat = (typeof TRANSCRIPT_FORMATS)[number];
export const TRANSCRIPT_VERSION = "docgen-skill-conversation/1";

// A proposal on a Builder reply, and what became of it: open (the latest reply's, still to answer), accepted,
// declined, lapsed (the next message answered something else), pending (deferred behind a choice question to the
// next reply), carried (held again on the next reply) or unanswered (an older reply's, never answered).
export const TranscriptSuggestion = z.object({
  id: z.string(),
  target: z.string(),
  proposal: z.string(),
  reason: z.string(),
  evidence: z.string(),
  action: z.string(),
  status: z.string(),
  // A build from the examples: what it would set (never the build itself).
  build_summary: TurnBuildSummary.optional(),
});
export type TranscriptSuggestion = z.output<typeof TranscriptSuggestion>;

// A change to an authoritative field the reply held for the colleague's yes, and what became of it.
export const TranscriptConfirmation = z.object({
  id: z.string(),
  field: z.string(),
  section: z.string(),
  from: z.string(),
  to: z.string(),
  reason: z.string(),
  status: z.string(),
});
export type TranscriptConfirmation = z.output<typeof TranscriptConfirmation>;

export const TranscriptRun = z.object({
  iteration_id: z.string(),
  counts: z.record(z.string(), z.number().int()),
  open_decisions: z.array(z.object({ section_id: z.string(), heading: z.string(), reason: z.string() })),
});
export type TranscriptRun = z.output<typeof TranscriptRun>;

// One message: the colleague's, the Builder's reply (with its prompt version and structured turn), or a test run's
// line written from the chat.
export const TranscriptEntry = z.object({
  index: z.number().int(),
  at: z.string(),
  role: z.enum(["colleague", "builder", "run"]),
  text: z.string(),
  // The conduct prompt version that wrote a Builder reply; null on the colleague's messages, run lines, offline
  // drafts and replies written before versions were recorded.
  prompt_version: z.string().nullable(),
  // The intake items the reply's question is about, by id and label.
  asks: z.array(z.object({ item: z.string(), label: z.string() })),
  // The ids the reply's question asked the colleague to confirm with a yes.
  confirms: z.array(z.string()),
  suggestions: z.array(TranscriptSuggestion),
  confirmations: z.array(TranscriptConfirmation),
  // Prompts the Builder heard for the skill to put to its author, as it sent them.
  input_declarations: z.array(z.object({ section: z.string(), input_key: z.string(), question: z.string() })),
  structuring_questions: z.array(z.string()),
  run: TranscriptRun.nullable(),
});
export type TranscriptEntry = z.output<typeof TranscriptEntry>;

// An accepted or declined proposal, with the reply that offered it.
export const TranscriptOutcome = z.object({ reply: z.number().int(), id: z.string(), kind: z.enum(["suggestion", "confirmation"]), what: z.string() });
export type TranscriptOutcome = z.output<typeof TranscriptOutcome>;

export const SkillSessionTranscript = z.object({
  format: z.literal(TRANSCRIPT_VERSION),
  exported_at: z.string(),
  session_id: z.string(),
  skill: z.object({ id: z.string(), name: z.string(), document_type: z.string(), version: z.string(), status: z.string(), owner: z.string() }),
  // The creator's files on the skill, by name and role (never a tester's, nor where a file is stored).
  files: z.array(z.object({ name: z.string(), role: z.string() })),
  // The colleague's own intake decisions (the ledger), in order.
  intake_decisions: z.array(z.object({ item: z.string(), label: z.string(), decision: z.string(), at: z.string() })),
  entries: z.array(TranscriptEntry),
  outcomes: z.object({ accepted: z.array(TranscriptOutcome), declined: z.array(TranscriptOutcome) }),
});
export type SkillSessionTranscript = z.output<typeof SkillSessionTranscript>;
