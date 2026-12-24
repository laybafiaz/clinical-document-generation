import { describe, expect, it } from "vitest";
import { AgentsError, type AgentsClient, type LogEntry } from "@/server/agents/client";
import { checkedRequest, type Envelope, type GenerationRequest } from "@/server/agents/contract";
import { MAX_SECTIONS_PER_RUN } from "@/server/agents/request";
import {
  NOT_APPLICABLE_NOTE,
  UNKNOWN_STATUS_NOTE,
  agentRuns,
  documentSources,
  generateWithAgents,
  noLibrarySourcesMessage,
  unitFromAgent,
  type AgentGenerationEvent,
} from "@/server/documents/agentGeneration";

// Synthetic data only: the invented product XY-1234 and invented Library doc_ids.

const DOC_ID = "doc-XY-1234-001";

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

const agentUnit = (sectionId: string, overrides: Record<string, unknown> = {}) => ({
  id: `${DOC_ID}:${sectionId}`,
  docId: DOC_ID,
  sectionId,
  heading: `Heading ${sectionId}`,
  contentMd: `XY-1234 text for ${sectionId}.`,
  citations: [{ sourceId: "XY-1234-cmc", locator: "p.2 Table 1" }],
  confidence: 0.9,
  status: "FILLED_CITED",
  modelId: "deterministic",
  skillRev: "1.0",
  ...overrides,
});

const envelope = (seq: number, type: Envelope["type"], data: Record<string, unknown>): Envelope =>
  ({ contract: "docgen.generation", version: "1", runId: "run-1", seq, agent: "composer", type, data }) as Envelope;

type Script = (run: GenerationRequest) => Envelope[] | Error;

// A fake agents client: records each request it is sent and answers it from the script.
function fakeClient(script: Script = (run) => doneRun(run)) {
  const sent: { request: GenerationRequest; appName: string }[] = [];
  const client: AgentsClient = {
    async *generate(input, { appName }) {
      const run = input as GenerationRequest;
      sent.push({ request: run, appName });
      const answer = script(run);
      if (answer instanceof Error) throw answer;
      yield* answer;
    },
  };
  return { client, sent };
}

const doneRun = (run: GenerationRequest): Envelope[] => [
  ...run.sections.map((section, index) => envelope(index + 1, "unit", { index, total: run.sections.length, unit: agentUnit(section.id) })),
  envelope(run.sections.length + 1, "done", { documentId: DOC_ID, generated: run.sections.length, byStatus: {}, partial: false }),
];

async function collect(client: AgentsClient, count: number, log: LogEntry[] = []): Promise<AgentGenerationEvent[]> {
  const events: AgentGenerationEvent[] = [];
  const run = generateWithAgents({ client, appName: "qcs_ez", request: request(count), docId: DOC_ID, skillRev: "1.0", log: (entry) => log.push(entry) });
  for await (const event of run) events.push(event);
  return events;
}

const sectionIds = (events: AgentGenerationEvent[]) => events.flatMap((event) => (event.type === "unit" ? [event.unit.sectionId] : []));

describe("the document's sources", () => {
  it("passes the knowledge-layer doc_ids the document holds through in their order, once each", () => {
    expect(documentSources(["XY-1234-protocol", " XY-1234-cmc ", "XY-1234-protocol"])).toEqual({
      docIds: ["XY-1234-protocol", "XY-1234-cmc"],
      demoIds: [],
    });
  });

  it("keeps the bundled demo source ids apart so they are never sent to the agents", () => {
    expect(documentSources(["protocol", "XY-1234-cmc", "csr"])).toEqual({ docIds: ["XY-1234-cmc"], demoIds: ["protocol", "csr"] });
    expect(documentSources(["protocol", "inquiry", "csr", "ib"]).docIds).toEqual([]);
  });

  it("explains that the agents were not called when the document holds only demo sources, or none", () => {
    expect(noLibrarySourcesMessage(["protocol", "csr"])).toBe(
      "This document's sources (protocol, csr) are bundled demo sources, not Library documents, so the document agents " +
        "were not called. Sources are chosen when a document is created: create a new document and choose its " +
        "Library sources to generate it.",
    );
    expect(noLibrarySourcesMessage([])).toBe(
      "This document has no Library documents chosen as its sources, so the document agents were not called. " +
        "Sources are chosen when a document is created: create a new document and choose its Library sources to " +
        "generate it.",
    );
  });
});

describe("an agent's unit", () => {
  it("keeps the statuses an agent may give and the citations it carries", () => {
    for (const status of ["FILLED_CITED", "NEEDS_AUTHOR", "NEEDS_VALIDATION"]) {
      const unit = unitFromAgent(agentUnit("s1", { status }), "1.0", DOC_ID);
      expect(unit.status).toBe(status);
      expect(unit.note).toBeUndefined();
    }
    expect(unitFromAgent(agentUnit("s1"), "1.0", DOC_ID).citations).toEqual([{ sourceId: "XY-1234-cmc", locator: "p.2 Table 1" }]);
  });

  it("never accepts APPROVED, OVERRIDDEN or PENDING from an agent, and sends the section to validation instead", () => {
    for (const status of ["APPROVED", "OVERRIDDEN", "PENDING", "SOMETHING_NEW", undefined]) {
      const unit = unitFromAgent(agentUnit("s1", { status }), "1.0", DOC_ID);
      expect(unit.status).toBe("NEEDS_VALIDATION");
      expect(unit.note).toBe(UNKNOWN_STATUS_NOTE);
    }
  });

  it("sends a NOT_APPLICABLE section to an author with a note saying why, keeping the agent's own note", () => {
    const unit = unitFromAgent(agentUnit("s1", { status: "NOT_APPLICABLE", note: "Skipped by rule R1." }), "1.0", DOC_ID);
    expect(unit.status).toBe("NEEDS_AUTHOR");
    expect(unit.note).toBe(`${NOT_APPLICABLE_NOTE} Skipped by rule R1.`);
  });

  it("keeps the drafting model's record of how it produced a section", () => {
    const generation = { model: "gemini-3.8-flash", temperature: 0.1, thinkingLevel: "low", promptVersion: "section-draft/3" };
    const unit = unitFromAgent(agentUnit("s1", { modelId: "gemini-3.8-flash", generation }), "1.0", DOC_ID);
    expect(unit.generation).toEqual(generation);
    expect(unit.modelId).toBe("gemini-3.8-flash");
  });

  it("leaves out a generation record that is missing or malformed", () => {
    const malformed = [undefined, null, "gemini", { model: "gemini-3.8-flash" }, { model: "", temperature: 0.1, thinkingLevel: "", promptVersion: "p" }];
    for (const generation of malformed) {
      expect(unitFromAgent(agentUnit("s1", { generation }), "1.0", DOC_ID)).not.toHaveProperty("generation");
    }
  });

  it("belongs to the document being generated whatever document the agent names", () => {
    const unit = unitFromAgent(agentUnit("s1", { id: "doc-other:s1", docId: "doc-other" }), "1.0", DOC_ID);
    expect(unit).toMatchObject({ id: `${DOC_ID}:s1`, docId: DOC_ID, sectionId: "s1" });
  });

  it("drops a citation that lacks a source id or a locator", () => {
    const unit = unitFromAgent(agentUnit("s1", { citations: [{ sourceId: "XY-1234-cmc" }, { locator: "p.1" }, null] }), "1.0", DOC_ID);
    expect(unit.citations).toEqual([]);
  });
});

describe("a long document", () => {
  it("is cut into runs of at most sixteen sections, each with its own correlation id under one generation", () => {
    const runs = agentRuns(request(40));
    expect(runs.map((run) => run.sections.length)).toEqual([16, 16, 8]);
    expect(runs.every((run) => run.sections.length <= MAX_SECTIONS_PER_RUN)).toBe(true);
    expect(runs.map((run) => run.correlationId)).toEqual(["gen-0001.1", "gen-0001.2", "gen-0001.3"]);
    expect(runs.map((run) => run.documentId)).toEqual([DOC_ID, DOC_ID, DOC_ID]);
  });

  it("sends forty sections as three requests in order and streams every unit in the document's order", async () => {
    const { client, sent } = fakeClient();
    const events = await collect(client, 40);
    expect(sent.map(({ request: run }) => run.sections[0].id)).toEqual(["s1", "s17", "s33"]);
    expect(sent.every(({ appName }) => appName === "qcs_ez")).toBe(true);
    expect(sectionIds(events)).toEqual(Array.from({ length: 40 }, (_, index) => `s${index + 1}`));
    expect(events.some((event) => event.type === "stop")).toBe(false);
  });
});

describe("a generation that stops", () => {
  // Run 2 writes two sections, then the agents end it with an error whose message is upstream text.
  const stopsInRunTwo: Script = (run) => {
    if (run.correlationId !== "gen-0001.2") return doneRun(run);
    return [
      envelope(1, "unit", { index: 0, total: 16, unit: agentUnit("s17") }),
      envelope(2, "unit", { index: 1, total: 16, unit: agentUnit("s18") }),
      envelope(3, "error", { code: "sub_agent_timeout", message: "UPSTREAM-TEXT XY-1234 secret detail", nextSectionId: "s19" }),
    ];
  };

  it("stops on an error envelope, sends no later run and says where it stopped in the web's own words", async () => {
    const { client, sent } = fakeClient(stopsInRunTwo);
    const log: LogEntry[] = [];
    const events = await collect(client, 40, log);
    expect(sent).toHaveLength(2);
    expect(sectionIds(events)).toEqual([...Array.from({ length: 16 }, (_, index) => `s${index + 1}`), "s17", "s18"]);
    const last = events.at(-1);
    expect(last?.type).toBe("stop");
    const stop = last?.type === "stop" ? last.stop : undefined;
    expect(stop).toMatchObject({ code: "sub_agent_timeout", nextSectionId: "s19", run: 2, runs: 3, generated: 18 });
    expect(stop?.message).toBe(
      'A document agent took too long on a section. Generation stopped at the section "Section 19" (run 2 of 3); ' +
        "the 18 sections generated before it are kept, and generating again starts from there. (sub_agent_timeout)",
    );
    expect(JSON.stringify(events)).not.toContain("UPSTREAM-TEXT");
    expect(JSON.stringify(log)).not.toContain("UPSTREAM-TEXT");
    expect(log).toEqual([
      expect.objectContaining({ documentId: DOC_ID, correlationId: "gen-0001.2", code: "sub_agent_timeout", nextSectionId: "s19", outcome: "stopped" }),
    ]);
  });

  it("names the first section not yet written when the agents give no place to resume", async () => {
    const { client } = fakeClient(() => [
      envelope(1, "unit", { index: 0, total: 3, unit: agentUnit("s1") }),
      envelope(2, "error", { code: "internal", message: "UPSTREAM-TEXT" }),
    ]);
    const events = await collect(client, 3);
    const last = events.at(-1);
    expect(last?.type === "stop" && last.stop).toMatchObject({ code: "internal", nextSectionId: "s2", run: 1, runs: 1, generated: 1 });
    expect(last?.type === "stop" && last.stop.message).toMatch(/^The document agents stopped with an error\. /);
  });

  it("shows the client's own message for a typed failure such as a timeout", async () => {
    const { client } = fakeClient(() => new AgentsError(504, "agents_timeout", "The document agents did not answer in time."));
    const events = await collect(client, 3);
    expect(events).toHaveLength(1);
    const last = events[0];
    expect(last.type === "stop" && last.stop).toMatchObject({ code: "agents_timeout", nextSectionId: "s1", generated: 0 });
    expect(last.type === "stop" && last.stop.message).toMatch(/^The document agents did not answer in time\. Generation stopped at the section "Section 1"/);
  });

  it("never shows the text of an unexpected failure", async () => {
    const { client } = fakeClient(() => new Error("UPSTREAM-TEXT from a socket"));
    const events = await collect(client, 3);
    expect(JSON.stringify(events)).not.toContain("UPSTREAM-TEXT");
    expect(events[0].type === "stop" && events[0].stop.code).toBe("agents_failed");
  });

  it("stops rather than store a unit for a section the run did not ask for", async () => {
    const { client } = fakeClient(() => [envelope(1, "unit", { index: 0, total: 2, unit: agentUnit("s99") })]);
    const events = await collect(client, 2);
    expect(events).toHaveLength(1);
    expect(events[0].type === "stop" && events[0].stop).toMatchObject({ code: "agents_stream", nextSectionId: "s1" });
  });

  it("stops rather than succeed on a done envelope that still leaves a requested section pending", async () => {
    const { client } = fakeClient(() => [
      envelope(1, "unit", { index: 0, total: 3, unit: agentUnit("s1") }),
      envelope(2, "done", { documentId: DOC_ID, generated: 1, byStatus: {}, partial: true }),
    ]);
    const events = await collect(client, 3);
    const last = events.at(-1);
    expect(last?.type).toBe("stop");
    expect(last?.type === "stop" && last.stop).toMatchObject({ code: "agents_stream", nextSectionId: "s2" });
    expect(last?.type === "stop" && last.stop.message).toMatch(
      /^The document agents said they were done before generating every requested section\./,
    );
    // The route must never send its own `done` for this run (the generate route treats any "stop" event as failure
    // and returns false without sending "done" - see src/app/api/documents/[id]/generate/route.ts).
    expect(events.filter((event) => event.type === "unit")).toHaveLength(1);
  });

  it("does not key success off the done envelope's own partial flag: a done with nothing pending still succeeds", async () => {
    const { client } = fakeClient((run) => [
      ...run.sections.map((section, index) => envelope(index + 1, "unit", { index, total: run.sections.length, unit: agentUnit(section.id) })),
      envelope(run.sections.length + 1, "done", { documentId: DOC_ID, generated: run.sections.length, byStatus: {}, partial: true }),
    ]);
    const events = await collect(client, 3);
    expect(events.some((event) => event.type === "stop")).toBe(false);
    expect(sectionIds(events)).toEqual(["s1", "s2", "s3"]);
  });
});

describe("a retry with the remaining sections", () => {
  it("continues correctly when it carries only what a stop left pending", async () => {
    const stopsAfterFirst: Script = () => [
      envelope(1, "unit", { index: 0, total: 3, unit: agentUnit("s1") }),
      envelope(2, "error", { code: "sub_agent_failed", message: "UPSTREAM-TEXT", nextSectionId: "s2" }),
    ];
    const { client: first } = fakeClient(stopsAfterFirst);
    const firstEvents = await collect(first, 3);
    const stop = firstEvents.at(-1);
    expect(stop?.type === "stop" && stop.stop.nextSectionId).toBe("s2");

    // The retry sends only the sections the stop left pending, in the document's order - what request.ts
    // buildGenerationRequest + requestedSections produces when the route is asked to resume from there.
    const whole = request(3);
    const retryRequest = checkedRequest({ ...whole, sections: whole.sections.slice(1), correlationId: "gen-0002" });
    const { client: retry } = fakeClient();
    const events: AgentGenerationEvent[] = [];
    for await (const event of generateWithAgents({ client: retry, appName: "qcs_ez", request: retryRequest, docId: DOC_ID, skillRev: "1.0" })) {
      events.push(event);
    }
    expect(sectionIds(events)).toEqual(["s2", "s3"]);
    expect(events.some((event) => event.type === "stop")).toBe(false);
  });
});
