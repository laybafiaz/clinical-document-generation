// What a test run from the Builder chat reports (agent-conduct design 6.2, step 3): per section its status and
// citation count, the decisions it left for the author, the run's input notes, the transcript line that records it,
// and the one line the next Builder turn reads about it. Pure: no I/O, so the route, the transcript and the turn
// context read the same rules. Never the document's text: headings, statuses, counts and reasons only.
import { classify, decisionsView, REASON_TEXT, type DecisionSection } from "../../lib/decisions";
import { inputNotice, readSampleUnits, SAMPLE_UNIT_STATUSES, STATUS_LABELS, unitHeading, type SampleUnit, type SampleUnitStatus } from "../../lib/sampleRun";
import type { Unit } from "../../lib/types";
import type { SkillRunDecision, SkillRunResult, SkillRunSection } from "../../shared/api/sessions";
import type { SkillIteration, SkillMessage, SkillRunSummary } from "../../shared/api/skills";

// What the decisions read of the skill (documents/decisions.ts decisionSections).
export interface RunOutline {
  sections: DecisionSection[];
  knownInputs: ReadonlySet<string>;
}

// A sample unit as the decisions read a document's unit. A sample keeps no unit version or time of its own; the
// iteration's time stands in, and no decision of a sample run has a stored answer.
function asUnit(unit: SampleUnit, iteration: Pick<SkillIteration, "id" | "created_at">): Unit {
  return {
    id: `${iteration.id}:${unit.sectionId}`,
    docId: iteration.id,
    sectionId: unit.sectionId,
    heading: unit.heading,
    contentMd: unit.contentMd,
    citations: unit.citations,
    confidence: 0,
    status: unit.status as Unit["status"],
    modelId: "",
    skillRev: "",
    version: 1,
    updatedAt: iteration.created_at,
    note: unit.note,
  };
}

function sectionOf(unit: SampleUnit): SkillRunSection {
  const reason = unit.status === "NEEDS_AUTHOR" ? classify(unit).reason : null;
  return {
    id: unit.sectionId,
    name: unitHeading(unit),
    status: unit.status,
    reason,
    reason_text: reason ? REASON_TEXT[reason] : null,
    citations: unit.citations.length,
  };
}

export function statusCounts(units: readonly Pick<SampleUnit, "status">[]): Record<SampleUnitStatus, number> {
  const counts = Object.fromEntries(SAMPLE_UNIT_STATUSES.map((status) => [status, 0])) as Record<SampleUnitStatus, number>;
  for (const unit of units) counts[unit.status] += 1;
  return counts;
}

// The result card's content for one iteration: its sections in the document's order, the counts by status, and the
// decisions it leaves for the author, numbered in outline order with the options that fit each reason.
export function runResult(iteration: SkillIteration, documentNumber: number, outline: RunOutline, extra: { dropped?: string[] } = {}): SkillRunResult {
  const units = readSampleUnits(iteration.units);
  const view = decisionsView({
    documentId: iteration.id,
    sections: outline.sections,
    units: units.map((unit) => asUnit(unit, iteration)),
    records: {},
    documentSources: iteration.source_ids ?? [],
    knownInputs: outline.knownInputs,
  });
  const decisions: SkillRunDecision[] = view.decisions.map((decision) => ({
    number: decision.number,
    section_id: decision.sectionId,
    heading: decision.heading,
    reason: decision.reason,
    reason_text: decision.reasonText,
    input_key: decision.inputKey ?? null,
    options: decision.options.map((option) => ({ id: option.id, label: option.label, effect: option.effect })),
    default: decision.default,
  }));
  const notes = iteration.input_notes ?? {};
  return {
    iteration_id: iteration.id,
    document_number: documentNumber,
    engine: iteration.engine === "agents" ? "agents" : "model",
    sections: units.map(sectionOf),
    counts: statusCounts(units),
    decisions,
    input_notes: notes,
    input_notice: inputNotice(notes),
    stop: iteration.stop ? { code: iteration.stop.code, message: iteration.stop.message } : null,
    dropped_files: [...(extra.dropped ?? [])],
  };
}

export function runSummary(result: SkillRunResult): SkillRunSummary {
  return {
    iteration_id: result.iteration_id,
    counts: { ...result.counts },
    open_decisions: result.decisions.map((decision) => ({ section_id: decision.section_id, heading: decision.heading, reason: decision.reason })),
  };
}

const plural = (count: number, one: string, many = `${one}s`): string => `${count} ${count === 1 ? one : many}`;

// "2 filled, cited; 1 needs an author": the statuses that occur, in the statuses' own order.
export function countsLine(counts: Readonly<Record<string, number>>): string {
  return SAMPLE_UNIT_STATUSES.filter((status) => (counts[status] ?? 0) > 0)
    .map((status) => `${counts[status]} ${STATUS_LABELS[status].toLowerCase()}`)
    .join("; ");
}

// The transcript's line for a run: which document it wrote, its sections by status, and the decisions left.
export function runMessageText(result: SkillRunResult): string {
  const document = `Document ${result.document_number} is ready.`;
  if (result.engine !== "agents") return `${document} It was written in one pass, so it has no per-section statuses. Open it to review it.`;
  const parts = [document, `Sections: ${countsLine(result.counts) || "none"}.`];
  // The stop by its code and one fixed sentence: the transcript never carries a run's own words.
  if (result.stop) parts.push(`The run stopped before every section was written (${result.stop.code}).`);
  if (result.dropped_files.length) parts.push(`Left out, since the skill no longer has ${result.dropped_files.length === 1 ? "it" : "them"}: ${result.dropped_files.join(", ")}.`);
  if (result.decisions.length) {
    const named = result.decisions.map((decision) => decision.heading).join(", ");
    parts.push(`${plural(result.decisions.length, "decision is", "decisions are")} left for you: ${named}.`);
  } else parts.push("No decision is left for you.");
  return parts.join(" ");
}

// The assistant line a run writes into the session. It asks nothing and holds no confirmation, so a short yes or no
// after it answers nothing.
export function runMessage(result: SkillRunResult, at: Date): SkillMessage {
  return { role: "assistant", kind: "run", text: runMessageText(result), created_at: at.toISOString(), asks: [], confirms: [], run: runSummary(result) };
}

// The session's latest run, when it has one.
export function lastRun(messages: readonly SkillMessage[]): SkillRunSummary | undefined {
  return [...messages].reverse().find((message) => message.kind === "run" && message.run)?.run;
}

// The one line the next Builder turn reads about the last run: the counts by status and the open decisions by
// section and reason. "" when the session has no run.
export function lastRunLine(messages: readonly SkillMessage[]): string {
  const run = lastRun(messages);
  if (!run) return "";
  const open = run.open_decisions.map((decision) => `${decision.heading} (${decision.reason})`).join(", ");
  return `Last test run ${run.iteration_id}: ${countsLine(run.counts) || "no sections"}; open decisions: ${open || "none"}.`;
}
