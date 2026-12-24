import type { SkillDetail } from "@/lib/client/backend";
import { OWNER_FILE_KINDS } from "@/shared/skillFiles";

export type SkillFile = NonNullable<SkillDetail["files"]>[number];
export type SkillIteration = NonNullable<SkillDetail["iterations"]>[number];
export type FileKind =
  | "reference"
  | "training"
  | "validation"
  | "template"
  | "style-guide"
  | "test-result"
  | "test-input"
  | "test-template"
  | "test-training"
  | "test-validation";
export type FileStage = "creation" | "training" | "validation" | "testing";
export type DetailView = "skill" | "optimize" | "feedback" | "journey";

export const FILE_PAGE = 4;
export const DOC_PAGE = 4;

const KIND_LABEL: Record<string, string> = {
  reference: "Input",
  training: "Output file",
  validation: "Validation",
  template: "Template",
  "style-guide": "Style guide",
  "test-result": "Test result",
  "test-input": "Input",
  "test-template": "Template",
  "test-training": "Output file",
  "test-validation": "Validation",
};

const STAGE_LABEL: Record<string, string> = {
  creation: "Creation",
  training: "Training",
  validation: "Validation",
  testing: "Testing",
};

// The roles and their stages are the shared table (shared/skillFiles.ts), the one the server checks; only the labels
// live here.
const OWNER_LABELS = { reference: "Input", template: "Output template", training: "Output file", validation: "Validation example" } as const;
export const KIND_OPTIONS: { id: FileKind; label: string; stage: FileStage }[] = (Object.keys(OWNER_FILE_KINDS) as (keyof typeof OWNER_FILE_KINDS)[]).map((id) => ({ id, label: OWNER_LABELS[id], stage: OWNER_FILE_KINDS[id] }));

// The kind a file attached in the chat starts as, from its name; the creator changes it on the file's capsule.
export function guessFileKind(name: string): FileKind {
  const lower = name.toLowerCase();
  const offered = (id: string) => KIND_OPTIONS.some((item) => item.id === id);
  if (/template/.test(lower)) return "template";
  if (/style[ _-]?guide|\bgsg\b/.test(lower) && offered("style-guide")) return "style-guide" as FileKind;
  if (/ground[ _-]?truth|gold|example|completed|final|sample[ _-]?output/.test(lower)) return "training";
  return "reference";
}

export const stageOfKind = (kind: string): FileStage => KIND_OPTIONS.find((item) => item.id === kind)?.stage ?? "creation";

// The same four kinds for an SME tester's own documents. A tester's runs read
// only these, never the creator's documents.
export const TESTER_KIND_OPTIONS: { id: FileKind; label: string; stage: FileStage }[] = KIND_OPTIONS.map((item) => ({ ...item, id: `test-${item.id === "reference" ? "input" : item.id}` as FileKind, stage: "testing" }));

const TESTER_KINDS = new Set<string>(TESTER_KIND_OPTIONS.map((item) => item.id));

// What an SME can upload on the test page: the four kinds above, plus a test result for the reviewers.
export const SME_UPLOAD_OPTIONS: { id: FileKind; label: string; stage: FileStage }[] = [
  ...TESTER_KIND_OPTIONS,
  { id: "test-result", label: "Test result", stage: "testing" },
];

export function isTesterInput(kind: string): boolean {
  return TESTER_KINDS.has(kind);
}

export function kindLabel(kind: string): string {
  return KIND_LABEL[kind] ?? kind;
}

export function stageLabel(stage: string): string {
  return STAGE_LABEL[stage] ?? stage;
}

export function supportingFiles(files: SkillFile[]): SkillFile[] {
  return files.filter((file) => file.stage !== "testing" && file.kind !== "test-result");
}

export function testResultFiles(files: SkillFile[]): SkillFile[] {
  return files.filter((file) => !TESTER_KINDS.has(file.kind) && (file.stage === "testing" || file.kind === "test-result"));
}

export function testInputFiles(files: SkillFile[], email: string | undefined): SkillFile[] {
  const needle = (email ?? "").toLowerCase();
  return files.filter((file) => TESTER_KINDS.has(file.kind) && (file.uploaded_by ?? "").toLowerCase() === needle);
}

export type VerdictOutcome = "passed" | "revisions";

/** Stored as the tester's verdict text: "Passed", "Passed: note" or "Needs revisions: note". */
export function formatVerdict(outcome: VerdictOutcome, note: string): string {
  const text = note.trim();
  const label = outcome === "passed" ? "Passed" : "Needs revisions";
  return text ? `${label}: ${text}` : label;
}

/** Reads the outcome back; older free-text verdicts ("pass", "needs changes") map onto the same two. */
export function parseVerdict(text?: string | null): { outcome: VerdictOutcome | null; note: string } {
  const value = (text ?? "").trim();
  const passed = value.match(/^pass(?:ed)?\b[\s:.,-]*([\s\S]*)$/i);
  if (passed) return { outcome: "passed", note: passed[1].trim() };
  const revisions = value.match(/^needs?\s+(?:revisions?|changes?)\b[\s:.,-]*([\s\S]*)$/i);
  if (revisions) return { outcome: "revisions", note: revisions[1].trim() };
  return { outcome: null, note: value };
}

/** Why the creator cannot submit the skill for Business Administrator review yet, or null when they can. */
export function publicationBlocker(skill: SkillDetail | null | undefined): string | null {
  if (!skill) return "Save the skill first.";
  const testers = skill.testers ?? [];
  if (skill.status === "needs-review") return "Already submitted. The Business Administrator is reviewing it.";
  if (skill.status === "published") return "Already published.";
  if (skill.status === "archived") return "Archived by the Business Administrator.";
  if (skill.status === "rejected" || (skill.status === "draft" && skill.returned_by === "business-admin")) {
    return "The Business Administrator rejected it. Revise it, then send it for MVP Test again.";
  }
  if (skill.status === "draft" && skill.returned_by === "sme") {
    return "An SME asked for revisions. Revise it, then send it for MVP Test again.";
  }
  if (skill.status === "draft" || testers.length === 0) return "Send the skill for MVP Test first. Every tester must pass it.";
  const waiting = testers.filter((item) => item.status !== "complete").length;
  if (waiting > 0) return `Waiting on MVP Test: ${testers.length - waiting} of ${testers.length} testers have finished.`;
  const notPassed = testers.filter((item) => parseVerdict(item.verdict).outcome !== "passed");
  if (notPassed.length > 0) {
    const names = notPassed.map((item) => item.name || item.email).join(", ");
    return `Every SME must pass the skill first. Not passed yet: ${names}.`;
  }
  return null;
}

const SKILL_STATUS_LABELS: Record<string, string> = {
  session: "Draft",
  draft: "Draft",
  "mvp-review": "MVP Test",
  "mvp-complete": "MVP Test Complete",
  "needs-review": "Admin Review",
  published: "Approved",
  rejected: "Rejected",
  archived: "Archived",
};

export function skillStatusLabel(status: string): string {
  if (SKILL_STATUS_LABELS[status]) return SKILL_STATUS_LABELS[status];
  const plain = status.replace(/-/g, " ").trim();
  return plain ? plain[0].toUpperCase() + plain.slice(1) : "";
}

export function rejectedByAdmin(skill: { status?: string; returned_by?: string }): boolean {
  return skill.status === "rejected" || (skill.status === "draft" && skill.returned_by === "business-admin");
}

export function skillStageLabel(skill: { status?: string; returned_by?: string }): string {
  if (rejectedByAdmin(skill)) return "Rejected";
  return skillStatusLabel(skill.status ?? "");
}

/** Approved releases read v1, v2. Unapproved edits read v0.1, v1.2. Older integer drafts, padded or not, read Draft 1. */
export function versionLabel(version: string | undefined): string {
  const value = (version ?? "").trim();
  if (!value) return "Draft";
  const dotted = /^(\d+)\.(\d+)$/.exec(value);
  if (dotted) {
    const major = Number(dotted[1]);
    const minor = Number(dotted[2]);
    return minor === 0 && major >= 1 ? `v${major}` : `v${major}.${minor}`;
  }
  if (/^\d+$/.test(value)) return `Draft ${Number(value)}`;
  return `v${value}`;
}

export function documentTitle(iterations: SkillIteration[], id: string): string {
  const index = iterations.findIndex((item) => item.id === id);
  return index === -1 ? "Document" : `Document ${index + 1}`;
}

// SME feedback stays visible from the first Send for Review through the Business Administrator's decision.
const FEEDBACK_STATUSES = new Set(["mvp-review", "mvp-complete", "needs-review", "published", "rejected", "archived"]);

/** A Draft that was sent back keeps its feedback: the creator revises from it. */
export function hasFeedbackView(skill: Pick<SkillDetail, "status" | "returned_by">): boolean {
  return FEEDBACK_STATUSES.has(skill.status) || (skill.status === "draft" && Boolean(skill.returned_by));
}

export function viewsFor(skill: Pick<SkillDetail, "status" | "returned_by">): DetailView[] {
  return hasFeedbackView(skill) ? ["skill", "optimize", "feedback"] : ["skill", "optimize"];
}

export function viewLabel(view: DetailView): string {
  if (view === "optimize") return "Optimize";
  if (view === "feedback") return "Feedback";
  if (view === "journey") return "Journey";
  return "Skill";
}
