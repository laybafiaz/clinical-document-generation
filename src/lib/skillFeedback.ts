import type { FeedbackRevision, SkillFeedbackItem } from "@/lib/client/backend";
import type { SkillIteration } from "@/lib/skillOptimize";

export type FeedbackState = SkillFeedbackItem["feedback"];
export type FeedbackFilter = "open" | "applied" | "dismissed" | "all";

const STATE_LABEL: Record<FeedbackState, string> = {
  new: "New",
  selected: "Selected",
  applied: "Incorporated",
  dismissed: "Dismissed",
};

export function feedbackStateLabel(state: FeedbackState): string {
  return STATE_LABEL[state] ?? state;
}

export const FEEDBACK_FILTERS: { id: FeedbackFilter; label: string }[] = [
  { id: "open", label: "To review" },
  { id: "applied", label: "Incorporated" },
  { id: "dismissed", label: "Dismissed" },
  { id: "all", label: "All" },
];

export function matchesFilter(item: Pick<SkillFeedbackItem, "feedback">, filter: FeedbackFilter): boolean {
  if (filter === "all") return true;
  if (filter === "open") return item.feedback === "new" || item.feedback === "selected";
  return item.feedback === filter;
}

export function filterCounts(items: Pick<SkillFeedbackItem, "feedback">[]): Record<FeedbackFilter, number> {
  return {
    open: items.filter((item) => matchesFilter(item, "open")).length,
    applied: items.filter((item) => matchesFilter(item, "applied")).length,
    dismissed: items.filter((item) => matchesFilter(item, "dismissed")).length,
    all: items.length,
  };
}

// The skill-wide fields a revision can change (server/skills/feedback.ts DEFINITION_FIELDS).
const FIELD_LABEL: Record<string, string> = {
  name: "Name",
  description: "Description",
  instructions: "Instructions",
  guardrails: "Guardrails",
  criteria: "Criteria",
  do_not_use: "Do not use",
  verbatim_text: "Verbatim text",
  skill_type: "Skill type",
  document_type: "Document type",
};

export function fieldLabel(field: string): string {
  return FIELD_LABEL[field] ?? field.replace(/_/g, " ");
}

const HEADING = /^##\s+(.*?)(?:\s*\{#([\w-]+)\})?\s*$/;

function slug(text: string): string {
  return text
    .toLowerCase()
    .replace(/^[\d.\s]+/, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
}

// Section ids to headings, named the way lib/skill.ts parseSkill names them: the {#id} anchor, else the heading's
// slug. That module reads node:crypto, so the browser cannot import it.
export function sectionHeadings(markdown: string): Map<string, string> {
  const headings = new Map<string, string>();
  for (const line of markdown.split("\n")) {
    const match = HEADING.exec(line);
    if (!match) continue;
    const heading = match[1].trim();
    headings.set(match[2] ?? slug(heading), heading);
  }
  return headings;
}

// A removed section is no longer in the skill, so its id is all there is to show.
export function sectionLabel(id: string, headings: Map<string, string>): string {
  return headings.get(id) ?? id.replace(/-/g, " ");
}

export function commentPlace(item: Pick<SkillFeedbackItem, "document" | "page" | "section">): string {
  return [
    item.document ? `Document ${item.document}` : "Removed document",
    item.page ? `page ${item.page}` : "",
    item.section.trim(),
  ]
    .filter(Boolean)
    .join(" · ");
}

export function pendingRevision(revisions: FeedbackRevision[]): FeedbackRevision | undefined {
  return revisions.find((item) => item.status === "pending");
}

// What the creator can still change on a comment: an incorporated one is in the skill, and one in the pending
// revision waits for Accept or Discard (server/skills/feedback.ts setFeedbackState).
export function canChangeState(item: Pick<SkillFeedbackItem, "id" | "feedback">, pending: FeedbackRevision | undefined): boolean {
  return item.feedback !== "applied" && !pending?.comment_ids.includes(item.id);
}

// A re-run repeats the baseline document's answers (to its inputs and its structuring questions), test case and
// model, so a comparison shows what the revision
// changed rather than different settings. A document the agents wrote records the skill's chat model, which the
// model path refuses for test documents, so only a model-path document's model is repeated.
export function rerunSettings(iteration?: Pick<SkillIteration, "model" | "answers" | "structuring_answers" | "test_inputs" | "engine">): {
  model?: string;
  options?: { answers?: Record<string, string>; structuring?: Record<string, string>; test_inputs?: string };
} {
  if (!iteration) return {};
  const answers = iteration.answers && Object.keys(iteration.answers).length ? iteration.answers : undefined;
  const structuring = iteration.structuring_answers && Object.keys(iteration.structuring_answers).length ? iteration.structuring_answers : undefined;
  const testInputs = iteration.test_inputs?.trim() || undefined;
  const options = { ...(answers ? { answers } : {}), ...(structuring ? { structuring } : {}), ...(testInputs ? { test_inputs: testInputs } : {}) };
  return {
    model: iteration.engine === "agents" ? undefined : iteration.model?.trim() || undefined,
    options: Object.keys(options).length ? options : undefined,
  };
}

// The test documents a revision is judged on: its baseline (the latest document before it) and the latest document
// generated after it, before the next revision. Iterations are kept in order and their created_at is a display
// label, so position decides, not time.
export function revisionDocuments(
  revision: Pick<FeedbackRevision, "id" | "baseline_iteration_id">,
  revisions: Pick<FeedbackRevision, "id" | "baseline_iteration_id">[],
  iterations: Pick<SkillIteration, "id">[],
): { before?: string; after?: string } {
  const start = iterations.findIndex((item) => item.id === revision.baseline_iteration_id);
  if (start === -1) return {};
  const at = revisions.findIndex((item) => item.id === revision.id);
  const next = at === -1 ? undefined : revisions[at + 1];
  const stop = next ? iterations.findIndex((item) => item.id === next.baseline_iteration_id) : -1;
  const end = stop === -1 ? iterations.length - 1 : stop;
  return { before: iterations[start].id, after: end > start ? iterations[end].id : undefined };
}
