import { describe, expect, it } from "vitest";
import { AgentsError, type AgentsClient } from "@/server/agents/client";
import { checkedRequest, type Envelope, type GenerationRequest } from "@/server/agents/contract";
import { generateWithAgents, type AgentGenerationEvent } from "@/server/documents/agentGeneration";
import { AgentActivity, readActivity } from "@/shared/api/agentActivity";

// What the generate route forwards to the browser as `agents` events: identifiers and counts, never content.
// Synthetic data only: the invented product XY-1234 and invented Library doc_ids.

const DOC_ID = "doc-XY-1234-001";
const SECRET_TEXT = "XY-1234 secret section text";
const SECRET_HEADING = "XY-1234 secret heading";
const SECRET_LOCATOR = "XY-1234 p.7 secret locator";
const SECRET_NOTE = "XY-1234 secret note";
const SECRET_MESSAGE = "Sub-agent evidence_writer failed on XY-1234 secret";

const request = (count: number): GenerationRequest =>
  checkedRequest({
    contractVersion: "1",
    documentType: "qcs_ez",
    documentId: DOC_ID,
    skillId: "skill-xy-1234-qcs",
    skillVersion: "1.0",
    principal: { userId: "u_0123456789abcdef0123456789abcdef", persona: "document-creator" },
    sections: Array.from({ length: count }, (_, index) => ({
      id: `s${index + 1}`,
      heading: `Section ${index + 1}`,
      expectation: `Write section ${index + 1} of the XY-1234 summary.`,
      sources: ["XY-1234-cmc"],
    })),
    sourceIds: ["XY-1234-cmc"],
    correlationId: "gen-0001",
  });

const agentUnit = (sectionId: string, status = "FILLED_CITED") => ({
  id: `${DOC_ID}:${sectionId}`,
  docId: DOC_ID,
  sectionId,
  heading: SECRET_HEADING,
  contentMd: SECRET_TEXT,
  citations: [{ sourceId: "XY-1234-cmc", locator: SECRET_LOCATOR }],
  confidence: 0.9,
  status,
  note: SECRET_NOTE,
  modelId: "deterministic",
  skillRev: "1.0",
});

const STEPS = {
  evidence_writer: { calls: 2, elapsedMs: 41.5, failures: 0, prompt: SECRET_TEXT },
  quality_checker: { calls: 2, elapsedMs: 3.25, failures: 0 },
};

function envelope(run: GenerationRequest, seq: number, type: Envelope["type"], data: Record<string, unknown>, extra = {}): Envelope {
  return {
    contract: "docgen.generation",
    version: "1",
    runId: `inv-${run.correlationId}`,
    seq,
    agent: "qcs_ez_document",
    correlationId: run.correlationId,
    type,
    data,
    ...extra,
  } as Envelope;
}

const doneRun = (run: GenerationRequest): Envelope[] => [
  ...run.sections.map((section, index) =>
    envelope(
      run,
      index + 1,
      "unit",
      { index, total: run.sections.length, elapsedMs: 12, unit: agentUnit(section.id, index === 1 ? "NOT_APPLICABLE" : "FILLED_CITED") },
      { agent: "evidence_writer", sectionId: section.id },
    ),
  ),
  envelope(run, run.sections.length + 1, "done", {
    documentId: DOC_ID,
    generated: run.sections.length,
    byStatus: { FILLED_CITED: run.sections.length },
    partial: false,
    steps: STEPS,
    warnings: [{ agent: "quality_checker", problem: SECRET_TEXT }],
  }),
];

function fakeClient(script: (run: GenerationRequest) => Envelope[] | Error): AgentsClient {
  return {
    async *generate(input) {
      const answer = script(input as GenerationRequest);
      if (answer instanceof Error) throw answer;
      yield* answer;
    },
  };
}

async function run(client: AgentsClient, count: number, observe = true) {
  const activity: unknown[] = [];
  const events: AgentGenerationEvent[] = [];
  const generation = generateWithAgents({
    client,
    appName: "qcs_ez",
    request: request(count),
    docId: DOC_ID,
    skillRev: "1.0",
    log: () => {},
    ...(observe ? { onActivity: (item: unknown) => activity.push(JSON.parse(JSON.stringify(item))) } : {}),
  });
  for await (const event of generation) events.push(event);
  return { activity, events };
}

const ALLOWED: Record<string, string[]> = {
  run: ["type", "correlationId", "run", "runs", "sectionIds", "generationSectionIds"],
  unit: ["type", "correlationId", "run", "runs", "runId", "seq", "agent", "sectionId", "index", "total", "elapsedMs", "status"],
  done: ["type", "correlationId", "run", "runs", "runId", "seq", "agent", "generated", "byStatus", "steps"],
  stop: ["type", "correlationId", "run", "runs", "runId", "seq", "agent", "code", "sectionId", "failedAgent", "steps"],
};

function expectNoContent(activity: unknown[]) {
  const wire = JSON.stringify(activity);
  for (const secret of [SECRET_TEXT, SECRET_HEADING, SECRET_LOCATOR, SECRET_NOTE, SECRET_MESSAGE, "Section 1", "prompt", "warnings"]) {
    expect(wire).not.toContain(secret);
  }
  for (const item of activity as Record<string, unknown>[]) {
    expect(ALLOWED[item.type as string]).toBeDefined();
    for (const key of Object.keys(item)) expect(ALLOWED[item.type as string]).toContain(key);
    // What is sent is exactly what the browser's schema reads, nothing stripped.
    expect(AgentActivity.parse(item)).toEqual(item);
  }
}

describe("the agents' progress forwarded to the browser", () => {
  it("names each run, then each unit's sub-agent, section and status, then done with each sub-agent's steps", async () => {
    const { activity } = await run(fakeClient(doneRun), 2);
    expect(activity).toEqual([
      { type: "run", correlationId: "gen-0001.1", run: 1, runs: 1, sectionIds: ["s1", "s2"], generationSectionIds: ["s1", "s2"] },
      {
        type: "unit",
        correlationId: "gen-0001.1",
        run: 1,
        runs: 1,
        runId: "inv-gen-0001.1",
        seq: 1,
        agent: "evidence_writer",
        sectionId: "s1",
        index: 0,
        total: 2,
        elapsedMs: 12,
        status: "FILLED_CITED",
      },
      expect.objectContaining({ type: "unit", seq: 2, sectionId: "s2", status: "NEEDS_AUTHOR" }),
      {
        type: "done",
        correlationId: "gen-0001.1",
        run: 1,
        runs: 1,
        runId: "inv-gen-0001.1",
        seq: 3,
        agent: "qcs_ez_document",
        generated: 2,
        byStatus: { FILLED_CITED: 2 },
        steps: {
          evidence_writer: { calls: 2, elapsedMs: 41.5, failures: 0 },
          quality_checker: { calls: 2, elapsedMs: 3.25, failures: 0 },
        },
      },
    ]);
    expectNoContent(activity);
  });

  it("carries no unit text, heading, citation, note, prompt or agents' message, only the named fields", async () => {
    const stopping = fakeClient((r) => [
      ...doneRun(r).slice(0, 1),
      envelope(r, 2, "error", {
        code: "sub_agent_failed",
        message: SECRET_MESSAGE,
        failedAgent: "evidence_writer",
        nextSectionId: "s2",
        completed: 1,
        errorType: "RuntimeError",
        steps: STEPS,
      }),
    ]);
    const { activity } = await run(stopping, 3);
    expectNoContent(activity);
    expect(activity.at(-1)).toEqual({
      type: "stop",
      correlationId: "gen-0001.1",
      run: 1,
      runs: 1,
      runId: "inv-gen-0001.1",
      seq: 2,
      agent: "qcs_ez_document",
      code: "sub_agent_failed",
      sectionId: "s2",
      failedAgent: "evidence_writer",
      steps: {
        evidence_writer: { calls: 2, elapsedMs: 41.5, failures: 0 },
        quality_checker: { calls: 2, elapsedMs: 3.25, failures: 0 },
      },
    });
  });

  it("reports a thrown failure as a stop with no event identity and no failed sub-agent", async () => {
    const { activity } = await run(fakeClient(() => new AgentsError(504, "agents_timeout", "The document agents took too long.")), 2);
    expect(activity.at(-1)).toEqual({ type: "stop", correlationId: "gen-0001.1", run: 1, runs: 1, code: "agents_timeout", sectionId: "s1" });
    expectNoContent(activity);
  });

  it("reports a done that leaves a requested section unwritten as a stop with the run's steps, never as done", async () => {
    const early = fakeClient((given) => doneRun(given).filter((item) => !(item.type === "unit" && item.seq === 2)));
    const { activity } = await run(early, 2);
    expect(activity.map((item) => (item as { type: string }).type)).toEqual(["run", "unit", "stop"]);
    expect(activity.at(-1)).toEqual({
      type: "stop",
      correlationId: "gen-0001.1",
      run: 1,
      runs: 1,
      runId: "inv-gen-0001.1",
      seq: 3,
      agent: "qcs_ez_document",
      code: "agents_stream",
      sectionId: "s2",
      steps: {
        evidence_writer: { calls: 2, elapsedMs: 41.5, failures: 0 },
        quality_checker: { calls: 2, elapsedMs: 3.25, failures: 0 },
      },
    });
    expectNoContent(activity);
  });

  it("numbers the runs of a long document and leaves the events the route stores unchanged", async () => {
    const observed = await run(fakeClient(doneRun), 20);
    const plain = await run(fakeClient(doneRun), 20, false);
    const runs = observed.activity.filter((item) => (item as { type: string }).type === "run");
    expect(runs).toEqual([
      expect.objectContaining({ correlationId: "gen-0001.1", run: 1, runs: 2 }),
      expect.objectContaining({ correlationId: "gen-0001.2", run: 2, runs: 2, sectionIds: ["s17", "s18", "s19", "s20"] }),
    ]);
    // Every run names the whole generation's sections, so the view counts all of them from the first run.
    const all = Array.from({ length: 20 }, (_, index) => `s${index + 1}`);
    for (const item of runs) expect((item as { generationSectionIds: string[] }).generationSectionIds).toEqual(all);
    const strip = (events: AgentGenerationEvent[]) =>
      events.map((event) => (event.type === "unit" ? { ...event, unit: { ...event.unit, updatedAt: "" } } : event));
    expect(strip(observed.events)).toEqual(strip(plain.events));
  });

  it("keeps generating when the observer throws", async () => {
    const generation = generateWithAgents({
      client: fakeClient(doneRun),
      appName: "qcs_ez",
      request: request(2),
      docId: DOC_ID,
      skillRev: "1.0",
      log: () => {},
      onActivity: () => {
        throw new Error("observer failed");
      },
    });
    const events: AgentGenerationEvent[] = [];
    for await (const event of generation) events.push(event);
    expect(events.map((event) => event.type)).toEqual(["unit", "unit"]);
  });

  it("is dropped in the browser when a frame does not read as activity", () => {
    expect(readActivity({ type: "unit", contentMd: SECRET_TEXT })).toBeNull();
    expect(readActivity("not json")).toBeNull();
    expect(readActivity({ type: "run", correlationId: "g.1", run: 1, runs: 1, sectionIds: ["s1"] })).not.toBeNull();
  });
});
