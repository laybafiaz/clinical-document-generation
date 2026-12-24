import { z } from "zod";

// What the generate route forwards to the browser of the document agents' own stream, so the "How it's built"
// view can show the agents working (DG3-NEW-020). Sent as its own SSE event, `agents`, beside the existing
// unit-start, unit, done and error events, which are unchanged. Identifiers and counts only: never a unit's
// text, heading, citations or note, never a prompt and never the agents' error message. Shared, with no server
// import, so the route builds and the browser reads the same type.

export const AGENT_ACTIVITY_EVENT = "agents";

// The statuses the web keeps from an agent (server/documents/agentGeneration.ts agentStatus maps every other
// one onto these), so the view shows the status the document shows.
export const ACTIVITY_STATUSES = ["FILLED_CITED", "NEEDS_AUTHOR", "NEEDS_VALIDATION"] as const;
export type ActivityStatus = (typeof ACTIVITY_STATUSES)[number];

const Id = z.string().min(1).max(256);
const Count = z.number().int().nonnegative();

// One sub-agent's share of a run, as the agents' composer counts it (shared/composer.py _Steps.as_dict).
export const StepTotals = z.object({ calls: Count, elapsedMs: z.number().nonnegative(), failures: Count });
export type StepTotals = z.output<typeof StepTotals>;
export const Steps = z.record(Id, StepTotals);
export type Steps = z.output<typeof Steps>;

// Which run of the generation an event belongs to: the run's correlationId (`<generation id>.<run number>`,
// agentGeneration.ts agentRuns) and its place among the generation's runs.
const Where = {
  correlationId: Id,
  run: z.number().int().min(1),
  runs: z.number().int().min(1),
};

// The agents' own event identity (envelope runId and seq), so a reader can drop an event it has already seen.
const Identity = { runId: Id, seq: z.number().int().min(1) };

export const AgentActivity = z.discriminatedUnion("type", [
  // A run was sent to the agents: the sections it asked for, in order, and every section of the generation's
  // runs, so a reader counts and shows the whole generation from its first run. Optional: a reader without it
  // knows only the runs that have started.
  z.object({ type: z.literal("run"), ...Where, sectionIds: z.array(Id), generationSectionIds: z.array(Id).optional() }),
  // A section's unit arrived, from the sub-agent the agents name.
  z.object({
    type: z.literal("unit"),
    ...Where,
    ...Identity,
    agent: Id,
    sectionId: Id,
    index: Count,
    total: Count,
    elapsedMs: z.number().nonnegative().optional(),
    status: z.enum(ACTIVITY_STATUSES),
  }),
  // A run ended with done: its counts and, when the agents send them, each sub-agent's steps.
  z.object({
    type: z.literal("done"),
    ...Where,
    ...Identity,
    agent: Id,
    generated: Count,
    byStatus: z.record(Id, Count),
    steps: Steps.optional(),
  }),
  // The generation stopped: the code, the section it stopped at and the sub-agent that failed, when known.
  // runId and seq are absent when the stop was not an agents' event (a dropped connection, a refusal).
  z.object({
    type: z.literal("stop"),
    ...Where,
    runId: Id.optional(),
    seq: z.number().int().min(1).optional(),
    agent: Id.optional(),
    code: Id,
    sectionId: Id.optional(),
    failedAgent: Id.optional(),
    steps: Steps.optional(),
  }),
]);
export type AgentActivity = z.output<typeof AgentActivity>;

// The activity as the browser receives it, or null for a frame it cannot read (dropped, never thrown).
export function readActivity(data: unknown): AgentActivity | null {
  const parsed = AgentActivity.safeParse(data);
  return parsed.success ? parsed.data : null;
}
