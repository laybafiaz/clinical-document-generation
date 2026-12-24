import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CONTRACT, type GenerationRequest } from "@/server/agents/contract";
import { MemoryDatabase } from "@/server/data/memory";
import { MemoryObjectStore } from "@/server/data/gcs";
import { makeDeps, setDeps, type Deps } from "@/server/deps";
import { withSkillLock } from "@/server/locks";
import { attachSession } from "@/server/skill-sessions/service";
import { lastRunLine } from "@/server/skill-sessions/runSummary";
import { documentFilePath, writeWorkspace } from "@/server/skills/workspace";
import { MemoryGenAI } from "@/server/genai/vertex";
import { SkillRecord } from "@/shared/api/skills";
import { SkillSessionRunResponse, SkillSessionRunSetup } from "@/shared/api/sessions";
import { GET as setupRoute, POST as runRoute } from "../../src/app/api/skill-sessions/[sessionId]/run/route";
import { POST as chat } from "../../src/app/api/skill-sessions/[sessionId]/messages/route";
import { testConfig } from "../support/env";
import { request, seedRoster, withParams } from "../support/skills";

// Running the skill from the Builder chat (agent-conduct design 6, story C1) against a fake document agents service,
// as tests/api/skill-iterations-agents.test.ts does: AGENTS_URL is a loopback origin and fetch is replaced, so nothing
// leaves the process. The fake writes the strength input from the run's inputs (or leaves it for the author with the
// agents' own note), cites the protocol for Background, and finds Bridging not applicable unless the strength is 10 mg.

const FILE_TEXT = "SYNTHETIC-FILE-TEXT QZ-4471 tablets are 5 mg and 10 mg.";
const AUDIENCE = "Who reads this brief?";

let deps: Deps;
let roster: Awaited<ReturnType<typeof seedRoster>>;
let sent: GenerationRequest[];
let sessionId: string;
let genai: MemoryGenAI;
// Played while the fake agents write, as another writer would act during a run.
let duringRun: (() => Promise<void>) | undefined;

const envelope = (run: GenerationRequest, seq: number, type: string, data: Record<string, unknown>, sectionId?: string) => ({
  contract: CONTRACT,
  version: "1",
  runId: `run-${sent.length}`,
  seq,
  type,
  agent: type === "unit" ? `${sectionId}_writer` : "orchestrator",
  ...(sectionId ? { sectionId } : {}),
  correlationId: run.correlationId,
  data,
});

function unitFor(run: GenerationRequest, sectionId: string) {
  const section = run.sections.find((item) => item.id === sectionId)!;
  if (section.kind === "input") {
    const value = run.inputs[section.inputKey!];
    if (value) return { sectionId, heading: section.heading, contentMd: value, status: "FILLED_CITED", citations: [] };
    return {
      sectionId,
      heading: section.heading,
      contentMd: `[placeholder: awaiting ${section.heading} from the person creating this document]`,
      status: "NEEDS_AUTHOR",
      citations: [],
      note: `Input '${section.inputKey}' was not provided. It is entered by a person and never looked up.`,
    };
  }
  if (section.appliesWhen && !section.appliesWhen.oneOf.includes(run.inputs.strength ?? "")) {
    return { sectionId, heading: section.heading, contentMd: "", status: "NOT_APPLICABLE", citations: [] };
  }
  const source = (run.inlineSources ?? []).find((item) => section.sources.includes(item.id));
  return {
    sectionId,
    heading: section.heading,
    contentMd: `Run ${sent.length}: ${section.heading} from the synthetic sources.`,
    status: source ? "FILLED_CITED" : "NEEDS_VALIDATION",
    citations: source ? [{ sourceId: source.id, locator: `${source.title} §1` }] : [],
  };
}

function answer(run: GenerationRequest): string {
  const units = run.sections.map((section, index) => envelope(run, index + 1, "unit", { index, total: run.sections.length, unit: unitFor(run, section.id) }, section.id));
  const done = envelope(run, units.length + 1, "done", { documentId: run.documentId, generated: units.length, byStatus: {}, partial: false, sample: true });
  return [...units, done].map((event) => `data: ${JSON.stringify({ id: "e", author: "orchestrator", customMetadata: { docgen: event } })}\n\n`).join("");
}

const fakeAgents = (async (url: string | URL | Request, init?: RequestInit) => {
  if ((init?.method ?? "GET") === "DELETE") return new Response(null, { status: 404 });
  if (String(url).endsWith("/extract")) return new Response(JSON.stringify({ detail: "Not Found" }), { status: 404 });
  const body = JSON.parse(String(init?.body)) as { newMessage: { parts: { text: string }[] } };
  const run = JSON.parse(body.newMessage.parts[0].text) as GenerationRequest;
  sent.push(run);
  await duringRun?.();
  return new Response(answer(run), { status: 200, headers: { "content-type": "text/event-stream" } });
}) as typeof fetch;

const SECTIONS = [
  { name: "Strength", content: "**Expectation:** The QZ-4471 strength.", metadata: { kind: "input", input_key: "strength" } },
  { name: "Background", content: "**Expectation:** Summarise QZ-4471.\n**Sources:** Protocol" },
  { name: "Bridging", content: "**Expectation:** Bridge the strengths.", metadata: { applies_when: { field: "strength", one_of: ["10 mg"] } } },
];

async function seed(fields: Record<string, unknown> = {}) {
  const record = SkillRecord.parse({
    id: "s1",
    name: "QZ-4471 Brief",
    owner: roster.maya.email,
    status: "draft",
    version: "01",
    document_type: "Dose Brief",
    description: "Writes a synthetic dose brief.",
    instructions: "Cite every claim.",
    sections: SECTIONS,
    structuring_questions: [AUDIENCE],
    files: [{ id: "f1", name: "protocol.md", kind: "reference", stage: "creation", uploaded_by: roster.maya.email }],
    ...fields,
  });
  await deps.skills.append(record, [], { writeKind: "manual_save", createdBy: "" });
  sessionId = (await attachSession(deps, roster.maya, record)).id;
  return record;
}

const path = () => `/api/skill-sessions/${sessionId}/run`;
const run = (cookie: string, body: unknown) => runRoute(request(path(), "POST", cookie, body), withParams({ sessionId }));
const setup = (cookie: string) => setupRoute(request(path(), "GET", cookie), withParams({ sessionId }));
const errorOf = async (response: Response) => [response.status, (await response.json()).error.code];

beforeEach(async () => {
  sent = [];
  duringRun = undefined;
  genai = new MemoryGenAI();
  deps = makeDeps(testConfig(), new MemoryDatabase(), { objects: new MemoryObjectStore(), genai });
  roster = await seedRoster(deps);
  setDeps(deps);
  await deps.objects.writeBytes(documentFilePath("s1", "protocol.md"), Buffer.from(FILE_TEXT, "utf8"), "text/markdown");
  vi.stubEnv("AGENTS_URL", "http://127.0.0.1:8020");
  vi.stubGlobal("fetch", fakeAgents);
  for (const method of ["log", "info", "warn", "error"] as const) vi.spyOn(console, method).mockImplementation(() => undefined);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  setDeps(undefined);
});

describe("GET /api/skill-sessions/{sessionId}/run", () => {
  it("names the documents the run may read with their kinds and the inputs the skill asks, and may start", async () => {
    await seed();
    const response = await setup(roster.cookie(roster.maya));
    expect(response.status).toBe(200);
    const body = SkillSessionRunSetup.parse(await response.json());
    expect(body).toEqual({
      session_id: sessionId,
      skill_id: "s1",
      can_run: true,
      reason: "",
      agents: true,
      input_files: [{ name: "protocol.md", kind: "reference" }],
      input_keys: ["strength"],
      answers: {},
      structuring: {},
      notice: "",
      last: null,
    });
  });

  it("holds the run while no input document is attached, with the reason", async () => {
    await seed({ files: [] });
    const body = SkillSessionRunSetup.parse(await (await setup(roster.cookie(roster.maya))).json());
    expect(body.can_run).toBe(false);
    expect(body.reason).toMatch(/needs at least one input document/);
  });

  it("is the session owner's only", async () => {
    await seed();
    const other = { ...roster.maya, email: "other.creator@example.com", name: "Other Creator" };
    await deps.users.append(other, "seed");
    expect(await errorOf(await setup(roster.cookie(other)))).toEqual([403, "session_forbidden"]);
    expect(await errorOf(await setup(roster.cookie(roster.sarah)))).toEqual([403, "not_creator"]);
  });
});

describe("POST /api/skill-sessions/{sessionId}/run", () => {
  it("runs the test document engine once and returns the sections, the decisions left and the input notes", async () => {
    await seed();
    const response = await run(roster.cookie(roster.maya), { answers: {}, structuring: { [AUDIENCE]: "The study team" } });
    expect(response.status).toBe(200);
    const body = SkillSessionRunResponse.parse(await response.json());
    expect(sent).toHaveLength(1);
    // The structuring answer reaches the agents with the author's instructions, as the test document's own run sends it.
    expect(sent[0].inputs).toEqual({});
    expect(sent[0].instructions).toContain(`${AUDIENCE} Answer: The study team`);
    const { result } = body;
    expect(result).toMatchObject({ document_number: 1, engine: "agents", stop: null, input_notes: {}, input_notice: "" });
    expect(result.iteration_id).toBe(body.skill.iterations.at(-1)!.id);
    expect(result.sections.map((section) => [section.id, section.status, section.reason, section.citations])).toEqual([
      ["strength", "NEEDS_AUTHOR", "missing_input", 0],
      ["background", "FILLED_CITED", null, 1],
      ["bridging", "NOT_APPLICABLE", null, 0],
    ]);
    expect(result.counts).toEqual({ FILLED_CITED: 1, NEEDS_AUTHOR: 1, NEEDS_VALIDATION: 0, NOT_APPLICABLE: 1, NOT_GENERATED: 0 });
    expect(result.decisions).toHaveLength(1);
    expect(result.decisions[0]).toMatchObject({ number: 1, section_id: "strength", reason: "missing_input", input_key: "strength", default: "write_myself" });
    expect(result.decisions[0].options.map((option) => option.id)).toEqual(["supply_value", "not_applicable", "write_myself"]);
  });

  it("writes one run line into the transcript, in the same version as the iteration, that the next turn reads", async () => {
    await seed();
    const before = (await deps.skills.history("s1")).length;
    const body = SkillSessionRunResponse.parse(await (await run(roster.cookie(roster.maya), { answers: { strength: "5 mg" } })).json());
    expect((await deps.skills.history("s1")).length).toBe(before + 1);
    const stored = await deps.skills.messages("s1");
    expect(stored).toHaveLength(1);
    expect(stored[0]).toMatchObject({ role: "assistant", kind: "run", asks: [], confirms: [] });
    expect(stored[0].run).toEqual({ iteration_id: body.result.iteration_id, counts: body.result.counts, open_decisions: [] });
    expect(stored[0].text).toBe("Document 1 is ready. Sections: 2 filled, cited; 1 not applicable. No decision is left for you.");
    expect(body.message).toEqual(stored[0]);
    expect(body.messages).toEqual(stored);
    // The answers are stored with the iteration, as a test document run stores them.
    const iteration = (await deps.skills.get("s1"))!.iterations.at(-1)!;
    expect(iteration.answers).toEqual({ strength: "5 mg" });
    // The turn context's line: counts and open decisions, never the document's text.
    const line = lastRunLine(stored);
    expect(line).toBe(`Last test run ${iteration.id}: 2 filled, cited; 1 not applicable; open decisions: none.`);
    expect(line).not.toContain("synthetic sources");
  });

  it("names the open decisions in the run line, and keeps the structuring answers for the next run card", async () => {
    await seed();
    await run(roster.cookie(roster.maya), { structuring: { [AUDIENCE]: "The study team" } });
    const [message] = await deps.skills.messages("s1");
    expect(message.text).toBe("Document 1 is ready. Sections: 1 filled, cited; 1 needs an author; 1 not applicable. 1 decision is left for you: 1. Strength.");
    expect(message.run?.open_decisions).toEqual([{ section_id: "strength", heading: "1. Strength", reason: "missing_input" }]);
    const next = SkillSessionRunSetup.parse(await (await setup(roster.cookie(roster.maya))).json());
    expect(next.structuring).toEqual({ [AUDIENCE]: "The study team" });
    expect(next.last).toMatchObject({ iteration_id: message.run?.iteration_id, changed: [] });
  });

  it("regenerates only the sections named, from the owner's own document", async () => {
    await seed();
    const first = SkillSessionRunResponse.parse(await (await run(roster.cookie(roster.maya), {})).json());
    const second = SkillSessionRunResponse.parse(
      await (await run(roster.cookie(roster.maya), { answers: { strength: "10 mg" }, section_ids: ["strength", "bridging"], base_iteration: first.result.iteration_id })).json(),
    );
    expect(sent[1].sections.map((section) => section.id)).toEqual(["strength", "bridging"]);
    expect(second.result.document_number).toBe(2);
    expect(second.result.sections.map((section) => [section.id, section.status])).toEqual([
      ["strength", "FILLED_CITED"],
      ["background", "FILLED_CITED"],
      ["bridging", "FILLED_CITED"],
    ]);
    expect(await deps.skills.messages("s1")).toHaveLength(2);
  });

  it("is refused while a chat turn or another run holds the skill, and nothing is saved", async () => {
    await seed();
    let refused: Response | undefined;
    await withSkillLock("s1", async () => {
      refused = await run(roster.cookie(roster.maya), {});
    });
    expect(await errorOf(refused!)).toEqual([409, "skill_busy"]);
    expect(sent).toHaveLength(0);
    expect((await deps.skills.get("s1"))!.iterations).toHaveLength(0);
    expect(await deps.skills.messages("s1")).toEqual([]);
  });

  it("is the session owner's only, and needs an input document", async () => {
    await seed();
    const other = { ...roster.maya, email: "other.creator@example.com", name: "Other Creator" };
    await deps.users.append(other, "seed");
    expect(await errorOf(await run(roster.cookie(other), {}))).toEqual([403, "session_forbidden"]);
    expect(await errorOf(await run(roster.cookie(roster.sarah), {}))).toEqual([403, "not_creator"]);
    await deps.skills.append({ ...(await deps.skills.get("s1"))!, files: [] }, [], { writeKind: "file_remove", createdBy: "" });
    expect(await errorOf(await run(roster.cookie(roster.maya), {}))).toEqual([409, "run_needs_inputs"]);
    expect(sent).toHaveLength(0);
  });

  it("reads only the input documents chosen, refuses a name that is not one, and a regeneration keeps the choice", async () => {
    await seed({
      files: [
        { id: "f1", name: "protocol.md", kind: "reference", stage: "creation", uploaded_by: roster.maya.email },
        { id: "f2", name: "site-notes.md", kind: "reference", stage: "creation", uploaded_by: roster.maya.email },
      ],
    });
    await deps.objects.writeBytes(documentFilePath("s1", "site-notes.md"), Buffer.from("SYNTHETIC-SITE-NOTES QZ-4471.", "utf8"), "text/markdown");
    expect(SkillSessionRunSetup.parse(await (await setup(roster.cookie(roster.maya))).json()).input_files.map((file) => file.name)).toEqual(["protocol.md", "site-notes.md"]);
    expect(await errorOf(await run(roster.cookie(roster.maya), { input_files: ["other.md"] }))).toEqual([422, "unknown_input_file"]);
    expect(sent).toHaveLength(0);
    const first = SkillSessionRunResponse.parse(await (await run(roster.cookie(roster.maya), { input_files: ["protocol.md"] })).json());
    expect(sent[0].sourceIds).toEqual(["upload:s1:protocol.md"]);
    const made = (await deps.skills.get("s1"))!.iterations.at(-1)!;
    expect(made).toMatchObject({ input_files: ["protocol.md"], input_selection: ["protocol.md"] });
    // The file the run left out changes nothing for it: no section is changed since.
    expect(SkillSessionRunSetup.parse(await (await setup(roster.cookie(roster.maya))).json()).last).toMatchObject({ changed: [], skill_wide: [] });
    await run(roster.cookie(roster.maya), { section_ids: ["background"], base_iteration: first.result.iteration_id });
    expect(sent[1].sourceIds).toEqual(["upload:s1:protocol.md"]);
    // Every input document: no choice is recorded.
    await run(roster.cookie(roster.maya), {});
    expect(sent[2].sourceIds).toEqual(["upload:s1:protocol.md", "upload:s1:site-notes.md"]);
    expect((await deps.skills.get("s1"))!.iterations.at(-1)!.input_selection).toBeUndefined();
  });

  it("refuses a choice of input documents without the document agents, which read every one", async () => {
    await seed();
    vi.unstubAllEnvs();
    expect(await errorOf(await run(roster.cookie(roster.maya), { input_files: ["protocol.md"] }))).toEqual([409, "input_files_need_agents"]);
    expect((await deps.skills.get("s1"))!.iterations).toHaveLength(0);
  });

  it("refuses a supplied document: a run from the chat is always written by the engine", async () => {
    await seed();
    const response = await run(roster.cookie(roster.maya), { output: "# A document nobody ran\n\n## Background\n\nInvented text." });
    expect(await errorOf(response)).toEqual([422, "invalid_request"]);
    expect(sent).toHaveLength(0);
    expect((await deps.skills.get("s1"))!.iterations).toHaveLength(0);
    expect(await deps.skills.messages("s1")).toEqual([]);
    // Even an empty one: the field has no place in this body. Without it, the engine runs.
    expect((await run(roster.cookie(roster.maya), { output: "" })).status).toBe(422);
    const ran = SkillSessionRunResponse.parse(await (await run(roster.cookie(roster.maya), {})).json());
    expect(ran.result.engine).toBe("agents");
    expect(sent).toHaveLength(1);
  });

  it("refuses a structuring question the skill does not ask, and an unknown input, before running", async () => {
    await seed();
    expect(await errorOf(await run(roster.cookie(roster.maya), { structuring: { "Which colour?": "Blue" } }))).toEqual([422, "unknown_question"]);
    expect(await errorOf(await run(roster.cookie(roster.maya), { answers: { colour: "Blue" } }))).toEqual([422, "unknown_input"]);
    expect(sent).toHaveLength(0);
  });
});

describe("POST /api/skill-sessions/{sessionId}/run, with the chat and the skill changing around it", () => {
  it("adds its line to the chat as it is when the run ends, keeping a line written while the run took", async () => {
    const record = await seed();
    duringRun = async () => {
      // Another writer's line, saved while the document agents were writing.
      await writeWorkspace(deps.objects, record, [{ role: "user", text: "Written during the run.", created_at: "" }]);
    };
    const body = SkillSessionRunResponse.parse(await (await run(roster.cookie(roster.maya), {})).json());
    const stored = await deps.skills.messages("s1");
    expect(stored.map((message) => [message.role, message.kind ?? ""])).toEqual([["user", ""], ["assistant", "run"]]);
    expect(stored[0].text).toBe("Written during the run.");
    expect(body.messages).toEqual(stored);
  });

  it("holds the run, and says why, while something else a run always needs is not settled", async () => {
    await seed({ sections: [], document_type: "" });
    const card = SkillSessionRunSetup.parse(await (await setup(roster.cookie(roster.maya))).json());
    expect(card.can_run).toBe(false);
    expect(card.reason).toMatch(/^Before a test run the skill needs this settled \(/);
    expect(await errorOf(await run(roster.cookie(roster.maya), {}))).toEqual([409, "run_not_ready"]);
    expect(sent).toHaveLength(0);
  });

  it("leaves out, and names, an inherited input document removed since, and refuses when none of them is left", async () => {
    const files = ["protocol.md", "site-notes.md", "lab.md"].map((name, index) => ({ id: `f${index + 1}`, name, kind: "reference", stage: "creation", uploaded_by: roster.maya.email }));
    await seed({ files });
    for (const name of ["site-notes.md", "lab.md"]) await deps.objects.writeBytes(documentFilePath("s1", name), Buffer.from(`SYNTHETIC ${name}`, "utf8"), "text/markdown");
    const first = SkillSessionRunResponse.parse(await (await run(roster.cookie(roster.maya), { input_files: ["protocol.md", "site-notes.md"] })).json());
    const current = (await deps.skills.get("s1"))!;
    await deps.skills.append({ ...current, files: current.files.filter((file) => file.name !== "site-notes.md") }, await deps.skills.messages("s1"), { writeKind: "file_remove", createdBy: "" });
    const again = SkillSessionRunResponse.parse(await (await run(roster.cookie(roster.maya), { section_ids: ["background"], base_iteration: first.result.iteration_id })).json());
    expect(sent[1].sourceIds).toEqual(["upload:s1:protocol.md"]);
    expect(again.result.dropped_files).toEqual(["site-notes.md"]);
    expect(again.message.text).toContain("Left out, since the skill no longer has it: site-notes.md.");
    // A choice none of whose files is left: refused, naming them.
    const only = SkillSessionRunResponse.parse(await (await run(roster.cookie(roster.maya), { input_files: ["lab.md"] })).json());
    const now = (await deps.skills.get("s1"))!;
    await deps.skills.append({ ...now, files: now.files.filter((file) => file.name !== "lab.md") }, await deps.skills.messages("s1"), { writeKind: "file_remove", createdBy: "" });
    const refused = await run(roster.cookie(roster.maya), { section_ids: ["background"], base_iteration: only.result.iteration_id });
    expect(refused.status).toBe(409);
    expect((await refused.json()).error).toMatchObject({ code: "input_files_removed", message: expect.stringContaining("lab.md") });
  });

  it("checks storage for the documents a regeneration reads, not for the ones its choice left out", async () => {
    const files = ["protocol.md", "site-notes.md"].map((name, index) => ({ id: `f${index + 1}`, name, kind: "reference", stage: "creation", uploaded_by: roster.maya.email }));
    await seed({ files });
    // site-notes.md is never stored: a run that does not read it must not need it.
    const first = await run(roster.cookie(roster.maya), { input_files: ["protocol.md"] });
    expect(first.status).toBe(200);
    const base = SkillSessionRunResponse.parse(await first.json()).result.iteration_id;
    expect((await run(roster.cookie(roster.maya), { section_ids: ["background"], base_iteration: base })).status).toBe(200);
    expect(await errorOf(await run(roster.cookie(roster.maya), {}))).toEqual([422, "test_source_missing"]);
  });

  it("does not save a retried message twice when a run came after the failed turn", async () => {
    const record = await seed();
    await run(roster.cookie(roster.maya), {});
    // The state a failed turn leaves: the colleague's line saved before the model failed, then a run.
    const line = { role: "user", text: "Make the Background shorter.", created_at: "" };
    const [runLine] = await deps.skills.messages("s1");
    await deps.skills.append((await deps.skills.get("s1"))!, [line, runLine], { writeKind: "chat", createdBy: "" });
    genai.script(JSON.stringify({ assistant_message: "Shortened." }));
    const response = await chat(request(`/api/skill-sessions/${sessionId}/messages`, "POST", roster.cookie(roster.maya), { text: line.text, model: "gemini-2.5-flash", retry: true }), withParams({ sessionId }));
    expect(response.status).toBe(200);
    const stored = await deps.skills.messages(record.id);
    expect(stored.filter((message) => message.role === "user" && message.text === line.text)).toHaveLength(1);
  });
});

describe("POST /api/skill-sessions/{sessionId}/run, losing to another writer", () => {
  const conflicted = async (during: (record: SkillRecord) => Promise<void>) => {
    const record = await seed();
    duringRun = () => during(record);
    const response = await run(roster.cookie(roster.maya), {});
    expect(await errorOf(response)).toEqual([409, "write_conflict"]);
    const stored = (await deps.skills.get("s1"))!;
    expect(stored.iterations).toHaveLength(0);
    return { stored, messages: await deps.skills.messages("s1") };
  };

  it("ends with 409 and no run line when a file is removed while the run takes", async () => {
    const { stored, messages } = await conflicted(async (record) => {
      await deps.skills.append({ ...record, files: [] }, [], { writeKind: "file_remove", createdBy: "" });
    });
    expect(stored.files).toEqual([]);
    expect(messages).toEqual([]);
  });

  it("ends with 409 and no run line when a chat turn lands while the run takes, and keeps that turn", async () => {
    const turn = [
      { role: "user", text: "Shorten the Background.", created_at: "" },
      { role: "assistant", text: "Shortened.", created_at: "" },
    ];
    const { messages } = await conflicted(async (record) => {
      await deps.skills.append(record, turn, { writeKind: "chat", createdBy: "" });
    });
    expect(messages).toEqual(turn);
    expect(messages.some((message) => message.kind === "run")).toBe(false);
  });
});
