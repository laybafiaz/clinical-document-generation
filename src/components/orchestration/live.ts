import type { ActivityStatus, AgentActivity, StepTotals } from "@/shared/api/agentActivity";
import type { OrchestrationView, SectionView } from "./viewModel";

// The agents working, live (DG3-NEW-020): a pure reducer over the `agents` events the generate route forwards
// (shared/api/agentActivity.ts), and a selector that lays that state onto the plan's sub-agents and sections.
// The reducer knows no plan, so it can run from the first event of a generation whether or not the "How it's
// built" tab has loaded one; the selector joins the two when both exist. Besides the agents' events, the workspace
// tells it when a generation starts (so the last one's status and totals are never shown as the new attempt's) and
// when the generation's stream ends.
//
// What "writing" means. The agents stream a section's unit when it is finished, in outline order, and send no
// event when a section starts. Their composer starts sections in outline order, so the first section of a run
// not yet streamed has always started: that is the section shown as writing. With sections running at once,
// later ones may have started too; the view does not claim them.

export type SectionLive =
  | { state: "waiting" }
  | { state: "writing" }
  | { state: "done"; status: ActivityStatus; agent: string; elapsedMs?: number }
  | { state: "failed"; code: string; agent?: string };

export interface LogEntry {
  // The event's identity: its runId and seq, or the run's correlationId for an event without one.
  key: string;
  type: AgentActivity["type"];
  run: number;
  runs: number;
  agent?: string;
  sectionId?: string;
  status?: ActivityStatus;
  sections?: number;
  generated?: number;
  code?: string;
}

interface RunLive {
  run: number;
  runs: number;
  sectionIds: string[];
  state: "running" | "done" | "stopped";
}

export interface LiveState {
  // The document the state is of: set when a generation of it starts. Null before any.
  docId: string | null;
  // The generation the events belong to: the shared prefix of its runs' correlationIds. Null before any event.
  generation: string | null;
  status: "idle" | "running" | "done" | "stopped";
  // This generation's runs, by correlationId.
  runs: Record<string, RunLive>;
  // Every section of this generation's runs, started or not, as its first run event names them.
  planned: string[];
  // The sections this generation asked for, in request order, then any section an event named that it did not.
  order: string[];
  // Each section's live state. A section of an earlier generation that this one did not ask for keeps its state.
  sections: Record<string, SectionLive>;
  // Failures this generation, by the sub-agent the stop names.
  failures: Record<string, number>;
  // Each run's steps (done or stop), by correlationId, so a run reported twice is counted once.
  steps: Record<string, Record<string, StepTotals>>;
  // The last LOG_LIMIT events, in arrival order. Kept across generations, so a resumed run continues the log.
  log: LogEntry[];
  // Every event identity applied, so an event seen again changes nothing.
  seen: Record<string, true>;
}

export const LOG_LIMIT = 50;

export const initialLive = (): LiveState => ({
  docId: null,
  generation: null,
  status: "idle",
  runs: {},
  planned: [],
  order: [],
  sections: {},
  failures: {},
  steps: {},
  log: [],
  seen: {},
});

// `<generation id>.<run number>` -> `<generation id>` (agentGeneration.ts agentRuns).
export function generationOf(correlationId: string): string {
  const dot = correlationId.lastIndexOf(".");
  return dot > 0 ? correlationId.slice(0, dot) : correlationId;
}

export function eventKey(event: AgentActivity): string {
  if (event.type === "run") return `run:${event.correlationId}`;
  if (event.runId && event.seq !== undefined) return `${event.runId}:${event.seq}`;
  return `${event.type}:${event.correlationId}`;
}

// What the reducer is told: the agents' events, and the workspace's own two, a generation of `docId` starting and
// its stream ending.
export type LiveAction = AgentActivity | { type: "start"; docId: string } | { type: "end" };

const union = (a: readonly string[], b: readonly string[]): string[] => [...new Set([...a, ...b])];

// A new generation: its runs, failures and steps start again; the sections it asks for, in all its runs, go back
// to waiting; the log and every other section stay.
function adopt(state: LiveState, generation: string, sectionIds: readonly string[], planned: readonly string[]): LiveState {
  const sections = { ...state.sections };
  const asked = union(planned, sectionIds);
  for (const id of asked) sections[id] = { state: "waiting" };
  return { ...state, generation, status: "running", runs: {}, planned: [...planned], order: asked, sections, failures: {}, steps: {} };
}

// A generation of `docId` is starting. Of another document, nothing of the last one's carries over. Of the same
// one, the last generation's status, runs, failures and totals are cleared now rather than at the new one's first
// event, which may never come (a refusal before the agents are called, or the built-in generator), so the view
// never shows them as the new attempt's. The log and each section's last state stay, as between generations.
function started(state: LiveState, docId: string): LiveState {
  if (state.docId !== docId) return { ...initialLive(), docId };
  const sections: Record<string, SectionLive> = {};
  for (const [id, section] of Object.entries(state.sections)) sections[id] = section.state === "writing" ? { state: "waiting" } : section;
  return { ...state, generation: null, status: "idle", runs: {}, planned: [], order: [], sections, failures: {}, steps: {} };
}

// The workspace's generate call, told to the reducer: `start` before the stream is opened, `end` once it has
// ended however it ended. WorkspaceShell sends every generation through this. What `start` resolves to (whether
// the stream finished cleanly) is handed back unchanged.
export function liveGeneration<A extends { docId: string }, R = void>(
  start: (args: A) => Promise<R>,
  dispatch: (action: LiveAction) => void,
): (args: A) => Promise<R> {
  return (args) => {
    dispatch({ type: "start", docId: args.docId });
    return start(args).finally(() => dispatch({ type: "end" }));
  };
}

// The live state of `docId`, or undefined when it is of another document (or of none yet).
export const liveFor = (state: LiveState, docId: string | undefined): LiveState | undefined =>
  docId !== undefined && state.docId === docId ? state : undefined;

// The first section of the running run not yet streamed is writing; no other section is.
function withWriting(state: LiveState): LiveState {
  const sections: Record<string, SectionLive> = {};
  for (const [id, section] of Object.entries(state.sections)) {
    sections[id] = section.state === "writing" ? { state: "waiting" } : section;
  }
  if (state.status === "running") {
    const running = Object.values(state.runs).find((run) => run.state === "running");
    const next = running?.sectionIds.find((id) => (sections[id]?.state ?? "waiting") === "waiting");
    if (next) sections[next] = { state: "writing" };
  }
  return { ...state, sections };
}

const withOrder = (order: string[], id: string | undefined): string[] => (!id || order.includes(id) ? order : [...order, id]);

function logged(state: LiveState, entry: LogEntry): LogEntry[] {
  const log = [...state.log, entry];
  return log.length > LOG_LIMIT ? log.slice(log.length - LOG_LIMIT) : log;
}

export function liveReducer(state: LiveState, event: LiveAction): LiveState {
  if (event.type === "start") return started(state, event.docId);
  // The stream ended. A generation still running had no done or stop from the agents (the connection dropped, or
  // the route stopped before they did): it is stopped, and no section is shown as writing.
  if (event.type === "end") return state.status === "running" ? withWriting({ ...state, status: "stopped" }) : state;
  const key = eventKey(event);
  if (state.seen[key]) return state;
  const generation = generationOf(event.correlationId);
  let next: LiveState = { ...state, seen: { ...state.seen, [key]: true } };
  if (next.generation !== generation) {
    next = event.type === "run" ? adopt(next, generation, event.sectionIds, event.generationSectionIds ?? []) : adopt(next, generation, [], []);
  }
  const base = { key, type: event.type, run: event.run, runs: event.runs };
  const run = next.runs[event.correlationId];

  switch (event.type) {
    case "run": {
      const sections = { ...next.sections };
      for (const id of event.sectionIds) sections[id] = { state: "waiting" };
      next = {
        ...next,
        status: "running",
        runs: { ...next.runs, [event.correlationId]: { run: event.run, runs: event.runs, sectionIds: event.sectionIds, state: "running" } },
        planned: union(next.planned, event.generationSectionIds ?? []),
        order: event.sectionIds.reduce(withOrder, next.order),
        sections,
        log: logged(next, { ...base, sections: event.sectionIds.length }),
      };
      break;
    }
    case "unit": {
      const done: SectionLive = {
        state: "done",
        status: event.status,
        agent: event.agent,
        ...(event.elapsedMs !== undefined ? { elapsedMs: event.elapsedMs } : {}),
      };
      next = {
        ...next,
        order: withOrder(next.order, event.sectionId),
        sections: { ...next.sections, [event.sectionId]: done },
        log: logged(next, { ...base, agent: event.agent, sectionId: event.sectionId, status: event.status }),
      };
      break;
    }
    case "done": {
      const last = event.run >= event.runs;
      next = {
        ...next,
        status: last ? "done" : next.status,
        runs: run ? { ...next.runs, [event.correlationId]: { ...run, state: "done" } } : next.runs,
        steps: event.steps ? { ...next.steps, [event.correlationId]: event.steps } : next.steps,
        log: logged(next, { ...base, agent: event.agent, generated: event.generated }),
      };
      break;
    }
    case "stop": {
      const sections = { ...next.sections };
      if (event.sectionId) {
        sections[event.sectionId] = { state: "failed", code: event.code, ...(event.failedAgent ? { agent: event.failedAgent } : {}) };
      }
      const failures = { ...next.failures };
      if (event.failedAgent) failures[event.failedAgent] = (failures[event.failedAgent] ?? 0) + 1;
      next = {
        ...next,
        status: "stopped",
        runs: run ? { ...next.runs, [event.correlationId]: { ...run, state: "stopped" } } : next.runs,
        order: withOrder(next.order, event.sectionId),
        sections,
        failures,
        steps: event.steps ? { ...next.steps, [event.correlationId]: event.steps } : next.steps,
        log: logged(next, { ...base, agent: event.failedAgent, sectionId: event.sectionId, code: event.code }),
      };
      break;
    }
  }
  return withWriting(next);
}

// Each sub-agent's calls, time and failures over this generation's runs.
export function totals(state: LiveState): Record<string, StepTotals> {
  const sum: Record<string, StepTotals> = {};
  for (const steps of Object.values(state.steps)) {
    for (const [agent, step] of Object.entries(steps)) {
      const was = sum[agent] ?? { calls: 0, elapsedMs: 0, failures: 0 };
      sum[agent] = { calls: was.calls + step.calls, elapsedMs: was.elapsedMs + step.elapsedMs, failures: was.failures + step.failures };
    }
  }
  return sum;
}

// --- onto the plan ----------------------------------------------------------------------------------------------

export const STATUS_LABELS: Record<ActivityStatus, string> = {
  FILLED_CITED: "filled",
  NEEDS_AUTHOR: "needs author",
  NEEDS_VALIDATION: "needs validation",
};

// A section's live state in words: the badge reads this, so the state is never colour alone. A section still
// waiting when the generation has ended will not be written by it.
export function sectionLabel(section: SectionLive, status: LiveState["status"] = "running"): string {
  switch (section.state) {
    case "waiting":
      return status === "stopped" || status === "done" ? "Not written" : "Waiting";
    case "writing":
      return "Writing";
    case "done":
      return section.status === "FILLED_CITED" ? "Done: filled" : section.status === "NEEDS_AUTHOR" ? "Needs author" : "Needs validation";
    case "failed":
      return "Failed";
  }
}

export interface LiveSubAgent {
  // The plan's sections this sub-agent is writing now.
  writing: SectionView[];
  // Sections streamed this generation that the agents say it wrote.
  done: number;
  failures: number;
  // Its calls, time and failures once a run has reported them.
  totals: StepTotals | null;
}

export interface LiveView {
  status: LiveState["status"];
  // Sections of this generation that are done, out of all it asks for in its runs, started or not.
  done: number;
  total: number;
  // The plan's sections by id, with their live state (undefined for a section this generation has not named).
  sections: Record<string, SectionLive | undefined>;
  subAgents: Record<string, LiveSubAgent>;
  // A unit the agents attribute to the document agent itself (a condition it decided), counted there.
  orchestratorDone: number;
  // The section being written and the sub-agent the plan sends it to.
  writing: { section: SectionView; writer: string } | null;
  // The id of the section being written, whether or not the plan names it.
  writingId: string | null;
  // Steps for a sub-agent the plan does not list, so no call goes uncounted.
  otherTotals: Record<string, StepTotals>;
}

const sectionName = (byId: Map<string, SectionView>, id: string | undefined): string => {
  if (!id) return "a section";
  const section = byId.get(id);
  return section ? `${section.position}. ${section.heading}` : id;
};

// One event, in words: "evidence_writer wrote 3. Background — filled". Section names come from the plan when
// there is one, else the section's id.
export function logLine(entry: LogEntry, byId: Map<string, SectionView> = new Map()): string {
  const of = entry.runs > 1 ? ` (run ${entry.run} of ${entry.runs})` : "";
  switch (entry.type) {
    case "run":
      return `Run ${entry.run} of ${entry.runs} started: ${entry.sections} section${entry.sections === 1 ? "" : "s"}`;
    case "unit":
      return `${entry.agent} wrote ${sectionName(byId, entry.sectionId)} — ${entry.status ? STATUS_LABELS[entry.status] : "done"}`;
    case "done":
      return `Run ${entry.run} of ${entry.runs} done: ${entry.generated} section${entry.generated === 1 ? "" : "s"}`;
    case "stop":
      return `${entry.agent ?? "The document agents"} failed on ${sectionName(byId, entry.sectionId)} (${entry.code}); generation stopped${of}`;
  }
}

export function liveView(state: LiveState, view: OrchestrationView | null): LiveView {
  const planSections = view?.sections ?? [];
  const byId = new Map(planSections.map((section) => [section.id, section]));
  const asked = new Set([...state.planned, ...Object.values(state.runs).flatMap((run) => run.sectionIds)]);
  const inGeneration = state.order.filter((id) => asked.has(id) || state.sections[id]?.state !== "waiting");
  const sum = totals(state);
  const finished = state.status === "done" || state.status === "stopped";

  const sections: Record<string, SectionLive | undefined> = {};
  for (const section of planSections) sections[section.id] = state.sections[section.id];

  const names = new Set((view?.subAgents ?? []).map((sub) => sub.name));
  const subAgents: Record<string, LiveSubAgent> = {};
  for (const sub of view?.subAgents ?? []) {
    subAgents[sub.name] = {
      writing: sub.writes.filter((section) => state.sections[section.id]?.state === "writing"),
      done: 0,
      failures: state.failures[sub.name] ?? 0,
      totals: finished && sum[sub.name] ? sum[sub.name] : null,
    };
  }
  let orchestratorDone = 0;
  for (const id of inGeneration) {
    const section = state.sections[id];
    if (section?.state !== "done") continue;
    if (subAgents[section.agent]) subAgents[section.agent].done += 1;
    else if (view && section.agent === view.agent.name) orchestratorDone += 1;
  }

  const writingId = Object.keys(state.sections).find((id) => state.sections[id].state === "writing");
  const writingSection = writingId ? byId.get(writingId) : undefined;

  return {
    status: state.status,
    done: inGeneration.filter((id) => state.sections[id]?.state === "done").length,
    // A section an event named that no run asked for is counted in both, so done never exceeds total.
    total: new Set([...asked, ...inGeneration]).size,
    sections,
    subAgents,
    orchestratorDone,
    writing: writingSection ? { section: writingSection, writer: writingSection.writer } : null,
    writingId: writingId ?? null,
    otherTotals: finished ? Object.fromEntries(Object.entries(sum).filter(([agent]) => !names.has(agent))) : {},
  };
}

// "1.2 s" / "340 ms".
export function duration(ms: number): string {
  return ms >= 1000 ? `${(ms / 1000).toFixed(1)} s` : `${Math.round(ms)} ms`;
}
