import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { OrchestrationView } from "@/components/orchestration/OrchestrationView";
import { ActivityLog, LOG_SHOWN } from "@/components/orchestration/LiveActivity";
import {
  LOG_LIMIT,
  initialLive,
  liveFor,
  liveGeneration,
  liveReducer,
  liveView,
  logLine,
  totals,
  type LiveAction,
  type LiveState,
} from "@/components/orchestration/live";
import { orchestrationView } from "@/components/orchestration/viewModel";
import { Plan } from "@/server/agents/plan";
import type { AgentActivity, ActivityStatus } from "@/shared/api/agentActivity";
import { cppPlan } from "../agents/planFixture";

// The plan's outline: route (field_filler), active (table_reader), background and oral (evidence_writer), every
// section checked by quality_checker. Synthetic data only.

const plan = () => Plan.parse(cppPlan());
const view = () => orchestrationView(plan());
const OUTLINE = ["route", "active", "background", "oral"];
const WRITERS: Record<string, string> = { route: "field_filler", active: "table_reader", background: "evidence_writer", oral: "evidence_writer" };
const text = (markup: string) => markup.replace(/<[^>]+>/g, " ").replace(/&quot;/g, '"').replace(/&#x27;/g, "'").replace(/\s+/g, " ");

const runEvent = (generation = "gen-1", sectionIds = OUTLINE, run = 1, runs = 1): AgentActivity => ({
  type: "run",
  correlationId: `${generation}.${run}`,
  run,
  runs,
  sectionIds,
});

const unitEvent = (sectionId: string, seq: number, status: ActivityStatus = "FILLED_CITED", generation = "gen-1", run = 1, runs = 1): AgentActivity => ({
  type: "unit",
  correlationId: `${generation}.${run}`,
  run,
  runs,
  runId: `inv-${generation}.${run}`,
  seq,
  agent: WRITERS[sectionId] ?? "evidence_writer",
  sectionId,
  index: seq - 1,
  total: OUTLINE.length,
  elapsedMs: 10,
  status,
});

const STEPS = {
  field_filler: { calls: 1, elapsedMs: 2, failures: 0 },
  table_reader: { calls: 1, elapsedMs: 30, failures: 0 },
  evidence_writer: { calls: 2, elapsedMs: 1500, failures: 0 },
  quality_checker: { calls: 4, elapsedMs: 8, failures: 0 },
};

const doneEvent = (seq: number, generation = "gen-1", run = 1, runs = 1, steps = STEPS): AgentActivity => ({
  type: "done",
  correlationId: `${generation}.${run}`,
  run,
  runs,
  runId: `inv-${generation}.${run}`,
  seq,
  agent: "cpp_document",
  generated: 4,
  byStatus: { FILLED_CITED: 4 },
  steps,
});

const stopEvent = (seq: number, sectionId: string, failedAgent = "evidence_writer", generation = "gen-1"): AgentActivity => ({
  type: "stop",
  correlationId: `${generation}.1`,
  run: 1,
  runs: 1,
  runId: `inv-${generation}.1`,
  seq,
  agent: "cpp_document",
  code: "sub_agent_failed",
  sectionId,
  failedAgent,
  steps: { ...STEPS, evidence_writer: { calls: 1, elapsedMs: 700, failures: 1 } },
});

const apply = (events: LiveAction[], from: LiveState = initialLive()) => events.reduce(liveReducer, from);
const states = (state: LiveState) => Object.fromEntries(OUTLINE.map((id) => [id, state.sections[id]?.state]));

describe("the live reducer", () => {
  it("starts every section waiting and shows the first one not yet streamed as writing, in the order events arrive", () => {
    let state = apply([runEvent()]);
    expect(state.status).toBe("running");
    expect(states(state)).toEqual({ route: "writing", active: "waiting", background: "waiting", oral: "waiting" });
    state = apply([unitEvent("route", 1), unitEvent("active", 2, "NEEDS_AUTHOR")], state);
    expect(states(state)).toEqual({ route: "done", active: "done", background: "writing", oral: "waiting" });
    expect(state.sections.active).toEqual({ state: "done", status: "NEEDS_AUTHOR", agent: "table_reader", elapsedMs: 10 });
    expect(state.log.map((entry) => entry.key)).toEqual(["run:gen-1.1", "inv-gen-1.1:1", "inv-gen-1.1:2"]);
  });

  it("changes nothing for an event it has already applied", () => {
    const once = apply([runEvent(), unitEvent("route", 1), unitEvent("active", 2)]);
    const again = apply([unitEvent("route", 1), runEvent(), unitEvent("active", 2)], once);
    expect(again).toBe(once);
  });

  it("continues a resumed generation without counting a section twice or replaying the log", () => {
    // The first generation stops on "background"; the second asks for all four again and finishes.
    const stopped = apply([runEvent(), unitEvent("route", 1), unitEvent("active", 2), stopEvent(3, "background")]);
    expect(stopped.status).toBe("stopped");
    const resumed = apply([runEvent("gen-2"), ...OUTLINE.map((id, index) => unitEvent(id, index + 1, "FILLED_CITED", "gen-2")), doneEvent(5, "gen-2")], stopped);
    const now = liveView(resumed, view());
    expect(now.status).toBe("done");
    expect(now.done).toBe(4);
    expect(now.subAgents.evidence_writer.done).toBe(2);
    expect(now.subAgents.field_filler.done).toBe(1);
    // The new generation's failures and steps start again; its totals are its own run's.
    expect(now.subAgents.evidence_writer.failures).toBe(0);
    expect(totals(resumed).evidence_writer).toEqual({ calls: 2, elapsedMs: 1500, failures: 0 });
    // The log goes on from where it was: the first generation's entries once each, then the second's.
    expect(resumed.log.slice(0, 4).map((entry) => entry.key)).toEqual(["run:gen-1.1", "inv-gen-1.1:1", "inv-gen-1.1:2", "inv-gen-1.1:3"]);
    expect(resumed.log).toHaveLength(4 + 1 + 4 + 1);
  });

  it("keeps a section an earlier generation finished when the next one does not ask for it", () => {
    const first = apply([runEvent(), unitEvent("route", 1), unitEvent("active", 2), stopEvent(3, "background")]);
    const second = apply([runEvent("gen-2", ["background", "oral"]), unitEvent("background", 1, "FILLED_CITED", "gen-2")], first);
    expect(states(second)).toEqual({ route: "done", active: "done", background: "done", oral: "writing" });
    expect(liveView(second, view()).total).toBe(2);
  });

  it("tolerates an event for a section the plan does not have, and logs it by its id", () => {
    const state = apply([runEvent(), unitEvent("route", 1), unitEvent("appendix-x", 2)]);
    expect(state.sections["appendix-x"]).toMatchObject({ state: "done" });
    const now = liveView(state, view());
    expect(now.sections["appendix-x"]).toBeUndefined();
    expect(now.subAgents.evidence_writer.done).toBe(1);
    expect(logLine(state.log.at(-1)!, new Map(view().sections.map((s) => [s.id, s])))).toBe("evidence_writer wrote appendix-x — filled");
    // An event that arrives before its run's is applied too.
    expect(apply([unitEvent("oral", 1, "FILLED_CITED", "gen-9")]).sections.oral).toMatchObject({ state: "done" });
  });

  it("shows a failed sub-agent against its section and counts the failure once", () => {
    const stop = stopEvent(3, "background");
    const state = apply([runEvent(), unitEvent("route", 1), unitEvent("active", 2), stop, stop]);
    expect(state.sections.background).toEqual({ state: "failed", code: "sub_agent_failed", agent: "evidence_writer" });
    expect(state.sections.oral).toEqual({ state: "waiting" });
    const now = liveView(state, view());
    expect(now.subAgents.evidence_writer.failures).toBe(1);
    expect(now.writing).toBeNull();
    expect(now.subAgents.evidence_writer.totals).toEqual({ calls: 1, elapsedMs: 700, failures: 1 });
    expect(logLine(state.log.at(-1)!, new Map(view().sections.map((s) => [s.id, s])))).toBe(
      "evidence_writer failed on 3. 1. Background (sub_agent_failed); generation stopped",
    );
  });

  it("adds up each sub-agent's steps over the runs of a long document, once per run", () => {
    const state = apply([
      runEvent("gen-1", ["route", "active"], 1, 2),
      unitEvent("route", 1, "FILLED_CITED", "gen-1", 1, 2),
      unitEvent("active", 2, "FILLED_CITED", "gen-1", 1, 2),
      doneEvent(3, "gen-1", 1, 2),
      doneEvent(3, "gen-1", 1, 2),
    ]);
    expect(state.status).toBe("running");
    const finished = apply(
      [
        runEvent("gen-1", ["background", "oral"], 2, 2),
        unitEvent("background", 1, "FILLED_CITED", "gen-1", 2, 2),
        unitEvent("oral", 2, "FILLED_CITED", "gen-1", 2, 2),
        doneEvent(3, "gen-1", 2, 2),
      ],
      state,
    );
    expect(finished.status).toBe("done");
    expect(totals(finished).evidence_writer).toEqual({ calls: 4, elapsedMs: 3000, failures: 0 });
    expect(liveView(finished, view()).subAgents.quality_checker.totals).toEqual({ calls: 8, elapsedMs: 16, failures: 0 });
  });

  it("keeps the log to its last entries", () => {
    const ids = Array.from({ length: LOG_LIMIT + 10 }, (_, index) => `x${index}`);
    const state = apply([runEvent("gen-1", ids), ...ids.map((id, index) => unitEvent(id, index + 1))]);
    expect(state.log).toHaveLength(LOG_LIMIT);
    expect(state.log.at(-1)?.sectionId).toBe(`x${ids.length - 1}`);
  });
});

describe("the live orchestration view", () => {
  const midRun = () => apply([runEvent(), unitEvent("route", 1), unitEvent("active", 2, "NEEDS_AUTHOR")]);

  it("highlights the sub-agent writing now, with the section it is writing, and gives each section its status in words", () => {
    const markup = renderToStaticMarkup(<OrchestrationView plan={plan()} live={midRun()} />);
    const shown = text(markup);
    expect(shown).toContain("Running: 2 of 4 sections done · writing 3. 1. Background (evidence_writer)");
    expect(shown).toContain("Writing 3. 1. Background");
    expect(markup.match(/aria-current="step"/g)).toHaveLength(1);
    expect(markup).toMatch(/aria-current="step"[^>]*>[\s\S]*?evidence_writer/);
    expect(shown).toContain("Status: Done: filled");
    expect(shown).toContain("Status: Needs author");
    expect(shown).toContain("Status: Writing");
    expect(shown).toContain("Status: Waiting");
    expect(shown).toContain("0 of 2 written");
    expect(shown).toContain("1 of 1 written");
  });

  it("lists the events in arrival order in a polite live log", () => {
    const markup = renderToStaticMarkup(<OrchestrationView plan={plan()} live={midRun()} />);
    expect(markup).toMatch(/<ol role="log" aria-live="polite"/);
    const shown = text(markup);
    const lines = ["Run 1 of 1 started: 4 sections", "field_filler wrote 1. Route of administration — filled", "table_reader wrote 2. Active ingredient — needs author"];
    const at = lines.map((line) => shown.indexOf(line));
    expect(at.every((index) => index >= 0)).toBe(true);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
  });

  it("shows each sub-agent's calls, time and failures once the run is done", () => {
    const done = apply([...OUTLINE.map((id, index) => unitEvent(id, index + 1)), doneEvent(5)], apply([runEvent()]));
    const shown = text(renderToStaticMarkup(<OrchestrationView plan={plan()} live={done} />));
    expect(shown).toContain("Done: 4 of 4 sections done");
    expect(shown).toContain("What each sub-agent did this run");
    expect(shown).toContain("evidence_writer : 2 calls, 1.5 s, 0 failures");
    expect(shown).toContain("This run: 4 calls · 8 ms · 0 failures");
    expect(shown).not.toContain("Writing");
  });

  it("shows a failed section against the sub-agent that failed it", () => {
    const stopped = apply([runEvent(), unitEvent("route", 1), unitEvent("active", 2), stopEvent(3, "background")]);
    const shown = text(renderToStaticMarkup(<OrchestrationView plan={plan()} live={stopped} />));
    expect(shown).toContain("Stopped: 2 of 4 sections done");
    expect(shown).toContain("Status: Failed");
    expect(shown).toContain("evidence_writer failed on 3. 1. Background (sub_agent_failed)");
  });

  it("keeps the table view working, with a live status column", () => {
    const markup = renderToStaticMarkup(<OrchestrationView plan={plan()} live={midRun()} initialMode="table" />);
    const shown = text(markup);
    expect(markup).toContain("<table");
    expect(shown).toContain("Live status");
    expect(shown).toContain("Done: filled (field_filler)");
    expect(shown).toContain("Needs author (table_reader)");
    expect(shown).toContain("Writing");
  });

  it("draws the plan alone, as before, with no live state", () => {
    const shown = text(renderToStaticMarkup(<OrchestrationView plan={plan()} live={initialLive()} />));
    expect(shown).not.toContain("Status:");
    expect(shown).not.toContain("Activity");
    expect(shown).not.toContain("Live status");
  });

  it("shows only the last entries of the log, by section id when there is no plan", () => {
    const ids = Array.from({ length: LOG_SHOWN + 3 }, (_, index) => `s${index}`);
    const state = apply([runEvent("gen-1", ids), ...ids.map((id, index) => unitEvent(id, index + 1))]);
    const shown = text(renderToStaticMarkup(<ActivityLog log={state.log} />));
    expect(shown).toContain(`evidence_writer wrote s${ids.length - 1} — filled`);
    expect(shown).not.toContain("Run 1 of 1 started");
    expect(renderToStaticMarkup(<ActivityLog log={state.log} />).match(/<li/g)).toHaveLength(LOG_SHOWN);
  });
});

describe("a new attempt, a stream that ends, and a document of several runs", () => {
  const DOC = "doc-XY-1234-001";
  const finished = () =>
    apply([{ type: "start", docId: DOC }, runEvent(), ...OUTLINE.map((id, index) => unitEvent(id, index + 1)), doneEvent(5)]);

  it("clears the last generation's status, runs and totals when the next one starts, before any of its events", () => {
    const again = apply([{ type: "start", docId: DOC }], finished());
    expect(again).toMatchObject({ docId: DOC, generation: null, status: "idle", runs: {}, planned: [], failures: {}, steps: {} });
    expect(totals(again)).toEqual({});
    // Nothing of the last run is drawn as this attempt's: no run line, no badges, no totals. The log stays.
    const shown = text(renderToStaticMarkup(<OrchestrationView plan={plan()} live={again} />));
    expect(shown).not.toContain("Done: 4 of 4");
    expect(shown).not.toContain("Status:");
    expect(shown).not.toContain("What each sub-agent did this run");
    expect(shown).toContain("Run 1 of 1 done: 4 sections");
    // The new generation's first event then adopts it as before.
    expect(apply([runEvent("gen-2")], again)).toMatchObject({ generation: "gen-2", status: "running" });
  });

  it("starts from nothing for another document", () => {
    const other = apply([{ type: "start", docId: "doc-XY-1234-002" }], finished());
    expect(other).toEqual({ ...initialLive(), docId: "doc-XY-1234-002" });
    expect(liveFor(other, DOC)).toBeUndefined();
    expect(liveFor(other, "doc-XY-1234-002")).toBe(other);
    expect(liveFor(initialLive(), undefined)).toBeUndefined();
  });

  it("is stopped, with nothing writing, when the stream ends while the agents were still running", () => {
    const cut = apply([{ type: "start", docId: DOC }, runEvent(), unitEvent("route", 1), { type: "end" }]);
    expect(cut.status).toBe("stopped");
    expect(states(cut)).toEqual({ route: "done", active: "waiting", background: "waiting", oral: "waiting" });
    // A stream that ends after done, or before any event, changes nothing.
    const done = finished();
    expect(liveReducer(done, { type: "end" })).toBe(done);
    const idle = apply([{ type: "start", docId: DOC }]);
    expect(liveReducer(idle, { type: "end" })).toBe(idle);
  });

  it("tells the reducer start before the stream and end after it, whether it succeeds or fails", async () => {
    const told: string[] = [];
    const dispatch = (action: LiveAction) => told.push(action.type === "start" ? `start:${action.docId}` : action.type);
    const ok = liveGeneration(async () => void told.push("stream"), dispatch);
    await ok({ docId: DOC });
    expect(told).toEqual([`start:${DOC}`, "stream", "end"]);
    told.length = 0;
    const failing = liveGeneration(async () => {
      told.push("stream");
      throw new Error("network");
    }, dispatch);
    await expect(failing({ docId: DOC })).rejects.toThrow("network");
    expect(told).toEqual([`start:${DOC}`, "stream", "end"]);
  });

  it("hands back what the generate call resolved to, so a caller can tell a clean finish from a stop", async () => {
    const dispatch = () => undefined;
    const finished: boolean = await liveGeneration(async () => true, dispatch)({ docId: DOC });
    const stopped: boolean = await liveGeneration(async () => false, dispatch)({ docId: DOC });
    expect([finished, stopped]).toEqual([true, false]);
  });

  it("counts and shows every section of a generation of several runs from its first run", () => {
    const first: AgentActivity = { ...runEvent("gen-1", ["route", "active"], 1, 2), generationSectionIds: OUTLINE } as AgentActivity;
    const state = apply([first, unitEvent("route", 1, "FILLED_CITED", "gen-1", 1, 2)]);
    expect(states(state)).toEqual({ route: "done", active: "writing", background: "waiting", oral: "waiting" });
    const now = liveView(state, view());
    expect([now.done, now.total]).toEqual([1, 4]);
    const shown = text(renderToStaticMarkup(<OrchestrationView plan={plan()} live={state} initialMode="table" />));
    expect(shown).toContain("Running: 1 of 4 sections done");
    expect(shown).not.toContain("Not in this run");
  });

  it("never counts more sections done than the generation has", () => {
    const state = apply([runEvent(), ...OUTLINE.map((id, index) => unitEvent(id, index + 1)), unitEvent("appendix-x", 5)]);
    const now = liveView(state, view());
    expect(now.done).toBeLessThanOrEqual(now.total);
    expect([now.done, now.total]).toEqual([5, 5]);
  });

  it("says a section left waiting when the generation stopped is not written, not waiting", () => {
    const stopped = apply([runEvent(), unitEvent("route", 1), unitEvent("active", 2), stopEvent(3, "background")]);
    const shown = text(renderToStaticMarkup(<OrchestrationView plan={plan()} live={stopped} />));
    expect(shown).toContain("Status: Not written");
    expect(shown).not.toContain("Status: Waiting");
    const table = text(renderToStaticMarkup(<OrchestrationView plan={plan()} live={stopped} initialMode="table" />));
    expect(table).toContain("Not written");
  });

  it("gives a section a partial run leaves out its own status in the tree, as the table does", () => {
    const partial = apply([runEvent("gen-1", ["background"])]);
    const markup = renderToStaticMarkup(<OrchestrationView plan={plan()} live={partial} />);
    const shown = text(markup);
    expect(shown.match(/Status: Not in this run/g)).toHaveLength(3);
    expect(shown).toContain("Status: Writing");
    expect(markup.match(/Status: /g)).toHaveLength(OUTLINE.length);
    const table = text(renderToStaticMarkup(<OrchestrationView plan={plan()} live={partial} initialMode="table" />));
    expect(table.match(/Not in this run/g)).toHaveLength(3);
  });
});
