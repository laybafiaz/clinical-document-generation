import { nativeSources } from "../support/nativeSources";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CONTRACT, type GenerationRequest } from "@/server/agents/contract";
import { MemoryDatabase } from "@/server/data/memory";
import { makeDeps, setDeps, type Deps } from "@/server/deps";
import { SkillRecord } from "@/shared/api/skills";
import { POST as createDocument } from "../../src/app/api/documents/route";
import { POST as generateDocument } from "../../src/app/api/documents/[id]/generate/route";
import { testConfig } from "../support/env";
import { request, seedRoster } from "../support/skills";

// The generate route against a fake document agents service: AGENTS_URL is a loopback origin, so no token is
// fetched, and fetch is replaced, so nothing leaves the process. The fake answers each run with a unit per
// section it was asked for and a done, and keeps the request it was sent.

const LIBRARY_DOC = "demo-sample-handling";
const AUTHOR = "Write for the synthetic XY-1234 CMC reviewers.\nKeep each section under a page.";
const RULES = "Cite every XY-1234 claim to its source.";

let deps: Deps;
let roster: Awaited<ReturnType<typeof seedRoster>>;
let sent: GenerationRequest[];
let logged: string[];

const envelope = (request: GenerationRequest, seq: number, type: string, data: Record<string, unknown>) => ({
  contract: CONTRACT,
  version: "1",
  runId: "run-1",
  seq,
  type,
  agent: "orchestrator",
  correlationId: request.correlationId,
  data,
});

// The agents' answer to one run: a FILLED_CITED unit per section, then done.
function answer(request: GenerationRequest): string {
  const units = request.sections.map((section, index) =>
    envelope(request, index + 1, "unit", {
      index,
      total: request.sections.length,
      unit: {
        sectionId: section.id,
        heading: section.heading,
        contentMd: "Synthetic.",
        status: "FILLED_CITED",
        citations: [],
      },
    }),
  );
  const done = envelope(request, units.length + 1, "done", {
    documentId: request.documentId,
    generated: units.length,
    byStatus: { FILLED_CITED: units.length },
    partial: false,
  });
  return [...units, done]
    .map(
      (event) => `data: ${JSON.stringify({ id: "e", author: "orchestrator", customMetadata: { docgen: event } })}\n\n`,
    )
    .join("");
}

const fakeAgents = (async (_url: string | URL | Request, init?: RequestInit) => {
  if ((init?.method ?? "GET") === "DELETE") return new Response(null, { status: 404 });
  const body = JSON.parse(String(init?.body)) as { newMessage: { parts: { text: string }[] } };
  const run = JSON.parse(body.newMessage.parts[0].text) as GenerationRequest;
  sent.push(run);
  return new Response(answer(run), { status: 200, headers: { "content-type": "text/event-stream" } });
}) as typeof fetch;

const capture = (...args: unknown[]) => {
  logged.push(args.map(String).join(" "));
};

beforeEach(async () => {
  sent = [];
  logged = [];
  deps = makeDeps(testConfig(), new MemoryDatabase());
  roster = await seedRoster(deps);
  deps.searchV2 = nativeSources;
  setDeps(deps);
  await deps.skills.append(
    SkillRecord.parse({
      id: "xy-1234-csr",
      name: "XY-1234 CSR Synopsis",
      owner: roster.maya.email,
      status: "published",
      version: "1.0",
      document_type: "CSR Synopsis",
      instructions: RULES,
      sections: [{ name: "Background", content: "**Expectation:** Summarise the XY-1234 program." }],
    }),
    [],
    { writeKind: "manual_save", createdBy: "" },
  );
  vi.stubEnv("AGENTS_URL", "http://127.0.0.1:8020");
  vi.stubGlobal("fetch", fakeAgents);
  for (const method of ["log", "info", "warn", "error"] as const) vi.spyOn(console, method).mockImplementation(capture);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  setDeps(undefined);
});

async function generateWith(instructions?: string) {
  const cookie = roster.cookie(roster.sarah);
  const created = await createDocument(
    request("/api/documents", "POST", cookie, {
      skillId: "xy-1234-csr",
      title: "XY-1234 synopsis",
      sourceIds: [LIBRARY_DOC],
      modelId: "gemini-3.1-flash-lite",
      ...(instructions === undefined ? {} : { instructions }),
    }),
  );
  expect(created.status).toBe(201);
  const { doc } = await created.json();
  const response = await generateDocument(
    request(`/api/documents/${doc.id}/generate`, "POST", cookie, { sectionIds: ["background"] }),
    { params: Promise.resolve({ id: String(doc.id) }) },
  );
  return { doc, stream: await response.text() };
}

describe("POST /api/documents/[id]/generate with the author's instructions", () => {
  it("sends the instructions given at creation and the skill's rules to the document agents", async () => {
    const { stream } = await generateWith(AUTHOR);
    expect(stream).toContain("event: done");
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ instructions: AUTHOR, skillInstructions: RULES });
  });

  it("sends no instructions for a document created without any, and still sends the skill's rules", async () => {
    await generateWith();
    expect(sent).toHaveLength(1);
    expect(sent[0]).not.toHaveProperty("instructions");
    expect(sent[0].skillInstructions).toBe(RULES);
  });

  it("never writes the instructions or the skill's rules to a log line", async () => {
    await generateWith(AUTHOR);
    expect(sent).toHaveLength(1);
    expect(logged.length).toBeGreaterThan(0);
    for (const line of logged) {
      expect(line).not.toContain("XY-1234 CMC reviewers");
      expect(line).not.toContain("under a page");
      expect(line).not.toContain(RULES);
    }
  });
});

describe("POST /api/documents/[id]/generate with the document agents, version by version", () => {
  it("gives each redraft a version above the one it replaces, in memory and as saved", async () => {
    const { doc } = await generateWith();
    const cookie = roster.cookie(roster.sarah);
    const again = await generateDocument(
      request(`/api/documents/${doc.id}/generate`, "POST", cookie, { sectionIds: ["background"], regenerate: true }),
      { params: Promise.resolve({ id: String(doc.id) }) },
    );
    expect(await again.text()).toContain("event: done");
    const saved = await deps.units.current(String(doc.id));
    expect(saved.map((unit) => [unit.sectionId, unit.version])).toEqual([["background", 2]]);
  });
});
