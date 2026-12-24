import { randomBytes } from "node:crypto";
import { HttpError } from "../errors";
import { DOCUMENT_MODELS } from "../../shared/api/models";
import { SkillRecord, type SkillComment, type SkillTester, type SkillUpdateRequest } from "../../shared/api/skills";

// An SME's stored outcome: "Passed", "Passed: note" or "Needs revisions: note"; older builds wrote "pass".
export const PASSED_VERDICT = /^pass(?:ed)?\b[\s:.,-]*([\s\S]*)$/i;
export const REVISIONS_VERDICT = /^needs?\s+(?:revisions?|changes?)\b[\s:.,-]*([\s\S]*)$/i;
export const PAGE_BREAK = "[[PAGE BREAK]]";
export const RETURNED_BY_SME = "sme";
export const RETURNED_BY_BUSINESS_ADMIN = "business-admin";
export const DECISIONS = {
  publish: { status: "published", label: "Published" },
  // A rejected skill goes back to its creator as a Draft, to be revised and tested again.
  reject: { status: "draft", label: "Rejected" },
  archive: { status: "archived", label: "Archived" },
} as const;

export function testingPassed(skill: SkillRecord): boolean {
  return skill.testers.length > 0 && skill.testers.every((item) => item.status === "complete" && PASSED_VERDICT.test(item.verdict.trim()));
}

export function samePrincipal(stored: string | null | undefined, email: string | null | undefined): boolean {
  return Boolean(stored && email) && stored!.trim().toLowerCase() === email!.trim().toLowerCase();
}

export function isTester(skill: SkillRecord, email: string): boolean {
  const needle = email.trim().toLowerCase();
  return skill.testers.some((item) => item.email.toLowerCase() === needle);
}

// The document model of the creator's latest model-path test document, or "" when there is none. Skipped: a test
// document a tester generated (it names its tester), one the document agents wrote (it records the Builder's chat
// model, not a document model), a pasted one (no model) and one whose model is no longer offered.
export function creatorModel(skill: SkillRecord): string {
  for (let index = skill.iterations.length - 1; index >= 0; index -= 1) {
    const item = skill.iterations[index] as SkillRecord["iterations"][number] & { generated_by_email?: string; engine?: string };
    if (item.generated_by.trim() || (item.generated_by_email ?? "").trim() || item.engine === "agents") continue;
    const model = item.model.trim();
    if ((DOCUMENT_MODELS as readonly string[]).includes(model)) return model;
  }
  return "";
}

// The model an SME tester's model-path runs use (DF-12: a different model would change the content they judge):
// the creator's, else the configured default. The server chooses it; the tester's page only shows it.
export function testerDocumentModel(skill: SkillRecord, configured: string): string {
  return creatorModel(skill) || configured;
}

// The previous backend stamped chat lines, documents and comments with the
// container's local time, which is UTC on Cloud Run; rows must keep reading the same.
export function nowLabel(now: Date): string {
  return `Today ${String(now.getUTCHours()).padStart(2, "0")}:${String(now.getUTCMinutes()).padStart(2, "0")}`;
}

export const token = (bytes = 4): string => randomBytes(bytes).toString("hex");

export function slugify(text: string): string {
  return text.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "untitled";
}

export function uniqueId(base: string, existing: Iterable<string>): string {
  const taken = new Set(existing);
  if (!taken.has(base)) return base;
  let n = 2;
  while (taken.has(`${base}-${n}`)) n += 1;
  return `${base}-${n}`;
}

export function pageCount(output: string): number {
  return Math.max(1, output.split(PAGE_BREAK).filter((page) => page.trim()).length);
}

export function recordEvent(skill: SkillRecord, who: string, text: string, now: Date): void {
  skill.audit_trail.push({ at_iso: now.toISOString(), who, text });
}

const refuse = (status: number, code: string, message: string) => new HttpError(status, code, message);
const clone = (skill: SkillRecord): SkillRecord => structuredClone(skill);

export interface NewSkillInput {
  name: string;
  owner: string;
  kind?: string;
  document_type?: string;
  description?: string;
  sections?: SkillRecord["sections"];
  department?: string;
  instructions?: string;
  skill_type?: string;
  model?: string;
  import_provenance?: Record<string, unknown> | null;
}

export function newSkill(input: NewSkillInput, existingIds: Iterable<string>, now: Date): SkillRecord {
  const skill = SkillRecord.parse({
    id: uniqueId(slugify(input.name), existingIds),
    name: input.name,
    kind: input.kind ?? "Orchestrator",
    document_type: input.document_type ?? "",
    description: input.description ?? "",
    owner: input.owner,
    status: "draft",
    version: "0.1",
    sections: input.sections ?? [],
    department: input.department ?? "",
    instructions: input.instructions ?? "",
    skill_type: input.skill_type ?? "orchestration",
    model: input.model || "demo",
    import_provenance: input.import_provenance ?? null,
    conversation_summary: "New skill session",
  });
  const name = skill.name.trim();
  if (!name || name.toLowerCase().startsWith("untitled skill")) skill.missing_fields.push("name");
  if (!skill.description.trim()) skill.missing_fields.push("description");
  if (!skill.instructions.trim()) skill.missing_fields.push("instructions");
  if (input.import_provenance) {
    recordEvent(skill, input.owner, `Imported (source version ${String(input.import_provenance.source_version ?? "unknown")}) · ${skill.name}`, now);
  }
  return skill;
}

export const SKILL_FIELDS = [
  "document_type", "description", "sections", "department", "instructions", "guardrails", "criteria", "skill_type", "kind",
  "restrict_sources", "model", "do_not_use", "trigger_phrases", "create_step", "structuring_questions", "verbatim_text",
  // What a Word export does with the template's instruction text (render/templateDocx.ts): the owner's setting.
  "instruction_text",
] as const;

// Only the fields that were sent change; a new name clears the duplicate markers.
export function applyUpdate(skill: SkillRecord, fields: SkillUpdateRequest & { kind?: string }): SkillRecord {
  const next = clone(skill);
  if (fields.name !== undefined) {
    next.name = fields.name;
    next.name_conflict = "";
    next.duplicate_of = "";
  }
  for (const key of SKILL_FIELDS) {
    const value = (fields as Record<string, unknown>)[key];
    if (value !== undefined) (next as Record<string, unknown>)[key] = value;
  }
  return next;
}

// --- SME testing ----------------------------------------------------------------

type RoundTester = SkillTester & { round?: number; sent_at?: string; finished_at?: string };
type StoredRound = { round: number; testers: RoundTester[]; returned_by: string; closed_at: string };

function roundsOf(skill: SkillRecord): StoredRound[] {
  const row = skill as SkillRecord & { test_rounds?: StoredRound[] };
  row.test_rounds ??= [];
  return row.test_rounds;
}

function testerRound(tester: SkillTester): number {
  return Number((tester as RoundTester).round) || 1;
}

function finishedTester(tester: SkillTester): boolean {
  return tester.status === "complete" || Boolean(tester.verdict.trim());
}

function openComments(skill: SkillRecord): boolean {
  return skill.comments.some((item) => item.status === "open");
}

function closeRound(skill: SkillRecord, tester: SkillTester, returnedBy: string, now: Date): void {
  const row = tester as RoundTester;
  if (finishedTester(tester)) {
    roundsOf(skill).push({
      round: testerRound(tester),
      testers: [structuredClone(row)],
      returned_by: returnedBy,
      closed_at: now.toISOString(),
    });
  }
  row.round = testerRound(tester) + 1;
  row.status = "assigned";
  row.verdict = "";
  row.sent_at = now.toISOString();
  row.finished_at = "";
}

function closeAllRounds(skill: SkillRecord, returnedBy: string, now: Date): void {
  for (const item of skill.testers) closeRound(skill, item, returnedBy, now);
}

export function submitSkill(skill: SkillRecord, who: string, now: Date): SkillRecord {
  if (skill.status !== "draft") throw refuse(409, "not_draft", "Only a draft skill can be sent for review.");
  if (!skill.testers.length) throw refuse(409, "no_testers", "Choose SME reviewers first. A skill goes to the Business Administrator only after MVP review.");
  const next = clone(skill);
  if (next.returned_by) {
    if (openComments(next)) throw refuse(409, "feedback_open", "Resolve open feedback before sending another MVP Test round.");
    closeAllRounds(next, next.returned_by, now);
    next.returned_by = "";
  }
  next.status = "mvp-review";
  recordEvent(next, who, `Sent for SME review · ${next.name}`, now);
  return next;
}

export function assignTesters(skill: SkillRecord, users: { email: string; name: string }[], who: string, now: Date): { skill: SkillRecord; newcomers: SkillTester[] } {
  // "rejected" is how older records stored a rejection; it is a Draft back with its creator.
  if (!["draft", "rejected", "mvp-review", "mvp-complete"].includes(skill.status)) {
    throw refuse(409, "testers_closed", "Testers can be assigned while the skill is a draft or in SME testing.");
  }
  const next = clone(skill);
  const newRound = next.status === "draft" || next.status === "rejected";
  const resend = newRound && Boolean(next.returned_by) && next.testers.length > 0;
  if (resend && openComments(next)) throw refuse(409, "feedback_open", "Resolve open feedback before sending another MVP Test round.");
  const known = new Set(resend || !newRound ? next.testers.map((item) => item.email.toLowerCase()) : []);
  const newcomers: SkillTester[] = [];
  for (const user of users) {
    if (known.has(user.email.toLowerCase())) throw refuse(409, "duplicate_tester", `${user.email} is already assigned to test this skill.`);
    known.add(user.email.toLowerCase());
    newcomers.push({ email: user.email, name: user.name, status: "assigned", verdict: "", round: 1, sent_at: now.toISOString() } as SkillTester);
  }
  if (resend) {
    closeAllRounds(next, next.returned_by, now);
    next.testers = [...next.testers, ...newcomers];
    next.returned_by = "";
  } else if (newRound) {
    next.testers = newcomers;
    next.returned_by = "";
  } else {
    next.testers = [...next.testers, ...newcomers];
  }
  next.status = "mvp-review";
  recordEvent(next, who, `Shared for SME test · ${next.name}`, now);
  return { skill: next, newcomers };
}

// Every SME has finished. All passed: on to the creator to submit. Any other
// outcome: back to Draft for revisions. While an outcome is still missing the
// skill waits at SME review complete.
function closeTesting(skill: SkillRecord, who: string, now: Date): void {
  if (testingPassed(skill) || !skill.testers.every((item) => item.verdict.trim())) {
    skill.status = "mvp-complete";
    return;
  }
  skill.status = "draft";
  skill.returned_by = RETURNED_BY_SME;
  recordEvent(skill, who, `Sent back for revisions · ${skill.name}`, now);
}

const testerOf = (skill: SkillRecord, email: string) => skill.testers.find((item) => item.email.toLowerCase() === email.toLowerCase());

export function completeTest(skill: SkillRecord, email: string, verdict: string, now: Date): SkillRecord {
  if (skill.status !== "mvp-review") throw refuse(409, "testing_closed", "Testing is closed for this skill.");
  const next = clone(skill);
  const mine = testerOf(next, email);
  if (!mine) throw refuse(403, "not_tester", "Only an assigned tester can complete this test.");
  if (mine.status === "complete") throw refuse(409, "already_complete", "Testing is already complete.");
  mine.status = "complete";
  (mine as RoundTester).finished_at = now.toISOString();
  const text = verdict.trim();
  if (text) mine.verdict = text;
  if (next.testers.every((item) => item.status === "complete")) closeTesting(next, mine.name || email, now);
  return next;
}

export function recordVerdict(skill: SkillRecord, email: string, verdict: string, now: Date): SkillRecord {
  if (skill.status !== "mvp-review" && skill.status !== "mvp-complete") throw refuse(409, "testing_closed", "Testing is closed for this skill.");
  const next = clone(skill);
  const mine = testerOf(next, email);
  if (!mine) throw refuse(403, "not_tester", "Only an assigned tester can record a verdict.");
  if (mine.status !== "complete") throw refuse(409, "not_complete", "Mark testing complete before submitting a verdict.");
  const text = verdict.trim();
  if (!text) throw refuse(422, "verdict_required", "A verdict is required.");
  mine.verdict = text;
  if (next.status === "mvp-complete") closeTesting(next, mine.name || email, now);
  return next;
}

// --- publication and decisions ---------------------------------------------------

export function submitForPublication(skill: SkillRecord, who: string, documentId: string, now: Date): SkillRecord {
  if (skill.status !== "mvp-complete" && skill.status !== "needs-review") throw refuse(409, "not_ready", "Finish SME testing before submitting the skill for review.");
  if (!testingPassed(skill)) throw refuse(409, "not_passed", "Every SME must pass the skill before you submit it for review.");
  const wanted = documentId.trim();
  if (!skill.iterations.some((item) => item.id === wanted)) throw refuse(422, "no_document", "Attach a generated test document for the Business Administrator.");
  if (!iterationForCurrentDraft(skill, wanted)) {
    throw refuse(409, "stale_document", "Generate a new test document for this version before submitting it for review.");
  }
  const next = clone(skill);
  next.publication_document = wanted;
  next.status = "needs-review";
  recordEvent(next, who, `Submitted for publication · ${next.name}`, now);
  return next;
}

/** A test document from a previous approved version cannot be attached to this draft. */
export function iterationForCurrentDraft(skill: SkillRecord, iterationId: string): boolean {
  const item = skill.iterations.find((row) => row.id === iterationId);
  if (!item) return false;
  const generatedFor = item.generated_for.trim();
  if (!generatedFor) return !skill.audit_trail.some((entry) => entry.text.startsWith("New version "));
  return generatedFor === skill.version;
}

export function decideSkill(skill: SkillRecord, decision: string, who: string, now: Date): SkillRecord {
  const chosen = (DECISIONS as Record<string, { status: string; label: string } | undefined>)[decision];
  if (!chosen) throw refuse(422, "invalid_decision", "Decision must be publish, reject, or archive.");
  if (skill.status !== "needs-review") {
    throw refuse(409, "not_pending", "Only a skill its creator has submitted for publication, after MVP review, can be published, rejected, or archived.");
  }
  const next = clone(skill);
  next.status = chosen.status;
  if (decision === "publish") next.approved_by = who;
  if (decision === "reject") next.returned_by = RETURNED_BY_BUSINESS_ADMIN;
  if (decision === "publish") {
    // Counted before this decision's own audit line. The first approval is 1.0, the next is 2.0.
    next.version = `${publishedReleaseNumber(skill) + 1}.0`;
  }
  recordEvent(next, who, `${chosen.label} · ${next.name}`, now);
  return next;
}

// --- comments --------------------------------------------------------------------

export interface CommentInput {
  body: string;
  iterationId: string;
  page: number;
  section: string;
  // The section's id, on a document the agents wrote as sections: one of that document's units.
  sectionId?: string;
}

export function addComment(skill: SkillRecord, author: { email: string; name: string }, input: CommentInput, now: Date): { skill: SkillRecord; documentIndex: number } {
  const iterationId = input.iterationId.trim();
  if (!iterationId) throw refuse(422, "missing_iteration", "Choose the generated document this comment belongs to.");
  const index = skill.iterations.findIndex((item) => item.id === iterationId);
  if (index < 0) throw refuse(422, "unknown_iteration", "That generated document was not found.");
  const section = input.section.split(/\s+/).filter(Boolean).join(" ").slice(0, 200);
  if (input.page < 0 || input.page > pageCount(skill.iterations[index].output) || (section && !input.page)) {
    throw refuse(422, "bad_page", "That page is not in this document.");
  }
  const sectionId = (input.sectionId ?? "").trim();
  if (sectionId) {
    const units = skill.iterations[index].units ?? [];
    if (!section || !units.some((unit) => unit.sectionId === sectionId)) throw refuse(422, "bad_section", "That section is not in this document.");
  }
  const next = clone(skill);
  const authorTester = testerOf(next, author.email);
  next.comments.push({
    id: token(4), author_email: author.email, author_name: author.name, body: input.body, status: "open", parent_id: "",
    iteration_id: iterationId, page: input.page, section, ...(sectionId ? { section_id: sectionId } : {}), created_at: nowLabel(now),
    ...(authorTester ? { round: testerRound(authorTester) } : {}),
  });
  return { skill: next, documentIndex: index + 1 };
}

export function replyToComment(skill: SkillRecord, author: { email: string; name: string }, commentId: string, body: string, status: string, now: Date): { skill: SkillRecord; root: SkillComment } {
  const text = body.trim();
  if (!text) throw refuse(422, "reply_required", "A response is required.");
  if (status !== "resolved" && status !== "outstanding") throw refuse(422, "bad_status", "Status must be resolved or outstanding.");
  const next = clone(skill);
  const root = next.comments.find((item) => item.id === commentId);
  if (!root || root.parent_id) throw refuse(404, "comment_not_found", "Comment not found.");
  next.comments.push({
    id: token(4), author_email: author.email, author_name: author.name, body: text, status: "", parent_id: commentId,
    iteration_id: root.iteration_id, page: 0, section: "", created_at: nowLabel(now),
  });
  root.status = status;
  return { skill: next, root };
}

export function setCommentStatus(skill: SkillRecord, commentId: string, status: string): SkillRecord {
  if (!["resolved", "outstanding", "open"].includes(status)) throw refuse(422, "bad_status", "Status must be resolved, outstanding, or open.");
  const next = clone(skill);
  const match = next.comments.find((item) => item.id === commentId);
  if (!match) throw refuse(404, "comment_not_found", "Comment not found.");
  if (match.parent_id) throw refuse(422, "not_root", "Status applies to the original comment.");
  match.status = status;
  return next;
}

// --- versions --------------------------------------------------------------------

// "1.0" is release 1, "2.1" is release 2 with one unapproved edit.
// A bare integer is a legacy draft label ("1", "01", "10") except on a
// published skill, where it is a whole release.
export function parseSkillVersion(label: string, status = ""): { major: number; minor: number } {
  const value = label.trim();
  const dotted = /^(\d+)\.(\d+)$/.exec(value);
  if (dotted) return { major: Number(dotted[1]), minor: Number(dotted[2]) };
  if (/^\d+$/.test(value)) {
    const n = Number(value);
    return status === "published" ? { major: n, minor: 0 } : { major: 0, minor: n };
  }
  return { major: 0, minor: 0 };
}

export function publishedReleaseNumber(skill: SkillRecord): number {
  const fromAudit = skill.audit_trail.filter((entry) => entry.text.startsWith("Published · ")).length;
  const dotted = /^\d+\.\d+$/.test(skill.version.trim());
  // A published skill with an empty trail would otherwise approve as 1.0 again.
  // Integer draft labels are not releases; take the major from a published
  // skill, or from a dotted label such as 1.1 after Start new version.
  const fromVersion = skill.status === "published" || dotted ? parseSkillVersion(skill.version, skill.status).major : 0;
  return Math.max(fromAudit, fromVersion);
}

/** An edit while the skill is not approved: 0.1 → 0.2, 1.1 → 1.2, 2.0 → 2.1. */
export function bumpMinorVersion(label: string, status = ""): string {
  const { major, minor } = parseSkillVersion(label, status);
  return `${major}.${minor + 1}`;
}

// The parts a person would call the skill. A chat reply also rewrites the model,
// the derived markdown, and the conversation summary; those do not count.
export function definitionSnapshot(skill: SkillRecord): string {
  return JSON.stringify({
    name: skill.name,
    document_type: skill.document_type,
    description: skill.description,
    department: skill.department,
    instructions: skill.instructions,
    guardrails: skill.guardrails,
    criteria: skill.criteria,
    skill_type: skill.skill_type,
    kind: skill.kind,
    restrict_sources: skill.restrict_sources,
    do_not_use: skill.do_not_use,
    trigger_phrases: skill.trigger_phrases,
    verbatim_text: skill.verbatim_text,
    create_step: skill.create_step,
    structuring_questions: skill.structuring_questions,
    instruction_text: skill.instruction_text ?? "",
    sections: skill.sections.map((item) => ({ name: item.name, content: item.content })),
    files: skill.files.map((item) => ({ id: item.id, name: item.name, kind: item.kind, stage: item.stage })),
  });
}

export function skillDefinitionChanged(before: SkillRecord, after: SkillRecord): boolean {
  return definitionSnapshot(before) !== definitionSnapshot(after);
}

export const NEEDS_NEW_VERSION = "This skill is approved. Press Start new version before changing it.";
export const RESTORE_WHILE_PUBLISHED = "A published skill cannot be restored; press Start new version first.";

// Only the Start new version action uses this. A save, a file change, or a chat
// turn on an approved skill is refused, so the approved copy stays available.
// The draft steps the decimal (1.0 → 1.1). The next whole number is written
// only when that draft is approved, and the audit trail records who started it.
// Testers, their verdicts, and the attached publication document belong to the
// last approved round; leaving them would skip a new SME round.
export function startNewVersion(skill: SkillRecord, who: string, now: Date): SkillRecord {
  if (skill.status !== "published") throw refuse(409, "not_published", "Only an approved skill can start a new version.");
  const next = clone(skill);
  next.status = "draft";
  next.version = bumpMinorVersion(skill.version, skill.status);
  next.returned_by = "";
  next.testers = [];
  next.publication_document = "";
  next.iterations = [];
  next.comments = [];
  // A revision still pending belongs to the approved round's comments, which leave with it.
  for (const revision of next.feedback_revisions ?? []) {
    if (revision.status === "pending") Object.assign(revision, { status: "superseded", decided_at: now.toISOString(), decided_by: "" });
  }
  recordEvent(next, who, `New version ${next.version} · ${next.name}`, now);
  return next;
}

// --- restore ---------------------------------------------------------------------

// What a restore leaves with the living record rather than taking from the old
// one: identity and lifecycle, review state, and the record of what happened
// (the intake ledger is append-only: a restore never takes a decision back), and the templates the published
// versions were pinned to, which their real documents still render with (render/templatePin.ts).
export const HELD_ON_RESTORE = new Set(["id", "owner", "status", "version", "approved_by", "testers", "comments", "feedback_revisions", "iterations", "messages", "session_events", "audit_trail", "import_provenance", "intake_ledger", "template_pins"]);

// Restoring appends; it does not rewrite. A field the old version did not have
// is reset to its default, not kept from the current record.
export function restoreVersion(skill: SkillRecord, raw: unknown, version: number): SkillRecord {
  if (skill.status === "published") throw refuse(409, "published", RESTORE_WHILE_PUBLISHED);
  const source = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const taken = Object.fromEntries(Object.entries(source).filter(([key]) => !HELD_ON_RESTORE.has(key)));
  const held = Object.fromEntries(Object.entries(skill).filter(([key]) => HELD_ON_RESTORE.has(key)));
  const restored = SkillRecord.parse({ ...taken, ...held, id: skill.id });
  void version;
  return restored;
}
